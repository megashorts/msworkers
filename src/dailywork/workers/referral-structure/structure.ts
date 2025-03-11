import { Env } from '../../shared/types';
import { getApiBaseUrl } from '../../shared/utils';
import { sendLogToWorker, saveLogDirectly } from '../../shared/log-client';
import { MasterSettings } from '../../../agency/agency-types';
import {
  ReferralStructureFile,
  MemberInfo,
  UpdateReferralStructureResponse,
  GetReferralStructureResponse,
  ValidateReferralStructureResponse,
  SettingsSnapshot
} from './referral-structure-types';

// 캐시 TTL 설정 (초 단위)
const CACHE_TTL = {
  STRUCTURE: 60 * 5, // 5분
  SETTINGS: 60 * 60, // 1시간
};

// 최대 샤드 크기 (회원 수)
const MAX_MEMBERS_PER_SHARD = 1000;

// 메모리 캐시
const structureCache = new Map<string, { data: ReferralStructureFile, timestamp: number }>();

/**
 * 추천인 구조 파일 경로 생성
 * @param masterUserId 팀마스터 ID
 * @param masterUsername 팀마스터 사용자 이름
 * @param shardIndex 샤드 인덱스 (선택 사항)
 * @returns 파일 경로
 */
export function getReferralStructureFilePath(masterUserId: string, masterUsername?: string, shardIndex?: number): string {
  // 사용자 이름이 제공된 경우 system-settings 폴더에 저장
  if (masterUsername) {
    if (shardIndex !== undefined) {
      return `system-settings/${masterUsername}-referral-structure-${shardIndex}.json`;
    }
    return `system-settings/${masterUsername}-referral-structure.json`;
  }
  
  // 기존 경로 유지 (하위 호환성)
  if (shardIndex !== undefined) {
    return `referral-structure/${masterUserId}-referral-structure-${shardIndex}.json`;
  }
  return `referral-structure/${masterUserId}-referral-structure.json`;
}

/**
 * 팀마스터 설정에서 설정 스냅샷 생성
 * @param settings 팀마스터 설정
 * @returns 설정 스냅샷
 */
function createSettingsSnapshot(settings: MasterSettings): SettingsSnapshot {
  const snapshot: SettingsSnapshot = {
    masterType: settings.masterType,
    defaultCommissionRate: settings.settings?.defaultCommissionRate || 10,
    settingsVersion: 1,
    settingsUpdatedAt: new Date().toISOString()
  };

  // 본부구조 설정
  if (settings.masterType === 'HEADQUARTERS' && settings.settings?.headquarters?.levels) {
    snapshot.levels = settings.settings.headquarters.levels;
  }

  // 네트워크 설정
  if ((settings.masterType === 'NETWORK' || settings.masterType === 'BINARY_NETWORK') && 
      settings.settings?.network) {
    snapshot.network = {
      levels: settings.settings.network.levels,
      autoQualification: settings.settings.network.autoQualification
    };
  }

  // 바이너리 네트워크 설정
  if (settings.masterType === 'BINARY_NETWORK' && settings.settings?.binaryNetwork) {
    snapshot.binaryNetwork = {
      requireBothLegs: settings.settings.binaryNetwork.requireBothLegs || false,
      maxDepth: 10, // 기본값 설정
      balanceRatio: 0.5 // 기본값 설정
    };
  }

  return snapshot;
}

/**
 * 추천인 구조 파일 가져오기 (없으면 null 반환)
 * @param masterUserId 팀마스터 ID
 * @param env 환경 변수
 * @param shardIndex 샤드 인덱스 (선택 사항)
 * @param bypassCache 캐시 무시 여부
 * @param masterUsername 팀마스터 사용자 이름 (선택 사항)
 * @returns 추천인 구조 파일 또는 null
 */
