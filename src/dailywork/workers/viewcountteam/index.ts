// src/dailywork/workers/viewcountteam/index.ts

import { Env } from '../../shared/types';
import { saveLogDirectly } from '../../shared/log-client';
import { collectTeamViewStats, ReadMessage, WriteMessage } from './collector';
import { isAuthorizedWorkerRequest, unauthorizedWorkerResponse, workerAuthHeaders } from '../../shared/utils';
import { drizzle } from 'drizzle-orm/d1';
import { eq, sql } from 'drizzle-orm';
import { groupedViewsTable, referralStructureTable } from '../../shared/schema';
import { nanoid } from 'nanoid';

/**
 * 영업팀 시청 실적 워커 메인 핸들러
 */
export default {
  /**
   * 큐 메시지 처리
   */
  async queue(batch: MessageBatch<ReadMessage | WriteMessage>, env: Env, ctx: ExecutionContext): Promise<void> {
    const executionId = nanoid(8);
    console.log(`[${executionId}] ViewCountTeam 큐 처리 시작: ${batch.messages.length}개 메시지`);

    for (const message of batch.messages) {
      try {
        const { mode } = message.body;

        if (mode === 'read') {
          // ✅ 수정: ctx 파라미터 추가
          await handleReadMessage(message.body as ReadMessage, env, executionId, ctx);
        } else if (mode === 'write') {
          await handleWriteMessage(message.body as WriteMessage, env, executionId);
        } else {
          console.error(`[${executionId}] 알 수 없는 메시지 모드: ${mode}`);
        }

        message.ack();
      } catch (error: any) {
        console.error(`[${executionId}] 메시지 처리 실패:`, error);
        
        await saveLogDirectly('error', '3_ 영업팀 시청 실적 큐 메시지 처리 실패', {
          executionId,
          error: error.message || String(error),
          messageBody: message.body
        }, env, '/api/viewcountteam/queue-error');
        
        message.retry();
      }
    }
  },

  /**
   * 스케줄 트리거 처리 (매일 자정 실행)
   */
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    const executionId = nanoid(8);
    const targetDate = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    
    console.log(`[${executionId}] ViewCountTeam 스케줄 실행: ${targetDate}`);

    try {
      await saveLogDirectly('system', '3_ 영업팀 시청 실적 스케줄 시작', {
        executionId,
        targetDate,
        scheduledTime: new Date().toISOString()
      }, env, '/api/viewcountteam/schedule-start');

      // READ 모드로 시작
      const readMessage: ReadMessage = {
        mode: 'read',
        date: targetDate,
        parentScheduleId: executionId
      };

      if (env.VIEWCOUNTTEAM_QUEUE) {
        await env.VIEWCOUNTTEAM_QUEUE.send(readMessage);
        console.log(`[${executionId}] 스케줄 큐 전송 완료`);
      } else {
        // 큐가 없는 경우 직접 처리
        await collectTeamViewStats(targetDate, env);
        
        console.log(`[${executionId}] ctx 존재 여부:`, !!ctx);

        if (ctx) {
          ctx.waitUntil(
            callNextWorker(env, executionId, targetDate).catch((error) => {
              console.error(`[${executionId}] 다음 워커 호출 오류:`, error);
            })
          );
        } else {
          // fallback (ctx 없으면 그냥 await)
          await callNextWorker(env, executionId, targetDate).catch(console.error);
          console.log(`ctx 없이 await로 다음 워커 호출 완료`);
        }
      }

    } catch (error: any) {
      console.error(`[${executionId}] 스케줄 처리 실패:`, error);
      
      await saveLogDirectly('error', '영업팀 시청 실적 스케줄 처리 실패', {
        executionId,
        targetDate,
        error: error.message || String(error),
        stack: error.stack
      }, env, '/api/viewcountteam/schedule-error');
    }
  },

  /**
   * HTTP 요청 처리 (수동 실행 및 바인딩 호출용)
   */
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const executionId = nanoid(8);
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || 'https://megashorts.com';

    try {
      if (request.method === 'POST') {
        if (!isAuthorizedWorkerRequest(request, env)) {
          return unauthorizedWorkerResponse(origin);
        }

        const body = await request.json() as any;
        const { date, lastId, mode } = body;

        if (!date) {
          return new Response(JSON.stringify({
            error: 'date 매개변수가 필요합니다'
          }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' }
          });
        }

        console.log(`[${executionId}] ViewCountTeam HTTP 요청: ${date}, lastId: ${lastId || '없음'}`);

        if (mode === 'start' || !mode) {
          // 새로운 처리 시작
          const result = await collectTeamViewStats(date, env);
          
          // 계속 처리가 필요한 경우 큐로 전송
          if (result.status === 'continue' && env.VIEWCOUNTTEAM_QUEUE) {
            const readMessage: ReadMessage = {
              mode: 'read',
              date,
              lastProcessedId: result.lastId,
              parentRequestId: executionId
            };
            
            await env.VIEWCOUNTTEAM_QUEUE.send(readMessage);
          }
          
          // 완료된 경우 다음 워커 호출
          if (result.status === 'success' || result.status === 'no_data') {
            console.log(`[${executionId}] ctx 존재 여부:`, !!ctx);

            if (ctx) {
              ctx.waitUntil(
                callNextWorker(env, executionId, date).catch((error) => {
                  console.error(`[${executionId}] 다음 워커 호출 오류:`, error);
                })
              );
            } else {
              await callNextWorker(env, executionId, date).catch(console.error);
            }
          }

          return new Response(JSON.stringify(result), {
            headers: { 'Content-Type': 'application/json' }
          });

        } else if (mode === 'continue') {
          // 이어서 처리
          const result = await collectTeamViewStats(date, env, lastId);
          
          return new Response(JSON.stringify(result), {
            headers: { 'Content-Type': 'application/json' }
          });
        }
      }

      // GET 요청 - 상태 확인
      if (request.method === 'GET') {
        return new Response(JSON.stringify({
          worker: 'ViewCountTeam',
          status: 'ready',
          executionId,
          timestamp: new Date().toISOString()
        }), {
          headers: { 'Content-Type': 'application/json' }
        });
      }

      return new Response('Method Not Allowed', { status: 405 });

    } catch (error: any) {
      console.error(`[${executionId}] HTTP 요청 처리 실패:`, error);
      
      await saveLogDirectly('error', '영업팀 시청 실적 HTTP 요청 처리 실패', {
        executionId,
        error: error.message || String(error),
        stack: error.stack,
        url: request.url,
        method: request.method
      }, env, '/api/viewcountteam/http-error');

      return new Response(JSON.stringify({
        error: error.message || '내부 서버 오류',
        executionId
      }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' }
      });
    }
  }
};

