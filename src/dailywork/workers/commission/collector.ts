// src/dailywork/workers/commission/collector.ts

import { drizzle } from 'drizzle-orm/d1';
import { desc, eq, gt, sql, and, gte, lt, inArray, lte, or } from 'drizzle-orm';
import { commissionBatchTable, groupedViewsTable, referralStructureTable, cfStatsTable, postViewStatsTable } from '../../shared/schema';
import { Env } from '../../shared/types';
import { saveLogDirectly } from '../../shared/log-client';
import { createClient } from '@supabase/supabase-js';
import { nanoid } from 'nanoid';
import {
  CommissionData,
  CachedReferralData,
  MasterSettings,
  GroupedViewRecord,
  CommissionCalculationContext,
  SystemPointSettings,
  WeeklyCommissionSummary,
  UploaderQualification,
  CommissionType
} from './types';
import { calculateTeamCommissions } from './team-processors';
import { calculateCreatorCommissions } from './creator-processor';
import { updateReferralStructureStats, updateReferralStructurePointsAfterPayout } from './structure-updater';
import { chunkArray } from './utils';

const QUERY_BATCH_SIZE = 7;           // 시청 기록 조회 배치 크기
const D1_BULK_WRITE_SIZE = 50;        // D1 벌크 INSERT 크기 (개발: 50, 프로덕션 권장: 100)
const STATS_UPDATE_BATCH_SIZE = 10;   // 통계 업데이트 벌크 크기 (개발: 10, 프로덕션 권장: 25)

// 환경별 수동 조정 가이드:
// - 개발환경: 현재 값 사용 (작은 배치로 빠른 디버깅)
// - 스테이징: D1_BULK_WRITE_SIZE=75, SUPABASE_BATCH_SIZE=7, STATS_UPDATE_BATCH_SIZE=15
// - 프로덕션: D1_BULK_WRITE_SIZE=100, SUPABASE_BATCH_SIZE=10, STATS_UPDATE_BATCH_SIZE=25

// 개선된 계산 컨텍스트
interface ImprovedCommissionCalculationContext extends CommissionCalculationContext {
  uploaderQualifications: Map<number, UploaderQualification>;
  uploaderRoles: Map<string, number>;
  teamCommissionRates: Map<string, number>;
}

/**
 * 수수료 시스템 메인 수집 및 처리 함수
 */
