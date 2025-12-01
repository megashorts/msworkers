import { Env } from '../../shared/types';
import { corsHeaders } from '../../shared/utils';
import { updateTeamMasterSettings, getTeamMasterSettingsFile } from './settings';
import { sendLogToWorker } from '../../shared/log-client';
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
      if (url.pathname.endsWith('/update-settings') && request.method === 'POST') {
        // 요청 본문에서 설정 데이터 가져오기
        const requestData = await request.json() as { 
          masterName?: string;
          settings?: MasterSettings;
        };
        
        // 필수 파라미터 확인
        if (!requestData.masterName || !requestData.settings) {
          return new Response(
            JSON.stringify({
              success: false,
              message: '필수 파라미터 누락: masterName 또는 settings',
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
        
        // 팀마스터 설정 업데이트
        const result = await updateTeamMasterSettings(
          requestData.masterName,
          requestData.settings,
          env
        );
        
        return new Response(
          JSON.stringify({
            success: result.success,
            updated: result.updated,
            message: result.message,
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
      
      if (url.pathname.endsWith('/get-settings') && request.method === 'GET') {
        // URL 파라미터에서 팀마스터 이름 가져오기
        const masterName = url.searchParams.get('masterName');
        
        if (!masterName) {
          return new Response(
            JSON.stringify({
              success: false,
              message: '필수 파라미터 누락: masterName',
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
        
        // 팀마스터 설정 파일 가져오기
        const settingsFile = await getTeamMasterSettingsFile(masterName, env);
        
        if (!settingsFile) {
          return new Response(
            JSON.stringify({
              success: false,
              message: `팀마스터 설정 파일이 존재하지 않음: ${masterName}`,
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
        }
        
        return new Response(
          JSON.stringify({
            success: true,
            settings: settingsFile,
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
      
      // 오류 로그 생성 및 전송
      await sendLogToWorker('error', '팀마스터 설정 워커 오류', { 
        error: error instanceof Error ? error.message : String(error)
      }, env);
      
      return new Response('Internal server error', { 
        status: 500,
        headers: corsHeaders(origin)
      });
    }
  }
};