/**
 * READ 메시지 처리
 */
async function handleReadMessage(message: ReadMessage, env: Env, executionId: string, ctx?: ExecutionContext): Promise<void> {
  const { date, lastProcessedId, parentRequestId, parentScheduleId } = message;
  
  console.log(`[${executionId}] READ 메시지 처리: ${date}, lastId: ${lastProcessedId || '없음'}`);

  const result = await collectTeamViewStats(date, env, lastProcessedId);

  // 계속 처리가 필요한 경우 다음 READ 메시지 전송
  if (result.status === 'continue' && env.VIEWCOUNTTEAM_QUEUE) {
    const nextReadMessage: ReadMessage = {
      mode: 'read',
      date,
      lastProcessedId: result.lastId,
      parentRequestId: parentRequestId || executionId,
      parentScheduleId
    };
    
    await env.VIEWCOUNTTEAM_QUEUE.send(nextReadMessage);
    console.log(`[${executionId}] 다음 READ 메시지 전송 완료`);
  }

  // 모든 처리 완료 시 다음 워커 호출
  if (result.status === 'success' || result.status === 'no_data') {
    console.log(`[${executionId}] ctx 존재 여부:`, !!ctx);
    
    if (ctx) {
      ctx.waitUntil(
        callNextWorker(env, executionId, date).catch((error) => {
          console.error(`[${executionId}] 다음 워커 호출 오류:`, error);
        })
      );
    } else {
      await callNextWorker(env, executionId, date).catch(console.error);
    }
    
    await saveLogDirectly('system', '영업팀 시청 실적 READ 처리 완료', {
      executionId,
      date,
      status: result.status,
      parentRequestId,
      parentScheduleId
    }, env, '/api/viewcountteam/read-complete');
  }
}

