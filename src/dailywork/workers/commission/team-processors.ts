// src/dailywork/workers/commission/team-processors.ts

import { nanoid } from 'nanoid';
import {
  CommissionData,
  CachedReferralData,
  MasterSettings,
  GroupedViewRecord,
  CommissionCalculationContext,
  CommissionType,
  HeadquarterLevel,
  NetworkLevel
} from './types';
import { truncateToTwoDecimals } from './utils';

/**
 * 영업팀 수수료 계산 메인 함수
 */
export async function calculateTeamCommissions(
  teamRecords: GroupedViewRecord[],
  masterId: string,
  context: CommissionCalculationContext,
  batchId: string,
  targetDate: string
): Promise<CommissionData[]> {
  
  const masterSettings = context.masterSettingsCache.get(masterId);
  
  console.log(`[DEBUG] 마스터 설정 상세 분석:`, {
    masterId,
    hasSettings: !!masterSettings,
    rawMasterType: masterSettings?.masterType,
    normalizedMasterType: masterSettings?.masterType?.toLowerCase(),
    hasNetwork: !!masterSettings?.network,
    hasHeadquarter: !!masterSettings?.headquarters,
    headquarterLevels: masterSettings?.headquarters?.levels?.length || 0,
    networkLevels: masterSettings?.network?.levels?.length || 0,
    recordCount: teamRecords.length,
    fullSettings: masterSettings // 전체 설정 출력
  });

  if (!masterSettings) {
    console.warn(`[WARN] 마스터 설정을 찾을 수 없습니다: ${masterId}`);
    return [];
  }

  // 마스터 타입 인식 개선 - 더 관대한 매칭
  const masterType = masterSettings.masterType?.toUpperCase(); // 대문자로 변환

  console.log(`[DEBUG] 마스터 타입 판단:`, {
    masterId,
    originalType: masterSettings.masterType,
    normalizedType: masterType,
    isHeadquarters: masterType === 'HEADQUARTERS' || !!masterSettings.headquarters,
    isNetwork: masterType === 'NETWORK' || masterType === 'BINARY_NETWORK' || !!masterSettings.network
  });

  if (masterType === 'HEADQUARTERS' || masterSettings.headquarters) { 
    console.log(`[INFO] 헤드쿼터 타입으로 처리: ${masterId}`);
    return await calculateHeadquarterCommissions(teamRecords, masterSettings, context, batchId, targetDate);
  } 
  else if (masterType === 'NETWORK' || masterType === 'BINARY_NETWORK' || masterSettings.network) {
    console.log(`[INFO] 네트워크 타입으로 처리: ${masterId}`);
    return await calculateNetworkCommissions(teamRecords, masterSettings, context, batchId, targetDate);
  } 
  else {
    console.warn(`[WARN] 알 수 없는 마스터 타입: ${masterId}`, {
      type: masterSettings.masterType,
      availableKeys: Object.keys(masterSettings),
      hasHeadquarters: !!masterSettings.headquarters,
      hasNetwork: !!masterSettings.network
    });
    return [];
  }
}

/**
 * 네트워크 타입 영업팀 수수료 계산
 */
async function calculateNetworkCommissions(
  teamRecords: GroupedViewRecord[],
  masterSettings: MasterSettings,
  context: CommissionCalculationContext,
  batchId: string,
  targetDate: string
): Promise<CommissionData[]> {
  
  const commissionResults: CommissionData[] = [];
  
  for (const viewRecord of teamRecords) {
    if (!viewRecord.referrerId) continue;

    const referralData = context.referralCache.get(viewRecord.referrerId);
    if (!referralData) continue;

    // 1. 기본 레벨별 수수료 계산
    if (masterSettings.network?.levels) {
      const levelCommissions = calculateNetworkLevelCommissions(
        viewRecord,
        referralData,
        masterSettings.network.levels,
        context,
        batchId,
        targetDate
      );
      commissionResults.push(...levelCommissions);
    }

    // 2. 매니저 보너스 처리
    // if (masterSettings.managerBonus && masterSettings.duplicateDistribution) {
    //   const managerBonuses = calculateNetworkManagerBonus(
    //     viewRecord,
    //     referralData,
    //     masterSettings,
    //     context,
    //     batchId,
    //     targetDate
    //   );
    //   commissionResults.push(...managerBonuses);
    // }

    if (masterSettings.network?.middleManagers && masterSettings.network.middleManagers.length > 0) {
      const middleManagerBonuses = calculateMiddleManagerBonus(
        viewRecord,
        referralData,
        masterSettings,
        context,
        batchId,
        targetDate
      );
      commissionResults.push(...middleManagerBonuses);
    }

  }

  return commissionResults;
}

