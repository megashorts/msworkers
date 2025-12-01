// /Users/kimryan/Desktop/megashorts-logs/src/uploader/uploader-settlement.ts

import { 
  Env, 
  DailyPointCalculation, 
  WeeklyPointDistribution, 
  UserRemainder,
  SystemSettings,
  UploaderLevel
} from '../agency/agency-types';
import { getWeekNumber } from '../agency/agency-utils';
import { processUploaderLevelChanges } from './uploader-qualification';

// Vercel API 기본 URL
const VERCEL_API_BASE_URL = 'https://megashorts.com/api/uploader';

// 업로더 주간 정산 처리
export async function processUploaderWeeklySettlement(weekRange: { start: string, end: string }, env: Env) {
  console.log(`Processing uploader weekly settlement for: ${weekRange.start} to ${weekRange.end}`);
  
  try {
    // 1. 지난 주 일일 포인트 계산 결과 가져오기
    const dailyPointsFiles = [];
    
    for (let date = new Date(weekRange.start); date <= new Date(weekRange.end); date.setDate(date.getDate() + 1)) {
      const dateStr = date.toISOString().split('T')[0];
      const fileResponse = await env.POINTS_BUCKET.get(`daily-points/${dateStr}.json`);
      
      if (fileResponse) {
        const dailyPoints: DailyPointCalculation[] = JSON.parse(await fileResponse.text());
        dailyPointsFiles.push(dailyPoints);
      }
    }
    
    // 2. 사용자별 소수점 이하 잔액 가져오기
    const userRemaindersResponse = await env.POINTS_BUCKET.get('uploader-remainders.json');
    let userRemainders: UserRemainder[] = [];
    
    if (userRemaindersResponse) {
      userRemainders = JSON.parse(await userRemaindersResponse.text());
    }
    
    // 3. 시스템 설정 가져오기
    const systemSettingsResponse = await env.POINTS_BUCKET.get('system-settings.json');
    
    if (!systemSettingsResponse) {
      throw new Error('System settings not found');
    }
    
    const systemSettings: SystemSettings = JSON.parse(await systemSettingsResponse.text());
    
    // 4. 업로더 정보 가져오기
    let uploaders = new Map();
    
    try {
      // Vercel API 호출
      const response = await fetch(`${VERCEL_API_BASE_URL}/uploaders-export`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        }
      });
      
      if (!response.ok) {
        throw new Error(`API error (${response.status}): ${await response.text()}`);
      }
      
      const result = await response.json() as { success: boolean; data?: any[] };
      
      if (result.success && result.data) {
        for (const uploader of result.data) {
          uploaders.set(uploader.id, {
            username: uploader.username,
            level: uploader.uploaderLevel || 1
          });
        }
      }
    } catch (apiError) {
      console.error('API call failed for uploaders export:', apiError);
      throw new Error('Failed to get uploader information');
    }
    
    // 5. 주간 포인트 분배 계산
    const weeklyDistributions: WeeklyPointDistribution[] = [];
    const newUserRemainders: UserRemainder[] = [];
    const year = new Date(weekRange.end).getFullYear();
    const week = getWeekNumber(new Date(weekRange.end));
    
    // 업로더별 총 포인트 계산
    const uploaderTotalPoints: Record<string, {
      coinPoints: number;
      subscriptionPoints: number;
      coinViewCount: number;
      subscriptionViewCount: number;
    }> = {};
    
    // 구독 시청 총 횟수 계산 (구독 포인트 풀 계산용)
    let totalSubscriptionViews = 0;
    
    // 일일 포인트 계산 결과에서 업로더별 포인트 집계
    for (const dailyPoints of dailyPointsFiles) {
      for (const userPoints of dailyPoints) {
        const uploaderId = userPoints.uploaderId;
        
        if (!uploaderId || !uploaders.has(uploaderId)) continue;
        
        if (!uploaderTotalPoints[uploaderId]) {
          uploaderTotalPoints[uploaderId] = {
            coinPoints: 0,
            subscriptionPoints: 0,
            coinViewCount: 0,
            subscriptionViewCount: 0
          };
        }
        
        // 코인/구독 시청 구분하여 집계
        for (const source of userPoints.sourceData) {
          if (source.accessMethod === 'COIN') {
            uploaderTotalPoints[uploaderId].coinPoints += source.pointsGenerated;
            uploaderTotalPoints[uploaderId].coinViewCount += source.viewCount;
          } else if (source.accessMethod === 'SUBSCRIPTION') {
            // 구독 시청은 횟수만 집계 (포인트는 나중에 계산)
            uploaderTotalPoints[uploaderId].subscriptionViewCount += source.viewCount;
            totalSubscriptionViews += source.viewCount;
          }
        }
      }
    }
    
    // 구독 포인트 풀 계산
    // 주간 구독료 기준으로 계산 (주간 구독자 수 * 주간 구독료 + 연간 구독자 수 * (연간 구독료 / 52))
    let weeklySubscribers = 0;
    let yearlySubscribers = 0;
    
    try {
      // Vercel API 호출
      const response = await fetch(`${VERCEL_API_BASE_URL}/subscribers-count`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        }
      });
      
      if (!response.ok) {
        throw new Error(`API error (${response.status}): ${await response.text()}`);
      }
      
      const result = await response.json() as { 
        success: boolean; 
        data?: { 
          weekly: number; 
          yearly: number; 
        } 
      };
      
      if (result.success && result.data) {
        weeklySubscribers = result.data.weekly;
        yearlySubscribers = result.data.yearly;
      }
    } catch (apiError) {
      console.error('API call failed for subscribers count:', apiError);
      throw new Error('Failed to get subscribers count');
    }
    
    const subscriptionPool = 
      (weeklySubscribers * systemSettings.weeklySubscriptionFee) + 
      (yearlySubscribers * (systemSettings.yearlySubscriptionFee / 52));
    
    // 구독 시청 1회당 포인트 계산
    const pointsPerSubscriptionView = totalSubscriptionViews > 0 ? 
      subscriptionPool / totalSubscriptionViews : 0;
    
    // 사용자별 이전 잔액 가져오기
    const userRemainderMap: Record<string, number> = {};
    
    for (const remainder of userRemainders) {
      userRemainderMap[remainder.userId] = remainder.remainder;
    }
    
    // 각 업로더별 포인트 분배 계산
    for (const uploaderId in uploaderTotalPoints) {
      // 이전 잔액 포함한 총 포인트
      const previousRemainder = userRemainderMap[uploaderId] || 0;
      
      // 구독 포인트 계산
      const subscriptionPoints = 
        uploaderTotalPoints[uploaderId].subscriptionViewCount * pointsPerSubscriptionView;
      
      // 총 포인트 계산
      const totalPoints = 
        uploaderTotalPoints[uploaderId].coinPoints + 
        subscriptionPoints + 
        previousRemainder;
      
      // 지급할 정수 포인트 계산 (내림 사용)
      const pointsToGrant = Math.floor(totalPoints);
      
      // 이월할 소수점 이하 잔액 계산
      const newRemainder = totalPoints - pointsToGrant;
      
      // 업로더 레벨에 따른 지급 비율 계산
      const uploaderLevel = uploaders.get(uploaderId)?.level || 1;
      const shareRatio = getUploaderShareRatio(uploaderLevel, systemSettings);
      
      // 실제 지급할 포인트 계산
      const grantedAmount = Math.floor(pointsToGrant * (shareRatio / 100));
      
      // 주간 포인트 분배 결과 추가
      weeklyDistributions.push({
        userId: uploaderId,
        userType: 'UPLOADER',
        calculatedAmount: totalPoints,
        grantedAmount,
        remainderAmount: newRemainder,
        distributionDetails: [],
        coinViewCount: uploaderTotalPoints[uploaderId].coinViewCount,
        subscriptionViewCount: uploaderTotalPoints[uploaderId].subscriptionViewCount,
        timestamp: new Date().toISOString()
      });
      
      // 새 잔액 정보 추가
      newUserRemainders.push({
        userId: uploaderId,
        remainder: newRemainder,
        updatedAt: new Date().toISOString()
      });
    }
    
    // 6. 결과를 R2에 JSON 파일로 저장
    await env.POINTS_BUCKET.put(
      `weekly-uploader-settlements/${year}-W${week.toString().padStart(2, '0')}.json`, 
      JSON.stringify(weeklyDistributions)
    );
    
    await env.POINTS_BUCKET.put(
      'uploader-remainders.json', 
      JSON.stringify(newUserRemainders)
    );
    
    // 7. 포스트별 수익 발생 기록 생성
    await generatePostEarningsRecord(weekRange, dailyPointsFiles, pointsPerSubscriptionView, env);
    
    // 8. Vercel API를 통해 포인트 업데이트
    try {
      // 포인트 업데이트 요청
      const response = await fetch(`${VERCEL_API_BASE_URL}/points-apply`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          weeklySettlementId: `${year}-W${week.toString().padStart(2, '0')}`,
          weekRange,
          distributions: weeklyDistributions
        })
      });
      
      if (!response.ok) {
        throw new Error(`API error (${response.status}): ${await response.text()}`);
      }
      
      const result = await response.json() as { success: boolean };
      
      if (!result.success) {
        throw new Error('Points application failed');
      }
      
      console.log('Points application completed via Vercel API');
    } catch (apiError) {
      console.error('API call failed for points application:', apiError);
      throw new Error('Failed to apply points');
    }
    
    // 9. 업로더 레벨 변경 처리
    await processUploaderLevelChanges(weeklyDistributions, systemSettings, env);
    
    console.log(`Uploader weekly settlement completed for ${weekRange.start} to ${weekRange.end}`);
    return true;
  } catch (error) {
    console.error(`Error processing uploader weekly settlement for ${weekRange.start} to ${weekRange.end}:`, error);
    throw error;
  }
}

