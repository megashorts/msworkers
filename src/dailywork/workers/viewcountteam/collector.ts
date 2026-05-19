// src/dailywork/workers/viewcountteam/collector.ts

import { drizzle } from 'drizzle-orm/d1';
import { desc, eq, gt, sql, and } from 'drizzle-orm';
import { groupedViewsTable, referralStructureTable, NewReferralStructure } from '../../shared/schema';
import { Env } from '../../shared/types';
import { saveLogDirectly } from '../../shared/log-client';
import { nanoid } from 'nanoid';

// 개발용 초기값 설정
// 한번에 가져오는 쿼리 데이터 수 (개발: 6, 프로덕션: 500)
const QUERY_BATCH_SIZE = 6;
// 한번에 벌크 쓰기하는 데이터 수 (개발: 3, 프로덕션: 50)
const BULK_WRITE_SIZE = 3;
// 현재 워커에서 처리할 최대 청크 수 (개발: 2, 프로덕션: 5)
const MAX_CURRENT_CHUNKS = 2;

// 큐 메시지 타입 정의
export type ReadMessage = {
  mode: "read";
  date: string;
  lastProcessedId?: string;
  parentRequestId?: string;
  parentScheduleId?: string;
};

export type WriteMessage = {
  mode: "write";
  date: string;
  chunk: TeamUpdateData[];
  parentRequestId?: string;
  parentScheduleId?: string;
};

// 영업팀 업데이트 데이터 인터페이스
interface TeamUpdateData {
  userId: string;
  directViews: number;
  totalDownlineViews: number;
}

// 메모리 캐시된 추천인 구조
interface CachedReferralData {
  userId: string;
  uplineChain: string[];
}

/**
 * 영업팀 시청 실적 수집 함수 - 그룹화된 시청 기록을 읽어 영업팀별 실적을 업데이트
 * @param date 처리할 날짜
 * @param env 환경 변수
 * @param lastId 마지막으로 처리한 ID (페이지네이션용)
 * @returns 처리 결과
 */
