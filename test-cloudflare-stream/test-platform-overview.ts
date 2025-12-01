// /Users/kimryan/Desktop/megashorts-logs/test-cloudflare-stream/test-platform-overview.ts
// 용도: 클라우드플레어 스트림 API에서 플랫폼 전체 상황 및 크리에이터별 사전집계 데이터 테스트

import { testEnv, GRAPHQL_ENDPOINT, getDateRange } from './test-server-aggregation.js';

/**
 * 플랫폼 전체 상황 및 크리에이터별 사전집계 데이터 테스트
 * 하루 1번 사전집계된 데이터를 빠르게 받을 수 있는지 확인
 */
async function testPlatformOverview() {
  console.log('=== 플랫폼 전체 상황 및 크리에이터별 사전집계 데이터 테스트 ===');
  
  const dateRange = getDateRange(7); // 최근 7일
  console.log(`날짜 범위: ${dateRange.start} ~ ${dateRange.end}`);
  
  try {
    // 시작 시간 기록
    const startTime = performance.now();
    
    // 계정 ID 및 인증 정보 가져오기
    const accountId = testEnv.CLOUDFLARE_ACCOUNT_ID;
    const apiToken = testEnv.CLOUDFLARE_API_TOKEN;
    
    if (!accountId || !apiToken) {
      throw new Error('Missing Cloudflare API credentials');
    }
    
    // 1. 플랫폼 전체 상황 데이터를 한 번에 요청
    console.log('\n1. 플랫폼 전체 상황 데이터 요청 (단일 GraphQL 쿼리)');
    
    const platformQuery = `
      query {
        viewer {
          accounts(filter: {
            accountTag: "${accountId}"
          }) {
            # 1-1. 총 시청 시간
            totalMinutesViewed: streamMinutesViewedAdaptiveGroups(
              filter: {
                date_geq: "${dateRange.start}"
                date_lt: "${dateRange.end}"
              }
              limit: 1
            ) {
              sum {
                minutesViewed
              }
            }
            
            # 1-2. 국가별 시청 시간 (상위 10개)
            topCountries: streamMinutesViewedAdaptiveGroups(
              filter: {
                date_geq: "${dateRange.start}"
                date_lt: "${dateRange.end}"
              }
              limit: 10
              orderBy: [sum_minutesViewed_DESC]
            ) {
              dimensions {
                clientCountryName
              }
              sum {
                minutesViewed
              }
            }
            
            # 1-3. 비디오별 시청 시간 (상위 10개)
            topVideos: streamMinutesViewedAdaptiveGroups(
              filter: {
                date_geq: "${dateRange.start}"
                date_lt: "${dateRange.end}"
              }
              limit: 10
              orderBy: [sum_minutesViewed_DESC]
            ) {
              dimensions {
                uid
              }
              sum {
                minutesViewed
              }
            }
            
            # 1-4. 일별 시청 시간
            dailyStats: streamMinutesViewedAdaptiveGroups(
              filter: {
                date_geq: "${dateRange.start}"
                date_lt: "${dateRange.end}"
              }
              limit: 7
              orderBy: [date_DESC]
            ) {
              dimensions {
                date
              }
              sum {
                minutesViewed
              }
            }
            
            # 1-5. 시간별 시청 시간 (최근 24시간)
            hourlyStats: streamMinutesViewedAdaptiveGroups(
              filter: {
                date_geq: "${dateRange.start}"
                date_lt: "${dateRange.end}"
              }
              limit: 24
              orderBy: [ts_DESC]
            ) {
              dimensions {
                ts
              }
              count
              sum {
                minutesViewed
              }
            }
            
            # 1-6. 크리에이터별 시청 시간 (상위 10개)
            topCreators: streamMinutesViewedAdaptiveGroups(
              filter: {
                date_geq: "${dateRange.start}"
                date_lt: "${dateRange.end}"
              }
              limit: 10
              orderBy: [sum_minutesViewed_DESC]
            ) {
              dimensions {
                creator
              }
              sum {
                minutesViewed
              }
            }
          }
        }
      }
    `;
    
    const platformResponse = await fetch(GRAPHQL_ENDPOINT, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ query: platformQuery })
    });
    
    if (!platformResponse.ok) {
      throw new Error(`GraphQL API error: ${platformResponse.status} ${platformResponse.statusText}`);
    }
    
    const platformData = await platformResponse.json();
    
    // 종료 시간 기록 및 소요 시간 계산
    const endTime = performance.now();
    const executionTime = (endTime - startTime) / 1000; // 초 단위로 변환
    
    console.log(`\n단일 GraphQL 쿼리 소요 시간: ${executionTime.toFixed(2)}초`);
    
    // 2. 결과 분석
    console.log('\n2. 결과 분석');
    
    if (platformData.errors) {
      console.log('GraphQL 오류 발생:', platformData.errors);
      
      // 오류 분석
      console.log('\n2-1. 오류 분석');
      
      // 각 섹션별로 개별 쿼리 테스트
      console.log('\n2-1-1. 총 시청 시간 쿼리 테스트');
      
      const totalQuery = `
        query {
          viewer {
            accounts(filter: {
              accountTag: "${accountId}"
            }) {
              totalMinutesViewed: streamMinutesViewedAdaptiveGroups(
                filter: {
                  date_geq: "${dateRange.start}"
                  date_lt: "${dateRange.end}"
                }
                limit: 1
              ) {
                sum {
                  minutesViewed
                }
              }
            }
          }
        }
      `;
      
      const totalResponse = await fetch(GRAPHQL_ENDPOINT, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ query: totalQuery })
      });
      
      const totalData = await totalResponse.json();
      
      if (totalData.errors) {
        console.log('총 시청 시간 쿼리 오류:', totalData.errors);
      } else {
        console.log('총 시청 시간 쿼리 성공');
      }
      
      // 크리에이터별 시청 시간 쿼리 테스트
      console.log('\n2-1-2. 크리에이터별 시청 시간 쿼리 테스트');
      
      const creatorsQuery = `
        query {
          viewer {
            accounts(filter: {
              accountTag: "${accountId}"
            }) {
              topCreators: streamMinutesViewedAdaptiveGroups(
                filter: {
                  date_geq: "${dateRange.start}"
                  date_lt: "${dateRange.end}"
                }
                limit: 10
                orderBy: [sum_minutesViewed_DESC]
              ) {
                dimensions {
                  creator
                }
                sum {
                  minutesViewed
                }
              }
            }
          }
        }
      `;
      
      const creatorsResponse = await fetch(GRAPHQL_ENDPOINT, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ query: creatorsQuery })
      });
      
      const creatorsData = await creatorsResponse.json();
      
      if (creatorsData.errors) {
        console.log('크리에이터별 시청 시간 쿼리 오류:', creatorsData.errors);
        
        // 대안: 비디오 목록을 가져와서 크리에이터별로 집계
        console.log('\n2-1-3. 대안: 비디오 목록을 가져와서 크리에이터별로 집계');
        
        // 비디오 목록 가져오기
        const videosResponse = await fetch(
          `https://api.cloudflare.com/client/v4/accounts/${accountId}/stream?per_page=1000`,
          {
            headers: {
              'Authorization': `Bearer ${apiToken}`,
              'Content-Type': 'application/json'
            }
          }
        );
        
        if (!videosResponse.ok) {
          throw new Error(`API error: ${videosResponse.status} ${videosResponse.statusText}`);
        }
        
        const videosData = await videosResponse.json();
        
        if (!videosData.success) {
          throw new Error(`API error: ${videosData.errors.map((e: any) => e.message).join(', ')}`);
        }
        
        // 크리에이터별 비디오 수 집계
        const creatorVideoCounts = new Map<string, number>();
        
        for (const video of videosData.result) {
          const creator = video.creator || video.meta?.creator || video.meta?.uploaderId || 'unknown';
          
          if (!creatorVideoCounts.has(creator)) {
            creatorVideoCounts.set(creator, 0);
          }
          
          creatorVideoCounts.set(creator, creatorVideoCounts.get(creator)! + 1);
        }
        
        // 크리에이터별 비디오 수 출력
        console.log('\n크리에이터별 비디오 수:');
        
        const sortedCreators = Array.from(creatorVideoCounts.entries())
          .sort((a, b) => b[1] - a[1]);
        
        for (const [creator, count] of sortedCreators.slice(0, 10)) {
          console.log(`${creator}: ${count}개`);
        }
        
        // 비디오별 시청 시간 가져오기
        console.log('\n비디오별 시청 시간:');
        
        const videoStatsQuery = `
          query {
            viewer {
              accounts(filter: {
                accountTag: "${accountId}"
              }) {
                videoStats: streamMinutesViewedAdaptiveGroups(
                  filter: {
                    date_geq: "${dateRange.start}"
                    date_lt: "${dateRange.end}"
                  }
                  limit: 100
                  orderBy: [sum_minutesViewed_DESC]
                ) {
                  dimensions {
                    uid
                  }
                  sum {
                    minutesViewed
                  }
                }
              }
            }
          }
        `;
        
        const videoStatsResponse = await fetch(GRAPHQL_ENDPOINT, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${apiToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ query: videoStatsQuery })
        });
        
        const videoStatsData = await videoStatsResponse.json();
        
        if (videoStatsData.errors) {
          console.log('비디오별 시청 시간 쿼리 오류:', videoStatsData.errors);
        } else {
          const videoStats = videoStatsData.data.viewer.accounts[0].videoStats;
          
          // 비디오 ID와 크리에이터 매핑
          const videoCreatorMap = new Map<string, string>();
          
          for (const video of videosData.result) {
            videoCreatorMap.set(
              video.uid,
              video.creator || video.meta?.creator || video.meta?.uploaderId || 'unknown'
            );
          }
          
          // 크리에이터별 시청 시간 집계
          const creatorViewTimes = new Map<string, number>();
          
          for (const stat of videoStats) {
            const videoId = stat.dimensions.uid;
            const minutesViewed = stat.sum.minutesViewed || 0;
            const creator = videoCreatorMap.get(videoId) || 'unknown';
            
            if (!creatorViewTimes.has(creator)) {
              creatorViewTimes.set(creator, 0);
            }
            
            creatorViewTimes.set(creator, creatorViewTimes.get(creator)! + minutesViewed);
          }
          
          // 크리에이터별 시청 시간 출력
          console.log('\n크리에이터별 시청 시간 (클라이언트 측 집계):');
          
          const sortedCreatorsByViewTime = Array.from(creatorViewTimes.entries())
            .sort((a, b) => b[1] - a[1]);
          
          for (const [creator, minutes] of sortedCreatorsByViewTime.slice(0, 10)) {
            console.log(`${creator}: ${minutes}분`);
          }
        }
      } else {
        console.log('크리에이터별 시청 시간 쿼리 성공 (서버 측 사전집계)');
        console.log('\n크리에이터별 시청 시간 (상위 10개):');
        
        const creators = creatorsData.data.viewer.accounts[0].topCreators;
        
        for (const creator of creators) {
          console.log(`${creator.dimensions.creator || 'unknown'}: ${creator.sum.minutesViewed || 0}분`);
        }
      }
    } else {
      // 성공적인 응답 처리
      const data = platformData.data.viewer.accounts[0];
      
      // 2-1. 총 시청 시간
      const totalMinutesViewed = data.totalMinutesViewed[0]?.sum.minutesViewed || 0;
      console.log(`\n2-1. 총 시청 시간: ${totalMinutesViewed}분`);
      
      // 2-2. 국가별 시청 시간
      console.log('\n2-2. 국가별 시청 시간 (상위 10개):');
      
      if (data.topCountries && data.topCountries.length > 0) {
        for (const country of data.topCountries) {
          console.log(`${country.dimensions.clientCountryName || 'unknown'}: ${country.sum.minutesViewed || 0}분`);
        }
      } else {
        console.log('국가별 시청 시간 데이터 없음');
      }
      
      // 2-3. 비디오별 시청 시간
      console.log('\n2-3. 비디오별 시청 시간 (상위 10개):');
      
      if (data.topVideos && data.topVideos.length > 0) {
        for (const video of data.topVideos) {
          console.log(`${video.dimensions.uid}: ${video.sum.minutesViewed || 0}분`);
        }
      } else {
        console.log('비디오별 시청 시간 데이터 없음');
      }
      
      // 2-4. 일별 시청 시간
      console.log('\n2-4. 일별 시청 시간:');
      
      if (data.dailyStats && data.dailyStats.length > 0) {
        for (const day of data.dailyStats) {
          console.log(`${day.dimensions.date}: ${day.sum.minutesViewed || 0}분`);
        }
      } else {
        console.log('일별 시청 시간 데이터 없음');
      }
      
      // 2-5. 시간별 시청 시간
      console.log('\n2-5. 시간별 시청 시간 (최근 24시간):');
      
      if (data.hourlyStats && data.hourlyStats.length > 0) {
        for (const hour of data.hourlyStats) {
          console.log(`${hour.dimensions.ts}: ${hour.sum.minutesViewed || 0}분 (${hour.count}회)`);
        }
      } else {
        console.log('시간별 시청 시간 데이터 없음');
      }
      
      // 2-6. 크리에이터별 시청 시간
      console.log('\n2-6. 크리에이터별 시청 시간 (상위 10개):');
      
      if (data.topCreators && data.topCreators.length > 0) {
        for (const creator of data.topCreators) {
          console.log(`${creator.dimensions.creator || 'unknown'}: ${creator.sum.minutesViewed || 0}분`);
        }
      } else {
        console.log('크리에이터별 시청 시간 데이터 없음');
      }
    }
    
    // 3. 결론
    console.log('\n3. 결론');
    console.log(`- 단일 GraphQL 쿼리 소요 시간: ${executionTime.toFixed(2)}초`);
    console.log('- 플랫폼 전체 상황 데이터를 한 번에 요청 가능 여부: ' + (platformData.errors ? '일부 가능' : '가능'));
    console.log('- 크리에이터별 사전집계 데이터 제공 여부: ' + (platformData.errors && platformData.errors.some((e: any) => e.message.includes('creator')) ? '불가능 (클라이언트 측 집계 필요)' : '가능 (서버 측 사전집계)'));
    
    return {
      executionTime,
      platformOverviewSupported: !platformData.errors,
      creatorAggregationSupported: !(platformData.errors && platformData.errors.some((e: any) => e.message.includes('creator')))
    };
  } catch (error) {
    console.error('테스트 실패:', error);
    return { success: false, error };
  }
}

// 직접 실행 시 테스트 수행
// ES 모듈에서는 import.meta.url을 사용하여 현재 파일이 직접 실행되는지 확인
const isMainModule = import.meta.url.endsWith('/test-platform-overview.js') || 
                     import.meta.url.endsWith('/test-platform-overview.ts');
if (isMainModule) {
  testPlatformOverview().catch(console.error);
}

export { testPlatformOverview };
