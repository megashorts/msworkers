// src/dailywork/workers/cfstats-admin/index.ts (시간대 완전 수정)
import { drizzle } from 'drizzle-orm/d1';
import { sql } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { aggregateLogs } from '../../shared/cfstats-lib/aggregateLogs';
import { saveLogDirectly } from '../../shared/log-client';
import { formatQualificationChanges, processWeeklyQualifications } from '../../shared/cfstats-lib/qualificationManager';
import { isAuthorizedWorkerRequest, unauthorizedWorkerResponse } from '../../shared/utils';

function getYMD(d: Date): string {
  return d.toISOString().slice(0, 10);
}

// ✅ KST 날짜를 UTC 시작/끝 시간으로 변환하는 핵심 함수
function kstDateToUTCRange(kstDateStr: string): { start: string, end: string } {
  const [year, month, day] = kstDateStr.split('-').map(Number);
  
  // KST 00:00:00 = UTC 전날 15:00:00 (KST = UTC + 9시간)
  const startUTC = new Date(Date.UTC(year, month - 1, day - 1, 15, 0, 0, 0));
  // KST 23:59:59 = UTC 같은날 14:59:59
  const endUTC = new Date(Date.UTC(year, month - 1, day, 14, 59, 59, 999));
  
  return {
    start: startUTC.toISOString(),
    end: endUTC.toISOString()
  };
}

// ✅ KST 기준으로 하루 전 날짜 계산 (간단하게)
function getPrevDateKST(dateStr: string): string {
  const [year, month, day] = dateStr.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  date.setDate(date.getDate() - 1);
  
  return date.getFullYear() + '-' + 
         String(date.getMonth() + 1).padStart(2, '0') + '-' + 
         String(date.getDate()).padStart(2, '0');
}

// ✅ 일요일 포함 지난 7일 범위 계산 (그 주의 월~일)
function getWeekRangeIncludingSunday(sundayDateStr: string): { start: string, end: string, key: string } {
  const [year, month, day] = sundayDateStr.split('-').map(Number);
  const sundayDate = new Date(year, month - 1, day);
  
  // 그 주의 월요일 = 일요일 - 6일
  const mondayDate = new Date(sundayDate);
  mondayDate.setDate(sundayDate.getDate() - 6);
  
  const startStr = mondayDate.getFullYear() + '-' + 
                   String(mondayDate.getMonth() + 1).padStart(2, '0') + '-' + 
                   String(mondayDate.getDate()).padStart(2, '0');
  const endStr = sundayDate.getFullYear() + '-' + 
                 String(sundayDate.getMonth() + 1).padStart(2, '0') + '-' + 
                 String(sundayDate.getDate()).padStart(2, '0');
  
  return { 
    start: startStr, 
    end: endStr, 
    key: endStr // 일요일을 키로 사용
  };
}

// ✅ 날짜가 그 달의 마지막 날인지 확인
function isLastDayOfMonth(dateStr: string): boolean {
  const [year, month, day] = dateStr.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  const nextDay = new Date(date);
  nextDay.setDate(date.getDate() + 1);
  
  // 다음 날이 다른 월이면 현재 날짜는 마지막 날
  return nextDay.getMonth() !== date.getMonth();
}

// ✅ 현재 월 전체 범위 계산 (마지막 날에 그 달 통계용)
function getCurrentMonthRange(dateStr: string): { start: string, end: string, key: string } {
  const [year, month, day] = dateStr.split('-').map(Number);
  
  // 현재 월 첫날
  const monthStart = new Date(year, month - 1, 1);
  
  // 현재 월 마지막날 (다음 월 첫날 - 1일)
  const monthEnd = new Date(year, month, 0);
  
  const startStr = monthStart.getFullYear() + '-' + 
                   String(monthStart.getMonth() + 1).padStart(2, '0') + '-' + 
                   String(monthStart.getDate()).padStart(2, '0');
  const endStr = monthEnd.getFullYear() + '-' + 
                 String(monthEnd.getMonth() + 1).padStart(2, '0') + '-' + 
                 String(monthEnd.getDate()).padStart(2, '0');
  
  return { 
    start: startStr, 
    end: endStr, 
    key: endStr // 그 달의 마지막 날을 키로 사용
  };
}

