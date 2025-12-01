// /Users/kimryan/Desktop/megashorts-logs/src/uploader/index.ts

import { Env, ScheduledEvent } from '../agency/agency-types';
import { getKoreanYesterday, getLastWeekRange, corsHeaders } from '../agency/agency-utils';
import { syncSystemSettings } from '../agency/agency-data';
import { processUploaderWeeklySettlement } from './uploader-settlement';

export default {
  // 매일 자정에 실행되는 일일 데이터 처리
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    console.log('Starting scheduled uploader points task...');
    
    const weekRange = getLastWeekRange();
    const now = new Date();
    const isWeeklySummaryDay = now.getDay() === 0; // 일요일 (UTC 기준, 한국 시간으로는 일요일)
    
    try {
      // 0. 시스템 설정 동기화
      await syncSystemSettings(env);
      
      // 주간 정산 (일요일인 경우)
      if (isWeeklySummaryDay) {
        await processUploaderWeeklySettlement(weekRange, env);
      }
      
      console.log('Scheduled uploader points task completed successfully');
      return new Response('Scheduled task completed successfully');
    } catch (error) {
      console.error('Error in scheduled uploader points task:', error);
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
      if (url.pathname.startsWith('/api/uploader')) {
        // 업로더 포인트 내역 조회
        if (url.pathname === '/api/uploader/earnings' && request.method === 'GET') {
          return await handleGetUploaderEarnings(request, env);
        }
        
        // 포스트별 수익 내역 조회
        if (url.pathname === '/api/uploader/post-earnings' && request.method === 'GET') {
          return await handleGetPostEarnings(request, env);
        }
        
        // 수동 정산 트리거
        if (url.pathname === '/api/uploader/trigger-settlement' && request.method === 'POST') {
          return await handleTriggerUploaderSettlement(request, env);
        }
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

// 업로더 포인트 내역 조회 핸들러
async function handleGetUploaderEarnings(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const origin = request.headers.get('Origin') || 'https://megashorts.com';
  const userId = url.searchParams.get('userId');
  const year = url.searchParams.get('year');
  const week = url.searchParams.get('week');
  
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
    let earnings = [];
    
    if (year && week) {
      // 특정 주 조회
      const weekKey = `${year}-W${week.padStart(2, '0')}`;
      const earningsResponse = await env.POINTS_BUCKET.get(`weekly-uploader-settlements/${weekKey}.json`);
      
      if (earningsResponse) {
        const allEarnings = JSON.parse(await earningsResponse.text());
        earnings = allEarnings.filter((e: any) => e.userId === userId);
      }
    } else {
      // 최근 4주 조회
      const now = new Date();
      const currentYear = now.getFullYear();
      
      // 최근 4주의 파일 목록 가져오기
      const weeklyFiles = await env.POINTS_BUCKET.list({
        prefix: 'weekly-uploader-settlements/',
        delimiter: '/'
      });
      
      // 파일 이름으로 정렬 (최신 순)
      const sortedFiles = weeklyFiles.objects
        .map(obj => obj.key)
        .sort()
        .reverse()
        .slice(0, 4);
      
      // 각 파일에서 사용자 관련 수익 내역 가져오기
      for (const fileKey of sortedFiles) {
        const earningsResponse = await env.POINTS_BUCKET.get(fileKey);
        
        if (earningsResponse) {
          const allEarnings = JSON.parse(await earningsResponse.text());
          const userEarnings = allEarnings.filter((e: any) => e.userId === userId);
          
          earnings.push(...userEarnings);
        }
      }
    }
    
    return new Response(
      JSON.stringify({
        success: true,
        data: earnings,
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
    console.error('Error in handleGetUploaderEarnings:', error);
    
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

// 포스트별 수익 내역 조회 핸들러
async function handleGetPostEarnings(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const origin = request.headers.get('Origin') || 'https://megashorts.com';
  const uploaderId = url.searchParams.get('uploaderId');
  const postId = url.searchParams.get('postId');
  const year = url.searchParams.get('year');
  const week = url.searchParams.get('week');
  
  if (!uploaderId && !postId) {
    return new Response(
      JSON.stringify({
        success: false,
        error: 'Missing uploaderId or postId parameter',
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
    let earnings = [];
    
    if (year && week) {
      // 특정 주 조회
      const weekKey = `${year}-W${week.padStart(2, '0')}`;
      const earningsResponse = await env.POINTS_BUCKET.get(`weekly-post-earnings/${weekKey}.json`);
      
      if (earningsResponse) {
        const allEarnings = JSON.parse(await earningsResponse.text());
        
        // uploaderId 또는 postId로 필터링
        earnings = allEarnings.filter((e: any) => 
          (uploaderId && e.uploaderId === uploaderId) || 
          (postId && e.postId === postId)
        );
      }
    } else {
      // 최근 4주 조회
      const now = new Date();
      const currentYear = now.getFullYear();
      
      // 최근 4주의 파일 목록 가져오기
      const weeklyFiles = await env.POINTS_BUCKET.list({
        prefix: 'weekly-post-earnings/',
        delimiter: '/'
      });
      
      // 파일 이름으로 정렬 (최신 순)
      const sortedFiles = weeklyFiles.objects
        .map(obj => obj.key)
        .sort()
        .reverse()
        .slice(0, 4);
      
      // 각 파일에서 관련 수익 내역 가져오기
      for (const fileKey of sortedFiles) {
        const earningsResponse = await env.POINTS_BUCKET.get(fileKey);
        
        if (earningsResponse) {
          const allEarnings = JSON.parse(await earningsResponse.text());
          
          // uploaderId 또는 postId로 필터링
          const filteredEarnings = allEarnings.filter((e: any) => 
            (uploaderId && e.uploaderId === uploaderId) || 
            (postId && e.postId === postId)
          );
          
          earnings.push(...filteredEarnings);
        }
      }
    }
    
    return new Response(
      JSON.stringify({
        success: true,
        data: earnings,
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
    console.error('Error in handleGetPostEarnings:', error);
    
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

// 수동 정산 트리거 핸들러
async function handleTriggerUploaderSettlement(request: Request, env: Env): Promise<Response> {
  const origin = request.headers.get('Origin') || 'https://megashorts.com';
  
  try {
    const body = await request.json() as { startDate: string; endDate: string };
    const { startDate, endDate } = body;
    
    if (!startDate || !endDate) {
      return new Response(
        JSON.stringify({
          success: false,
          error: 'Missing date range',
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
    
    // 날짜 범위 검증
    const start = new Date(startDate);
    const end = new Date(endDate);
    
    if (isNaN(start.getTime()) || isNaN(end.getTime())) {
      return new Response(
        JSON.stringify({
          success: false,
          error: 'Invalid date format',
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
    
    if (start > end) {
      return new Response(
        JSON.stringify({
          success: false,
          error: 'Start date must be before end date',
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
    
    // 주간 정산 실행
    const weekRange = {
      start: startDate,
      end: endDate
    };
    
    await processUploaderWeeklySettlement(weekRange, env);
    
    return new Response(
      JSON.stringify({
        success: true,
        data: { triggered: true },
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
    console.error('Error in handleTriggerUploaderSettlement:', error);
    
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
