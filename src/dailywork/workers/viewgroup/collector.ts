// src/dailywork/workers/viewgroup/collector.ts

import { createClient } from '@supabase/supabase-js';
import { Env, VideoViewQueryResult } from '../../shared/types';
import { saveLogDirectly } from '../../shared/log-client';
import { drizzle } from 'drizzle-orm/d1';
import { eq, sql } from 'drizzle-orm';
import { groupedViewsTable, NewGroupedView } from '../../shared/schema';
import { nanoid } from 'nanoid';

// 개발용 초기값 설정
// 한번에 가져오는 쿼리 데이터 수 (개발: 4, 프로덕션: 2000)
const QUERY_BATCH_SIZE = 4;
// 한번에 벌크 쓰기하는 데이터 수 (개발: 2, 프로덕션: 500)
const BULK_WRITE_SIZE = 2;

// 시청 기록 그룹화 인터페이스 - 그룹화된 시청 기록 정보
interface GroupedView {
  uploaderId: string;           // 업로더 ID
  postId: string;               // 포스트 ID
  masterId: string | null;      // 팀마스터 ID
  referrerId: string | null;    // 추천인 ID
  coinViewCount: number;        // 코인 시청 횟수
  subscriptionViewCount: number; // 구독 시청 횟수
}

/**
 * 시청 기록 그룹화 수집 함수 - 시청 기록을 그룹화하여 처리하는 함수
 * @param date 처리할 날짜
 * @param env 환경 변수
 * @param lastId 마지막으로 처리한 ID (페이지네이션용)
 * @returns 처리 결과
 */