// ✅ 진짜 전월 범위 계산
function getPrevMonthRange(currentDateStr: string): { start: string, end: string, key: string } {
  const [year, month, day] = currentDateStr.split('-').map(Number);
  
  // 전월 첫날
  const prevMonthStart = new Date(year, month - 2, 1); // month-2 = 전월 (0부터 시작하므로)
  
  // 전월 마지막날 = 현재 월 첫날 - 1일
  const prevMonthEnd = new Date(year, month - 1, 0);
  
  const startStr = prevMonthStart.getFullYear() + '-' + 
                   String(prevMonthStart.getMonth() + 1).padStart(2, '0') + '-' + 
                   String(prevMonthStart.getDate()).padStart(2, '0');
  const endStr = prevMonthEnd.getFullYear() + '-' + 
                 String(prevMonthEnd.getMonth() + 1).padStart(2, '0') + '-' + 
                 String(prevMonthEnd.getDate()).padStart(2, '0');
  
  return { 
    start: startStr, 
    end: endStr, 
    key: endStr // 전월의 마지막 날을 키로 사용
  };
}

// ✅ 여러 KST 날짜를 하나의 UTC 범위로 변환
function kstRangeToUTCRange(startKST: string, endKST: string): { start: string, end: string } {
  const startRange = kstDateToUTCRange(startKST);
  const endRange = kstDateToUTCRange(endKST);
  
  return {
    start: startRange.start,
    end: endRange.end
  };
}

async function processStats(period: 'daily' | 'weekly' | 'monthly', utcStart: string, utcEnd: string, dateKey: string, env: any) {
  console.log(`[${period.toUpperCase()}] UTC 집계 범위: ${utcStart} ~ ${utcEnd}`);
  console.log(`[${period.toUpperCase()}] 날짜 키: ${dateKey}`);
  
  const agg = await aggregateLogs(utcStart, utcEnd, period);
  
  console.log(`[${period.toUpperCase()}] 총 재생시간: ${agg.totalMinutes}분`);
  console.log(`[${period.toUpperCase()}] 국가별 통계:`, agg.countryStats.slice(0, 3));
  console.log(`[${period.toUpperCase()}] 요청 리스트:`, Object.keys(agg.requestList).length > 0 ? agg.requestList : "빈 데이터");
  
  const db = drizzle(env.DB);
  
  await db.run(sql`
    INSERT INTO cf_stats (period, date, total_minutes, top_countries, request_list)
    VALUES (${period}, ${dateKey}, ${agg.totalMinutes}, ${JSON.stringify(agg.countryStats.slice(0, 10))}, ${JSON.stringify(agg.requestList)})
    ON CONFLICT(period, date) DO UPDATE SET
      total_minutes = excluded.total_minutes,
      top_countries = excluded.top_countries,
      request_list = excluded.request_list
  `);

  await env.POINTS_BUCKET.put(
    `cf-stats/${period}/${dateKey}.json`,
    JSON.stringify({
      source: 'cfstats-admin',
      storedAt: new Date().toISOString(),
      period,
      date: dateKey,
      totalMinutes: agg.totalMinutes,
      topCountries: agg.countryStats.slice(0, 10),
      requestList: agg.requestList
    })
  );
  
  return { period, date: dateKey, totalMinutes: agg.totalMinutes };
}

// export default {
//   async fetch(request: Request, env: any) {
//     const url = new URL(request.url);
//     const dateFromUrl = url.searchParams.get('date') || undefined;
//     const queryDate = dateFromUrl || getYMD(new Date());
//     const execId = nanoid();
//     const results: any = { execId, queryDate };

