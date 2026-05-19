import { Env } from '../../shared/types';
import { getApiBaseUrl, findDifferences, deepMerge } from '../../shared/utils';
import { sendLogToWorker } from '../../shared/log-client';

export type MasterType = 'HEADQUARTERS' | 'NETWORK' | 'BINARY_NETWORK';

export interface MasterSettings {
  userId: string;
  username?: string;
  displayName?: string;
  email?: string;
  masterType: MasterType;
  settings: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

/**
 * 팀마스터 설정 파일 경로 생성
 * @param masterName 팀마스터 이름
 * @returns 파일 경로
 */
export function getTeamMasterSettingsFilePath(masterName: string): string {
  return `system-settings/${masterName}-settings.json`;
}

/**
 * 팀마스터 설정 파일 가져오기 (없으면 null 반환)
 * @param masterName 팀마스터 이름
 * @param env 환경 변수
 * @returns 팀마스터 설정 파일 또는 null
 */
export async function getTeamMasterSettingsFile(masterName: string, env: Env): Promise<MasterSettings | null> {
  try {
    const filePath = getTeamMasterSettingsFilePath(masterName);
    
    // R2에서 파일 가져오기
    const file = await env.POINTS_BUCKET.get(filePath);
    
    // 파일이 없으면 null 반환
    if (!file) {
      console.log(`팀마스터 설정 파일이 존재하지 않음: ${masterName}`);
      return null;
    }
    
    // 파일 내용 파싱
    const content = await file.text();
    const settingsFile = JSON.parse(content) as MasterSettings;
    console.log(`팀마스터 설정 파일 가져오기 성공: ${masterName}`);
    
    return settingsFile;
  } catch (error) {
    console.error(`팀마스터 설정 파일 가져오기 오류 (${masterName}):`, error);
    return null;
  }
}

/**
 * 팀마스터 설정 파일 저장
 * @param settings 팀마스터 설정
 * @param env 환경 변수
 * @returns 성공 여부
 */
export async function saveTeamMasterSettingsFile(settings: MasterSettings, env: Env): Promise<boolean> {
  try {
    // 유저네임이 필수
    if (!settings.username) {
      throw new Error('팀마스터 설정에 username이 없습니다.');
    }
    
    const masterName = settings.username;
    const filePath = getTeamMasterSettingsFilePath(masterName);
    
    // 현재 시간 설정
    settings.updatedAt = new Date().toISOString();
    
    // R2에 파일 저장
    await env.POINTS_BUCKET.put(filePath, JSON.stringify(settings, null, 2));
    console.log(`팀마스터 설정 파일 저장 성공: ${masterName}`);
    
    // 로그 생성 및 전송
    await sendLogToWorker('system', `팀마스터 설정 파일 저장: ${masterName}`, { 
      masterName,
      masterType: settings.masterType,
      updatedAt: settings.updatedAt
    }, env);
    
    return true;
  } catch (error) {
    const masterName = settings.username || settings.userId;
    console.error(`팀마스터 설정 파일 저장 오류 (${masterName}):`, error);
    
    // 오류 로그 생성 및 전송
    await sendLogToWorker('error', `팀마스터 설정 파일 저장 실패: ${masterName}`, { 
      error: error instanceof Error ? error.message : String(error)
    }, env);
    
    return false;
  }
}

/**
 * 팀마스터 설정 업데이트 (변경된 부분만)
 * @param masterName 팀마스터 이름
 * @param settings 설정 데이터
 * @param env 환경 변수
 * @returns 성공 여부 및 업데이트 정보
 */
export async function updateTeamMasterSettings(
  masterName: string,
  settings: MasterSettings,
  env: Env
): Promise<{ success: boolean; updated: boolean; message: string }> {
  try {
    // 설정 데이터가 제공되지 않은 경우 오류 발생
    if (!settings) {
      throw new Error('설정 데이터가 제공되지 않음');
    }
    
    // 기존 파일 가져오기
    const existingFile = await getTeamMasterSettingsFile(masterName, env);
    
    // 파일이 없으면 새로 생성
    if (!existingFile) {
      // 생성 시간 설정
      settings.createdAt = new Date().toISOString();
      
      const success = await saveTeamMasterSettingsFile(settings, env);
      return { 
        success, 
        updated: true, 
        message: success ? `팀마스터 설정 파일 생성 성공: ${masterName}` : `팀마스터 설정 파일 생성 실패: ${masterName}` 
      };
    }
    
    // 변경 사항 확인
    const differences = findDifferences(existingFile, settings);
    
    // 변경 사항이 없으면 업데이트 건너뛰기
    if (Object.keys(differences).length === 0) {
      console.log(`변경 사항 없음, 업데이트 건너뜀: ${masterName}`);
      return { success: true, updated: false, message: '변경 사항 없음' };
    }
    
    // 변경 사항이 있으면 업데이트
    console.log(`변경 사항 발견 (${masterName}):`, JSON.stringify(differences));
    
    // 기존 설정과 변경 사항 병합
    const mergedSettings = deepMerge(existingFile, differences) as MasterSettings;
    
    // 업데이트된 설정 저장
    const success = await saveTeamMasterSettingsFile(mergedSettings, env);
    
    return { 
      success, 
      updated: true, 
      message: success ? `팀마스터 설정 파일 업데이트 성공: ${masterName}` : `팀마스터 설정 파일 업데이트 실패: ${masterName}` 
    };
  } catch (error) {
    console.error(`팀마스터 설정 업데이트 오류 (${masterName}):`, error);
    
    // 오류 로그 생성 및 전송
    await sendLogToWorker('error', `팀마스터 설정 업데이트 실패: ${masterName}`, { 
      error: error instanceof Error ? error.message : String(error)
    }, env);
    
    return { 
      success: false, 
      updated: false, 
      message: `팀마스터 설정 업데이트 오류: ${error instanceof Error ? error.message : String(error)}` 
    };
  }
}