export async function getReferralStructureFile(
  masterUserId: string, 
  env: Env, 
  shardIndex?: number,
  bypassCache = false,
  masterUsername?: string
): Promise<GetReferralStructureResponse> {
  try {
    const cacheKey = `${masterUserId}${shardIndex !== undefined ? `-${shardIndex}` : ''}`;
    
    // 캐시 확인 (캐시 무시 옵션이 아닌 경우)
    if (!bypassCache) {
      const cached = structureCache.get(cacheKey);
      const now = Date.now();
      
      if (cached && (now - cached.timestamp) < CACHE_TTL.STRUCTURE * 1000) {
        console.log(`캐시에서 추천인 구조 파일 가져오기 성공: ${masterUserId}`);
        return {
          success: true,
          structure: cached.data
        };
      }
    }
    
    // 사용자 이름이 제공된 경우 해당 경로로만 파일 가져오기
    if (masterUsername) {
      const filePathWithUsername = getReferralStructureFilePath(masterUserId, masterUsername, shardIndex);
      console.log(`사용자 이름으로 파일 경로 생성: ${filePathWithUsername}`);
      
      // 해당 경로로 파일 가져오기 시도
      const fileWithUsername = await env.POINTS_BUCKET.get(filePathWithUsername);
      
      if (fileWithUsername) {
        // 파일 내용 파싱
        const content = await fileWithUsername.text();
        const structureFile = JSON.parse(content) as ReferralStructureFile;
        console.log(`사용자 이름으로 추천인 구조 파일 가져오기 성공: ${masterUsername}`);
        
        // 캐시에 저장
        structureCache.set(cacheKey, {
          data: structureFile,
          timestamp: Date.now()
        });
        
        return {
          success: true,
          structure: structureFile
        };
      }
      
      // 파일이 없으면 null 반환
      console.log(`추천인 구조 파일이 존재하지 않음: ${filePathWithUsername}`);
      return {
        success: false,
        message: `추천인 구조 파일이 존재하지 않음: ${filePathWithUsername}`
      };
    }
    
    // 사용자 이름이 제공되지 않은 경우 (비정상 케이스)
    const filePath = getReferralStructureFilePath(masterUserId, undefined, shardIndex);
    console.log(`사용자 이름 없이 파일 경로 생성 (비정상): ${filePath}`);
    
    // R2에서 파일 가져오기
    const file = await env.POINTS_BUCKET.get(filePath);
    
    // 파일이 없으면 null 반환
    if (!file) {
      console.log(`추천인 구조 파일이 존재하지 않음: ${masterUserId}`);
      return {
        success: false,
        message: `추천인 구조 파일이 존재하지 않음: ${masterUserId}`
      };
    }
    
    // 파일 내용 파싱
    const content = await file.text();
    const structureFile = JSON.parse(content) as ReferralStructureFile;
    console.log(`추천인 구조 파일 가져오기 성공: ${masterUserId}`);
    
    // 캐시에 저장
    structureCache.set(cacheKey, {
      data: structureFile,
      timestamp: Date.now()
    });
    
    return {
      success: true,
      structure: structureFile
    };
  } catch (error) {
    console.error(`추천인 구조 파일 가져오기 오류 (${masterUserId}):`, error);
    return {
      success: false,
      message: `추천인 구조 파일 가져오기 오류: ${error instanceof Error ? error.message : String(error)}`
    };
  }
}

/**
 * 추천인 구조 파일 저장
 * @param masterUserId 팀마스터 ID
 * @param structure 추천인 구조 파일
 * @param env 환경 변수
 * @param shardIndex 샤드 인덱스 (선택 사항)
 * @returns 성공 여부
 */
export async function saveReferralStructureFile(
  masterUserId: string,
  structure: ReferralStructureFile,
  env: Env,
  shardIndex?: number
): Promise<boolean> {
  try {
    // 팀마스터 사용자 이름 확인
    if (!structure.masterInfo || !structure.masterInfo.username) {
      console.error(`팀마스터 정보가 없거나 사용자 이름이 없음: ${masterUserId}`);
      return false;
    }
    
    const filePath = getReferralStructureFilePath(masterUserId, structure.masterInfo.username, shardIndex);
    console.log(`추천인 구조 파일 저장 경로: ${filePath}`);
    
    // 현재 시간 설정
    structure.updatedAt = new Date().toISOString();
    
    // 버전 증가
    structure.version += 1;
    
    // 통계 업데이트
    structure.stats.lastUpdated = new Date().toISOString();
    structure.stats.totalMembers = Object.keys(structure.members).length;
    structure.stats.activeMembers = Object.values(structure.members)
      .filter(member => member.status === 'active').length;
    
    // 최대 깊이 계산
    structure.stats.maxDepth = calculateMaxDepth(structure);
    
    // R2에 파일 저장
    await env.POINTS_BUCKET.put(filePath, JSON.stringify(structure, null, 2));
    console.log(`추천인 구조 파일 저장 성공: ${masterUserId}`);
    
    // 캐시 업데이트
    const cacheKey = `${masterUserId}${shardIndex !== undefined ? `-${shardIndex}` : ''}`;
    structureCache.set(cacheKey, {
      data: structure,
      timestamp: Date.now()
    });
    
    // 로그 생성 및 저장
    await saveLogDirectly('system', `추천인 구조 파일 저장: ${structure.masterInfo.username}`, { 
      masterUserId,
      username: structure.masterInfo.username,
      totalMembers: structure.stats.totalMembers,
      activeMembers: structure.stats.activeMembers,
      updatedAt: structure.updatedAt
    }, env, '/api/referral-structure/save');
    
    return true;
  } catch (error) {
    console.error(`추천인 구조 파일 저장 오류 (${masterUserId}):`, error);
    
    // 오류 로그 생성 및 저장
    await saveLogDirectly('error', `추천인 구조 파일 저장 실패: ${masterUserId}`, { 
      error: error instanceof Error ? error.message : String(error)
    }, env, '/api/referral-structure/save-error');
    
    return false;
  }
}