/**
 * 헤드쿼터 타입 영업팀 수수료 계산
 */
async function calculateHeadquarterCommissions(
  teamRecords: GroupedViewRecord[],
  masterSettings: MasterSettings,
  context: CommissionCalculationContext,
  batchId: string,
  targetDate: string
): Promise<CommissionData[]> {
  
  const commissionResults: CommissionData[] = [];
  
  console.log(`[DEBUG] 헤드쿼터 수수료 계산 상세:`, {
    recordCount: teamRecords.length,
    hasHeadquarterSettings: !!masterSettings.headquarters,
    masterType: masterSettings.masterType,
    headquarterLevels: masterSettings.headquarters?.levels || [],
    levelCount: masterSettings.headquarters?.levels?.length || 0
  });
  
  if (!masterSettings.headquarters) {
    console.error(`[ERROR] 헤드쿼터 설정이 없습니다!`, {
      masterSettings,
      availableKeys: Object.keys(masterSettings)
    });
    return [];
  }

  if (!masterSettings.headquarters.levels || masterSettings.headquarters.levels.length === 0) {
    console.error(`[ERROR] 헤드쿼터 레벨 설정이 없습니다!`, {
      headquarters: masterSettings.headquarters
    });
    return [];
  }
  
  for (const viewRecord of teamRecords) {
    console.log(`[DEBUG] 시청 기록 처리 시작:`, {
      recordId: viewRecord.id,
      uploaderId: viewRecord.uploaderId,
      referrerId: viewRecord.referrerId,
      coinViews: viewRecord.coinViewCount,
      subscriptionViews: viewRecord.subscriptionViewCount
    });

    if (!viewRecord.referrerId) {
      console.log(`[DEBUG] 추천인이 없는 시청 기록 스킵: ${viewRecord.id}`);
      continue;
    }

    const referralData = context.referralCache.get(viewRecord.referrerId);
    if (!referralData) {
      console.log(`[DEBUG] 추천인 데이터가 없는 시청 기록 스킵:`, {
        recordId: viewRecord.id,
        referrerId: viewRecord.referrerId,
        cacheSize: context.referralCache.size,
        availableUsers: Array.from(context.referralCache.keys()).slice(0, 5) // 처음 5개만 출력
      });
      continue;
    }

    console.log(`[DEBUG] 추천인 데이터 확인:`, {
      recordId: viewRecord.id,
      referrerId: viewRecord.referrerId,
      referrerLevel: referralData.level,
      referrerMasterId: referralData.masterId,
      uplineChainLength: referralData.uplineChain.length,
      uplineChain: referralData.uplineChain,
      coinViews: viewRecord.coinViewCount,
      subscriptionViews: viewRecord.subscriptionViewCount
    });

    // 헤드쿼터 구조 수수료 계산
    const headquarterCommissions = calculateHeadquarterStructureCommissions(
      viewRecord,
      referralData,
      masterSettings,
      context,
      batchId,
      targetDate
    );
    
    console.log(`[DEBUG] 개별 시청기록 ${viewRecord.id} 처리 결과: ${headquarterCommissions.length}개 수수료`);
    
    if (headquarterCommissions.length > 0) {
      headquarterCommissions.forEach(comm => {
        console.log(`[DEBUG] 생성된 수수료:`, {
          userId: comm.userId,
          commissionType: comm.commissionType,
          level: comm.level,
          pointByCoin: comm.pointByCoin,
          pointBySubscription: comm.pointBySubscription,
          totalPoints: comm.pointByCoin + comm.pointBySubscription
        });
      });
    }
    
    commissionResults.push(...headquarterCommissions);
  }

  console.log(`[DEBUG] 헤드쿼터 수수료 계산 최종 결과:`, {
    totalCommissions: commissionResults.length,
    directCommissions: commissionResults.filter(c => c.commissionType === 'DIRECT').length,
    indirectCommissions: commissionResults.filter(c => c.commissionType === 'INDIRECT').length,
    commissionsDetail: commissionResults.map(c => ({
      userId: c.userId,
      type: c.commissionType,
      totalPoints: c.pointByCoin + c.pointBySubscription
    }))
  });
  
  return commissionResults;
}

