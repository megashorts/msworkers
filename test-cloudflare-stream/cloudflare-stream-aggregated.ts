// /Users/kimryan/Desktop/megashorts-logs/test-cloudflare-stream/cloudflare-stream-aggregated.ts
// 용도: 클라우드플레어 스트림의 집계된 통계 데이터를 가져오는 API
// 차이점: 개별 비디오 통계가 아닌 집계된 통계만 가져와 효율성 향상

import { Env } from '../src/agency/agency-types.js';

// 클라우드플레어 GraphQL API 엔드포인트
const CLOUDFLARE_GRAPHQL_ENDPOINT = 'https://api.cloudflare.com/client/v4/graphql';

// 날짜 범위 타입 정의
interface DateRange {
  start: string; // ISO 형식 날짜 (YYYY-MM-DD)
  end: string;   // ISO 형식 날짜 (YYYY-MM-DD)
}

// 집계된 통계 데이터 타입 정의
interface AggregatedStats {
  totalMinutesViewed: number;
  countryStats: Map<string, number>;
  uploaderStats?: Map<string, number>;
  premiumStats?: {
    premium: number;
    free: number;
  };
}

/**
 * 클라우드플레어 스트림의 집계된 통계 데이터 가져오기 (GraphQL API 사용)
 * 
 * @param env Cloudflare Workers 환경 변수
 * @param dateRange 통계 데이터 조회 날짜 범위
 * @returns 집계된 통계 데이터
 */
export async function fetchAggregatedStats(
  env: Env,
  dateRange: DateRange
): Promise<AggregatedStats> {
  try {
    console.log(`Fetching aggregated stats for date range: ${dateRange.start} to ${dateRange.end}`);
    
    // 계정 ID 및 인증 정보 가져오기
    const accountId = (env as any).CLOUDFLARE_ACCOUNT_ID;
    const apiToken = (env as any).CLOUDFLARE_API_TOKEN;
    
    if (!accountId || !apiToken) {
      throw new Error('Missing Cloudflare API credentials');
    }
    
    // GraphQL 쿼리 구성 - 국가별 집계 통계 (클라이언트 측에서 집계)
    const query = `
      query {
        viewer {
          accounts(filter: {
            accountTag: "${accountId}"
          }) {
            streamMinutesViewedAdaptiveGroups(
              filter: {
                date_geq: "${dateRange.start}"
                date_lt: "${dateRange.end}"
              }
              limit: 1000
              orderBy: [clientCountryName_ASC]
            ) {
              sum {
                minutesViewed
              }
              dimensions {
                clientCountryName
              }
            }
          }
        }
      }
    `;
    
    // GraphQL API 호출
    const response = await fetch(CLOUDFLARE_GRAPHQL_ENDPOINT, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ query })
    });
    
    if (!response.ok) {
      throw new Error(`GraphQL API error: ${response.status} ${response.statusText}`);
    }
    
    const data = await response.json();
    
    // 에러 확인
    if (data.errors) {
      throw new Error(`GraphQL error: ${JSON.stringify(data.errors)}`);
    }
    
    // 결과 데이터 추출
    const statsGroups = data.data.viewer.accounts[0].streamMinutesViewedAdaptiveGroups;
    
    // 집계 데이터 생성
    const countryStats = new Map<string, number>();
    let totalMinutesViewed = 0;
    
    for (const group of statsGroups) {
      const countryName = group.dimensions.clientCountryName || 'Unknown';
      const minutesViewed = group.sum.minutesViewed;
      
      countryStats.set(countryName, minutesViewed);
      totalMinutesViewed += minutesViewed;
    }
    
    return {
      totalMinutesViewed,
      countryStats
    };
  } catch (error) {
    console.error('Error fetching aggregated stats:', error);
    throw error;
  }
}

/**
 * 업로더별 집계 통계 가져오기 (메타데이터 기반)
 * 
 * @param env Cloudflare Workers 환경 변수
 * @param dateRange 통계 데이터 조회 날짜 범위
 * @returns 업로더별 집계 통계
 */
