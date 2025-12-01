// import { Env, ScheduledEvent } from '../../shared/types';
// import { getKoreanYesterday, corsHeaders } from '../../shared/utils';
// import { manageWorkers, processQueue } from './manager';
// import { saveLogDirectly } from '../../shared/log-client';

// export default {
//   // 수동 실행 엔드포인트
//   async fetch(request: Request, env: Env, ctx: ExecutionContext) {
//     const url = new URL(request.url);
//     const origin = request.headers.get('Origin') || 'https://megashorts.com';
    
//     // CORS 처리
//     if (request.method === 'OPTIONS') {
//       return new Response(null, { headers: corsHeaders(origin) });
//     }

//     console.log('전체 URL:', url.href);  // 전체 URL
//     console.log('경로:', url.pathname);  // 경로만
//     console.log('호스트:', url.hostname);  // 호스트명
    
//     try {
//       // 워커 관리자 수동 실행 엔드포인트 - 워커 실행 순서를 관리하는 엔드포인트
//       if (url.pathname.endsWith('/manage-workers') && request.method === 'POST') {
//         try {
//           // 요청 본문 파싱
//           const requestBody = await request.json() as { date?: string, startWorker?: string };
          
//           // URL 쿼리 파라미터에서 날짜 가져오기 (없으면 요청 본문에서 가져오기, 둘 다 없으면 어제 날짜 사용)
//           const params = new URLSearchParams(url.search);
//           const dateParam = params.get('date') || requestBody.date;
//           const targetDate = dateParam || getKoreanYesterday();
          
//           // 시작할 워커 지정 (기본값: viewgroup)
//           const startWorker = params.get('startWorker') || requestBody.startWorker || 'viewgroup';
          
//           console.log(`워커 관리자 수동 실행 요청: ${targetDate}, 시작 워커: ${startWorker}`);
          
//           // 워커 관리 실행 - 지정된 워커부터 순차적으로 실행
//           const result = await manageWorkers(targetDate, startWorker, env);
          
//           // 성공 응답 반환
//           return new Response(
//             JSON.stringify({
//               success: true,
//               data: result,
//               timestamp: new Date().toISOString()
//             }),
//             { 
//               headers: {
//                 'Content-Type': 'application/json',
//                 ...corsHeaders(origin)
//               }
//             }
//           );
//         } catch (error: any) {
//           console.error('워커 관리자 실행 오류:', error);
          
//           // 오류 응답 반환
//           return new Response(
//             JSON.stringify({
//               success: false,
//               error: error.message || String(error),
//               timestamp: new Date().toISOString()
//             }),
//             { 
//               status: 500,
//               headers: {
//                 'Content-Type': 'application/json',
//                 ...corsHeaders(origin)
//               }
//             }
//           );
//         }
//       }
      
//       // 수동 큐 처리 엔드포인트 - 테스트용
//       if (url.pathname.endsWith('/process-queue-manual') && request.method === 'POST') {
//         try {
//           // 요청 본문 파싱
//           const requestBody = await request.json();
          
//           console.log(`수동 큐 처리 요청 수신:`, requestBody);
          
//           // 큐 처리 실행
//           const result = await processQueue(requestBody, env);
          
//           // 성공 응답 반환
//           return new Response(
//             JSON.stringify({
//               success: true,
//               data: result,
//               timestamp: new Date().toISOString()
//             }),
//             { 
//               headers: {
//                 'Content-Type': 'application/json',
//                 ...corsHeaders(origin)
//               }
//             }
//           );
//         } catch (error: any) {
//           console.error('수동 큐 처리 오류:', error);
          
//           // 오류 응답 반환
//           return new Response(
//             JSON.stringify({
//               success: false,
//               error: error.message || String(error),
//               timestamp: new Date().toISOString()
//             }),
//             { 
//               status: 500,
//               headers: {
//                 'Content-Type': 'application/json',
//                 ...corsHeaders(origin)
//               }
//             }
//           );
//         }
//       }
      
//       // 404 응답 반환 - 요청한 엔드포인트가 없는 경우
//       return new Response(
//         JSON.stringify({
//           success: false,
//           error: 'Not found',
//           timestamp: new Date().toISOString()
//         }),
//         { 
//           status: 404,
//           headers: {
//             'Content-Type': 'application/json',
//             ...corsHeaders(origin)
//           }
//         }
//       );
//     } catch (error) {
//       console.error('Error processing request:', error);
      
//       // 500 응답 반환 - 서버 내부 오류
//       return new Response(
//         JSON.stringify({
//           success: false,
//           error: 'Internal server error',
//           timestamp: new Date().toISOString()
//         }),
//         { 
//           status: 500,
//           headers: {
//             'Content-Type': 'application/json',
//             ...corsHeaders(origin)
//           }
//         }
//       );
//     }
//   },
  
//   // 스케줄 실행 (매일 자정에 실행) - 크론 작업으로 자동 실행
//   async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
//     try {
//       console.log('워커 관리자 스케줄 실행 시작:', event.scheduledTime);
      
//       // 어제 날짜 계산
//       const yesterday = getKoreanYesterday();
//       console.log(`어제 날짜: ${yesterday}`);
      
//       // 워커 관리 실행 (기본적으로 시청 기록 그룹화 워커부터 시작)
//       const result = await manageWorkers(yesterday, 'viewgroup', env);
      
//       console.log('워커 관리자 스케줄 실행 결과:', result);
      
//       // 로그 생성 및 저장
//       await saveLogDirectly('system', '워커 관리자 스케줄 실행 완료', { 
//         date: yesterday,
//         result,
//         scheduledTime: event.scheduledTime
//       }, env, '/api/workers-manager/schedule-complete');
      
//       return result;
//     } catch (error) {
//       console.error('워커 관리자 스케줄 실행 오류:', error);
      
//       // 오류 로그 생성 및 저장
//       await saveLogDirectly('error', '워커 관리자 스케줄 실행 오류', { 
//         error: error instanceof Error ? error.message : String(error),
//         scheduledTime: event.scheduledTime
//       }, env, '/api/workers-manager/schedule-error');
      
//       throw error;
//     }
//   },
  
//   // 큐 메시지 처리 - 클라우드플레어 큐에서 메시지를 받아 처리
//   async queue(batch: MessageBatch<any>, env: Env): Promise<void> {
//     console.log(`큐 메시지 배치 수신: ${batch.messages.length}개의 메시지`);
    
//     // 배치의 각 메시지 처리
//     for (const message of batch.messages) {
//       try {
//         console.log(`큐 메시지 처리 시작:`, JSON.stringify(message.body));
        
//         // 메시지 처리
//         const result = await processQueue(message.body, env);
//         console.log(`큐 메시지 처리 완료:`, JSON.stringify(result));
//       } catch (error) {
//         console.error(`큐 메시지 처리 오류:`, error);
        
//         // 오류 로그 생성 및 저장
//         await saveLogDirectly('error', '큐 메시지 처리 오류', { 
//           error: error instanceof Error ? error.message : String(error),
//           messageBody: message.body
//         }, env, '/api/workers-manager/queue-error');
//       }
//     }
//   }
// };