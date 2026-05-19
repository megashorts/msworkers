// src/dailywork/workers/commission/types.ts

/**
 * 큐 메시지 타입들
 */
export interface ReadMessage {
  mode: 'collect';
  date: string;
  lastProcessedId?: string;
  batchId: string;
  parentRequestId?: string;
  parentScheduleId?: string;
}

export interface WriteMessage {
  mode: 'write';
  date: string;
  commissionData: CommissionData[];
  batchId: string;
  parentRequestId?: string;
}

export interface ProcessMessage {
  mode: 'process';
  date: string;
  viewRecords: GroupedViewRecord[];
  batchId: string;
  parentRequestId?: string;
}

export interface PayoutMessage {
  mode: 'payout';
  batchId: string;
  parentRequestId?: string;
}

/**
 * 시청 기록 타입 (그룹화된)
 */
export interface GroupedViewRecord {
  id: string;
  uploaderId: string;
  masterId: string | null;
  referrerId: string | null;
  coinViewCount: number;
  subscriptionViewCount: number;
  date: string;
  createdAt: string;
  postId: string;
}

/**
 * 수수료 데이터 타입
 */
export interface CommissionData {
  id: string;
  userId: string;
  masterId: string | null;
  date: string;
  pointByCoin: number;
  pointBySubscription: number;
  commissionType: CommissionType;
  viewCountCoin: number;
  viewCountSubscription: number;
  batchId: string;
  postId?: string;
  
  // 추가 메타데이터 (선택적)
  level?: number;
  referrerId?: string;
  managerLevel?: number;
  distributionRatio?: number;
  referredUploaderId?: string;
  creatorRate?: {
    coin: number;
    subscription: number;
  };
}

/**
 * 수수료 타입 정의 (단순화됨)
 */
export type CommissionType = 
  | 'CREATOR'           // 크리에이터(업로더)에게 지급
  | 'DIRECT'            // 헤드쿼터: 직접 추천인에게 지급
  | 'INDIRECT'          // 헤드쿼터: 간접 영업자(상위라인)에게 지급
  | 'NETWORK_LEVEL'     // 네트워크: 레벨별 기본 수수료
  | 'MIDDLE_MANAGER';   // 네트워크: 중간관리자 보너스

/**
 * 캐시된 추천인 데이터
 */
export interface CachedReferralData {
  userId: string;
  username: string;
  masterId: string | null;
  level: number;
  uplineChain: string[];
  downlineUsers: Array<{userId: string, username: string}>;
  isActive: boolean;
}

/**
 * 시스템 포인트 설정 (수정됨 - viewCoinAmount와 uploaderQualifications 추가)
 */
export interface SystemPointSettings {
  coinPerPoint: number;
  subscriptionPerPoint: number;
  viewCoinAmount: number; // 시청 1회당 코인 소모량
  
  // 정산 기간
  calculationPeriod: {
    startDate: string;
    endDate: string;
    weekNumber: number;
    year: number;
  };
  
  // 구독 수익 (subscriptionPerPoint 계산 근거)
  subscriptionRevenue: {
    weeklyPayments: {
      count: number;
      amount: number;
    };
    yearlySubscriptions: {
      activeCount: number;
      yearlyPrice: number;
      weeklyAllocatedAmount: number;
    };
    totalWeeklyRevenue: number;
  };
  
  // 시청 통계
  viewStats: {
    totalCoinViews: number;
    totalSubscriptionViews: number;
  };
  
  calculatedAt: string;
  executionId: string;
  
  // 크리에이터 레벨별 설정 추가
  uploaderQualifications: Record<string, UploaderQualification>;
}

/**
 * 수수료 계산 컨텍스트
 */
export interface CommissionCalculationContext {
  referralCache: Map<string, CachedReferralData>;
  masterSettingsCache: Map<string, MasterSettings>;
  pointSettings: SystemPointSettings;
}

/**
 * 마스터 설정 타입
 */
export interface MasterSettings {
  masterType: 'HEADQUARTERS' | 'BINARY_NETWORK' | 'NETWORK';
  defaultCommissionRate: number;
  
  // 헤드쿼터 설정 (headquarters로 통일)
  headquarters?: {
    levels: HeadquarterLevel[];
  };
  
  // 네트워크 설정  
  network?: {
    levels: NetworkLevel[];
    middleManagers: MiddleManager[];
    payoutQualification?: PayoutQualification;
  };
  
  // 바이너리 네트워크 설정
  binaryNetwork?: {
    requireBothLegs: boolean;
  };
  
  // 매니저 보너스 (네트워크 전용)
  managerBonus?: {
    coin: number;
    subscription: number;
  };
  
  // 중복 매니저 분배 비율 (네트워크 전용)
  duplicateDistribution?: number[];
}

export interface PayoutQualification {
  enabled: boolean;
  memberCount: number;
  countMode?: 'direct' | 'total';
}

/**
 * 업로더 자격 정보
 */
export interface UploaderQualification {
  level: number;
  shareRatio: number;
  userRole: number;
  minViews?: number;
}

/**
 * 주간 정산 요약 타입
 */
export interface WeeklyCommissionSummary {
  period: {
    startDate: string;
    endDate: string;
    targetDate: string;
  };
  
