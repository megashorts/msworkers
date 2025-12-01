import { Env } from '../../shared/types';
import { corsHeaders } from '../../shared/utils';
import { updateSystemSettings, getSystemSettingsFile } from './settings';
import { sendLogToWorker } from '../../shared/log-client';

export default {
  // 수동 실행 엔드포인트
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || 'https://megashorts.com';
    
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders(origin) });
    }
    
    try {
      // 엔드포인트 처리
      if (url.pathname.endsWith('/collect-settings') && request.method === 'POST') {
        // 요청 본문에서 설정 데이터 가져오기
        const requestData = await request.json() as { settings?: any };
        
        // 시스템 설정 수집 및 저장
        const result = await updateSystemSettings(env, requestData.settings);
        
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
        // 시스템 설정 파일 가져오기
        const settingsFile = await getSystemSettingsFile(env);
        
        if (!settingsFile) {
          return new Response(
            JSON.stringify({
              success: false,
              message: '시스템 설정 파일이 존재하지 않음',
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
            settings: settingsFile.settings,
            lastUpdated: settingsFile.lastUpdated,
            version: settingsFile.version,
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
      await sendLogToWorker('error', '시스템 설정 워커 오류', { 
        error: error instanceof Error ? error.message : String(error)
      }, env);
      
      return new Response('Internal server error', { 
        status: 500,
        headers: corsHeaders(origin)
      });
    }
  }
};