/**
 * WRITE 메시지 처리
 */
async function handleWriteMessage(message: WriteMessage, env: Env, executionId: string): Promise<void> {
  const { date, chunk, parentRequestId } = message;
  
  console.log(`[${executionId}] WRITE 메시지 처리: ${date}, 청크 크기: ${chunk.length}`);

  const db = drizzle(env.DB);
  const now = new Date().toISOString();
  
  const MAX_RETRIES = 3;
  let retryCount = 0;
  let success = false;
  
  while (retryCount < MAX_RETRIES && !success) {
    try {
      const startTime = Date.now();
      
      const exactStatsMap = await getExactTeamViewStats(db);

      // 청크 내의 모든 업데이트 처리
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
      
      const endTime = Date.now();
      const executionTime = endTime - startTime;
      
      console.log(`[${executionId}] WRITE 청크 처리 완료: ${chunk.length}개 (${executionTime}ms, 재시도: ${retryCount}회)`);
      
      if (retryCount > 0 || executionTime > 3000) {
        await saveLogDirectly('system', '영업팀 실적 WRITE 청크 처리 완료', {
          executionId,
          date,
          chunkSize: chunk.length,
          executionTimeMs: executionTime,
          retries: retryCount,
          parentRequestId
        }, env, '/api/viewcountteam/write-complete');
      }
      
    } catch (error: any) {
      retryCount++;
      console.error(`[${executionId}] WRITE 청크 처리 실패 (시도 ${retryCount}/${MAX_RETRIES}):`, error);
      
      if (retryCount < MAX_RETRIES) {
        const waitTime = Math.min(1000 * Math.pow(2, retryCount), 10000);
        await new Promise(resolve => setTimeout(resolve, waitTime));
      }
    }
  }
  
  if (!success) {
    // 최종 실패 시 R2에 저장
    await saveFailedChunkToR2(date, chunk, env, executionId);
    
    await saveLogDirectly('error', '영업팀 실적 WRITE 청크 최종 실패', {
      executionId,
      date,
      chunkSize: chunk.length,
      retries: retryCount,
      parentRequestId
    }, env, '/api/viewcountteam/write-failed');
    
    throw new Error(`WRITE 청크 처리 최종 실패 (${chunk.length}개 항목)`);
  }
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
  failedChunk: any[],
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
  } catch (error) {
    console.error(`[${executionId}] 실패한 청크 R2 저장 오류:`, error);
  }
}

/**
 * 다음 워커 호출 (바인딩이 있는 경우) - 최종 수정 버전
 */
// async function callNextWorker(env: Env, executionId: string, date: string): Promise<void> {
//   try {
//     console.log(`[${executionId}] 바인딩 확인:`);
//     console.log(`  - CFSTATSADMIN_WORKER: ${env.CFSTATSADMIN_WORKER ? '설정됨' : '없음'}`);
//     console.log(`  - COMMISSION_WORKER: ${env.COMMISSION_WORKER ? '설정됨' : '없음'}`);
    
//     // 시나리오별 요일 판단 로직
//     let isCommissionDay: boolean;
//     let judgeMethod: string;

//     const today = new Date(Date.now() + 1000 * 60 * 60 * 9).toISOString().split('T')[0]; // KST 기준 오늘 날짜

//     if (date !== today) {
//       // 테스트/수동 실행: 처리 대상 날짜가 일요일인지 판단
//       // const targetDate = new Date(date + 'T00:00:00+09:00');
//       const targetDate = new Date(date);
//       isCommissionDay = targetDate.getDay() === 0; // 일요일
//       judgeMethod = 'manual_date';
//       console.log(`[${executionId}] 테스트/수동 실행 모드: 처리 대상 날짜(${date})가 일요일인지 판단 : ${isCommissionDay}`);
//     } else {
//       // 정기 스케줄 실행: 현재 시각이 월요일인지 판단
//       const nowKST = new Date(Date.now() + 1000 * 60 * 60 * 9);
//       isCommissionDay = nowKST.getDay() === 1; // 월요일
//       judgeMethod = 'scheduled_time';
//       console.log(`[${executionId}] 정기 스케줄 실행 모드: 실행 시각(${nowKST.toISOString()})이 월요일인지 판단 : ${isCommissionDay}`);
//     }

