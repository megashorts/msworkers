// import { Env, ScheduledEvent } from '../../shared/types';
// import { getKoreanYesterday, corsHeaders } from '../../shared/utils';
// import { collectDailyPayments } from './collector';
// import { saveLogDirectly } from '../../shared/log-client';

// export default {
//   // 수동 실행 엔드포인트
//   async fetch(request: Request, env: Env, ctx: ExecutionContext) {
//     const url = new URL(request.url);
//     const origin = request.headers.get('Origin') || 'https://megashorts.com';
    
//     if (request.method === 'OPTIONS') {
//       return new Response(null, { headers: corsHeaders(origin) });
//     }
    
//     try {
//       // 서비스 바인딩을 통한 HTTP 방식 호출 처리
//       if (url.pathname.endsWith('/collect-payments')) {
//         try {
//           console.log('서비스 바인딩(HTTP)을 통한 결제 데이터 수집 요청 수신');
          
//           // 요청 본문 파싱
//           let targetDate;
          
//           try {
//             const requestBody = await request.json() as { date?: string };
//             targetDate = requestBody.date;
//           } catch (e) {
//             // JSON 파싱 실패 시 URL 쿼리 파라미터 확인
//             const params = new URLSearchParams(url.search);
//             targetDate = params.get('date');
//           }
          
//           // 날짜가 없으면 어제 날짜 사용
//           if (!targetDate) {
//             targetDate = getKoreanYesterday();
//           }
          
//           console.log(`서비스 바인딩을 통한 결제 데이터 수집 시작: ${targetDate}`);
          
//           // 일일 결제 데이터 수집 실행
//           const result = await collectDailyPayments(targetDate, env);
          
//           console.log('서비스 바인딩 결제 데이터 수집 결과:', result);
          
//           // 로그 생성 및 저장
//           await saveLogDirectly('system', '서비스 바인딩 결제 데이터 수집 완료', { 
//             date: targetDate,
//             result
//           }, env, '/api/payments-collector-worker/service-binding-complete');
          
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
//           console.error('서비스 바인딩 결제 데이터 수집 오류:', error);
          
//           // 오류 로그 생성 및 저장
//           await saveLogDirectly('error', '서비스 바인딩 결제 데이터 수집 오류', { 
//             error: error instanceof Error ? error.message : String(error)
//           }, env, '/api/payments-collector-worker/service-binding-error');
          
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

//       // 경로 확인 방식 개선 - 정확한 경로 매칭
//       if (url.pathname.endsWith('/collect-daily-payments') && request.method === 'POST') {
//         try {
//           // 요청 본문 파싱
//           const requestBody = await request.json() as { date?: string };
          
//           // URL 쿼리 파라미터에서 날짜 가져오기 (없으면 요청 본문에서 가져오기, 둘 다 없으면 어제 날짜 사용)
//           const params = new URLSearchParams(url.search);
//           const dateParam = params.get('date') || requestBody.date;
//           const targetDate = dateParam || getKoreanYesterday();
          
//           console.log(`수동으로 일일 결제 데이터 수집 요청: ${targetDate}`);
          
//           // 일일 데이터 수집 실행
//           const result = await collectDailyPayments(targetDate, env);
          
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
//           console.error('일일 결제데이터 수집 오류:', error);
          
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
      
//       // 404 응답 개선 - JSON 형식으로 반환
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
      
//       // 500 응답 개선 - JSON 형식으로 반환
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
// };