export async function collectAndProcessCommissions(
  targetDate: string,
  env: Env,
  lastId?: string
) {
  const executionId = nanoid(8);
  const startTime = Date.now();
  
  console.log(`[0919 Version 19]`);

  console.log(`[${executionId}] 수수료 시스템 처리 시작 - ${targetDate} 포함 주차, 시작ID: ${lastId || '처음부터'}`);
  
  const db = drizzle(env.DB);
  const batchId = `batch_${targetDate.replace(/-/g, '')}_${executionId}`;
  
  try {
    // 1. 주차 날짜 범위 계산
    const { startDate, endDate } = getWeekDateRange(targetDate);
    console.log(`[${executionId}] 처리 범위: ${startDate} ~ ${endDate}`);

    if (!lastId) {
      const settlementStatus = await getSettlementStatusForRange(env, startDate, endDate);

      if (settlementStatus.heldCount > 0) {
        const releasedHeldAmount = await releaseQualifiedHeldCommissions(env, executionId, startDate, endDate);

        if (
          settlementStatus.processedCount > 0 ||
          (settlementStatus.pendingCount === 0 && settlementStatus.processingCount === 0)
        ) {
          return {
            targetDate,
            status: 'held_commissions_checked',
            message: `보류 커미션 ${settlementStatus.heldCount}건을 확인했고, 조건 충족분 ${releasedHeldAmount} 포인트를 지급했습니다.`,
            executionTime: Date.now() - startTime,
            executionId,
            payoutAmount: releasedHeldAmount
          };
        }
      }

      if (settlementStatus.processedCount > 0) {
        console.warn(`[${executionId}] 이미 처리된 정산 주차 재실행 차단`, settlementStatus);
        return {
          targetDate,
          status: 'already_processed',
          message: `이미 처리된 정산 주차입니다 (${startDate} ~ ${endDate}). 중복 지급 방지를 위해 실행하지 않았습니다.`,
          executionTime: Date.now() - startTime,
          executionId,
          payoutAmount: 0
        };
      }

      if (settlementStatus.pendingCount > 0 || settlementStatus.processingCount > 0) {
        console.warn(`[${executionId}] 미완료/처리중 커미션 배치 존재로 신규 시작 차단`, settlementStatus);
        return {
          targetDate,
          status: 'pending_commissions_exist',
          message: `미완료 또는 처리중인 커미션 배치가 남아 있습니다 (${startDate} ~ ${endDate}). 신규 시작 전 이전 실행을 이어서 완료하거나 수동 점검이 필요합니다.`,
          executionTime: Date.now() - startTime,
          executionId,
          payoutAmount: 0
        };
      }
    }
    
    // 2. 통합된 포인트 설정 로드
    let pointSettings: SystemPointSettings;
    
    if (!lastId) {
      // 첫 번째 배치일 때만 전체 계산하고 저장
      console.log(`[${executionId}] 첫 배치 - 포인트 설정 전체 계산`);
      pointSettings = await loadAndSavePointSettings(env, startDate, endDate, targetDate, executionId);
    } else {
      // 이후 배치는 cf_stats에서 기준값 로드
      console.log(`[${executionId}] 후속 배치 - cf_stats에서 포인트 설정 로드`);
      pointSettings = await loadPointSettingsFromCFStats(env, targetDate, executionId);
    }

    console.log(`[${executionId}] 포인트 설정 로드 완료:`, {
      coinPerPoint: pointSettings.coinPerPoint,
      viewCoinAmount: pointSettings.viewCoinAmount,
      subscriptionPerPoint: pointSettings.subscriptionPerPoint,
      totalWeeklyRevenue: pointSettings.subscriptionRevenue.totalWeeklyRevenue
    });
    
    // 3. 그룹화된 시청 기록 조회
    const queryStartTime = Date.now();
    const conditions = [
      gte(groupedViewsTable.date, startDate),
      lte(groupedViewsTable.date, endDate)
    ];
    
    if (lastId) {
      conditions.push(gt(groupedViewsTable.id, lastId));
    }

    const viewRecords = await db
      .select({
        id: groupedViewsTable.id,
        uploaderId: groupedViewsTable.uploaderId,
        postId: groupedViewsTable.postId,
        masterId: groupedViewsTable.masterId,
        referrerId: groupedViewsTable.referrerId,
        coinViewCount: groupedViewsTable.coinViewCount,
        subscriptionViewCount: groupedViewsTable.subscriptionViewCount,
        date: groupedViewsTable.date,
        createdAt: groupedViewsTable.createdAt
      })
      .from(groupedViewsTable)
      .where(and(...conditions))
      .orderBy(groupedViewsTable.id)
      .limit(QUERY_BATCH_SIZE);

    const queryEndTime = Date.now();
    console.log(`[${executionId}] 데이터 조회 완료: ${viewRecords.length}개 (${queryEndTime - queryStartTime}ms)`);
    
    console.log(`[${executionId}] === 시청기록 상세 분석 ===`);
    viewRecords.forEach((record, index) => {
      console.log(`[${executionId}] 시청기록 ${index + 1}: postId=${record.postId}, uploaderId=${record.uploaderId}, 코인=${record.coinViewCount}, 구독=${record.subscriptionViewCount}`);
    });

    const totalExecutionTime = Date.now() - startTime;

    if (viewRecords.length === 0) {
      if (lastId) {
        // 모든 배치 완료 - isComplete와 동일한 최종 처리 수행
        console.log(`[${executionId}] 모든 데이터 처리 완료, 통합 최종 처리 시작`);
        
        try {
          let payoutAmount = 0;
          
          // 1. 미처리 배치들의 포인트 지급 (개선됨)
          const db = drizzle(env.DB);
          const unprocessedBatches = await db
            .select({ 
              batchId: commissionBatchTable.batchId,
              commissionCount: sql`COUNT(*)`
            })
            .from(commissionBatchTable)
            .where(
              and(
                eq(commissionBatchTable.processed, 0),
                eq(commissionBatchTable.date, targetDate)
              )
            )
            .groupBy(commissionBatchTable.batchId);
          
          console.log(`[${executionId}] 미처리 배치 발견: ${unprocessedBatches.length}개`);
          
          // 배치별 순차 처리로 메모리 효율성 보장
          for (const batch of unprocessedBatches) {
            console.log(`[${executionId}] 배치 ${batch.batchId} 처리 시작 (${batch.commissionCount}개 수수료)`);
            
            const batchPayoutAmount = await processPayoutToSupabase(batch.batchId, env, executionId);
            payoutAmount += batchPayoutAmount;
            
            if (batchPayoutAmount > 0) {
              console.log(`[${executionId}] 배치 ${batch.batchId} 지급 완료: ${batchPayoutAmount} 포인트`);
              
              // 배치별 통계 업데이트 - 순차 처리로 DB 부하 분산
              await updateStatisticsAfterPayout(batch.batchId, env, executionId);
              console.log(`[${executionId}] 배치 ${batch.batchId} 통계 업데이트 완료`);
            }
          }
          
          // 2. 전체 데이터로 최종 통계 처리 (기존 로직 유지하되 메모리 효율성 개선)
          const { startDate, endDate } = getWeekDateRange(targetDate);
          
          // 메모리 효율성을 위해 청크별로 처리
          console.log(`[${executionId}] 전체 시청 기록 로딩 시작`);
          const FINAL_BATCH_SIZE = 1000;
          let viewRecordOffset = 0;
          const allViewRecords: any[] = [];
          
          while (true) {
            const viewRecordChunk = await db
              .select()
              .from(groupedViewsTable)
              .where(
                and(
                  gte(groupedViewsTable.date, startDate),
                  lte(groupedViewsTable.date, endDate)
                )
              )
              .limit(FINAL_BATCH_SIZE)
              .offset(viewRecordOffset);
            
            if (viewRecordChunk.length === 0) break;
            
            allViewRecords.push(...viewRecordChunk);
            viewRecordOffset += FINAL_BATCH_SIZE;
            
            console.log(`[${executionId}] 시청 기록 로딩 진행: ${allViewRecords.length}개`);
            
            if (viewRecordChunk.length < FINAL_BATCH_SIZE) break;
          }
          
          console.log(`[${executionId}] 전체 시청 기록 로딩 완료: ${allViewRecords.length}개`);

          // 처리 완료된 수수료만 조회 - 메모리 효율성 개선
          console.log(`[${executionId}] 처리 완료된 수수료 로딩 시작`);
          let commissionOffset = 0;
          const allCommissionsRaw: any[] = [];
          
          while (true) {
            const commissionChunk = await db
              .select()
              .from(commissionBatchTable)
              .where(
                and(
                  eq(commissionBatchTable.date, targetDate),
                  eq(commissionBatchTable.processed, 1)
                )
              )
              .limit(FINAL_BATCH_SIZE)
              .offset(commissionOffset);
            
            if (commissionChunk.length === 0) break;
            
            allCommissionsRaw.push(...commissionChunk);
            commissionOffset += FINAL_BATCH_SIZE;
            
            console.log(`[${executionId}] 수수료 기록 로딩 진행: ${allCommissionsRaw.length}개`);
            
            if (commissionChunk.length < FINAL_BATCH_SIZE) break;
          }

          // null 값을 0으로 변환하여 CommissionData 타입에 맞게 조정
          const allCommissions: CommissionData[] = allCommissionsRaw.map(commission => ({
            id: commission.id,
            userId: commission.userId,
            masterId: commission.masterId,
            date: commission.date,
            pointByCoin: commission.pointByCoin || 0,
            pointBySubscription: commission.pointBySubscription || 0,
            commissionType: commission.commissionType as CommissionType,
            viewCountCoin: commission.viewCountCoin || 0,
            viewCountSubscription: commission.viewCountSubscription || 0,
            batchId: commission.batchId,
            postId: commission.postId || undefined
          }));

          console.log(`[${executionId}] 처리 완료된 수수료 로딩 완료: ${allCommissions.length}개`);
          
          // 3. 영업자 구조 통계 업데이트 (전체 최종 집계)
          if (allCommissions.length > 0) {
            console.log(`[${executionId}] 전체 영업자 통계 최종 집계 시작`);
            await updateReferralStructureStats(allCommissions, allViewRecords, env, executionId);
            console.log(`[${executionId}] 전체 영업자 통계 최종 집계 완료`);
          }
          
          // 4. 포스트 시청 통계 업데이트 (전체 최종 집계)       
          if (allViewRecords.length > 0) {
            console.log(`[${executionId}] 전체 포스트 통계 최종 집계 시작`);
            await updatePostViewStats(allViewRecords, allCommissions, env, executionId, ''); // batchId = '' → 전체 조회
            console.log(`[${executionId}] 전체 포스트 통계 최종 집계 완료`);
          }

          // 5. 주간 요약 생성 (최종)
          console.log(`[${executionId}] 주간 요약 생성 시작`);
          await generateWeeklySummary(targetDate, env, executionId);
          console.log(`[${executionId}] 주간 요약 생성 완료`);
          
          return {
            targetDate,
            status: 'success',
            message: `모든 수수료 처리 완료: 총 ${payoutAmount} 포인트 지급`,
            executionTime: totalExecutionTime,
            executionId,
            payoutAmount
          };
          
        } catch (finalError: any) {
          console.error(`[${executionId}] 최종 처리 오류:`, finalError);
          
          await saveLogDirectly('error', '수수료 시스템 최종 처리 실패', {
            executionId,
            targetDate,
            error: finalError.message || String(finalError),
            stack: finalError.stack
          }, env, '/api/commission/final-error');
          
          throw finalError;
        }
      }
      
      console.log(`[${executionId}] 처리할 데이터 없음 (${totalExecutionTime}ms)`);
      return {
        targetDate,
        status: 'no_data',
        message: '처리할 그룹화된 시청 기록이 없습니다.',
        executionTime: totalExecutionTime,
        executionId
      };
    }

    // 4. 개선된 계산 컨텍스트 초기화
    const context = await initializeImprovedCalculationContext(viewRecords, pointSettings, env);
    // console.log(`[${executionId}] 개선된 계산 컨텍스트 초기화 완료 - 참조 구조: ${context.referralCache.size}명, 마스터 설정: ${context.masterSettingsCache.size}개`);
    console.log(`[${executionId}] 개선된 계산 컨텍스트 초기화 완료`, {
      referralStructureCount: context.referralCache.size,
      masterSettingsCount: context.masterSettingsCache.size,
      uploaderQualifications: context.uploaderQualifications.size,
      uploaderRoles: context.uploaderRoles.size,
      teamCommissionRates: context.teamCommissionRates.size,
      viewCoinAmount: context.pointSettings.viewCoinAmount
    });


    // 5. 수수료 계산 - 분리해서 처리
    const commissionStartTime = Date.now();
    const allCommissionResults: CommissionData[] = [];

    // 5-1. 모든 업로더(크리에이터)에게 수수료 지급
    console.log(`[${executionId}] === 크리에이터 수수료 계산 시작 ===`);
    const creatorCommissions = await calculateCreatorCommissions(viewRecords, context, batchId, targetDate);
    allCommissionResults.push(...creatorCommissions);

    console.log(`[${executionId}] === 크리에이터 수수료 상세 ===`);
    creatorCommissions.forEach((comm, index) => {
      console.log(`[${executionId}] 크리에이터 수수료 ${index + 1}: userId=${comm.userId}, postId=${comm.postId}, 코인포인트=${comm.pointByCoin}, 구독포인트=${comm.pointBySubscription}`);
    });

    // 5-2. 영업팀 수수료 계산 (masterId가 있는 시청기록만)
    const teamRecords = viewRecords.filter(record => record.masterId);
    if (teamRecords.length > 0) {
      console.log(`[${executionId}] === 영업팀 수수료 계산 시작 ===`);
      console.log(`[${executionId}] 영업팀 시청기록: ${teamRecords.length}개`);
      
      const teamGroups = new Map<string, GroupedViewRecord[]>();
      teamRecords.forEach(record => {
        if (!teamGroups.has(record.masterId!)) teamGroups.set(record.masterId!, []);
        teamGroups.get(record.masterId!)!.push(record);
      });

      for (const [masterId, records] of teamGroups) {
        const teamCommissions = await calculateTeamCommissions(records, masterId, context, batchId, targetDate);
        allCommissionResults.push(...teamCommissions);
        console.log(`[${executionId}] 팀 ${masterId} 수수료: ${teamCommissions.length}개`);
      }
    }

    console.log(`[${executionId}] 전체 수수료 계산 완료: ${allCommissionResults.length}개`);


    const commissionEndTime = Date.now();
    console.log(`[${executionId}] 수수료 계산 완료: ${allCommissionResults.length}개 (${commissionEndTime - commissionStartTime}ms)`);

    // 6. D1에 배치 데이터 저장
    if (allCommissionResults.length > 0) {
      const writeStartTime = Date.now();
      await saveCommissionBatch(allCommissionResults, env, executionId);
      const writeEndTime = Date.now();
      console.log(`[${executionId}] D1 저장 완료 (${writeEndTime - writeStartTime}ms)`);
    }

    // 7. 배치 완료 여부 확인 및 후속 처리
    const isComplete = viewRecords.length < QUERY_BATCH_SIZE;
    console.log(`[${executionId}] 배치 상태: ${isComplete ? '완료' : '계속'} (조회: ${viewRecords.length}/${QUERY_BATCH_SIZE})`);

    let payoutAmount = 0;

    if (isComplete) {
      console.log(`[${executionId}] === 최종 배치 처리 시작 ===`);
      const finalProcessStartTime = Date.now();
      
      try {
        // A. Supabase 포인트 지급
        // 페이지네이션 배치마다 executionId가 달라 batchId도 달라진다.
        // 최종 배치에서는 현재 batchId만 처리하면 이전 배치가 미지급으로 남으므로
        // 같은 정산 기준일의 모든 미처리 배치를 지급 대상으로 삼는다.
        payoutAmount = await processAllUnprocessedBatchesForDate(targetDate, env, executionId);
        console.log(`[${executionId}] Supabase 포인트 지급 완료: ${payoutAmount} 포인트`);
        
        // B. 영업자 구조 통계 업데이트
        console.log(`[${executionId}] 영업자 통계 업데이트 시작`);
        await updateReferralStructureStats(allCommissionResults, viewRecords, env, executionId);
        console.log(`[${executionId}] 영업자 통계 업데이트 완료`);
        
        // C. 포스트 시청 통계 업데이트
        // console.log(`[${executionId}] 포스트 통계 업데이트 시작`);
        // await updatePostViewStats(viewRecords, allCommissionResults, env, executionId, batchId);
        // console.log(`[${executionId}] 포스트 통계 업데이트 완료`);
        
        // D. 주간 요약 생성 (추가)
        console.log(`[${executionId}] 주간 요약 생성 시작`);
        await generateWeeklySummary(targetDate, env, executionId);
        console.log(`[${executionId}] 주간 요약 생성 완료`);
        
        const finalProcessEndTime = Date.now();
        console.log(`[${executionId}] === 최종 배치 처리 완료 (${finalProcessEndTime - finalProcessStartTime}ms) ===`);
        
      } catch (finalProcessError: any) {
        console.error(`[${executionId}] 최종 처리 단계 오류:`, finalProcessError);
        
        await saveLogDirectly('error', '수수료 시스템 최종 처리 실패', {
          executionId,
          targetDate,
          batchId,
          error: finalProcessError.message || String(finalProcessError),
          stack: finalProcessError.stack
        }, env, '/api/commission/final-process-error');
      }
    }

    if (isComplete) {
      return {
        targetDate,
        status: 'success',
        message: `수수료 처리 완료: ${viewRecords.length}개 시청기록, ${allCommissionResults.length}개 수수료, ${payoutAmount} 포인트 지급`,
        executionTime: totalExecutionTime,
        executionId,
        processedRecords: viewRecords.length,
        generatedCommissions: allCommissionResults.length,
        payoutAmount
      };
    }

    const lastProcessedId = viewRecords[viewRecords.length - 1].id;
    console.log(`[${executionId}] 다음 배치 처리 필요: lastId=${lastProcessedId}`);
    
    return {
      targetDate,
      status: 'continue',
      lastId: lastProcessedId,
      message: `${viewRecords.length}개의 시청 기록 처리 완료, 다음 배치 처리 필요`,
      executionTime: totalExecutionTime,
      executionId
    };

  } catch (error: any) {
    const totalExecutionTime = Date.now() - startTime;
    
    console.error(`[${executionId}] 수수료 시스템 처리 오류 (${totalExecutionTime}ms):`, error);
    
    await saveLogDirectly('error', '수수료 시스템 처리 실패', {
      executionId,
      targetDate,
      startId: lastId || null,
      error: error.message || String(error),
      stack: error.stack,
      executionTimeMs: totalExecutionTime,
      batchId
    }, env, '/api/commission/worker-error');
    
    throw error;
  }
}

async function processAllUnprocessedBatchesForDate(
  targetDate: string,
  env: Env,
  executionId: string
): Promise<number> {
  const db = drizzle(env.DB);
  let totalPayoutAmount = 0;

  const unprocessedBatches = await db
    .select({
      batchId: commissionBatchTable.batchId,
      commissionCount: sql`COUNT(*)`
    })
    .from(commissionBatchTable)
    .where(
      and(
        eq(commissionBatchTable.processed, 0),
        eq(commissionBatchTable.date, targetDate)
      )
    )
    .groupBy(commissionBatchTable.batchId);

  console.log(`[${executionId}] 미처리 배치 지급 대상: ${unprocessedBatches.length}개`);

  for (const batch of unprocessedBatches) {
    console.log(`[${executionId}] 미처리 배치 지급 시작: ${batch.batchId} (${batch.commissionCount}개 수수료)`);
    const batchPayoutAmount = await processPayoutToSupabase(batch.batchId, env, executionId);
    totalPayoutAmount += batchPayoutAmount;

    if (batchPayoutAmount > 0) {
      await updateStatisticsAfterPayout(batch.batchId, env, executionId);
      console.log(`[${executionId}] 미처리 배치 지급/통계 완료: ${batch.batchId}, ${batchPayoutAmount} 포인트`);
    }
  }

  const releasedHeldAmount = await releaseQualifiedHeldCommissions(env, executionId);
  if (releasedHeldAmount > 0) {
    totalPayoutAmount = fromPointCents(toPointCents(totalPayoutAmount) + toPointCents(releasedHeldAmount));
    console.log(`[${executionId}] 보류 커미션 누적분 지급 완료: ${releasedHeldAmount} 포인트`);
  }

  return totalPayoutAmount;
}

