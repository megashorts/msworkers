// src/dailywork/workers/commission/creator-processor.ts

import { nanoid } from 'nanoid';
import {
  CommissionData,
  GroupedViewRecord,
  CommissionCalculationContext
} from './types';
import { truncateToTwoDecimals } from './utils';

/**
 * 모든 크리에이터 수수료 계산 - 포스트별로 처리 (효율성 개선됨)
 */
export async function calculateCreatorCommissions(
  viewRecords: GroupedViewRecord[],
  context: CommissionCalculationContext,
  batchId: string,
  targetDate: string
): Promise<CommissionData[]> {
  
  const commissionResults: CommissionData[] = [];
  
  console.log(`[DEBUG] 크리에이터 수수료 계산 시작: ${viewRecords.length}개 시청 기록`);
  
  // 포스트별로 그룹화 - Map 사용으로 O(n) 시간복잡도 보장
  const postGroups = new Map<string, GroupedViewRecord[]>();
  
  viewRecords.forEach(record => {
    if (!postGroups.has(record.postId)) {
      postGroups.set(record.postId, []);
    }
    postGroups.get(record.postId)!.push(record);
  });
  
  console.log(`[DEBUG] 포스트별 그룹화 완료: ${postGroups.size}개 포스트`);
  
  // 배치 처리로 메모리 효율성 개선
  const POST_BATCH_SIZE = 50; // 한 번에 50개 포스트씩 처리
  const postEntries = Array.from(postGroups.entries());
  
  for (let i = 0; i < postEntries.length; i += POST_BATCH_SIZE) {
    const batch = postEntries.slice(i, i + POST_BATCH_SIZE);
    console.log(`[DEBUG] 포스트 배치 처리: ${i + 1}~${Math.min(i + POST_BATCH_SIZE, postEntries.length)}/${postEntries.length}`);
    
    // 배치 내 각 포스트별로 수수료 계산
    for (const [postId, records] of batch) {
      console.log(`[DEBUG] 처리중: postId=${postId}, records=${records.length}`);

      // 포스트 내 모든 시청 기록 합계 - reduce 사용으로 효율적 집계
      const totalCoinViews = records.reduce((sum, r) => sum + r.coinViewCount, 0);
      const totalSubscriptionViews = records.reduce((sum, r) => sum + r.subscriptionViewCount, 0);
      console.log(`[DEBUG] 합계: coinViews=${totalCoinViews}, subViews=${totalSubscriptionViews}`);
      
      if (totalCoinViews === 0 && totalSubscriptionViews === 0) continue;
      
      // 업로더 중복 검증 - Set 사용으로 O(1) 중복 확인
      const uploaderIds = [...new Set(records.map(r => r.uploaderId))];
      console.log(`[DEBUG] 업로더 확인: ${uploaderIds}`);
      if (uploaderIds.length !== 1) {
        console.error(`[ERROR] 포스트 ${postId}에 여러 업로더: ${uploaderIds}`);
        continue;
      }
      
      const uploaderId = uploaderIds[0];
      
      // 포스트별 크리에이터 수수료 계산
      const commission = calculatePostCommission(
        uploaderId,
        postId,
        totalCoinViews,
        totalSubscriptionViews,
        context,
        batchId,
        targetDate
      );
      
      if (commission) {
        commissionResults.push(commission);
        console.log(`[DEBUG] 포스트 ${postId} 수수료: ${commission.pointByCoin + commission.pointBySubscription}pt`);
      }
    }
  }
  
  console.log(`[DEBUG] 크리에이터 수수료 계산 완료: ${commissionResults.length}개 수수료 생성`);
  
  return commissionResults;
}

/**
 * 개별 포스트 수수료 계산 (메모리 효율성 개선)
 */
function calculatePostCommission(
  uploaderId: string,
  postId: string,
  totalCoinViews: number,
  totalSubscriptionViews: number,
  context: CommissionCalculationContext,
  batchId: string,
  targetDate: string
): CommissionData | null {
  
  const improvedContext = context as any;
  const uploaderRole = improvedContext.uploaderRoles?.get(uploaderId);
  const qualification = uploaderRole ? improvedContext.uploaderQualifications?.get(uploaderRole) : null;
  
  const shareRatio = qualification?.shareRatio || 10;
  const viewCoinAmount = context.pointSettings.viewCoinAmount || 2;
  const coinPerPoint = context.pointSettings.coinPerPoint || 120;
  const subscriptionPerPoint = context.pointSettings.subscriptionPerPoint;
  
  // 크리에이터 수수료 계산 공식
  const coinPoints = totalCoinViews * viewCoinAmount * coinPerPoint * (shareRatio / 100);
  const subscriptionPoints = totalSubscriptionViews * subscriptionPerPoint * (shareRatio / 100);
  
  const pointByCoin = truncateToTwoDecimals(coinPoints);
  const pointBySubscription = truncateToTwoDecimals(subscriptionPoints);
  
  if (pointByCoin === 0 && pointBySubscription === 0) return null;
  
  return {
    id: nanoid(),
    userId: uploaderId,
    masterId: null,
    date: targetDate,
    pointByCoin,
    pointBySubscription,
    commissionType: 'CREATOR',
    viewCountCoin: totalCoinViews,
    viewCountSubscription: totalSubscriptionViews,
    batchId,
    postId, // 포스트 ID 설정
    creatorRate: {
      coin: shareRatio / 100,
      subscription: shareRatio / 100
    }
  };
}