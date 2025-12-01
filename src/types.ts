// 로그 타입 (파일 관리용)
export type LogType = 
  | 'auth'      // 인증 관련
  | 'video'     // 비디오 관련
  | 'post'      // 게시물 관련
  | 'payment'   // 결제 관련
  | 'system'    // 시스템 관련
  | string;     // 확장 가능성

// 디바이스 정보
export interface DeviceInfo {
  browser: string;
  os: string;
  type: 'desktop' | 'mobile' | 'tablet';
}

// 기본 로그 구조
export interface ActivityLog {
  // 기본 정보
  timestamp: string;
  type: LogType;
  method: string;      // HTTP 메서드 또는 커스텀 액션
  path: string;        // API 경로
  status: number;      // 상태 코드
  event?: string;      // 이벤트 타입
  
  // 사용자 정보
  userId?: string;
  username?: string;
  
  // 환경 정보
  ip: string;
  country: string;
  city: string;
  device: DeviceInfo;
  
  // 요청/응답 데이터
  request?: {
    query?: any;
    body?: any;
    path?: string;
  };
  response?: {
    data?: any;
    error?: string;
    status?: number;
  };

  // 이전 버전 호환성
  requestId?: string;
  description?: string;
  category?: string;   // 이전 카테고리 호환용
}

// 조회용 표시 정보
export interface LogDisplay {
  timestamp: string;
  type: string;
  action: string;
  summary: string;
  status: string;
  location: string;
  details: string;
}
