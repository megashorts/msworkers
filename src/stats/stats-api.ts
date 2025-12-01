// /Users/kimryan/Desktop/megashorts-logs/src/stats/stats-api.ts

import { Env } from '../agency/agency-types';
import { corsHeaders, getWeekNumber } from '../agency/agency-utils';

// Vercel API 기본 URL
const VERCEL_API_BASE_URL = 'https://megashorts.com/api';

// 영구 캐시 (변경되지 않는 데이터용)
const permanentCache = new Map<string, any>();

// 임시 캐시 (오늘 데이터용)
const temporaryCache = new Map<string, { data: any, timestamp: number }>();

// 임시 캐시 TTL (초 단위)
export const TEMPORARY_CACHE_TTL = 900; // 15분

// 메모리 사용량 제한 (바이트)
const MAX_CACHE_SIZE = 100 * 1024 * 1024; // 100MB
let currentCacheSize = 0;

// 영구 캐시에서 데이터 가져오기 (TTL 없음)
export async function getFromPermanentCache(path: string, env: Env): Promise<any> {
  const cacheKey = `r2:${path}`;
  
  // 영구 캐시 확인
  if (permanentCache.has(cacheKey)) {
    return permanentCache.get(cacheKey);
  }
  
  // R2에서 가져오기
  try {
    const response = await env.POINTS_BUCKET.get(path);
    if (response) {
      const data = JSON.parse(await response.text());
      
      // 메모리 사용량 확인
      const dataSize = estimateSize(data);
      if (currentCacheSize + dataSize > MAX_CACHE_SIZE) {
        // 캐시 정리
        cleanupCache();
      }
      
      // 영구 캐시에 저장
      permanentCache.set(cacheKey, data);
      currentCacheSize += dataSize;
      
      return data;
    } else {
      console.log(`File not found in R2: ${path}`);
      // 파일이 없는 경우 빈 데이터 반환 (null 대신)
      return path.includes('settlements') ? [] : {};
    }
  } catch (error) {
    console.error(`Error fetching from R2: ${path}`, error);
    // 오류 발생 시 빈 데이터 반환
    return path.includes('settlements') ? [] : {};
  }
}

// 임시 캐시에서 데이터 가져오기 (TTL 적용)
export async function getFromTemporaryCache(path: string, env: Env): Promise<any> {
  const now = Date.now();
  const cacheKey = `temp:${path}`;
  
  // 임시 캐시 확인
  if (temporaryCache.has(cacheKey)) {
    const cached = temporaryCache.get(cacheKey)!;
    if (now - cached.timestamp < TEMPORARY_CACHE_TTL * 1000) {
      return cached.data;
    }
    // TTL 만료 시 캐시에서 제거
    temporaryCache.delete(cacheKey);
  }
  
  // R2에서 가져오기
  try {
    const response = await env.POINTS_BUCKET.get(path);
    if (response) {
      const data = JSON.parse(await response.text());
      
      // 임시 캐시에 저장
      temporaryCache.set(cacheKey, { data, timestamp: now });
      
      return data;
    } else {
      console.log(`File not found in R2: ${path}`);
      // 파일이 없는 경우 빈 데이터 반환 (null 대신)
      const emptyData = path.includes('stats') ? {
        todayViews: 0,
        todaySubscriptionViews: 0,
        todayCoinViews: 0,
        todayReferredUsers: 0,
        todayUsers: 0,
        todayPosts: 0,
        todayVideoViews: 0,
        lastUpdated: new Date().toISOString()
      } : {};
      
      return emptyData;
    }
  } catch (error) {
    console.error(`Error fetching from R2: ${path}`, error);
    // 오류 발생 시 빈 데이터 반환
    return path.includes('stats') ? {
      todayViews: 0,
      todaySubscriptionViews: 0,
      todayCoinViews: 0,
      todayReferredUsers: 0,
      todayUsers: 0,
      todayPosts: 0,
      todayVideoViews: 0,
      lastUpdated: new Date().toISOString()
    } : {};
  }
}

// 캐시 무효화 함수
function invalidateCache(): void {
  // 모든 캐시 초기화
  permanentCache.clear();
  temporaryCache.clear();
  currentCacheSize = 0;
  console.log('All cache invalidated');
}

