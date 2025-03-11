import { Env } from '../../shared/types';
import { sendLogToWorker, saveLogDirectly } from '../../shared/log-client';
import { getApiBaseUrl } from '../../shared/utils';
import {
  ReferralStructureFile,
  MemberInfo,
  SyncReferralStructureResponse,
  UpdateReferralStructureResponse
} from './referral-structure-types';
import {
  getReferralStructureFile,
  saveReferralStructureFile,
  addMember,
  removeMember
} from './structure';
import { fetchMasterInfo } from './rebuild';

/**
 * 변경된 회원 목록 가져오기 (Vercel 라우터 호출)
 * @param masterUserId 팀마스터 ID
 * @param fromDate 시작 날짜
 * @param env 환경 변수
 * @returns 변경된 회원 목록
 */
export async function fetchChangedMembers(
  masterUserId: string,
  fromDate: string | undefined,
  env: Env
): Promise<{ added: MemberInfo[]; updated: MemberInfo[]; removed: string[] }> {
  try {
    // API 기본 URL 확인
    const apiBaseUrl = getApiBaseUrl(env);
    
    // API 키 확인
    const apiKey = env.WORKER_API_KEY || env.CRON_SECRET;
    if (!apiKey) {
      console.error('환경 변수 WORKER_API_KEY 또는 CRON_SECRET가 설정되지 않았습니다.');
      throw new Error('환경 변수 WORKER_API_KEY 또는 CRON_SECRET가 설정되지 않았습니다.');
    }
    
    // API 호스트 추출 (CORS 헤더용)
    const apiHost = apiBaseUrl.startsWith('http://localhost') 
      ? 'http://localhost:3000' 
      : 'https://megashorts.com';
    
    // 요청 헤더
    const headers = {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
      'Origin': apiHost,
      'Referer': `${apiHost}/`,
      'Accept': 'application/json',
      'X-API-Key': apiKey
    };
    
    // 쿼리 파라미터 구성
    const queryParams = new URLSearchParams();
    queryParams.append('masterUserId', masterUserId);
    queryParams.append('action', 'fetch_changed_members');
    
    if (fromDate) {
      queryParams.append('fromDate', fromDate);
    }
    
    // Vercel 라우터 호출
    const response = await fetch(`${apiBaseUrl}/referral-structure?${queryParams.toString()}`, {
      method: 'GET',
      headers: headers,
      redirect: 'follow'
    });
    
    if (!response.ok) {
      console.error(`API 오류 응답: ${response.status}`);
      throw new Error(`API 오류 응답: ${response.status}`);
    }
    
    const data = await response.json() as { 
      success: boolean; 
      changes?: {
        added: MemberInfo[];
        updated: MemberInfo[];
        removed: string[];
      };
      message?: string;
    };
    
    if (!data.success || !data.changes) {
      throw new Error(data.message || 'API 응답 형식 오류');
    }
    
    return data.changes;
  } catch (error) {
    console.error(`변경된 회원 목록 가져오기 오류:`, error);
    throw error;
  }
}

/**
 * 추천인 구조 동기화
 * @param masterUserId 팀마스터 ID
 * @param options 동기화 옵션
 * @param env 환경 변수
 * @returns 동기화 결과
 */