/**
 * 추천인 구조의 최대 깊이 계산
 * @param structure 추천인 구조 파일
 * @returns 최대 깊이
 */
function calculateMaxDepth(structure: ReferralStructureFile): number {
  const masterUserId = structure.masterInfo.userId;
  const visited = new Set<string>();
  const depths = new Map<string, number>();
  
  // 마스터는 깊이 0
  depths.set(masterUserId, 0);
  
  // DFS로 깊이 계산
  function dfs(userId: string, depth: number) {
    if (visited.has(userId)) return;
    visited.add(userId);
    
    depths.set(userId, depth);
    
    const relation = structure.structure[userId];
    if (relation && relation.children) {
      for (const childId of relation.children) {
        dfs(childId, depth + 1);
      }
    }
  }
  
  dfs(masterUserId, 0);
  
  // 최대 깊이 찾기
  let maxDepth = 0;
  for (const depth of depths.values()) {
    if (depth > maxDepth) maxDepth = depth;
  }
  
  return maxDepth;
}

/**
 * 새 추천인 구조 파일 생성
 * @param masterUserId 팀마스터 ID
 * @param masterUsername 팀마스터 사용자 이름
 * @param settings 팀마스터 설정
 * @returns 새 추천인 구조 파일
 */
export function createNewReferralStructureFile(
  masterUserId: string,
  masterUsername: string,
  settings: MasterSettings,
  displayName?: string,
  email?: string
): ReferralStructureFile {
  const now = new Date().toISOString();
  
  // 마스터 회원 정보
  const masterMember: MemberInfo = {
    userId: masterUserId,
    username: masterUsername,
    displayName,
    email,
    level: 1,
    joinedAt: now,
    status: 'active'
  };
  
  // 설정 스냅샷 생성
  const settingsSnapshot = createSettingsSnapshot(settings);
  
  // 새 추천인 구조 파일
  const newStructure: ReferralStructureFile = {
    masterInfo: {
      userId: masterUserId,
      username: masterUsername,
      displayName,
      email
    },
    settingsSnapshot,
    members: {
      [masterUserId]: masterMember
    },
    structure: {
      [masterUserId]: {
        userId: masterUserId,
        children: []
      }
    },
    stats: {
      totalMembers: 1,
      activeMembers: 1,
      maxDepth: 0,
      lastUpdated: now
    },
    createdAt: now,
    updatedAt: now,
    version: 1
  };
  
  return newStructure;
}

/**
 * 회원 추가
 * @param structure 추천인 구조 파일
 * @param member 회원 정보
 * @returns 업데이트된 추천인 구조 파일
 */