async function getSettlementStatusForRange(
  env: Env,
  startDate: string,
  endDate: string
): Promise<{ processedCount: number; pendingCount: number; processingCount: number; heldCount: number; totalCount: number }> {
  const db = drizzle(env.DB);

  const result = await db
    .select({
      processedCount: sql`SUM(CASE WHEN ${commissionBatchTable.processed} = 1 THEN 1 ELSE 0 END)`,
      pendingCount: sql`SUM(CASE WHEN ${commissionBatchTable.processed} = 0 THEN 1 ELSE 0 END)`,
      processingCount: sql`SUM(CASE WHEN ${commissionBatchTable.processed} = 2 THEN 1 ELSE 0 END)`,
      heldCount: sql`SUM(CASE WHEN ${commissionBatchTable.processed} = 3 THEN 1 ELSE 0 END)`,
      totalCount: sql`COUNT(*)`
    })
    .from(commissionBatchTable)
    .where(
      and(
        gte(commissionBatchTable.date, startDate),
        lte(commissionBatchTable.date, endDate),
        sql`${commissionBatchTable.commissionType} != 'SYSTEM'`
      )
    )
    .get();

  return {
    processedCount: Number(result?.processedCount || 0),
    pendingCount: Number(result?.pendingCount || 0),
    processingCount: Number(result?.processingCount || 0),
    heldCount: Number(result?.heldCount || 0),
    totalCount: Number(result?.totalCount || 0)
  };
}

/**
 * 통합된 포인트 설정 로드 및 저장 (수정됨 - viewCoinAmount 추가)
 */
async function loadAndSavePointSettings(
  env: Env, 
  startDate: string, 
  endDate: string, 
  targetDate: string,
  executionId: string
): Promise<SystemPointSettings> {
  
  const db = drizzle(env.DB);
  const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  
  console.log(`[${executionId}] 포인트 설정 전체 계산 시작`);
  
  // 1. 기본 시스템 설정 로드
  const { data: systemSettings } = await supabase
    .from('system_settings')
    .select('key, value')
    .in('key', ['coinToPoint', 'viewCoinAmount', 'subscriptionPackages', 'uploaderQualification']);
  
  const settingsMap = new Map();
  systemSettings?.forEach(setting => {
    settingsMap.set(setting.key, setting.value);
  });
  
  // 2. 기본 값들 파싱
  const coinToPointData = settingsMap.get('coinToPoint');
  const coinPerPoint = coinToPointData?.value || 120;
  
  const viewCoinAmountData = settingsMap.get('viewCoinAmount');
  // 중첩 구조 처리 추가
  const viewCoinAmount = viewCoinAmountData?.value?.value || viewCoinAmountData?.value || 2;
  
  // 3. 크리에이터 레벨 설정 파싱 (수정됨)
  const uploaderQualData = settingsMap.get('uploaderQualification');
  const uploaderQualifications: Record<string, UploaderQualification> = {};
  
  if (uploaderQualData?.value) {
    const levels = Array.isArray(uploaderQualData.value) ? uploaderQualData.value : [];
    levels.forEach((entry: any) => {
      // 레벨 1 → userRole 20, 레벨 2 → userRole 22 등으로 매핑
      const userRole = 18 + entry.level * 2;
      uploaderQualifications[userRole.toString()] = {
        level: entry.level,
        shareRatio: entry.shareRatio ?? 10,
        userRole,
        minViews: entry.minViews || 0
      };
    });
  }
  
  console.log(`[${executionId}] 크리에이터 레벨 설정 로드:`, uploaderQualifications);
  
  // 4. 구독 패키지 설정
  const subscriptionPackages = settingsMap.get('subscriptionPackages');
  let parsedPackages;
  if (typeof subscriptionPackages?.value === 'string') {
    try {
      parsedPackages = JSON.parse(subscriptionPackages.value);
    } catch (e) {
      parsedPackages = null;
    }
  } else {
    parsedPackages = subscriptionPackages?.value;
  }

  const yearlyPackage = Array.isArray(parsedPackages?.value)
    ? parsedPackages.value.find((pkg: any) => pkg.type === 'yearly')
    : null;

  const yearlyPrice = yearlyPackage?.price || 0;
  const weeklyYearlyPrice = yearlyPrice / 52;
  const paymentStartAt = `${startDate}T00:00:00.000Z`;
  const paymentEndAt = `${endDate}T23:59:59.999Z`;
  
  // 5. 활성 연간 구독자 수
  const { count: yearlySubscriptions } = await supabase
    .from('subscriptions')
    .select('*', { count: 'exact', head: true })
    .eq('type', 'yearly')
    .eq('status', 'active');
  
  // 6. 해당 기간의 주간 결제 총액
  const { data: weeklyPayments } = await supabase
    .from('Payment')
    .select('amount')
    .eq('type', 'subscription')
    .in('status', ['success', 'confirm'])
    .eq('method', 'weekly')
    .gte('updatedAt', paymentStartAt)
    .lte('updatedAt', paymentEndAt);
  
  const weeklyPaymentAmount = weeklyPayments?.reduce((sum, payment) => sum + (payment.amount || 0), 0) || 0;
  const weeklyPaymentCount = weeklyPayments?.length || 0;

  // 7. 전체 주간 시청 수 조회
  const totalViewsResult = await db
    .select({
      totalCoinViews: sql`SUM(${groupedViewsTable.coinViewCount})`,
      totalSubscriptionViews: sql`SUM(${groupedViewsTable.subscriptionViewCount})`
    })
    .from(groupedViewsTable)
    .where(
      and(
        gte(groupedViewsTable.date, startDate),
        lte(groupedViewsTable.date, endDate)
      )
    )
    .get();
  
  const totalCoinViews = Number(totalViewsResult?.totalCoinViews || 0);
  const totalSubscriptionViews = Number(totalViewsResult?.totalSubscriptionViews || 0);
  
  // 8. 구독 수익 계산
  const totalWeeklyRevenue = weeklyPaymentAmount + (weeklyYearlyPrice * (yearlySubscriptions || 0));
  
  // 9. 구독 시청 1회당 포인트 계산
  const subscriptionPerPoint = totalSubscriptionViews > 0 
    ? totalWeeklyRevenue / totalSubscriptionViews 
    : 0;

  // 9. 주차 정보 계산
  const targetDateObj = new Date(targetDate);
  const weekNumber = getWeekNumber(targetDateObj);
  
  const pointSettings: SystemPointSettings = {
    coinPerPoint,
    subscriptionPerPoint,
    viewCoinAmount, // 추가됨
    
    calculationPeriod: {
      startDate,
      endDate,
      weekNumber,
      year: targetDateObj.getFullYear()
    },
    
    subscriptionRevenue: {
      weeklyPayments: {
        count: weeklyPaymentCount,
        amount: weeklyPaymentAmount
      },
      yearlySubscriptions: {
        activeCount: yearlySubscriptions || 0,
        yearlyPrice,
        weeklyAllocatedAmount: weeklyYearlyPrice
      },
      totalWeeklyRevenue
    },
    
    viewStats: {
      totalCoinViews,
      totalSubscriptionViews
    },
    
    calculatedAt: new Date().toISOString(),
    executionId,
    
    // 크리에이터 설정도 저장
    uploaderQualifications
  };
  
  console.log(`[${executionId}] 포인트 설정 계산 완료:`, {
    coinPerPoint,
    viewCoinAmount,
    subscriptionPerPoint,
    uploaderLevels: Object.keys(uploaderQualifications).length,
    totalCoinViews,
    totalSubscriptionViews,
    totalWeeklyRevenue
  });
  
  // 10. cf_stats에 저장
  try {
    console.log(`[${executionId}] cf_stats에 저장할 데이터:`, {
      period: 'weekly',
      date: targetDate,
      pointSettings: {
        coinPerPoint,
        subscriptionPerPoint,
        viewCoinAmount,
        totalWeeklyRevenue
      }
    });

    await db.insert(cfStatsTable)
      .values({
        period: 'weekly',
        date: targetDate,
        totalMinutes: null,
        totalRequests: null,
        topCountries: null,
        topPosts: null,
        topCreators: null,
        commissionData: JSON.stringify({
          pointSettings,
          calculationMetadata: {
            executionId,
            calculatedAt: new Date().toISOString(),
            dataRange: { startDate, endDate }
          }
        }),
        requestList: null
      })
      .onConflictDoUpdate({
        target: [cfStatsTable.period, cfStatsTable.date],
        set: {
          commissionData: JSON.stringify({
            pointSettings,
            calculationMetadata: {
              executionId,
              calculatedAt: new Date().toISOString(),
              dataRange: { startDate, endDate }
            }
          })
        }
      });
      
    console.log(`[${executionId}] 포인트 설정을 cf_stats에 저장 완료`);
  } catch (error: any) {
    console.error(`[${executionId}] cf_stats 저장 실패:`, error);
    console.error('Stack trace:', error.stack);
    console.error('SQL 에러 상세:', error.cause);
    throw error;
  }
  
  return pointSettings;
}

/**
 * cf_stats에서 포인트 설정 로드 (기존 함수 그대로)
 */

async function loadPointSettingsFromCFStats(
  env: Env,
  targetDate: string,
  executionId: string
): Promise<SystemPointSettings> {
  
  const db = drizzle(env.DB);
  
  console.log(`[${executionId}] cf_stats에서 포인트 설정 로드`);
  
  const cfStatsRecord = await db
    .select({
      commissionData: cfStatsTable.commissionData
    })
    .from(cfStatsTable)
    .where(
      and(
        eq(cfStatsTable.period, 'weekly'),
        eq(cfStatsTable.date, targetDate)
      )
    )
    .get();
    
  if (!cfStatsRecord?.commissionData) {
    throw new Error('포인트 설정을 찾을 수 없습니다');
  }
  
  const parsed = JSON.parse(cfStatsRecord.commissionData);
  
  // pointSettings만 반환, 다른 복잡한 로직은 제거
  if (!parsed.pointSettings) {
    throw new Error('유효한 포인트 설정이 없습니다');
  }
  
  console.log(`[${executionId}] 포인트 설정 로드 완료:`, {
    coinPerPoint: parsed.pointSettings.coinPerPoint,
    subscriptionPerPoint: parsed.pointSettings.subscriptionPerPoint,
    viewCoinAmount: parsed.pointSettings.viewCoinAmount
  });
  
  return parsed.pointSettings;
}


/**
 * 개선된 계산 컨텍스트 초기화 (수정됨)
 */
