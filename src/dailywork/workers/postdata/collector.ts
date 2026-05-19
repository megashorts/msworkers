// src/dailywork/workers/postdata/collector.ts

import { drizzle } from 'drizzle-orm/d1';
import { desc, eq, gt, sql, and } from 'drizzle-orm';
import { groupedViewsTable, postViewStatsTable, NewPostViewStat } from '../../shared/schema';
import { Env } from '../../shared/types';
import { saveLogDirectly } from '../../shared/log-client';
import { nanoid } from 'nanoid';

// 개발용 초기값 설정
// 한번에 가져오는 쿼리 데이터 수 (개발: 8, 프로덕션: 2000)
const QUERY_BATCH_SIZE = 4;
// 한번에 벌크 쓰기하는 데이터 수 (개발: 2, 프로덕션: 40)
const BULK_WRITE_SIZE = 2;
// 현재 워커에서 처리할 최대 청크 수 (개발: 2, 프로덕션: 5)
const MAX_CURRENT_CHUNKS = 3;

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
  chunk: [string, number, number][]; // [postId, coinViews, subscriptionViews]
  parentRequestId?: string;
  parentScheduleId?: string;
};

// 포스트 집계 데이터 인터페이스
interface PostAggregation {
  postId: string;
  uploaderId: string;
  coinViews: number;
  subscriptionViews: number;
}

/**
 * 포스트 시청 통계 수집 함수 - 그룹화된 시청 기록을 읽어 포스트별로 집계하는 함수
 * @param date 처리할 날짜
 * @param env 환경 변수
 * @param lastId 마지막으로 처리한 ID (페이지네이션용)
 * @returns 처리 결과
 */