/**
 * 네트워크 레벨별 수수료 계산
 */
function calculateNetworkLevelCommissions(
  viewRecord: GroupedViewRecord,
  referralData: CachedReferralData,
  levels: NetworkLevel[],
  context: CommissionCalculationContext,
  batchId: string,
  targetDate: string
): CommissionData[] {
  
  const commissions: CommissionData[] = [];
  const uplineChain = [referralData.userId, ...referralData.uplineChain];
  const viewCoinAmount = (context.pointSettings as any).viewCoinAmount || 2;

  // for (let i = 0; i < Math.min(levels.length, uplineChain.length); i++) {
  //   const level = levels[i];
  //   const targetUserId = uplineChain[i];

  for (let i = 0; i < Math.min(levels.length, uplineChain.length); i++) {
    const levelConfig = levels[i];
    const targetUserId = uplineChain[i];
    
    // // 포인트 계산 - viewCoinAmount 반영
    // const coinPoints = (viewRecord.coinViewCount * viewCoinAmount) / context.pointSettings.coinPerPoint;
    // const subscriptionPoints = viewRecord.subscriptionViewCount * context.pointSettings.subscriptionPerPoint;
    
    // const pointByCoin = Math.floor(coinPoints * level.commissionRate.coin);
    // const pointBySubscription = Math.floor(subscriptionPoints * level.commissionRate.subscription);

    // 영업팀 네트워크 수수료 계산
    const masterSettings = context.masterSettingsCache.get(viewRecord.masterId!);
    const teamCommissionRate = (masterSettings?.defaultCommissionRate || 10) / 100;
    
    // const coinPoints = viewRecord.coinViewCount * viewCoinAmount * context.pointSettings.coinPerPoint * teamCommissionRate * level.commissionRate.coin;
    // const subscriptionPoints = viewRecord.subscriptionViewCount * context.pointSettings.subscriptionPerPoint * teamCommissionRate * level.commissionRate.subscription;
    
    const coinPoints = viewRecord.coinViewCount * viewCoinAmount * context.pointSettings.coinPerPoint * teamCommissionRate * levelConfig.commissionRate.coin;
    const subscriptionPoints = viewRecord.subscriptionViewCount * context.pointSettings.subscriptionPerPoint * teamCommissionRate * levelConfig.commissionRate.subscription;

    const pointByCoin = truncateToTwoDecimals(coinPoints);
    const pointBySubscription = truncateToTwoDecimals(subscriptionPoints);


    if (pointByCoin > 0 || pointBySubscription > 0) {
      commissions.push({
        id: nanoid(),
        userId: targetUserId,
        masterId: viewRecord.masterId,
        date: targetDate,
        pointByCoin,
        pointBySubscription,
        // commissionType: i === 0 ? 'DIRECT' : 'INDIRECT',
        commissionType: 'NETWORK_LEVEL',
        viewCountCoin: viewRecord.coinViewCount,
        viewCountSubscription: viewRecord.subscriptionViewCount,
        batchId,
        postId: viewRecord.postId,
        level: i + 1,
        referrerId: referralData.userId
      });
    }
  }

  return commissions;
}

// /**
//  * 네트워크 매니저 보너스 계산
//  */
// function calculateNetworkManagerBonus(
//   viewRecord: GroupedViewRecord,
//   referralData: CachedReferralData,
//   masterSettings: MasterSettings,
//   context: CommissionCalculationContext,
//   batchId: string,
//   targetDate: string
// ): CommissionData[] {
  
//   const bonuses: CommissionData[] = [];
  
