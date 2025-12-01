// src/dailywork/shared/cfstats-lib/aggregateLogs.ts (수정된 부분)
import { CfLog, fetchCFLogs } from './fetchLogs';

export interface AggregateStats {
  countryStats: { country: string; minutes: number }[];
  totalMinutes: number;
  requestList: Record<string, number>; // 기간별로 다른 형태
}

export async function aggregateLogs(
    start: string,
    end: string,
    period: 'daily' | 'weekly' | 'monthly' = 'daily',
    creatorFilter?: string
  ): Promise<AggregateStats> {
    const logs: CfLog[] = await fetchCFLogs(start, end);
  
    const countryAgg: Record<string, number> = {};
    const requestList: Record<string, number> = {};
  
    for (const log of logs) {
      if (creatorFilter && log.creator !== creatorFilter) continue;
  
      countryAgg[log.country] = (countryAgg[log.country] || 0) + log.minutesWatched;
  
      if (period === 'daily') {
        const hourKey = log.hour?.substring(11, 13);
        if (hourKey) {
          requestList[hourKey] = (requestList[hourKey] || 0) + log.minutesWatched;
        } else {
          requestList[log.date] = (requestList[log.date] || 0) + log.minutesWatched;
        }
      } else {
        requestList[log.date] = (requestList[log.date] || 0) + log.minutesWatched;
      }
    }
  
    const filteredCountryStats = Object.entries(countryAgg)
      .filter(([, minutes]) => minutes > 0)
      .map(([country, minutes]) => ({ country, minutes }))
      .sort((a, b) => b.minutes - a.minutes);
  
    const filteredRequestList: Record<string, number> = {};
    Object.entries(requestList).forEach(([key, minutes]) => {
      if (minutes > 0) filteredRequestList[key] = minutes;
    });
  
    return {
      countryStats: filteredCountryStats,
      totalMinutes: Object.values(countryAgg).reduce((a, b) => a + b, 0),
      requestList: filteredRequestList,
    };
  }