async function initializeImprovedCalculationContext(
  viewRecords: GroupedViewRecord[],
  pointSettings: SystemPointSettings,
  env: Env
): Promise<ImprovedCommissionCalculationContext> {
  const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);

  // 1. 기본 컨텍스트 로드
  const baseContext = await initializeCalculationContext(viewRecords, pointSettings, env);
  
  // masterSettingsCache 변수 정의
  const masterSettingsCache = baseContext.masterSettingsCache;

  // 2. 저장된 업로더 레벨 설정 로드 (D1에서)
  const uploaderQualifications = new Map<number, UploaderQualification>();
  
  if (pointSettings.uploaderQualifications) {
    Object.entries(pointSettings.uploaderQualifications).forEach(([userRole, qualification]) => {
      uploaderQualifications.set(Number(userRole), qualification);
    });
  }

  console.log(`[DEBUG] 업로더 레벨 정보 로드 완료: ${uploaderQualifications.size}개`);

  // 3. 실제 업로더들의 userRole 조회
  const uploaderIds = [...new Set(viewRecords.map(r => r.uploaderId))];
  const uploaderRoles = new Map<string, number>();
  
  if (uploaderIds.length > 0) {
    const chunks = chunkArray(uploaderIds, 100);
    
    for (const chunk of chunks) {
      const { data: uploaders } = await supabase
        .from('users')
        .select('id, userRole')
        .in('id', chunk);
      
      uploaders?.forEach(uploader => {
        if (uploader.userRole) {
          uploaderRoles.set(uploader.id, uploader.userRole);
        }
      });
    }
  }

  console.log(`[DEBUG] 업로더 역할 로드 완료: ${uploaderRoles.size}명`);

  // 4. 팀별 수수료율 로드
  const teamCommissionRates = new Map<string, number>();
  const masterIds = [...new Set(viewRecords.map(r => r.masterId).filter(Boolean))] as string[];
  
  if (masterIds.length > 0) {
    const { data: agencySettings } = await supabase
      .from('system_settings')
      .select('id, value, key')
      .in('key', masterIds.map(id => `agencySettings_${id}`));

    console.log(`[DEBUG] 마스터 설정 조회 결과:`, {
      masterIds: Array.from(masterIds),
      foundSettings: agencySettings?.length || 0
    });

    agencySettings?.forEach(setting => {
      try {
        const masterId = setting.key.replace('agencySettings_', '');
        const settingValue = typeof setting.value === 'string' 
          ? JSON.parse(setting.value) 
          : setting.value;
        
        const masterType = settingValue.masterType;
        const settings = settingValue.settings;
        
        let convertedSettings: MasterSettings = {
          masterType,
          defaultCommissionRate: settings?.defaultCommissionRate || 10
        };

        if (masterType === 'HEADQUARTERS') {
          convertedSettings.headquarters = {
            levels: settings.headquarters?.levels || []
          };
        } else if (masterType === 'BINARY_NETWORK' || masterType === 'NETWORK') {
          // 네트워크 레벨 데이터 변환 (숫자 → 구조체)
          const convertedLevels = (settings.network?.levels || []).map((level: any) => ({
            name: level.name,
            level: level.level,
            commissionRate: {
              coin: (level.commissionRate || 0) / 100,
              subscription: (level.commissionRate || 0) / 100
            }
          }));
          
          convertedSettings.network = {
            levels: convertedLevels,
            middleManagers: settings.network?.middleManagers || [],
            payoutQualification: normalizePayoutQualification(masterType, settings.network)
          };
          if (settings.binaryNetwork) {
            convertedSettings.binaryNetwork = settings.binaryNetwork;
          }
        }
        
        masterSettingsCache.set(masterId, convertedSettings);
        console.log(`[DEBUG] 팀 설정 로드 완료: ${masterId} (${masterType})`);
        
      } catch (error) {
        console.error(`마스터 설정 파싱 오류:`, error);
      }
    });
  }

  console.log(`[DEBUG] 팀 수수료율 로드 완료: ${teamCommissionRates.size}개 팀`);

  return {
    ...baseContext,
    uploaderQualifications,
    uploaderRoles,
    teamCommissionRates
  };
}

/**
 * 포인트 지급 후 통계 테이블 업데이트 (기존 함수 그대로 유지)
 */
async function updateStatisticsAfterPayout(
  batchId: string,
  env: Env,
  executionId: string
): Promise<void> {
  
  const db = drizzle(env.DB);
  
  try {
    // 1. 해당 배치의 처리된 수수료 조회
    const processedCommissions = await db
      .select({
        userId: commissionBatchTable.userId,
        masterId: commissionBatchTable.masterId,
        commissionType: commissionBatchTable.commissionType,
        pointByCoin: commissionBatchTable.pointByCoin,
        pointBySubscription: commissionBatchTable.pointBySubscription,
        date: commissionBatchTable.date,
        viewCountCoin: commissionBatchTable.viewCountCoin,
        viewCountSubscription: commissionBatchTable.viewCountSubscription
      })
      .from(commissionBatchTable)
      .where(
        and(
          eq(commissionBatchTable.batchId, batchId),
          eq(commissionBatchTable.processed, 1)
        )
      );
    
    console.log(`[${executionId}] 처리된 수수료 조회: ${processedCommissions.length}개`);
    
    // 2. post_view_stats 업데이트는 updatePostViewStats에서 처리하므로 여기서는 제거
    // 크리에이터 수수료 필터링은 로그용으로만 유지
    const creatorCommissions = processedCommissions.filter(c => c.commissionType === 'CREATOR');
    console.log(`[${executionId}] 크리에이터 수수료: ${creatorCommissions.length}개 (post_view_stats는 별도 함수에서 처리)`);
    
    // 3. 영업자별 실제 지급 포인트 누적
    await updateReferralStructurePointsAfterPayout(batchId, env, executionId);
    
    console.log(`[${executionId}] 포인트 지급 후 통계 업데이트 완료`);
    
  } catch (error) {
    console.error(`[${executionId}] 포인트 지급 후 통계 업데이트 실패:`, error);
    throw error;
  }
}

/**
 * 기본 계산 컨텍스트 초기화 (기존 함수 그대로 유지)
 */
async function initializeCalculationContext(
  viewRecords: GroupedViewRecord[],
  pointSettings: SystemPointSettings,
  env: Env
): Promise<CommissionCalculationContext> {
  const db = drizzle(env.DB);
  const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);

  const discoveredMasterIds = new Set<string>();
  const allUserIds = new Set<string>();
  
  viewRecords.forEach(record => {
    if (record.masterId) {
      discoveredMasterIds.add(record.masterId);
    }
    if (record.referrerId) {
      allUserIds.add(record.referrerId);
    }
    if (record.uploaderId) {
      allUserIds.add(record.uploaderId);
    }
  });

  console.log(`[DEBUG] 발견된 마스터 ID: ${Array.from(discoveredMasterIds).join(', ')}`);
  console.log(`[DEBUG] 발견된 사용자 ID: ${allUserIds.size}개`);

  // 마스터 설정 로딩
  const masterSettingsCache = new Map<string, MasterSettings>();
  if (discoveredMasterIds.size > 0) {
    try {
      const { data: masterSettings, error } = await supabase
        .from('system_settings')
        .select('id, value, key')
        .in('key', Array.from(discoveredMasterIds).map(id => `agencySettings_${id}`));

      if (error) {
        console.error(`[DEBUG] 마스터 설정 조회 오류:`, error);
      }

      masterSettings?.forEach(setting => {
        try {
          const masterId = setting.key.replace('agencySettings_', '');
          if (!discoveredMasterIds.has(masterId)) {
            return;
          }

          const rawValue = typeof setting.value === 'string' 
            ? JSON.parse(setting.value) 
            : setting.value;
          
          const masterType = rawValue.masterType;
          const settings = rawValue.settings;
          
          let convertedValue: MasterSettings = {
            masterType,
            defaultCommissionRate: settings?.defaultCommissionRate || 10
          };

          if (masterType === 'HEADQUARTERS') {
            convertedValue.headquarters = {
              levels: settings.headquarters?.levels || []
            };
          } else if (masterType === 'BINARY_NETWORK' || masterType === 'NETWORK') {
            // 네트워크 레벨 데이터 변환 (숫자 → 구조체)
            const convertedLevels = (settings.network?.levels || []).map((level: any) => ({
              name: level.name,
              level: level.level,
              commissionRate: {
                coin: (level.commissionRate || 0) / 100,
                subscription: (level.commissionRate || 0) / 100
              }
            }));
            
            convertedValue.network = {
              levels: convertedLevels,
              middleManagers: settings.network?.middleManagers || [],
              payoutQualification: normalizePayoutQualification(masterType, settings.network)
            };
            if (settings.binaryNetwork) {
              convertedValue.binaryNetwork = settings.binaryNetwork;
            }
          }
          
          masterSettingsCache.set(masterId, convertedValue);
          console.log(`[DEBUG] 마스터 설정 로드 완료: ${masterId} (${masterType})`);
          
        } catch (error) {
          console.error(`마스터 설정 파싱 오류:`, error);
        }
      });
    } catch (error) {
      console.error(`마스터 설정 조회 중 오류:`, error);
    }
  }

  // 활성 추천인 구조 로딩
  const referralCache = new Map<string, CachedReferralData>();

  if (discoveredMasterIds.size > 0 || allUserIds.size > 0) {
    try {
      const conditions = [];
      if (discoveredMasterIds.size > 0) {
        conditions.push(inArray(referralStructureTable.masterId, Array.from(discoveredMasterIds)));
      }
      if (allUserIds.size > 0) {
        conditions.push(inArray(referralStructureTable.userId, Array.from(allUserIds)));
      }

      const referralStructures = await db
        .select({
          userId: referralStructureTable.userId,
          username: referralStructureTable.username,
          masterId: referralStructureTable.masterId,
          level: referralStructureTable.level,
          uplineChain: referralStructureTable.uplineChain,
          downlineUsers: referralStructureTable.downlineUsers
        })
        .from(referralStructureTable)
        .where(or(...conditions));

      console.log(`[DEBUG] 추천인 구조 조회 결과: ${referralStructures.length}개`);

      referralStructures.forEach(structure => {
        const uplineChain = structure.uplineChain
          .split('/')
          .filter(id => id.length > 0);

        let downlineUsers: Array<{userId: string, username: string}> = [];
        try {
          downlineUsers = JSON.parse(structure.downlineUsers || '[]');
        } catch (error) {
          console.error(`Downline users 파싱 오류 (${structure.userId}):`, error);
        }

        referralCache.set(structure.userId, {
          userId: structure.userId,
          username: structure.username,
          masterId: structure.masterId,
          level: structure.level ?? 0,
          uplineChain,
          downlineUsers,
          isActive: true
        });
      });
    } catch (error) {
      console.error(`추천인 구조 조회 중 오류:`, error);
    }
  }

  console.log(`[DEBUG] 최종 컨텍스트 초기화:`, {
    masterSettingsCount: masterSettingsCache.size,
    referralCacheCount: referralCache.size,
    subscriptionPerPoint: pointSettings.subscriptionPerPoint
  });

  return {
    referralCache,
    masterSettingsCache,
    pointSettings
  };
}

/**
 * 주어진 날짜가 포함된 주차의 월요일~일요일 날짜 범위 계산
 */
function getWeekDateRange(targetDate: string): { startDate: string; endDate: string } {
  const [year, month, day] = targetDate.split('-').map(Number);
  if (!year || !month || !day) {
    throw new Error(`Invalid targetDate: ${targetDate}`);
  }

  // Date-only UTC arithmetic avoids timezone conversion shifting KST dates
  // backward by one day when formatted with toISOString().
  const target = new Date(Date.UTC(year, month - 1, day));
  const dayOfWeek = target.getUTCDay();

  const daysToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const mondayDate = new Date(target);
  mondayDate.setUTCDate(mondayDate.getUTCDate() + daysToMonday);

  const sundayDate = new Date(mondayDate);
  sundayDate.setUTCDate(sundayDate.getUTCDate() + 6);

  const startDate = mondayDate.toISOString().split('T')[0];
  const endDate = sundayDate.toISOString().split('T')[0];

  return { startDate, endDate };
}

/**
 * D1에 수수료 배치 데이터 저장 (통합 UPSERT 방식)
 */