//     // ✅ date 파라미터가 있으면 그 날짜 그대로, 없으면 전날
//     const targetDate = dateFromUrl ? queryDate : getPrevDateKST(queryDate);
    
//     // KST 날짜를 로컬 Date 객체로 변환해서 요일 확인
//     const [year, month, day] = queryDate.split('-').map(Number);
//     const kstDate = new Date(year, month - 1, day);
//     const isSunday = kstDate.getDay() === 0;
//     const isFirstDay = kstDate.getDate() === 1;
//     const isLastDay = isLastDayOfMonth(queryDate);

//     console.log("=== 실행 정보 ===");
//     console.log("QUERY DATE (요청된 날짜):", queryDate);
//     console.log("TARGET DATE (통계 날짜):", targetDate);
//     console.log("KST DATE:", kstDate.toString());
//     console.log("DAY OF WEEK:", kstDate.getDay(), isSunday ? "(일요일)" : "");
//     console.log("DAY OF MONTH:", kstDate.getDate(), isFirstDay ? "(1일)" : "", isLastDay ? "(마지막날)" : "");

//     // ✅ DAILY: 한 날짜의 KST 00:00 ~ 23:59를 UTC로 변환
//     console.log("\n=== DAILY 통계 처리 ===");
//     const dailyUTCRange = kstDateToUTCRange(targetDate);
    
//     console.log(`[DAILY] KST 날짜: ${targetDate} (00:00~23:59)`);
//     console.log(`[DAILY] UTC 범위: ${dailyUTCRange.start} ~ ${dailyUTCRange.end}`);
    
//     results.daily = await processStats(
//       'daily',
//       dailyUTCRange.start,
//       dailyUTCRange.end,
//       targetDate,
//       env
//     );

//     await saveLogDirectly('system', `4_ CF DAILY 통계 처리 완료 - 날짜: ${targetDate}`, {
//       queryDate,
//       targetDate,
//       utcRange: dailyUTCRange
//     }, env, `/api/cfstats-worker/daily-complete`);
    
//     // ✅ WEEKLY: 일요일인 경우만 그 일요일 포함 지난 7일 통계 (월~일)
//     if (isSunday) {
//       console.log("\n=== WEEKLY 통계 처리 ===");
//       const weeklyRange = getWeekRangeIncludingSunday(queryDate);
//       const weeklyUTCRange = kstRangeToUTCRange(weeklyRange.start, weeklyRange.end);
      
//       console.log(`[WEEKLY] KST 범위: ${weeklyRange.start} ~ ${weeklyRange.end} (그 주 월~일, 일요일 포함 지난 7일)`);
//       console.log(`[WEEKLY] UTC 범위: ${weeklyUTCRange.start} ~ ${weeklyUTCRange.end}`);
//       console.log(`[WEEKLY] 날짜 키: ${weeklyRange.key}`);
      
//       results.weekly = await processStats(
//         'weekly',
//         weeklyUTCRange.start,
//         weeklyUTCRange.end,
//         weeklyRange.key,
//         env
//       );

//       await saveLogDirectly('system', `4_ CF WEEKLY 통계 처리 완료 - ${weeklyRange.start}~${weeklyRange.end}`, {
//         weekRange: weeklyRange,
//         utcRange: weeklyUTCRange
//       }, env, `/api/cfstats-worker/weekly-complete`);
//     }

//     // ✅ MONTHLY: 1일인 경우(자동실행)는 전월, 마지막날인 경우(수동요청)는 현재월
//     if (isFirstDay || (dateFromUrl && isLastDay)) {
//       console.log("\n=== MONTHLY 통계 처리 ===");
      
//       let monthlyRange;
//       let logMessage;
      