export async function fetchUploaderStats(
  env: Env,
  dateRange: DateRange
): Promise<Map<string, number>> {
  try {
    console.log(`Fetching uploader stats for date range: ${dateRange.start} to ${dateRange.end}`);
    
    // 계정 ID 및 인증 정보 가져오기
    const accountId = (env as any).CLOUDFLARE_ACCOUNT_ID;
    const apiToken = (env as any).CLOUDFLARE_API_TOKEN;
    
    if (!accountId || !apiToken) {
      throw new Error('Missing Cloudflare API credentials');
    }
    
    // 업로더별 통계를 가져오기 위한 쿼리
    // 참고: 이 부분은 클라우드플레어 API가 업로더별 집계를 지원하는 경우에만 작동
    // 현재는 메타데이터 기반 집계가 직접 지원되지 않을 수 있음
    const query = `
      query {
        viewer {
          accounts(filter: {
            accountTag: "${accountId}"
          }) {
            streamMinutesViewedAdaptiveGroups(
              filter: {
                date_geq: "${dateRange.start}"
                date_lt: "${dateRange.end}"
              }
              limit: 1000
            ) {
              sum {
                minutesViewed
              }
              dimensions {
                uid
              }
            }
          }
        }
      }
    `;
    
    // GraphQL API 호출
    const response = await fetch(CLOUDFLARE_GRAPHQL_ENDPOINT, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ query })
    });
    
    if (!response.ok) {
      throw new Error(`GraphQL API error: ${response.status} ${response.statusText}`);
    }
    
    const data = await response.json();
    
    // 에러 확인
    if (data.errors) {
      throw new Error(`GraphQL error: ${JSON.stringify(data.errors)}`);
    }
    
    // 결과 데이터 추출
    const statsGroups = data.data.viewer.accounts[0].streamMinutesViewedAdaptiveGroups;
    
    // 비디오 ID별 시청 시간 맵 생성
    const videoStats = new Map<string, number>();
    
    for (const group of statsGroups) {
      const videoId = group.dimensions.uid;
      const minutesViewed = group.sum.minutesViewed;
      
      videoStats.set(videoId, minutesViewed);
    }
    
    // 비디오 메타데이터 가져오기 (업로더 정보)
    const uploaderStats = new Map<string, number>();
    
    // 비디오 ID 목록 생성 (최대 20개씩 처리)
    const videoIds = Array.from(videoStats.keys());
    const batchSize = 20;
    
    for (let i = 0; i < videoIds.length; i += batchSize) {
      const batch = videoIds.slice(i, i + batchSize);
      
      // 비디오 메타데이터 가져오기
      await Promise.all(batch.map(async (videoId) => {
        try {
          const response = await fetch(
            `https://api.cloudflare.com/client/v4/accounts/${accountId}/stream/${videoId}`,
            {
              headers: {
                'Authorization': `Bearer ${apiToken}`,
                'Content-Type': 'application/json'
              }
            }
          );
          
          if (response.ok) {
            const data = await response.json();
            const uploaderId = data.result.meta?.uploaderId;
            
            if (uploaderId) {
              const minutesViewed = videoStats.get(videoId) || 0;
              const currentMinutes = uploaderStats.get(uploaderId) || 0;
              uploaderStats.set(uploaderId, currentMinutes + minutesViewed);
            }
          }
        } catch (error) {
          console.warn(`Failed to fetch metadata for video ${videoId}:`, error);
        }
      }));
      
      // 너무 많은 요청을 한 번에 보내지 않도록 지연
      if (i + batchSize < videoIds.length) {
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }
    
    return uploaderStats;
  } catch (error) {
    console.error('Error fetching uploader stats:', error);
    throw error;
  }
}

/**
 * 유료/무료 비디오 집계 통계 가져오기
 * 
 * @param env Cloudflare Workers 환경 변수
 * @param dateRange 통계 데이터 조회 날짜 범위
 * @returns 유료/무료 집계 통계
 */