async function saveCommissionBatch(
  commissionData: CommissionData[],
  env: Env,
  executionId: string
): Promise<void> {
  const db = drizzle(env.DB);
  
  console.log(`[${executionId}] 수수료 저장 시작: ${commissionData.length}개`);
  
  // 크리에이터와 팀 수수료 분리
  const creatorCommissions = commissionData.filter(c => c.commissionType === 'CREATOR');
  const teamCommissions = commissionData.filter(c => c.commissionType !== 'CREATOR');
  
  console.log(`[${executionId}] 크리에이터: ${creatorCommissions.length}개 (개별저장), 팀: ${teamCommissions.length}개 (집계저장)`);
  
  // 1. 크리에이터 수수료는 postId별 개별 저장
  // for (const commission of creatorCommissions) {
  //   try {
  //     await db.insert(commissionBatchTable)
  //       .values({
  //         id: commission.id,
  //         userId: commission.userId,
  //         masterId: null,
  //         date: commission.date,
  //         pointByCoin: commission.pointByCoin || 0,
  //         pointBySubscription: commission.pointBySubscription || 0,
  //         commissionType: 'CREATOR',
  //         viewCountCoin: commission.viewCountCoin || 0,
  //         viewCountSubscription: commission.viewCountSubscription || 0,
  //         postId: commission.postId, // 크리에이터만 postId 저장
  //         batchId: commission.batchId,
  //         processed: false,
  //         createdAt: new Date().toISOString(),
  //         updatedAt: new Date().toISOString(),
  //         metadata: JSON.stringify({
  //           creatorRate: commission.creatorRate,
  //           executionId
  //         })
  //       });
      
  //     console.log(`[${executionId}] 크리에이터 개별저장: ${commission.userId}, postId=${commission.postId}`);
  //   } catch (error) {
  //     console.error(`[${executionId}] 크리에이터 저장 실패:`, error);
  //   }
  // }

  // 변경: 벌크 INSERT
  const creatorChunks = chunkArray(creatorCommissions, D1_BULK_WRITE_SIZE);

  for (const chunk of creatorChunks) {
    try {
      const values = chunk.map(commission => ({
        id: commission.id,
        userId: commission.userId,
          masterId: null,
          date: commission.date,
          pointByCoin: commission.pointByCoin || 0,
          pointBySubscription: commission.pointBySubscription || 0,
          commissionType: 'CREATOR',
          viewCountCoin: commission.viewCountCoin || 0,
          viewCountSubscription: commission.viewCountSubscription || 0,
          postId: commission.postId, // 크리에이터만 postId 저장
          batchId: commission.batchId,
          processed: 0,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          metadata: JSON.stringify({
            creatorRate: commission.creatorRate,
            executionId
      })}));
      
      await db.insert(commissionBatchTable).values(values);
      console.log(`[${executionId}] 크리에이터 벌크 저장: ${chunk.length}개`);
    } catch (error) {
      // 벌크 실패시 개별 재시도
      for (const commission of chunk) {
        try {
          await db.insert(commissionBatchTable).values({
            id: commission.id,
            userId: commission.userId,
            masterId: null,
            date: commission.date,
            pointByCoin: commission.pointByCoin || 0,
            pointBySubscription: commission.pointBySubscription || 0,
            commissionType: 'CREATOR',
            viewCountCoin: commission.viewCountCoin || 0,
            viewCountSubscription: commission.viewCountSubscription || 0,
            postId: commission.postId,
            batchId: commission.batchId,
            processed: 0,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            metadata: JSON.stringify({
              creatorRate: commission.creatorRate,
              executionId
            })
          });
        } catch (individualError) {
          console.error(`[${executionId}] 크리에이터 개별 저장 실패: ${commission.id}`, individualError);
        }
      }
    }
  }

  // 2. 팀 수수료는 기존 집계 로직 유지
  if (teamCommissions.length > 0) {
    const aggregatedTeamCommissions = new Map<string, any>();
    
    teamCommissions.forEach(commission => {
      const key = `${commission.userId}-${commission.date}-${commission.commissionType}-${commission.batchId}`;
      
      const existing = aggregatedTeamCommissions.get(key) || {
        userId: commission.userId,
        masterId: commission.masterId,
        date: commission.date,
        commissionType: commission.commissionType,
        batchId: commission.batchId,
        totalPointByCoin: 0,
        totalPointBySubscription: 0,
        totalViewCountCoin: 0,
        totalViewCountSubscription: 0,
        count: 0
      };
      
      existing.totalPointByCoin += commission.pointByCoin || 0;
      existing.totalPointBySubscription += commission.pointBySubscription || 0;
      existing.totalViewCountCoin += commission.viewCountCoin || 0;
      existing.totalViewCountSubscription += commission.viewCountSubscription || 0;
      existing.count += 1;
      
      aggregatedTeamCommissions.set(key, existing);
    });

    // 집계된 팀 수수료 저장
    for (const agg of aggregatedTeamCommissions.values()) {
      try {
        await db.insert(commissionBatchTable)
          .values({
            id: nanoid(),
            userId: agg.userId,
            masterId: agg.masterId,
            date: agg.date,
            pointByCoin: agg.totalPointByCoin,
            pointBySubscription: agg.totalPointBySubscription,
            commissionType: agg.commissionType,
            viewCountCoin: agg.totalViewCountCoin,
            viewCountSubscription: agg.totalViewCountSubscription,
            postId: null, // 팀 수수료는 postId 없음
            batchId: agg.batchId,
            processed: 0,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            metadata: JSON.stringify({
              aggregatedCount: agg.count,
              executionId
            })
          });
      } catch (error) {
        console.error(`[${executionId}] 팀 수수료 저장 실패:`, error);
      }
    }
  }
  
  console.log(`[${executionId}] 수수료 저장 완료`);
}

type PayoutRow = {
  id: string;
  userId: string;
  masterId: string | null;
  commissionType: string;
  pointByCoin: number | null;
  pointBySubscription: number | null;
};

type AggregatedPayout = {
  userId: string;
  totalPoints: number;
};

function aggregateRowsByUser(rows: PayoutRow[]): Map<string, AggregatedPayout> {
  const result = new Map<string, AggregatedPayout>();

  for (const row of rows) {
    const existing = result.get(row.userId) || { userId: row.userId, totalPoints: 0 };
    existing.totalPoints = fromPointCents(
      toPointCents(existing.totalPoints) +
      toPointCents(row.pointByCoin) +
      toPointCents(row.pointBySubscription)
    );
    result.set(row.userId, existing);
  }

  return result;
}

async function partitionRowsByPayoutQualification(
  rows: PayoutRow[],
  env: Env,
  executionId: string
): Promise<{ payableRows: PayoutRow[]; heldRows: PayoutRow[] }> {
  const payableRows: PayoutRow[] = [];
  const heldRows: PayoutRow[] = [];
  const eligibilityCache = new Map<string, boolean>();

  for (const row of rows) {
    if (!row.masterId || row.commissionType === 'CREATOR') {
      payableRows.push(row);
      continue;
    }

    const cacheKey = `${row.masterId}:${row.userId}`;
    let payable = eligibilityCache.get(cacheKey);

    if (payable === undefined) {
      payable = await isUserQualifiedForPayout(row.userId, row.masterId, env, executionId);
      eligibilityCache.set(cacheKey, payable);
    }

    if (payable) {
      payableRows.push(row);
    } else {
      heldRows.push(row);
    }
  }

  return { payableRows, heldRows };
}

async function isUserQualifiedForPayout(
  userId: string,
  masterId: string,
  env: Env,
  executionId: string
): Promise<boolean> {
  const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  const db = drizzle(env.DB);

  const { data: settingRecord, error } = await supabase
    .from('system_settings')
    .select('value')
    .eq('key', `agencySettings_${masterId}`)
    .maybeSingle();

  if (error) {
    console.error(`[${executionId}] 지급 조건 설정 조회 실패: ${masterId}`, error);
    return false;
  }

  const rawValue = typeof settingRecord?.value === 'string'
    ? JSON.parse(settingRecord.value)
    : settingRecord?.value;

  const masterType = rawValue?.masterType;
  const qualification = normalizePayoutQualification(masterType, rawValue?.settings?.network);

  if (!qualification.enabled) {
    return true;
  }

  const referral = await db
    .select({
      downlineUsers: referralStructureTable.downlineUsers,
      downlineMemberCount: referralStructureTable.downlineMemberCount
    })
    .from(referralStructureTable)
    .where(
      and(
        eq(referralStructureTable.userId, userId),
        eq(referralStructureTable.masterId, masterId)
      )
    )
    .get();

  const directCount = parseDirectDownlineCount(referral?.downlineUsers);
  const totalCount = Number(referral?.downlineMemberCount || 0);
  const currentCount = qualification.countMode === 'total' ? totalCount : directCount;
  const threshold = Number(qualification.memberCount || 0);
  const qualified = currentCount >= threshold;

  if (!qualified) {
    console.log(`[${executionId}] 커미션 지급 보류: user=${userId}, master=${masterId}, 현재=${currentCount}, 필요=${threshold}`);
  }

  return qualified;
}