//       if (isFirstDay && !dateFromUrl) {
//         // 자동실행 (1일): 전월 통계
//         monthlyRange = getPrevMonthRange(queryDate);
//         logMessage = `4_ CF MONTHLY 통계 처리 완료 - 전월 ${monthlyRange.start}~${monthlyRange.end}`;
//         console.log(`[MONTHLY] 전월 통계 처리`);
//       } else if (dateFromUrl && isLastDay) {
//         // 수동요청 (마지막날): 현재월 통계
//         monthlyRange = getCurrentMonthRange(queryDate);
//         logMessage = `4_ CF MONTHLY 통계 처리 완료 - 현재월 ${monthlyRange.start}~${monthlyRange.end}`;
//         console.log(`[MONTHLY] 현재월 통계 처리`);
//       }
      
//       if (monthlyRange) {
//         // ⚠ 92일 제한 체크
//         const MAX_LOOKBACK_MS = 7948800 * 1000; // 92일
//         const monthlyStartDate = new Date(monthlyRange.start);
//         if (Date.now() - monthlyStartDate.getTime() > MAX_LOOKBACK_MS) {
//           // 92일 이상 전이면 API 호출 금지
//           console.warn(`[MONTHLY] Cloudflare API 제한 초과: ${monthlyRange.start}~${monthlyRange.end}`);
//           results.monthly = {
//             error: `4_ CF 허용범위 초과입니다. 최대 92일 이전까지만 조회 가능`,
//             requestedRange: monthlyRange
//           };

//           await saveLogDirectly('system', `4_ CF 허용범위 초과입니다. 최대 92일 이전까지만 조회 가능`, {
//             requestedRange: monthlyRange
//           }, env, `/api/cfstats-worker/monthly-complete`);

//         } else {
//           // 정상 호출
//           const monthlyUTCRange = kstRangeToUTCRange(monthlyRange.start, monthlyRange.end);

//           results.monthly = await processStats(
//             'monthly',
//             monthlyUTCRange.start,
//             monthlyUTCRange.end,
//             monthlyRange.key,
//             env
//           );

//           if (logMessage !== undefined) {
//             await saveLogDirectly('system', logMessage, {
//               monthRange: monthlyRange,
//               utcRange: monthlyUTCRange
//             }, env, `/api/cfstats-worker/monthly-complete`);
//           }
//         }
//       }
//     }

//     return new Response(JSON.stringify(results), {
//       status: 200,
//       headers: { 'Content-Type': 'application/json' },
//     });
//   },
// };

/**
 * cf_stats 테이블의 commission_data에 자격 변동 정보 추가
 */
async function updateCommissionDataWithQualifications(
  weekEndDate: string,
  qualificationResult: any,
  env: any
): Promise<void> {
  const db = drizzle(env.DB);
  
  try {
    // 1. 기존 commission_data 조회
    const result = await db.all(sql`
      SELECT commission_data 
      FROM cf_stats 
      WHERE period = 'weekly' AND date = ${weekEndDate}
      LIMIT 1
    `) as Array<{ commission_data: string }>;

    if (result.length === 0) {
      console.warn('⚠️ 주간 통계 데이터를 찾을 수 없습니다.');
      return;
    }

    // 2. 기존 데이터 파싱
    let commissionData: any = {};
    try {
      commissionData = JSON.parse(result[0].commission_data);
    } catch (e) {
      console.error('❌ commission_data 파싱 오류:', e);
      return;
    }

    // 3. qualificationChanges 추가
    const formattedChanges = formatQualificationChanges(qualificationResult);
    commissionData.qualificationChanges = formattedChanges;

    // 4. 업데이트
    await db.run(sql`
      UPDATE cf_stats
      SET commission_data = ${JSON.stringify(commissionData)}
      WHERE period = 'weekly' AND date = ${weekEndDate}
    `);

    console.log(`✅ commission_data에 자격 변동 정보 추가 완료`);
  } catch (error) {
    console.error('❌ commission_data 업데이트 오류:', error);
    throw error;
  }
}

