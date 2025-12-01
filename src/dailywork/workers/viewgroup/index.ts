// src/dailywork/workers/viewgroup index.ts

import { Env, ScheduledEvent } from '../../shared/types';
import { getKoreanYesterday, corsHeaders } from '../../shared/utils';
import { collectGroupedViews } from './collector'
import { saveLogDirectly } from '../../shared/log-client';
import { nanoid } from 'nanoid';

// 공통 처리 함수
async function processViewGrouping(
  targetDate: string,
  env: Env,
  context: {
    executionId: string;
    executionType: 'manual' | 'schedule';
    parentRequestId?: string;
    parentScheduleId?: string;
    scheduledTime?: number;
    origin?: string;
    userAgent?: string;
  },
  lastId?: string,
  ctx?: ExecutionContext 
) {
  const { executionId, executionType, parentRequestId, parentScheduleId, scheduledTime, origin, userAgent } = context;
  const startTime = Date.now();
  
  console.log(`[${executionId}] ${executionType} index 실행 - 날짜: ${targetDate}, 시작ID: ${lastId || '처음부터'}`);
  
  // 실행 시작 로그 저장
  await saveLogDirectly('system', `1_ [${executionId}] ${executionType} 시청기록 그룹화 시작 - ${targetDate}`, {
    executionId,
    executionType,
    date: targetDate,
    startId: lastId || null,
    requestTime: new Date().toISOString(),
    scheduledTime: scheduledTime ? new Date(scheduledTime).toISOString() : undefined,
    userAgent,
    origin,
    parentRequestId,
    parentScheduleId
  }, env, `/api/viewgroup-worker/${executionType}-start`);
  
  // 워커 실행
  const workerStartTime = Date.now();
  // console.log(`[${executionId}] 워커 실행 시작`);
  
  const result = await collectGroupedViews(targetDate, env, lastId);
  
  const workerEndTime = Date.now();
  const workerExecutionTime = workerEndTime - workerStartTime;
  
  console.log(`[${executionId}] 워커 실행 완료 - 소요시간: ${workerExecutionTime}ms, 상태: ${result.status}`);

  // continue 상태일 때 큐에 메시지 전송
  if (result.status === 'continue') {
    // console.log(`[${executionId}] 다음 배치 처리를 위해 큐에 메시지 전송`);
    
    if (env.VIEWGROUP_QUEUE) {
      try {
        const queueStartTime = Date.now();
        
        await env.VIEWGROUP_QUEUE.send({
          date: targetDate,
          lastId: result.lastId,
          action: 'process',
          workerType: 'viewgroup',
          parentRequestId: parentRequestId || executionId,
          parentScheduleId: parentScheduleId || (executionType === 'schedule' ? executionId : undefined)
        });
        
        const queueEndTime = Date.now();
        const queueExecutionTime = queueEndTime - queueStartTime;
        
        console.log(`[${executionId}] VIEWGROUP_QUEUE ID 전송 (${queueExecutionTime}ms): lastId=${result.lastId}`);
        
      } catch (queueError) {
        console.error(`[${executionId}] 큐 메시지 전송 실패:`, queueError);
        
        // 큐 전송 실패 로그
        await saveLogDirectly('error', '큐 메시지 전송 실패', {
          executionId,
          executionType,
          date: targetDate,
          error: queueError instanceof Error ? queueError.message : String(queueError),
          lastId: result.lastId
        }, env, `/api/viewgroup-worker/${executionType}-queue-error`);
        
        throw queueError;
      }
    } else {
      console.error(`[${executionId}] VIEWGROUP_QUEUE 바인딩이 설정되지 않았습니다.`);
      
      await saveLogDirectly('error', 'VIEWGROUP_QUEUE 바인딩 없음', {
        executionId,
        executionType,
        date: targetDate
      }, env, `/api/viewgroup-worker/${executionType}-queue-binding-error`);
      
      throw new Error('VIEWGROUP_QUEUE 바인딩이 설정되지 않았습니다.');
    }
  }

  // 시청기록 그룹화 처리가 완료되면 포스트 데이터 수집 워커 호출
  if (
    result.status === 'success' ||
    result.status === 'none' ||
    result.status === 'no_data'
  ) {
    console.log(`[${executionId}] ctx 존재 여부:`, !!ctx);

    if (ctx) {
      ctx.waitUntil(
        // callViewcountteamWorker(readMessage.date, `${batchId}-${messageId}`, 'schedule', env).catch((error) => {
        // callPostDataWorker(targetDate, `${context.executionId}`, context.executionType, env).catch(console.error)
        callViewcountteamWorker(targetDate, `${context.executionId}`, context.executionType, env).catch(console.error)
      );
    } else {
      // ctx 없으면 그냥 await 처리하거나 catch만
      // await callPostDataWorker(targetDate, executionId, executionType, env);
      await callViewcountteamWorker(targetDate, executionId, executionType, env);
      console.log(`ctx 아닌 await로 callViewcountteamWorker 호출`);
    }

    // await callPostDataWorker(targetDate, executionId, executionType, env);
    // callPostDataWorker(targetDate, executionId, executionType, env).catch(console.error);
    console.log(`[${result.status}] ${executionType} 다음 워커 호출. 날짜: ${targetDate}`);
  }
  
  // 최종 완료 로그
  const totalExecutionTime = Date.now() - startTime;
  
  console.log(`[${executionId}] ${executionType} 실행 완료 - 총 소요시간: ${totalExecutionTime}ms`);
  
  await saveLogDirectly('system', `1_ [${executionId}] ${executionType} 실행 완료 - 총 소요시간: ${totalExecutionTime}ms`, {
    executionId,
    executionType,
    date: targetDate,
    finalStatus: result.status,
    totalExecutionTimeMs: totalExecutionTime,
    workerExecutionTimeMs: workerExecutionTime,
    workerExecutionId: result.executionId || 'unknown'
  }, env, `/api/viewgroup-worker/${executionType}-complete`);
  
  return {
    ...result,
    executionId,
    totalExecutionTime
  };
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
          'Content-Type': 'application/json'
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

// // 포스트 데이터 워커 호출 공통 함수
// async function callPostDataWorker(
//   targetDate: string, 
//   executionId: string, 
//   executionType: 'manual' | 'schedule',
//   env: Env
// ) {
//   try {
//     console.log(`[${executionId}] 시청기록 그룹화 완료, 포스트 데이터 수집 워커 호출 시작`);
    
//     if (env.POSTDATA_WORKER) {
//       const postWorkerStartTime = Date.now();
      
//       const request = new Request('https://post-data-worker.msdevcm.workers.dev/record-daily-views', {
//         method: 'POST',
//         headers: {
//           'Content-Type': 'application/json'
//         },
//         body: JSON.stringify({ 
//           date: targetDate,
//           triggeredBy: executionId
//         })
//       });
      
//       const response = await env.POSTDATA_WORKER.fetch(request);
//       const postWorkerEndTime = Date.now();
//       const postWorkerExecutionTime = postWorkerEndTime - postWorkerStartTime;
      
//       if (response.ok) {
//         const postResult = await response.json();
//         console.log(`[${executionId}] 포스트 데이터 수집 워커 호출 성공 (${postWorkerExecutionTime}ms):`, postResult);
        
//         // 후속 워커 호출 성공 로그
//         // await saveLogDirectly('system', '포스트 데이터 워커 호출 성공', {
//         //   executionId,
//         //   executionType,
//         //   date: targetDate,
//         //   postWorkerExecutionTimeMs: postWorkerExecutionTime,
//         //   postWorkerResult: postResult
//         // }, env, `/api/viewgroup-worker/${executionType}-post-worker-success`);
        
//       } else {
//         const errorText = await response.text();
//         console.error(`[${executionId}] 포스트 데이터 수집 워커 호출 실패 (${postWorkerExecutionTime}ms):`, errorText);
        
//         // 후속 워커 호출 실패 로그
//         await saveLogDirectly('error', '포스트 데이터 워커 호출 실패', {
//           executionId,
//           executionType,
//           date: targetDate,
//           postWorkerExecutionTimeMs: postWorkerExecutionTime,
//           error: errorText,
//           responseStatus: response.status
//         }, env, `/api/viewgroup-worker/${executionType}-post-worker-error`);

//         // 예외 던지기 (이제 상위에서 catch 가능)
//         throw new Error(`POSTDATA_WORKER 응답 실패: ${response.status} - ${errorText}`);

//       }

//     } else {
//       console.warn(`[${executionId}] POSTDATA_WORKER가 정의되지 않았습니다.`);
      
//       await saveLogDirectly('error', 'POSTDATA_WORKER 바인딩 없음', {
//         executionId,
//         executionType,
//         date: targetDate
//       }, env, `/api/viewgroup-worker/${executionType}-post-worker-binding-error`);
//     }
//   } catch (error) {
//     console.error(`[${executionId}] 포스트 데이터 수집 워커 호출 오류:`, error);
    
//     await saveLogDirectly('error', '포스트 데이터 워커 호출 오류', {
//       executionId,
//       executionType,
//       date: targetDate,
//       error: error instanceof Error ? error.message : String(error)
//     }, env, `/api/viewgroup-worker/${executionType}-post-worker-exception`);
//   }
// }

export default {
  // 수동 실행 엔드포인트
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const requestId = nanoid(8);
    const requestStartTime = Date.now();
    
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || 'https://megashorts.com';
    
    console.log(`[${requestId}] API 요청 시작: ${request.method} ${url.pathname}`);
    
    // CORS 처리
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders(origin) });
    }
    
    try {
      // 수동 실행 엔드포인트 - 시청 기록 그룹화 처리
      if (url.pathname.endsWith('/collect-daily-views') && request.method === 'POST') {
        try {
          // 요청 파라미터 파싱
          const requestBody = await request.json() as { date?: string, lastId?: string };
          
          const params = new URLSearchParams(url.search);
          const dateParam = params.get('date') || requestBody.date;
          const targetDate = dateParam || getKoreanYesterday();
          const lastId = params.get('lastId') || requestBody.lastId;
          
          // 공통 처리 함수 호출
          const result = await processViewGrouping(targetDate, env, {
            executionId: requestId,
            executionType: 'manual',
            origin,
            userAgent: request.headers.get('User-Agent') || 'unknown'
          }, lastId, ctx);
          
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
          
          console.error(`[${requestId}] 일일 시청 기록 그룹화 오류 (${totalRequestTime}ms):`, error);
          
          // API 오류 로그
          await saveLogDirectly('error', '수동 시청기록 그룹화 요청 실패', {
            executionId: requestId,
            executionType: 'manual',
            error: error.message || String(error),
            stack: error.stack,
            totalExecutionTimeMs: totalRequestTime,
            endTime: new Date().toISOString()
          }, env, '/api/viewgroup-worker/manual-error');
          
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
      
      // 404 응답 반환
      const totalRequestTime = Date.now() - requestStartTime;
      console.log(`[${requestId}] 404 - 요청한 엔드포인트 없음 (${totalRequestTime}ms)`);
      
      return new Response(
        JSON.stringify({
          success: false,
          error: 'Not found',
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
      
      // 500 응답 반환
      return new Response(
        JSON.stringify({
          success: false,
          error: 'Internal server error',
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
  
  // 스케줄 실행 (매일 자정에 실행)
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    const scheduleId = nanoid(8);
    
    try {
      const yesterday = getKoreanYesterday();
      console.log(`[${scheduleId}] 처리 날짜: ${yesterday}`, `시청기록 스케줄 실행 :`, event.scheduledTime);
      
      // 공통 처리 함수 호출 (스케줄은 큐를 통해서만 처리)
      const result = await processViewGrouping(yesterday, env, {
        executionId: scheduleId,
        executionType: 'schedule',
        scheduledTime: event.scheduledTime
      });
      
      return {
        status: result.status,
        message: result.message || '큐를 통한 처리 시작',
        date: yesterday,
        scheduleId
      };

    } catch (error) {
      console.error(`[${scheduleId}] 스케줄 실행 오류:`, error);
      
      // 스케줄 실행 일반 오류 로그
      await saveLogDirectly('error', '시청기록 그룹화 스케줄 실행 오류', { 
        executionId: scheduleId,
        executionType: 'schedule',
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
        scheduledTime: event.scheduledTime
      }, env, '/api/viewgroup-worker/schedule-error');
      
      throw error;
    }
  },
  
  // 큐 메시지 처리 (기존 코드 유지)
  async queue(batch: MessageBatch<any>, env: Env, ctx: ExecutionContext): Promise<void> {
    const batchId = nanoid(8);
    const batchStartTime = Date.now();
    
    // console.log(`[${batchId}] 큐 메시지 배치 수신: ${batch.messages.length}개의 메시지`);
    
    // await saveLogDirectly('system', '큐 메시지 배치 처리 시작', {
    //   batchId,
    //   messageCount: batch.messages.length,
    //   startTime: new Date().toISOString()
    // }, env, '/api/viewgroup-worker/queue-batch-start');
    
    let successCount = 0;
    let failCount = 0;
    
    for (let i = 0; i < batch.messages.length; i++) {
      const message = batch.messages[i];
      // const messageId = nanoid(6);
      const messageStartTime = Date.now();
      
      try {
        // console.log(`[${batchId}-${messageId}] 큐 메시지 ${i + 1}/${batch.messages.length} 처리 시작:`, message.body);
        
        const { date, lastId, action, workerType, parentRequestId, parentScheduleId } = message.body;
        console.log(`큐함수에서 ctx 존재 여부 체크:`, !!ctx);
        const messageId = parentRequestId;

        if (action === 'process') {
          console.log(`[${batchId}-${messageId}] viewgroup-queue 처리: date=${date}, lastId=${lastId || '없음'}`);
          
          // await saveLogDirectly('system', `[${batchId}-${messageId}] viewgroup-queue 처리: date=${date}, lastId=${lastId || '없음'}`, {
          //   batchId,
          //   messageId,
          //   messageIndex: i + 1,
          //   totalMessages: batch.messages.length,
          //   date,
          //   lastId: lastId || null,
          //   parentRequestId: parentRequestId || null,
          //   parentScheduleId: parentScheduleId || null
          // }, env, '/api/viewgroup-worker/queue-message-start');
          
          const workerStartTime = Date.now();
          const result = await collectGroupedViews(date, env, lastId);
          
          const workerEndTime = Date.now();
          const workerExecutionTime = workerEndTime - workerStartTime;
          const messageExecutionTime = workerEndTime - messageStartTime;
          
          console.log(`[${batchId}-${messageId}] 시청 기록 그룹화 완료 (워커: ${workerExecutionTime}ms, 전체: ${messageExecutionTime}ms):`, result);
          
          console.log(`뷰그룹 큐함수 ctx 존재 여부:`, !!ctx);

          if (result.status === 'continue') {
            if (env.VIEWGROUP_QUEUE) {
              const queueSendTime = Date.now();
              
              await env.VIEWGROUP_QUEUE.send({
                date,
                lastId: result.lastId,
                action: 'process',
                workerType: 'viewgroup',
                parentRequestId,
                parentScheduleId
              });
              
              const queueSendEndTime = Date.now();
              const queueSendExecutionTime = queueSendEndTime - queueSendTime;
              
              console.log(`[${batchId}-${messageId}] 다음 배치 처리 위해 큐에 전송 (${queueSendExecutionTime}ms): lastId=${result.lastId}`);
              
              // await saveLogDirectly('system', `[${batchId}-${messageId}] 완료 후 다음 처리 큐에 전송 (${queueSendExecutionTime}ms): lastId=${result.lastId}`, {
              //   batchId,
              //   messageId,
              //   date,
              //   status: 'continue',
              //   nextLastId: result.lastId,
              //   workerExecutionTimeMs: workerExecutionTime,
              //   messageExecutionTimeMs: messageExecutionTime,
              //   queueSendTimeMs: queueSendExecutionTime,
              //   workerExecutionId: result.executionId || 'unknown'
              // }, env, '/api/viewgroup-worker/queue-message-continue');
              
            } else {
              console.error(`[${batchId}-${messageId}] VIEWGROUP_QUEUE가 설정되지 않았습니다.`);
              
              await saveLogDirectly('error', '큐 메시지 처리 - 큐 바인딩 없음', {
                batchId,
                messageId,
                date
              }, env, '/api/viewgroup-worker/queue-binding-missing');
              
              failCount++;
              continue;
            }
          // } else if (result.status === 'success') {
          } else if (result.status === 'success') {
            // 포스트 데이터 워커 호출 (공통 함수 사용)
            
            ctx.waitUntil(
              // callPostDataWorker(date, `${batchId}-${messageId}`, 'schedule', env).catch(console.error)
              callViewcountteamWorker(date, `${batchId}-${messageId}`, 'schedule', env).catch(console.error)
            );

            // await callPostDataWorker(date, `${batchId}-${messageId}`, 'schedule', env);
            // callPostDataWorker(date, `${batchId}-${messageId}`, 'schedule', env).catch(console.error);
            
            // await saveLogDirectly('system', '큐 처리 / 다음 워커 호출 완료', {
            //   batchId,
            //   messageId,
            //   date,
            //   status: 'success',
            //   workerExecutionTimeMs: workerExecutionTime,
            //   messageExecutionTimeMs: messageExecutionTime,
            //   workerExecutionId: result.executionId || 'unknown'
            // }, env, '/api/viewgroup-worker/queue-message-success');
            
          } else if (result.status === 'none' || result.status === 'no_data') {
            ctx.waitUntil(
              // callPostDataWorker(date, `${batchId}-${messageId}`, 'schedule', env).catch(console.error)
              callViewcountteamWorker(date, `${batchId}-${messageId}`, 'schedule', env).catch(console.error)
            );
            
            // await callPostDataWorker(date, `${batchId}-${messageId}`, 'schedule', env);
            // callPostDataWorker(date, `${batchId}-${messageId}`, 'schedule', env).catch(console.error);

          } else {
            const messageExecutionTime = Date.now() - messageStartTime;
            
            console.log(`[${batchId}-${messageId}] 큐 메시지 처리 기타 상태 (${messageExecutionTime}ms): ${result.status}`);
            
            await saveLogDirectly('system', '큐 메시지 처리 완료 - 기타', {
              batchId,
              messageId,
              date,
              status: result.status,
              message: result.message || 'no message',
              workerExecutionTimeMs: workerExecutionTime,
              messageExecutionTimeMs: messageExecutionTime,
              workerExecutionId: result.executionId || 'unknown'
            }, env, '/api/viewgroup-worker/queue-message-other');
          }
          
          successCount++;
        }
      } catch (error) {
        const messageExecutionTime = Date.now() - messageStartTime;
        
        console.error(`[${batchId}] 큐 메시지 처리 오류 (${messageExecutionTime}ms):`, error);
        
        await saveLogDirectly('error', '큐 메시지 처리 오류', { 
          error: error instanceof Error ? error.message : String(error),
          messageBody: message.body
        }, env, '/api/viewgroup-worker/queue-error');
        
        failCount++;
      }
    }
  }
};