function parseDirectDownlineCount(value: unknown): number {
  if (!value) return 0;

  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

async function markRowsAsHeld(rows: PayoutRow[], env: Env, executionId: string): Promise<void> {
  if (rows.length === 0) return;

  const db = drizzle(env.DB);
  const now = new Date().toISOString();
  const rowIds = rows.map(row => row.id);

  await db
    .update(commissionBatchTable)
    .set({
      processed: 3,
      processedAt: null,
      updatedAt: now,
      metadata: JSON.stringify({
        status: 'held_until_payout_qualification',
        heldAt: now,
        executionId
      })
    })
    .where(inArray(commissionBatchTable.id, rowIds));

  console.log(`[${executionId}] 지급 조건 미충족 커미션 보류: ${rows.length}건`);
}

async function releaseQualifiedHeldCommissions(
  env: Env,
  executionId: string,
  startDate?: string,
  endDate?: string
): Promise<number> {
  const db = drizzle(env.DB);
  const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  const conditions = [eq(commissionBatchTable.processed, 3)];

  if (startDate && endDate) {
    conditions.push(gte(commissionBatchTable.date, startDate));
    conditions.push(lte(commissionBatchTable.date, endDate));
  }

  const heldRows = await db
    .select({
      id: commissionBatchTable.id,
      userId: commissionBatchTable.userId,
      masterId: commissionBatchTable.masterId,
      commissionType: commissionBatchTable.commissionType,
      pointByCoin: commissionBatchTable.pointByCoin,
      pointBySubscription: commissionBatchTable.pointBySubscription
    })
    .from(commissionBatchTable)
    .where(and(...conditions));

  if (heldRows.length === 0) {
    return 0;
  }

  const { payableRows } = await partitionRowsByPayoutQualification(heldRows, env, executionId);
  if (payableRows.length === 0) {
    return 0;
  }

  const payableIds = payableRows.map(row => row.id);
  const payableByUser = aggregateRowsByUser(payableRows);
  const processingAt = new Date().toISOString();

  await db
    .update(commissionBatchTable)
    .set({
      processed: 2,
      processedAt: processingAt,
      updatedAt: processingAt,
      metadata: JSON.stringify({
        status: 'releasing_held_commission',
        processingStartedAt: processingAt,
        executionId
      })
    })
    .where(
      and(
        inArray(commissionBatchTable.id, payableIds),
        eq(commissionBatchTable.processed, 3)
      )
    );

  let totalPayoutAmount = 0;
  const successfulUserIds: string[] = [];
  const failedUsers: Array<{ userId: string; error: string; points: number }> = [];

  for (const payout of payableByUser.values()) {
    if (payout.totalPoints <= 0) continue;

    const payoutResult = await addPointsWithOptimisticLock(supabase, payout.userId, payout.totalPoints);
    if (payoutResult.success) {
      totalPayoutAmount = fromPointCents(toPointCents(totalPayoutAmount) + toPointCents(payout.totalPoints));
      successfulUserIds.push(payout.userId);
    } else {
      failedUsers.push({ userId: payout.userId, error: payoutResult.error, points: payout.totalPoints });
    }
  }

  if (successfulUserIds.length > 0) {
    await db
      .update(commissionBatchTable)
      .set({
        processed: 1,
        processedAt: new Date().toISOString()
      })
      .where(
        and(
          inArray(commissionBatchTable.id, payableIds),
          inArray(commissionBatchTable.userId, successfulUserIds),
          eq(commissionBatchTable.processed, 2)
        )
      );

    await updateReferralStructurePointsForCommissionIds(payableIds, env, executionId);
  }

  for (const failed of failedUsers) {
    await db
      .update(commissionBatchTable)
      .set({
        processed: 3,
        processedAt: null,
        updatedAt: new Date().toISOString(),
        metadata: JSON.stringify({
          status: 'held_release_failed',
          failureReason: failed.error,
          attemptedPoints: failed.points,
          executionId
        })
      })
      .where(
        and(
          inArray(commissionBatchTable.id, payableIds),
          eq(commissionBatchTable.userId, failed.userId),
          eq(commissionBatchTable.processed, 2)
        )
      );
  }

  return totalPayoutAmount;
}

async function updateReferralStructurePointsForCommissionIds(
  commissionIds: string[],
  env: Env,
  executionId: string
): Promise<void> {
  if (commissionIds.length === 0) return;

  const db = drizzle(env.DB);
  const rows = await db
    .select({
      userId: commissionBatchTable.userId,
      commissionType: commissionBatchTable.commissionType,
      pointByCoin: commissionBatchTable.pointByCoin,
      pointBySubscription: commissionBatchTable.pointBySubscription
    })
    .from(commissionBatchTable)
    .where(
      and(
        inArray(commissionBatchTable.id, commissionIds),
        eq(commissionBatchTable.processed, 1)
      )
    );

  const directPointUpdates = new Map<string, number>();
  const indirectPointUpdates = new Map<string, number>();

  for (const row of rows) {
    const actualPoints = fromPointCents(toPointCents(row.pointByCoin) + toPointCents(row.pointBySubscription));
    if (actualPoints <= 0) continue;

    if (row.commissionType === 'DIRECT') {
      directPointUpdates.set(row.userId, fromPointCents(toPointCents(directPointUpdates.get(row.userId)) + toPointCents(actualPoints)));
    } else if (row.commissionType === 'INDIRECT' || row.commissionType === 'NETWORK_LEVEL' || row.commissionType === 'MIDDLE_MANAGER') {
      indirectPointUpdates.set(row.userId, fromPointCents(toPointCents(indirectPointUpdates.get(row.userId)) + toPointCents(actualPoints)));
    }
  }

  for (const [userId, points] of directPointUpdates) {
    await db.update(referralStructureTable)
      .set({
        getDirectPoint: sql`COALESCE(${referralStructureTable.getDirectPoint}, 0.0) + ${points}`,
        updatedAt: new Date().toISOString()
      })
      .where(eq(referralStructureTable.userId, userId));
  }

  for (const [userId, points] of indirectPointUpdates) {
    await db.update(referralStructureTable)
      .set({
        getDownlinePoint: sql`COALESCE(${referralStructureTable.getDownlinePoint}, 0.0) + ${points}`,
        updatedAt: new Date().toISOString()
      })
      .where(eq(referralStructureTable.userId, userId));
  }

  console.log(`[${executionId}] 보류 해제 커미션 referral_structure 포인트 반영 완료: ${commissionIds.length}건`);
}

/**
 * Supabase로 실제 포인트 지급
 */
async function processPayoutToSupabase(
  batchId: string,
  env: Env,
  executionId: string
): Promise<number> {
  const db = drizzle(env.DB);
  const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);

  const pendingRows = await db
    .select({
      id: commissionBatchTable.id,
      userId: commissionBatchTable.userId,
      masterId: commissionBatchTable.masterId,
      commissionType: commissionBatchTable.commissionType,
      pointByCoin: commissionBatchTable.pointByCoin,
      pointBySubscription: commissionBatchTable.pointBySubscription
    })
    .from(commissionBatchTable)
    .where(
      and(
        eq(commissionBatchTable.batchId, batchId),
        eq(commissionBatchTable.processed, 0)
      )
    );

  if (pendingRows.length === 0) {
    return 0;
  }

  const { payableRows, heldRows } = await partitionRowsByPayoutQualification(pendingRows, env, executionId);

  if (heldRows.length > 0) {
    await markRowsAsHeld(heldRows, env, executionId);
  }

  if (payableRows.length === 0) {
    return 0;
  }

  const payableByUser = aggregateRowsByUser(payableRows);

  let totalPayoutAmount = 0;
  const successfulUserIds: string[] = [];
  const failedUsers: Array<{userId: string, error: string, points: number}> = [];
  
  for (const comm of payableByUser.values()) {
    const totalPoints = comm.totalPoints;
    
    if (totalPoints <= 0) continue;

    try {
      const processingAt = new Date().toISOString();
      await db
        .update(commissionBatchTable)
        .set({
          processed: 2,
          processedAt: processingAt,
          metadata: JSON.stringify({
            processingStartedAt: processingAt,
            attemptedPoints: totalPoints,
            executionId
          })
        })
        .where(
          and(
            eq(commissionBatchTable.batchId, batchId),
            eq(commissionBatchTable.userId, comm.userId),
            eq(commissionBatchTable.processed, 0)
          )
        );

      const payoutResult = await addPointsWithOptimisticLock(supabase, comm.userId as string, totalPoints);

      if (!payoutResult.success) {
        failedUsers.push({
          userId: comm.userId as string,
          error: payoutResult.error,
          points: totalPoints
        });
        continue;
      }

      totalPayoutAmount = fromPointCents(toPointCents(totalPayoutAmount) + toPointCents(totalPoints));
      successfulUserIds.push(comm.userId as string);
      
    } catch (error: any) {
      failedUsers.push({
        userId: comm.userId as string,
        error: `예외 발생: ${error.message || String(error)}`,
        points: totalPoints
      });
    }
  }

  // 3. ✅ 핵심 수정: INTEGER 1 사용한 벌크 UPDATE
  if (successfulUserIds.length > 0) {
    try {
      const processedAt = new Date().toISOString();
      
      const updateResult = await db
        .update(commissionBatchTable)
        .set({
          processed: 1,  // ✅ INTEGER 1 사용
          processedAt: processedAt
        })
        .where(
          and(
            eq(commissionBatchTable.batchId, batchId),
            inArray(commissionBatchTable.userId, successfulUserIds),
            eq(commissionBatchTable.processed, 2)
          )
        );
      
      console.log(`[${executionId}] 벌크 UPDATE 완료: 배치 ${batchId}, 대상 ${successfulUserIds.length}명`);
      
    } catch (bulkUpdateError: any) {
      console.error(`[${executionId}] 벌크 UPDATE 실패, 개별 재시도:`, bulkUpdateError);
      
      // 개별 재시도
      for (const userId of successfulUserIds) {
        try {
          await db
            .update(commissionBatchTable)
            .set({
              processed: 1,  // ✅ INTEGER 1 사용
              processedAt: new Date().toISOString()
            })
            .where(
              and(
                eq(commissionBatchTable.batchId, batchId),
                eq(commissionBatchTable.userId, userId),
                eq(commissionBatchTable.processed, 2)
              )
            );
        } catch (individualError: any) {
          // Supabase 지급은 이미 성공했으므로 processed=2 상태로 남겨
          // 자동 재시도 중복 지급을 차단한다. 운영자는 processing 상태를 수동 점검해야 한다.
          console.error(`[${executionId}] D1 processed 마감 실패 - 수동 점검 필요: ${userId}`, individualError);
        }
      }
    }
  }

  // 4. 실패자 처리
  if (failedUsers.length > 0) {
    for (const failed of failedUsers) {
      try {
        await db
          .update(commissionBatchTable)
          .set({
            processed: 0,  // ✅ INTEGER 0 사용
            processedAt: null,
            metadata: JSON.stringify({
              failureReason: failed.error,
              failureTime: new Date().toISOString(),
              attemptedPoints: failed.points,
              executionId: executionId
            })
          })
          .where(
            and(
              eq(commissionBatchTable.batchId, batchId),
              eq(commissionBatchTable.userId, failed.userId),
              eq(commissionBatchTable.processed, 2)
            )
          );
      } catch (metaError) {
        console.error(`[${executionId}] 실패자 메타데이터 기록 실패: ${failed.userId}`, metaError);
      }
    }
  }

  return totalPayoutAmount;
}

async function addPointsWithOptimisticLock(
  supabase: any,
  userId: string,
  pointsToAdd: number
): Promise<{ success: true } | { success: false; error: string }> {
  const MAX_ATTEMPTS = 5;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const { data: beforeUser, error: beforeError } = await supabase
      .from('users')
      .select('points')
      .eq('id', userId)
      .single();

    if (beforeError) {
      return { success: false, error: `사용자 조회 실패: ${beforeError.message}` };
    }

    const beforePoints = Number(beforeUser?.points || 0);
    const newPoints = fromPointCents(toPointCents(beforePoints) + toPointCents(pointsToAdd));

    const { data: updatedRows, error: updateError } = await supabase
      .from('users')
      .update({ points: newPoints })
      .eq('id', userId)
      .eq('points', beforePoints)
      .select('id');

    if (updateError) {
      return { success: false, error: `포인트 업데이트 실패: ${updateError.message}` };
    }

    if (updatedRows && updatedRows.length === 1) {
      return { success: true };
    }

    await new Promise(resolve => setTimeout(resolve, 100 * attempt));
  }

  return { success: false, error: '포인트 동시 업데이트 충돌로 재시도 한도를 초과했습니다.' };
}

function toPointCents(value: unknown): number {
  return Math.round(Number(value || 0) * 100);
}

function fromPointCents(cents: number): number {
  return cents / 100;
}

function normalizePayoutQualification(masterType: string, networkSettings: any) {
  const isBinary = masterType === 'BINARY_NETWORK';
  const configured = networkSettings?.payoutQualification
    || (isBinary ? undefined : networkSettings?.autoQualification);

  return {
    enabled: configured?.enabled ?? isBinary,
    memberCount: Number(configured?.memberCount ?? (isBinary ? 2 : 0)),
    countMode: configured?.countMode || 'direct'
  };
}

/**
 * 포스트별 정확한 시청 통계 업데이트 (commission_batch 기반)
 */
