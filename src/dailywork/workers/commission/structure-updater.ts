// src/dailywork/workers/commission/structure-updater.ts

import { drizzle } from 'drizzle-orm/d1';
import { sql, eq, inArray, and } from 'drizzle-orm';
import { referralStructureTable, commissionBatchTable } from '../../shared/schema';
import { Env } from '../../shared/types';
import { CommissionData, GroupedViewRecord } from './types';
import { chunkArray } from './utils';

/**
 * referral_structure 테이블의 통계 업데이트 
 * 실제 지급된 포인트만 누적하도록 개선
 */
export async function updateReferralStructureStats(
  commissionResults: CommissionData[],
  viewRecords: GroupedViewRecord[],
  env: Env,
  executionId: string
): Promise<void> {
  
  const db = drizzle(env.DB);
  
  try {
    console.log(`[${executionId}] referral_structure 통계 업데이트 시작 (시청 통계만 처리, 포인트는 지급 후 별도 처리)`);
    
    // 1. 직접 추천인 시청 통계 업데이트 (direct_views)
    await updateDirectViewsStats(viewRecords, db, executionId);
    
    // 2. 간접 하위라인 시청 통계 업데이트 (total_downline_views)
    await updateDownlineViewsStats(commissionResults, viewRecords, db, executionId);
    
    console.log(`[${executionId}] referral_structure 시청 통계 업데이트 완료 (포인트 누적은 지급 후 별도 처리)`);
    
  } catch (error) {
    console.error(`[${executionId}] referral_structure 업데이트 실패:`, error);
    throw error;
  }
}

/**
 * 실제 포인트 지급 후 referral_structure 포인트 누적 업데이트
 * 벌크 업데이트로 개선됨
 */