// 캐시 정리 함수 (LRU 방식)
function cleanupCache(): void {
  // 현재는 간단하게 모든 캐시 초기화
  // 실제 구현에서는 LRU 알고리즘 적용 가능
  permanentCache.clear();
  temporaryCache.clear();
  currentCacheSize = 0;
  console.log('Cache cleaned up due to memory limit');
}

// 데이터 크기 추정 함수
function estimateSize(data: any): number {
  // 간단한 크기 추정 (실제로는 더 정확한 방법 필요)
  return JSON.stringify(data).length * 2;
}

// 지난 주 포인트 조회 유틸리티 함수
async function getLastWeekPoints(userId: string, env: Env): Promise<number> {
  try {
    // 지난 주 정보 계산
    const now = new Date();
    const lastWeekEnd = new Date(now);
    lastWeekEnd.setDate(now.getDate() - now.getDay());
    
    const year = lastWeekEnd.getFullYear();
    const week = Math.floor((lastWeekEnd.getDate() - 1) / 7) + 1;
    
    // 지난 주 정산 파일 조회
    const weekKey = `${year}-W${week.toString().padStart(2, '0')}`;
    
    // 업로더 정산 파일 조회
    const uploaderSettlementsPath = `weekly-uploader-settlements/${weekKey}.json`;
    const uploaderSettlements = await getFromPermanentCache(uploaderSettlementsPath, env);
    
    if (uploaderSettlements) {
      const userSettlement = uploaderSettlements.find((s: any) => s.userId === userId);
      if (userSettlement) {
        return userSettlement.grantedAmount;
      }
    }
    
    // 에이전시 정산 파일 조회
    const agencySettlementsPath = `weekly-settlements/${weekKey}.json`;
    const agencySettlements = await getFromPermanentCache(agencySettlementsPath, env);
    
    if (agencySettlements) {
      const userSettlement = agencySettlements.find((s: any) => s.userId === userId);
      if (userSettlement) {
        return userSettlement.grantedAmount;
      }
    }
    
    return 0;
  } catch (error) {
    console.error('Error in getLastWeekPoints:', error);
    return 0;
  }
}

