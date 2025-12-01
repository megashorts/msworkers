// src/dailywork/workers/cfstats-creator/index.ts

import { aggregateLogs } from '../../shared/cfstats-lib/aggregateLogs';
import { nanoid } from 'nanoid';

function parseKSTDate(dateStr: string): Date {
  const [year, month, day] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day, 0, 0, 0));
}

function getTodayKST(): string {
  const now = new Date();
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  return kst.toISOString().slice(0, 10);
}

function getPastDateKST(dateStr: string, daysAgo: number): string {
  const [year, month, day] = dateStr.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  date.setDate(date.getDate() - daysAgo);
  return date.toISOString().slice(0, 10);
}

export default {
  async fetch(request: Request) {
    const url = new URL(request.url);
    const creator = url.searchParams.get('creator');
    const period = url.searchParams.get('period') === '30' ? 30 : 7;
    const queryDate = url.searchParams.get('date') || getTodayKST();
    const execId = nanoid();

    if (!creator) {
      return new Response("creator 파라미터가 필요합니다.", { status: 400 });
    }

    const startDate = getPastDateKST(queryDate, period);
    const startUTC = parseKSTDate(startDate).toISOString();
    const endUTC = parseKSTDate(queryDate).toISOString();

    console.log(`[CREATOR STATS] 크리에이터: ${creator}, 기간: ${startDate} ~ ${queryDate}`);

    try {
      const agg = await aggregateLogs(startUTC, endUTC, period === 7 ? 'weekly' : 'monthly', creator);

      return new Response(
        JSON.stringify({
          execId,
          queryDate,
          [period === 7 ? 'weekly' : 'monthly']: {
            date: queryDate,
            totalMinutes: agg.totalMinutes,
            countryStats: agg.countryStats,
            requestList: agg.requestList,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    } catch (e) {
      return new Response(`Error: ${(e as Error).message}`, { status: 500 });
    }
  },
};