export function addMember(structure: ReferralStructureFile, member: MemberInfo): ReferralStructureFile {
  // 이미 존재하는 회원인지 확인
  if (structure.members[member.userId]) {
    // 기존 회원 정보 업데이트
    structure.members[member.userId] = {
      ...structure.members[member.userId],
      ...member,
      status: 'active' // 상태를 활성으로 변경
    };
  } else {
    // 새 회원 추가
    structure.members[member.userId] = member;
  }
  
  // 추천인이 있는 경우 추천인 구조 업데이트
  if (member.referrerId) {
    // 추천인이 존재하는지 확인
    if (!structure.members[member.referrerId]) {
      throw new Error(`추천인이 존재하지 않음: ${member.referrerId}`);
    }
    
    // 추천인 구조에 추가
    if (!structure.structure[member.referrerId]) {
      structure.structure[member.referrerId] = {
        userId: member.referrerId,
        children: [member.userId]
      };
    } else if (!structure.structure[member.referrerId].children.includes(member.userId)) {
      structure.structure[member.referrerId].children.push(member.userId);
    }
  } else {
    // 추천인이 없는 경우 마스터 직속으로 추가
    const masterUserId = structure.masterInfo.userId;
    
    if (!structure.structure[masterUserId].children.includes(member.userId)) {
      structure.structure[masterUserId].children.push(member.userId);
    }
  }
  
  // 회원의 구조 정보 초기화 (없는 경우)
  if (!structure.structure[member.userId]) {
    structure.structure[member.userId] = {
      userId: member.userId,
      children: []
    };
  }
  
  return structure;
}

/**
 * 회원 삭제 (비활성화)
 * @param structure 추천인 구조 파일
 * @param userId 회원 ID
 * @returns 업데이트된 추천인 구조 파일
 */
export function removeMember(structure: ReferralStructureFile, userId: string): ReferralStructureFile {
  // 마스터는 삭제할 수 없음
  if (userId === structure.masterInfo.userId) {
    throw new Error('팀마스터는 삭제할 수 없습니다.');
  }
  
  // 회원이 존재하는지 확인
  if (!structure.members[userId]) {
    throw new Error(`회원이 존재하지 않음: ${userId}`);
  }
  
  // 회원 상태를 삭제로 변경
  structure.members[userId].status = 'deleted';
  
  // 추천인 구조에서 제거 (추천인의 children 배열에서 제거)
  const referrerId = structure.members[userId].referrerId || structure.masterInfo.userId;
  
  if (structure.structure[referrerId]) {
    structure.structure[referrerId].children = structure.structure[referrerId].children.filter(
      childId => childId !== userId
    );
  }
  
  // 삭제된 회원의 하위 회원들을 상위 추천인으로 연결
  if (structure.structure[userId] && structure.structure[userId].children.length > 0) {
    for (const childId of structure.structure[userId].children) {
      // 회원 정보 업데이트 (추천인을 삭제된 회원의 상위 추천인으로 변경)
      if (structure.members[childId]) {
        structure.members[childId].referrerId = referrerId;
      }
      
      // 상위 추천인의 하위 회원으로 추가
      if (!structure.structure[referrerId].children.includes(childId)) {
        structure.structure[referrerId].children.push(childId);
      }
    }
    
    // 삭제된 회원의 하위 회원 목록 비우기
    structure.structure[userId].children = [];
  }
  
  return structure;
}

/**
 * 설정 업데이트
 * @param structure 추천인 구조 파일
 * @param settings 팀마스터 설정
 * @returns 업데이트된 추천인 구조 파일
 */
export function updateSettings(structure: ReferralStructureFile, settings: MasterSettings): ReferralStructureFile {
  // 설정 스냅샷 생성
  const settingsSnapshot = createSettingsSnapshot(settings);
  
  // 버전 증가
  settingsSnapshot.settingsVersion = (structure.settingsSnapshot.settingsVersion || 0) + 1;
  
  // 기존 설정 스냅샷 백업
  const oldSettingsSnapshot = structure.settingsSnapshot;
  
  // 설정 스냅샷 업데이트 (기존 설정 유지하면서 새 설정으로 덮어쓰기)
  structure.settingsSnapshot = {
    ...oldSettingsSnapshot,
    ...settingsSnapshot
  };
  
  console.log('설정 업데이트 완료:', {
    masterType: structure.settingsSnapshot.masterType,
    defaultCommissionRate: structure.settingsSnapshot.defaultCommissionRate,
    settingsVersion: structure.settingsSnapshot.settingsVersion
  });
  
  return structure;
}

/**
 * 추천인 구조 업데이트
 * @param masterUserId 팀마스터 ID
 * @param action 업데이트 작업
 * @param data 업데이트 데이터
 * @param env 환경 변수
 * @returns 업데이트 결과
 */