  pointSettings: SystemPointSettings;
  
  // 영업팀 미등록 개별 크리에이터
  individualCreators: {
    userCount: number;
    coinViews: number;
    subscriptionViews: number;
    coinPoints: number;
    subscriptionPoints: number;
    totalPoints: number;
  };
  
  // 영업팀별 요약
  teamSummaries: {
    [masterId: string]: {
      teamType: 'network' | 'headquarter' | 'binary_network';
      
      creators: {
        userCount: number;
        coinViews: number;
        subscriptionViews: number;
        coinPoints: number;
        subscriptionPoints: number;
        totalPoints: number;
      };
      
      directReferrers: {
        userCount: number;
        coinViews: number;
        subscriptionViews: number;
        coinPoints: number;
        subscriptionPoints: number;
        totalPoints: number;
      };
      
      indirectReferrers: {
        userCount: number;
        coinViews: number;
        subscriptionViews: number;
        coinPoints: number;
        subscriptionPoints: number;
        totalPoints: number;
      };
      
      teamTotal: number;
    };
  };
  
  grandTotal: {
    totalUsers: number;
    totalCommissions: number;
    totalCoinViews: number;
    totalSubscriptionViews: number;
    totalCoinPoints: number;
    totalSubscriptionPoints: number;
    totalPoints: number;
  };

  postAnalytics: {
    totalPosts: number;
    creatorPosts: number;
    teamPosts: number;
    totalPostPoints: number; // 추가
    totalPostViews: number; // 추가
    topPerformingPosts: Array<{
      postId: string;
      uploaderId: string;
      masterId: string | null;
      totalPoints: number;
      totalViews: number;
    }>;
    topUploaders: Array<{ // 추가
      uploaderId: string;
      masterId: string | null;
      totalPoints: number;
      totalViews: number;
      postCount: number;
    }>;
  };
}

/**
 * 주차 날짜 범위
 */
export interface WeekDateRange {
  startDate: string;
  endDate: string;
}

/**
 * 수수료 처리 결과
 */
export interface CommissionProcessResult {
  targetDate: string;
  status: 'success' | 'continue' | 'no_data' | 'error' | 'already_processed' | 'pending_commissions_exist';
  message: string;
  executionTime: number;
  executionId: string;
  lastId?: string;
  processedRecords?: number;
  generatedCommissions?: number;
  batchId?: string;
  payoutAmount?: number;
}

/**
 * 수수료 통계 정보
 */
export interface CommissionStatistics {
  totalCommissions: number;
  totalPointsByCoin: number;
  totalPointsBySubscription: number;
  commissionsByType: Record<string, number>;
  settings: SystemPointSettings;
  teamBreakdown?: {
    [masterId: string]: {
      teamType: 'network' | 'headquarter';
      memberCount: number;
      totalCommissions: number;
      totalPoints: number;
    };
  };
}

/**
 * 배치 처리 메트릭
 */
export interface BatchProcessMetrics {
  batchId: string;
  executionId: string;
  targetDate: string;
  startTime: string;
  endTime: string;
  
  // 처리된 데이터
  processedViewRecords: number;
  generatedCommissions: number;
  
  // 팀별 분석
  networkTeams: number;
  headquarterTeams: number;
  nonTeamCreators: number;
  
  // 성능 메트릭
  queryTimeMs: number;
  calculationTimeMs: number;
  saveTimeMs: number;
  payoutTimeMs: number;
  
  // 에러 정보
  errors?: Array<{
    type: string;
    message: string;
    count: number;
  }>;
}

/**
 * 포인트 설정 계산 메타데이터
 */
export interface PointSettingsCalculationMetadata {
  executionId: string;
  calculatedAt: string;
  dataRange: {
    startDate: string;
    endDate: string;
  };
  totalSubscriptionViews: number;
  totalSubscriptionRevenue: number;
  calculationMethod: 'full_week_scan' | 'cached_from_cfstats';
}

/**
 * CF Stats에 저장될 수수료 데이터 구조
 */
export interface CFStatsCommissionData {
  pointSettings: SystemPointSettings;
  calculationMetadata: PointSettingsCalculationMetadata;
  commissionStats?: CommissionStatistics;
  batchMetrics?: BatchProcessMetrics[];
}

/**
 * 통계 업데이트 결과
 */
export interface StatisticsUpdateResult {
  postStatsUpdated: number;
  directPointsUpdated: number;
  downlinePointsUpdated: number;
  totalPointsDistributed: number;
  errors: Array<{
    type: 'post_stats' | 'referral_stats';
    userId: string;
    error: string;
  }>;
}

export interface HeadquarterLevel {
  name: string;
  level: number;
  commissionRate: number;
  subLevels?: any[];
}

export interface NetworkLevel {
  name: string;
  level: number; 
  commissionRate: {
    coin: number;
    subscription: number;
  };
}

export interface MiddleManager {
  // id: string;
  name: string;
  level: number;
  enabled: boolean;
  conditions: {
    viewCount: boolean;
    memberCount: boolean;
  };
  thresholds: {
    viewCount: number;
    memberCount: number;
  };
  commissionRate: number;
  duplicateDistribution: string;
}
