// /Users/kimryan/Desktop/megashorts-logs/src/agency-api.ts

import { 
  Env, 
  ApiResponse, 
  MasterSettings, 
  WeeklyPointDistribution, 
  ReferralStructure,
  MasterType
} from './agency-types';
  import { corsHeaders } from './agency-utils';
  import { getMasterSettings, saveMasterSettings } from './agency-data';
  import { processWeeklySettlement } from './agency-settlement';
  
  // 마스터 설정 조회 핸들러
  export async function handleGetMasterSettings(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || 'https://megashorts.com';
    const userId = url.searchParams.get('userId');
    
    if (!userId) {
      return new Response(
        JSON.stringify({
          success: false,
          error: 'Missing userId parameter',
          timestamp: new Date().toISOString()
        } as ApiResponse<null>),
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
      const settings = await getMasterSettings(userId, env);
      
      return new Response(
        JSON.stringify({
          success: true,
          data: settings,
          timestamp: new Date().toISOString()
        } as ApiResponse<MasterSettings | null>),
        { 
          headers: {
            'Content-Type': 'application/json',
            ...corsHeaders(origin)
          }
        }
      );
    } catch (error) {
      console.error('Error in handleGetMasterSettings:', error);
      
      return new Response(
        JSON.stringify({
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
          timestamp: new Date().toISOString()
        } as ApiResponse<null>),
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
  
  // 마스터 설정 저장 핸들러
  export async function handleSaveMasterSettings(request: Request, env: Env): Promise<Response> {
    const origin = request.headers.get('Origin') || 'https://megashorts.com';
    
    try {
      const settings = await request.json() as MasterSettings;
      
      if (!settings || !settings.userId || !settings.masterType) {
        return new Response(
          JSON.stringify({
            success: false,
            error: 'Invalid settings data',
            timestamp: new Date().toISOString()
          } as ApiResponse<null>),
          { 
            status: 400,
            headers: {
              'Content-Type': 'application/json',
              ...corsHeaders(origin)
            }
          }
        );
      }
      
      await saveMasterSettings(settings, env);
      
      return new Response(
        JSON.stringify({
          success: true,
          data: { saved: true },
          timestamp: new Date().toISOString()
        } as ApiResponse<{ saved: boolean }>),
        { 
          headers: {
            'Content-Type': 'application/json',
            ...corsHeaders(origin)
          }
        }
      );
    } catch (error) {
      console.error('Error in handleSaveMasterSettings:', error);
      
      return new Response(
        JSON.stringify({
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
          timestamp: new Date().toISOString()
        } as ApiResponse<null>),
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
  
  // 포인트 분배 내역 조회 핸들러
  export async function handleGetDistributions(request: Request, env: Env): Promise<Response> {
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
        } as ApiResponse<null>),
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
      let distributions: WeeklyPointDistribution[] = [];
      
      if (year && week) {
        // 특정 주 조회
        const weekKey = `${year}-W${week.padStart(2, '0')}`;
        const distributionsResponse = await env.POINTS_BUCKET.get(`weekly-settlements/${weekKey}.json`);
        
        if (distributionsResponse) {
          const allDistributions: WeeklyPointDistribution[] = JSON.parse(await distributionsResponse.text());
          distributions = allDistributions.filter(d => 
            d.userId === userId || 
            d.distributionDetails.some(detail => detail.masterId === userId)
          );
        }
      } else {
        // 최근 4주 조회
        const now = new Date();
        const currentYear = now.getFullYear();
        
        // 최근 4주의 파일 목록 가져오기
        const weeklyFiles = await env.POINTS_BUCKET.list({
          prefix: 'weekly-settlements/',
          delimiter: '/'
        });
        
        // 파일 이름으로 정렬 (최신 순)
        const sortedFiles = weeklyFiles.objects
          .map(obj => obj.key)
          .sort()
          .reverse()
          .slice(0, 4);
        
        // 각 파일에서 사용자 관련 분배 내역 가져오기
        for (const fileKey of sortedFiles) {
          const distributionsResponse = await env.POINTS_BUCKET.get(fileKey);
          
          if (distributionsResponse) {
            const allDistributions: WeeklyPointDistribution[] = JSON.parse(await distributionsResponse.text());
            const userDistributions = allDistributions.filter(d => 
              d.userId === userId || 
              d.distributionDetails.some(detail => detail.masterId === userId)
            );
            
            distributions.push(...userDistributions);
          }
        }
      }
      
      return new Response(
        JSON.stringify({
          success: true,
          data: distributions,
          timestamp: new Date().toISOString()
        } as ApiResponse<WeeklyPointDistribution[]>),
        { 
          headers: {
            'Content-Type': 'application/json',
            ...corsHeaders(origin)
          }
        }
      );
    } catch (error) {
      console.error('Error in handleGetDistributions:', error);
      
      return new Response(
        JSON.stringify({
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
          timestamp: new Date().toISOString()
        } as ApiResponse<null>),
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
  
  // 추천인 구조 조회 핸들러
  export async function handleGetStructure(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || 'https://megashorts.com';
    const userId = url.searchParams.get('userId');
    
    if (!userId) {
      return new Response(
        JSON.stringify({
          success: false,
          error: 'Missing userId parameter',
          timestamp: new Date().toISOString()
        } as ApiResponse<null>),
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
      // 최신 추천인 구조 가져오기
      const structureFiles = await env.POINTS_BUCKET.list({
        prefix: 'referral-structure/',
        delimiter: '/'
      });
      
      // 파일 이름으로 정렬 (최신 순)
      const latestFile = structureFiles.objects
        .map(obj => obj.key)
        .sort()
        .reverse()[0];
      
      if (!latestFile) {
        return new Response(
          JSON.stringify({
            success: false,
            error: 'No referral structure data found',
            timestamp: new Date().toISOString()
          } as ApiResponse<null>),
          { 
            status: 404,
            headers: {
              'Content-Type': 'application/json',
              ...corsHeaders(origin)
            }
          }
        );
      }
      
      const structureResponse = await env.POINTS_BUCKET.get(latestFile);
      
      if (!structureResponse) {
        return new Response(
          JSON.stringify({
            success: false,
            error: 'Failed to retrieve referral structure data',
            timestamp: new Date().toISOString()
          } as ApiResponse<null>),
          { 
            status: 500,
            headers: {
              'Content-Type': 'application/json',
              ...corsHeaders(origin)
            }
          }
        );
      }
      
      const allStructure: ReferralStructure[] = JSON.parse(await structureResponse.text());
      
      // 사용자의 추천인 구조 찾기
      const userStructure = allStructure.find(s => s.userId === userId);
      
      if (!userStructure) {
        return new Response(
          JSON.stringify({
            success: false,
            error: 'User not found in referral structure',
            timestamp: new Date().toISOString()
          } as ApiResponse<null>),
          { 
            status: 404,
            headers: {
              'Content-Type': 'application/json',
              ...corsHeaders(origin)
            }
          }
        );
      }
      
      // 사용자의 추천인 트리 구성
      const referralTree = buildReferralTree(userStructure, allStructure);
      
      return new Response(
        JSON.stringify({
          success: true,
          data: referralTree,
          timestamp: new Date().toISOString()
        } as ApiResponse<any>),
        { 
          headers: {
            'Content-Type': 'application/json',
            ...corsHeaders(origin)
          }
        }
      );
    } catch (error) {
      console.error('Error in handleGetStructure:', error);
      
      return new Response(
        JSON.stringify({
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
          timestamp: new Date().toISOString()
        } as ApiResponse<null>),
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
  
  // 추천인 트리 구성 함수
  function buildReferralTree(user: ReferralStructure, allUsers: ReferralStructure[]) {
    const tree = {
      userId: user.userId,
      username: user.username,
      userRole: user.userRole,
      agencyRoles: user.agencyRoles,
      children: [] as any[]
    };
    
    // 사용자를 추천인으로 가진 사용자 찾기
    const referrals = allUsers.filter(u => u.referredBy === user.username);
    
    // 재귀적으로 트리 구성
    for (const referral of referrals) {
      tree.children.push(buildReferralTree(referral, allUsers));
    }
    
    return tree;
  }
  
  // 수동 정산 트리거 핸들러
  export async function handleTriggerSettlement(request: Request, env: Env): Promise<Response> {
    const origin = request.headers.get('Origin') || 'https://megashorts.com';
    
    try {
      // 타입 단언을 사용하여 에러 해결
      const body = await request.json() as { startDate: string; endDate: string };
      const { startDate, endDate } = body;
      
      if (!startDate || !endDate) {
        return new Response(
          JSON.stringify({
            success: false,
            error: 'Missing date range',
            timestamp: new Date().toISOString()
          } as ApiResponse<null>),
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
          } as ApiResponse<null>),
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
          } as ApiResponse<null>),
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
      
      await processWeeklySettlement(weekRange, env);
      
      return new Response(
        JSON.stringify({
          success: true,
          data: { triggered: true },
          timestamp: new Date().toISOString()
        } as ApiResponse<{ triggered: boolean }>),
        { 
          headers: {
            'Content-Type': 'application/json',
            ...corsHeaders(origin)
          }
        }
      );
    } catch (error) {
      console.error('Error in handleTriggerSettlement:', error);
      
      return new Response(
        JSON.stringify({
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
          timestamp: new Date().toISOString()
        } as ApiResponse<null>),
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