export async function updateReferralStructure(
  masterUserId: string,
  action: 'add_member' | 'update_member' | 'remove_member' | 'update_settings',
  data: { member?: MemberInfo; settings?: MasterSettings; userInfo?: { username: string; displayName?: string; email?: string } },
  env: Env
): Promise<UpdateReferralStructureResponse> {
  try {
    // 추천인 구조 파일 가져오기 (userInfo가 있으면 username으로 파일 조회)
    const response = await getReferralStructureFile(
      masterUserId, 
      env, 
      undefined, 
      true,
      data.userInfo?.username
    );
    
    console.log(`추천인 구조 파일 조회 결과:`, {
      success: response.success,
      username: data.userInfo?.username,
      message: response.message
    });
    
    let structure: ReferralStructureFile;
    let created = false;
    
    if (!response.success || !response.structure) {
      // 파일이 없는 경우, 설정이 제공되었는지 확인
      if (action === 'update_settings' && data.settings) {
        // 팀마스터 정보 가져오기
        const masterInfo = await fetchMasterInfo(masterUserId, env, data.userInfo);
        
        if (!masterInfo) {
          return {
            success: false,
            updated: false,
            message: `팀마스터 정보를 찾을 수 없음: ${masterUserId}`
          };
        }
        
        // 새 추천인 구조 파일 생성
        structure = createNewReferralStructureFile(
          masterUserId,
          masterInfo.username,
          data.settings,
          masterInfo.displayName,
          masterInfo.email
        );
        created = true;
      } else {
        return {
          success: false,
          updated: false,
          message: `추천인 구조 파일이 존재하지 않음: ${masterUserId}`
        };
      }
    } else {
      structure = response.structure;
    }
    
    // 작업 수행
    switch (action) {
      case 'add_member':
      case 'update_member':
        if (!data.member) {
          return {
            success: false,
            updated: false,
            message: '회원 정보가 제공되지 않음'
          };
        }
        structure = addMember(structure, data.member);
        break;
        
      case 'remove_member':
        if (!data.member || !data.member.userId) {
          return {
            success: false,
            updated: false,
            message: '회원 ID가 제공되지 않음'
          };
        }
        structure = removeMember(structure, data.member.userId);
        break;
        
      case 'update_settings':
        if (!data.settings) {
          return {
            success: false,
            updated: false,
            message: '설정 정보가 제공되지 않음'
          };
        }
        structure = updateSettings(structure, data.settings);
        break;
    }
    
    // 샤딩 필요 여부 확인
    const needsSharding = structure.stats.totalMembers > MAX_MEMBERS_PER_SHARD && !structure.shardInfo;
    
    if (needsSharding) {
      // 샤딩 수행
      const result = await shardReferralStructure(structure, env);
      
      if (result.success) {
        return {
          success: true,
          updated: true,
          message: `추천인 구조 파일이 샤딩되었습니다: ${masterUserId}`,
          stats: result.stats
        };
      }
    } else {
      // 파일 저장
      const success = await saveReferralStructureFile(masterUserId, structure, env);
      
      if (success) {
        return {
          success: true,
          updated: true,
          message: created 
            ? `추천인 구조 파일이 생성되었습니다: ${masterUserId}` 
            : `추천인 구조 파일이 업데이트되었습니다: ${masterUserId}`,
          filePath: getReferralStructureFilePath(masterUserId),
          stats: structure.stats
        };
      }
    }
    
    return {
      success: false,
      updated: false,
      message: `추천인 구조 파일 저장 실패: ${masterUserId}`
    };
  } catch (error) {
    console.error(`추천인 구조 업데이트 오류 (${masterUserId}):`, error);
    
    // 오류 로그 생성 및 저장
    await saveLogDirectly('error', `추천인 구조 업데이트 실패: ${masterUserId}`, { 
      error: error instanceof Error ? error.message : String(error),
      action,
      data: JSON.stringify(data)
    }, env, '/api/referral-structure/update-error');
    
    return {
      success: false,
      updated: false,
      message: `추천인 구조 업데이트 오류: ${error instanceof Error ? error.message : String(error)}`
    };
  }
}

/**
 * 추천인 구조 샤딩
 * @param structure 추천인 구조 파일
 * @param env 환경 변수
 * @returns 샤딩 결과
 */
