import { Env, ScheduledEvent } from '../../shared/types';
import { corsHeaders } from '../../shared/utils';
import { ReferralStructureManager } from './structure';
import { saveLogDirectly } from '../../shared/log-client';
import { RebuildRequest, SyncRequest } from './referral-structure-types';

export default {
  // 수동 실행 엔드포인트
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || 'https://megashorts.com';
    
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders(origin) });
    }
    
    try {
      const validApiKey = env.WORKER_API_KEY || env.CRON_SECRET;
      const authHeader = request.headers.get('Authorization');
      const apiKey = authHeader?.startsWith('Bearer ') ? authHeader.slice('Bearer '.length) : null;

      if (!validApiKey) {
        return new Response(
          JSON.stringify({
            success: false,
            error: 'WORKER_API_KEY 또는 CRON_SECRET 환경 변수가 필요합니다',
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

      if (apiKey !== validApiKey) {
        return new Response(
          JSON.stringify({
            success: false,
            error: 'Unauthorized',
            timestamp: new Date().toISOString()
          }),
          {
            status: 401,
            headers: {
              'Content-Type': 'application/json',
              ...corsHeaders(origin)
            }
          }
        );
      }

      // 팀마스터별 추천인 구조 검증 엔드포인트 추가
      // if (url.pathname.endsWith('/verify-referral-structure') && request.method === 'POST') {
      //   try {
      //     // 요청 본문 파싱
      //     const requestBody = await request.json() as RebuildRequest;
          
      //     if (!requestBody.masterId) {
      //       return new Response(
      //         JSON.stringify({
      //           success: false,
      //           error: '팀마스터 ID가 필요합니다',
      //           timestamp: new Date().toISOString()
      //         }),
      //         { 
      //           status: 400,
      //           headers: {
      //             'Content-Type': 'application/json',
      //             ...corsHeaders(origin)
      //           }
      //         }
      //       );
      //     }
          
      //     console.log(`팀마스터별 추천인 구조 검증 요청: ${requestBody.masterId}`);
          
      //     // 추천인 구조 관리자 초기화
      //     const manager = new ReferralStructureManager(env);
          
      //     // 팀마스터별 추천인 구조 검증 실행
      //     const result = await manager.verifyReferralStructure(requestBody.masterId);
          
      //     return new Response(
      //       JSON.stringify({
      //         success: true,
      //         data: result,
      //         timestamp: new Date().toISOString()
      //       }),
      //       { 
      //         headers: {
      //           'Content-Type': 'application/json',
      //           ...corsHeaders(origin)
      //         }
      //       }
      //     );
      //   } catch (error: any) {
      //     console.error('팀마스터별 추천인 구조 검증 오류:', error);
          
      //     // 오류 응답 반환
      //     return new Response(
      //       JSON.stringify({
      //         success: false,
      //         error: error.message || String(error),
      //         timestamp: new Date().toISOString()
      //       }),
      //       { 
      //         status: 500,
      //         headers: {
      //           'Content-Type': 'application/json',
      //           ...corsHeaders(origin)
      //         }
      //       }
      //     );
      //   }
      // }

      // // 팀마스터별 추천인 구조 재구성 엔드포인트
      // if (url.pathname.endsWith('/rebuild-referral-structure') && request.method === 'POST') {
      //   try {
      //     // 요청 본문 파싱
      //     const requestBody = await request.json() as RebuildRequest & { forceRebuild?: boolean };
          
      //     if (!requestBody.masterId) {
      //       return new Response(
      //         JSON.stringify({
      //           success: false,
      //           error: '팀마스터 ID가 필요합니다',
      //           timestamp: new Date().toISOString()
      //         }),
      //         { 
      //           status: 400,
      //           headers: {
      //             'Content-Type': 'application/json',
      //             ...corsHeaders(origin)
      //           }
      //         }
      //       );
      //     }
          
      //     console.log(`팀마스터별 추천인 구조 재구성 요청: ${requestBody.masterId}`);
          
      //     // 추천인 구조 관리자 초기화
      //     const manager = new ReferralStructureManager(env);

      //     // forceRebuild가 true이면 항상 리빌딩 수행, 그렇지 않으면 필요할 때만 수행
      //     const result = await manager.rebuildReferralStructure(requestBody.masterId, !requestBody.forceRebuild);
          
      //     return new Response(
      //       JSON.stringify({
      //         success: true,
      //         data: result,
      //         timestamp: new Date().toISOString()
      //       }),
      //       { 
      //         headers: {
      //           'Content-Type': 'application/json',
      //           ...corsHeaders(origin)
      //         }
      //       }
      //     );
      //   } catch (error: any) {
      //     console.error('팀마스터별 추천인 구조 재구성 오류:', error);
          
      //     // 오류 응답 반환
      //     return new Response(
      //       JSON.stringify({
      //         success: false,
      //         error: error.message || String(error),
      //         timestamp: new Date().toISOString()
      //       }),
      //       { 
      //         status: 500,
      //         headers: {
      //           'Content-Type': 'application/json',
      //           ...corsHeaders(origin)
      //         }
      //       }
      //     );
      //   }
      // }
      
      // 사용자 추천인 구조 동기화 엔드포인트
      if (url.pathname.endsWith('/sync-user-referral-structure') && request.method === 'POST') {
        try {
          // 요청 본문 파싱
          const requestBody = await request.json() as SyncRequest;
          
          if (!requestBody.userId || !requestBody.action || !requestBody.masterId) {
            return new Response(
              JSON.stringify({
                success: false,
                error: '사용자 ID, 동작(add/remove), 팀마스터 ID가 필요합니다',
                timestamp: new Date().toISOString()
              }),
              { 
                status: 400,
                headers: {
                  'Content-Type': 'application/json',
                  ...corsHeaders(origin)
                }
              }
            );
          }
          
          console.log(`사용자 추천인 구조 동기화 요청: ${requestBody.userId}, 동작: ${requestBody.action}, 팀마스터: ${requestBody.masterId}`);
          
          // 추천인 구조 관리자 초기화
          const manager = new ReferralStructureManager(env);
          
          // 사용자 추천인 구조 동기화 실행
          const result = await manager.syncUserReferralStructure(
            requestBody.userId,
            requestBody.action,
            requestBody.masterId
          );
          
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
          console.error('사용자 추천인 구조 동기화 오류:', error);
          
          // 오류 응답 반환
          return new Response(
            JSON.stringify({
              success: false,
              error: error.message || String(error),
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
      
      // 404 응답
      return new Response(
        JSON.stringify({
          success: false,
          error: 'Not found',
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
      console.error('Error processing request:', error);
      
      // 500 응답
      return new Response(
        JSON.stringify({
          success: false,
          error: 'Internal server error',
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

  // // 스케줄 실행 (일 1회 자동 실행)
  // async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
  //   try {
  //     console.log('추천인 구조 스케줄 실행 시작:', event.scheduledTime);
      
  //     // 여기서는 일 1회 자동 실행 시 필요한 작업을 수행합니다.
  //     // 예: 모든 팀마스터에 대해 추천인 구조 재구성
      
  //     // 추천인 구조 관리자 초기화
  //     const manager = new ReferralStructureManager(env);
      
  //     // 팀마스터 목록 조회 (예시: 실제로는 팀마스터 목록을 가져오는 로직 필요)
  //     // 이 부분은 실제 구현 시 팀마스터 목록을 가져오는 로직으로 대체해야 합니다.
  //     const { data: teamMasters, error } = await createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY)
  //       .from('users')
  //       .select('id, username')
  //       .eq('role', 'team_master'); // 팀마스터 역할을 가진 사용자 조회 (실제 역할 필드명에 맞게 수정 필요)
      
  //     if (error) {
  //       throw new Error(`팀마스터 목록 조회 오류: ${error.message}`);
  //     }
      
  //     console.log(`팀마스터 수: ${teamMasters.length}`);
      
  //     // 각 팀마스터에 대해 추천인 구조 재구성
  //     const results = [];
  //     for (const master of teamMasters) {
  //       try {
  //         const result = await manager.rebuildReferralStructure(master.id);
  //         results.push(result);
  //       } catch (masterError) {
  //         console.error(`팀마스터 ${master.username} 추천인 구조 재구성 오류:`, masterError);
  //         // 오류가 발생해도 다음 팀마스터 처리 계속
  //       }
  //     }
      
  //     console.log('추천인 구조 스케줄 실행 결과:', results);
      
  //     // 로그 생성 및 저장
  //     await saveLogDirectly('system', '추천인 구조 스케줄 실행 완료', { 
  //       results,
  //       scheduledTime: event.scheduledTime
  //     }, env, '/api/referral-structure/schedule-complete');
      
  //     return results;
  //   } catch (error) {
  //     console.error('추천인 구조 스케줄 실행 오류:', error);
      
  //     // 오류 로그 생성 및 저장
  //     await saveLogDirectly('error', '추천인 구조 스케줄 실행 오류', { 
  //       error: error instanceof Error ? error.message : String(error),
  //       scheduledTime: event.scheduledTime
  //     }, env, '/api/referral-structure/schedule-error');
      
  //     throw error;
  //   }
  // }
};