export async function fetchPremiumStats(
  env: Env,
  dateRange: DateRange
): Promise<{ premium: number, free: number }> {
  try {
    console.log(`Fetching premium stats for date range: ${dateRange.start} to ${dateRange.end}`);
    
    // 계정 ID 및 인증 정보 가져오기
    const accountId = (env as any).CLOUDFLARE_ACCOUNT_ID;
    const apiToken = (env as any).CLOUDFLARE_API_TOKEN;
    
    if (!accountId || !apiToken) {
      throw new Error('Missing Cloudflare API credentials');
    }
    
    // 유료/무료 통계를 가져오기 위한 쿼리
    // 참고: 이 부분은 클라우드플레어 API가 메타데이터 기반 집계를 지원하는 경우에만 작동
    const query = `
      query {
        viewer {
          accounts(filter: {
            accountTag: "${accountId}"
          }) {
            streamMinutesViewedAdaptiveGroups(
              filter: {
                date_geq: "${dateRange.start}"
                date_lt: "${dateRange.end}"
              }
              limit: 1000
            ) {
              sum {
                minutesViewed
              }
              dimensions {
                uid
              }
            }
          }
        }
      }
    `;
    
    // GraphQL API 호출
    const response = await fetch(CLOUDFLARE_GRAPHQL_ENDPOINT, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ query })
    });
    
    if (!response.ok) {
      throw new Error(`GraphQL API error: ${response.status} ${response.statusText}`);
    }
    
    const data = await response.json();
    
    // 에러 확인
    if (data.errors) {
      throw new Error(`GraphQL error: ${JSON.stringify(data.errors)}`);
    }
    
    // 결과 데이터 추출
    const statsGroups = data.data.viewer.accounts[0].streamMinutesViewedAdaptiveGroups;
    
    // 비디오 ID별 시청 시간 맵 생성
    const videoStats = new Map<string, number>();
    
    for (const group of statsGroups) {
      const videoId = group.dimensions.uid;
      const minutesViewed = group.sum.minutesViewed;
      
      videoStats.set(videoId, minutesViewed);
    }
    
    // 비디오 메타데이터 가져오기 (유료/무료 정보)
    let premiumMinutes = 0;
    let freeMinutes = 0;
    
    // 비디오 ID 목록 생성 (최대 20개씩 처리)
    const videoIds = Array.from(videoStats.keys());
    const batchSize = 20;
    
    for (let i = 0; i < videoIds.length; i += batchSize) {
      const batch = videoIds.slice(i, i + batchSize);
      
      // 비디오 메타데이터 가져오기
      await Promise.all(batch.map(async (videoId) => {
        try {
          const response = await fetch(
            `https://api.cloudflare.com/client/v4/accounts/${accountId}/stream/${videoId}`,
            {
              headers: {
                'Authorization': `Bearer ${apiToken}`,
                'Content-Type': 'application/json'
              }
            }
          );
          
          if (response.ok) {
            const data = await response.json();
            const isPremium = data.result.meta?.isPremium === 'true';
            const minutesViewed = videoStats.get(videoId) || 0;
            
            if (isPremium) {
              premiumMinutes += minutesViewed;
            } else {
              freeMinutes += minutesViewed;
            }
          }
        } catch (error) {
          console.warn(`Failed to fetch metadata for video ${videoId}:`, error);
        }
      }));
      
      // 너무 많은 요청을 한 번에 보내지 않도록 지연
      if (i + batchSize < videoIds.length) {
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }
    
    return { premium: premiumMinutes, free: freeMinutes };
  } catch (error) {
    console.error('Error fetching premium stats:', error);
    throw error;
  }
}

/**
 * 모든 집계 통계 한 번에 가져오기
 * 
 * @param env Cloudflare Workers 환경 변수
 * @param dateRange 통계 데이터 조회 날짜 범위
 * @param options 추가 옵션 (업로더별, 유료/무료 통계 포함 여부)
 * @returns 모든 집계 통계
 */
export async function fetchAllAggregatedStats(
  env: Env,
  dateRange: DateRange,
  options: { includeUploaderStats?: boolean, includePremiumStats?: boolean } = {}
): Promise<AggregatedStats> {
  // 기본 집계 통계 가져오기 (국가별 통계)
  const baseStats = await fetchAggregatedStats(env, dateRange);
  
  // 업로더별 통계 가져오기 (선택적)
  let uploaderStats: Map<string, number> | undefined;
  if (options.includeUploaderStats) {
    uploaderStats = await fetchUploaderStats(env, dateRange);
  }
  
  // 유료/무료 통계 가져오기 (선택적)
  let premiumStats: { premium: number, free: number } | undefined;
  if (options.includePremiumStats) {
    premiumStats = await fetchPremiumStats(env, dateRange);
  }
  
  return {
    ...baseStats,
    uploaderStats,
    premiumStats
  };
}