export default {
  async fetch(request: Request, env: any) {
    const origin = request.headers.get('Origin') || 'https://megashorts.com';
    if (!isAuthorizedWorkerRequest(request, env)) {
      return unauthorizedWorkerResponse(origin);
    }

    const url = new URL(request.url);
    const dateFromUrl = url.searchParams.get('date') || undefined;
    const queryDate = dateFromUrl || getYMD(new Date());
    const execId = nanoid();
    const results: any = { execId, queryDate };

    if (url.pathname.endsWith('/stats')) {
      const period = (url.searchParams.get('period') || 'daily') as 'daily' | 'weekly' | 'monthly';
      const date = url.searchParams.get('date');

      if (!date) {
        return new Response(JSON.stringify({ success: false, error: 'date is required' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      const data = await readStoredStats(period, date, env);

      return new Response(JSON.stringify({ success: true, data }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const targetDate = dateFromUrl ? queryDate : getPrevDateKST(queryDate);
    
    const [year, month, day] = queryDate.split('-').map(Number);
    const kstDate = new Date(year, month - 1, day);
    const isSunday = kstDate.getDay() === 0;
    const isFirstDay = kstDate.getDate() === 1;
    const isLastDay = isLastDayOfMonth(queryDate);

    console.log("=== 실행 정보 ===");
    console.log("QUERY DATE (요청된 날짜):", queryDate);
    console.log("TARGET DATE (통계 날짜):", targetDate);
    console.log("KST DATE:", kstDate.toString());
    console.log("DAY OF WEEK:", kstDate.getDay(), isSunday ? "(일요일)" : "");
    console.log("DAY OF MONTH:", kstDate.getDate(), isFirstDay ? "(1일)" : "", isLastDay ? "(마지막날)" : "");

    // DAILY 통계 처리
    console.log("\n=== DAILY 통계 처리 ===");
    const dailyUTCRange = kstDateToUTCRange(targetDate);
    
    results.daily = await processStats(
      'daily',
      dailyUTCRange.start,
      dailyUTCRange.end,
      targetDate,
      env
    );

    await saveLogDirectly('system', `4_ CF DAILY 통계 처리 완료 - 날짜: ${targetDate}`, {
      queryDate,
      targetDate,
      utcRange: dailyUTCRange
    }, env, `/api/cfstats-worker/daily-complete`);
    
    // WEEKLY 통계 처리
    if (isSunday) {
      console.log("\n=== WEEKLY 통계 처리 ===");
      const weeklyRange = getWeekRangeIncludingSunday(queryDate);
      const weeklyUTCRange = kstRangeToUTCRange(weeklyRange.start, weeklyRange.end);
      
      results.weekly = await processStats(
        'weekly',
        weeklyUTCRange.start,
        weeklyUTCRange.end,
        weeklyRange.key,
        env
      );

      await saveLogDirectly('system', `4_ CF WEEKLY 통계 처리 완료 - ${weeklyRange.start}~${weeklyRange.end}`, {
        weekRange: weeklyRange,
        utcRange: weeklyUTCRange
      }, env, `/api/cfstats-worker/weekly-complete`);

      // ✅ 자격 변동 처리 (주간 통계 후 실행)
      try {
        console.log("\n=== 자격 변동 처리 시작 ===");
        
        const qualificationResult = await processWeeklyQualifications(
          weeklyRange.start,
          weeklyRange.end,
          env
        );

        // 자격 변동이 있는 경우에만 commission_data에 추가
        if (qualificationResult.totalChanges > 0) {
          await updateCommissionDataWithQualifications(
            weeklyRange.key,
            qualificationResult,
            env
          );

          results.qualifications = formatQualificationChanges(qualificationResult);

          await saveLogDirectly('system', `4_ 자격 변동 처리 완료 - 총 ${qualificationResult.totalChanges}건`, {
            weekRange: weeklyRange,
            qualificationResult: results.qualifications
          }, env, `/api/cfstats-worker/qualifications-complete`);
        } else {
          console.log('ℹ️ 자격 변동 없음');
          results.qualifications = { totalChanges: 0, message: '자격 변동 없음' };
        }
      } catch (error) {
        console.error('❌ 자격 변동 처리 오류:', error);
        results.qualificationsError = String(error);
        
        await saveLogDirectly('system', `4_ 자격 변동 처리 오류 - ${String(error)}`, {
          weekRange: weeklyRange,
          error: String(error)
        }, env, `/api/cfstats-worker/qualifications-error`);
      }
    }

    // MONTHLY 통계 처리 (기존 코드 유지)
    if (isFirstDay || (dateFromUrl && isLastDay)) {
      console.log("\n=== MONTHLY 통계 처리 ===");
      
      let monthlyRange;
      let logMessage;
      
      if (isFirstDay && !dateFromUrl) {
        monthlyRange = getPrevMonthRange(queryDate);
        logMessage = `4_ CF MONTHLY 통계 처리 완료 - 전월 ${monthlyRange.start}~${monthlyRange.end}`;
        console.log(`[MONTHLY] 전월 통계 처리`);
      } else if (dateFromUrl && isLastDay) {
        monthlyRange = getCurrentMonthRange(queryDate);
        logMessage = `4_ CF MONTHLY 통계 처리 완료 - 현재월 ${monthlyRange.start}~${monthlyRange.end}`;
        console.log(`[MONTHLY] 현재월 통계 처리`);
      }
      
      if (monthlyRange) {
        const MAX_LOOKBACK_MS = 7948800 * 1000;
        const monthlyStartDate = new Date(monthlyRange.start);
        if (Date.now() - monthlyStartDate.getTime() > MAX_LOOKBACK_MS) {
          console.warn(`[MONTHLY] Cloudflare API 제한 초과: ${monthlyRange.start}~${monthlyRange.end}`);
          results.monthly = {
            error: `4_ CF 허용범위 초과입니다. 최대 92일 이전까지만 조회 가능`,
            requestedRange: monthlyRange
          };

          await saveLogDirectly('system', `4_ CF 허용범위 초과입니다. 최대 92일 이전까지만 조회 가능`, {
            requestedRange: monthlyRange
          }, env, `/api/cfstats-worker/monthly-complete`);

        } else {
          const monthlyUTCRange = kstRangeToUTCRange(monthlyRange.start, monthlyRange.end);

          results.monthly = await processStats(
            'monthly',
            monthlyUTCRange.start,
            monthlyUTCRange.end,
            monthlyRange.key,
            env
          );

          if (logMessage !== undefined) {
            await saveLogDirectly('system', logMessage, {
              monthRange: monthlyRange,
              utcRange: monthlyUTCRange
            }, env, `/api/cfstats-worker/monthly-complete`);
          }
        }
      }
    }

    return new Response(JSON.stringify(results), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  },
};

async function readStoredStats(period: 'daily' | 'weekly' | 'monthly', date: string, env: any) {
  const r2Key = `cf-stats/${period}/${date}.json`;
  const object = await env.POINTS_BUCKET.get(r2Key);

  if (object) {
    return await object.json();
  }

  const db = drizzle(env.DB);
  const rows = await db.all(sql`
    SELECT period, date, total_minutes, top_countries, request_list, commission_data
    FROM cf_stats
    WHERE period = ${period} AND date = ${date}
    LIMIT 1
  `) as Array<any>;
  const row = rows[0];

  if (!row) {
    return {
      source: 'empty',
      period,
      date,
      totalMinutes: 0,
      topCountries: [],
      requestList: {}
    };
  }

  return {
    source: 'd1_cf_stats',
    period: row.period,
    date: row.date,
    totalMinutes: Number(row.total_minutes || 0),
    topCountries: parseJson(row.top_countries, []),
    requestList: parseJson(row.request_list, {}),
    commissionData: parseJson(row.commission_data, null)
  };
}

function parseJson(value: string | null | undefined, fallback: any) {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}