// 업로더 레벨에 따른 지급 비율 계산
function getUploaderShareRatio(level: UploaderLevel, systemSettings: SystemSettings): number {
  switch (level) {
    case 1:
      return systemSettings.uploaderShareRatios.level1;
    case 2:
      return systemSettings.uploaderShareRatios.level2;
    case 3:
      return systemSettings.uploaderShareRatios.level3;
    case 4:
      return systemSettings.uploaderShareRatios.level4;
    case 5:
      return systemSettings.uploaderShareRatios.level5;
    default:
      return systemSettings.uploaderShareRatios.level1;
  }
}

// 포스트별 수익 발생 기록 생성
async function generatePostEarningsRecord(
  weekRange: { start: string, end: string },
  dailyPointsFiles: DailyPointCalculation[][],
  pointsPerSubscriptionView: number,
  env: Env
) {
  // 포스트별 수익 집계
  const postEarnings: Record<string, {
    postId: string;
    videoId: string;
    uploaderId: string;
    coinPoints: number;
    subscriptionPoints: number;
    coinViewCount: number;
    subscriptionViewCount: number;
  }> = {};
  
  // 일일 포인트 계산 결과에서 포스트별 수익 집계
  for (const dailyPoints of dailyPointsFiles) {
    for (const userPoints of dailyPoints) {
      for (const source of userPoints.sourceData) {
        const postId = source.postId;
        const videoId = source.videoId;
        
        if (!postId || !videoId) continue;
        
        if (!postEarnings[postId]) {
          postEarnings[postId] = {
            postId,
            videoId,
            uploaderId: userPoints.uploaderId,
            coinPoints: 0,
            subscriptionPoints: 0,
            coinViewCount: 0,
            subscriptionViewCount: 0
          };
        }
        
        // 코인/구독 시청 구분하여 집계
        if (source.accessMethod === 'COIN') {
          postEarnings[postId].coinPoints += source.pointsGenerated;
          postEarnings[postId].coinViewCount += source.viewCount;
        } else if (source.accessMethod === 'SUBSCRIPTION') {
          // 구독 시청 포인트 계산
          const subscriptionPoints = source.viewCount * pointsPerSubscriptionView;
          postEarnings[postId].subscriptionPoints += subscriptionPoints;
          postEarnings[postId].subscriptionViewCount += source.viewCount;
        }
      }
    }
  }
  
  // 포스트별 수익 발생 기록 저장
  const year = new Date(weekRange.end).getFullYear();
  const week = getWeekNumber(new Date(weekRange.end));
  
  await env.POINTS_BUCKET.put(
    `weekly-post-earnings/${year}-W${week.toString().padStart(2, '0')}.json`, 
    JSON.stringify(Object.values(postEarnings))
  );
  
  console.log(`Post earnings record generated for ${weekRange.start} to ${weekRange.end}`);
  return true;
}