async function updatePostViewStats(
  viewRecords: GroupedViewRecord[],
  commissionResults: CommissionData[],
  env: Env,
  executionId: string,
  batchId: string  // 빈 문자열이면 전체 조회
): Promise<void> {
  
  const db = drizzle(env.DB);
  
  try {
    console.log(`[${executionId}] 포스트별 정확한 통계 업데이트 시작`);
    
    // ✅ 수정: batchId가 비어있지 않을 때만 필터링
    const conditions = [
      eq(commissionBatchTable.commissionType, 'CREATOR'),
      eq(commissionBatchTable.processed, 1),
      sql`${commissionBatchTable.postId} IS NOT NULL`
    ];
    
    if (batchId && batchId.trim() !== '') {
      conditions.push(eq(commissionBatchTable.batchId, batchId));
      console.log(`[${executionId}] 특정 배치만 조회: ${batchId}`);
    } else {
      console.log(`[${executionId}] 전체 배치 조회 (최종 집계)`);
    }
    
    const creatorCommissions = await db
      .select({
        postId: commissionBatchTable.postId,
        uploaderId: commissionBatchTable.userId,
        pointByCoin: commissionBatchTable.pointByCoin,
        pointBySubscription: commissionBatchTable.pointBySubscription,
        coinViews: commissionBatchTable.viewCountCoin,
        subscriptionViews: commissionBatchTable.viewCountSubscription
      })
      .from(commissionBatchTable)
      .where(and(...conditions));
    
    console.log(`[${executionId}] 배치 ${batchId || '전체'}에서 조회한 CREATOR 수수료: ${creatorCommissions.length}개`);
    
    // 포스트별로 그룹화 (기존 로직 유지)
    const postStatsMap = new Map<string, {
      uploaderId: string;
      totalCoinViews: number;
      totalSubscriptionViews: number;
      totalPoints: number;
    }>();

    creatorCommissions.forEach(commission => {
      if (!commission.postId) return;
      
      const postId = commission.postId;
      const existing = postStatsMap.get(postId) || {
        uploaderId: commission.uploaderId,
        totalCoinViews: 0,
        totalSubscriptionViews: 0,
        totalPoints: 0
      };
      
      existing.totalCoinViews += commission.coinViews || 0;
      existing.totalSubscriptionViews += commission.subscriptionViews || 0;
      existing.totalPoints += (commission.pointByCoin || 0) + (commission.pointBySubscription || 0);
      
      postStatsMap.set(postId, existing);
    });

    console.log(`[${executionId}] 포스트 통계 집계 완료: ${postStatsMap.size}개 포스트`);

    // 나머지 로직은 동일...
    const postIds = Array.from(postStatsMap.keys());
    const postChunks = chunkArray(postIds, STATS_UPDATE_BATCH_SIZE);
    
    let successCount = 0;
    let failCount = 0;

    for (const chunk of postChunks) {
      try {
        const updatePromises = chunk.map(async (postId) => {
          const stats = postStatsMap.get(postId)!;
          
          try {
            await db.insert(postViewStatsTable)
              .values({
                postId: postId,
                uploaderId: stats.uploaderId,
                premiumVideo: 0,
                coinViews: stats.totalCoinViews,
                subscriptionViews: stats.totalSubscriptionViews,
                getPoints: stats.totalPoints,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
              })
              .onConflictDoUpdate({
                target: [postViewStatsTable.postId],
                set: {
                  coinViews: sql`COALESCE(${postViewStatsTable.coinViews}, 0) + ${stats.totalCoinViews}`,
                  subscriptionViews: sql`COALESCE(${postViewStatsTable.subscriptionViews}, 0) + ${stats.totalSubscriptionViews}`,
                  getPoints: sql`COALESCE(${postViewStatsTable.getPoints}, 0.0) + ${stats.totalPoints}`,
                  updatedAt: new Date().toISOString()
                }
              });

            return { postId, success: true };
          } catch (error) {
            console.error(`[${executionId}] 포스트 ${postId} 개별 업데이트 실패:`, error);
            return { postId, success: false, error };
          }
        });
        
        const results = await Promise.all(updatePromises);
        
        results.forEach(result => {
          if (result.success) {
            successCount++;
          } else {
            failCount++;
          }
        });
        
      } catch (chunkError) {
        console.error(`[${executionId}] 포스트 통계 벌크 업데이트 청크 실패:`, chunkError);
        failCount += chunk.length;
        
        // 청크 실패 시 개별 재시도 (기존 로직 유지)
        for (const postId of chunk) {
          try {
            const stats = postStatsMap.get(postId)!;
            await db.insert(postViewStatsTable)
              .values({
                postId: postId,
                uploaderId: stats.uploaderId,
                premiumVideo: 0,
                coinViews: stats.totalCoinViews,
                subscriptionViews: stats.totalSubscriptionViews,
                getPoints: stats.totalPoints,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
              })
              .onConflictDoUpdate({
                target: [postViewStatsTable.postId],
                set: {
                  coinViews: sql`COALESCE(${postViewStatsTable.coinViews}, 0) + ${stats.totalCoinViews}`,
                  subscriptionViews: sql`COALESCE(${postViewStatsTable.subscriptionViews}, 0) + ${stats.totalSubscriptionViews}`,
                  getPoints: sql`COALESCE(${postViewStatsTable.getPoints}, 0.0) + ${stats.totalPoints}`,
                  updatedAt: new Date().toISOString()
                }
              });
            
            successCount++;
            failCount--;
            console.log(`[${executionId}] 포스트 ${postId} 개별 재시도 성공`);
          } catch (retryError) {
            console.error(`[${executionId}] 포스트 ${postId} 개별 재시도도 실패:`, retryError);
          }
        }
      }
    }
    
    console.log(`[${executionId}] 포스트별 정확한 통계 업데이트 완료: 성공 ${successCount}개, 실패 ${failCount}개`);
    
  } catch (error) {
    console.error(`[${executionId}] 포스트 통계 업데이트 실패:`, error);
  }
}

/**
 * 실패한 청크를 R2에 저장 (기존 함수 그대로)
 */
async function saveFailedChunkToR2(
  failedChunk: CommissionData[],
  env: Env,
  executionId: string
): Promise<void> {
  try {
    const timestamp = Date.now();
    const filePath = `failed-chunks/commission-${executionId}-${timestamp}.json`;
    
    await env.POINTS_BUCKET.put(filePath, JSON.stringify({
      executionId,
      timestamp: new Date().toISOString(),
      count: failedChunk.length,
      data: failedChunk
    }));
    
    console.log(`[${executionId}] 실패한 청크를 R2에 저장 완료: ${filePath}`);
  } catch (error) {
    console.error(`[${executionId}] 실패한 청크 R2 저장 오류:`, error);
  }
}

/**
 * 주간 요약 생성 함수
 */