//   if (!masterSettings.managerBonus || !masterSettings.duplicateDistribution) {
//     return bonuses;
//   }

//   const qualifiedManagers = findNetworkQualifiedManagers(
//     referralData.uplineChain, 
//     context.referralCache
//   );
  
//   if (qualifiedManagers.length === 0) return bonuses;

//   const viewCoinAmount = (context.pointSettings as any).viewCoinAmount || 2;
  
//   // 매니저 보너스 계산
//   const teamCommissionRate = (masterSettings?.defaultCommissionRate || 10) / 100;
//   const coinPoints = viewRecord.coinViewCount * viewCoinAmount * context.pointSettings.coinPerPoint * teamCommissionRate;
//   const subscriptionPoints = viewRecord.subscriptionViewCount * context.pointSettings.subscriptionPerPoint * teamCommissionRate;
  
//   const totalCoinBonus = coinPoints * masterSettings.managerBonus.coin;
//   const totalSubBonus = subscriptionPoints * masterSettings.managerBonus.subscription;
//   const totalBonus = totalCoinBonus + totalSubBonus;

//   if (totalBonus === 0) return bonuses;

//   // 중복 매니저 분배
//   const distributions = distributeDuplicateManagerBonus(
//     qualifiedManagers,
//     totalBonus,
//     masterSettings.duplicateDistribution
//   );

//   distributions.forEach(dist => {
//     const coinRatio = totalBonus > 0 ? totalCoinBonus / totalBonus : 0;
//     const distributedCoinBonus = truncateToTwoDecimals(dist.bonus * coinRatio);
//     const distributedSubBonus = dist.bonus - distributedCoinBonus;

//     bonuses.push({
//       id: nanoid(),
//       userId: dist.userId,
//       masterId: viewRecord.masterId,
//       date: targetDate,
//       pointByCoin: distributedCoinBonus,
//       pointBySubscription: distributedSubBonus,
//       commissionType: 'INDIRECT',
//       viewCountCoin: viewRecord.coinViewCount,
//       viewCountSubscription: viewRecord.subscriptionViewCount,
//       batchId,
//       postId: viewRecord.postId,
//       managerLevel: dist.level,
//       distributionRatio: dist.ratio
//     });
//   });

//   return bonuses;
// }

/**
 * 중간관리자 보너스 계산 (레벨 1000번대만 대상)
 */
