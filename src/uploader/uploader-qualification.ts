// /Users/kimryan/Desktop/megashorts-logs/src/uploader/uploader-qualification.ts

import { 
  Env, 
  WeeklyPointDistribution, 
  MonthlyQualificationChange,
  UploaderLevel,
  SystemSettings
} from '../agency/agency-types';

// Vercel API 기본 URL
const VERCEL_API_BASE_URL = 'https://megashorts.com/api/uploader';

// 업로더 레벨 변경 처리
export async function processUploaderLevelChanges(
  weeklyDistributions: WeeklyPointDistribution[],
  systemSettings: SystemSettings,
  env: Env
): Promise<MonthlyQualificationChange[]> {
  console.log('Processing uploader level changes after settlement');
  
  try {
    // 업로더별 통계 계산 (이번 정산 결과 기준)
    const uploaderStats: Record<string, {
      totalPoints: number;
      totalViews: number;
      userId: string;
      username: string;
    }> = {};
    
    // 업로더 유형의 분배 내역만 필터링
    const uploaderDistributions = weeklyDistributions.filter(d => d.userType === 'UPLOADER');
    
    // 업로더별 통계 집계
    for (const distribution of uploaderDistributions) {
      try {
        // 사용자 정보 조회
        const response = await fetch(`${VERCEL_API_BASE_URL}/user-info?userId=${distribution.userId}`, {
          method: 'GET',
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
            id: string;
            username: string;
          } 
        };
        
        if (!result.success || !result.data) continue;
        
        const user = result.data;
        
        if (!uploaderStats[distribution.userId]) {
          uploaderStats[distribution.userId] = {
            totalPoints: 0,
            totalViews: 0,
            userId: distribution.userId,
            username: user.username
          };
        }
        
        uploaderStats[distribution.userId].totalPoints += distribution.grantedAmount;
        uploaderStats[distribution.userId].totalViews += distribution.coinViewCount + distribution.subscriptionViewCount;
      } catch (apiError) {
        console.warn(`API call failed for user info (${distribution.userId}), skipping:`, apiError);
      }
    }
    
    // 시스템 설정에서 업로더 레벨 기준 가져오기
    // 실제로는 관리자 설정에서 가져와야 하지만, 현재는 하드코딩된 값 사용
    const levelCriteria = {
      level2: { views: 100 },
      level3: { views: 500 },
      level4: { views: 1000 },
      level5: { views: 5000 }
    };
    
    // 업로더 레벨 변경 처리
    const levelChanges: MonthlyQualificationChange[] = [];
    
    for (const userId in uploaderStats) {
      try {
        const stats = uploaderStats[userId];
        
        // Vercel API를 통해 현재 업로더 레벨 조회
        const response = await fetch(`${VERCEL_API_BASE_URL}/uploader-level?userId=${userId}`, {
          method: 'GET',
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
            id: string;
            username: string;
            uploaderLevel: number;
          } 
        };
        
        if (!result.success || !result.data) continue;
        
        const user = result.data;
        const currentLevel = user.uploaderLevel as UploaderLevel || 1;
        let newLevel = currentLevel;
        
        // 레벨 상향 조건 확인
        if (currentLevel < 5) {
          if (currentLevel === 4 && stats.totalViews >= levelCriteria.level5.views) {
            newLevel = 5;
          } else if (currentLevel === 3 && stats.totalViews >= levelCriteria.level4.views) {
            newLevel = 4;
          } else if (currentLevel === 2 && stats.totalViews >= levelCriteria.level3.views) {
            newLevel = 3;
          } else if (currentLevel === 1 && stats.totalViews >= levelCriteria.level2.views) {
            newLevel = 2;
          }
        }
        
        // 레벨 변경이 있는 경우
        if (newLevel !== currentLevel) {
          try {
            // Vercel API를 통해 업로더 레벨 업데이트
            const updateResponse = await fetch(`${VERCEL_API_BASE_URL}/update-uploader-level`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({
                userId,
                level: newLevel
              })
            });
            
            if (!updateResponse.ok) {
              throw new Error(`API error (${updateResponse.status}): ${await updateResponse.text()}`);
            }
            
            const updateResult = await updateResponse.json() as { success: boolean };
            
            if (!updateResult.success) {
              throw new Error('Uploader level update failed');
            }
            
            // 변경 내역 기록
            levelChanges.push({
              userId,
              username: stats.username,
              previousLevel: currentLevel,
              newLevel,
              reason: `주간 시청 수: ${stats.totalViews}`,
              timestamp: new Date().toISOString()
            });
            
            console.log(`Uploader ${stats.username} (${userId}) level changed from ${currentLevel} to ${newLevel}`);
          } catch (updateError) {
            console.warn(`API call failed for uploader level update (${userId}):`, updateError);
          }
        }
      } catch (apiError) {
        console.warn(`API call failed for uploader level check (${userId}):`, apiError);
      }
    }
    
    // 변경 내역 저장
    if (levelChanges.length > 0) {
      const now = new Date();
      const year = now.getFullYear();
      const week = Math.floor((now.getDate() - now.getDay() + 12) / 7);
      
      await env.POINTS_BUCKET.put(
        `uploader-level-changes/${year}-W${week.toString().padStart(2, '0')}.json`, 
        JSON.stringify(levelChanges)
      );
    }
    
    console.log(`Uploader level changes processed: ${levelChanges.length} changes`);
    return levelChanges;
  } catch (error) {
    console.error('Error processing uploader level changes:', error);
    throw error;
  }
}
