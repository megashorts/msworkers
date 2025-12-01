import { Env, SystemSettings, SystemSettingsFile } from '../../shared/types';
import { getApiBaseUrl, findDifferences, deepMerge } from '../../shared/utils';
import { sendLogToWorker } from '../../shared/log-client';

// 시스템 설정 파일 경로
const SETTINGS_FILE_PATH = 'system-settings/settings.json';


/**
 * 시스템 설정 파일 가져오기 (없으면 null 반환)
 * @param env 환경 변수
 * @returns 시스템 설정 파일 또는 null
 */
export async function getSystemSettingsFile(env: Env): Promise<SystemSettingsFile | null> {
  try {
    // R2에서 파일 가져오기
    const file = await env.POINTS_BUCKET.get(SETTINGS_FILE_PATH);
    
    // 파일이 없으면 null 반환
    if (!file) {
      console.log('시스템 설정 파일이 존재하지 않음');
      return null;
    }
    
    // 파일 내용 파싱
    const content = await file.text();
    const settingsFile = JSON.parse(content) as SystemSettingsFile;
    console.log('시스템 설정 파일 가져오기 성공');
    
    return settingsFile;
  } catch (error) {
    console.error('시스템 설정 파일 가져오기 오류:', error);
    return null;
  }
}

/**
 * 시스템 설정 파일 저장
 * @param settings 시스템 설정
 * @param env 환경 변수
 * @returns 성공 여부
 */
export async function saveSystemSettingsFile(settings: SystemSettings, env: Env): Promise<boolean> {
  try {
    // serviceLogEnabled 설정 제외
    const { serviceLogEnabled, ...settingsWithoutLog } = settings;
    
    // 기존 파일 가져오기
    const existingFile = await getSystemSettingsFile(env);
    
    // 새 파일 생성 또는 기존 파일 업데이트
    const newFile: SystemSettingsFile = {
      settings: settingsWithoutLog,
      lastUpdated: new Date().toISOString(),
      version: existingFile ? existingFile.version + 1 : 1
    };
    
    // R2에 파일 저장
    await env.POINTS_BUCKET.put(SETTINGS_FILE_PATH, JSON.stringify(newFile, null, 2));
    console.log('시스템 설정 파일 저장 성공');
    
    // 로그 생성 및 전송
    await sendLogToWorker('system', '시스템 설정 파일 저장', { 
      version: newFile.version,
      lastUpdated: newFile.lastUpdated
    }, env);
    
    return true;
  } catch (error) {
    console.error('시스템 설정 파일 저장 오류:', error);
    
    // 오류 로그 생성 및 전송
    await sendLogToWorker('error', '시스템 설정 파일 저장 실패', { 
      error: error instanceof Error ? error.message : String(error)
    }, env);
    
    return false;
  }
}

/**
 * 시스템 설정 업데이트 (변경된 부분만)
 * @param env 환경 변수
 * @param settings 설정 데이터 (옵션)
 * @returns 성공 여부 및 업데이트 정보
 */
export async function updateSystemSettings(env: Env, settings?: any): Promise<{ success: boolean; updated: boolean; message: string }> {
  try {
    // 설정 데이터가 제공되지 않은 경우 오류 발생
    if (!settings) {
      throw new Error('설정 데이터가 제공되지 않음');
    }
    
    const apiSettings = settings;
    
    // 기존 파일 가져오기
    const existingFile = await getSystemSettingsFile(env);
    
    // 파일이 없으면 새로 생성
    if (!existingFile) {
      const success = await saveSystemSettingsFile(apiSettings, env);
      return { 
        success, 
        updated: true, 
        message: success ? '시스템 설정 파일 생성 성공' : '시스템 설정 파일 생성 실패' 
      };
    }
    
    // 변경 사항 확인
    const { serviceLogEnabled, ...apiSettingsWithoutLog } = apiSettings;
    const differences = findDifferences(existingFile.settings, apiSettingsWithoutLog);
    
    // 변경 사항이 없으면 업데이트 건너뛰기
    if (Object.keys(differences).length === 0) {
      console.log('변경 사항 없음, 업데이트 건너뜀');
      return { success: true, updated: false, message: '변경 사항 없음' };
    }
    
    // 변경 사항이 있으면 업데이트
    console.log('변경 사항 발견:', JSON.stringify(differences));
    
    // 기존 설정과 변경 사항 병합
    const mergedSettings = deepMerge(existingFile.settings, differences);
    
    // serviceLogEnabled 추가 (API에서 가져온 값 사용)
    const updatedSettings = {
      ...mergedSettings,
      serviceLogEnabled
    } as SystemSettings;
    
    // 업데이트된 설정 저장
    const success = await saveSystemSettingsFile(updatedSettings, env);
    
    return { 
      success, 
      updated: true, 
      message: success ? '시스템 설정 파일 업데이트 성공' : '시스템 설정 파일 업데이트 실패' 
    };
  } catch (error) {
    console.error('시스템 설정 업데이트 오류:', error);
    
    // 오류 로그 생성 및 전송
    await sendLogToWorker('error', '시스템 설정 업데이트 실패', { 
      error: error instanceof Error ? error.message : String(error)
    }, env);
    
    return { 
      success: false, 
      updated: false, 
      message: `시스템 설정 업데이트 오류: ${error instanceof Error ? error.message : String(error)}` 
    };
  }
}
