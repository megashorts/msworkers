// src/dailywork/shared/utils.ts

import { Env } from './types';

// 허용된 오리진 목록
export const ALLOWED_ORIGINS = [
  'https://www.megashorts.com',
  'https://megashorts.com',
  'http://localhost:3000'
];

// CORS 헤더 생성
export const corsHeaders = (origin: string) => ({
  'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-API-Key',
  'Access-Control-Max-Age': '86400',
  'Vary': 'Origin'
});

export function getWorkerApiKey(env: Pick<Env, 'WORKER_API_KEY' | 'CRON_SECRET'>): string | undefined {
  return env.WORKER_API_KEY || env.CRON_SECRET;
}

export function isAuthorizedWorkerRequest(
  request: Request,
  env: Pick<Env, 'WORKER_API_KEY' | 'CRON_SECRET'>
): boolean {
  const validApiKey = getWorkerApiKey(env);
  if (!validApiKey) {
    return false;
  }

  const authHeader = request.headers.get('Authorization');
  const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice('Bearer '.length) : '';
  const apiKey = request.headers.get('X-API-Key') || bearerToken;

  return apiKey === validApiKey;
}

export function workerAuthHeaders(env: Pick<Env, 'WORKER_API_KEY' | 'CRON_SECRET'>): HeadersInit {
  const apiKey = getWorkerApiKey(env);
  if (!apiKey) {
    return {};
  }

  return {
    'Authorization': `Bearer ${apiKey}`,
    'X-API-Key': apiKey
  };
}

export function unauthorizedWorkerResponse(origin: string, message = 'Unauthorized'): Response {
  return new Response(JSON.stringify({
    success: false,
    error: message,
    timestamp: new Date().toISOString()
  }), {
    status: 401,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders(origin)
    }
  });
}

// 한국 시간 기준 어제 날짜 계산
export const getKoreanYesterday = () => {
  const now = new Date();
  const koreaTime = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  koreaTime.setDate(koreaTime.getDate() - 1);
  return koreaTime.toISOString().split('T')[0];
};

// Vercel API 기본 URL
// 환경 변수를 통해 개발 환경과 프로덕션 환경을 구분
// 개발 환경에서는 localhost 또는 IP 주소를 사용하고, 프로덕션 환경에서는 megashorts.com을 사용
export const getApiBaseUrl = (env: Env) => {
  // 환경 변수가 설정되어 있으면 해당 값 사용
  if (env.API_BASE_URL) {
    return env.API_BASE_URL;
  }
  
  // 환경 변수가 설정되어 있지 않으면 기본값 사용
  // 개발 환경에서는 localhost:3000, 프로덕션 환경에서는 megashorts.com
  return 'http://localhost:3000/api';
};

// 두 객체 간의 차이점 찾기
export const findDifferences = <T extends Record<string, any>>(oldObj: T, newObj: T): Partial<T> => {
  const differences: Partial<T> = {};
  
  // 새 객체의 모든 키에 대해 반복
  for (const key in newObj) {
    // 값이 객체인 경우 재귀적으로 비교
    if (
      typeof newObj[key] === 'object' && 
      newObj[key] !== null && 
      !Array.isArray(newObj[key]) && 
      typeof oldObj[key] === 'object' && 
      oldObj[key] !== null && 
      !Array.isArray(oldObj[key])
    ) {
      const nestedDiff = findDifferences(oldObj[key], newObj[key]);
      if (Object.keys(nestedDiff).length > 0) {
        differences[key] = nestedDiff as any;
      }
    } 
    // 배열인 경우 JSON 문자열로 비교
    else if (Array.isArray(newObj[key])) {
      if (JSON.stringify(newObj[key]) !== JSON.stringify(oldObj[key])) {
        differences[key] = newObj[key];
      }
    }
    // 기본 값 비교
    else if (newObj[key] !== oldObj[key]) {
      differences[key] = newObj[key];
    }
  }
  
  return differences;
};

// 객체 병합 (깊은 복사)
export const deepMerge = <T extends Record<string, any>>(target: T, source: Partial<T>): T => {
  const result = { ...target };
  
  for (const key in source) {
    if (
      typeof source[key] === 'object' && 
      source[key] !== null && 
      !Array.isArray(source[key]) && 
      typeof result[key] === 'object' && 
      result[key] !== null && 
      !Array.isArray(result[key])
    ) {
      result[key] = deepMerge(result[key], source[key] as any);
    } else {
      result[key] = source[key] as any;
    }
  }
  
  return result;
};

// /**
//  * Date 객체를 'YYYY-MM-DD' 문자열로 변환
//  * ex) 2025-07-10
//  */
export function getYMD(date: Date): string {
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/** KST 기준 오늘 날짜 문자열 반환 (YYYY-MM-DD) */
// export function getTodayKST(): string {
//   const now = new Date();
//   // UTC 시간 + 9시간
//   const kstTime = new Date(now.getTime() + 9 * 60 * 60 * 1000);
//   return getYMD(kstTime);
// }

/**
 * KST 기준 날짜의 전날 날짜 반환 (YYYY-MM-DD)
 * 기존은 UTC 기준 하루 전 계산이라 KST 기준으로 보정 필요
 */
// export function getPrevDateKST(dateStr: string): string {
//   // dateStr은 YYYY-MM-DD (예: '2025-07-15')
//   // 이를 KST 00:00:00 기준으로 Date 생성
//   const date = new Date(dateStr + 'T00:00:00+09:00');
//   date.setDate(date.getDate() - 1);
//   return getYMD(date);
// }
