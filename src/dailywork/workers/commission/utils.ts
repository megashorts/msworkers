// src/dailywork/workers/commission/utils.ts

import { WeekDateRange, MasterSettings } from './types';

/**
 * 주차 날짜 범위 계산 유틸리티
 */
export function getWeekDateRange(mondayDate: string): WeekDateRange {
  const monday = new Date(mondayDate + 'T00:00:00.000Z');
  const sunday = new Date(monday);
  sunday.setUTCDate(monday.getUTCDate() + 6);
  sunday.setUTCHours(23, 59, 59, 999);

  return {
    startDate: monday.toISOString(),
    endDate: sunday.toISOString()
  };
}

/**
 * 지난 주 월요일 날짜 계산 (KST 기준)
 */
export function getLastWeekMonday(): Date {
  const now = new Date();
  const koreaTime = new Date(now.getTime() + 9 * 60 * 60 * 1000); // KST 변환
  
  const dayOfWeek = koreaTime.getUTCDay(); // 0: 일요일, 1: 월요일, ...
  const daysToLastMonday = dayOfWeek === 0 ? 8 : dayOfWeek + 6; // 지난 주 월요일까지의 일 수
  
  const lastMonday = new Date(koreaTime);
  lastMonday.setUTCDate(lastMonday.getUTCDate() - daysToLastMonday);
  
  return lastMonday;
}

/**
 * 현재 주 월요일 날짜 계산 (KST 기준)
 */
export function getCurrentWeekMonday(): Date {
  const now = new Date();
  const koreaTime = new Date(now.getTime() + 9 * 60 * 60 * 1000); // KST 변환
  
  const dayOfWeek = koreaTime.getUTCDay(); // 0: 일요일, 1: 월요일, ...
  const daysToMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1; // 이번 주 월요일까지의 일 수
  
  const monday = new Date(koreaTime);
  monday.setUTCDate(monday.getUTCDate() - daysToMonday);
  
  return monday;
}

/**
 * 배열을 청크로 나누는 유틸 함수
 */
export function chunkArray<T>(array: T[], chunkSize: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < array.length; i += chunkSize) {
    chunks.push(array.slice(i, i + chunkSize));
  }
  return chunks;
}

/**
 * 상위라인 체인 파싱 유틸리티
 */
export function parseUplineChain(uplineChain: string): string[] {
  return uplineChain
    .split('/')
    .filter(id => id.length > 0);
}

/**
 * 안전한 JSON 파싱
 */
export function safeJsonParse<T>(jsonString: string, defaultValue: T): T {
  try {
    return JSON.parse(jsonString);
  } catch (error) {
    console.error('JSON 파싱 오류:', error);
    return defaultValue;
  }
}

/**
 * 마스터 설정 검증
 */
export function validateMasterSettings(settings: any): MasterSettings | null {
  try {
    // 기본 구조 검증
    if (!settings || typeof settings !== 'object') {
      return null;
    }

    // 필수 필드 확인
    if (!settings.masterType) {
      return null;
    }

    const validatedSettings: MasterSettings = {
      masterType: settings.masterType,
      defaultCommissionRate: settings.defaultCommissionRate || 0
    };

    // 네트워크 레벨 설정 검증
    if (settings.network?.levels && Array.isArray(settings.network.levels)) {
      validatedSettings.network = {
        levels: settings.network.levels.filter((level: any) => 
          level?.commissionRate?.coin !== undefined && 
          level?.commissionRate?.subscription !== undefined
        ),
        middleManagers: settings.network.middleManagers || [] // 기본값 추가
      };
    }

    // 헤드쿼터 레벨 설정 검증
    if (settings.headquarters?.levels && Array.isArray(settings.headquarters.levels)) {
      validatedSettings.headquarters = {
        levels: settings.headquarters.levels.filter((level: any) => 
          level?.commissionRate !== undefined
        )
      };
    }

    // 바이너리 네트워크 설정 검증
    if (settings.binaryNetwork) {
      validatedSettings.binaryNetwork = {
        requireBothLegs: Boolean(settings.binaryNetwork.requireBothLegs)
      };
    }

    // 중복 분배 설정 검증
    if (settings.duplicateDistribution && Array.isArray(settings.duplicateDistribution)) {
      validatedSettings.duplicateDistribution = settings.duplicateDistribution.filter(
        (ratio: any) => typeof ratio === 'number' && ratio >= 0 && ratio <= 100
      );
    }

    // 매니저 보너스 설정 검증
    if (settings.managerBonus?.coin !== undefined && settings.managerBonus?.subscription !== undefined) {
      validatedSettings.managerBonus = {
        coin: Number(settings.managerBonus.coin),
        subscription: Number(settings.managerBonus.subscription)
      };
    }

    return validatedSettings;
  } catch (error) {
    console.error('마스터 설정 검증 오류:', error);
    return null;
  }
}

