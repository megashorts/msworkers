// /Users/kimryan/Desktop/megashorts-logs/src/agency-utils.ts

import { Env } from './agency-types';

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
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400',
  'Vary': 'Origin'
});

// 한국 시간 기준 날짜 계산 유틸리티 함수
export const getKoreanDate = (date = new Date()) => {
  const koreaTime = new Date(date.getTime() + 9 * 60 * 60 * 1000);
  return koreaTime.toISOString().split('T')[0];
};

// 한국 시간 기준 어제 날짜 계산
export const getKoreanYesterday = () => {
  const now = new Date();
  const koreaTime = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  koreaTime.setDate(koreaTime.getDate() - 1);
  return koreaTime.toISOString().split('T')[0];
};

// 한국 시간 기준 지난 주 날짜 범위 계산 (월요일부터 일요일까지)
export const getLastWeekRange = () => {
  const now = new Date();
  const koreaTime = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  
  // 현재 요일 (0: 일요일, 1: 월요일, ...)
  const dayOfWeek = koreaTime.getDay();
  
  // 지난 주 월요일 (한국 시간)
  const lastMonday = new Date(koreaTime);
  lastMonday.setDate(koreaTime.getDate() - dayOfWeek - 6); // 일요일(0)이면 -6, 월요일(1)이면 -7, ...
  lastMonday.setHours(0, 0, 0, 0);
  
  // 지난 주 일요일 (한국 시간)
  const lastSunday = new Date(koreaTime);
  lastSunday.setDate(koreaTime.getDate() - dayOfWeek);
  lastSunday.setHours(23, 59, 59, 999);
  
  return {
    start: lastMonday.toISOString().split('T')[0],
    end: lastSunday.toISOString().split('T')[0]
  };
};

// 주 번호 계산 (ISO 주 번호: 1-53)
export const getWeekNumber = (date = new Date()) => {
  const koreaTime = new Date(date.getTime() + 9 * 60 * 60 * 1000);
  const firstDayOfYear = new Date(koreaTime.getFullYear(), 0, 1);
  const pastDaysOfYear = (koreaTime.getTime() - firstDayOfYear.getTime()) / 86400000;
  return Math.ceil((pastDaysOfYear + firstDayOfYear.getDay() + 1) / 7);
};

// 배치 처리 유틸리티 함수
export async function processInBatches<T, R>(
  items: T[],
  batchSize: number,
  processFn: (batch: T[]) => Promise<R[]>
): Promise<R[]> {
  const results: R[] = [];
  
  for (let i = 0; i < items.length; i += batchSize) {
    const batch = items.slice(i, i + batchSize);
    const batchResults = await processFn(batch);
    results.push(...batchResults);
  }
  
  return results;
}
