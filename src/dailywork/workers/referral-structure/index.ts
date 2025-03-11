import { Env } from '../../shared/types';
import { corsHeaders } from '../../shared/utils';
import { sendLogToWorker, saveLogDirectly } from '../../shared/log-client';
import { 
  getReferralStructureFile, 
  updateReferralStructure, 
  validateReferralStructure 
} from './structure';
import { rebuildReferralStructure } from './rebuild';
import { syncReferralStructure } from './sync';
import { 
  MemberInfo, 
  UpdateReferralStructureRequest, 
  ValidateReferralStructureRequest,
  RebuildReferralStructureRequest,
  SyncReferralStructureRequest
} from './referral-structure-types';
import { MasterSettings } from '../../../agency/agency-types';

export default {
  // 수동 실행 엔드포인트
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || 'https://megashorts.com';
    
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders(origin) });
    }
    
    try {
      // API 키 확인
      const authHeader = request.headers.get('Authorization');
      const apiKey = authHeader ? authHeader.replace('Bearer ', '') : null;
      const validApiKey = env.WORKER_API_KEY || env.CRON_SECRET;
      
      if (!validApiKey) {
        console.error('환경 변수 WORKER_API_KEY 또는 CRON_SECRET가 설정되지 않았습니다.');
        throw new Error('환경 변수 WORKER_API_KEY 또는 CRON_SECRET가 설정되지 않았습니다.');
      }
      
      if (!apiKey || apiKey !== validApiKey) {
        return new Response(
          JSON.stringify({
            success: false,
            message: '인증 실패: 유효하지 않은 API 키',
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
      
      // 엔드포인트 처리
      if (url.pathname.endsWith('/update') && request.method === 'POST') {
        // 요청 본문에서 업데이트 데이터 가져오기
        const requestData = await request.json() as UpdateReferralStructureRequest;
        
        // 필수 파라미터 확인
        if (!requestData.masterUserId || !requestData.action) {
          return new Response(
            JSON.stringify({
              success: false,
              message: '필수 파라미터 누락: masterUserId 또는 action',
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
        
        let result;
        
        // 액션에 따라 다른 함수 호출
        if (requestData.action === 'rebuild') {
          // 사용자 정보 포함 옵션 구성
          const options = {
            ...(requestData.data?.options || {}),
            userInfo: requestData.data?.userInfo
          };
          
          // 재구성 함수 호출
          result = await rebuildReferralStructure(
            requestData.masterUserId,
            options,
            env
          );
        } else if (requestData.action === 'sync') {
          // 사용자 정보 포함 옵션 구성
          const options = {
            ...(requestData.data?.options || {}),
            userInfo: requestData.data?.userInfo
          };
          
          // 동기화 함수 호출
          result = await syncReferralStructure(
            requestData.masterUserId,
            options,
            env
          );
        } else {
          // 기본 업데이트 함수 호출
          result = await updateReferralStructure(
            requestData.masterUserId,
            requestData.action,
            requestData.data || {},
            env
          );
        }
        
        return new Response(
          JSON.stringify({
            ...result,
            timestamp: new Date().toISOString()
          }),
          { 
            headers: {
              'Content-Type': 'application/json',
              ...corsHeaders(origin)
            }
          }
        );
      }
      
      // 추천인 구조 재구성 엔드포인트
      if (url.pathname.endsWith('/rebuild') && request.method === 'POST') {
        // 요청 본문에서 재구성 데이터 가져오기
        const requestData = await request.json() as RebuildReferralStructureRequest & {
          userInfo?: { username: string; displayName?: string; email?: string };
        };
        
        // 필수 파라미터 확인
        if (!requestData.masterUserId) {
          return new Response(
            JSON.stringify({
              success: false,
              message: '필수 파라미터 누락: masterUserId',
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
        
      // 추천인 구조 재구성 (사용자 정보, 설정, 회원 목록 전달)
      const options = {
        ...(requestData.options || {}),
        userInfo: requestData.userInfo,
        settings: requestData.settings,
        members: requestData.members
      };
      
      console.log(`재구성 요청 옵션:`, {
        ...options,
        members: options.members ? `${options.members.length}명의 회원` : '회원 목록 없음'
      });
        
        const result = await rebuildReferralStructure(
          requestData.masterUserId,
          options,
          env
        );
        
        return new Response(
          JSON.stringify({
            ...result,
            timestamp: new Date().toISOString()
          }),
          { 
            headers: {
              'Content-Type': 'application/json',
              ...corsHeaders(origin)
            }
          }
        );
      }
      
      // 추천인 구조 동기화 엔드포인트
      if (url.pathname.endsWith('/sync') && request.method === 'POST') {
        // 요청 본문에서 동기화 데이터 가져오기
        const requestData = await request.json() as SyncReferralStructureRequest & {
          userInfo?: { username: string; displayName?: string; email?: string };
        };
        
        // 필수 파라미터 확인
        if (!requestData.masterUserId) {
          return new Response(
            JSON.stringify({
              success: false,
              message: '필수 파라미터 누락: masterUserId',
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
        
        // 추천인 구조 동기화 (사용자 정보 전달)
        const options = {
          ...(requestData.options || {}),
          userInfo: requestData.userInfo
        };
        
        // 추천인 구조 동기화
        const result = await syncReferralStructure(
          requestData.masterUserId,
          options,
          env
        );
        
        return new Response(
          JSON.stringify({
            ...result,
            timestamp: new Date().toISOString()
          }),
          { 
            headers: {
              'Content-Type': 'application/json',
              ...corsHeaders(origin)
            }
          }
        );
      }
      
      if (url.pathname.endsWith('/get') && request.method === 'GET') {
        // URL 파라미터에서 팀마스터 ID 가져오기
        const masterUserId = url.searchParams.get('masterUserId');
        const shardIndex = url.searchParams.get('shardIndex') 
          ? parseInt(url.searchParams.get('shardIndex')!) 
          : undefined;
        
        if (!masterUserId) {
          return new Response(
            JSON.stringify({
              success: false,
              message: '필수 파라미터 누락: masterUserId',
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
        
        // 추천인 구조 파일 가져오기
        const result = await getReferralStructureFile(masterUserId, env, shardIndex);
        
        return new Response(
          JSON.stringify({
            ...result,
            timestamp: new Date().toISOString()
          }),
          { 
            headers: {
              'Content-Type': 'application/json',
              ...corsHeaders(origin)
            }
          }
        );
      }
      
      if (url.pathname.endsWith('/validate') && request.method === 'POST') {
        // 요청 본문에서 검증 데이터 가져오기
        const requestData = await request.json() as ValidateReferralStructureRequest;
        
        // 필수 파라미터 확인
        if (!requestData.masterUserId) {
          return new Response(
            JSON.stringify({
              success: false,
              message: '필수 파라미터 누락: masterUserId',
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
        
        // 추천인 구조 검증
        const result = await validateReferralStructure(requestData.masterUserId, env);
        
        return new Response(
          JSON.stringify({
            ...result,
            timestamp: new Date().toISOString()
          }),
          { 
            headers: {
              'Content-Type': 'application/json',
              ...corsHeaders(origin)
            }
          }
        );
      }
      
      // 회원 가입 이벤트 처리 (신규 회원 추가)
      if (url.pathname.endsWith('/event/signup') && request.method === 'POST') {
        const requestData = await request.json() as {
          userId: string;
          username: string;
          displayName?: string;
          email?: string;
          referrerId?: string;
          teamMasterId: string;
        };
        
        // 필수 파라미터 확인
        if (!requestData.userId || !requestData.username || !requestData.teamMasterId) {
          return new Response(
            JSON.stringify({
              success: false,
              message: '필수 파라미터 누락: userId, username 또는 teamMasterId',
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
        
        // 추천인이 없는 경우 처리하지 않음
        if (!requestData.referrerId) {
          return new Response(
            JSON.stringify({
              success: true,
              message: '추천인이 없는 회원은 추천인 구조에 추가되지 않습니다.',
              timestamp: new Date().toISOString()
            }),
            { 
              status: 200,
              headers: {
                'Content-Type': 'application/json',
                ...corsHeaders(origin)
              }
            }
          );
        }
        
        // 회원 정보 생성
        const member: MemberInfo = {
          userId: requestData.userId,
          username: requestData.username,
          displayName: requestData.displayName,
          email: requestData.email,
          level: 3, // 기본 레벨 (일반 회원)
          referrerId: requestData.referrerId,
          joinedAt: new Date().toISOString(),
          status: 'active'
        };
        
        // 추천인 구조 업데이트
        const result = await updateReferralStructure(
          requestData.teamMasterId,
          'add_member',
          { member },
          env
        );
        
        // 로그 생성 및 저장
        await saveLogDirectly('system', `회원 가입 이벤트 처리: ${requestData.username}`, { 
          userId: requestData.userId,
          teamMasterId: requestData.teamMasterId,
          referrerId: requestData.referrerId
        }, env, '/api/referral-structure/event/signup');
        
        return new Response(
          JSON.stringify({
            ...result,
            timestamp: new Date().toISOString()
          }),
          { 
            headers: {
              'Content-Type': 'application/json',
              ...corsHeaders(origin)
            }
          }
        );
      }
      
      // 회원 삭제 이벤트 처리
      if (url.pathname.endsWith('/event/delete-member') && request.method === 'POST') {
        const requestData = await request.json() as {
          userId: string;
          username: string;
          teamMasterId: string;
          teamMasterUsername?: string;
        };
        
        // 필수 파라미터 확인
        if (!requestData.userId || !requestData.teamMasterId) {
          return new Response(
            JSON.stringify({
              success: false,
              message: '필수 파라미터 누락: userId 또는 teamMasterId',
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
        
        // 유저네임이 없는 경우 userId 사용
        const username = requestData.username || requestData.userId;
        const teamMasterUsername = requestData.teamMasterUsername || requestData.teamMasterId;
        
        // 추천인 구조 업데이트
        const result = await updateReferralStructure(
          requestData.teamMasterId,
          'remove_member',
          { member: { userId: requestData.userId, username } as MemberInfo },
          env
        );
        
        // 로그 생성 및 저장
        await saveLogDirectly('system', `회원 삭제 이벤트 처리: ${username}`, { 
          userId: requestData.userId,
          username,
          teamMasterId: requestData.teamMasterId,
          teamMasterUsername
        }, env, '/api/referral-structure/event/delete-member');
        
        return new Response(
          JSON.stringify({
            ...result,
            timestamp: new Date().toISOString()
          }),
          { 
            headers: {
              'Content-Type': 'application/json',
              ...corsHeaders(origin)
            }
          }
        );
      }
      
      // 팀마스터 설정 변경 이벤트 처리
      if (url.pathname.endsWith('/event/settings-update') && request.method === 'POST') {
        const requestData = await request.json() as {
          masterUserId: string;
          settings: MasterSettings;
          userInfo?: { username: string; displayName?: string; email?: string };
        };
        
        // 필수 파라미터 확인
        if (!requestData.masterUserId || !requestData.settings) {
          return new Response(
            JSON.stringify({
              success: false,
              message: '필수 파라미터 누락: masterUserId 또는 settings',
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
        
        // 추천인 구조 업데이트
        const result = await updateReferralStructure(
          requestData.masterUserId,
          'update_settings',
          { 
            settings: requestData.settings,
            userInfo: requestData.userInfo 
          },
          env
        );
        
        // 사용자 정보 확인
        const username = requestData.userInfo?.username || '알 수 없음';
        const displayName = requestData.userInfo?.displayName || username;
        
        // 로그 생성 및 저장
        await saveLogDirectly('system', `팀마스터 설정 변경 이벤트 처리: ${username}`, { 
          masterUserId: requestData.masterUserId,
          username: username,
          displayName: displayName,
          masterType: requestData.settings.masterType
        }, env, '/api/referral-structure/event/settings-update');
        
        return new Response(
          JSON.stringify({
            ...result,
            timestamp: new Date().toISOString()
          }),
          { 
            headers: {
              'Content-Type': 'application/json',
              ...corsHeaders(origin)
            }
          }
        );
      }
      
      return new Response('Not found', { 
        status: 404,
        headers: corsHeaders(origin)
      });
    } catch (error) {
      console.error('Error processing request:', error);
      
      // 오류 로그 생성 및 저장
      const errorMessage = error instanceof Error ? error.message : String(error);
      
      // URL에서 팀마스터 정보 추출 시도
      let masterInfo = null;
      try {
        if (url.pathname.includes('/event/settings-update')) {
          const requestBody = await request.clone().json() as {
            masterUserId?: string;
            userInfo?: { username?: string; displayName?: string; email?: string };
          };
          
          if (requestBody.userInfo?.username) {
            masterInfo = {
              masterUserId: requestBody.masterUserId || 'unknown',
              username: requestBody.userInfo.username
            };
          }
        }
      } catch (e) {
        console.error('오류 로그 생성 중 추가 오류:', e);
      }
      
      await saveLogDirectly('error', `추천인 구조 워커 오류${masterInfo ? ` (${masterInfo.username})` : ''}`, { 
        error: errorMessage,
        masterInfo: masterInfo
      }, env, '/api/referral-structure');
      
      return new Response('Internal server error', { 
        status: 500,
        headers: corsHeaders(origin)
      });
    }
  }
};