export async function collectTeamViewStats(date: string, env: Env, lastId?: string) {
  // ✅ 1. 워커 실행 고유 ID 생성
  const executionId = nanoid(8);
  
  // ✅ 2. 워커 실행 시작 시간과 기본 정보 로그
  const startTime = Date.now();
  const startDateTime = new Date().toISOString();
  
  console.log(`[${executionId}] 영업팀 시청 실적 수집 시작 - ${date}, 시작ID: ${lastId || '처음부터'}`);
  
  // D1 데이터베이스 클라이언트 초기화
  const db = drizzle(env.DB);
  
  try {
    // ✅ 3. 추천인 구조 데이터를 메모리에 로드
    const referralLoadStartTime = Date.now();
    console.log(`[${executionId}] 추천인 구조 데이터 로드 시작`);
    
    const referralStructures = await db
      .select({
        userId: referralStructureTable.userId,
        uplineChain: referralStructureTable.uplineChain
      })
      .from(referralStructureTable);
    
    // 메모리 캐시 생성
    const referralCache = new Map<string, CachedReferralData>();
    
    referralStructures.forEach(structure => {
      // upline_chain 파싱: "/id1/id2/id3/" → ["id1", "id2", "id3"]
      const uplineChain = structure.uplineChain
        .split('/')
        .filter(id => id.length > 0);
      
      referralCache.set(structure.userId, {
        userId: structure.userId,
        uplineChain
      });
    });
    
    const referralLoadEndTime = Date.now();
    const referralLoadTime = referralLoadEndTime - referralLoadStartTime;
    
    console.log(`[${executionId}] 추천인 구조 데이터 로드 완료: ${referralCache.size}개 (${referralLoadTime}ms)`);
    
    // ✅ 4. 그룹화된 시청 기록 조회 시작
    const queryStartTime = Date.now();
    console.log(`[${executionId}] 그룹화된 시청 기록 조회 시작`);
    
    const conditions = [eq(groupedViewsTable.date, date)];
    if (lastId) {
      conditions.push(gt(groupedViewsTable.id, lastId));
    }

    const query = db
      .select({
        id: groupedViewsTable.id,
        referrerId: groupedViewsTable.referrerId,
        coinViewCount: groupedViewsTable.coinViewCount,
        subscriptionViewCount: groupedViewsTable.subscriptionViewCount
      })
      .from(groupedViewsTable)
      .where(and(...conditions))
      .orderBy(groupedViewsTable.id)
      .limit(QUERY_BATCH_SIZE);

    const groupedViews = await query;
    
    // ✅ 5. 데이터 조회 완료 로그
    const queryEndTime = Date.now();
    const queryExecutionTime = queryEndTime - queryStartTime;
    
    console.log(`[${executionId}] 데이터 조회 완료: ${groupedViews.length}개 (${queryExecutionTime}ms)`);
    
    // 시청 기록이 없을 경우 처리
    if (groupedViews.length === 0) {
      const endTime = Date.now();
      const totalExecutionTime = endTime - startTime;

      if (lastId) {
        console.log(`[${executionId}] 모든 데이터 처리 완료 (${totalExecutionTime}ms)`);
        
        await saveLogDirectly('system', '영업팀 시청 실적 수집 완료 - 모든 데이터 처리됨', {
          executionId,
          date,
          status: 'all_completed',
          totalRecordsProcessed: 0,
          executionTimeMs: totalExecutionTime,
          endTime: new Date().toISOString()
        }, env, '/api/viewcountteam/worker-complete');
        
        return {
          date,
          status: 'success',
          message: '모든 영업팀 시청 실적 처리 완료',
          executionTime: totalExecutionTime,
          executionId
        };
      }
      
      console.log(`[${executionId}] 처리할 데이터 없음 (${totalExecutionTime}ms)`);
      
      await saveLogDirectly('system', '3_ 영업팀 시청 실적 수집 완료 - 데이터 없음', {
        executionId,
        date,
        status: 'no_data',
        executionTimeMs: totalExecutionTime,
        endTime: new Date().toISOString()
      }, env, '/api/viewcountteam/worker-no-data');
      
      return {
        date,
        status: 'no_data',
        message: '처리할 그룹화된 시청 기록이 없어 처리를 종료합니다.',
        executionTime: totalExecutionTime,
        executionId
      };
    }
    
    const firstId = groupedViews[0].id;
    const lastProcessedId = groupedViews[groupedViews.length - 1].id;
    
    console.log(`[${executionId}] 배치 처리 - 첫ID: ${firstId}, 마지막ID: ${lastProcessedId}`);
    
    // ✅ 6. 영업팀 실적 집계 처리 시작
    const aggregationStartTime = Date.now();
    console.log(`[${executionId}] 영업팀 실적 집계 시작`);

    // 영업팀별 실적 집계 맵
    const teamStatsMap = new Map<string, TeamUpdateData>();
    
    let processedViews = 0;
    let skippedViews = 0;
    
    groupedViews.forEach(view => {
      const totalViews = view.coinViewCount + view.subscriptionViewCount;
      if (totalViews === 0) {
        skippedViews++;
        return;
      }
      
      processedViews++;
      
      // 추천인이 있는 경우만 처리
      if (view.referrerId) {
        // 직접 추천인 실적 업데이트
        updateTeamStats(teamStatsMap, view.referrerId, totalViews, 0);
        
        // 상위라인 실적 업데이트
        const referralData = referralCache.get(view.referrerId);
        if (referralData && referralData.uplineChain.length > 0) {
          referralData.uplineChain.forEach(uplineId => {
            updateTeamStats(teamStatsMap, uplineId, 0, totalViews);
          });
        }
      }
    });
    
    const teamUpdates = Array.from(teamStatsMap.values());
    
    const aggregationEndTime = Date.now();
    const aggregationExecutionTime = aggregationEndTime - aggregationStartTime;
    
    console.log(`[${executionId}] 집계 완료: ${processedViews}개 기록 처리, ${skippedViews}개 건너뜀 → ${teamUpdates.length}개 영업팀 업데이트 (${aggregationExecutionTime}ms)`);
    
    // ✅ 7. 업데이트 데이터를 청크로 분할
    const chunks: TeamUpdateData[][] = [];
    for (let i = 0; i < teamUpdates.length; i += BULK_WRITE_SIZE) {
      const chunk = teamUpdates.slice(i, i + BULK_WRITE_SIZE);
      chunks.push(chunk);
    }
    
    console.log(`[${executionId}] ${chunks.length}개 청크로 분할 완료`);
    
    // ✅ 8. 현재 워커에서 처리할 청크와 큐로 보낼 청크 분리
    const currentChunks = chunks.slice(0, MAX_CURRENT_CHUNKS);
    const queueChunks = chunks.slice(MAX_CURRENT_CHUNKS);
    
    console.log(`[${executionId}] 현재 처리: ${currentChunks.length}개, 큐 전송: ${queueChunks.length}개`);
    
    // ✅ 9. 현재 워커에서 청크 처리
    if (currentChunks.length > 0) {
      const currentProcessStartTime = Date.now();
      
      await processWriteChunks(currentChunks, date, executionId, env);
      
      const currentProcessEndTime = Date.now();
      const currentProcessTime = currentProcessEndTime - currentProcessStartTime;
      
      console.log(`[${executionId}] 현재 워커 처리 완료: ${currentChunks.length}개 청크 (${currentProcessTime}ms)`);
    }
    
    // ✅ 10. 큐로 나머지 청크 전송
    if (queueChunks.length > 0 && env.VIEWCOUNTTEAM_QUEUE) {
      const queueStartTime = Date.now();
      
      for (let i = 0; i < queueChunks.length; i++) {
        const chunk = queueChunks[i];
        const writeMessage: WriteMessage = {
          mode: "write",
          date,
          chunk,
          parentRequestId: executionId
        };
        
        await env.VIEWCOUNTTEAM_QUEUE.send(writeMessage);
      }
      
      const queueEndTime = Date.now();
      const queueTime = queueEndTime - queueStartTime;
      
      console.log(`[${executionId}] 큐 전송 완료: ${queueChunks.length}개 청크 (${queueTime}ms)`);
    }
    
    // ✅ 11. 처리 완료 종합 로그
    const totalExecutionTime = Date.now() - startTime;
    
    console.log(`[${executionId}] 영업팀 시청 실적 수집 완료 - 총 시간: ${totalExecutionTime}ms`);
    console.log(`[${executionId}] 기록 원본 ${groupedViews.length}개 → 영업팀 ${teamUpdates.length}개 → 청크 ${chunks.length}개`);
    
    // 모든 데이터 처리 완료 여부 확인
    const isComplete = groupedViews.length < QUERY_BATCH_SIZE;
    
    if (isComplete) {
      await saveLogDirectly('system', `영업팀 시청 실적 수집 결과: [${executionId}] 기록 원본 ${groupedViews.length}개 → 영업팀 ${teamUpdates.length}개 → 청크 ${chunks.length}개 → ${queueChunks.length}개 청크 큐 전송`, {
        executionId,
        date,
        status: 'success',
        processedRecords: groupedViews.length,
        updatedTeams: teamUpdates.length,
        processedChunks: currentChunks.length,
        queuedChunks: queueChunks.length,
        executionTimeMs: totalExecutionTime,
        performance: {
          queryTimeMs: queryExecutionTime,
          aggregationTimeMs: aggregationExecutionTime,
          referralLoadTimeMs: referralLoadTime
        },
        endTime: new Date().toISOString()
      }, env, '/api/viewcountteam/worker-success');
      
      return {
        date,
        status: 'success',
        message: '모든 영업팀 시청 실적 처리 완료',
        executionTime: totalExecutionTime,
        executionId
      };
    } else {
      return {
        date,
        status: 'continue',
        lastId: lastProcessedId,
        message: `${groupedViews.length}개의 그룹화된 시청 기록 처리 완료, 다음 배치 처리 필요`,
        executionTime: totalExecutionTime,
        executionId
      };
    }
    
  } catch (error: any) {
    const totalExecutionTime = Date.now() - startTime;
    
    console.error(`[${executionId}] 워커 실행 오류 (${totalExecutionTime}ms):`, error);
    
    await saveLogDirectly('error', '영업팀 시청 실적 수집 워커 실행 실패', {
      executionId,
      date,
      startId: lastId || null,
      error: error.message || String(error),
      stack: error.stack,
      executionTimeMs: totalExecutionTime,
      endTime: new Date().toISOString()
    }, env, '/api/viewcountteam/worker-error');
    
    throw error;
  }
}

