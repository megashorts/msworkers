// src/dailywork/workers/commission/index.ts

import { Env } from '../../shared/types';
import { saveLogDirectly } from '../../shared/log-client';
import { collectAndProcessCommissions } from './collector';
import { isAuthorizedWorkerRequest, unauthorizedWorkerResponse, workerAuthHeaders } from '../../shared/utils';
import { drizzle } from 'drizzle-orm/d1';
import { sql } from 'drizzle-orm';
import { 
  ReadMessage, 
  WriteMessage, 
  ProcessMessage,
  PayoutMessage 
} from './types';

import { nanoid } from 'nanoid';

/**
 * 수수료 시스템 워커 메인 핸들러
 */
export default {
  async queue(batch: MessageBatch<ReadMessage>, env: Env, ctx: ExecutionContext): Promise<void> {
    const executionId = nanoid(8);
    console.log(`[${executionId}] Commission 큐 처리 시작: ${batch.messages.length}개 메시지`);

    for (const message of batch.messages) {
      try {
        const { mode } = message.body;

        if (mode === 'collect') {
          await handleCollectMessage(message.body as ReadMessage, env, executionId, ctx);
        } else {
          console.error(`[${executionId}] 알 수 없는 메시지 모드: ${mode}`);
        }

        message.ack();
      } catch (error: any) {
        console.error(`[${executionId}] 메시지 처리 실패:`, error);
        
        await saveLogDirectly('error', '4_ 수수료 시스템 큐 메시지 처리 실패', {
          executionId,
          error: error.message || String(error),
          messageBody: message.body
        }, env, '/api/commission/queue-error');
        
        message.retry();
      }
    }
  },


//   /**
//    * 스케줄 트리거 처리 (매주 월요일 자정 실행)
//    */
//   // async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
//   //   const executionId = nanoid(8);
//   //   // 지난 주의 월요일부터 일요일까지 처리
//   //   const targetWeek = getLastWeekMonday().toISOString().split('T')[0];
    
//   //   console.log(`[${executionId}] Commission 스케줄 실행: ${targetWeek} 주차`);

//   //   try {
//   //     await saveLogDirectly('system', '4_ 수수료 시스템 스케줄 시작', {
//   //       executionId,
//   //       targetWeek,
//   //       scheduledTime: new Date().toISOString()
//   //     }, env, '/api/commission/schedule-start');

//   //     // COLLECT 모드로 시작
//   //     const collectMessage: ReadMessage = {
//   //       mode: 'collect',
//   //       targetWeek,
//   //       batchId: `batch_${targetWeek.replace(/-/g, '')}_${executionId}`,
//   //       parentScheduleId: executionId
//   //     };

//   //     if (env.COMMISSION_QUEUE) {
//   //       await env.COMMISSION_QUEUE.send(collectMessage);
//   //       console.log(`[${executionId}] 스케줄 큐 전송 완료`);
//   //     } else {
//   //       // 큐가 없는 경우 직접 처리
//   //       await collectAndProcessCommissions(targetWeek, env);
//   //       // callNextWorker(env, executionId, targetWeek).catch(console.error);

//   //       ctx.waitUntil(callNextWorker(env, executionId, targetWeek).catch(console.error));

//   //     }

//   //   } catch (error: any) {
//   //     console.error(`[${executionId}] 스케줄 처리 실패:`, error);
      
//   //     await saveLogDirectly('error', '수수료 시스템 스케줄 처리 실패', {
//   //       executionId,
//   //       targetWeek,
//   //       error: error.message || String(error),
//   //       stack: error.stack
//   //     }, env, '/api/commission/schedule-error');
//   //   }
//   // },


  /**
   * HTTP 요청 처리 (수동 실행 및 바인딩 호출용)
   */
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const executionId = nanoid(8);
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || 'https://megashorts.com';

    const dateFromUrl = url.searchParams.get('date');

    try {
      if (request.method === 'POST') {
        if (!isAuthorizedWorkerRequest(request, env)) {
          return unauthorizedWorkerResponse(origin);
        }

        const body = await request.json() as any;
        const { lastId, mode, date } = body;

        const targetDate = date || dateFromUrl;

        if (!targetDate) {
          return new Response(JSON.stringify({
            error: 'date 매개변수가 필요합니다 (YYYY-MM-DD 형식)'
          }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' }
          });
        }

        console.log(`[${executionId}] Commission HTTP 요청: ${targetDate}, lastId: ${lastId || '없음'}, mode: ${mode || 'start'}`);

        // mode가 'start'이거나 없을 때 - 첫 번째 배치로 처리 (lastId 없이)
        if (mode === 'start' || !mode) {
          const result = await collectAndProcessCommissions(targetDate, env); // lastId 제거
          
          if (result.status === 'continue' && env.COMMISSION_QUEUE) {
            const collectMessage: ReadMessage = {
              mode: 'collect',
              date: targetDate,
              lastProcessedId: result.lastId,
              batchId: `batch_${targetDate.replace(/-/g, '')}_${executionId}`,
              parentRequestId: executionId
            };
            
            await env.COMMISSION_QUEUE.send(collectMessage);
          }
          
          console.log(`commission worker date: ${targetDate}`);

          if (result.status === 'success' || result.status === 'no_data') {
            ctx.waitUntil(callNextWorker(env, executionId, targetDate).catch(console.error));
          }

          return new Response(JSON.stringify(result), {
            headers: { 'Content-Type': 'application/json' }
          });

        } else if (mode === 'continue') {
          // continue 모드일 때만 lastId 사용
          const result = await collectAndProcessCommissions(targetDate, env, lastId);
          
          return new Response(JSON.stringify(result), {
            headers: { 'Content-Type': 'application/json' }
          });
        }
      }

      if (request.method === 'GET') {
        if (url.pathname.endsWith('/summary')) {
          if (!isAuthorizedWorkerRequest(request, env)) {
            return unauthorizedWorkerResponse(origin);
          }

          const date = url.searchParams.get('date');
          const scope = url.searchParams.get('scope') || 'admin';
          const userId = url.searchParams.get('userId');

          if (!date) {
            return new Response(JSON.stringify({ success: false, error: 'date is required' }), {
              status: 400,
              headers: { 'Content-Type': 'application/json' }
            });
          }

          const result = await readCommissionSummary(env, date, scope, userId || undefined);

          return new Response(JSON.stringify({ success: true, data: result }), {
            headers: { 'Content-Type': 'application/json' }
          });
        }

        // GET 요청도 첫 번째 배치로 처리
        if (dateFromUrl) {
          if (!isAuthorizedWorkerRequest(request, env)) {
            return unauthorizedWorkerResponse(origin);
          }

          console.log(`[${executionId}] GET 요청으로 Commission 처리 시작: ${dateFromUrl}`);
          
          const result = await collectAndProcessCommissions(dateFromUrl, env); // lastId 없이
          
          if (result.status === 'continue' && env.COMMISSION_QUEUE) {
            const collectMessage: ReadMessage = {
              mode: 'collect',
              date: dateFromUrl,
              lastProcessedId: result.lastId,
              batchId: `batch_${dateFromUrl.replace(/-/g, '')}_${executionId}`,
              parentRequestId: executionId
            };
            
            await env.COMMISSION_QUEUE.send(collectMessage);
          }

          if (result.status === 'success' || result.status === 'no_data') {
            ctx.waitUntil(callNextWorker(env, executionId, dateFromUrl).catch(console.error));
          }

          return new Response(JSON.stringify(result), {
            headers: { 'Content-Type': 'application/json' }
          });
        }

        return new Response(JSON.stringify({
          worker: 'Commission',
          status: 'ready',
          executionId,
          requestedDate: dateFromUrl || 'not specified',
          timestamp: new Date().toISOString()
        }), {
          headers: { 'Content-Type': 'application/json' }
        });
      }

      return new Response('Method Not Allowed', { status: 405 });

    } catch (error: any) {
      console.error(`[${executionId}] HTTP 요청 처리 실패:`, error);
      
      await saveLogDirectly('error', '수수료 시스템 HTTP 요청 처리 실패', {
        executionId,
        error: error.message || String(error),
        stack: error.stack,
        url: request.url,
        method: request.method
      }, env, '/api/commission/http-error');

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

async function readCommissionSummary(env: Env, date: string, scope: string, userId?: string) {
  const r2Key = `commission-summaries/weekly/${date}.json`;
  const object = await env.POINTS_BUCKET.get(r2Key);

  if (object) {
    const payload = await object.json<any>();
    return filterCommissionSummary(payload.summary || payload, scope, userId, 'r2');
  }

  const db = drizzle(env.DB);
  const rows = await db.all(sql`
    SELECT commission_data
    FROM cf_stats
    WHERE period = 'weekly' AND date = ${date}
    LIMIT 1
  `) as Array<{ commission_data: string }>;
  const row = rows[0];

  if (row?.commission_data) {
    return filterCommissionSummary(JSON.parse(row.commission_data), scope, userId, 'd1_cf_stats');
  }

  const batchRows = await db.all<any>(sql`
    SELECT
      user_id,
      master_id,
      commission_type,
      post_id,
      SUM(COALESCE(point_by_coin, 0)) AS point_by_coin,
      SUM(COALESCE(point_by_subscription, 0)) AS point_by_subscription,
      SUM(COALESCE(view_count_coin, 0)) AS view_count_coin,
      SUM(COALESCE(view_count_subscription, 0)) AS view_count_subscription
    FROM commission_batch
    WHERE date = ${date}
      ${userId ? sql`AND (user_id = ${userId} OR master_id = ${userId})` : sql``}
    GROUP BY user_id, master_id, commission_type, post_id
  `);

  return {
    source: 'd1_commission_batch',
    date,
    scope,
    userId,
    rows: batchRows,
    totalPoints: batchRows.reduce((sum: number, row: any) => sum + Number(row.point_by_coin || 0) + Number(row.point_by_subscription || 0), 0),
    totalViews: batchRows.reduce((sum: number, row: any) => sum + Number(row.view_count_coin || 0) + Number(row.view_count_subscription || 0), 0)
  };
}

function filterCommissionSummary(summary: any, scope: string, userId: string | undefined, source: string) {
  if (!userId || scope === 'admin') {
    return { source, ...summary };
  }

  if (scope === 'agency') {
    return {
      source,
      period: summary.period,
      pointSettings: summary.pointSettings,
      teamSummary: summary.teamSummaries?.[userId] || null,
      grandTotal: summary.teamSummaries?.[userId]?.teamTotal || 0
    };
  }

  const uploader = summary.postAnalytics?.topUploaders?.find((item: any) => item.uploaderId === userId);

  return {
    source,
    period: summary.period,
    creator: uploader || null,
    individualCreators: summary.individualCreators,
    postAnalytics: {
      totalPosts: summary.postAnalytics?.totalPosts || 0,
      totalPostPoints: summary.postAnalytics?.totalPostPoints || 0,
      totalPostViews: summary.postAnalytics?.totalPostViews || 0,
      topPerformingPosts: (summary.postAnalytics?.topPerformingPosts || []).filter((post: any) => post.uploaderId === userId)
    }
  };
}

/**
 * COLLECT 메시지 처리
 */
async function handleCollectMessage(message: ReadMessage, env: Env, executionId: string, ctx: ExecutionContext): Promise<void> {
  const { date, lastProcessedId, batchId, parentRequestId, parentScheduleId } = message;
  
  console.log(`[${executionId}] COLLECT 메시지 처리: ${date}, lastId: ${lastProcessedId || '없음'}`);

  // lastProcessedId가 있으면 continue, 없으면 첫 번째 배치
  const result = await collectAndProcessCommissions(date, env, lastProcessedId);

  if (result.status === 'continue' && env.COMMISSION_QUEUE) {
    const nextCollectMessage: ReadMessage = {
      mode: 'collect',
      date,
      lastProcessedId: result.lastId,
      batchId,
      parentRequestId: parentRequestId || executionId,
      parentScheduleId
    };
    
    await env.COMMISSION_QUEUE.send(nextCollectMessage);
    console.log(`[${executionId}] 다음 COLLECT 메시지 전송 완료`);
  }

  if (result.status === 'success' || result.status === 'no_data') {
    ctx.waitUntil(callNextWorker(env, executionId, date).catch(console.error));

    await saveLogDirectly('system', '수수료 시스템 COLLECT 처리 완료', {
      executionId,
      date,
      status: result.status,
      batchId,
      parentRequestId,
      parentScheduleId
    }, env, '/api/commission/collect-complete');
  }
}

/**
 * 다음 워커 호출 (바인딩이 있는 경우)
 */
async function callNextWorker(env: Env, executionId: string, date: string): Promise<void> {
  try {
    console.log(`[${executionId}] Commission Worker에서 다음 워커 호출 시작`);
    
    if (env.CFSTATSADMIN_WORKER) {
      const request = new Request(`https://cfstatsadmin-worker/?date=${date}`, { 
        method: 'GET',
        headers: {
          'User-Agent': 'Commission-Worker',
          'X-Triggered-By': executionId,
          ...workerAuthHeaders(env)
        }
      });

      console.log(`[${executionId}] CFStats Admin Worker 호출 - GET, date: ${date}`);
      
      const callStartTime = Date.now();
      const response = await env.CFSTATSADMIN_WORKER.fetch(request);
      const callEndTime = Date.now();
      const callDuration = callEndTime - callStartTime;
      
      if (response.ok) {
        let result: any = null;
        let responseText = '';
        
        try {
          responseText = await response.text();
          if (responseText.trim()) {
            try {
              result = JSON.parse(responseText);
            } catch (jsonError) {
              result = { message: responseText };
            }
          } else {
            result = { message: 'Empty response' };
          }
        } catch (textError) {
          console.error(`[${executionId}] Failed to read response text:`, textError);
          result = { error: 'Failed to read response', details: String(textError) };
        }

        console.log(`[${executionId}] 다음 워커 CFSTATSADMIN_WORKER 호출 성공 (${callDuration}ms)`);

        await saveLogDirectly('system', '3-2_ 다음 워커 CFSTATSADMIN 호출 완료', {
          executionId,
          date,
          nextWorker: 'CFSTATSADMIN_WORKER',
          responseStatus: response.status,
          callDurationMs: callDuration,
          result
        }, env, '/api/commission/next-worker-called');
        
      } else {
        const errorText = await response.text();
        console.error(`[${executionId}] 다음 워커 호출 실패 (${callDuration}ms) - HTTP ${response.status}: ${errorText}`);
        
        await saveLogDirectly('error', '다음 워커 호출 실패 - HTTP 오류', {
          executionId,
          date,
          nextWorker: 'CFSTATSADMIN_WORKER',
          responseStatus: response.status,
          errorText,
          callDurationMs: callDuration
        }, env, '/api/commission/next-worker-http-error');
      }
      
    } else {
      console.log(`[${executionId}] CFSTATSADMIN_WORKER 바인딩이 설정되지 않음`);

      await saveLogDirectly('system', '3-2_ 수수료 시스템 처리 완전 완료 - 다음 워커 바인딩 없음', {
        executionId,
        date,
        status: 'completed_no_next_worker'
      }, env, '/api/commission/complete-no-binding');
    }
    
  } catch (error: any) {
    console.error(`[${executionId}] 다음 워커 호출 중 예외 발생:`, error);

    await saveLogDirectly('error', '다음 워커 호출 예외', {
      executionId,
      date,
      error: error.message || String(error),
      stack: error.stack
    }, env, '/api/commission/next-worker-exception');
  }
}
