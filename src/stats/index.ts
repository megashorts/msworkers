// /Users/kimryan/Desktop/megashorts-logs/src/stats/index.ts

import { Env, ScheduledEvent } from '../agency/agency-types';
import { corsHeaders } from '../agency/agency-utils';
import { 
  handleGetUploaderStats, 
  handleGetAgencyStats, 
  handleGetAdminStats,
  handleInvalidateCache
} from './stats-api';
import {
  handlePointsApplication,
  handleGetPaymentHistory,
  handleGetApplicationHistory
} from './points-api';
import {
  handleGetTeamMasterReport,
  handleGetCloudflareStats
} from './reports-api';

export default {
  // HTTP 요청 처리
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || 'https://megashorts.com';
    
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders(origin) });
    }
    
    try {
      // API 엔드포인트 라우팅
      if (url.pathname.startsWith('/api/')) {
        // 업로더 통계 조회
        if (url.pathname === '/api/stats/uploader' && request.method === 'GET') {
          return await handleGetUploaderStats(request, env);
        }
        
        // 에이전시 통계 조회
        if (url.pathname === '/api/stats/agency' && request.method === 'GET') {
          return await handleGetAgencyStats(request, env);
        }
        
        // 관리자 통계 조회
        if (url.pathname === '/api/stats/admin' && request.method === 'GET') {
          return await handleGetAdminStats(request, env);
        }
        
        // 캐시 무효화
        if (url.pathname === '/api/stats/cache/invalidate' && request.method === 'POST') {
          return await handleInvalidateCache(request, env);
        }
        
        // 포인트 지급 신청
        if (url.pathname === '/api/points/apply' && request.method === 'POST') {
          return await handlePointsApplication(request, env);
        }
        
        // 지급 내역 조회
        if (url.pathname === '/api/points/payments' && request.method === 'GET') {
          return await handleGetPaymentHistory(request, env);
        }
        
        // 지급 신청 내역 조회
        if (url.pathname === '/api/points/applications' && request.method === 'GET') {
          return await handleGetApplicationHistory(request, env);
        }
        
        // 팀마스터 리포트 조회
        if (url.pathname === '/api/reports/team-master' && request.method === 'GET') {
          return await handleGetTeamMasterReport(request, env);
        }
        
        // Cloudflare 통계 조회
        if (url.pathname === '/api/stats/cloudflare' && request.method === 'GET') {
          return await handleGetCloudflareStats(request, env);
        }
        
        // 주간 정산 데이터 조회
        if (url.pathname === '/api/stats/weekly' && request.method === 'GET') {
          const userId = url.searchParams.get('userId');
          const period = url.searchParams.get('period') || 'current';
          const type = url.searchParams.get('type') || 'uploader';
          
          if (!userId) {
            return new Response(
              JSON.stringify({
                success: false,
                error: 'Missing userId parameter',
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
          
          try {
            // 주간 정산 데이터 경로 계산
            const weeklyDataPath = `weekly-data/${period}/${type}/${userId}.json`;
            
            // R2에서 주간 정산 데이터 조회
            let weeklyData = null;
            const weeklyDataObj = await env.POINTS_BUCKET.get(weeklyDataPath);
            
            if (weeklyDataObj) {
              // R2에서 데이터 가져오기
              weeklyData = JSON.parse(await weeklyDataObj.text());
            } else {
              // 데이터가 없는 경우 오류 반환
              return new Response(
                JSON.stringify({
                  success: false,
                  error: 'Weekly data not found',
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
                data: weeklyData,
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
            console.error('Error in handleGetWeeklyData:', error);
            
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