/**
 * 영업팀 실적 통계 업데이트 헬퍼 함수
 */
function updateTeamStats(
  teamStatsMap: Map<string, TeamUpdateData>,
  userId: string,
  directViews: number,
  totalDownlineViews: number
): void {
  let teamStats = teamStatsMap.get(userId);
  
  if (!teamStats) {
    teamStats = {
      userId,
      directViews: 0,
      totalDownlineViews: 0
    };
    teamStatsMap.set(userId, teamStats);
  }
  
  teamStats.directViews += directViews;
  teamStats.totalDownlineViews += totalDownlineViews;
}

/**
 * 영업팀 실적 청크 처리 함수 - D1 데이터베이스에 UPDATE
 */
async function processWriteChunks(
  chunks: TeamUpdateData[][],
  date: string,
  executionId: string,
  env: Env
): Promise<void> {
  const db = drizzle(env.DB);
  const now = new Date().toISOString();
  
  let successfulChunks = 0;
  let failedChunks = 0;
  
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const chunkStartTime = Date.now();
    
    console.log(`[${executionId}] 청크 ${i + 1}/${chunks.length} 처리 시작 (${chunk.length}개 영업팀)`);
    
    const MAX_RETRIES = 3;
    let retryCount = 0;
    let success = false;
    
    while (retryCount < MAX_RETRIES && !success) {
      try {
        const exactStatsMap = await getExactTeamViewStats(db);

        for (const teamUpdate of chunk) {
          const exactStats = exactStatsMap.get(teamUpdate.userId) || {
            directViews: 0,
            totalDownlineViews: 0
          };

          await db
            .update(referralStructureTable)
            .set({
              directViews: exactStats.directViews,
              totalDownlineViews: exactStats.totalDownlineViews,
              updatedAt: now
            })
            .where(eq(referralStructureTable.userId, teamUpdate.userId));
        }
        
        success = true;
        successfulChunks++;
        
        const chunkEndTime = Date.now();
        const chunkExecutionTime = chunkEndTime - chunkStartTime;
        
        console.log(`[${executionId}] 청크 ${i + 1}/${chunks.length} 처리 완료 (${chunkExecutionTime}ms, 재시도: ${retryCount}회)`);
        
        if (retryCount > 0 || chunkExecutionTime > 5000) {
          await saveLogDirectly('system', '영업팀 실적 청크 처리 완료', {
            executionId,
            date,
            chunkIndex: i + 1,
            chunkSize: chunk.length,
            totalChunks: chunks.length,
            executionTimeMs: chunkExecutionTime,
            retries: retryCount
          }, env, '/api/viewcountteam/chunk-complete');
        }
        
      } catch (error) {
        retryCount++;
        
        console.error(`청크 ${i + 1}/${chunks.length} 처리 실패 (시도 ${retryCount}/${MAX_RETRIES}):`, error);
        
        const waitTime = Math.min(1000 * Math.pow(2, retryCount), 10000);
        await new Promise(resolve => setTimeout(resolve, waitTime));
      }
    }
    
    if (!success) {
      failedChunks++;
      await saveFailedChunkToR2(date, chunk, env, executionId);
      console.error(`[${executionId}] 청크 ${i + 1}/${chunks.length} 최종 실패`);
    }
  }
  
  console.log(`[${executionId}] 청크 처리 결과: 성공 ${successfulChunks}개, 실패 ${failedChunks}개`);
}