async function shardReferralStructure(
  structure: ReferralStructureFile,
  env: Env
): Promise<{ success: boolean; stats?: any }> {
  try {
    const masterUserId = structure.masterInfo.userId;
    const members = Object.values(structure.members);
    
    // 회원을 여러 샤드로 분할
    const totalShards = Math.ceil(members.length / MAX_MEMBERS_PER_SHARD);
    
    // 마스터 정보와 설정은 모든 샤드에 포함
    const masterInfo = structure.masterInfo;
    const settingsSnapshot = structure.settingsSnapshot;
    
    for (let i = 0; i < totalShards; i++) {
      // 이 샤드에 포함될 회원
      const shardMembers = members.slice(i * MAX_MEMBERS_PER_SHARD, (i + 1) * MAX_MEMBERS_PER_SHARD);
      
      // 샤드 구조 생성
      const shardStructure: ReferralStructureFile = {
        masterInfo,
        settingsSnapshot,
        members: {},
        structure: {},
        stats: {
          totalMembers: shardMembers.length,
          activeMembers: shardMembers.filter(m => m.status === 'active').length,
          maxDepth: 0,
          lastUpdated: new Date().toISOString()
        },
        shardInfo: {
          shardIndex: i,
          totalShards,
          shardKey: `members-${i * MAX_MEMBERS_PER_SHARD}-${(i + 1) * MAX_MEMBERS_PER_SHARD - 1}`
        },
        createdAt: structure.createdAt,
        updatedAt: new Date().toISOString(),
        version: 1
      };
      
      // 회원 정보 추가
      for (const member of shardMembers) {
        shardStructure.members[member.userId] = member;
      }
      
      // 구조 정보 추가 (이 샤드에 포함된 회원만)
      for (const userId in structure.structure) {
        if (userId === masterUserId || shardMembers.some(m => m.userId === userId)) {
          shardStructure.structure[userId] = structure.structure[userId];
        }
      }
      
      // 최대 깊이 계산
      shardStructure.stats.maxDepth = calculateMaxDepth(shardStructure);
      
      // 샤드 저장
      await saveReferralStructureFile(masterUserId, shardStructure, env, i);
    }
    
    // 원본 파일 삭제
    await env.POINTS_BUCKET.delete(getReferralStructureFilePath(masterUserId));
    
    // 캐시 삭제
    structureCache.delete(masterUserId);
    
    return {
      success: true,
      stats: {
        totalShards,
        totalMembers: members.length
      }
    };
  } catch (error) {
    console.error(`추천인 구조 샤딩 오류:`, error);
    return { success: false };
  }
}

/**
 * 팀마스터 정보 가져오기 (R2 버킷에서 설정 파일 읽기 또는 요청 파라미터에서 가져오기)
 * @param masterUserId 팀마스터 ID
 * @param env 환경 변수
 * @param userInfo 요청에서 전달된 사용자 정보 (선택적)
 * @returns 팀마스터 정보
 */
async function fetchMasterInfo(
  masterUserId: string,
  env: Env,
  userInfo?: { username: string; displayName?: string; email?: string }
): Promise<{ username: string; displayName?: string; email?: string } | null> {
  try {
    console.log(`팀마스터 정보 가져오기 시작: ${masterUserId}`);
    
    // 요청에서 전달된 사용자 정보가 있으면 바로 사용
    if (userInfo && userInfo.username) {
      console.log(`요청에서 전달된 사용자 정보 사용: ${userInfo.username}`);
      return userInfo;
    }
    
    // 시스템 설정에서 팀마스터 정보 조회
    // 유저네임으로 설정 파일 조회 시도
    let systemSettingsFile = null;
    
    if (userInfo && userInfo.username) {
      console.log(`username으로 설정 파일 조회 시도: ${userInfo.username}`);
      systemSettingsFile = await env.POINTS_BUCKET.get(`system-settings/${userInfo.username}-settings.json`);
    }
    
    if (systemSettingsFile) {
      // 시스템 설정 파싱
      const systemSettings = JSON.parse(await systemSettingsFile.text());
      
      // 유저네임이 있는 경우
      if (systemSettings.username) {
        console.log(`시스템 설정에서 유저네임 찾음: ${systemSettings.username}`);
        
        // 유저네임으로 설정 파일 조회 시도
        const settingsFile = await env.POINTS_BUCKET.get(`system-settings/${systemSettings.username}-settings.json`);
        
        if (settingsFile) {
          // 설정 파일 파싱
          const settings = JSON.parse(await settingsFile.text());
          
          // 설정에서 팀마스터 정보 추출
          return {
            username: settings.username,
            displayName: settings.displayName,
            email: settings.email
          };
        }
        
        // 시스템 설정에서 정보 추출
        return {
          username: systemSettings.username,
          displayName: systemSettings.displayName || systemSettings.username,
          email: systemSettings.email
        };
      }
    }
    
    console.log(`시스템 설정에서 팀마스터 정보를 찾을 수 없음: ${masterUserId}`);
    return null;
  } catch (error) {
    console.error(`팀마스터 정보 가져오기 오류:`, error);
    return null;
  }
}

