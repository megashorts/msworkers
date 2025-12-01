import { Env, ScheduledEvent } from './agency-types';
import { getKoreanYesterday, getLastWeekRange, corsHeaders } from './agency-utils';
import { collectDailyData, processDailyData, syncSystemSettings } from './agency-data';
import { processWeeklySettlement } from './agency-settlement';
// processMonthlyQualification 가져오기 제거
import { 
  handleGetMasterSettings, 
  handleSaveMasterSettings, 
  handleGetDistributions, 
  handleGetStructure, 
  handleTriggerSettlement 
} from './agency-api';

export default {
  // 매일 자정에 실행되는 일일 데이터 처리
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    console.log('Starting scheduled agency points task...');
    
    const yesterday = getKoreanYesterday();
    const weekRange = getLastWeekRange();
    const now = new Date();
    const isWeeklySummaryDay = now.getDay() === 0; // 일요일 (UTC 기준, 한국 시간으로는 일요일)
    // 월간 자격 변경 처리 제거 (isMonthlyQualificationDay 변수 제거)
    
    try {
      // 0. 시스템 설정 동기화
      await syncSystemSettings(env);
      
      // 1. 일일 데이터 수집 및 처리
      await collectDailyData(yesterday, env);
      await processDailyData(yesterday, env);
      
      // 2. 주간 정산 (일요일인 경우)
      if (isWeeklySummaryDay) {
        await processWeeklySettlement(weekRange, env);
      }
      
      // 월간 자격 변경 처리 제거 (주간 정산 시 자격 변경 처리됨)
      
      console.log('Scheduled agency points task completed successfully');
      return new Response('Scheduled task completed successfully');
    } catch (error) {
      console.error('Error in scheduled agency points task:', error);
      throw error;
    }
  },
  
  // HTTP 요청 처리
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || 'https://megashorts.com';
    
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders(origin) });
    }
    
    try {
      // API 엔드포인트 라우팅
      if (url.pathname.startsWith('/api/agency')) {
        // 마스터 설정 관리
        if (url.pathname === '/api/agency/settings' && request.method === 'GET') {
          return await handleGetMasterSettings(request, env);
        }
        
        if (url.pathname === '/api/agency/settings' && request.method === 'POST') {
          return await handleSaveMasterSettings(request, env);
        }
        
        // 포인트 분배 내역 조회
        if (url.pathname === '/api/agency/distributions' && request.method === 'GET') {
          return await handleGetDistributions(request, env);
        }
        
        // 추천인 구조 조회
        if (url.pathname === '/api/agency/structure' && request.method === 'GET') {
          return await handleGetStructure(request, env);
        }
        
      // 수동 정산 트리거
      if (url.pathname === '/api/agency/trigger-settlement' && request.method === 'POST') {
        return await handleTriggerSettlement(request, env);
      }
      
      // 시스템 설정 초기화
      if (url.pathname === '/api/agency/init-settings' && request.method === 'POST') {
        try {
          // Supabase DB에서 설정값 가져와 R2에 저장
          const systemSettings = await syncSystemSettings(env);
          
          if (!systemSettings) {
            // DB에 설정이 없는 경우 요청 본문의 설정 사용
            const settings = await request.json();
            
            await env.POINTS_BUCKET.put(
              'system-settings.json',
              JSON.stringify(settings)
            );
            
            return new Response(
              JSON.stringify({
                success: true,
                data: { initialized: true, source: 'request' },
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
          
          return new Response(
            JSON.stringify({
              success: true,
              data: { initialized: true, source: 'database', settings: systemSettings },
              timestamp: new Date().toISOString()
            }),
            { 
              headers: {
                'Content-Type': 'application/json',
                ...corsHeaders(origin)
              }
            }
          );
        } catch (error) {
          console.error('Error in init-settings:', error);
          
          return new Response(
            JSON.stringify({
              success: false,
              error: error instanceof Error ? error.message : 'Unknown error',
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
      
      // 수동 자격 변경 트리거 (주간 정산 트리거로 대체)
      }
      
      // scheduled 함수 직접 호출 처리
      if (url.pathname.endsWith('/__scheduled')) {
        const dummyEvent: ScheduledEvent = {
          cron: '0 0 * * *',
          scheduledTime: Date.now(),
          type: 'scheduled'
        };
        return this.scheduled(dummyEvent, env, ctx);
      }
      
      return new Response('Not found', { 
        status: 404,
        headers: corsHeaders(origin)
      });
    } catch (error) {
      console.error('Error processing request:', error);
      return new Response('Internal server error', { 
        status: 500,
        headers: corsHeaders(origin)
      });
    }
  }
};