async function getExactTeamViewStats(
  db: ReturnType<typeof drizzle>
): Promise<Map<string, { directViews: number; totalDownlineViews: number }>> {
  const groupedByReferrer = await db
    .select({
      referrerId: groupedViewsTable.referrerId,
      totalViews: sql`SUM(${groupedViewsTable.coinViewCount} + ${groupedViewsTable.subscriptionViewCount})`
    })
    .from(groupedViewsTable)
    .where(sql`${groupedViewsTable.referrerId} IS NOT NULL`)
    .groupBy(groupedViewsTable.referrerId);

  const directViewsByUser = new Map<string, number>();
  groupedByReferrer.forEach(row => {
    if (row.referrerId) {
      directViewsByUser.set(row.referrerId, Number(row.totalViews || 0));
    }
  });

  const referralStructures = await db
    .select({
      userId: referralStructureTable.userId,
      uplineChain: referralStructureTable.uplineChain
    })
    .from(referralStructureTable);

  const result = new Map<string, { directViews: number; totalDownlineViews: number }>();

  referralStructures.forEach(structure => {
    result.set(structure.userId, {
      directViews: directViewsByUser.get(structure.userId) || 0,
      totalDownlineViews: 0
    });
  });

  referralStructures.forEach(structure => {
    const viewCount = directViewsByUser.get(structure.userId) || 0;
    if (viewCount === 0) return;

    const uplineChain = structure.uplineChain
      .split('/')
      .filter(id => id.length > 0);

    uplineChain.forEach(uplineId => {
      const existing = result.get(uplineId) || { directViews: 0, totalDownlineViews: 0 };
      existing.totalDownlineViews += viewCount;
      result.set(uplineId, existing);
    });
  });

  return result;
}

/**
 * 실패한 청크 데이터를 R2에 저장
 */
async function saveFailedChunkToR2(
  date: string,
  failedChunk: TeamUpdateData[],
  env: Env,
  executionId: string
): Promise<void> {
  try {
    const timestamp = Date.now();
    const filePath = `failed-chunks/${date}/viewcountteam-${executionId}-${timestamp}.json`;
    
    await env.POINTS_BUCKET.put(filePath, JSON.stringify({
      executionId,
      date,
      timestamp: new Date().toISOString(),
      count: failedChunk.length,
      data: failedChunk
    }));
    
    console.log(`[${executionId}] 실패한 청크를 R2에 저장 완료: ${filePath}`);
    
    await saveLogDirectly('system', '실패한 영업팀 실적 청크 R2 저장 완료', {
      executionId,
      date,
      filePath,
      count: failedChunk.length
    }, env, '/api/viewcountteam/failed-chunk-saved');
  } catch (error) {
    console.error(`[${executionId}] 실패한 청크 R2 저장 오류:`, error);
    
    await saveLogDirectly('error', '실패한 영업팀 실적 청크 R2 저장 실패', {
      executionId,
      date,
      error: error instanceof Error ? error.message : String(error)
    }, env, '/api/viewcountteam/failed-chunk-error');
  }
}
