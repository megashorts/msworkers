// /Users/kimryan/Desktop/megashorts-logs/test-cloudflare-stream/cloudflare-stream-list-videos.ts
// 용도: 클라우드플레어 스트림의 모든 비디오 목록을 가져오는 테스트
// 차이점: 시청 통계가 아닌 실제 업로드된 모든 비디오 목록을 가져옴

import { Env } from '../src/agency/agency-types.js';

// 클라우드플레어 API 기본 URL
const CLOUDFLARE_API_BASE = 'https://api.cloudflare.com/client/v4/accounts';

// 비디오 정보 타입 정의
interface VideoInfo {
  uid: string;
  name: string;
  status: string;
  duration: number;
  size: number;
  thumbnail: string;
  created: string;
  modified: string;
  metadata?: {
    uploaderId?: string;
    isPremium?: string;
  };
}

/**
 * 클라우드플레어 스트림의 모든 비디오 목록 가져오기
 * 
 * @param env Cloudflare Workers 환경 변수
 * @returns 비디오 정보 배열
 */
export async function fetchAllVideos(env: Env): Promise<VideoInfo[]> {
  try {
    console.log('Fetching all videos from Cloudflare Stream');
    
    // 계정 ID 및 인증 정보 가져오기
    const accountId = (env as any).CLOUDFLARE_ACCOUNT_ID;
    const apiToken = (env as any).CLOUDFLARE_API_TOKEN;
    
    if (!accountId || !apiToken) {
      throw new Error('Missing Cloudflare API credentials');
    }
    
    // 모든 비디오 한 번에 가져오기 (최대 1000개)
    console.log('Fetching all videos in one request...');
    
    const response = await fetch(
      `${CLOUDFLARE_API_BASE}/${accountId}/stream?per_page=1000`,
      {
        headers: {
          'Authorization': `Bearer ${apiToken}`,
          'Content-Type': 'application/json'
        }
      }
    );
    
    if (!response.ok) {
      throw new Error(`API error: ${response.status} ${response.statusText}`);
    }
    
    const data = await response.json();
    
    if (!data.success) {
      throw new Error(`API error: ${data.errors.map((e: any) => e.message).join(', ')}`);
    }
    
    const allVideos: VideoInfo[] = data.result;
    
    console.log(`Total videos fetched: ${allVideos.length}`);
    return allVideos;
  } catch (error) {
    console.error('Error fetching videos:', error);
    throw error;
  }
}

/**
 * 업로더별 비디오 수 집계
 * 
 * @param videos 비디오 정보 배열
 * @returns 업로더별 비디오 수 맵
 */
export function aggregateVideosByUploader(videos: VideoInfo[]): Map<string, number> {
  const uploaderStats = new Map<string, number>();
  
  for (const video of videos) {
    if (video.metadata?.uploaderId) {
      const uploaderId = video.metadata.uploaderId;
      const currentCount = uploaderStats.get(uploaderId) || 0;
      uploaderStats.set(uploaderId, currentCount + 1);
    }
  }
  
  return uploaderStats;
}

/**
 * 유료/무료 비디오 수 집계
 * 
 * @param videos 비디오 정보 배열
 * @returns 유료/무료 비디오 수 객체
 */
export function aggregateVideosByPremium(videos: VideoInfo[]): { premium: number, free: number } {
  let premiumCount = 0;
  let freeCount = 0;
  
  for (const video of videos) {
    if (video.metadata?.isPremium === 'true') {
      premiumCount++;
    } else {
      freeCount++;
    }
  }
  
  return { premium: premiumCount, free: freeCount };
}

/**
 * 비디오 상태별 수 집계
 * 
 * @param videos 비디오 정보 배열
 * @returns 상태별 비디오 수 맵
 */
export function aggregateVideosByStatus(videos: VideoInfo[]): Map<string, number> {
  const statusStats = new Map<string, number>();
  
  for (const video of videos) {
    const status = video.status;
    const currentCount = statusStats.get(status) || 0;
    statusStats.set(status, currentCount + 1);
  }
  
  return statusStats;
}