async function generateWeeklySummary(
  targetDate: string,
  env: Env,
  executionId: string
): Promise<void> {
  
  const db = drizzle(env.DB);
  const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  
  try {
    // 기존 pointSettings 로드
    const cfStatsRecord = await db
      .select({ commissionData: cfStatsTable.commissionData })
      .from(cfStatsTable)
      .where(
        and(
          eq(cfStatsTable.period, 'weekly'),
          eq(cfStatsTable.date, targetDate)
        )
      )
      .get();
    
    let pointSettings: SystemPointSettings;
    if (cfStatsRecord?.commissionData) {
      const parsed = JSON.parse(cfStatsRecord.commissionData);
      pointSettings = parsed.pointSettings;
    } else {
      throw new Error('포인트 설정을 찾을 수 없습니다');
    }
    
    // 모든 처리 완료된 수수료 조회
    const allCommissionsRaw = await db
      .select()
      .from(commissionBatchTable)
      .where(
        and(
          eq(commissionBatchTable.date, targetDate),
          eq(commissionBatchTable.processed, 1)
        )
      );

    const allCommissions: CommissionData[] = allCommissionsRaw.map(commission => ({
      id: commission.id,
      userId: commission.userId,
      masterId: commission.masterId,
      date: commission.date,
      pointByCoin: commission.pointByCoin || 0,
      pointBySubscription: commission.pointBySubscription || 0,
      commissionType: commission.commissionType as CommissionType,
      viewCountCoin: commission.viewCountCoin || 0,
      viewCountSubscription: commission.viewCountSubscription || 0,
      batchId: commission.batchId,
      postId: commission.postId || undefined
    }));
    
    console.log(`[${executionId}] 주간 요약 생성: ${allCommissions.length}개 수수료 건`);
    
    // 개별 크리에이터 통계
    const individualCreatorCommissions = allCommissions.filter(
      c => c.commissionType === 'CREATOR' && !c.masterId
    );
    
    const individualCreators = {
      userCount: new Set(individualCreatorCommissions.map(c => c.userId)).size,
      coinViews: individualCreatorCommissions.reduce((sum, c) => sum + (c.viewCountCoin || 0), 0),
      subscriptionViews: individualCreatorCommissions.reduce((sum, c) => sum + (c.viewCountSubscription || 0), 0),
      coinPoints: individualCreatorCommissions.reduce((sum, c) => sum + (c.pointByCoin || 0), 0),
      subscriptionPoints: individualCreatorCommissions.reduce((sum, c) => sum + (c.pointBySubscription || 0), 0),
      totalPoints: individualCreatorCommissions.reduce((sum, c) => sum + (c.pointByCoin || 0) + (c.pointBySubscription || 0), 0)
    };
    
    // 영업팀별 통계
    const teamSummaries: any = {};
    const teamCommissions = allCommissions.filter(c => c.masterId);
    
    // 고유 masterId 목록 추출
    const masterIds = [...new Set(teamCommissions.map(c => c.masterId))].filter(Boolean) as string[];
    
    // 팀 타입 정보 조회
    const teamTypeMap = new Map<string, string>();
    
    if (masterIds.length > 0) {
      const { data: agencySettings } = await supabase
        .from('system_settings')
        .select('key, value')
        .in('key', masterIds.map(id => `agencySettings_${id}`));

      agencySettings?.forEach(setting => {
        try {
          const masterId = setting.key.replace('agencySettings_', '');
          const settingValue = typeof setting.value === 'string' 
            ? JSON.parse(setting.value) 
            : setting.value;
          
          const masterType = settingValue.masterType;
          
          // 팀 타입 매핑 (대소문자 구분 없이)
          let teamType = 'network'; // 기본값
          if (masterType?.toUpperCase() === 'HEADQUARTERS') {
            teamType = 'headquarter';
          } else if (masterType?.toUpperCase() === 'BINARY_NETWORK') {
            teamType = 'binary_network';
          } else if (masterType?.toUpperCase() === 'NETWORK') {
            teamType = 'network';
          }
          
          teamTypeMap.set(masterId, teamType);
          console.log(`[${executionId}] 팀 ${masterId} 타입: ${masterType} → ${teamType}`);
          
        } catch (error) {
          console.error(`팀 타입 파싱 오류 (${setting.key}):`, error);
        }
      });
    }
    
    // 팀별 통계 생성
    const teamGroups = new Map();
    teamCommissions.forEach(c => {
      const masterId = c.masterId!;
      if (!teamGroups.has(masterId)) teamGroups.set(masterId, []);
      teamGroups.get(masterId).push(c);
    });
    
    teamGroups.forEach((commissions, masterId) => {
      const creators = commissions.filter((c: any) => c.commissionType === 'CREATOR');
      const directs = commissions.filter((c: any) => c.commissionType === 'DIRECT');
      const indirects = commissions.filter((c: any) => c.commissionType === 'INDIRECT');
      
      const teamType = teamTypeMap.get(masterId) || 'network';
      
      // 팀 내 영업자별 통계
      const teamMemberStats = new Map<string, {
        userId: string;
        directPoints: number;
        indirectPoints: number;
        totalPoints: number;
        totalViews: number;
      }>();
      
      [...directs, ...indirects].forEach((c: any) => {
        const existing = teamMemberStats.get(c.userId) || {
          userId: c.userId,
          directPoints: 0,
          indirectPoints: 0,
          totalPoints: 0,
          totalViews: 0
        };
        
        const points = (c.pointByCoin || 0) + (c.pointBySubscription || 0);
        const views = (c.viewCountCoin || 0) + (c.viewCountSubscription || 0);
        
        if (c.commissionType === 'DIRECT') {
          existing.directPoints += points;
        } else if (c.commissionType === 'INDIRECT') {
          existing.indirectPoints += points;
        }
        existing.totalPoints += points;
        existing.totalViews += views;
        
        teamMemberStats.set(c.userId, existing);
      });
      
      const topTeamMembers = Array.from(teamMemberStats.values())
        .sort((a, b) => b.totalPoints - a.totalPoints)
        .slice(0, 10);
      
      teamSummaries[masterId] = {
        teamType,
        
        creators: {
          userCount: new Set(creators.map((c: any) => c.userId)).size,
          coinViews: creators.reduce((sum: number, c: any) => sum + (c.viewCountCoin || 0), 0),
          subscriptionViews: creators.reduce((sum: number, c: any) => sum + (c.viewCountSubscription || 0), 0),
          coinPoints: creators.reduce((sum: number, c: any) => sum + (c.pointByCoin || 0), 0),
          subscriptionPoints: creators.reduce((sum: number, c: any) => sum + (c.pointBySubscription || 0), 0),
          totalPoints: creators.reduce((sum: number, c: any) => sum + (c.pointByCoin || 0) + (c.pointBySubscription || 0), 0)
        },
        
        directReferrers: {
          userCount: new Set(directs.map((c: any) => c.userId)).size,
          coinViews: directs.reduce((sum: number, c: any) => sum + (c.viewCountCoin || 0), 0),
          subscriptionViews: directs.reduce((sum: number, c: any) => sum + (c.viewCountSubscription || 0), 0),
          coinPoints: directs.reduce((sum: number, c: any) => sum + (c.pointByCoin || 0), 0),
          subscriptionPoints: directs.reduce((sum: number, c: any) => sum + (c.pointBySubscription || 0), 0),
          totalPoints: directs.reduce((sum: number, c: any) => sum + (c.pointByCoin || 0) + (c.pointBySubscription || 0), 0)
        },
        
        indirectReferrers: {
          userCount: new Set(indirects.map((c: any) => c.userId)).size,
          coinViews: indirects.reduce((sum: number, c: any) => sum + (c.viewCountCoin || 0), 0),
          subscriptionViews: indirects.reduce((sum: number, c: any) => sum + (c.viewCountSubscription || 0), 0),
          coinPoints: indirects.reduce((sum: number, c: any) => sum + (c.pointByCoin || 0), 0),
          subscriptionPoints: indirects.reduce((sum: number, c: any) => sum + (c.pointBySubscription || 0), 0),
          totalPoints: indirects.reduce((sum: number, c: any) => sum + (c.pointByCoin || 0) + (c.pointBySubscription || 0), 0)
        },
        
        teamTotal: commissions.reduce((sum: number, c: any) => sum + (c.pointByCoin || 0) + (c.pointBySubscription || 0), 0),
        topMembers: topTeamMembers
      };
    });
    
    // 전체 합계
    const grandTotal = {
      totalUsers: new Set(allCommissions.map(c => c.userId)).size,
      totalCommissions: allCommissions.length,
      totalCoinViews: allCommissions.reduce((sum, c) => sum + (c.viewCountCoin || 0), 0),
      totalSubscriptionViews: allCommissions.reduce((sum, c) => sum + (c.viewCountSubscription || 0), 0),
      totalCoinPoints: allCommissions.reduce((sum, c) => sum + (c.pointByCoin || 0), 0),
      totalSubscriptionPoints: allCommissions.reduce((sum, c) => sum + (c.pointBySubscription || 0), 0),
      totalPoints: allCommissions.reduce((sum, c) => sum + (c.pointByCoin || 0) + (c.pointBySubscription || 0), 0)
    };
    
    // 포스트별 상세 분석
    const postAnalysis = await db
      .select({
        postId: commissionBatchTable.postId,
        uploaderId: commissionBatchTable.userId,
        masterId: commissionBatchTable.masterId,
        totalPoints: sql`SUM(COALESCE(${commissionBatchTable.pointByCoin}, 0) + COALESCE(${commissionBatchTable.pointBySubscription}, 0))`,
        totalCoinViews: sql`SUM(COALESCE(${commissionBatchTable.viewCountCoin}, 0))`,
        totalSubscriptionViews: sql`SUM(COALESCE(${commissionBatchTable.viewCountSubscription}, 0))`
      })
      .from(commissionBatchTable)
      .where(
        and(
          eq(commissionBatchTable.date, targetDate),
          eq(commissionBatchTable.processed, 1),
          eq(commissionBatchTable.commissionType, 'CREATOR'),
          sql`${commissionBatchTable.postId} IS NOT NULL`
        )
      )
      .groupBy(commissionBatchTable.postId, commissionBatchTable.userId, commissionBatchTable.masterId)
      .orderBy(sql`SUM(COALESCE(${commissionBatchTable.pointByCoin}, 0) + COALESCE(${commissionBatchTable.pointBySubscription}, 0)) DESC`);

    // 포스트 TOP 10
    const topPerformingPosts = postAnalysis.slice(0, 10).map(p => ({
      postId: p.postId!,
      uploaderId: p.uploaderId,
      masterId: p.masterId,
      totalPoints: Number(p.totalPoints || 0),
      totalViews: Number(p.totalCoinViews || 0) + Number(p.totalSubscriptionViews || 0)
    }));

    // 업로더별 집계
    const uploaderStatsMap = new Map<string, {
      uploaderId: string;
      masterId: string | null;
      totalPoints: number;
      totalViews: number;
      postCount: number;
    }>();

    postAnalysis.forEach(p => {
      const uploaderId = p.uploaderId;
      const existing = uploaderStatsMap.get(uploaderId) || {
        uploaderId,
        masterId: p.masterId,
        totalPoints: 0,
        totalViews: 0,
        postCount: 0
      };
      
      existing.totalPoints += Number(p.totalPoints || 0);
      existing.totalViews += Number(p.totalCoinViews || 0) + Number(p.totalSubscriptionViews || 0);
      existing.postCount += 1;
      
      uploaderStatsMap.set(uploaderId, existing);
    });

    const topUploaders = Array.from(uploaderStatsMap.values())
      .sort((a, b) => b.totalPoints - a.totalPoints)
      .slice(0, 10);

    const postAnalytics = {
      totalPosts: postAnalysis.length,
      creatorPosts: postAnalysis.filter(p => !p.masterId).length, // 추가
      teamPosts: postAnalysis.filter(p => p.masterId).length, // 추가
      totalPostPoints: postAnalysis.reduce((sum, p) => sum + Number(p.totalPoints || 0), 0),
      totalPostViews: postAnalysis.reduce((sum, p) => sum + Number(p.totalCoinViews || 0) + Number(p.totalSubscriptionViews || 0), 0),
      topPerformingPosts,
      topUploaders
    };

    // 최종 요약 생성
    const summary: WeeklyCommissionSummary = {
      period: {
        startDate: pointSettings.calculationPeriod.startDate,
        endDate: pointSettings.calculationPeriod.endDate,
        targetDate
      },
      pointSettings,
      individualCreators,
      teamSummaries,
      grandTotal,
      postAnalytics
    };
    
    // CF Stats 업데이트
    await db.insert(cfStatsTable)
      .values({
        period: 'weekly',
        date: targetDate,
        totalMinutes: null,
        totalRequests: null,
        topCountries: null,
        topPosts: null,
        topCreators: null,
        commissionData: JSON.stringify(summary),
        requestList: null
      })
      .onConflictDoUpdate({
        target: [cfStatsTable.period, cfStatsTable.date],
        set: {
          commissionData: JSON.stringify(summary)
        }
      });

    await env.POINTS_BUCKET.put(
      `commission-summaries/weekly/${targetDate}.json`,
      JSON.stringify({
        source: 'commission-worker',
        storedAt: new Date().toISOString(),
        summary
      })
    );
    
    console.log(`[${executionId}] 주간 정산 요약 저장 완료`);
    
  } catch (error) {
    console.error(`[${executionId}] 주간 요약 생성 실패:`, error);
    throw error;
  }
}

// 주차 계산 유틸 함수
function getWeekNumber(date: Date): number {
  const start = new Date(date.getFullYear(), 0, 1);
  const diff = date.getTime() - start.getTime();
  const oneWeek = 1000 * 60 * 60 * 24 * 7;
  return Math.floor(diff / oneWeek) + 1;
}

/**
 * 3개월 이상 된 commission_batch 데이터 백업 및 삭제
 */
async function cleanupOldCommissionData(
  env: Env,
  executionId: string
): Promise<void> {
  
  const db = drizzle(env.DB);
  
  try {
    // 3개월 전 날짜 계산
    const threeMonthsAgo = new Date();
    threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);
    const cutoffDate = threeMonthsAgo.toISOString().split('T')[0];
    
    console.log(`[${executionId}] 3개월 데이터 정리 시작: ${cutoffDate} 이전 데이터`);
    
    // 1. 삭제 대상 데이터 조회
    const oldCommissions = await db
      .select()
      .from(commissionBatchTable)
      .where(lt(commissionBatchTable.date, cutoffDate))
      .limit(1000); // 한 번에 1000개씩 처리
    
    if (oldCommissions.length === 0) {
      console.log(`[${executionId}] 정리할 오래된 데이터 없음`);
      return;
    }
    
    console.log(`[${executionId}] 정리 대상: ${oldCommissions.length}개 레코드`);
    
    // 2. R2에 백업
    const backupData = {
      backupDate: new Date().toISOString(),
      cutoffDate,
      executionId,
      recordCount: oldCommissions.length,
      data: oldCommissions
    };
    
    const backupFileName = `commission-backup-${cutoffDate}-${executionId}.json`;
    await env.POINTS_BUCKET.put(
      `commission-backups/${backupFileName}`,
      JSON.stringify(backupData, null, 2)
    );
    
    console.log(`[${executionId}] R2 백업 완료: ${backupFileName}`);
    
    // 3. D1에서 삭제
    const deletedIds = oldCommissions.map(c => c.id);
    const chunks = chunkArray(deletedIds, 100);
    
    let deletedCount = 0;
    for (const chunk of chunks) {
      const result = await db
        .delete(commissionBatchTable)
        .where(inArray(commissionBatchTable.id, chunk));
      
      deletedCount += chunk.length;
    }
    
    console.log(`[${executionId}] D1 삭제 완료: ${deletedCount}개 레코드`);
    
    // 4. 정리 결과 로그
    await saveLogDirectly('system', '3개월 데이터 정리 완료', {
      executionId,
      cutoffDate,
      backedUpRecords: oldCommissions.length,
      deletedRecords: deletedCount,
      backupFileName
    }, env, '/api/commission/cleanup-result');
    
  } catch (error: any) {
    console.error(`[${executionId}] 3개월 데이터 정리 실패:`, error);
    
    await saveLogDirectly('error', '3개월 데이터 정리 실패', {
      executionId,
      error: error.message || String(error),
      stack: error.stack
    }, env, '/api/commission/cleanup-error');
  }
}

/**
 * 정기적 데이터 정리 호출 (주간 요약 생성 후 실행)
 */
async function performWeeklyMaintenance(
  targetDate: string,
  env: Env,
  executionId: string
): Promise<void> {
  
  console.log(`[${executionId}] 주간 유지보수 작업 시작`);
  
  try {
    // 주간 요약 생성
    await generateWeeklySummary(targetDate, env, executionId);
    
    // 3개월 데이터 정리 (매주 일요일에만 실행)
    const targetDateObj = new Date(targetDate);
    if (targetDateObj.getDay() === 0) { // 일요일
      await cleanupOldCommissionData(env, executionId);
    }
    
    console.log(`[${executionId}] 주간 유지보수 작업 완료`);
    
  } catch (error) {
    console.error(`[${executionId}] 주간 유지보수 작업 실패:`, error);
  }
}