function calculateMiddleManagerBonus(
  viewRecord: GroupedViewRecord,
  referralData: CachedReferralData,
  masterSettings: MasterSettings,
  context: CommissionCalculationContext,
  batchId: string,
  targetDate: string
): CommissionData[] {
  
  const bonuses: CommissionData[] = [];
  
  if (!masterSettings.network?.middleManagers || masterSettings.network.middleManagers.length === 0) {
    return bonuses;
  }

  const viewCoinAmount = (context.pointSettings as any).viewCoinAmount || 2;
  const teamCommissionRate = (masterSettings?.defaultCommissionRate || 10) / 100;
  
  // 상위라인에서 중간관리자(level >= 1000) 찾기
  const uplineChain = [referralData.userId, ...referralData.uplineChain];
  const qualifiedManagers: Array<{userId: string; level: number; managerConfig: any}> = [];
  
  for (const uplineUserId of uplineChain) {
    const uplineData = context.referralCache.get(uplineUserId);
    if (!uplineData || uplineData.level < 1000) continue;
    
    // 중간관리자 설정 찾기
    const managerConfig = masterSettings.network.middleManagers.find(
      m => m.level === uplineData.level && m.enabled
    );
    
    if (managerConfig) {
      // 조건 체크 (enabled인 조건만 검증)
      let meetsConditions = true;
      
      if (managerConfig.conditions?.viewCount) {
        const managerViews = (uplineData as any).totalViews || 0;
        if (managerViews < managerConfig.thresholds.viewCount) {
          meetsConditions = false;
        }
      }
      
      if (managerConfig.conditions?.memberCount) {
        const memberCount = uplineData.downlineUsers?.length || 0;
        if (memberCount < managerConfig.thresholds.memberCount) {
          meetsConditions = false;
        }
      }
      
      if (meetsConditions) {
        qualifiedManagers.push({
          userId: uplineUserId,
          level: uplineData.level,
          managerConfig
        });
      }
    }
  }
  
  if (qualifiedManagers.length === 0) return bonuses;
  
  // 레벨별로 그룹화
  const managersByLevel = new Map<number, Array<{userId: string; managerConfig: any}>>();
  
  qualifiedManagers.forEach(manager => {
    if (!managersByLevel.has(manager.level)) {
      managersByLevel.set(manager.level, []);
    }
    managersByLevel.get(manager.level)!.push({
      userId: manager.userId,
      managerConfig: manager.managerConfig
    });
  });
  
  // 레벨별로 보너스 지급
  managersByLevel.forEach((managers, level) => {
    if (managers.length === 0) return;
    
    const managerConfig = managers[0].managerConfig;
    const commissionRate = managerConfig.commissionRate / 100;
    
    // 총 보너스 계산
    const totalCoinBonus = viewRecord.coinViewCount * viewCoinAmount * context.pointSettings.coinPerPoint * teamCommissionRate * commissionRate;
    const totalSubBonus = viewRecord.subscriptionViewCount * context.pointSettings.subscriptionPerPoint * teamCommissionRate * commissionRate;
    
    // duplicateDistribution 파싱
    let distributionRatios: number[] = [];
    if (managerConfig.duplicateDistribution && typeof managerConfig.duplicateDistribution === 'string') {
      try {
        distributionRatios = managerConfig.duplicateDistribution
          .split(',')
          .map((s: string) => parseFloat(s.trim()))
          .filter((n: number) => !isNaN(n));
      } catch (e) {
        console.error('duplicateDistribution 파싱 실패:', e);
      }
    }
    
    // 분배 비율이 없으면 균등 분배
    if (distributionRatios.length === 0) {
      distributionRatios = Array(managers.length).fill(100 / managers.length);
    }
    
    // 매니저 수와 ratio 수 비교하여 분배
    const actualManagerCount = managers.length;
    const ratioCount = distributionRatios.length;
    
    if (actualManagerCount <= ratioCount) {
      // 매니저가 ratio보다 적거나 같은 경우
      let totalAssignedRatio = 0;
      
      for (let i = 0; i < actualManagerCount; i++) {
        const ratio = distributionRatios[i];
        totalAssignedRatio += ratio;
        
        const coinBonus = truncateToTwoDecimals(totalCoinBonus * ratio / 100);
        const subBonus = truncateToTwoDecimals(totalSubBonus * ratio / 100);
        
        if (coinBonus > 0 || subBonus > 0) {
          bonuses.push({
            id: nanoid(),
            userId: managers[i].userId,
            masterId: viewRecord.masterId,
            date: targetDate,
            pointByCoin: coinBonus,
            pointBySubscription: subBonus,
            commissionType: 'MIDDLE_MANAGER',
            viewCountCoin: viewRecord.coinViewCount,
            viewCountSubscription: viewRecord.subscriptionViewCount,
            batchId,
            postId: viewRecord.postId,
            managerLevel: level,
            distributionRatio: ratio
          });
        }
      }
      
      // 남은 비율은 첫 번째 매니저에게 추가
      if (totalAssignedRatio < 100 && actualManagerCount > 0) {
        const remainingRatio = 100 - totalAssignedRatio;
        const additionalCoinBonus = truncateToTwoDecimals(totalCoinBonus * remainingRatio / 100);
        const additionalSubBonus = truncateToTwoDecimals(totalSubBonus * remainingRatio / 100);
        
        if (additionalCoinBonus > 0 || additionalSubBonus > 0) {
          // 첫 번째 매니저의 기존 보너스 찾아서 추가
          const firstManagerBonus = bonuses.find(b => b.userId === managers[0].userId && b.managerLevel === level);
          if (firstManagerBonus) {
            firstManagerBonus.pointByCoin += additionalCoinBonus;
            firstManagerBonus.pointBySubscription += additionalSubBonus;
            firstManagerBonus.distributionRatio = (firstManagerBonus.distributionRatio || 0) + remainingRatio;
          }
        }
      }
      
    } else {
      // 매니저가 ratio보다 많은 경우 - ratio 개수만큼만 지급
      for (let i = 0; i < ratioCount; i++) {
        const ratio = distributionRatios[i];
        
        const coinBonus = truncateToTwoDecimals(totalCoinBonus * ratio / 100);
        const subBonus = truncateToTwoDecimals(totalSubBonus * ratio / 100);
        
        if (coinBonus > 0 || subBonus > 0) {
          bonuses.push({
            id: nanoid(),
            userId: managers[i].userId,
            masterId: viewRecord.masterId,
            date: targetDate,
            pointByCoin: coinBonus,
            pointBySubscription: subBonus,
            commissionType: 'MIDDLE_MANAGER',
            viewCountCoin: viewRecord.coinViewCount,
            viewCountSubscription: viewRecord.subscriptionViewCount,
            batchId,
            postId: viewRecord.postId,
            managerLevel: level,
            distributionRatio: ratio
          });
        }
      }
    }
  });
  
  return bonuses;
}