//     const targetWorker = isCommissionDay ? env.COMMISSION_WORKER : env.CFSTATSADMIN_WORKER; 
//     const workerName = isCommissionDay ? 'COMMISSION_WORKER' : 'CFSTATSADMIN_WORKER';

//     console.log(`[${executionId}] 요일 판단 결과: ${isCommissionDay ? '커미션 집계 대상일' : 'CFStats 처리일'} (판단기준: ${judgeMethod}) → 호출할 워커: ${workerName}`);

//     if (targetWorker) {
//       let request: Request;
      
//       if (workerName === 'COMMISSION_WORKER') {
//         // Commission Worker: POST 요청 + JSON body
//         // 요청일이 일요일 경우, 지난 주 처리를 위해 targetWeek인 해당 주 월요일 계산함수 호출
//         const targetWeek = getMondayOfThisWeek(date).toISOString().split('T')[0];

//         request = new Request('https://commission-worker/', {
//           method: 'POST',
//           headers: {
//             'Content-Type': 'application/json',
//             'User-Agent': 'ViewCountTeam-Worker',
//             'X-Triggered-By': executionId
//           },
//           body: JSON.stringify({
//             targetWeek: targetWeek,  // Commission Worker가 기대하는 필드명
//             mode: 'start',           // Commission Worker가 기대하는 모드
//             triggeredBy: executionId
//           })
//         });
        
//         console.log(`[${executionId}] Commission Worker 호출 - POST, targetWeek: ${targetWeek}`);
        
//       } else {
//         // CFStats Admin Worker: GET 요청 + 쿼리 파라미터
//         request = new Request(`https://cfstatsadmin-worker/?date=${date}`, {
//           method: 'GET',
//           headers: {
//             'User-Agent': 'ViewCountTeam-Worker',
//             'X-Triggered-By': executionId
//           }
//         });
        
//         console.log(`[${executionId}] CFStats Admin Worker 호출 - GET, date: ${date}`);
//       }

//       const callStartTime = Date.now();
      
//       const response = await targetWorker.fetch(request);
//       const callEndTime = Date.now();
//       const callDuration = callEndTime - callStartTime;

//       console.log(`[${executionId}] response.ok: ${response.ok}, status: ${response.status}`);

//       if (response.ok) {
//         const result = await response.json();
//         console.log(`[${executionId}] 다음 워커 ${workerName} 호출 성공 (${callDuration}ms):`, result);

//         // await saveLogDirectly('system', `3_ 다음 워커 ${workerName} 호출 완료`, {
//         await saveLogDirectly('system', '3_ 다음 워커 호출 완료', {
//           executionId,
//           date,
//           nextWorker: workerName,
//           responseStatus: response.status,
//           isCommissionDay,
//           judgeMethod,
//           callDurationMs: callDuration,
//           requestUrl: request.url,
//           requestMethod: request.method,
//           result
//         }, env, '/api/viewcountteam/next-worker-called');
//       } else {
//         const errorText = await response.text();
//         console.error(`[${executionId}] 다음 워커 호출 실패 (${callDuration}ms) - HTTP ${response.status}: ${errorText}`);
        
//         await saveLogDirectly('error', '다음 워커 호출 실패 - HTTP 오류', {
//           executionId,
//           date,
//           nextWorker: workerName,
//           responseStatus: response.status,
//           errorText,
//           callDurationMs: callDuration,
//           isCommissionDay,
//           judgeMethod,
//           requestUrl: request.url,
//           requestMethod: request.method
//         }, env, '/api/viewcountteam/next-worker-http-error');
        
//         console.log(`[${executionId}] 다음 워커 호출 실패했지만 ViewCountTeam 워커는 정상 완료됨`);
//       }
//     } else {
//       console.log(`[${executionId}] ${workerName} 바인딩이 설정되지 않음 - ViewCountTeam 워커 처리 완료`);
      
//       await saveLogDirectly('system', '3_ 영업팀 시청 실적 처리 완전 완료 - 다음 워커 바인딩 없음', {
//         executionId,
//         date,
//         status: 'completed_no_next_worker',
//         attemptedWorker: workerName,
//         isCommissionDay,
//         judgeMethod,
//         message: '다음 워커 바인딩이 설정되지 않아 ViewCountTeam 워커에서 처리 완료'
//       }, env, '/api/viewcountteam/complete-no-binding');
//     }
    