/**
 * 배치 ID 생성
 */
export function generateBatchId(targetWeek: string, executionId: string): string {
  return `batch_${targetWeek.replace(/-/g, '')}_${executionId}`;
}

/**
 * 실행 시간 포맷팅 (밀리초 → 사람이 읽기 쉬운 형태)
 */
export function formatExecutionTime(milliseconds: number): string {
  if (milliseconds < 1000) {
    return `${milliseconds}ms`;
  } else if (milliseconds < 60000) {
    return `${(milliseconds / 1000).toFixed(1)}s`;
  } else {
    const minutes = Math.floor(milliseconds / 60000);
    const seconds = ((milliseconds % 60000) / 1000).toFixed(1);
    return `${minutes}m ${seconds}s`;
  }
}

/**
 * 메모리 사용량 포맷팅
 */
export function formatMemoryUsage(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let size = bytes;
  let unitIndex = 0;
  
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex++;
  }
  
  return `${size.toFixed(2)} ${units[unitIndex]}`;
}

/**
 * 날짜 문자열 검증 (YYYY-MM-DD 형식)
 */
export function isValidDateString(dateString: string): boolean {
  const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
  if (!dateRegex.test(dateString)) {
    return false;
  }
  
  const date = new Date(dateString + 'T00:00:00.000Z');
  return date.toISOString().split('T')[0] === dateString;
}

/**
 * 주차 문자열이 월요일인지 검증
 */
export function isMondayDate(dateString: string): boolean {
  if (!isValidDateString(dateString)) {
    return false;
  }
  
  const date = new Date(dateString + 'T00:00:00.000Z');
  return date.getUTCDay() === 1; // 1 = 월요일
}

/**
 * 성능 메트릭 계산
 */
export interface PerformanceMetrics {
  recordsPerSecond: number;
  commissionsPerSecond: number;
  avgProcessingTime: number;
  memoryEfficiency: number;
}

export function calculatePerformanceMetrics(
  processedRecords: number,
  generatedCommissions: number,
  executionTimeMs: number,
  memoryUsedMB: number
): PerformanceMetrics {
  const executionTimeSeconds = executionTimeMs / 1000;
  
  return {
    recordsPerSecond: executionTimeSeconds > 0 ? processedRecords / executionTimeSeconds : 0,
    commissionsPerSecond: executionTimeSeconds > 0 ? generatedCommissions / executionTimeSeconds : 0,
    avgProcessingTime: processedRecords > 0 ? executionTimeMs / processedRecords : 0,
    memoryEfficiency: generatedCommissions > 0 ? generatedCommissions / memoryUsedMB : 0
  };
}

/**
 * 에러 메시지 정리 (스택 트레이스 요약)
 */
export function sanitizeError(error: any): { message: string; stack?: string } {
  const message = error?.message || String(error);
  let stack = error?.stack;
  
  // 스택 트레이스가 너무 길면 요약
  if (stack && stack.length > 2000) {
    const lines = stack.split('\n');
    stack = lines.slice(0, 10).join('\n') + '\n... (truncated)';
  }
  
  return { message, stack };
}

/**
 * 재시도 백오프 계산
 */
export function calculateBackoffDelay(retryCount: number, baseDelay: number = 1000): number {
  return Math.min(baseDelay * Math.pow(2, retryCount), 30000); // 최대 30초
}

/**
 * UUID V7 형태의 ID 검증
 */
export function isValidUUIDv7(id: string): boolean {
  // UUID V7은 시계열 특성을 가진 UUID
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  return uuidRegex.test(id);
}

/**
 * 환경 변수 검증
 */
export function validateEnvironment(env: any): string[] {
  const errors: string[] = [];
  
  if (!env.DB) errors.push('DB 바인딩이 없습니다');
  if (!env.POINTS_BUCKET) errors.push('POINTS_BUCKET 바인딩이 없습니다');
  if (!env.LOGS_BUCKET) errors.push('LOGS_BUCKET 바인딩이 없습니다');
  if (!env.SUPABASE_URL) errors.push('SUPABASE_URL 환경변수가 없습니다');
  if (!env.SUPABASE_ANON_KEY) errors.push('SUPABASE_ANON_KEY 환경변수가 없습니다');
  
  return errors;
}

/**
 * 소수점 2자리까지 버림 처리
 */
export function truncateToTwoDecimals(value: number): number {
  return Math.floor(value * 100) / 100;
}