export async function updateReferralStructurePointsAfterPayout(
  batchId: string,
  env: Env,
  executionId: string
): Promise<void> {
  
  const db = drizzle(env.DB);
  
  try {
    console.log(`[${executionId}] 실제 지급 후 referral_structure 포인트 누적 업데이트 시작`);

    // 0. 벌크 업데이트를 위한 배치 처리
    const BULK_UPDATE_SIZE = 10; // // 영업자 포인트 벌크 업데이트 크기 (개발: 10, 프로덕션 권장: 25)
    
    // 1. 해당 배치의 처리 완료된 수수료 조회
    const processedCommissions = await db
      .select({
        userId: commissionBatchTable.userId,
        commissionType: commissionBatchTable.commissionType,
        pointByCoin: commissionBatchTable.pointByCoin,
        pointBySubscription: commissionBatchTable.pointBySubscription,
        masterId: commissionBatchTable.masterId
      })
      .from(commissionBatchTable)
      .where(
        and(
          eq(commissionBatchTable.batchId, batchId),
          eq(commissionBatchTable.processed, 1) // 실제 처리 완료된 것만
        )
      );
    
    console.log(`[${executionId}] 처리 완료된 수수료 조회: ${processedCommissions.length}개`);
    
    // 2. 직접/간접 수수료 분리 및 사용자별 합계 계산
    const directPointUpdates = new Map<string, number>();
    const indirectPointUpdates = new Map<string, number>();
    
    for (const commission of processedCommissions) {
      const actualPoints = (commission.pointByCoin || 0) + (commission.pointBySubscription || 0);
      
      if (actualPoints <= 0) continue;
      
      // 수수료 타입별 분류
      // if (commission.commissionType === 'DIRECT') {
      //   const existing = directPointUpdates.get(commission.userId) || 0;
      //   directPointUpdates.set(commission.userId, existing + actualPoints);
      // } else if (commission.commissionType === 'INDIRECT') {
      //   const existing = indirectPointUpdates.get(commission.userId) || 0;
      //   indirectPointUpdates.set(commission.userId, existing + actualPoints);
      // }

      if (commission.commissionType === 'DIRECT') {
        const existing = directPointUpdates.get(commission.userId) || 0;
        directPointUpdates.set(commission.userId, existing + actualPoints);
      } else if (commission.commissionType === 'INDIRECT' || 
                commission.commissionType === 'NETWORK_LEVEL' || 
                commission.commissionType === 'MIDDLE_MANAGER') {
        const existing = indirectPointUpdates.get(commission.userId) || 0;
        indirectPointUpdates.set(commission.userId, existing + actualPoints);
      }

      // CREATOR 타입은 영업자가 아니므로 제외
    }
    
    console.log(`[${executionId}] 포인트 누적 대상: 직접수수료 ${directPointUpdates.size}명, 간접수수료 ${indirectPointUpdates.size}명`);
  
    
    // 3-1. 직접 수수료 포인트 벌크 업데이트
    if (directPointUpdates.size > 0) {
      const directUserIds = Array.from(directPointUpdates.keys());
      const directChunks = chunkArray(directUserIds, BULK_UPDATE_SIZE);
      
      for (const chunk of directChunks) {
        try {
          // 트랜잭션으로 벌크 업데이트
          for (const userId of chunk) {
            const points = directPointUpdates.get(userId)!;
            await db.update(referralStructureTable)
              .set({
                getDirectPoint: sql`COALESCE(${referralStructureTable.getDirectPoint}, 0.0) + ${points}`,
                updatedAt: new Date().toISOString()
              })
              .where(eq(referralStructureTable.userId, userId));
          }
          
          console.log(`[${executionId}] 직접 포인트 벌크 업데이트 완료: ${chunk.length}명`);
        } catch (error) {
          console.error(`[${executionId}] 직접 포인트 벌크 업데이트 실패:`, error);
          
          // 실패 시 개별 업데이트로 재시도
          for (const userId of chunk) {
            try {
              const points = directPointUpdates.get(userId)!;
              await db.update(referralStructureTable)
                .set({
                  getDirectPoint: sql`COALESCE(${referralStructureTable.getDirectPoint}, 0.0) + ${points}`,
                  updatedAt: new Date().toISOString()
                })
                .where(eq(referralStructureTable.userId, userId));
              
              console.log(`[${executionId}] 영업자 ${userId} 직접 포인트 개별 업데이트: +${points}`);
            } catch (individualError) {
              console.error(`[${executionId}] 영업자 ${userId} 직접 포인트 개별 업데이트도 실패:`, individualError);
            }
          }
        }
      }
    }
    
    // 3-2. 간접 수수료 포인트 벌크 업데이트  
    if (indirectPointUpdates.size > 0) {
      const indirectUserIds = Array.from(indirectPointUpdates.keys());
      const indirectChunks = chunkArray(indirectUserIds, BULK_UPDATE_SIZE);
      
      for (const chunk of indirectChunks) {
        try {
          // 트랜잭션으로 벌크 업데이트
          for (const userId of chunk) {
            const points = indirectPointUpdates.get(userId)!;
            await db.update(referralStructureTable)
              .set({
                getDownlinePoint: sql`COALESCE(${referralStructureTable.getDownlinePoint}, 0.0) + ${points}`,
                updatedAt: new Date().toISOString()
              })
              .where(eq(referralStructureTable.userId, userId));
          }
          
          console.log(`[${executionId}] 간접 포인트 벌크 업데이트 완료: ${chunk.length}명`);
        } catch (error) {
          console.error(`[${executionId}] 간접 포인트 벌크 업데이트 실패:`, error);
          
          // 실패 시 개별 업데이트로 재시도
          for (const userId of chunk) {
            try {
              const points = indirectPointUpdates.get(userId)!;
              await db.update(referralStructureTable)
                .set({
                  getDownlinePoint: sql`COALESCE(${referralStructureTable.getDownlinePoint}, 0.0) + ${points}`,
                  updatedAt: new Date().toISOString()
                })
                .where(eq(referralStructureTable.userId, userId));
              
              console.log(`[${executionId}] 영업자 ${userId} 간접 포인트 개별 업데이트: +${points}`);
            } catch (individualError) {
              console.error(`[${executionId}] 영업자 ${userId} 간접 포인트 개별 업데이트도 실패:`, individualError);
            }
          }
        }
      }
    }
    
    console.log(`[${executionId}] referral_structure 포인트 누적 업데이트 완료`);
    
  } catch (error) {
    console.error(`[${executionId}] referral_structure 포인트 누적 업데이트 실패:`, error);
    throw error;
  }
}

/**
 * 직접 추천인 시청 통계 업데이트 (direct_views만 업데이트)
 */
async function updateDirectViewsStats(
  viewRecords: GroupedViewRecord[],
  db: any,
  executionId: string
): Promise<void> {
  
  // 직접 추천 관계 시청 수 집계
  const directViewsStats = new Map<string, { coinViews: number; subscriptionViews: number }>();
  
  viewRecords.forEach(record => {
    if (record.referrerId) {
      const existing = directViewsStats.get(record.referrerId) || { coinViews: 0, subscriptionViews: 0 };
      existing.coinViews += record.coinViewCount;
      existing.subscriptionViews += record.subscriptionViewCount;
      directViewsStats.set(record.referrerId, existing);
    }
  });
  
  console.log(`[${executionId}] 직접 추천인 시청 통계 업데이트: ${directViewsStats.size}명`);
  
  // 중복 방지: 같은 executionId로 이미 처리된 적이 있는지 체크
  for (const [userId, stats] of directViewsStats) {
    const totalViews = stats.coinViews + stats.subscriptionViews;
    
    try {
      // 현재 값 조회
      const currentData = await db
        .select({ 
          directViews: referralStructureTable.directViews,
          updatedAt: referralStructureTable.updatedAt 
        })
        .from(referralStructureTable)
        .where(eq(referralStructureTable.userId, userId))
        .get();
      
      // 같은 시간대(1분 이내)에 업데이트된 경우 스킵
      if (currentData?.updatedAt) {
        const lastUpdate = new Date(currentData.updatedAt);
        const now = new Date();
        const diffMinutes = (now.getTime() - lastUpdate.getTime()) / (1000 * 60);
        
        if (diffMinutes < 1) {
          console.log(`[${executionId}] 직접 추천인 ${userId} 최근 업데이트로 스킵 (${diffMinutes.toFixed(2)}분 전)`);
          continue;
        }
      }
      
      await db.update(referralStructureTable)
        .set({
          directViews: sql`COALESCE(${referralStructureTable.directViews}, 0) + ${totalViews}`,
          updatedAt: new Date().toISOString()
        })
        .where(eq(referralStructureTable.userId, userId));
      
      console.log(`[${executionId}] 직접 추천인 ${userId} 시청 통계: +${totalViews}건`);
    } catch (error) {
      console.error(`[${executionId}] 직접 추천인 ${userId} 업데이트 실패:`, error);
    }
  }
}

