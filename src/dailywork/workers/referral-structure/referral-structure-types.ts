import { MasterSettings } from '../../../agency/agency-types';

/**
 * 회원 정보 인터페이스
 */
export interface MemberInfo {
  userId: string;
  username: string;
  displayName?: string;
  email?: string;
  level: number;
  subLevel?: number;       // 서브 레벨 추가
  userRole?: number;       // 유저 롤 추가
  referrerId?: string;
  joinedAt: string;
  status: 'active' | 'inactive' | 'deleted';
  qualifications?: string[]; // 자격 정보 추가
  commissionRates?: {       // 수수료 비율 추가
    direct?: number;
    indirect?: number;
    override?: number;
  };
  metadata?: Record<string, any>;
}

/**
 * 추천인 관계 인터페이스
 */
export interface ReferralRelation {
  userId: string;
  children: string[];
}

/**
 * 팀마스터 정보 인터페이스
 */
export interface MasterInfo {
  userId: string;
  username: string;
  displayName?: string;
  email?: string;
}

/**
 * 설정 스냅샷 인터페이스
 */
export interface SettingsSnapshot {
  masterType: string;
  defaultCommissionRate: number;
  levels?: Array<{
    level: number;
    name?: string;
    commissionRate: number;
    qualificationRules?: QualificationRule[]; // 자격 규칙 추가
  }>;
  network?: {
    levels?: Array<{
      level: number;
      name?: string;
      commissionRate: number;
    }>;
    autoQualification?: {
      enabled: boolean;
      memberCount?: number;
      chargeAmount?: number;
      usageAmount?: number;
      useCondition?: string;
    };
  };
  binaryNetwork?: {
    requireBothLegs?: boolean;
    maxDepth?: number;
    balanceRatio?: number;
  };
  managerLevels?: ManagerLevelSettings[]; // 매니저 레벨 설정 추가
  commissionStructure?: CommissionStructure; // 수수료 구조 추가
  settingsVersion: number;
  settingsUpdatedAt: string;
}

/**
 * 자격 규칙 인터페이스
 */
export interface QualificationRule {
  id: string;
  name: string;
  type: 'member_count' | 'sales_volume' | 'direct_referrals' | 'custom';
  threshold: number;
  timeframe?: 'daily' | 'weekly' | 'monthly' | 'all_time';
  description?: string;
}

/**
 * 매니저 레벨 설정 인터페이스
 */
export interface ManagerLevelSettings {
  level: number;
  name: string;
  overrideCommissionRate: number;
  qualificationRules: QualificationRule[];
  benefits?: string[];
}

/**
 * 수수료 구조 인터페이스
 */
export interface CommissionStructure {
  directCommission: number;
  indirectCommission: number;
  overrideCommission: number;
  levels: Array<{
    level: number;
    rate: number;
  }>;
  specialRules?: Array<{
    id: string;
    name: string;
    condition: string;
    rate: number;
  }>;
}

/**
 * 추천인 구조 파일 인터페이스
 */
export interface ReferralStructureFile {
  masterInfo: MasterInfo;
  settingsSnapshot: SettingsSnapshot;
  members: Record<string, MemberInfo>;
  structure: Record<string, ReferralRelation>;
  stats: {
    totalMembers: number;
    activeMembers: number;
    maxDepth: number;
    lastUpdated: string;
  };
  shardInfo?: {
    shardIndex: number;
    totalShards: number;
    shardKey?: string;
  };
  createdAt: string;
  updatedAt: string;
  version: number;
}

/**
 * 추천인 구조 업데이트 요청 인터페이스
 */
export interface UpdateReferralStructureRequest {
  masterUserId: string;
  action: 'add_member' | 'update_member' | 'remove_member' | 'update_settings' | 'rebuild' | 'sync';
  data: {
    member?: MemberInfo;
    settings?: MasterSettings;
    userInfo?: {
      username: string;
      displayName?: string;
      email?: string;
    };
    options?: {
      validateOnly?: boolean;
      forceRebuild?: boolean;
      includeInactive?: boolean;
    };
  };
}

