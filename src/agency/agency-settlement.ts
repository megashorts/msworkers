// /Users/kimryan/Desktop/megashorts-logs/src/agency-settlement.ts

import { 
  Env, 
  DailyPointCalculation, 
  ReferralStructure, 
  WeeklyPointDistribution, 
  UserRemainder,
  MasterSettings,
  MasterType
} from './agency-types';
import { getWeekNumber } from './agency-utils';

// Vercel API 기본 URL
// 환경 변수를 통해 개발 환경과 프로덕션 환경을 구분
const getApiBaseUrl = (env: Env) => env.API_BASE_URL || 'https://megashorts.com/api/agency';

// 주간 포인트 정산
export async function processWeeklySettlement(weekRange: { start: string, end: string }, env: Env) {
  console.log(`Processing weekly settlement for: ${weekRange.start} to ${weekRange.end}`);
  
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
    const userRemaindersResponse = await env.POINTS_BUCKET.get('user-remainders.json');
    let userRemainders: UserRemainder[] = [];
    
    if (userRemaindersResponse) {
      userRemainders = JSON.parse(await userRemaindersResponse.text());
    }
    
    // 3. 마스터 설정 가져오기
    const masterSettingsResponse = await env.POINTS_BUCKET.get('master-settings.json');
    let masterSettings: MasterSettings[] = [];
    
    if (masterSettingsResponse) {
      masterSettings = JSON.parse(await masterSettingsResponse.text());
    }
    
    // 4. 최신 추천인 구조 가져오기
    const latestDate = weekRange.end;
    const referralStructureResponse = await env.POINTS_BUCKET.get(`referral-structure/${latestDate}.json`);
    
    if (!referralStructureResponse) {
      throw new Error('Referral structure not found');
    }
    
    const referralStructure: ReferralStructure[] = JSON.parse(await referralStructureResponse.text());
    
    // 5. 주간 포인트 분배 계산
    const weeklyDistributions: WeeklyPointDistribution[] = [];
    const newUserRemainders: UserRemainder[] = [];
    const year = new Date(weekRange.end).getFullYear();
    const week = getWeekNumber(new Date(weekRange.end));
    
    // 사용자별 총 포인트 계산
    const userTotalPoints: Record<string, number> = {};
    
    for (const dailyPoints of dailyPointsFiles) {
      for (const userPoints of dailyPoints) {
        if (!userTotalPoints[userPoints.userId]) {
          userTotalPoints[userPoints.userId] = 0;
        }
        userTotalPoints[userPoints.userId] += userPoints.calculatedPoints;
      }
    }
    
    // 사용자별 이전 잔액 가져오기
    const userRemainderMap: Record<string, number> = {};
    
    for (const remainder of userRemainders) {
      userRemainderMap[remainder.userId] = remainder.remainder;
    }
    
    // 각 사용자별 포인트 분배 계산
    for (const userId in userTotalPoints) {
      // 이전 잔액 포함한 총 포인트
      const previousRemainder = userRemainderMap[userId] || 0;
      const totalPoints = userTotalPoints[userId] + previousRemainder;
      
      // 지급할 정수 포인트 계산 (내림 사용)
      const pointsToGrant = Math.floor(totalPoints);
      
      // 이월할 소수점 이하 잔액 계산
      const newRemainder = totalPoints - pointsToGrant;
      
      // 사용자 정보 찾기
      const userInfo = referralStructure.find(user => user.userId === userId);
      
      if (!userInfo) {
        console.warn(`User info not found for userId: ${userId}`);
        continue;
      }
      
      // 분배 상세 정보
      const distributionDetails = [];
      
      // 코인 시청 및 구독 시청 횟수 계산
      let coinViewCount = 0;
      let subscriptionViewCount = 0;
      
      // 일일 포인트 계산 결과에서 시청 방식별 횟수 집계
      for (const dailyPoints of dailyPointsFiles) {
        const userDailyPoints = dailyPoints.find(dp => dp.userId === userId);
        if (userDailyPoints) {
          for (const source of userDailyPoints.sourceData) {
            if (source.accessMethod === 'COIN') {
              coinViewCount += source.viewCount;
            } else if (source.accessMethod === 'SUBSCRIPTION') {
              subscriptionViewCount += source.viewCount;
            }
          }
        }
      }
      
      // 추천인 체인 구성
      const referrerChain = [];
      let currentUser = userInfo;
      
      while (currentUser.referredBy) {
        const referrer = referralStructure.find(user => user.username === currentUser.referredBy);
        if (referrer) {
          referrerChain.push(referrer);
          currentUser = referrer;
        } else {
          break;
        }
      }
      
      // 마스터 찾기 (역할이 TEAM_MASTER인 사용자)
      const masters = referrerChain.filter(user => user.userRole === 50); // TEAM_MASTER
      
      if (masters.length > 0) {
        // 첫 번째 마스터 사용
        const master = masters[0];
        
        // 마스터 설정 찾기
        const masterSetting = masterSettings.find(setting => setting.userId === master.userId);
        
        if (masterSetting) {
          const masterType = masterSetting.masterType;
          const settings = masterSetting.settings;
          
          // 기본 수수료 비율
          const defaultCommissionRate = settings.defaultCommissionRate;
          
          // 마스터 타입별 포인트 분배 로직
          switch (masterType) {
            case 'HEADQUARTERS':
              // 본부구조 포인트 분배 로직
              if (settings.headquarters) {
                const levels = settings.headquarters.levels;
                
                // 추천인 체인을 거슬러 올라가면서 자격자 찾기
                for (const referrer of referrerChain) {
                  // 각 추천인의 자격 확인
                  const referrerAgencyRole = referrer.agencyRoles.find(role => role.masterId === master.userId);
                  
                  if (referrerAgencyRole) {
                    const referrerLevel = referrerAgencyRole.level;
                    const referrerSubLevel = referrerAgencyRole.subLevel; // 서브레벨 정보
                    const levelSetting = levels.find(level => level.level === referrerLevel);
                    
                    if (levelSetting) {
                      // 서브레벨이 있는 경우
                      if (referrerSubLevel && levelSetting.subLevels && levelSetting.subLevels.length > 0) {
                        // 서브레벨 설정 찾기
                        const subLevelSetting = levelSetting.subLevels.find(sl => sl.id === referrerSubLevel);
                        
                        if (subLevelSetting) {
                          const commissionRate = subLevelSetting.commissionRate;
                          const amount = (pointsToGrant * commissionRate) / 100;
                          
                          distributionDetails.push({
                            masterId: referrer.userId,
                            masterType: 'HEADQUARTERS' as MasterType,
                            commissionRate,
                            amount,
                            isSubLevel: true,
                            subLevelId: subLevelSetting.id
                          });
                        }
                      } else {
                        // 기본 레벨 사용
                        const commissionRate = levelSetting.commissionRate;
                        const amount = (pointsToGrant * commissionRate) / 100;
                        
                        distributionDetails.push({
                          masterId: referrer.userId,
                          masterType: 'HEADQUARTERS' as MasterType,
                          commissionRate,
                          amount
                        });
                      }
                    }
                  }
                }
                
                // 팀마스터에게도 수수료 지급
                const masterLevel = levels.find(level => level.level === 1); // 팀마스터는 보통 레벨 1
                if (masterLevel) {
                  const commissionRate = masterLevel.commissionRate;
                  const amount = (pointsToGrant * commissionRate) / 100;
                  
                  distributionDetails.push({
                    masterId: master.userId,
                    masterType: 'HEADQUARTERS' as MasterType,
                    commissionRate,
                    amount
                  });
                }
              }
              break;
              
            case 'NETWORK':
              // 네트워크 포인트 분배 로직
              if (settings.network) {
                const levels = settings.network.levels;
                const maxLevels = 5; // 팀마스터가 설정한 단계 수 (예: 5단계)
                
                // 추천인 체인에서 상위 N명만 처리 (팀마스터 설정에 따라)
                const limitedReferrerChain = referrerChain.slice(0, maxLevels);
                
                // 추천인 체인의 각 사용자에 대해 처리
                for (const referrer of limitedReferrerChain) {
                  // 사용자의 레벨 찾기
                  const referrerAgencyRole = referrer.agencyRoles.find(role => role.masterId === master.userId);
                  
                  if (referrerAgencyRole) {
                    const referrerLevel = referrerAgencyRole.level;
                    const levelSetting = levels.find(level => level.level === referrerLevel);
                    
                    if (levelSetting) {
                      const commissionRate = levelSetting.commissionRate;
                      const amount = (pointsToGrant * commissionRate) / 100;
                      
                      distributionDetails.push({
                        masterId: referrer.userId,
                        masterType: 'NETWORK' as MasterType,
                        commissionRate,
                        amount
                      });
                    }
                  }
                }
                
                // 팀마스터에게도 수수료 지급
                const masterLevel = levels.find(level => level.level === 1); // 팀마스터는 보통 레벨 1
                if (masterLevel) {
                  const commissionRate = masterLevel.commissionRate;
                  const amount = (pointsToGrant * commissionRate) / 100;
                  
                  distributionDetails.push({
                    masterId: master.userId,
                    masterType: 'NETWORK' as MasterType,
                    commissionRate,
                    amount
                  });
                }
                
                // 매니저 추가 지급 처리
                // 추천인 체인에서 매니저 찾기
                for (const referrer of referrerChain) {
                  // 매니저 자격 확인 (userRole이 40인 경우 매니저로 가정)
                  if (referrer.userRole === 40) {
                    // 매니저 추가 수수료 계산 (예: 기본 수수료의 10%)
                    const managerBonusRate = 10;
                    const amount = (pointsToGrant * managerBonusRate) / 100;
                    
                    distributionDetails.push({
                      masterId: referrer.userId,
                      masterType: 'NETWORK' as MasterType,
                      commissionRate: managerBonusRate,
                      amount,
                      isManager: true
                    });
                  }
                }
              }
              break;
              
            case 'BINARY_NETWORK':
              // 네트워크 바이너리구조 포인트 분배 로직
              if (settings.binaryNetwork) {
                const levels = settings.binaryNetwork.levels;
                const maxLevels = 5; // 팀마스터가 설정한 단계 수 (예: 5단계)
                
                // 추천인 체인에서 상위 N명만 처리 (팀마스터 설정에 따라)
                const limitedReferrerChain = referrerChain.slice(0, maxLevels);
                
                // 추천인 체인의 각 사용자에 대해 처리
                for (const referrer of limitedReferrerChain) {
                  // 사용자의 레벨 찾기
                  const referrerAgencyRole = referrer.agencyRoles.find(role => role.masterId === master.userId);
                  
                  if (referrerAgencyRole) {
                    const referrerLevel = referrerAgencyRole.level;
                    const levelSetting = levels.find(level => level.level === referrerLevel);
                    
                    if (levelSetting) {
                      const commissionRate = levelSetting.commissionRate;
                      const amount = (pointsToGrant * commissionRate) / 100;
                      
                      distributionDetails.push({
                        masterId: referrer.userId,
                        masterType: 'BINARY_NETWORK' as MasterType,
                        commissionRate,
                        amount
                      });
                    }
                  }
                }
                
                // 팀마스터에게도 수수료 지급
                const masterLevel = levels.find(level => level.level === 1); // 팀마스터는 보통 레벨 1
                if (masterLevel) {
                  const commissionRate = masterLevel.commissionRate;
                  const amount = (pointsToGrant * commissionRate) / 100;
                  
                  distributionDetails.push({
                    masterId: master.userId,
                    masterType: 'BINARY_NETWORK' as MasterType,
                    commissionRate,
                    amount
                  });
                }
                
                // 매니저 추가 지급 처리
                // 추천인 체인에서 매니저 찾기
                for (const referrer of referrerChain) {
                  // 매니저 자격 확인 (userRole이 40인 경우 매니저로 가정)
                  if (referrer.userRole === 40) {
                    // 매니저 추가 수수료 계산 (예: 기본 수수료의 10%)
                    const managerBonusRate = 10;
                    const amount = (pointsToGrant * managerBonusRate) / 100;
                    
                    distributionDetails.push({
                      masterId: referrer.userId,
                      masterType: 'BINARY_NETWORK' as MasterType,
                      commissionRate: managerBonusRate,
                      amount,
                      isManager: true
                    });
                  }
                }
              }
              break;
          }
        }
      }
      
      // 주간 포인트 분배 결과 추가
      weeklyDistributions.push({
        userId,
        userType: userInfo.userRole === 40 ? 'UPLOADER' : 'AGENCY', // 40은 UPLOADER 역할 코드로 가정
        calculatedAmount: totalPoints,
        grantedAmount: pointsToGrant,
        remainderAmount: newRemainder,
        distributionDetails,
        coinViewCount,
        subscriptionViewCount,
        timestamp: new Date().toISOString()
      });
      
      // 새 잔액 정보 추가
      newUserRemainders.push({
        userId,
        remainder: newRemainder,
        updatedAt: new Date().toISOString()
      });
    }
    
    // 6. 결과를 R2에 JSON 파일로 저장
    await env.POINTS_BUCKET.put(
      `weekly-settlements/${year}-W${week.toString().padStart(2, '0')}.json`, 
      JSON.stringify(weeklyDistributions)
    );
    
    await env.POINTS_BUCKET.put(
      'user-remainders.json', 
      JSON.stringify(newUserRemainders)
    );
    
    // 7. Vercel API 호출하여 포인트 지급 및 자격 업데이트
    console.log('Requesting points application and qualification updates');
    
    try {
      const response = await fetch(`${getApiBaseUrl(env)}/points-apply`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          weeklySettlementId: `${year}-W${week.toString().padStart(2, '0')}`,
          weekRange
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
    
    console.log(`Weekly settlement completed for ${weekRange.start} to ${weekRange.end}`);
    return true;
  } catch (error) {
    console.error(`Error processing weekly settlement for ${weekRange.start} to ${weekRange.end}:`, error);
    throw error;
  }
}
