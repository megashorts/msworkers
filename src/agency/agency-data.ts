// /Users/kimryan/Desktop/megashorts-logs/src/agency-data.ts

import { 
  Env, 
  DailyVideoView, 
  ReferralStructure, 
  DailyPointCalculation,
  MasterSettings,
  SystemSettings
} from './agency-types';

// Vercel API 기본 URL
// 환경 변수를 통해 개발 환경과 프로덕션 환경을 구분
// 개발 환경에서는 localhost:3000을 사용하고, 프로덕션 환경에서는 megashorts.com을 사용
const getApiBaseUrl = (env: Env) => env.API_BASE_URL || 'https://megashorts.com/api/agency';

// 일일 데이터 수집 - Vercel API 호출 (실패 시 기본 동작)
export async function collectDailyData(date: string, env: Env) {
  console.log(`Requesting daily data collection for: ${date}`);
  
  try {
    try {
      // Vercel API 호출 시도
      const response = await fetch(`${getApiBaseUrl(env)}/views-export`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${env.CRON_SECRET || 'asdgasdfhasfdhsdfhsdfjhs'}`
        },
        body: JSON.stringify({ date })
      });
      
      if (!response.ok) {
        throw new Error(`API error (${response.status}): ${await response.text()}`);
      }
      
      const result = await response.json() as { success: boolean };
      console.log(`Daily data collection completed for ${date}`);
      return result.success;
    } catch (apiError) {
      console.warn(`API call failed for daily data collection (${date}):`, apiError);
    }
    
    // API 호출 실패 시 빈 데이터 반환
    console.log(`API call failed for daily data collection (${date}). Returning empty data.`);
    
    // 빈 데이터 파일 생성
    const emptyVideoViews: DailyVideoView[] = [];
    const emptyReferralStructure: ReferralStructure[] = [];
    
    // 기존 파일 확인
    const existingViewsResponse = await env.POINTS_BUCKET.get(`daily-views/${date}.json`);
    const existingStructureResponse = await env.POINTS_BUCKET.get(`referral-structure/${date}.json`);
    
    // 항상 빈 파일 생성 (기존 파일이 있어도 덮어쓰기)
    await env.POINTS_BUCKET.put(
      `daily-views/${date}.json`, 
      JSON.stringify(emptyVideoViews)
    );
    console.log(`Created empty daily-views/${date}.json file`);
    
    await env.POINTS_BUCKET.put(
      `referral-structure/${date}.json`, 
      JSON.stringify(emptyReferralStructure)
    );
    console.log(`Created empty referral-structure/${date}.json file`);
    
    return true;
    
    return true;
  } catch (error) {
    console.error(`Error in collectDailyData for ${date}:`, error);
    
    // 치명적인 오류 발생 시에도 계속 진행
    return false;
  }
}
  
  // 일일 데이터 처리
  export async function processDailyData(date: string, env: Env) {
    console.log(`Processing daily data for: ${date}`);
    
    try {
      // 1. R2에서 저장된 JSON 파일 가져오기
      const videoViewsResponse = await env.POINTS_BUCKET.get(`daily-views/${date}.json`);
      const referralStructureResponse = await env.POINTS_BUCKET.get(`referral-structure/${date}.json`);
      
      if (!videoViewsResponse || !referralStructureResponse) {
        throw new Error('Required data files not found');
      }
      
      const videoViews: DailyVideoView[] = JSON.parse(await videoViewsResponse.text());
      const referralStructure: ReferralStructure[] = JSON.parse(await referralStructureResponse.text());
      
      // 2. 마스터 설정 가져오기
      const masterSettingsResponse = await env.POINTS_BUCKET.get('master-settings.json');
      let masterSettings: MasterSettings[] = [];
      
      if (masterSettingsResponse) {
        masterSettings = JSON.parse(await masterSettingsResponse.text());
      }
      
      // 3. 시스템 설정 가져오기
      const systemSettingsResponse = await env.POINTS_BUCKET.get('system-settings.json');
      
      if (!systemSettingsResponse) {
        throw new Error('System settings not found');
      }
      
      const systemSettings: SystemSettings = JSON.parse(await systemSettingsResponse.text());
      
      // 4. 일일 포인트 계산
      const dailyPoints: DailyPointCalculation[] = [];
      
      // 사용자별로 그룹화
      const userVideoViews = videoViews.reduce((acc, view) => {
        if (!acc[view.userId]) {
          acc[view.userId] = [];
        }
        acc[view.userId].push(view);
        return acc;
      }, {} as Record<string, DailyVideoView[]>);
      
      // 각 사용자별 포인트 계산
      for (const userId in userVideoViews) {
        const userViews = userVideoViews[userId];
        let totalPoints = 0;
        const sourceData = [];
        
        for (const view of userViews) {
          // 접근 방식에 따른 포인트 계산
          let pointsPerView = 0;
          
          switch (view.accessMethod) {
            case 'FREE':
              pointsPerView = 0; // 무료 시청은 포인트 없음
              break;
            case 'SUBSCRIPTION':
              // 구독 시청은 주간 구독료 기준으로 계산 (실제 계산은 주간 정산에서 수행)
              pointsPerView = 0.5; // 임시값, 주간 정산에서 재계산됨
              break;
            case 'COIN':
              // 코인 시청은 설정된 코인 수량 및 환산 비율로 계산
              pointsPerView = systemSettings.viewCoinAmount * systemSettings.coinToPoint;
              break;
          }
          
          const viewPoints = pointsPerView * view.viewCount;
          totalPoints += viewPoints;
          
          sourceData.push({
            videoId: view.videoId,
            postId: view.postId,
            accessMethod: view.accessMethod,
            viewCount: view.viewCount,
            pointsGenerated: viewPoints
          });
        }
        
        // 첫 번째 비디오의 업로더 ID 사용 (모든 비디오가 같은 업로더일 것으로 가정)
        const uploaderId = userViews[0]?.uploaderId || '';
        
        dailyPoints.push({
          userId,
          uploaderId,
          calculatedPoints: totalPoints,
          sourceData,
          timestamp: new Date().toISOString()
        });
      }
      
      // 4. 결과를 R2에 JSON 파일로 저장
      await env.POINTS_BUCKET.put(
        `daily-points/${date}.json`, 
        JSON.stringify(dailyPoints)
      );
      
      console.log(`Daily data processing completed for ${date}`);
      return true;
    } catch (error) {
      console.error(`Error processing daily data for ${date}:`, error);
      throw error;
    }
  }
  
  // 마스터 설정 저장
  export async function saveMasterSettings(settings: MasterSettings, env: Env) {
    try {
      // 기존 설정 가져오기
      const masterSettingsResponse = await env.POINTS_BUCKET.get('master-settings.json');
      let masterSettings: MasterSettings[] = [];
      
      if (masterSettingsResponse) {
        masterSettings = JSON.parse(await masterSettingsResponse.text());
      }
      
      // 기존 설정 업데이트 또는 새 설정 추가
      const existingIndex = masterSettings.findIndex(s => s.userId === settings.userId);
      
      if (existingIndex >= 0) {
        masterSettings[existingIndex] = {
          ...settings,
          updatedAt: new Date().toISOString()
        };
      } else {
        masterSettings.push({
          ...settings,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        });
      }
      
      // 설정 저장
      await env.POINTS_BUCKET.put(
        'master-settings.json',
        JSON.stringify(masterSettings)
      );
      
      return true;
    } catch (error) {
      console.error('Error saving master settings:', error);
      throw error;
    }
  }
  
  // 마스터 설정 조회
  export async function getMasterSettings(userId: string, env: Env) {
    try {
      const masterSettingsResponse = await env.POINTS_BUCKET.get('master-settings.json');
      
      if (!masterSettingsResponse) {
        return null;
      }
      
      const masterSettings: MasterSettings[] = JSON.parse(await masterSettingsResponse.text());
      return masterSettings.find(s => s.userId === userId) || null;
    } catch (error) {
      console.error('Error getting master settings:', error);
      throw error;
    }
  }

// 시스템 설정 동기화 - Vercel API 호출 (실패 시 기본값 사용)
export async function syncSystemSettings(env: Env) {
  try {
    console.log('Requesting system settings sync');
    
    try {
      // Vercel API 호출 시도
      const response = await fetch(`${getApiBaseUrl(env)}/settings-export`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${env.CRON_SECRET || 'asdgasdfhasfdhsdfhsdfjhs'}`
        }
      });
      
      if (!response.ok) {
        throw new Error(`API error (${response.status}): ${await response.text()}`);
      }
      
      const result = await response.json() as { success: boolean; data?: SystemSettings };
      
      if (result.success && result.data) {
        // R2에 저장
        await env.POINTS_BUCKET.put(
          'system-settings.json',
          JSON.stringify(result.data)
        );
        
        console.log('System settings synced from Vercel API to R2');
        return result.data;
      }
    } catch (apiError) {
      console.warn('API call failed, using default settings:', apiError);
    }
    
    // 기존 설정 확인
    const existingSettingsResponse = await env.POINTS_BUCKET.get('system-settings.json');
    
    if (existingSettingsResponse) {
      const existingSettings = JSON.parse(await existingSettingsResponse.text());
      console.log('Using existing settings from R2');
      return existingSettings;
    }
    
    // 기존 설정이 없는 경우 오류 반환
    console.error('No system settings found and API call failed. Cannot proceed without settings.');
    throw new Error('No system settings available');
  } catch (error) {
    console.error('Error in syncSystemSettings:', error);
    
    // 치명적인 오류 발생 시 오류 반환
    throw new Error('Failed to sync system settings');
  }
}
