// /Users/kimryan/Desktop/megashorts-logs/src/agency-types.ts
// 구조 변경: 에이전시 워커는 다른 워커들이 생성한 JSON 파일을 불러와 
// 전일의 에이전시 영업팀별 지급 대상과 수량 및 내용을 파일로 저장하는 기능만 수행

// 본부마스터 타입
export type MasterType = 'HEADQUARTERS' | 'NETWORK' | 'BINARY_NETWORK';

// 에이전시 멤버 역할
export type AgencyRole = 'MEMBER' | 'AGENCY' | 'MANAGER';

// 접근 방식 (다른 워커에서 생성된 JSON 파일에서 참조)
export type AccessMethod = 'FREE' | 'SUBSCRIPTION' | 'COIN';

// 업로더 레벨 (8단계로 확장, 고정되지 않은 숫자 타입)
export type UploaderLevel = number;

// 추천인 구조 스냅샷 (영업팀별 추천인 구조 파일 생성 워커에서 생성)
export interface ReferralStructure {
  userId: string;
  username: string;
  referredBy: string | null;
  userRole: number;
  directReferrals: number;  // 자신을 추천인으로 등록한 가입자 수 (네트워크바이너리의 requireBothLegs 조건 확인용)
  agencyRoles: {
    masterId: string;
    role: string;
    level: number;
    commissionRate: number;
    subLevel?: string; // 서브레벨 ID
    isManager?: boolean; // 매니저 여부 (네트워크/바이너리 팀 타입의 매니저)
    managerLevel?: number; // 매니저 레벨
    managerCommissionRate?: number; // 매니저 수수료 비율
  }[];
}

// 일일 포인트 계산 결과 (시청 기록 파일 생성 워커에서 생성)
export interface DailyPointCalculation {
  userId: string;
  uploaderId: string;
  calculatedPoints: number;
  sourceData: {
    videoId: string;
    postId: string;
    accessMethod: AccessMethod;
    viewCount: number;
    pointsGenerated: number;
  }[];
  timestamp: string;
}

// 주간 포인트 분배 결과 (에이전시 워커의 주요 출력)
export interface WeeklyPointDistribution {
  userId: string;
  userType: 'UPLOADER' | 'AGENCY';  // 사용자 유형 (업로더 또는 에이전시)
  calculatedAmount: number;         // 소수점 포함 계산 금액
  grantedAmount: number;            // 실제 지급된 정수 금액
  remainderAmount: number;          // 이월되는 소수점 이하 금액
  pendingAmount?: number;           // 지급 보류 금액 (네트워크바이너리의 requireBothLegs 조건 미충족 시)
  distributionDetails: {
    masterId: string;
    masterType: MasterType;
    commissionRate: number;
    amount: number;
    isSubLevel?: boolean;           // 서브레벨 여부
    subLevelId?: string;            // 서브레벨 ID
    isManager?: boolean;            // 매니저 여부
    managerLevel?: number;          // 매니저 레벨
    isPending?: boolean;            // 지급 보류 여부 (네트워크바이너리의 requireBothLegs 조건 미충족 시)
  }[];
  coinViewCount: number;            // 코인 시청 횟수
  subscriptionViewCount: number;    // 구독 시청 횟수
  timestamp: string;
}

// 사용자별 소수점 이하 잔액
export interface UserRemainder {
  userId: string;
  remainder: number;
  updatedAt: string;
}

// 사용자별 지급 보류 금액 (네트워크바이너리의 requireBothLegs 조건 미충족 시)
export interface UserPendingAmount {
  userId: string;
  pendingAmount: number;
  updatedAt: string;
}

// 본부마스터 설정 (시스템 설정 파일 생성 워커에서 생성)
export interface MasterSettings {
  userId: string;
  username?: string; // 유저네임 (파일명 생성용)
  displayName?: string; // 표시 이름
  email?: string; // 이메일
  masterType: MasterType;
  settings: {
    // 공통 설정
    defaultCommissionRate: number;
    
    // 본부구조 설정
    headquarters?: {
      levels: {
        name: string;
        level: number;
        commissionRate: number;
        subLevels?: {
          id: string;
          name: string;
          commissionRate: number;
          qualification?: {
            enabled: boolean;
            memberCount: {
              enabled: boolean;
              threshold: number;
            };
            pointsGenerated: {
              enabled: boolean;
              threshold: number;
            };
            referralAmount: {
              enabled: boolean;
              threshold: number;
            };
            useCondition: 'any' | 'all';  // 'any': 하나라도 충족, 'all': 모두 충족
          };
        }[];
      }[];
    };
    
    // 네트워크 설정
    network?: {
      levels: {
        name: string;
        level: number;
        commissionRate: number;
      }[];
      maxLevels: number; // 최대 단계 수
      managers?: {
        level: number;
        name: string;
        commissionRate: number;
      }[];
      autoQualification: {
        enabled: boolean;
        memberCount: number;
        chargeAmount: number;
        usageAmount: number;
        useCondition: 'memberCount' | 'chargeAmount' | 'usageAmount' | 'both';
      };
    };
    
    // 네트워크 바이너리 설정
    binaryNetwork?: {
      levels: {
        name: string;
        level: number;
        commissionRate: number;
      }[];
      maxLevels: number; // 최대 단계 수
      managers?: {
        level: number;
        name: string;
        commissionRate: number;
      }[];
      autoQualification: {
        enabled: boolean;
        memberCount: number;
        chargeAmount: number;
        usageAmount: number;
        useCondition: 'memberCount' | 'chargeAmount' | 'usageAmount' | 'both';
      };
      requireBothLegs: boolean; // 바이너리 요건 (자신을 추천인으로 등록한 가입자가 2명 이상)
    };
  };
  createdAt: string;
  updatedAt: string;
}

// 환경 변수 인터페이스
export interface Env {
  POINTS_BUCKET: R2Bucket;
  API_BASE_URL?: string; // API 기본 URL (개발/프로덕션 환경 구분용)
  CRON_SECRET?: string; // API 인증을 위한 시크릿 키
}

// 스케줄 이벤트 인터페이스
export interface ScheduledEvent {
  cron: string;
  scheduledTime: number;
  type: string;
}
