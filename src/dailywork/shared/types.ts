// src/dailywork/shared/types.ts

// 환경 변수 인터페이스
export interface Env {
  POINTS_BUCKET: R2Bucket;
  LOGS_BUCKET?: R2Bucket; // 로그 저장용 R2 버킷
  API_BASE_URL?: string; // API 기본 URL (개발/프로덕션 환경 구분용)
  WORKER_API_KEY?: string; // API 인증을 위한 워커 API 키
  CRON_SECRET?: string; // 크론 작업 인증을 위한 시크릿 키 (agency 워커와 호환성 유지)
  
  // Cloudflare R2 관련 환경 변수
  CLOUDFLARE_ACCOUNT_ID?: string;
  CLOUDFLARE_API_TOKEN?: string;
  CLOUDFLARE_API_EMAIL?: string;
  CLOUDFLARE_R2_TOKEN?: string;
  CLOUDFLARE_R2_ACCESS_KEY_ID?: string;
  CLOUDFLARE_R2_SECRET_ACCESS_KEY?: string;
  
  // 로그 워커 관련 환경 변수
  LOG_WORKER_URL?: string; // 로그 워커 URL
  LOG_WORKER_API_KEY?: string; // 로그 워커 API 키
  
  // Supabase 관련 환경변수
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  
  // D1 데이터베이스
  DB: D1Database; // D1 데이터베이스 추가

  // 클라우드플레어 큐 바인딩 추가
  WORKERS_MANAGER_QUEUE?: Queue; // 워커 관리자 큐
  VIEWGROUP_QUEUE?: Queue; // 시청 기록 그룹화 큐
  POSTDATA_QUEUE?: Queue; // 시청 기록 그룹화 큐
  VIEWCOUNTTEAM_QUEUE?: Queue;
  COMMISSION_QUEUE: Queue;


  POSTDATA_WORKER: {
    triggerLog(env?: Env): Promise<any>;
    fetch(request: Request): Promise<Response>;
  };

  VIEWGROUP: {
    fetch(request: Request): Promise<Response>;
  };

  VIEWCOUNTTEAM_WORKER: {
    triggerLog(env?: Env): Promise<any>;
    fetch(request: Request): Promise<Response>;
  };

  NEXT_WORKER_BINDING: {
    triggerLog(env?: Env): Promise<any>;
    fetch(request: Request): Promise<Response>;
  };

  COMMISSION_WORKER: {
    triggerLog(env?: Env): Promise<any>;
    fetch(request: Request): Promise<Response>;
  };

  CFSTATSADMIN_WORKER: {
    triggerLog(env?: Env): Promise<any>;
    fetch(request: Request): Promise<Response>;
  };

}

// 스케줄 이벤트 인터페이스
export interface ScheduledEvent {
  cron: string;
  scheduledTime: number;
  type: string;
}

// 일일 비디오 조회 데이터
export interface DailyVideoView {
  userId: string;
  uploaderId: string;
  postId: string;
  videoId: string;
  viewCount: number;
  accessMethod: string;
}

// 시스템 설정 타입 정의
export interface SystemSettingValue<T = number | string | boolean> {
  enabled: boolean;
  value: T;
  description?: string;  // 설정 설명 (이벤트 코인 등에 사용)
}

// 업로더 레벨 정보
export interface UploaderLevel {
  level: number;
  minViews: number;
  shareRatio: number;
}

// 코인 패키지 정보
export interface CoinPackage {
  amount: number;      // 코인 수량
  price: number;       // 한국 가격
  globalPrice: number; // 글로벌 가격
}

// 구독 패키지 정보
export interface SubscriptionPackage {
  type: 'weekly' | 'yearly';
  price: number;       // 한국 가격
  globalPrice: number; // 글로벌 가격
}

// 전체 시스템 설정
export interface SystemSettings {
  // 가격 및 이벤트 설정
  subscriptionPackages: SystemSettingValue<SubscriptionPackage[]>;  // 구독 패키지 목록
  coinPackages: SystemSettingValue<CoinPackage[]>;                 // 코인 패키지 목록
  eventCoin1Amount: SystemSettingValue<number>;                    // 이벤트 코인1 지급량
  eventCoin2Amount: SystemSettingValue<number>;                    // 이벤트 코인2 지급량
  
  // 시스템 설정
  minWithdrawPoint: SystemSettingValue<number>;        // 최소 출금 포인트
  viewCoinAmount: SystemSettingValue<number>;          // 시청시 코인 소모 수량
  referralCoinAmount: SystemSettingValue<number>;      // 추천인 가입 코인 지급 수량
  serviceLogEnabled: SystemSettingValue<boolean>;      // 서비스 로그 작성 여부
  
  // 업로더 레벨 설정
  uploaderQualification: SystemSettingValue<UploaderLevel[]>; // 업로더 자격 기준
  coinToPoint: SystemSettingValue<number>;                 // 코인의 포인트 변환비율
}

// 시스템 설정 파일 메타데이터
export interface SystemSettingsFile {
  settings: Omit<SystemSettings, 'serviceLogEnabled'>;
  lastUpdated: string;
  version: number;
}

// Supabase 쿼리 결과 타입 정의
export interface VideoViewQueryResult {
  id: string;
  userId: string;
  videoId: string;
  accessMethod: string;
  referredBy: string;
  teamMaster: string;
  uploaderId: string;
  postId: string;
  createdAt: string;
}

export interface PaymentsQueryResult {
  id: string;
  userId: string;
  createdAt: string;
  status: string;
  amount: number;
  method: string;
  metadata: string;
  user: {
    username: string;
    referredBy: string;
    masterName: string;
  }
}

// 그룹화된 시청 기록 인터페이스 추가
export interface GroupedVideoView {
  uploaderId: string;           // 업로더 ID
  postId: string;
  masterId: string | null;      // 팀마스터 ID
  referrerId: string | null;    // 추천인 ID
  coinViewCount: number;        // 코인 시청 횟수
  subscriptionViewCount: number; // 구독 시청 횟수
}