export async function collectPostStats(date: string, env: Env, lastId?: string) {
  // ✅ 1. 워커 실행 고유 ID 생성 (각 워커 실행을 구분하기 위함)
  const executionId = nanoid(8); // 8자리 고유 ID
  
  // ✅ 2. 워커 실행 시작 시간과 기본 정보 로그
  const startTime = Date.now();
  const startDateTime = new Date().toISOString();
  
  console.log(`[${executionId}] 포스트 통계 collectPostStats 수집 시작 - ${date}, 시작ID: ${lastId || '처음부터'}`);
  
  // ✅ 3. 워커 실행 시작 로그 저장
  // await saveLogDirectly('system', `[${executionId}] 포스트 통계 수집 시작 - ${date}, 시작ID: ${lastId || '처음부터'}`, {
  //   executionId,
  //   date,
  //   startId: lastId || null,
  //   startTime: startDateTime,
  //   batchSize: QUERY_BATCH_SIZE,
  //   bulkWriteSize: BULK_WRITE_SIZE
  // }, env, '/api/postdata/worker-start');

  // D1 데이터베이스 클라이언트 초기화
  const db = drizzle(env.DB);
  
  try {
    // ✅ 4. 그룹화된 시청 기록 조회 시작 로그
    const queryStartTime = Date.now();
    console.log(`[${executionId}] 그룹화된 시청 기록 조회 시작`);
    
    // 조건을 배열로 만들고, 마지막에 and(...)로 묶어서 한 번에 where에 넘김
    const conditions = [eq(groupedViewsTable.date, date)];
    if (lastId) {
      conditions.push(gt(groupedViewsTable.id, lastId));
    }

    const query = db
      .select({
        id: groupedViewsTable.id,
        uploaderId: groupedViewsTable.uploaderId,
        postId: groupedViewsTable.postId,
        coinViewCount: groupedViewsTable.coinViewCount,
        subscriptionViewCount: groupedViewsTable.subscriptionViewCount
      })
      .from(groupedViewsTable)
      .where(and(...conditions))
      .orderBy(groupedViewsTable.id)
      .limit(QUERY_BATCH_SIZE);

    // 쿼리 실행
    const groupedViews = await query;
    
    // ✅ 5. 데이터 조회 완료 로그
    const queryEndTime = Date.now();
    const queryExecutionTime = queryEndTime - queryStartTime;
    
    console.log(`[${executionId}] 데이터 조회 완료: ${groupedViews.length}개 (${queryExecutionTime}ms)`);
    
    // 시청 기록이 없을 경우 이후 작업을 하지 않고 로그만 남기고 종료
    if (groupedViews.length === 0) {
      const endTime = Date.now();
      const totalExecutionTime = endTime - startTime;

      // 마지막 ID가 있으면 모든 데이터를 처리한 것으로 간주
      if (lastId) {
        console.log(`[${executionId}] 모든 데이터 처리 완료 (${totalExecutionTime}ms)`);
        
        await saveLogDirectly('system', '2_ 포스트 통계 수집 완료 - 모든 데이터 처리됨', {
          executionId,
          date,
          status: 'all_completed',
          totalRecordsProcessed: 0,
          executionTimeMs: totalExecutionTime,
          endTime: new Date().toISOString()
        }, env, '/api/postdata/worker-complete');
        
        return {
          date,
          status: 'success',
          message: '모든 포스트 통계 처리 완료',
          executionTime: totalExecutionTime,
          executionId
        };
      }
      
      console.log(`[${executionId}] 처리할 데이터 없음 (${totalExecutionTime}ms)`);
      
      await saveLogDirectly('system', '2_ 포스트 통계 수집 완료 - 데이터 없음', {
        executionId,
        date,
        status: 'no_data',
        executionTimeMs: totalExecutionTime,
        endTime: new Date().toISOString()
      }, env, '/api/postdata/worker-no-data');
      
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
    
    // ✅ 8. 포스트별 집계 처리 시작 로그
    const aggregationStartTime = Date.now();
    // console.log(`[${executionId}] 포스트별 집계 시작`);

    // 포스트별 시청 통계 집계
    const postAggregationMap = new Map<string, PostAggregation>();
    
    groupedViews.forEach(view => {
      let aggregation = postAggregationMap.get(view.postId);
      
      if (!aggregation) {
        aggregation = {
          postId: view.postId,
          uploaderId: view.uploaderId,
          coinViews: 0,
          subscriptionViews: 0
        };
        postAggregationMap.set(view.postId, aggregation);
      }
      
      aggregation.coinViews += view.coinViewCount;
      aggregation.subscriptionViews += view.subscriptionViewCount;
    });
    
    const postAggregations = Array.from(postAggregationMap.values());
    
    const aggregationEndTime = Date.now();
    const aggregationExecutionTime = aggregationEndTime - aggregationStartTime;
    
    console.log(`[${executionId}] 집계 완료: ${groupedViews.length}개 기록 → ${postAggregations.length}개 포스트 (${aggregationExecutionTime}ms)`);
    
    // 집계 결과를 청크로 분할
    const chunks: [string, number, number][][] = [];
    for (let i = 0; i < postAggregations.length; i += BULK_WRITE_SIZE) {
      const chunk = postAggregations.slice(i, i + BULK_WRITE_SIZE);
      const chunkData: [string, number, number][] = chunk.map(post => [
        post.postId,
        post.coinViews,
        post.subscriptionViews
      ]);
      chunks.push(chunkData);
    }
    
    console.log(`[${executionId}] ${chunks.length}개 청크로 분할 완료`);
    
    // ✅ 10. 현재 워커에서 처리할 청크와 큐로 보낼 청크 분리
    const currentChunks = chunks.slice(0, MAX_CURRENT_CHUNKS);
    const queueChunks = chunks.slice(MAX_CURRENT_CHUNKS);
    
    console.log(`[${executionId}] 현재 처리: ${currentChunks.length}개, 큐 전송: ${queueChunks.length}개`);
    
    // ✅ 11. 현재 워커에서 청크 처리
    if (currentChunks.length > 0) {
      const currentProcessStartTime = Date.now();
      
      await processWriteChunks(currentChunks, date, executionId, env);
      
      const currentProcessEndTime = Date.now();
      const currentProcessTime = currentProcessEndTime - currentProcessStartTime;
      
      console.log(`[${executionId}] 현재 워커 처리 완료: ${currentChunks.length}개 청크 (${currentProcessTime}ms)`);
    }
    
    // ✅ 12. 큐로 나머지 청크 전송 (쓰기 모드만)
    if (queueChunks.length > 0 && env.POSTDATA_QUEUE) {
      const queueStartTime = Date.now();
      
      for (let i = 0; i < queueChunks.length; i++) {
        const chunk = queueChunks[i];
        const writeMessage: WriteMessage = {
          mode: "write",
          date,
          chunk,
          parentRequestId: executionId
        };
        
        await env.POSTDATA_QUEUE.send(writeMessage);
      }
      
      const queueEndTime = Date.now();
      const queueTime = queueEndTime - queueStartTime;
      
      console.log(`[${executionId}] 큐 전송 완료: ${queueChunks.length}개 청크 (${queueTime}ms)`);
      
      // await saveLogDirectly('system', `[${executionId}] : ${queueChunks.length}개 포스트 통계 청크 큐 전송 완료`, {
      //   executionId,
      //   date,
      //   queueChunkCount: queueChunks.length,
      //   queueTimeMs: queueTime
      // }, env, '/api/postdata/queue-chunks-sent');
    }
    
    // ✅ 13. 처리 완료 종합 로그
    const totalExecutionTime = Date.now() - startTime;
    
    console.log(`[${executionId}] 포스트 통계 수집 완료 - 총 시간: ${totalExecutionTime}ms`);
    console.log(`[${executionId}] 기록 원본 ${groupedViews.length}개 → 포스트 ${postAggregations.length}개 → 청크 ${chunks.length}개`);
    
    // 모든 데이터 처리 완료 여부 확인
    const isComplete = groupedViews.length < QUERY_BATCH_SIZE;
    
    if (isComplete) {
      // ✅ 14. 모든 처리 완료 로그
      await saveLogDirectly('system', `2_ 모든 포스트 통계처리 완료
         : [${executionId}] 기록 원본 ${groupedViews.length}개 → 포스트 ${postAggregations.length}개 → 청크 ${chunks.length}개 → ${queueChunks.length}개 청크 큐 전송`, {
        executionId,
        date,
        status: 'success',
        processedRecords: groupedViews.length,
        createdPosts: postAggregations.length,
        processedChunks: currentChunks.length,
        queuedChunks: queueChunks.length,
        executionTimeMs: totalExecutionTime,
        performance: {
          queryTimeMs: queryExecutionTime,
          aggregationTimeMs: aggregationExecutionTime
        },
        endTime: new Date().toISOString()
      }, env, '/api/postdata/worker-success');
      
      return {
        date,
        status: 'success',
        message: '모든 포스트 통계 처리 완료',
        executionTime: totalExecutionTime,
        executionId
      };
    } else {
      // ✅ 15. 계속 처리 필요 - 다음 배치 읽기 요청
      // await saveLogDirectly('system', `[${executionId}] 포스트 통계 배치 처리 완료 / 계속 처리 필요`, {
      //   executionId,
      //   date,
      //   status: 'continue',
      //   processedRecords: groupedViews.length,
      //   createdPosts: postAggregations.length,
      //   processedChunks: currentChunks.length,
      //   queuedChunks: queueChunks.length,
      //   nextStartId: lastProcessedId,
      //   executionTimeMs: totalExecutionTime,
      //   performance: {
      //     queryTimeMs: queryExecutionTime,
      //     aggregationTimeMs: aggregationExecutionTime
      //   },
      //   endTime: new Date().toISOString()
      // }, env, '/api/postdata/worker-continue');
      
      // 🔥 중요: 여기서는 다음 배치 읽기 큐 메시지를 보내지 않음
      // index.ts에서 result.status === 'continue'일 때만 보내도록 함
      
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
    
    await saveLogDirectly('error', '포스트 통계 수집 워커 실행 실패', {
      executionId,
      date,
      startId: lastId || null,
      error: error.message || String(error),
      stack: error.stack,
      executionTimeMs: totalExecutionTime,
      endTime: new Date().toISOString()
    }, env, '/api/postdata/worker-error');
    
    throw error;
  }
}

/**
 * 포스트 통계 청크 처리 함수 - D1 데이터베이스에 UPSERT
 */
async function processWriteChunks(
  chunks: [string, number, number][][], 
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
    
    console.log(`[${executionId}] 청크 ${i + 1}/${chunks.length} 처리 시작 (${chunk.length}개 포스트)`);
    
    const MAX_RETRIES = 3;
    let retryCount = 0;
    let success = false;
    let lastError;
    
    while (retryCount < MAX_RETRIES && !success) {
      try {
        for (const [postId, coinViews, subscriptionViews] of chunk) {
          const exactStats = await getExactPostViewStats(postId, db);
          const existingRecord = await db
            .select()
            .from(postViewStatsTable)
            .where(eq(postViewStatsTable.postId, postId))
            .limit(1);
          
          if (existingRecord.length > 0) {
            await db
              .update(postViewStatsTable)
              .set({
                uploaderId: exactStats.uploaderId,
                coinViews: exactStats.coinViews,
                subscriptionViews: exactStats.subscriptionViews,
                updatedAt: now
              })
              .where(eq(postViewStatsTable.postId, postId));
          } else {
            const newRecord: NewPostViewStat = {
              postId,
              uploaderId: exactStats.uploaderId,
              premiumVideo: 0,
              coinViews: exactStats.coinViews,
              subscriptionViews: exactStats.subscriptionViews,
              getPoints: 0,
              updatedAt: now,
              createdAt: now
            };
            
            await db.insert(postViewStatsTable).values(newRecord);
          }
        }
        
        success = true;
        successfulChunks++;
        
        const chunkEndTime = Date.now();
        const chunkExecutionTime = chunkEndTime - chunkStartTime;
        
        console.log(`[${executionId}] 청크 ${i + 1}/${chunks.length} 처리 완료 (${chunkExecutionTime}ms, 재시도: ${retryCount}회)`);
        
        if (retryCount > 0 || chunkExecutionTime > 5000) {
          await saveLogDirectly('system', '재시도 청크 처리 완료', {
            executionId,
            date,
            chunkIndex: i + 1,
            chunkSize: chunk.length,
            totalChunks: chunks.length,
            executionTimeMs: chunkExecutionTime,
            retries: retryCount
          }, env, '/api/postdata/chunk-complete');
        }
        
      } catch (error) {
        lastError = error;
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

async function getExactPostViewStats(
  postId: string,
  db: ReturnType<typeof drizzle>
): Promise<{ uploaderId: string; coinViews: number; subscriptionViews: number }> {
  const result = await db
    .select({
      uploaderId: groupedViewsTable.uploaderId,
      coinViews: sql`SUM(${groupedViewsTable.coinViewCount})`,
      subscriptionViews: sql`SUM(${groupedViewsTable.subscriptionViewCount})`
    })
    .from(groupedViewsTable)
    .where(eq(groupedViewsTable.postId, postId))
    .groupBy(groupedViewsTable.uploaderId)
    .limit(1);

  return {
    uploaderId: result[0]?.uploaderId || 'unknown',
    coinViews: Number(result[0]?.coinViews || 0),
    subscriptionViews: Number(result[0]?.subscriptionViews || 0)
  };
}

/**
 * 실패한 청크 데이터를 R2에 저장
 */
async function saveFailedChunkToR2(
  date: string, 
  failedChunk: [string, number, number][], 
  env: Env, 
  executionId: string
): Promise<void> {
  try {
    const timestamp = Date.now();
    const filePath = `failed-chunks/${date}/postdata-${executionId}-${timestamp}.json`;
    
    await env.POINTS_BUCKET.put(filePath, JSON.stringify({
      executionId,
      date,
      timestamp: new Date().toISOString(),
      count: failedChunk.length,
      data: failedChunk
    }));
    
    console.log(`[${executionId}] 실패한 청크를 R2에 저장 완료: ${filePath}`);
    
    await saveLogDirectly('system', '실패한 청크 R2 저장 완료', {
      executionId,
      date,
      filePath,
      count: failedChunk.length
    }, env, '/api/postdata/failed-chunk-saved');
  } catch (error) {
    console.error(`[${executionId}] 실패한 청크 R2 저장 오류:`, error);
    
    await saveLogDirectly('error', '실패한 청크 R2 저장 실패', {
      executionId,
      date,
      error: error instanceof Error ? error.message : String(error)
    }, env, '/api/postdata/failed-chunk-error');
  }
}