/**
 * 추천인 구조 업데이트 응답 인터페이스
 */
export interface UpdateReferralStructureResponse {
  success: boolean;
  updated: boolean;
  message: string;
  filePath?: string;
  stats?: {
    totalMembers: number;
    activeMembers: number;
    maxDepth: number;
    processedCount?: number;
    addedCount?: number;
    updatedCount?: number;
    removedCount?: number;
    changesApplied?: number;
  };
}

/**
 * 추천인 구조 재구성 요청 인터페이스
 */
export interface RebuildReferralStructureRequest {
  masterUserId: string;
  userInfo?: {
    username: string;
    displayName?: string;
    email?: string;
  };
  settings?: any;
  options?: {
    validateOnly?: boolean;
    forceRebuild?: boolean;
    includeInactive?: boolean;
  };
}

/**
 * 추천인 구조 검증 요청 인터페이스
 */
export interface ValidateReferralStructureRequest {
  masterUserId: string;
  validateAgainstDb?: boolean;
}

/**
 * 추천인 구조 검증 응답 인터페이스
 */
export interface ValidateReferralStructureResponse {
  success: boolean;
  valid: boolean;
  issues?: Array<{
    type: 'missing_member' | 'invalid_relation' | 'orphaned_member' | 'cycle_detected' | 'other';
    description: string;
    affectedIds?: string[];
  }>;
  stats?: {
    totalChecked: number;
    issuesFound: number;
    fixesApplied?: number;
  };
}

/**
 * 추천인 구조 재구성 요청 인터페이스
 */
export interface RebuildReferralStructureRequest {
  masterUserId: string;
  userInfo?: {
    username: string;
    displayName?: string;
    email?: string;
  };
  settings?: any; // 버셀 라우터에서 전달받은 설정
  members?: MemberInfo[]; // 버셀 라우터에서 전달받은 회원 목록
  options?: {
    validateOnly?: boolean;
    forceRebuild?: boolean;
    includeInactive?: boolean;
  };
}

/**
 * 추천인 구조 재구성 응답 인터페이스
 */
export interface RebuildReferralStructureResponse {
  success: boolean;
  rebuilt: boolean;
  message: string;
  jobId?: string;
  stats?: {
    totalMembers: number;
    activeMembers: number;
    maxDepth: number;
    processedCount: number;
    addedCount: number;
    updatedCount: number;
    removedCount: number;
  };
}

/**
 * 추천인 구조 조회 요청 인터페이스
 */
export interface GetReferralStructureRequest {
  masterUserId: string;
  shardIndex?: number;
}

/**
 * 추천인 구조 조회 응답 인터페이스
 */
export interface GetReferralStructureResponse {
  success: boolean;
  structure?: ReferralStructureFile;
  message?: string;
}

/**
 * 추천인 구조 동기화 요청 인터페이스
 */
export interface SyncReferralStructureRequest {
  masterUserId: string;
  userInfo?: {
    username: string;
    displayName?: string;
    email?: string;
  };
  options?: {
    validateOnly?: boolean;
    syncAll?: boolean;
    fromDate?: string;
  };
}

/**
 * 추천인 구조 동기화 응답 인터페이스
 */
export interface SyncReferralStructureResponse {
  success: boolean;
  synced: boolean;
  message: string;
  jobId?: string;
  stats?: {
    totalMembers: number;
    activeMembers: number;
    changesApplied: number;
    addedCount: number;
    updatedCount: number;
    removedCount: number;
  };
}

/**
 * 작업 상태 조회 요청 인터페이스
 */
export interface JobStatusRequest {
  jobId: string;
}

/**
 * 작업 상태 조회 응답 인터페이스
 */
export interface JobStatusResponse {
  success: boolean;
  jobId: string;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  progress?: number;
  message?: string;
  result?: any;
  error?: string;
  startedAt?: string;
  completedAt?: string;
}