/**
 * 헤드쿼터 구조 수수료 계산
 */
function calculateHeadquarterStructureCommissions(
  viewRecord: GroupedViewRecord,
  referralData: CachedReferralData,
  masterSettings: MasterSettings,
  context: CommissionCalculationContext,
  batchId: string,
  targetDate: string
): CommissionData[] {
  
  const commissions: CommissionData[] = [];
  
  const hq = masterSettings.headquarters;
  if (!hq) {
    console.error(`[ERROR] 헤드쿼터 설정이 없습니다!`);
    return commissions;
  }

  console.log(`[DEBUG] 헤드쿼터 구조 수수료 계산:`, {
    recordId: viewRecord.id,
    referrerId: referralData.userId,
    referrerLevel: referralData.level,
    availableLevels: hq.levels.map(l => ({ level: l.level, rate: l.commissionRate })),
    uplineChain: referralData.uplineChain
  });

  // 직접 추천인에게 수수료 지급
  console.log(`[DEBUG] 직접 수수료 계산 시작`);
  const directCommission = calculateDirectHQCommission(
    viewRecord, 
    referralData, 
    hq, 
    context, 
    batchId, 
    targetDate
  );
  
  if (directCommission) {
    console.log(`[DEBUG] 직접 수수료 생성됨:`, {
      userId: directCommission.userId,
      level: directCommission.level,
      coinPoints: directCommission.pointByCoin,
      subPoints: directCommission.pointBySubscription
    });
    commissions.push(directCommission);
  } else {
    console.log(`[DEBUG] 직접 수수료가 생성되지 않음`);
  }

  // 상위라인 처리
  console.log(`[DEBUG] 상위라인 수수료 계산 시작`);
  const uplineCommissions = calculateUplineHQCommissions(
    viewRecord,
    referralData,
    hq,
    context,
    batchId,
    targetDate
  );
  
  console.log(`[DEBUG] 상위라인 수수료 생성됨: ${uplineCommissions.length}개`);
  commissions.push(...uplineCommissions);
  
  return commissions;
}