// 업로더 통계 조회 핸들러
export async function handleGetUploaderStats(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const origin = request.headers.get('Origin') || 'https://megashorts.com';
  const userId = url.searchParams.get('userId');
  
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
    // 1. 캐시된 업로더 통계 파일 조회
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const dateStr = yesterday.toISOString().split('T')[0];
    
    // 업로더 통계 파일 경로
    const uploaderStatsPath = `uploader_stats/${dateStr}/${userId}.json`;
    
    // 영구 캐시에서 업로더 통계 조회
    let uploaderStats = await getFromPermanentCache(uploaderStatsPath, env);
    
      // 캐시에 없는 경우 기본 정보만 Vercel API에서 조회
      if (!uploaderStats) {
        try {
          // 사용자 기본 정보 조회
          const response = await fetch(`${VERCEL_API_BASE_URL}/uploader/user-info?userId=${userId}`, {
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
              userRole: number;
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
          
          const user = result.data;
          
          // 빈 통계 파일 생성 (다음 워커 실행 시 업데이트됨)
          uploaderStats = {
            userId,
            username: user.username,
            uploaderLevel: Math.max(1, Math.floor(user.userRole / 10)),
            postsCount: 0,
            videosCount: 0,
            paidVideosCount: 0,
            totalViews: 0,
            subscriptionViews: 0,
            coinViews: 0,
            lastUpdated: new Date().toISOString()
          };
          
          // 추가 데이터 조회 시도
          try {
            // 포스트 및 동영상 수 조회
            const postsResponse = await fetch(`${VERCEL_API_BASE_URL}/uploader/posts-count?userId=${userId}`, {
              method: 'GET',
              headers: {
                'Content-Type': 'application/json'
              }
            });
            
            if (postsResponse.ok) {
              const postsResult = await postsResponse.json() as { 
                success: boolean; 
                data?: { 
                  postsCount: number;
                  videosCount: number;
                  paidVideosCount: number;
                } 
              };
              
              if (postsResult.success && postsResult.data) {
                uploaderStats.postsCount = postsResult.data.postsCount;
                uploaderStats.videosCount = postsResult.data.videosCount;
                uploaderStats.paidVideosCount = postsResult.data.paidVideosCount;
              }
            }
            
            // 시청 수 조회
            const viewsResponse = await fetch(`${VERCEL_API_BASE_URL}/uploader/views-count?userId=${userId}`, {
              method: 'GET',
              headers: {
                'Content-Type': 'application/json'
              }
            });
            
            if (viewsResponse.ok) {
              const viewsResult = await viewsResponse.json() as { 
                success: boolean; 
                data?: { 
                  totalViews: number;
                  subscriptionViews: number;
                  coinViews: number;
                } 
              };
              
              if (viewsResult.success && viewsResult.data) {
                uploaderStats.totalViews = viewsResult.data.totalViews;
                uploaderStats.subscriptionViews = viewsResult.data.subscriptionViews;
                uploaderStats.coinViews = viewsResult.data.coinViews;
              }
            }
          } catch (additionalError) {
            console.error('Error fetching additional data:', additionalError);
            // 추가 데이터 조회 실패는 전체 통계 조회에 영향을 주지 않음
          }
          
          // 통계 파일 저장
          await env.POINTS_BUCKET.put(uploaderStatsPath, JSON.stringify(uploaderStats));
        } catch (apiError) {
          console.error('API call failed for user info:', apiError);
          
          // 빈 통계 반환
          return new Response(
            JSON.stringify({
              success: false,
              error: 'Failed to fetch user info',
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
    
    // 2. 현재 포인트 잔액 조회 (실시간 필요)
    let totalPoints = 0;
    try {
      const response = await fetch(`${VERCEL_API_BASE_URL}/points/users/${userId}`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json'
        }
      });
      
      if (response.ok) {
        const result = await response.json() as { success: boolean; data?: { points: number } };
        if (result.success && result.data) {
          totalPoints = result.data.points;
        }
      }
    } catch (apiError) {
      console.error('API call failed for user points:', apiError);
    }
    
    // 3. 오늘 시청 수 조회 (실시간 필요)
    const today = new Date().toISOString().split('T')[0];
    const todayStatsPath = `daily_stats/${today}/${userId}.json`;
    
    // 임시 캐시에서 오늘 통계 조회
    let todayStats = await getFromTemporaryCache(todayStatsPath, env);
    
    // 캐시에 없는 경우 Vercel API에서 조회
    if (!todayStats) {
      try {
        const response = await fetch(`${VERCEL_API_BASE_URL}/stats/daily-views?userId=${userId}&date=${today}`, {
          method: 'GET',
          headers: {
            'Content-Type': 'application/json'
          }
        });
        
        if (response.ok) {
          const result = await response.json() as { 
            success: boolean; 
            data?: { 
              totalViews: number;
              subscriptionViews: number;
              coinViews: number;
            } 
          };
          
          if (result.success && result.data) {
            todayStats = {
              todayViews: result.data.totalViews,
              todaySubscriptionViews: result.data.subscriptionViews,
              todayCoinViews: result.data.coinViews,
              lastUpdated: new Date().toISOString()
            };
            
            // 오늘 통계 저장
            await env.POINTS_BUCKET.put(todayStatsPath, JSON.stringify(todayStats));
          }
        }
      } catch (apiError) {
        console.error('API call failed for daily views:', apiError);
        
        // 빈 통계 반환
        todayStats = {
          todayViews: 0,
          todaySubscriptionViews: 0,
          todayCoinViews: 0,
          lastUpdated: new Date().toISOString()
        };
      }
    }
    
    // 4. 지난 주 포인트 조회
    const lastWeekPoints = await getLastWeekPoints(userId, env);
    
      // 5. 결과 반환
    return new Response(
      JSON.stringify({
        success: true,
        data: {
          ...uploaderStats,
          ...todayStats,
          totalPoints,
          lastWeekPoints,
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
    console.error('Error in handleGetUploaderStats:', error);
    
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

// 에이전시 통계 조회 핸들러
export async function handleGetAgencyStats(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const origin = request.headers.get('Origin') || 'https://megashorts.com';
  const userId = url.searchParams.get('userId');
  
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
    // 1. 캐시된 에이전시 통계 파일 조회
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const dateStr = yesterday.toISOString().split('T')[0];
    
    // 에이전시 통계 파일 경로
    const agencyStatsPath = `agency_stats/${dateStr}/${userId}.json`;
    
    // 영구 캐시에서 에이전시 통계 조회
    let agencyStats = await getFromPermanentCache(agencyStatsPath, env);
    
    // 캐시에 없는 경우 기본 정보만 Vercel API에서 조회
    if (!agencyStats) {
      try {
        // 사용자 기본 정보 조회
        const response = await fetch(`${VERCEL_API_BASE_URL}/uploader/user-info?userId=${userId}`, {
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
        
        const user = result.data;
        
        // 추천인 회원 수 조회
        const referredResponse = await fetch(`${VERCEL_API_BASE_URL}/agency/referred-count?username=${user.username}`, {
          method: 'GET',
          headers: {
            'Content-Type': 'application/json'
          }
        });
        
        let totalReferredUsers = 0;
        if (referredResponse.ok) {
          const referredResult = await referredResponse.json() as { success: boolean; data?: { count: number } };
          if (referredResult.success && referredResult.data) {
            totalReferredUsers = referredResult.data.count;
          }
        }
        
        // 통계 파일 생성 (다음 워커 실행 시 업데이트됨)
        agencyStats = {
          userId,
          username: user.username,
          totalReferredUsers,
          lastUpdated: new Date().toISOString()
        };
        
        // 통계 파일 저장
        await env.POINTS_BUCKET.put(agencyStatsPath, JSON.stringify(agencyStats));
      } catch (apiError) {
        console.error('API call failed for agency info:', apiError);
        
        // 빈 통계 반환
        return new Response(
          JSON.stringify({
            success: false,
            error: 'Failed to fetch agency info',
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
    
    // 2. 현재 포인트 잔액 조회 (실시간 필요)
    let totalPoints = 0;
    try {
      const response = await fetch(`${VERCEL_API_BASE_URL}/points/users/${userId}`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json'
        }
      });
      
      if (response.ok) {
        const result = await response.json() as { success: boolean; data?: { points: number } };
        if (result.success && result.data) {
          totalPoints = result.data.points;
        }
      }
    } catch (apiError) {
      console.error('API call failed for user points:', apiError);
    }
    
    // 3. 오늘 가입 회원 수 조회 (실시간 필요)
    const today = new Date().toISOString().split('T')[0];
    const todayStatsPath = `daily_agency_stats/${today}/${userId}.json`;
    
    // 임시 캐시에서 오늘 통계 조회
    let todayStats = await getFromTemporaryCache(todayStatsPath, env);
    
    // 캐시에 없는 경우 Vercel API에서 조회
    if (!todayStats) {
      try {
        const response = await fetch(`${VERCEL_API_BASE_URL}/agency/today-referred?userId=${userId}&date=${today}`, {
          method: 'GET',
          headers: {
            'Content-Type': 'application/json'
          }
        });
        
        let todayReferredUsers = 0;
        if (response.ok) {
          const result = await response.json() as { success: boolean; data?: { count: number } };
          if (result.success && result.data) {
            todayReferredUsers = result.data.count;
          }
        }
        
        todayStats = {
          todayReferredUsers,
          lastUpdated: new Date().toISOString()
        };
        
        // 오늘 통계 저장
        await env.POINTS_BUCKET.put(todayStatsPath, JSON.stringify(todayStats));
      } catch (apiError) {
        console.error('API call failed for today referred users:', apiError);
        
        // 빈 통계 반환
        todayStats = {
          todayReferredUsers: 0,
          lastUpdated: new Date().toISOString()
        };
      }
    }
    
    // 4. 지난 주 포인트 조회
    const lastWeekPoints = await getLastWeekPoints(userId, env);
    
    // 5. 결과 반환
    return new Response(
      JSON.stringify({
        success: true,
        data: {
          ...agencyStats,
          ...todayStats,
          totalPoints,
          lastWeekPoints,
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
    console.error('Error in handleGetAgencyStats:', error);
    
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

// 관리자 통계 조회 핸들러
export async function handleGetAdminStats(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const origin = request.headers.get('Origin') || 'https://megashorts.com';
  
  try {
    // 1. 캐시된 관리자 통계 파일 조회
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const dateStr = yesterday.toISOString().split('T')[0];
    
    // 관리자 통계 파일 경로
    const adminStatsPath = `admin_stats/${dateStr}.json`;
    
    // 영구 캐시에서 관리자 통계 조회
    let adminStats = await getFromPermanentCache(adminStatsPath, env);
    
    // 캐시에 없는 경우 기본 정보만 Vercel API에서 조회
    if (!adminStats) {
      try {
        // 관리자 통계 조회
        const response = await fetch(`${VERCEL_API_BASE_URL}/admin/stats`, {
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
            users: {
              total: number;
              deleted: number;
            };
            coins: {
              totalPurchaseAmount: number;
              totalPurchased: number;
              totalUsed: number;
            };
            content: {
              totalPosts: number;
              totalVideos: number;
              totalPaidVideos: number;
            };
            views: {
              totalStreamingRequests: number;
              totalViews: number;
              subscriptionViews: number;
              coinViews: number;
            };
          } 
        };
        
        if (!result.success || !result.data) {
          throw new Error('Failed to fetch admin stats');
        }
        
        // 통계 파일 생성
        adminStats = {
          ...result.data,
          lastUpdated: new Date().toISOString()
        };
        
        // 통계 파일 저장
        await env.POINTS_BUCKET.put(adminStatsPath, JSON.stringify(adminStats));
      } catch (apiError) {
        console.error('API call failed for admin stats:', apiError);
        
        // 빈 통계 반환
        return new Response(
          JSON.stringify({
            success: false,
            error: 'Failed to fetch admin stats',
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
    
    // 2. 실시간 데이터 조회
    // 구독자 수 조회
    let weeklySubscribers = 0;
    let yearlySubscribers = 0;
    
    try {
      const response = await fetch(`${VERCEL_API_BASE_URL}/uploader/subscribers-count`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json'
        }
      });
      
      if (response.ok) {
        const result = await response.json() as { 
          success: boolean; 
          data?: { 
            weekly: number;
            yearly: number;
          } 
        };
        
        if (result.success && result.data) {
          weeklySubscribers = result.data.weekly;
          yearlySubscribers = result.data.yearly;
        }
      }
    } catch (apiError) {
      console.error('API call failed for subscribers count:', apiError);
    }
    
    // 오늘 통계 조회
    const today = new Date().toISOString().split('T')[0];
    const todayStatsPath = `daily_admin_stats/${today}.json`;
    
    // 임시 캐시에서 오늘 통계 조회
    let todayStats = await getFromTemporaryCache(todayStatsPath, env);
    
    // 캐시에 없는 경우 Vercel API에서 조회
    if (!todayStats) {
      try {
        const response = await fetch(`${VERCEL_API_BASE_URL}/admin/today-stats?date=${today}`, {
          method: 'GET',
          headers: {
            'Content-Type': 'application/json'
          }
        });
        
        if (response.ok) {
          const result = await response.json() as { 
            success: boolean; 
            data?: { 
              todayUsers: number;
              todayPosts: number;
              todayVideoViews: number;
            } 
          };
          
          if (result.success && result.data) {
            todayStats = {
              todayUsers: result.data.todayUsers,
              todayPosts: result.data.todayPosts,
              todayVideoViews: result.data.todayVideoViews,
              lastUpdated: new Date().toISOString()
            };
            
            // 오늘 통계 저장
            await env.POINTS_BUCKET.put(todayStatsPath, JSON.stringify(todayStats));
          }
        }
      } catch (apiError) {
        console.error('API call failed for today stats:', apiError);
        
        // 빈 통계 반환
        todayStats = {
          todayUsers: 0,
          todayPosts: 0,
          todayVideoViews: 0,
          lastUpdated: new Date().toISOString()
        };
      }
    }
    
    // 3. 결과 반환
    return new Response(
      JSON.stringify({
        success: true,
        data: {
          ...adminStats,
          users: {
            ...adminStats.users,
            weeklySubscribers,
            yearlySubscribers,
            todayNew: todayStats.todayUsers
          },
          content: {
            ...adminStats.content,
            todayPosts: todayStats.todayPosts
          },
          views: {
            ...adminStats.views,
            todayViews: todayStats.todayVideoViews
          },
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
    console.error('Error in handleGetAdminStats:', error);
    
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

// 캐시 무효화 API 핸들러
export async function handleInvalidateCache(request: Request, env: Env): Promise<Response> {
  const origin = request.headers.get('Origin') || 'https://megashorts.com';
  
  // 관리자 권한 확인 (실제 구현 필요)
  // ...
  
  // 모든 캐시 무효화
  invalidateCache();
  
  return new Response(
    JSON.stringify({
      success: true,
      message: 'All cache invalidated',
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
