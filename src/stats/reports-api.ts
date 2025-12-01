// /Users/kimryan/Desktop/megashorts-logs/src/stats/reports-api.ts

import { Env } from '../agency/agency-types';
import { corsHeaders } from '../agency/agency-utils';
import { getFromPermanentCache, getFromTemporaryCache, TEMPORARY_CACHE_TTL } from './stats-api';

// Vercel API 기본 URL
const VERCEL_API_BASE_URL = 'https://megashorts.com/api';

// 팀마스터 리포트 API 핸들러
export async function handleGetTeamMasterReport(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const origin = request.headers.get('Origin') || 'https://megashorts.com';
  const userId = url.searchParams.get('userId');
  const weekKey = url.searchParams.get('week'); // 형식: YYYY-WW (예: 2025-10)
  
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
    // 1. 사용자 정보 및 팀마스터 권한 확인
    let user;
    try {
      const response = await fetch(`${VERCEL_API_BASE_URL}/users/info?userId=${userId}`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json'
        }
      });
      
      if (!response.ok) {
        throw new Error(`API error (${response.status}): ${await response.text()}`);
      }
      
      const result = await response.json() as { 
        success: boolean; 
        data?: { 
          id: string;
          username: string;
          role: string;
        } 
      };
      
      if (!result.success || !result.data) {
        return new Response(
          JSON.stringify({
            success: false,
            error: 'User not found',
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
      
      user = result.data;
    } catch (apiError) {
      console.error('API call failed for user info:', apiError);
      return new Response(
        JSON.stringify({
          success: false,
          error: 'Failed to retrieve user information',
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
    const isAdmin = user.role === 'ADMIN';
    const isTeamMaster = user.role === 'TEAM_MASTER';
    
    if (!isAdmin && !isTeamMaster) {
      return new Response(
        JSON.stringify({
          success: false,
          error: 'Unauthorized',
          timestamp: new Date().toISOString()
        }),
        { 
          status: 403,
          headers: {
            'Content-Type': 'application/json',
            ...corsHeaders(origin)
          }
        }
      );
    }
    
    // 2. 주차 정보 계산
    let targetWeekKey = weekKey;
    if (!targetWeekKey) {
      // 현재 주차 계산
      const now = new Date();
      const year = now.getFullYear();
      const week = Math.floor((now.getDate() - 1) / 7) + 1;
      targetWeekKey = `${year}-W${week.toString().padStart(2, '0')}`;
    }
    
    // 3. 팀마스터 리포트 조회
    const reportPath = `team-master-reports/${targetWeekKey}/${userId}.json`;
    let report = await getFromPermanentCache(reportPath, env);
    
    // 리포트가 없는 경우 기본 정보 반환
    if (!report) {
      report = {
        userId,
        username: user.username,
        weekKey: targetWeekKey,
        teamMembers: [],
        totalReferrals: 0,
        totalViews: 0,
        totalPoints: 0,
        dailyStats: [],
        topMembers: [],
        lastUpdated: new Date().toISOString()
      };
    }
    
    // 4. 결과 반환
    return new Response(
      JSON.stringify({
        success: true,
        data: {
          ...report,
          timestamp: new Date().toISOString()
        }
      }),
      { 
        headers: {
          'Content-Type': 'application/json',
          ...corsHeaders(origin)
        }
      }
    );
  } catch (error) {
    console.error('Error in handleGetTeamMasterReport:', error);
    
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

// Cloudflare 통계 연동 API 핸들러
export async function handleGetCloudflareStats(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const origin = request.headers.get('Origin') || 'https://megashorts.com';
  const userId = url.searchParams.get('userId');
  const postId = url.searchParams.get('postId');
  const period = url.searchParams.get('period') || '7d'; // 기본값: 7일
  
  try {
    // 권한 확인 부분 생략 - 캐시된 데이터 반환
    console.log(`Cloudflare stats requested for userId: ${userId}, postId: ${postId}, period: ${period}`);
    
    // 2. Cloudflare 통계 캐시 경로 계산
    let statsPath = '';
    
    if (postId) {
      // 특정 포스트 통계
      statsPath = `cloudflare-stats/posts/${postId}/${period}.json`;
    } else if (userId) {
      // 사용자별 통계
      statsPath = `cloudflare-stats/users/${userId}/${period}.json`;
    } else {
      // 전체 통계
      statsPath = `cloudflare-stats/global/${period}.json`;
    }
    
    // 3. 캐시에서 통계 조회
    let stats = await getFromPermanentCache(statsPath, env);
    
    // 캐시에 없는 경우 Cloudflare GraphQL API 호출 (실제 구현 시 추가)
    if (!stats) {
      // 임시 데이터 - 프론트엔드에서 필요한 viewerDistribution 데이터 추가
      stats = {
        viewersByCountry: [
          { country: 'KR', views: 1250 },
          { country: 'US', views: 850 },
          { country: 'JP', views: 450 },
          { country: 'CN', views: 350 },
          { country: 'TW', views: 250 }
        ],
        viewersByDevice: [
          { device: 'mobile', views: 2100 },
          { device: 'desktop', views: 850 },
          { device: 'tablet', views: 200 }
        ],
        viewsByTime: [
          { date: '2025-03-01', views: 450 },
          { date: '2025-03-02', views: 480 },
          { date: '2025-03-03', views: 520 },
          { date: '2025-03-04', views: 510 },
          { date: '2025-03-05', views: 490 },
          { date: '2025-03-06', views: 550 },
          { date: '2025-03-07', views: 600 }
        ],
        totalViews: 3150,
        uniqueViewers: 2800,
        averageWatchTime: 120, // 초 단위
        lastUpdated: new Date().toISOString(),
        // 글로벌 접속자 지도에 필요한 데이터
        viewerDistribution: [
          { country: 'KR', count: 1250, latitude: 37.5665, longitude: 126.9780 },
          { country: 'US', count: 850, latitude: 37.0902, longitude: -95.7129 },
          { country: 'JP', count: 450, latitude: 35.6762, longitude: 139.6503 },
          { country: 'CN', count: 350, latitude: 35.8617, longitude: 104.1954 },
          { country: 'TW', count: 250, latitude: 23.6978, longitude: 120.9605 },
          { country: 'GB', count: 180, latitude: 55.3781, longitude: -3.4360 },
          { country: 'CA', count: 150, latitude: 56.1304, longitude: -106.3468 },
          { country: 'AU', count: 120, latitude: -25.2744, longitude: 133.7751 },
          { country: 'DE', count: 110, latitude: 51.1657, longitude: 10.4515 },
          { country: 'FR', count: 90, latitude: 46.2276, longitude: 2.2137 }
        ]
      };
      
      // 통계 저장
      await env.POINTS_BUCKET.put(statsPath, JSON.stringify(stats));
    }
    
    // 4. 결과 반환
    return new Response(
      JSON.stringify({
        success: true,
        data: {
          ...stats,
          timestamp: new Date().toISOString()
        }
      }),
      { 
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': `max-age=${TEMPORARY_CACHE_TTL}`,
          ...corsHeaders(origin)
        }
      }
    );
  } catch (error) {
    console.error('Error in handleGetCloudflareStats:', error);
    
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