// 🆕 새로운 함수: 직접 추천인 수수료 계산
function calculateDirectHQCommission(
  viewRecord: GroupedViewRecord,
  referralData: CachedReferralData,
  hq: { levels: HeadquarterLevel[] },
  context: CommissionCalculationContext,
  batchId: string,
  targetDate: string
): CommissionData | null {
  
  console.log(`[DEBUG] 직접 수수료 계산 상세:`, {
    userId: referralData.userId,
    userLevel: referralData.level,
    availableLevels: hq.levels.map(l => ({ level: l.level, rate: l.commissionRate }))
  });

  // 사용자 레벨에 맞는 설정 찾기
  const levelConfig = hq.levels.find(l => l.level === referralData.level);
  if (!levelConfig) {
    console.log(`[DEBUG] 레벨 ${referralData.level}에 해당하는 설정을 찾을 수 없음`, {
      userLevel: referralData.level,
      availableLevels: hq.levels.map(l => l.level)
    });
    return null;
  }
  
  const commissionRate = levelConfig.commissionRate / 100;
  const viewCoinAmount = (context.pointSettings as any).viewCoinAmount || 2;
  
  console.log(`[DEBUG] 직접 수수료 계산 파라미터:`, {
    userId: referralData.userId,
    level: referralData.level,
    commissionRate,
    rawCommissionRate: levelConfig.commissionRate,
    viewCoinAmount,
    coinViews: viewRecord.coinViewCount,
    subscriptionViews: viewRecord.subscriptionViewCount,
    coinPerPoint: context.pointSettings.coinPerPoint,
    subscriptionPerPoint: context.pointSettings.subscriptionPerPoint
  });
  
  // 헤드쿼터 직접 수수료 계산
  const masterSettings = context.masterSettingsCache.get(viewRecord.masterId!);
  const teamCommissionRate = (masterSettings?.defaultCommissionRate || 10) / 100;
  
  const coinPoints = viewRecord.coinViewCount * viewCoinAmount * context.pointSettings.coinPerPoint * teamCommissionRate * commissionRate;
  const subscriptionPoints = viewRecord.subscriptionViewCount * context.pointSettings.subscriptionPerPoint * teamCommissionRate * commissionRate;

  const pointByCoin = truncateToTwoDecimals(coinPoints);
  const pointBySubscription = truncateToTwoDecimals(subscriptionPoints);

  console.log(`[DEBUG] 직접 수수료 계산 결과:`, {
    userId: referralData.userId,
    coinPoints,
    subscriptionPoints,
    pointByCoin,
    pointBySubscription,
    total: pointByCoin + pointBySubscription
  });

  if (pointByCoin === 0 && pointBySubscription === 0) {
    console.log(`[DEBUG] 계산된 포인트가 0이므로 수수료 생성하지 않음`);
    return null;
  }

  return {
    id: nanoid(),
    userId: referralData.userId,
    masterId: viewRecord.masterId,
    date: targetDate,
    pointByCoin,
    pointBySubscription,
    commissionType: 'DIRECT',
    viewCountCoin: viewRecord.coinViewCount,
    viewCountSubscription: viewRecord.subscriptionViewCount,
    batchId,
    postId: viewRecord.postId,
    level: referralData.level,
    referrerId: viewRecord.referrerId ?? undefined
  };
}

/**
 * 상위라인 수수료 계산 (디버깅 강화)
 */
function calculateUplineHQCommissions(
  viewRecord: GroupedViewRecord,
  referralData: CachedReferralData,
  hq: { levels: HeadquarterLevel[] },
  context: CommissionCalculationContext,
  batchId: string,
  targetDate: string
): CommissionData[] {
  
  const commissions: CommissionData[] = [];
  const viewCoinAmount = (context.pointSettings as any).viewCoinAmount || 2;
  
  console.log(`[DEBUG] 상위라인 수수료 계산 시작:`, {
    uplineCount: referralData.uplineChain.length,
    uplineChain: referralData.uplineChain
  });
  
  referralData.uplineChain.forEach((uplineUserId, index) => {
    console.log(`[DEBUG] 상위라인 ${index + 1} 처리: ${uplineUserId}`);
    
    const uplineData = context.referralCache.get(uplineUserId);
    if (!uplineData) {
      console.log(`[DEBUG] 상위라인 ${uplineUserId} 데이터 없음`);
      return;
    }
    
    console.log(`[DEBUG] 상위라인 ${uplineUserId} 정보:`, {
      level: uplineData.level,
      masterId: uplineData.masterId
    });
    
    const levelConfig = hq.levels.find(l => l.level === uplineData.level);
    if (!levelConfig) {
      console.log(`[DEBUG] 상위라인 ${uplineUserId} 레벨 ${uplineData.level} 설정 없음`);
      return;
    }
    
    const commissionRate = levelConfig.commissionRate / 100;

    // 헤드쿼터 상위라인 수수료 계산
    const masterSettings = context.masterSettingsCache.get(viewRecord.masterId!);
    const teamCommissionRate = (masterSettings?.defaultCommissionRate || 10) / 100;
    
    const coinPoints = viewRecord.coinViewCount * viewCoinAmount * context.pointSettings.coinPerPoint * teamCommissionRate * commissionRate;
    const subscriptionPoints = viewRecord.subscriptionViewCount * context.pointSettings.subscriptionPerPoint * teamCommissionRate * commissionRate;
    
    const pointByCoin = truncateToTwoDecimals(coinPoints);
    const pointBySubscription = truncateToTwoDecimals(subscriptionPoints);

    console.log(`[DEBUG] 상위라인 ${uplineUserId} 수수료 계산:`, {
      level: uplineData.level,
      commissionRate,
      pointByCoin,
      pointBySubscription,
      total: pointByCoin + pointBySubscription
    });

    if (pointByCoin > 0 || pointBySubscription > 0) {
      const commission = {
        id: nanoid(),
        userId: uplineUserId,
        masterId: viewRecord.masterId,
        date: targetDate,
        pointByCoin,
        pointBySubscription,
        commissionType: 'INDIRECT' as const,
        viewCountCoin: viewRecord.coinViewCount,
        viewCountSubscription: viewRecord.subscriptionViewCount,
        batchId,
        postId: viewRecord.postId,
        level: uplineData.level,
        referrerId: viewRecord.referrerId ?? undefined
      };
      
      console.log(`[DEBUG] 상위라인 수수료 생성: ${uplineUserId} -> ${pointByCoin + pointBySubscription} 포인트`);
      commissions.push(commission);
    }
  });
  
  console.log(`[DEBUG] 상위라인 수수료 계산 완료: ${commissions.length}개`);
  return commissions;
}