export async function collectGroupedViews(date: string, env: Env, lastId?: string) {
  // ✅ 1. 워커 실행 고유 ID 생성 (각 워커 실행을 구분하기 위함)
  const executionId = nanoid(8); // 8자리 고유 ID
  
  // ✅ 2. 워커 실행 시작 시간과 기본 정보 로그
  const startTime = Date.now();
  const startDateTime = new Date().toISOString();
  
  console.log(`[${executionId}] 워커 collector 실행 - ${date}, 시작ID: ${lastId || '처음부터'}`);
  
  // ✅ 3. 워커 실행 시작 로그 저장
  // await saveLogDirectly('system', `[${executionId}] 워커 collector - ${date}, 시작ID: ${lastId || '처음부터'}`, {
  //   executionId,           // 워커 실행 고유 ID
  //   date,                  // 처리 날짜
  //   startId: lastId || null, // 시작 ID (null이면 첫 번째 배치)
  //   startTime: startDateTime, // 시작 시간
  //   batchSize: QUERY_BATCH_SIZE, // 배치 크기
  //   bulkWriteSize: BULK_WRITE_SIZE // 벌크 쓰기 크기
  // }, env, '/api/viewgroup/worker-start');

  // D1 데이터베이스 클라이언트 초기화
  const db = drizzle(env.DB);
  
  try {
    if (!lastId) {
      await db.delete(groupedViewsTable).where(eq(groupedViewsTable.date, date));
      console.log(`[${executionId}] fresh start: 기존 ${date} grouped_views 삭제 완료`);
    }

    // 한국 시간 기준으로 날짜 범위 설정 (해당 날짜의 00:00:00부터 23:59:59까지)
    // UTC+9 시간대 고려
    const startDate = new Date(date);
    startDate.setUTCHours(-9, 0, 0, 0); // 한국 시간 00:00:00 (UTC로는 전날 15:00:00)
    
    const endDate = new Date(date);
    endDate.setUTCHours(14, 59, 59, 999); // 한국 시간 23:59:59 (UTC로는 14:59:59)
    
    console.log(`원본조회 범위: ${startDate.toISOString()} ~ ${endDate.toISOString()}`);
    
    // Supabase 클라이언트 초기화
    const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
    
    // 비디오 조회 데이터 가져오기
    // console.log('Supabase 쿼리 시작: 비디오 조회 데이터 가져오기');

    // ✅ 4. 데이터 조회 시작 로그
    // console.log(`[${executionId}] Supabase 데이터 조회 시작`);
    const queryStartTime = Date.now();
    
    // 쿼리 빌더 초기화
    let query = supabase
      .from('video_views')
      .select(`
        id,
        userId,
        videoId,
        accessMethod,
        referredBy,
        teamMaster,
        uploaderId,
        postId,
        createdAt
      `)
      .gte('createdAt', startDate.toISOString())
      .lte('createdAt', endDate.toISOString())
      .order('id', { ascending: true }) // ID 기준 오름차순 정렬 (UUID v7은 시간순)
      .limit(QUERY_BATCH_SIZE); // 한번에 가져올 데이터 수 제한
    
    // 마지막 ID가 있으면 해당 ID 이후의 데이터만 가져오기
    if (lastId) {
      query = query.gt('id', lastId);
    }
    
    // 쿼리 실행
    const { data, error: viewsError } = await query;
    
    // 타입 단언을 사용하여 명시적으로 타입 지정
    const videoViews = data as unknown as VideoViewQueryResult[];
    
    if (viewsError) {
      throw new Error(`Supabase 쿼리 오류: ${viewsError.message}`);
    }
    
    // console.log(`DB 쿼리 성공: ${videoViews.length}개의 비디오 조회 데이터 가져옴`);

    // ✅ 5. 데이터 조회 완료 로그
    const queryEndTime = Date.now();
    const queryExecutionTime = queryEndTime - queryStartTime;
    
    console.log(`[${executionId}] 데이터 조회 완료: ${videoViews.length}개 (${queryExecutionTime}ms)`);
    
    // 시청 기록이 없을 경우 이후 작업을 하지 않고 로그만 남기고 종료
    if (videoViews.length === 0) {

      const endTime = Date.now();
      const totalExecutionTime = endTime - startTime;

      // 마지막 ID가 있으면 모든 데이터를 처리한 것으로 간주
      if (lastId) {
        // ✅ 6. 모든 데이터 처리 완료 로그
        console.log(`[${executionId}] 모든 데이터 처리 완료 (${totalExecutionTime}ms)`);
        
        await saveLogDirectly('system', '시청기록 그룹화 colloetor 완료 - 모든 데이터 처리됨', {
          executionId,
          date,
          status: 'all_completed',
          totalRecordsProcessed: 0,
          executionTimeMs: totalExecutionTime,
          endTime: new Date().toISOString()
        }, env, '/api/viewgroup/worker-complete');
        
        return {
          date,
          status: 'success',
          message: '모든 시청 기록 처리 완료',
          executionTime: totalExecutionTime,
          executionId
        };
      }
      
      // ✅ 7. 데이터 없음 로그
      console.log(`[${executionId}] 처리할 데이터 없음 (${totalExecutionTime}ms)`);
      
      await saveLogDirectly('system', '시청기록 그룹화 colloetor 완료 - 데이터 없음', {
        executionId,
        date,
        status: 'no_data',
        executionTimeMs: totalExecutionTime,
        endTime: new Date().toISOString()
      }, env, '/api/viewgroup/worker-no-data');
      
      // 시청 기록이 없음을 나타내는 결과 반환
      return {
        date,
        status: 'no_data',
        message: '시청 기록이 없어 처리를 종료합니다.'
      };
    }
    
    const firstId = videoViews[0].id;
    // 마지막 ID 저장 (다음 배치 처리용)
    const lastProcessedId = videoViews[videoViews.length - 1].id;
    
    console.log(`[${executionId}] 배치 처리 - 첫ID: ${firstId}, 마지막ID: ${lastProcessedId}`);
    
    // await saveLogDirectly('system', '시청기록 배치 처리 시작', {
    //   executionId,
    //   date,
    //   batchInfo: {
    //     recordCount: videoViews.length,
    //     firstId: firstId,
    //     lastId: lastProcessedId,
    //     queryTimeMs: queryExecutionTime
    //   }
    // }, env, '/api/viewgroup/batch-start');
    
    // ✅ 9. 그룹화 처리 시작 로그
    // console.log(`[${executionId}] 시청기록 그룹화 시작`);
    const groupingStartTime = Date.now();

    // 시청 기록 그룹화 - "업로더ID-포스트ID-팀마스터ID-추천인ID"로 그룹화
    const groupedViewsMap = new Map<string, GroupedView>();
    
    // 각 시청 기록을 그룹화
    videoViews.forEach(view => {
      // 그룹화 키 생성: "업로더ID-포스트ID-팀마스터ID-추천인ID"
      const groupKey = `${view.uploaderId}-${view.postId}-${view.teamMaster || 'none'}-${view.referredBy || 'none'}`;
      
      // 기존 그룹이 있는지 확인
      let group = groupedViewsMap.get(groupKey);
      
      // 기존 그룹이 없으면 새로 생성
      if (!group) {
        group = {
          uploaderId: view.uploaderId,
          postId: view.postId,
          masterId: view.teamMaster || null,
          referrerId: view.referredBy || null,
          coinViewCount: 0,
          subscriptionViewCount: 0
        };
        groupedViewsMap.set(groupKey, group);
      }
      
      // 접근 방법에 따라 카운트 증가
      if (view.accessMethod === 'COIN') {
        group.coinViewCount++;
      } else if (view.accessMethod === 'SUBSCRIPTION') {
        group.subscriptionViewCount++;
      }
    });
    
    // 그룹화된 시청 기록을 배열로 변환
    const groupedViews = Array.from(groupedViewsMap.values());
    
    const groupingEndTime = Date.now();
    const groupingExecutionTime = groupingEndTime - groupingStartTime;
    
    // ✅ 10. 그룹화 완료 로그
    console.log(`[${executionId}] 그룹화 완료: ${videoViews.length}개 → ${groupedViews.length}개 그룹 (${groupingExecutionTime}ms)`);
    
    // D1 데이터베이스에 그룹화된 시청 기록 저장
    try {
      // ✅ 11. D1 저장 시작 로그
      // console.log(`[${executionId}] D1 데이터베이스 저장 시작`);
      const dbSaveStartTime = Date.now();
      
      const d1Views: NewGroupedView[] = groupedViews.map((group) => ({
        id: buildGroupedViewId(date, group),
        date: date,
        uploaderId: group.uploaderId,
        postId: group.postId,
        masterId: group.masterId,
        referrerId: group.referrerId,
        coinViewCount: group.coinViewCount,
        subscriptionViewCount: group.subscriptionViewCount,
        // createdAt: new Date().toISOSQL()
        createdAt: new Date().toISOString()
      }));

      // 그룹화된 시청 기록을 D1 형식으로 변환
      // const d1Views: NewGroupedView[] = groupedViews.map((group, index) => ({
      //   // 고유 식별자: 날짜-일련번호 형식 (예: 2025-04-03-0001)
      //   // id: `${date}-${String(index + 1).padStart(4, '0')}`,
      //   // id: `${date}-`+ nanoid(),
      //   id: uuidv7(),
      //   date: date,
      //   uploaderId: group.uploaderId,
      //   postId: group.postId,
      //   masterId: group.masterId,
      //   referrerId: group.referrerId,
      //   coinViewCount: group.coinViewCount,
      //   subscriptionViewCount: group.subscriptionViewCount,
      //   createdAt: new Date().toISOString()
      // }));
      
      // 벌크 쓰기를 위해 배열을 청크로 분할
      const chunks = [];
      for (let i = 0; i < d1Views.length; i += BULK_WRITE_SIZE) {
        chunks.push(d1Views.slice(i, i + BULK_WRITE_SIZE));
      }
      
      // console.log(`[${executionId}] ${chunks.length}개 청크로 분할하여 저장 시작`);
      
      let successfulChunks = 0;
      let failedChunks = 0;

      // 각 청크를 순차적으로 처리
      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        
        // 청크 처리 시작 시간 기록
        const chunkStartTime = Date.now();
        
        // console.log(`[${executionId}] 청크 ${i + 1}/${chunks.length} 처리 시작 (${chunk.length}개 레코드)`);

        // 최대 재시도 횟수
        const MAX_RETRIES = 3;
        let retryCount = 0;
        let success = false;
        let lastError;
        
        // 재시도 로직
        while (retryCount < MAX_RETRIES && !success) {
          try {
            // 배치 삽입 (한 번에 여러 레코드 삽입)
            await db.insert(groupedViewsTable)
              .values(chunk)
              .onConflictDoUpdate({
                target: groupedViewsTable.id,
                set: {
                  coinViewCount: sql`${groupedViewsTable.coinViewCount} + excluded.coin_view_count`,
                  subscriptionViewCount: sql`${groupedViewsTable.subscriptionViewCount} + excluded.subscription_view_count`,
                  createdAt: sql`excluded.created_at`
                }
              });
            success = true;
            successfulChunks++;
            
            // 청크 처리 완료 시간 기록
            const chunkEndTime = Date.now();
            const chunkExecutionTime = chunkEndTime - chunkStartTime;
            
            // console.log(`[${executionId}] 청크 ${i + 1}/${chunks.length} 저장 완료 (${chunkExecutionTime}ms, 재시도: ${retryCount}회)`);
            
            // ✅ 12. 청크별 상세 로그 (필요시에만)
            if (retryCount > 0 || chunkExecutionTime > 5000) { // 재시도가 있었거나 5초 이상 걸린 경우만
              await saveLogDirectly('system', '재시도 청크 처리 완료', {
                executionId,
                date,
                chunkIndex: i + 1,
                chunkSize: chunk.length,
                totalChunks: chunks.length,
                executionTimeMs: chunkExecutionTime,
                retries: retryCount
              }, env, '/api/viewgroup/chunk-complete');
            }
          } catch (error) {
            lastError = error;
            retryCount++;
            
            console.error(`청크 ${i + 1}/${chunks.length} 처리 실패 (시도 ${retryCount}/${MAX_RETRIES}):`, error);
            
            // 재시도 전 잠시 대기 (지수 백오프)
            const waitTime = Math.min(1000 * Math.pow(2, retryCount), 10000); // 최대 10초
            await new Promise(resolve => setTimeout(resolve, waitTime));
          }
        }
        
        // 모든 재시도 후에도 실패한 경우
        // if (!success) {
        //   // 실패한 데이터 저장
        //   await saveFailedDataToR2(date, chunk, env);
          
        //   console.error(`청크 ${i + 1}/${chunks.length} 처리 최종 실패. 다음 청크로 진행합니다.`);
        //   // 실패한 청크는 건너뛰고 다음 청크로 진행
        //   continue;
        // }

        if (!success) {
          failedChunks++;
          await saveFailedDataToR2(date, chunk, env, executionId);
          console.error(`[${executionId}] 청크 ${i + 1}/${chunks.length} 최종 실패`);
        }

      }
      
      const dbSaveEndTime = Date.now();
      const dbSaveExecutionTime = dbSaveEndTime - dbSaveStartTime;
      const totalExecutionTime = dbSaveEndTime - startTime;
      
      // ✅ 13. 워커 실행 완료 종합 로그
      console.log(`[${executionId}] 시청기록 collector 완료 - 총 시간: ${totalExecutionTime}ms`);
      console.log(`[${executionId}] 처리 결과: 원본 ${videoViews.length}개 → 그룹 ${groupedViews.length}개`);
      console.log(`[${executionId}] 청크 결과: 성공 ${successfulChunks}개, 실패 ${failedChunks}개`);
      
      // 다음 배치가 있는지 확인
      if (videoViews.length === QUERY_BATCH_SIZE) {
        // ✅ 14. 계속 처리 필요 로그
        await saveLogDirectly('system', `1_ [${executionId}] : 원본 ${videoViews.length}개 → 그룹 ${groupedViews.length}개 = 청크 ${successfulChunks}개 완료 / 계속 처리`, {
          executionId,
          date,
          status: 'continue',
          processedRecords: videoViews.length,
          createdGroups: groupedViews.length,
          nextStartId: lastProcessedId,
          executionTimeMs: totalExecutionTime,
          performance: {
            queryTimeMs: queryExecutionTime,
            groupingTimeMs: groupingExecutionTime,
            dbSaveTimeMs: dbSaveExecutionTime
          },
          chunkResults: {
            total: chunks.length,
            successful: successfulChunks,
            failed: failedChunks
          },
          endTime: new Date().toISOString()
        }, env, '/api/viewgroup/worker-continue');
        
        return {
          date,
          status: 'continue',
          lastId: lastProcessedId,
          message: `${videoViews.length}개의 시청 기록 처리 완료, 다음 배치 처리 필요`,
          executionTime: totalExecutionTime,
          executionId
        };
      } else {
        // ✅ 15. 모든 처리 완료 로그
        await saveLogDirectly('system', `1_ [${executionId}] : 모든 시청기록 처리완료`, {
          executionId,
          date,
          status: 'success',
          processedRecords: videoViews.length,
          createdGroups: groupedViews.length,
          executionTimeMs: totalExecutionTime,
          performance: {
            queryTimeMs: queryExecutionTime,
            groupingTimeMs: groupingExecutionTime,
            dbSaveTimeMs: dbSaveExecutionTime
          },
          chunkResults: {
            total: chunks.length,
            successful: successfulChunks,
            failed: failedChunks
          },
          endTime: new Date().toISOString()
        }, env, '/api/viewgroup/worker-success');
        
        return {
          date,
          status: 'success',
          message: '모든 시청 기록 처리 완료',
          executionTime: totalExecutionTime,
          executionId
        };
      }
    } catch (dbError) {
      const totalExecutionTime = Date.now() - startTime;
      
      console.error(`[${executionId}] D1 데이터베이스 저장 오류 (${totalExecutionTime}ms):`, dbError);
      
      // ✅ 16. DB 오류 로그
      await saveLogDirectly('error', 'D1 데이터베이스 저장 실패', {
        executionId,
        date,
        error: String(dbError),
        executionTimeMs: totalExecutionTime,
        processedRecords: videoViews.length,
        endTime: new Date().toISOString()
      }, env, '/api/viewgroup/worker-db-error');
      
      throw new Error(`D1 데이터베이스 저장 오류: ${String(dbError)}`);
    }
  } catch (error: any) {
    const totalExecutionTime = Date.now() - startTime;
    
    console.error(`[${executionId}] 워커 실행 오류 (${totalExecutionTime}ms):`, error);
    
    // ✅ 17. 일반 오류 로그
    await saveLogDirectly('error', '시청기록 그룹화 워커 실행 실패', {
      executionId,
      date,
      startId: lastId || null,
      error: error.message || String(error),
      stack: error.stack,
      executionTimeMs: totalExecutionTime,
      endTime: new Date().toISOString()
    }, env, '/api/viewgroup/worker-error');
    
    throw error;
  }
}