export async function syncReferralStructure(
  masterUserId: string,
  options: {
    validateOnly?: boolean;
    syncAll?: boolean;
    fromDate?: string;
    userInfo?: { username: string; displayName?: string; email?: string };
  },
  env: Env
): Promise<UpdateReferralStructureResponse> {
  try {
    console.log(`추천인 구조 동기화 시작: ${masterUserId}`);
    
    // 팀마스터 정보 가져오기 (요청에서 전달된 사용자 정보 사용)
    const masterInfo = await fetchMasterInfo(masterUserId, env, options.userInfo);
    if (!masterInfo) {
      return {
        success: false,
        updated: false,
        message: `팀마스터 정보를 찾을 수 없음: ${masterUserId}`
      };
    }
    
    // 기존 파일 가져오기
    const response = await getReferralStructureFile(masterUserId, env, undefined, true);
    
    if (!response.success || !response.structure) {
      return {
        success: false,
        updated: false,
        message: `추천인 구조 파일이 존재하지 않음: ${masterUserId}. 먼저 rebuild를 실행하세요.`
      };
    }
    
    const structure = response.structure;
    
    // 마스터 정보 업데이트
    structure.masterInfo = {
      userId: masterUserId,
      username: masterInfo.username,
      displayName: masterInfo.displayName,
      email: masterInfo.email
    };
    
    // 검증 모드인 경우 여기서 종료
    if (options.validateOnly) {
      return {
        success: true,
        updated: false,
        message: `추천인 구조 동기화 검증 완료: ${masterUserId}`,
        stats: structure.stats
      };
    }
    
    // 변경된 회원 목록 가져오기
    const changes = await fetchChangedMembers(
      masterUserId,
      options.syncAll ? undefined : options.fromDate,
      env
    );
    
    // 변경 사항 적용
    let updatedCount = 0;
    let addedCount = 0;
    let removedCount = 0;
    
    // 1. 추가된 회원 처리
    for (const member of changes.added) {
      try {
        addMember(structure, member);
        addedCount++;
      } catch (error) {
        console.error(`회원 추가 오류 (${member.userId}):`, error);
      }
    }
    
    // 2. 업데이트된 회원 처리
    for (const member of changes.updated) {
      try {
        // 이미 존재하는 회원인지 확인
        if (structure.members[member.userId]) {
          // 기존 회원 정보 업데이트
          structure.members[member.userId] = {
            ...structure.members[member.userId],
            ...member
          };
          updatedCount++;
        } else {
          // 존재하지 않는 경우 추가
          addMember(structure, member);
          addedCount++;
        }
      } catch (error) {
        console.error(`회원 업데이트 오류 (${member.userId}):`, error);
      }
    }
    
    // 3. 삭제된 회원 처리
    for (const userId of changes.removed) {
      try {
        if (structure.members[userId]) {
          removeMember(structure, userId);
          removedCount++;
        }
      } catch (error) {
        console.error(`회원 삭제 오류 (${userId}):`, error);
      }
    }
    
    // 변경 사항이 없는 경우
    if (addedCount === 0 && updatedCount === 0 && removedCount === 0) {
      return {
        success: true,
        updated: false,
        message: `변경 사항이 없습니다: ${masterUserId}`,
        stats: structure.stats
      };
    }
    
    // 통계 업데이트
    structure.stats.totalMembers = Object.keys(structure.members).length;
    structure.stats.activeMembers = Object.values(structure.members)
      .filter(member => member.status === 'active').length;
    
    // 파일 저장
    const success = await saveReferralStructureFile(masterUserId, structure, env);
    
    if (success) {
      // 로그 생성 및 저장
      await saveLogDirectly('system', `추천인 구조 동기화 완료: ${masterInfo.username}`, { 
        masterUserId,
        username: masterInfo.username,
        displayName: masterInfo.displayName,
        totalMembers: structure.stats.totalMembers,
        activeMembers: structure.stats.activeMembers,
        addedCount,
        updatedCount,
        removedCount
      }, env, '/api/referral-structure/sync');
      
      return {
        success: true,
        updated: true,
        message: `추천인 구조 파일이 동기화되었습니다: ${masterUserId}`,
        stats: {
          ...structure.stats,
          changesApplied: addedCount + updatedCount + removedCount,
          addedCount,
          updatedCount,
          removedCount
        }
      };
    }
    
    return {
      success: false,
      updated: false,
      message: `추천인 구조 파일 저장 실패: ${masterUserId}`
    };
  } catch (error) {
    console.error(`추천인 구조 동기화 오류 (${masterUserId}):`, error);
    
    // 오류 로그 생성 및 저장
    const username = options.userInfo?.username || '알 수 없음';
    const displayName = options.userInfo?.displayName || username;
    
    await saveLogDirectly('error', `추천인 구조 동기화 실패: ${username}`, { 
      masterUserId,
      username,
      displayName,
      error: error instanceof Error ? error.message : String(error)
    }, env, '/api/referral-structure/sync');
    
    return {
      success: false,
      updated: false,
      message: `추천인 구조 동기화 오류: ${error instanceof Error ? error.message : String(error)}`
    };
  }
}