//   } catch (error: any) {
//     console.error(`[${executionId}] 다음 워커 호출 중 예외 발생:`, error);

//     await saveLogDirectly('error', '다음 워커 호출 예외', {
//       executionId,
//       date,
//       error: error.message || String(error),
//       stack: error.stack
//     }, env, '/api/viewcountteam/next-worker-exception');
    
//     console.log(`[${executionId}] 다음 워커 호출에서 예외가 발생했지만 ViewCountTeam 워커는 정상 완료됨`);
//   }
// }

/**
 * 다음 워커 호출 (바인딩이 있는 경우) - 수정된 버전
 */
async function callNextWorker(env: Env, executionId: string, date: string): Promise<void> {
  try {
    console.log(`[${executionId}] 바인딩 확인:`);
    console.log(`  - CFSTATSADMIN_WORKER: ${env.CFSTATSADMIN_WORKER ? '설정됨' : '없음'}`);
    console.log(`  - COMMISSION_WORKER: ${env.COMMISSION_WORKER ? '설정됨' : '없음'}`);
    
    // 시나리오별 요일 판단 로직
    let isCommissionDay: boolean;
    let judgeMethod: string;

    const today = new Date(Date.now() + 1000 * 60 * 60 * 9).toISOString().split('T')[0]; // KST 기준 오늘 날짜

    if (date !== today) {
      // 테스트/수동 실행: 처리 대상 날짜가 일요일인지 판단
      const targetDate = new Date(date);
      isCommissionDay = targetDate.getDay() === 0; // 일요일
      judgeMethod = 'manual_date';
      console.log(`[${executionId}] 테스트/수동 실행 모드: 처리 대상 날짜(${date})가 일요일인지 판단 : ${isCommissionDay}`);
    } else {
      // 정기 스케줄 실행: 현재 시각이 월요일인지 판단
      const nowKST = new Date(Date.now() + 1000 * 60 * 60 * 9);
      isCommissionDay = nowKST.getDay() === 1; // 월요일
      judgeMethod = 'scheduled_time';
      console.log(`[${executionId}] 정기 스케줄 실행 모드: 실행 시각(${nowKST.toISOString()})이 월요일인지 판단 : ${isCommissionDay}`);
    }

    const targetWorker = isCommissionDay ? env.COMMISSION_WORKER : env.CFSTATSADMIN_WORKER; 
    const workerName = isCommissionDay ? 'COMMISSION_WORKER' : 'CFSTATSADMIN_WORKER';

    console.log(`[${executionId}] 요일 판단 결과: ${isCommissionDay ? '커미션 집계 대상일' : 'CFStats 처리일'} (판단기준: ${judgeMethod}) → 호출할 워커: ${workerName}`);

    if (targetWorker) {
      let request: Request;
      
      if (workerName === 'COMMISSION_WORKER') {
        // Commission Worker: POST 요청 + JSON body
        const targetWeek = getMondayOfThisWeek(date).toISOString().split('T')[0];

        request = new Request(`https://commission-worker/?date=${date}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'ViewCountTeam-Worker',
            'X-Triggered-By': executionId,
            ...workerAuthHeaders(env)
          },
          body: JSON.stringify({
            targetWeek: targetWeek,
            mode: 'start',
            date: date,
            triggeredBy: executionId
          })
        });
        
        console.log(`[${executionId}] Commission Worker 호출 - POST, targetWeek: ${targetWeek}`);
        
      } else {
        // CFStats Admin Worker: GET 요청 + 쿼리 파라미터
        request = new Request(`https://cfstatsadmin-worker/?date=${date}`, {
          method: 'GET',
          headers: {
            'User-Agent': 'ViewCountTeam-Worker',
            'X-Triggered-By': executionId,
            ...workerAuthHeaders(env)
          }
        });
        
        console.log(`[${executionId}] CFStats Admin Worker 호출 - GET, date: ${date}`);
      }

      const callStartTime = Date.now();
      
      const response = await targetWorker.fetch(request);
      const callEndTime = Date.now();
      const callDuration = callEndTime - callStartTime;

      console.log(`[${executionId}] response.ok: ${response.ok}, status: ${response.status}`);

      if (response.ok) {
        // ✅ 수정: response 처리를 더 안전하게 처리
        let result: any = null;
        let responseText = '';
        
        try {
          // 먼저 텍스트로 읽어서 확인
          responseText = await response.text();
          console.log(`[${executionId}] Response text length: ${responseText.length}`);
          console.log(`[${executionId}] Response text preview: ${responseText.substring(0, 200)}`);
          
          // JSON 파싱 시도
          if (responseText.trim()) {
            try {
              result = JSON.parse(responseText);
              console.log(`[${executionId}] JSON parsing successful`);
            } catch (jsonError) {
              console.log(`[${executionId}] JSON parsing failed, treating as plain text response`);
              result = { message: responseText };
            }
          } else {
            console.log(`[${executionId}] Empty response body`);
            result = { message: 'Empty response' };
          }
          
        } catch (textError) {
          console.error(`[${executionId}] Failed to read response text:`, textError);
          result = { error: 'Failed to read response', details: String(textError) };
        }

        console.log(`[${executionId}] 다음 워커 ${workerName} 호출 성공 (${callDuration}ms)`);
        console.log(`[${executionId}] Result:`, JSON.stringify(result));
        console.log(`[${executionId}] saveLogDirectly 호출 시작`);

        await saveLogDirectly('system', `3_ 다음 워커 ${workerName} 호출 완료` , {
          executionId,
          date,
          nextWorker: workerName,
          responseStatus: response.status,
          isCommissionDay,
          judgeMethod,
          callDurationMs: callDuration,
          requestUrl: request.url,
          requestMethod: request.method,
          responseTextLength: responseText.length,
          result
        }, env, '/api/viewcountteam/next-worker-called');
        
        console.log(`[${executionId}] saveLogDirectly 호출 완료`);
        
      } else {
        const errorText = await response.text();
        console.error(`[${executionId}] 다음 워커 호출 실패 (${callDuration}ms) - HTTP ${response.status}: ${errorText}`);
        
        await saveLogDirectly('error', '다음 워커 호출 실패 - HTTP 오류', {
          executionId,
          date,
          nextWorker: workerName,
          responseStatus: response.status,
          errorText,
          callDurationMs: callDuration,
          isCommissionDay,
          judgeMethod,
          requestUrl: request.url,
          requestMethod: request.method
        }, env, '/api/viewcountteam/next-worker-http-error');
        
        console.log(`[${executionId}] 다음 워커 호출 실패했지만 ViewCountTeam 워커는 정상 완료됨`);
      }
    } else {
      console.log(`[${executionId}] ${workerName} 바인딩이 설정되지 않음 - ViewCountTeam 워커 처리 완료`);
      
      await saveLogDirectly('system', '3_ 영업팀 시청 실적 처리 완전 완료 - 다음 워커 바인딩 없음', {
        executionId,
        date,
        status: 'completed_no_next_worker',
        attemptedWorker: workerName,
        isCommissionDay,
        judgeMethod,
        message: '다음 워커 바인딩이 설정되지 않아 ViewCountTeam 워커에서 처리 완료'
      }, env, '/api/viewcountteam/complete-no-binding');
    }
    
  } catch (error: any) {
    console.error(`[${executionId}] 다음 워커 호출 중 예외 발생:`, error);

    await saveLogDirectly('error', '다음 워커 호출 예외', {
      executionId,
      date,
      error: error.message || String(error),
      stack: error.stack
    }, env, '/api/viewcountteam/next-worker-exception');
    
    console.log(`[${executionId}] 다음 워커 호출에서 예외가 발생했지만 ViewCountTeam 워커는 정상 완료됨`);
  }
}

/**
 * 요청 주 월요일 날짜 계산 (Commission Worker용)
 */
function getMondayOfThisWeek(inputDateStr: string): Date {
  const date = new Date(inputDateStr + 'T00:00:00+09:00'); // KST 기준
  const day = date.getDay(); // 0 (일) ~ 6 (토)

  // 월요일 = 1 → day - 1만큼 날짜를 빼면 됨 (일요일이면 -6)
  const diff = (day === 0 ? -6 : 1 - day);
  date.setDate(date.getDate() + diff);

  return date;
}
