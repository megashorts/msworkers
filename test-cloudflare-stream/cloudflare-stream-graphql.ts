// /Users/kimryan/Desktop/megashorts-logs/test-cloudflare-stream/cloudflare-stream-graphql.ts

import { Env } from '../src/agency/agency-types.js';

// 클라우드플레어 GraphQL API 엔드포인트
const CLOUDFLARE_GRAPHQL_ENDPOINT = 'https://api.cloudflare.com/client/v4/graphql';

// 날짜 범위 타입 정의
interface DateRange {
  start: string; // ISO 형식 날짜 (YYYY-MM-DD)
  end: string;   // ISO 형식 날짜 (YYYY-MM-DD)
}

// 비디오 통계 데이터 타입 정의
interface VideoStats {
  videoId: string;
  minutesViewed: number;
  countries: {
    countryName: string;
    minutesViewed: number;
  }[];
  metadata?: {
    uploaderId?: string;
    isPremium?: boolean;
  };
}

/**
 * 클라우드플레어 스트림 통계 데이터 가져오기 (GraphQL API 사용)
 * 
 * @param env Cloudflare Workers 환경 변수
 * @param dateRange 통계 데이터 조회 날짜 범위
 * @param limit 가져올 최대 비디오 수 (기본값: 100)
 * @param lastVideoId 페이지네이션을 위한 마지막 비디오 ID (선택적)
 * @returns 통계 데이터 배열
 */
export async function fetchStreamStatsGraphQL(
  env: Env,
  dateRange: DateRange,
  limit: number = 100,
  lastVideoId?: string
): Promise<VideoStats[]> {
  try {
    console.log(`Fetching stream stats for date range: ${dateRange.start} to ${dateRange.end}`);
    
    // 계정 ID 및 인증 정보 가져오기
    const accountId = (env as any).CLOUDFLARE_ACCOUNT_ID;
    const apiToken = (env as any).CLOUDFLARE_API_TOKEN;
    
    if (!accountId || !apiToken) {
      throw new Error('Missing Cloudflare API credentials');
    }
    
    // GraphQL 쿼리 구성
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
                ${lastVideoId ? `uid_gt: "${lastVideoId}"` : ''}
              }
              orderBy: [uid_ASC]
              limit: ${limit}
            ) {
              sum {
                minutesViewed
              }
              dimensions {
                uid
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
    
    // 비디오별로 데이터 그룹화
    const videoStatsMap = new Map<string, VideoStats>();
    
    for (const group of statsGroups) {
      const videoId = group.dimensions.uid;
      const countryName = group.dimensions.clientCountryName;
      const minutesViewed = group.sum.minutesViewed;
      
      if (!videoStatsMap.has(videoId)) {
        videoStatsMap.set(videoId, {
          videoId,
          minutesViewed: 0,
          countries: []
        });
      }
      
      const videoStats = videoStatsMap.get(videoId)!;
      videoStats.minutesViewed += minutesViewed;
      
      if (countryName) {
        videoStats.countries.push({
          countryName,
          minutesViewed
        });
      }
    }
    
    // 메타데이터 가져오기 (선택적)
    if ((env as any).FETCH_METADATA) {
      await fetchVideoMetadata(env, Array.from(videoStatsMap.values()));
    }
    
    return Array.from(videoStatsMap.values());
  } catch (error) {
    console.error('Error fetching stream stats:', error);
    throw error;
  }
}

/**
 * 비디오 메타데이터 가져오기
 * 
 * @param env Cloudflare Workers 환경 변수
 * @param videos 비디오 통계 데이터 배열
 */
async function fetchVideoMetadata(env: Env, videos: VideoStats[]): Promise<void> {
  const accountId = (env as any).CLOUDFLARE_ACCOUNT_ID;
  const apiToken = (env as any).CLOUDFLARE_API_TOKEN;
  
  for (const video of videos) {
    try {
      const response = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${accountId}/stream/${video.videoId}`,
        {
          headers: {
            'Authorization': `Bearer ${apiToken}`,
            'Content-Type': 'application/json'
          }
        }
      );
      
      if (response.ok) {
        const data = await response.json();
        video.metadata = {
          uploaderId: data.result.meta?.uploaderId,
          isPremium: data.result.meta?.isPremium === 'true'
        };
      }
    } catch (error) {
      console.warn(`Failed to fetch metadata for video ${video.videoId}:`, error);
    }
  }
}

/**
 * 모든 비디오 통계 데이터 한 번에 가져오기
 * 
 * @param env Cloudflare Workers 환경 변수
 * @param dateRange 통계 데이터 조회 날짜 범위
 * @returns 모든 비디오의 통계 데이터 배열
 */
export async function fetchAllStreamStats(
  env: Env,
  dateRange: DateRange
): Promise<VideoStats[]> {
  console.log(`Fetching all stream stats for date range: ${dateRange.start} to ${dateRange.end}`);
  
  // 한 번에 모든 통계 데이터 가져오기 (최대 1000개)
  const stats = await fetchStreamStatsGraphQL(env, dateRange, 1000);
  
  console.log(`Fetched ${stats.length} videos with statistics`);
  return stats;
}

/**
 * 국가별 시청 통계 집계
 * 
 * @param stats 비디오 통계 데이터 배열
 * @returns 국가별 시청 시간 맵
 */
export function aggregateStatsByCountry(stats: VideoStats[]): Map<string, number> {
  const countryStats = new Map<string, number>();
  
  for (const video of stats) {
    for (const country of video.countries) {
      const currentMinutes = countryStats.get(country.countryName) || 0;
      countryStats.set(country.countryName, currentMinutes + country.minutesViewed);
    }
  }
  
  return countryStats;
}

/**
 * 업로더별 시청 통계 집계
 * 
 * @param stats 비디오 통계 데이터 배열
 * @returns 업로더별 시청 시간 맵
 */
export function aggregateStatsByUploader(stats: VideoStats[]): Map<string, number> {
  const uploaderStats = new Map<string, number>();
  
  for (const video of stats) {
    if (video.metadata?.uploaderId) {
      const uploaderId = video.metadata.uploaderId;
      const currentMinutes = uploaderStats.get(uploaderId) || 0;
      uploaderStats.set(uploaderId, currentMinutes + video.minutesViewed);
    }
  }
  
  return uploaderStats;
}

/**
 * 유료/무료 시청 통계 집계
 * 
 * @param stats 비디오 통계 데이터 배열
 * @returns 유료/무료 시청 시간 객체
 */
export function aggregateStatsByPremium(stats: VideoStats[]): { premium: number, free: number } {
  let premiumMinutes = 0;
  let freeMinutes = 0;
  
  for (const video of stats) {
    if (video.metadata?.isPremium) {
      premiumMinutes += video.minutesViewed;
    } else {
      freeMinutes += video.minutesViewed;
    }
  }
  
  return { premium: premiumMinutes, free: freeMinutes };
}
