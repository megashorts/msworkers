// src/dailywork/shared/cfstats-lib/fetchLogs.ts (시간대 수정)
export interface CfLog {
    uid: string;
    creator: string;
    country: string;
    minutesWatched: number;
    date: string; // YYYY-MM-DD
    hour?: string; // 시간대 정보 (있다면) - 예: "2025-07-13T14:00:00"
  }
  
  interface CfGraphQLResponse {
    data?: {
      viewer?: {
        accounts?: Array<{
          streamMinutesViewedAdaptiveGroups: Array<{
            dimensions: {
              uid: string;
              creator: string;
              clientCountryName: string | null;
              date: string;
              datetime?: string; // 시간대 정보가 있다면
            };
            sum: {
              minutesViewed: number;
            };
          }>;
        }>;
      };
    };
    errors?: any;
  }
  
  // 🔧 수정: KST 시간대를 고려한 날짜 변환 함수
  function getYMDFromKST(dateStr: string): string {
    // KST 시간대 정보가 포함된 날짜 문자열을 UTC 날짜로 변환
    const kstDate = new Date(dateStr);
    return kstDate.toISOString().slice(0, 10);
  }
  
  export async function fetchCFLogs(start: string | Date, end: string | Date): Promise<CfLog[]> {
    // 🔧 수정: 시간대 정보를 유지한 채로 날짜 추출
    const startDate = typeof start === 'string' ? getYMDFromKST(start) : start.toISOString().slice(0, 10);
    const endDate = typeof end === 'string' ? getYMDFromKST(end) : end.toISOString().slice(0, 10);
  
    // 🔧 디버깅: API 호출 범위 로깅
    console.log(`[fetchCFLogs] API 호출 범위: ${startDate} ~ ${endDate}`);
    console.log(`[fetchCFLogs] 원본 파라미터: start=${start}, end=${end}`);
  
    const query = `
      query($start: Date!, $end: Date!) {
        viewer {
          accounts(filter: {accountTag: "${process.env.CLOUDFLARE_ACCOUNT_ID}"}) {
            streamMinutesViewedAdaptiveGroups(
              filter: {date_geq: $start, date_lt: $end},
              limit: 1000
            ) {
              dimensions { uid, creator, clientCountryName, date, datetime }
              sum { minutesViewed }
            }
          }
        }
      }
    `;
  
    const res = await fetch('https://api.cloudflare.com/client/v4/graphql/', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query, variables: { start: startDate, end: endDate } }),
    });
  
    if (!res.ok) throw new Error(`Cloudflare API 요청 실패: ${res.status} ${res.statusText}`);
  
    const json = (await res.json()) as CfGraphQLResponse;
    if (json.errors) throw new Error(`Cloudflare API 오류: ${JSON.stringify(json.errors)}`);
  
    const groups = json.data?.viewer?.accounts?.[0]?.streamMinutesViewedAdaptiveGroups || [];
  
    // 🔧 디버깅: 원본 데이터 로깅
    console.log(`[fetchCFLogs] 총 ${groups.length}개 레코드 수신`);
    
    const logs = groups.map(g => ({
      uid: g.dimensions.uid,
      creator: g.dimensions.creator,
      country: g.dimensions.clientCountryName || 'UNKNOWN',
      minutesWatched: g.sum.minutesViewed,
      date: g.dimensions.date,
      hour: g.dimensions.datetime, // 시간대 정보 (있다면)
    }));
  
    // 🔧 디버깅: 날짜별 집계 로깅
    const dateAgg: Record<string, number> = {};
    logs.forEach(log => {
      dateAgg[log.date] = (dateAgg[log.date] || 0) + log.minutesWatched;
    });
  
    console.log(`[fetchCFLogs] 날짜별 재생시간 집계:`, dateAgg);
    
    // 🔧 디버깅: 6월 25일, 26일 데이터 상세 로깅
    const targetDates = ['2025-06-25', '2025-06-26'];
    targetDates.forEach(targetDate => {
      const targetLogs = logs.filter(log => log.date === targetDate);
      if (targetLogs.length > 0) {
        console.log(`[fetchCFLogs] ${targetDate} 상세 데이터:`, targetLogs);
      }
    });
  
    return logs;
  }


  