function buildGroupedViewId(date: string, group: GroupedView): string {
  const encode = (value: string | null) => encodeURIComponent(value || 'none');
  return [
    'grouped',
    date,
    encode(group.uploaderId),
    encode(group.postId),
    encode(group.masterId),
    encode(group.referrerId)
  ].join(':');
}

/**
 * 실패한 데이터를 R2에 저장 - 실행 ID 추가
 */
async function saveFailedDataToR2(date: string, failedData: any[], env: Env, executionId: string): Promise<void> {
  try {
    const timestamp = Date.now();
    const filePath = `failed-data/${date}/viewgroup-${executionId}-${timestamp}.json`;
    
    await env.POINTS_BUCKET.put(filePath, JSON.stringify({
      executionId,           // 워커 실행 ID 추가
      date,
      timestamp: new Date().toISOString(),
      count: failedData.length,
      data: failedData
    }));
    
    console.log(`[${executionId}] 실패한 데이터를 R2에 저장 완료: ${filePath}`);
    
    await saveLogDirectly('system', '실패한 데이터 R2 저장 완료', {
      executionId,           // 워커 실행 ID 추가
      date,
      filePath,
      count: failedData.length
    }, env, '/api/viewgroup/failed-data-saved');
  } catch (error) {
    console.error(`[${executionId}] 실패한 데이터 R2 저장 오류:`, error);
    
    await saveLogDirectly('error', '실패한 데이터 R2 저장 실패', {
      executionId,           // 워커 실행 ID 추가
      date,
      error: error instanceof Error ? error.message : String(error)
    }, env, '/api/viewgroup/failed-data-error');
  }
}