// /**
//  * 네트워크에서 매니저 자격 확인
//  */
// function findNetworkQualifiedManagers(
//   uplineChain: string[],
//   referralCache: Map<string, CachedReferralData>
// ): Array<{ userId: string; level: number }> {
  
//   const managers: Array<{ userId: string; level: number }> = [];
  
//   uplineChain.forEach(userId => {
//     const referralData = referralCache.get(userId);
//     if (referralData && referralData.level >= 3) { // 매니저 레벨 기준
//       managers.push({ userId, level: referralData.level });
//     }
//   });

//   return managers;
// }

// /**
//  * 중복 매니저 분배 로직
//  */
// function distributeDuplicateManagerBonus(
//   qualifiedManagers: Array<{ userId: string; level: number }>,
//   totalBonus: number,
//   distributionRatios: number[]
// ): Array<{ userId: string; bonus: number; ratio: number; level: number }> {
  
//   const results: Array<{ userId: string; bonus: number; ratio: number; level: number }> = [];
//   const actualManagerCount = qualifiedManagers.length;
//   const configuredRatioCount = distributionRatios.length;
  
//   if (actualManagerCount <= configuredRatioCount) {
//     // 설정된 비율보다 매니저가 적거나 같은 경우
//     let totalAssignedRatio = 0;
    
//     for (let i = 0; i < actualManagerCount; i++) {
//       const ratio = distributionRatios[i];
//       totalAssignedRatio += ratio;
      
//       results.push({
//         userId: qualifiedManagers[i].userId,
//         bonus: truncateToTwoDecimals(totalBonus * ratio / 100),
//         ratio: ratio,
//         level: qualifiedManagers[i].level
//       });
//     }
    
//     // 남은 비율이 있다면 첫 번째 매니저에게 추가 지급
//     if (totalAssignedRatio < 100 && actualManagerCount > 0) {
//       const remainingRatio = 100 - totalAssignedRatio;
//       const remainingBonus = truncateToTwoDecimals(totalBonus * remainingRatio / 100);
//       results[0].bonus += remainingBonus;
//       results[0].ratio += remainingRatio;
//     }
    
//   } else {
//     // 설정된 비율보다 매니저가 많은 경우 - 설정된 수만큼만 지급
//     for (let i = 0; i < configuredRatioCount; i++) {
//       const ratio = distributionRatios[i];
      
//       results.push({
//         userId: qualifiedManagers[i].userId,
//         bonus: totalBonus * ratio / 100,
//         ratio: ratio,
//         level: qualifiedManagers[i].level
//       });
//     }
//   }
  
//   return results;
// }