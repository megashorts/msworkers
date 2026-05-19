// src/dailywork/workers/referral-structure-worker/referral-structure-types.ts

// 추천인 구조 관련 타입 정의
// export interface UplineUser {
//   userId: string;
//   username: string;
//   depth: number;
// }

export interface DownlineUser {
  userId: string;
  username: string;
}

// 추천인 구조 데이터 인터페이스
export interface ReferralStructureData {
  userId: string;
  username: string;
  masterId: string;
  masterUsername: string;
  level: number;
  uplineDepth: number;
  uplineChain: string;
  downlineUsers: DownlineUser[];
  downlineMemberCount: number;
  directViews: number;           
  totalDownlineViews: number;
  getDirectPoint: number;        
  getDownlinePoint: number;       
  updatedAt: string;
  createdAt: string;
}


// 추천인 구조 테이블 레코드 인터페이스
export interface ReferralStructureRecord {
  user_id: string;
  username: string;
  master_id: string;
  master_username: string;
  level: number;
  upline_depth: number;            
  upline_chain: string;
  downline_users: string;
  downline_member_count: number;
  direct_views: number;            
  total_downline_views: number;
  get_direct_point: number;        
  get_downline_point: number;        
  updated_at: string;
  created_at: string;
}

// 사용자 정보 인터페이스
export interface UserInfo {
  id: string;
  username: string;
  referredBy: string | null;
  teamMaster: string | null;
}

// 워커 요청 인터페이스
export interface RebuildRequest {
  masterId: string;
}

export interface SyncRequest {
  userId: string;
  action: 'add' | 'remove';
  masterId: string;
}

// 워커 응답 인터페이스
// export interface RebuildResponse {
//   success: boolean;
//   masterId: string;
//   masterUsername: string;
//   totalMembers: number;
//   updatedMembers: number;
//   removedMembers: number;
//   addedMembers: number;
//   timestamp: string;
// }

export interface SyncResponse {
  success: boolean;
  userId: string;
  username: string;
  action: 'add' | 'remove';
  masterId: string;
  masterUsername: string;
  updatedUplines: number;
  timestamp: string;
}

// 검증 응답 인터페이스 추가
// export interface VerifyResponse {
//   success: boolean;
//   masterId: string;
//   masterUsername: string;
//   totalMembers: number;
//   needsRebuild: boolean;        // 리빌딩 필요 여부
//   missingMembers: number;       // 추가 필요한 회원 수
//   extraMembers: number;         // 삭제 필요한 회원 수
//   outdatedMembers: number;      // 업데이트 필요한 회원 수
//   timestamp: string;
// }