/**
 * 간접 하위라인 시청 통계 업데이트 (total_downline_views만 업데이트)
 */
async function updateDownlineViewsStats(
  commissionResults: CommissionData[],
  viewRecords: GroupedViewRecord[],
  db: any,
  executionId: string
): Promise<void> {
  
  const downlineViewsStats = new Map<string, { coinViews: number; subscriptionViews: number }>();
  
  commissionResults
    .filter(commission => commission.commissionType === 'INDIRECT')
    .forEach(commission => {
      const existing = downlineViewsStats.get(commission.userId) || { coinViews: 0, subscriptionViews: 0 };
      existing.coinViews += commission.viewCountCoin || 0;
      existing.subscriptionViews += commission.viewCountSubscription || 0;
      downlineViewsStats.set(commission.userId, existing);
    });
  
  console.log(`[${executionId}] 간접 하위라인 시청 통계 업데이트: ${downlineViewsStats.size}명`);
  
  for (const [userId, stats] of downlineViewsStats) {
    const totalViews = stats.coinViews + stats.subscriptionViews;
    
    try {
      // 중복 방지 로직 동일
      const currentData = await db
        .select({ 
          totalDownlineViews: referralStructureTable.totalDownlineViews,
          updatedAt: referralStructureTable.updatedAt 
        })
        .from(referralStructureTable)
        .where(eq(referralStructureTable.userId, userId))
        .get();
      
      if (currentData?.updatedAt) {
        const lastUpdate = new Date(currentData.updatedAt);
        const now = new Date();
        const diffMinutes = (now.getTime() - lastUpdate.getTime()) / (1000 * 60);
        
        if (diffMinutes < 1) {
          console.log(`[${executionId}] 간접 하위라인 ${userId} 최근 업데이트로 스킵`);
          continue;
        }
      }
      
      await db.update(referralStructureTable)
        .set({
          totalDownlineViews: sql`COALESCE(${referralStructureTable.totalDownlineViews}, 0) + ${totalViews}`,
          updatedAt: new Date().toISOString()
        })
        .where(eq(referralStructureTable.userId, userId));
      
      console.log(`[${executionId}] 간접 하위라인 ${userId} 시청 통계: +${totalViews}건`);
    } catch (error) {
      console.error(`[${executionId}] 간접 하위라인 ${userId} 업데이트 실패:`, error);
    }
  }
}

/**
 * 전체 멤버 카운트 업데이트 (선택적)
 */
export async function updateMemberCounts(
  masterId: string,
  env: Env,
  executionId: string
): Promise<void> {
  
  const db = drizzle(env.DB);
  
  try {
    // 각 영업자의 하위 멤버 수 재계산
    const members = await db
      .select({
        userId: referralStructureTable.userId,
        downlineUsers: referralStructureTable.downlineUsers,
        downlineMemberCount: referralStructureTable.downlineMemberCount
      })
      .from(referralStructureTable)
      .where(eq(referralStructureTable.masterId, masterId));
    
    for (const member of members) {
      let downlineCount = 0;
      try {
        const downlineArray = JSON.parse(member.downlineUsers || '[]');
        downlineCount = Array.isArray(downlineArray) ? downlineArray.length : 0;
      } catch (error) {
        console.error(`Downline users 파싱 오류 (${member.userId}):`, error);
      }
      
      // 변경이 있는 경우만 업데이트
      if (downlineCount !== (member.downlineMemberCount || 0)) {
        await db.update(referralStructureTable)
          .set({
            downlineMemberCount: downlineCount,
            updatedAt: new Date().toISOString()
          })
          .where(eq(referralStructureTable.userId, member.userId));
      }
    }
    
    console.log(`[${executionId}] 멤버 카운트 업데이트 완료: ${members.length}명`);
    
  } catch (error) {
    console.error(`[${executionId}] 멤버 카운트 업데이트 실패:`, error);
    throw error;
  }
}