/**
 * 추천인 구조 검증
 * @param masterUserId 팀마스터 ID
 * @param env 환경 변수
 * @returns 검증 결과
 */
export async function validateReferralStructure(
  masterUserId: string,
  env: Env
): Promise<ValidateReferralStructureResponse> {
  try {
    // 추천인 구조 파일 가져오기
    const response = await getReferralStructureFile(masterUserId, env, undefined, true);
    
    if (!response.success || !response.structure) {
      return {
        success: false,
        valid: false,
        issues: [{
          type: 'other',
          description: `추천인 구조 파일이 존재하지 않음: ${masterUserId}`
        }]
      };
    }
    
    const structure = response.structure;
    const issues: Array<{
      type: 'missing_member' | 'invalid_relation' | 'orphaned_member' | 'cycle_detected' | 'other';
      description: string;
      affectedIds?: string[];
    }> = [];
    
    // 1. 모든 회원이 구조에 포함되어 있는지 확인
    for (const userId in structure.members) {
      if (!structure.structure[userId]) {
        issues.push({
          type: 'missing_member',
          description: `회원이 구조에 포함되어 있지 않음: ${userId}`,
          affectedIds: [userId]
        });
      }
    }
    
    // 2. 모든 구조 항목이 유효한 회원을 참조하는지 확인
    for (const userId in structure.structure) {
      if (!structure.members[userId]) {
        issues.push({
          type: 'invalid_relation',
          description: `구조가 존재하지 않는 회원을 참조함: ${userId}`,
          affectedIds: [userId]
        });
      }
    }
    
    // 3. 모든 회원이 추천인 구조에 올바르게 연결되어 있는지 확인
    for (const userId in structure.members) {
      if (userId === structure.masterInfo.userId) continue; // 마스터는 건너뜀
      
      const member = structure.members[userId];
      const referrerId = member.referrerId || structure.masterInfo.userId;
      
      // 추천인이 존재하는지 확인
      if (!structure.members[referrerId]) {
        issues.push({
          type: 'orphaned_member',
          description: `회원의 추천인이 존재하지 않음: ${userId} -> ${referrerId}`,
          affectedIds: [userId, referrerId]
        });
        continue;
      }
      
      // 추천인의 하위 회원 목록에 포함되어 있는지 확인
      if (!structure.structure[referrerId]?.children.includes(userId)) {
        issues.push({
          type: 'invalid_relation',
          description: `회원이 추천인의 하위 회원 목록에 포함되어 있지 않음: ${userId} -> ${referrerId}`,
          affectedIds: [userId, referrerId]
        });
      }
    }
    
    // 4. 순환 참조 확인
    const visited = new Set<string>();
    const path = new Set<string>();
    
    function checkCycle(userId: string): boolean {
      if (path.has(userId)) {
        issues.push({
          type: 'cycle_detected',
          description: `추천인 구조에 순환 참조 발견: ${Array.from(path).join(' -> ')} -> ${userId}`,
          affectedIds: Array.from(path)
        });
        return true;
      }
      
      if (visited.has(userId)) return false;
      
      visited.add(userId);
      path.add(userId);
      
      const relation = structure.structure[userId];
      if (relation && relation.children) {
        for (const childId of relation.children) {
          if (checkCycle(childId)) return true;
        }
      }
      
      path.delete(userId);
      return false;
    }
    
    checkCycle(structure.masterInfo.userId);
    
    return {
      success: true,
      valid: issues.length === 0,
      issues: issues.length > 0 ? issues : undefined,
      stats: {
        totalChecked: Object.keys(structure.members).length,
        issuesFound: issues.length
      }
    };
  } catch (error) {
    console.error(`추천인 구조 검증 오류 (${masterUserId}):`, error);
    
    // 오류 로그 생성 및 저장
    await saveLogDirectly('error', `추천인 구조 검증 실패: ${masterUserId}`, { 
      error: error instanceof Error ? error.message : String(error)
    }, env, '/api/referral-structure/validate-error');
    
    return {
      success: false,
      valid: false,
      issues: [{
        type: 'other',
        description: `추천인 구조 검증 오류: ${error instanceof Error ? error.message : String(error)}`
      }]
    };
  }
}
