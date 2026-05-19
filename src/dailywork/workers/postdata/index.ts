// src/dailywork/workers/postdata/index.ts

import { Env, ScheduledEvent } from '../../shared/types';
import { getKoreanYesterday, corsHeaders, isAuthorizedWorkerRequest, unauthorizedWorkerResponse, workerAuthHeaders } from '../../shared/utils';
import { collectPostStats, ReadMessage, WriteMessage } from './collector';
import { saveLogDirectly } from '../../shared/log-client';
import { nanoid } from 'nanoid';
import { drizzle } from 'drizzle-orm/d1';
import { eq, sql } from 'drizzle-orm';
import { postViewStatsTable, groupedViewsTable, NewPostViewStat } from '../../shared/schema';

// 벌크 쓰기 처리 함수 - 큐에서 받은 청크 데이터를 D1에 저장
async function processWriteChunk(
  chunk: [string, number, number][], // [postId, coinViews, subscriptionViews]
  date: string,
  executionId: string,
  env: Env
): Promise<void> {
  const db = drizzle(env.DB);
  const now = new Date().toISOString();
  
  console.log(`[${executionId}] 쓰기 청크 처리 시작: ${chunk.length}개 포스트`);
  
  const chunkStartTime = Date.now();
  
  // 최대 재시도 횟수 설정
  const MAX_RETRIES = 3;
  let retryCount = 0;
  let success = false;
  let lastError;
  
  // 재시도 로직으로 안정성 확보
  while (retryCount < MAX_RETRIES && !success) {
    try {
      // 각 포스트에 대해 UPSERT 처리 (있으면 업데이트, 없으면 삽입)
      for (const [postId, coinViews, subscriptionViews] of chunk) {
        const exactStats = await getExactPostViewStats(postId, db);
        // 기존 포스트 통계 데이터가 있는지 확인
        const existingRecord = await db
          .select()
          .from(postViewStatsTable)
          .where(eq(postViewStatsTable.postId, postId))
          .limit(1);
        
        if (existingRecord.length > 0) {
          // 기존 데이터가 있으면 authoritative grouped_views 합계로 대체
          await db
            .update(postViewStatsTable)
            .set({
              uploaderId: exactStats.uploaderId,
              coinViews: exactStats.coinViews,
              subscriptionViews: exactStats.subscriptionViews,
              updatedAt: now // 업데이트 시간 갱신
            })
            .where(eq(postViewStatsTable.postId, postId));
        } else {
          // 새 데이터면 INSERT - authoritative grouped_views 합계로 생성
          const newRecord: NewPostViewStat = {
            postId,
            uploaderId: exactStats.uploaderId,
            premiumVideo: 0, // 기본값
            coinViews: exactStats.coinViews,
            subscriptionViews: exactStats.subscriptionViews,
            getPoints: 0, // 기본값
            updatedAt: now,
            createdAt: now
          };
          
          await db.insert(postViewStatsTable).values(newRecord);
        }
      }
      
      success = true;
      
      const chunkEndTime = Date.now();
      const chunkExecutionTime = chunkEndTime - chunkStartTime;
      
      console.log(`[${executionId}] 쓰기 청크 처리 완료 (${chunkExecutionTime}ms, 재시도: ${retryCount}회)`);
      
      // 재시도가 있었거나 실행 시간이 오래 걸린 경우 로그 저장
      if (retryCount > 0 || chunkExecutionTime > 5000) {
        await saveLogDirectly('system', '쓰기 청크 처리 완료', {
          executionId,
          date,
          chunkSize: chunk.length,
          executionTimeMs: chunkExecutionTime,
          retries: retryCount
        }, env, '/api/postdata/write-chunk-complete');
      }
      
    } catch (error) {
      lastError = error;
      retryCount++;
      
      console.error(`쓰기 청크 처리 실패 (시도 ${retryCount}/${MAX_RETRIES}):`, error);
      
      // 재시도 전 지수 백오프로 대기 (1초, 2초, 4초...)
      const waitTime = Math.min(1000 * Math.pow(2, retryCount - 1), 10000); // 최대 10초
      await new Promise(resolve => setTimeout(resolve, waitTime));
    }
  }
  
  // 모든 재시도 후에도 실패한 경우 오류 처리
  if (!success) {
    console.error(`[${executionId}] 쓰기 청크 최종 실패`);
    
    // 실패한 청크를 R2에 저장
    await saveFailedChunkToR2(date, chunk, env, executionId);
    
    await saveLogDirectly('error', '쓰기 청크 처리 최종 실패', {
      executionId,
      date,
      chunkSize: chunk.length,
      error: lastError instanceof Error ? lastError.message : String(lastError),
      retries: retryCount
    }, env, '/api/postdata/write-chunk-failed');
    
    throw lastError;
  }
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

// 실패한 청크 데이터를 R2 스토리지에 백업 저장
async function saveFailedChunkToR2(
  date: string, 
  failedChunk: [string, number, number][], 
  env: Env, 
  executionId: string
): Promise<void> {
  try {
    if (!env.POINTS_BUCKET) {
      console.error(`[${executionId}] POINTS_BUCKET이 설정되지 않았습니다.`);
      return;
    }
    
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

// 공통 처리 함수 - 수동 실행과 워커 호출에서 공통으로 사용
async function processPostDataCollection(
  targetDate: string,
  env: Env,
  context: {
    executionId: string;
    executionType: 'manual' | 'worker_call';
    triggeredBy?: string;
    origin?: string;
    userAgent?: string;
  },
  lastId?: string,
  ctx?: ExecutionContext 
) {
  const { executionId, executionType, triggeredBy, origin, userAgent } = context;
  const startTime = Date.now();
  
  try {
    console.log(`[${executionId}] ${executionType} 포스트 데이터 수집 시작 - 날짜: ${targetDate}, 시작ID: ${lastId || '처음부터'}`);
    
    // 환경 변수 확인
    console.log(`[${executionId}] 환경 변수 확인:`);
    console.log(`  - DB: ${env.DB ? '설정됨' : '없음'}`);
    console.log(`  - POSTDATA_QUEUE: ${env.POSTDATA_QUEUE ? '설정됨' : '없음'}`);
    console.log(`  - VIEWCOUNTTEAM_WORKER: ${env.VIEWCOUNTTEAM_WORKER ? '설정됨' : '없음'}`);
    
    // 실행 시작 로그 저장
    console.log(`[${executionId}] 시작 로그 저장 중...`);
    
    await saveLogDirectly('system', `2_ [${executionId}] ${executionType} 포스트 데이터 수집 시작 - ${targetDate}`, {
      executionId,
      executionType,
      date: targetDate,
      startId: lastId || null,
      triggeredBy: triggeredBy || null,
      requestTime: new Date().toISOString(),
      userAgent,
      origin
    }, env, `/api/postdata-worker/${executionType}-start`);
    
    console.log(`[${executionId}] 시작 로그 저장 완료`);
    
    // collectPostStats 함수 확인
    if (typeof collectPostStats !== 'function') {
      console.error(`[${executionId}] collectPostStats 함수가 정의되지 않았습니다`);
      throw new Error('collectPostStats 함수가 정의되지 않았습니다');
    }
    
    // 포스트 통계 수집 워커 실행
    const workerStartTime = Date.now();
    console.log(`[${executionId}] collectPostStats 함수 호출 시작...`);
    
    const result = await collectPostStats(targetDate, env, lastId);
    
    const workerEndTime = Date.now();
    const workerExecutionTime = workerEndTime - workerStartTime;
    
    console.log(`[${executionId}] 포스트 통계 수집 워커 실행 완료 - 소요시간: ${workerExecutionTime}ms, 상태: ${result.status}`);
    console.log(`[${executionId}] 워커 실행 결과:`, result);

    // continue 상태일 때 큐에 다음 읽기 메시지 전송
    if (result.status === 'continue') {
      console.log(`[${executionId}] continue 상태 - 큐 메시지 전송 시작`);
      
      if (env.POSTDATA_QUEUE) {
        try {
          const queueStartTime = Date.now();
          
          const readMessage: ReadMessage = {
            mode: "read",
            date: targetDate,
            lastProcessedId: result.lastId,
            parentRequestId: executionId
          };
          
          console.log(`[${executionId}] 큐 메시지 전송 중:`, readMessage);
          
          await env.POSTDATA_QUEUE.send(readMessage);
          
          const queueEndTime = Date.now();
          const queueExecutionTime = queueEndTime - queueStartTime;
          
          console.log(`[${executionId}] POSTDATA_QUEUE 읽기 메시지 전송 (${queueExecutionTime}ms): lastId=${result.lastId}`);
          
        } catch (queueError) {
          console.error(`[${executionId}] 큐 메시지 전송 실패:`, queueError);
          
          // 큐 전송 실패 로그
          await saveLogDirectly('error', '큐 메시지 전송 실패', {
            executionId,
            executionType,
            date: targetDate,
            error: queueError instanceof Error ? queueError.message : String(queueError),
            lastId: result.lastId
          }, env, `/api/postdata-worker/${executionType}-queue-error`);
          
          throw queueError;
        }
      } else {
        console.error(`[${executionId}] POSTDATA_QUEUE 바인딩이 설정되지 않았습니다.`);
        
        await saveLogDirectly('error', 'POSTDATA_QUEUE 바인딩 없음', {
          executionId,
          executionType,
          date: targetDate
        }, env, `/api/postdata-worker/${executionType}-queue-binding-error`);
        
        throw new Error('POSTDATA_QUEUE 바인딩이 설정되지 않았습니다.');
      }
    }
    
    // 포스트 데이터 수집 워커 처리 완료거나 데이터 없으면 다음 워커 호출
    if (
      result.status === 'success' ||
      result.status === 'none' ||
      result.status === 'no_data'
    ) {
      console.log(`[${executionId}] ${result.status} 상태 - 다음 워커 호출 시작`);
      
      console.log(`[${executionId}] ctx 존재 여부:`, !!ctx);

      // await callViewcountteamWorker(targetDate, executionId, executionType, env);
      if (ctx) {
        ctx.waitUntil(
          callViewcountteamWorker(targetDate, executionId, executionType, env).catch((error) => {
            console.error(`[${executionId}] 다음 워커 호출 오류:`, error);
          })
        );
      } else {
        // ctx 없으면 그냥 await 처리하거나 catch만
        await callViewcountteamWorker(targetDate, executionId, executionType, env);
        console.log(`ctx 아닌 await로 callPostDataWorker 호출`);
      }
      
      console.log(`[${result.status}] ${executionType} 다음 워커 호출. 날짜: ${targetDate}`);
    }

    // 최종 완료 로그
    const totalExecutionTime = Date.now() - startTime;
    
    console.log(`[${executionId}] ${executionType} 실행 완료 - 총 소요시간: ${totalExecutionTime}ms`);
    
    await saveLogDirectly('system', `2_ [${executionId}] ${executionType} 실행 완료 - 총 소요시간: ${totalExecutionTime}ms`, {
      executionId,
      executionType,
      date: targetDate,
      finalStatus: result.status,
      totalExecutionTimeMs: totalExecutionTime,
      workerExecutionTimeMs: workerExecutionTime,
      triggeredBy: triggeredBy || null,
      workerExecutionId: result.executionId || 'unknown'
    }, env, `/api/postdata-worker/${executionType}-complete`);
    
    return {
      ...result,
      executionId,
      totalExecutionTime
    };
    
  } catch (error) {
    const totalExecutionTime = Date.now() - startTime;
    
    console.error(`[${executionId}] processPostDataCollection 오류 (${totalExecutionTime}ms):`, error);
    console.error(`[${executionId}] 오류 스택:`, error instanceof Error ? error.stack : 'No stack');
    
    // 오류 로그 저장
    await saveLogDirectly('error', `processPostDataCollection 실행 오류`, {
      executionId,
      executionType,
      date: targetDate,
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
      totalExecutionTimeMs: totalExecutionTime,
      triggeredBy: triggeredBy || null
    }, env, `/api/postdata-worker/${executionType}-function-error`);
    
    throw error; // 상위로 오류 전파
  }
}

// 팀카운트 워커 호출 공통 함수
async function callViewcountteamWorker(
  targetDate: string, 
  executionId: string, 
  executionType: 'manual' | 'schedule' | 'worker_call',
  env: Env
) {
  try {
    console.log(`[${executionId}] 포스트 데이터 수집 워커 완료, 팀시청기록 카운트 워커 호출 시작`);
    
    if (env.VIEWCOUNTTEAM_WORKER) {
      const viewcountteamStartTime = Date.now();
      
      const request = new Request('https://viewcount-team-worker.msdevcm.workers.dev/record-daily-views', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...workerAuthHeaders(env)
        },
        body: JSON.stringify({ 
          date: targetDate,
          // triggeredBy: executionId
          mode: 'start'
        })
      });
      
      const response = await env.VIEWCOUNTTEAM_WORKER.fetch(request);
      const workerEndTime = Date.now();
      const workerExecutionTime = workerEndTime - viewcountteamStartTime;
      
      if (response.ok) {
        const postResult = await response.json();
        console.log(`[${executionId}] 팀시청기록 카운트수집 워커 호출 성공 (${workerExecutionTime}ms):`, postResult);
        
      } else {
        const errorText = await response.text();
        console.error(`[${executionId}] 팀시청기록 카운트 수집 워커 호출 실패 (${workerExecutionTime}ms):`, errorText);
        
        // 후속 워커 호출 실패 로그
        await saveLogDirectly('error', '팀시청기록 카운트 워커 호출 실패', {
          executionId,
          executionType,
          date: targetDate,
          postWorkerExecutionTimeMs: workerExecutionTime,
          error: errorText,
          responseStatus: response.status
        }, env, `/api/postdata-worker/${executionType}-post-worker-error`);
      }

    } else {
      console.warn(`[${executionId}] POSTDATA_WORKER가 정의되지 않았습니다.`);
      
      await saveLogDirectly('error', 'VIEWCOUNTTEAM_WORKER 바인딩 없음', {
        executionId,
        executionType,
        date: targetDate
      }, env, `/api/postdata-worker/${executionType}-post-worker-binding-error`);
    }
  } catch (error) {
    console.error(`[${executionId}] 팀시청기록 카운트 워커 호출 오류:`, error);
    
    await saveLogDirectly('error', '팀시청기록 카운트 워커 호출 오류', {
      executionId,
      executionType,
      date: targetDate,
      error: error instanceof Error ? error.message : String(error)
    }, env, `/api/postdata-worker/${executionType}-post-worker-exception`);
  }
}


export default {
  // 수동 실행 및 다른 워커에서 호출하는 엔드포인트
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const requestId = nanoid(8);
    const requestStartTime = Date.now();
    
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || 'https://megashorts.com';
    
    console.log(`2_ [${requestId}] 포스트 통계 요청 시작: ${request.method} ${url.pathname}`);
    
    console.log(`[${requestId}] === 포스트데이터 워커 요청 시작 ===`);
    console.log(`[${requestId}] Method: ${request.method}`);
    console.log(`[${requestId}] URL: ${request.url}`);
    console.log(`[${requestId}] Pathname: ${url.pathname}`);
    console.log(`[${requestId}] Headers:`, Object.fromEntries(request.headers.entries()));

    // CORS 프리플라이트 요청 처리
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders(origin) });
    }
    
    try {

      // 포스트 데이터 수집 엔드포인트 - viewgroup 워커나 수동 실행에서 호출
      if (url.pathname.endsWith('/record-daily-views') && request.method === 'POST') {
        if (!isAuthorizedWorkerRequest(request, env)) {
          return unauthorizedWorkerResponse(origin);
        }

      
        console.log('[CHECK] /record-daily-views POST 요청 감지됨');

        try {
          // 요청 본문 복제 (한 번만 읽을 수 있으므로)
          const requestText = await request.text();
          console.log(`[${requestId}] 요청 본문 원본:`, requestText);
          
          let requestBody: { date?: string; lastId?: string; triggeredBy?: string; } = {};
          
          // JSON 파싱 시도
          if (requestText) {
            try {
              requestBody = JSON.parse(requestText);
              console.log(`[${requestId}] JSON 파싱 성공:`, requestBody);
            } catch (jsonError) {
              console.error(`[${requestId}] JSON 파싱 실패:`, jsonError);
              // JSON 파싱 실패 시 빈 객체로 계속 진행
            }
          }
          
          const params = new URLSearchParams(url.search);
          const dateParam = params.get('date') || requestBody.date;
          const targetDate = dateParam || getKoreanYesterday(); // 날짜가 없으면 전일 처리
          const lastId = params.get('lastId') || requestBody.lastId;
          const triggeredBy = requestBody.triggeredBy; // viewgroup 워커에서 전달한 실행 ID

          console.log(`[${requestId}] 파싱된 파라미터:`);
          console.log(`  - date: ${dateParam} -> targetDate: ${targetDate}`);
          console.log(`  - lastId: ${lastId}`);
          console.log(`  - triggeredBy: ${triggeredBy}`);
          console.log(`  - requestBody:`, JSON.stringify(requestBody));
          
          // 필수 환경 변수 확인
          if (!env.DB) {
            console.error(`[${requestId}] DB 바인딩이 없습니다`);
            throw new Error('DB 바인딩이 설정되지 않았습니다');
          }
          
          console.log(`[${requestId}] 공통 처리 함수 호출 시작`);
          
          // 공통 처리 함수 호출
          const result = await processPostDataCollection(targetDate, env, {
            executionId: requestId,
            executionType: triggeredBy ? 'worker_call' : 'manual', // 호출 주체에 따라 구분
            triggeredBy,
            origin,
            userAgent: request.headers.get('User-Agent') || 'unknown'
          }, lastId, ctx);
          
          console.log(`[${requestId}] 공통 처리 함수 완료:`, result);
          
          // 성공 응답 반환
          return new Response(
            JSON.stringify({
              success: true,
              data: result,
              timestamp: new Date().toISOString()
            }),
            { 
              headers: {
                'Content-Type': 'application/json',
                ...corsHeaders(origin)
              }
            }
          );
          
        } catch (error: any) {
          const totalRequestTime = Date.now() - requestStartTime;
          
          console.error(`[${requestId}] 포스트 데이터 수집 오류 (${totalRequestTime}ms):`, error);
          console.error(`[${requestId}] 오류 스택:`, error.stack);
          
          // API 오류 로그
          await saveLogDirectly('error', '포스트 데이터 수집 요청 실패', {
            executionId: requestId,
            error: error.message || String(error),
            stack: error.stack,
            totalExecutionTimeMs: totalRequestTime,
            endTime: new Date().toISOString()
          }, env, '/api/postdata-worker/request-error');
          
          // 오류 응답 반환
          return new Response(
            JSON.stringify({
              success: false,
              error: error.message || String(error),
              executionId: requestId,
              totalExecutionTime: totalRequestTime,
              timestamp: new Date().toISOString()
            }),
            { 
              status: 500,
              headers: {
                'Content-Type': 'application/json',
                ...corsHeaders(origin)
              }
            }
          );
        }
      }
      
      // 404 응답 반환 - 요청한 엔드포인트가 없는 경우
      const totalRequestTime = Date.now() - requestStartTime;
      console.log(`[${requestId}] 404 - 요청한 엔드포인트 없음 (${totalRequestTime}ms): ${url.pathname}`);
      
      return new Response(
        JSON.stringify({
          success: false,
          error: 'Not found',
          path: url.pathname,
          method: request.method,
          executionId: requestId,
          timestamp: new Date().toISOString()
        }),
        { 
          status: 404,
          headers: {
            'Content-Type': 'application/json',
            ...corsHeaders(origin)
          }
        }
      );
    } catch (error) {
      const totalRequestTime = Date.now() - requestStartTime;
      
      console.error(`[${requestId}] 요청 처리 오류 (${totalRequestTime}ms):`, error);
      console.error(`[${requestId}] 전체 오류 스택:`, error instanceof Error ? error.stack : 'No stack');
      
      // 500 응답 반환
      return new Response(
        JSON.stringify({
          success: false,
          error: 'Internal server error',
          details: error instanceof Error ? error.message : String(error),
          executionId: requestId,
          totalExecutionTime: totalRequestTime,
          timestamp: new Date().toISOString()
        }),
        { 
          status: 500,
          headers: {
            'Content-Type': 'application/json',
            ...corsHeaders(origin)
          }
        }
      );
    }
  },
  
  // 큐 메시지 처리 - 읽기와 쓰기 모드를 구분하여 처리
  async queue(batch: MessageBatch<ReadMessage | WriteMessage>, env: Env, ctx: ExecutionContext): Promise<void> {
    const batchId = nanoid(8);
    const batchStartTime = Date.now();
    
    console.log(`[${batchId}] 큐 메시지 배치 수신: ${batch.messages.length}개의 메시지`);
    
    let successCount = 0;
    let failCount = 0;
    
    // 배치의 각 메시지를 순차적으로 처리
    for (let i = 0; i < batch.messages.length; i++) {
      const message = batch.messages[i];
      const messageStartTime = Date.now();
      
      try {
        const messageBody = message.body;
        const messageId = messageBody.parentRequestId || nanoid(6);
        
        console.log(`[${batchId}-${messageId}] 큐 메시지 ${i + 1}/${batch.messages.length} 처리 시작 (모드: ${messageBody.mode})`);
        
        if (messageBody.mode === 'read') {
          // 읽기 모드: 그룹화된 시청 기록을 읽어서 포스트별로 집계
          const readMessage = messageBody as ReadMessage;
          
          console.log(`[${batchId}-${messageId}] 읽기 모드 처리: date=${readMessage.date}, lastId=${readMessage.lastProcessedId || '없음'}`);
          
          const workerStartTime = Date.now();
          const result = await collectPostStats(readMessage.date, env, readMessage.lastProcessedId);
          
          const workerEndTime = Date.now();
          const workerExecutionTime = workerEndTime - workerStartTime;
          const messageExecutionTime = workerEndTime - messageStartTime;
          
          console.log(`[${batchId}-${messageId}] 포스트 통계 수집 완료 (워커: ${workerExecutionTime}ms, 전체: ${messageExecutionTime}ms):`, result);
          
          // 결과에 따른 후속 처리
          if (result.status === 'continue') {
            // 더 처리할 데이터가 있으면 다음 읽기 메시지를 큐에 전송
            if (env.POSTDATA_QUEUE) {
              const queueSendTime = Date.now();
              
              const nextReadMessage: ReadMessage = {
                mode: "read",
                date: readMessage.date,
                lastProcessedId: result.lastId,
                parentRequestId: messageId
              };
              
              await env.POSTDATA_QUEUE.send(nextReadMessage);
              
              const queueSendEndTime = Date.now();
              const queueSendExecutionTime = queueSendEndTime - queueSendTime;
              
              console.log(`[${batchId}-${messageId}] 다음 배치 처리 위해 큐에 전송 (${queueSendExecutionTime}ms): lastId=${result.lastId}`);
            }
          } else if (result.status === 'success' || result.status === 'none' || result.status === 'no_data') {
            // ✅ 수정: 모든 데이터 처리 완료 시 다음 워커 호출
            console.log(`[${batchId}-${messageId}] 포스트 데이터 처리 완료 - 다음 워커 호출 시작`);
            
            console.log(`ctx 존재 여부:`, !!ctx);

            if (ctx) {
              ctx.waitUntil(
                callViewcountteamWorker(readMessage.date, `${batchId}-${messageId}`, 'schedule', env).catch((error) => {
                  console.error(`[${batchId}-${messageId}] 다음 워커 호출 오류:`, error);
                })
              );
            } else {
              // ctx 없으면 그냥 await 처리
              await callViewcountteamWorker(readMessage.date, `${batchId}-${messageId}`, 'schedule', env).catch(console.error);
              console.log(`[${batchId}-${messageId}] ctx 없이 await로 다음 워커 호출 완료`);
            }
            
            console.log(`[${batchId}-${messageId}] ${result.status} 상태로 다음 워커 호출 완료. 날짜: ${readMessage.date}`);
            
            // 완료 로그 저장
            await saveLogDirectly('system', '큐 읽기 처리 및 다음 워커 호출 완료', {
              batchId,
              messageId,
              date: readMessage.date,
              status: result.status,
              message: result.message || 'no message',
              workerExecutionTimeMs: workerExecutionTime,
              messageExecutionTimeMs: messageExecutionTime,
              workerExecutionId: result.executionId || 'unknown'
            }, env, '/api/postdata-worker/queue-read-complete');
          }
          
        } else if (messageBody.mode === 'write') {
          // 쓰기 모드: 집계된 청크 데이터를 D1 데이터베이스에 저장
          const writeMessage = messageBody as WriteMessage;
          
          console.log(`[${batchId}-${messageId}] 쓰기 모드 처리: ${writeMessage.chunk.length}개 포스트`);
          
          const writeStartTime = Date.now();
          await processWriteChunk(writeMessage.chunk, writeMessage.date, `${batchId}-${messageId}`, env);
          
          const writeEndTime = Date.now();
          const writeExecutionTime = writeEndTime - writeStartTime;
          const messageExecutionTime = writeEndTime - messageStartTime;
          
          console.log(`[${batchId}-${messageId}] 쓰기 처리 완료 (쓰기: ${writeExecutionTime}ms, 전체: ${messageExecutionTime}ms)`);
        }
        
        successCount++;
        
      } catch (error) {
        const messageExecutionTime = Date.now() - messageStartTime;
        
        console.error(`[${batchId}] 큐 메시지 처리 오류 (${messageExecutionTime}ms):`, error);
        
        await saveLogDirectly('error', '큐 메시지 처리 오류', { 
          batchId,
          messageIndex: i + 1,
          error: error instanceof Error ? error.message : String(error),
          messageBody: message.body,
          executionTimeMs: messageExecutionTime
        }, env, '/api/postdata-worker/queue-message-error');
        
        failCount++;
      }
    }
    
    const batchEndTime = Date.now();
    const batchExecutionTime = batchEndTime - batchStartTime;
    
    console.log(`[${batchId}] 큐 읽기 / 쓰기 배치 처리 완료 (${batchExecutionTime}ms): 성공 ${successCount}개, 실패 ${failCount}개`);
    
    // 배치 처리 완료 로그
    await saveLogDirectly('system', `2_ [${batchId}] 큐 읽기 또는 쓰기 배치 처리 완료 (${batchExecutionTime}ms): 성공 ${successCount}개, 실패 ${failCount}개`, {
      batchId,
      totalMessages: batch.messages.length,
      successCount,
      failCount,
      batchExecutionTimeMs: batchExecutionTime,
      endTime: new Date().toISOString()
    }, env, '/api/postdata-worker/queue-batch-complete');
  }
  
};
