import { Env } from '../../shared/types';
import { sendLogToWorker, saveLogDirectly } from '../../shared/log-client';
import {
  ReferralStructureFile,
  MemberInfo,
  RebuildReferralStructureResponse,
  UpdateReferralStructureResponse
} from './referral-structure-types';
import {
  getReferralStructureFile,
  saveReferralStructureFile,
  createNewReferralStructureFile
} from './structure';

/**
 * 팀마스터 정보 가져오기 (R2 버킷에서 설정 파일 읽기 또는 요청 파라미터에서 가져오기)
 * @param masterUserId 팀마스터 ID
 * @param env 환경 변수
 * @param userInfo 요청에서 전달된 사용자 정보 (선택적)
 * @returns 팀마스터 정보
 */
export async function fetchMasterInfo(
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
 * 추천인 구조 재구성
 * @param masterUserId 팀마스터 ID
 * @param options 재구성 옵션
 * @param env 환경 변수
 * @returns 재구성 결과
 */
export async function rebuildReferralStructure(
  masterUserId: string,
  options: {
    validateOnly?: boolean;
    forceRebuild?: boolean;
    includeInactive?: boolean;
    userInfo?: { username: string; displayName?: string; email?: string };
    settings?: any; // 버셀 라우터에서 전달받은 설정
    members?: MemberInfo[]; // 버셀 라우터에서 전달받은 회원 목록
  },
  env: Env
): Promise<UpdateReferralStructureResponse> {
  try {
    console.log(`추천인 구조 재구성 시작: ${masterUserId}`);
    
    // 기존 파일 백업
    const response = await getReferralStructureFile(
      masterUserId, 
      env, 
      undefined, 
      true,
      options.userInfo?.username
    );
    let backupFile: ReferralStructureFile | null = null;
    
    if (response.success && response.structure) {
      backupFile = response.structure;
      
      // 백업 파일 저장
      const backupPath = `referral-structure-backups/${masterUserId}-backup-${new Date().toISOString().replace(/:/g, '-')}.json`;
      await env.POINTS_BUCKET.put(backupPath, JSON.stringify(backupFile, null, 2));
      console.log(`추천인 구조 파일 백업 완료: ${backupPath}`);
    }
    
    // 검증 모드인 경우 여기서 종료
    if (options.validateOnly) {
      return {
        success: true,
        updated: false,
        message: `추천인 구조 재구성 검증 완료: ${masterUserId}`,
        stats: backupFile?.stats
      };
    }
    
    // 팀마스터 정보 가져오기 (요청에서 전달된 사용자 정보 사용)
    const masterInfo = options.userInfo;
    if (!masterInfo) {
      return {
        success: false,
        updated: false,
        message: `팀마스터 정보를 찾을 수 없음: ${masterUserId}`
      };
    }
    
    console.log(`팀마스터 정보 확인: ${JSON.stringify(masterInfo)}`);
    
    // 버셀 라우터에서 전달받은 설정 사용
    let settings = options.settings;
    
    // 설정이 없으면 R2 버킷에서 직접 가져오기
    if (!settings && masterInfo && masterInfo.username) {
      try {
        console.log(`R2 버킷에서 설정 파일 가져오기 시도: ${masterInfo.username}`);
        const settingsFile = await env.POINTS_BUCKET.get(`system-settings/${masterInfo.username}-settings.json`);
        
        if (settingsFile) {
          settings = JSON.parse(await settingsFile.text());
          console.log(`R2 버킷에서 설정 파일 로드 성공: ${masterInfo.username}`);
        } else {
          console.error(`R2 버킷에서 설정 파일을 찾을 수 없음: ${masterInfo.username}`);
          return {
            success: false,
            updated: false,
            message: `팀마스터 설정 파일을 찾을 수 없음: ${masterInfo.username}`
          };
        }
      } catch (bucketError) {
        console.error(`R2 버킷에서 설정 파일 로드 오류:`, bucketError);
        return {
          success: false,
          updated: false,
          message: `팀마스터 설정 파일 로드 오류: ${bucketError instanceof Error ? bucketError.message : String(bucketError)}`
        };
      }
    }
    
    // 여전히 설정이 없으면 오류 반환
    if (!settings) {
      console.error(`팀마스터 설정을 찾을 수 없음: ${masterUserId}`);
      return {
        success: false,
        updated: false,
        message: `팀마스터 설정을 찾을 수 없음: ${masterUserId}`
      };
    }
    
    // 새 구조 파일 생성
    const newStructure = createNewReferralStructureFile(
      masterUserId,
      masterInfo.username,
      settings,
      masterInfo.displayName,
      masterInfo.email
    );
    
    console.log(`새 구조 파일 생성 완료: ${masterInfo.username}`);
    
    // 버셀 라우터에서 전달받은 회원 목록 사용
    const members = options.members || [];
    if (members.length === 0) {
      console.warn(`회원 목록이 비어 있습니다: ${masterUserId}`);
    }
    
    // 회원 정보 추가
    let addedCount = 0;
    let updatedCount = 0;
    
    for (const member of members) {
      try {
        // 기존 구조에 있는 회원인지 확인
        const isExisting = backupFile && backupFile.members[member.userId];
        
        // 회원 추가
        newStructure.members[member.userId] = member;
        
        // 추천인 관계 설정
        if (member.referrerId) {
          // 추천인이 존재하는지 확인
          if (!newStructure.members[member.referrerId]) {
            // 추천인이 없으면 마스터를 추천인으로 설정
            member.referrerId = masterUserId;
          }
          
          // 추천인 구조에 추가
          if (!newStructure.structure[member.referrerId]) {
            newStructure.structure[member.referrerId] = {
              userId: member.referrerId,
              children: [member.userId]
            };
          } else if (!newStructure.structure[member.referrerId].children.includes(member.userId)) {
            newStructure.structure[member.referrerId].children.push(member.userId);
          }
        } else {
          // 추천인이 없는 경우 마스터 직속으로 추가
          if (!newStructure.structure[masterUserId].children.includes(member.userId)) {
            newStructure.structure[masterUserId].children.push(member.userId);
          }
        }
        
        // 회원의 구조 정보 초기화 (없는 경우)
        if (!newStructure.structure[member.userId]) {
          newStructure.structure[member.userId] = {
            userId: member.userId,
            children: []
          };
        }
        
        // 기존 회원의 하위 회원 정보 복원
        if (isExisting && backupFile?.structure[member.userId]) {
          // 기존 하위 회원 중 유효한 회원만 추가
          for (const childId of backupFile.structure[member.userId].children) {
            if (members.some(m => m.userId === childId)) {
              if (!newStructure.structure[member.userId].children.includes(childId)) {
                newStructure.structure[member.userId].children.push(childId);
              }
            }
          }
        }
        
        isExisting ? updatedCount++ : addedCount++;
      } catch (memberError) {
        console.error(`회원 추가 오류 (${member.userId}):`, memberError);
      }
    }
    
    // 통계 업데이트
    newStructure.stats.totalMembers = Object.keys(newStructure.members).length;
    newStructure.stats.activeMembers = Object.values(newStructure.members)
      .filter(member => member.status === 'active').length;
    
    // 파일 저장
    const success = await saveReferralStructureFile(masterUserId, newStructure, env);
    
    if (success) {
      // 로그 생성 및 저장
      await saveLogDirectly('system', `추천인 구조 재구성 완료: ${masterInfo.username}`, { 
        masterUserId,
        username: masterInfo.username,
        displayName: masterInfo.displayName,
        totalMembers: newStructure.stats.totalMembers,
        activeMembers: newStructure.stats.activeMembers,
        addedCount,
        updatedCount
      }, env, '/api/referral-structure/rebuild');
      
      return {
        success: true,
        updated: true,
        message: `추천인 구조 파일이 재구성되었습니다: ${masterUserId}`,
        stats: {
          ...newStructure.stats,
          processedCount: members.length,
          addedCount,
          updatedCount
        }
      };
    }
    
    return {
      success: false,
      updated: false,
      message: `추천인 구조 파일 저장 실패: ${masterUserId}`
    };
  } catch (error) {
    console.error(`추천인 구조 재구성 오류 (${masterUserId}):`, error);
    
    // 오류 로그 생성 및 저장
    const username = options.userInfo?.username || '알 수 없음';
    const displayName = options.userInfo?.displayName || username;
    
    await saveLogDirectly('error', `추천인 구조 재구성 실패: ${username}`, { 
      masterUserId,
      username,
      displayName,
      error: error instanceof Error ? error.message : String(error)
    }, env, '/api/referral-structure/rebuild');
    
    return {
      success: false,
      updated: false,
      message: `추천인 구조 재구성 오류: ${error instanceof Error ? error.message : String(error)}`
    };
  }
}
