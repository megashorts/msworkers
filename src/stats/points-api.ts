// /Users/kimryan/Desktop/megashorts-logs/src/stats/points-api.ts

import { Env } from '../agency/agency-types';
import { corsHeaders } from '../agency/agency-utils';
import { getFromPermanentCache, getFromTemporaryCache, TEMPORARY_CACHE_TTL } from './stats-api';

// Vercel API 기본 URL
const VERCEL_API_BASE_URL = 'https://megashorts.com/api';

// 포인트 지급 신청 API 핸들러
export async function handlePointsApplication(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const origin = request.headers.get('Origin') || 'https://megashorts.com';
  
  // POST 요청만 허용
  if (request.method !== 'POST') {
    return new Response(
      JSON.stringify({
        success: false,
        error: 'Method not allowed',
        timestamp: new Date().toISOString()
      }),
      { 
        status: 405,
        headers: {
          'Content-Type': 'application/json',
          ...corsHeaders(origin)
        }
      }
    );
  }
  
  try {
    // 요청 본문 파싱
    const body = await request.json() as any;
    const { userId, amount, bankInfo, reason } = body;
    
    if (!userId || !amount || !bankInfo) {
      return new Response(
        JSON.stringify({
          success: false,
          error: 'Missing required fields',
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
    
    // 사용자 정보 및 포인트 잔액 확인
    let user;
    try {
      const response = await fetch(`${VERCEL_API_BASE_URL}/points/users/${userId}`, {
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
          points: number;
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
    
    // 포인트 잔액 확인
    if (user.points < amount) {
      return new Response(
        JSON.stringify({
          success: false,
          error: 'Insufficient points',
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
    
    // 지급 신청 정보 생성
    const applicationId = crypto.randomUUID();
    const now = new Date();
    const application = {
      id: applicationId,
      userId,
      username: user.username,
      amount,
      bankInfo,
      reason: reason || '',
      status: 'PENDING', // PENDING, APPROVED, REJECTED
      createdAt: now.toISOString(),
      updatedAt: now.toISOString()
    };
    
    // R2에 지급 신청 정보 저장
    const yearMonth = now.toISOString().substring(0, 7); // YYYY-MM
    const applicationsPath = `points-applications/${yearMonth}/${applicationId}.json`;
    await env.POINTS_BUCKET.put(applicationsPath, JSON.stringify(application));
    
    // 사용자별 지급 신청 목록에 추가
    const userApplicationsPath = `user-applications/${userId}.json`;
    let userApplications = await getFromPermanentCache(userApplicationsPath, env) || { applications: [] };
    userApplications.applications.push({
      id: applicationId,
      amount,
      status: 'PENDING',
      createdAt: now.toISOString()
    });
    userApplications.lastUpdated = now.toISOString();
    
    // R2에 사용자별 지급 신청 목록 저장
    await env.POINTS_BUCKET.put(userApplicationsPath, JSON.stringify(userApplications));
    
    // 결과 반환
    return new Response(
      JSON.stringify({
        success: true,
        data: {
          applicationId,
          status: 'PENDING',
          timestamp: now.toISOString()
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
    console.error('Error in handlePointsApplication:', error);
    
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

// 지급 내역 조회 API 핸들러
export async function handleGetPaymentHistory(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const origin = request.headers.get('Origin') || 'https://megashorts.com';
  const userId = url.searchParams.get('userId');
  const page = parseInt(url.searchParams.get('page') || '1', 10);
  const limit = parseInt(url.searchParams.get('limit') || '10', 10);
  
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
    // 사용자별 지급 내역 조회
    const userPaymentsPath = `user-payments/${userId}.json`;
    let userPayments = await getFromPermanentCache(userPaymentsPath, env) || { payments: [] };
    
    // 페이지네이션 적용
    const startIndex = (page - 1) * limit;
    const endIndex = startIndex + limit;
    const paginatedPayments = userPayments.payments.slice(startIndex, endIndex);
    
    // 결과 반환
    return new Response(
      JSON.stringify({
        success: true,
        data: {
          payments: paginatedPayments,
          pagination: {
            total: userPayments.payments.length,
            page,
            limit,
            totalPages: Math.ceil(userPayments.payments.length / limit)
          },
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
    console.error('Error in handleGetPaymentHistory:', error);
    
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

// 지급 신청 내역 조회 API 핸들러
export async function handleGetApplicationHistory(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const origin = request.headers.get('Origin') || 'https://megashorts.com';
  const userId = url.searchParams.get('userId');
  const page = parseInt(url.searchParams.get('page') || '1', 10);
  const limit = parseInt(url.searchParams.get('limit') || '10', 10);
  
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
    // 사용자별 지급 신청 내역 조회
    const userApplicationsPath = `user-applications/${userId}.json`;
    let userApplications = await getFromPermanentCache(userApplicationsPath, env) || { applications: [] };
    
    // 페이지네이션 적용
    const startIndex = (page - 1) * limit;
    const endIndex = startIndex + limit;
    const paginatedApplications = userApplications.applications.slice(startIndex, endIndex);
    
    // 결과 반환
    return new Response(
      JSON.stringify({
        success: true,
        data: {
          applications: paginatedApplications,
          pagination: {
            total: userApplications.applications.length,
            page,
            limit,
            totalPages: Math.ceil(userApplications.applications.length / limit)
          },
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
    console.error('Error in handleGetApplicationHistory:', error);
    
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
