// /Users/kimryan/Desktop/megashorts-logs/test-cloudflare-stream/test-server-aggregation.ts
// 용도: 클라우드플레어 스트림 API의 서버 측 집계 데이터 구조 테스트

// 테스트용 환경 변수
export const testEnv = {
  CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID || '',
  CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN || '',
};

// 클라우드플레어 GraphQL API 엔드포인트
export const GRAPHQL_ENDPOINT = 'https://api.cloudflare.com/client/v4/graphql';
export const API_BASE = 'https://api.cloudflare.com/client/v4/accounts';

// 날짜 범위 설정 (최근 30일)
export const getDateRange = (days: number = 30) => {
  const end = new Date();
  const start = new Date();
  start.setDate(start.getDate() - days);
  
  return {
    start: start.toISOString().split('T')[0],
    end: end.toISOString().split('T')[0]
  };
};

/**
 * 서버 측 집계 데이터 구조 상세 확인
 * 서버에서 제공하는 모든 집계 필드와 차원을 확인
 */
export async function testServerAggregationFields() {
  console.log('=== 1. 서버 측 집계 데이터 구조 상세 확인 ===');
  
  const dateRange = getDateRange(30); // 최근 30일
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
    
    // GraphQL 쿼리 구성 - 모든 가능한 필드와 차원 요청
    const query = `
      query {
        viewer {
          accounts(filter: {
            accountTag: "${accountId}"
          }) {
            streamMinutesViewedAdaptiveGroups(
              filter: {
                date_geq: "${dateRange.start}"
                date_lt: "${dateRange.end}"
              }
              limit: 10
            ) {
              count
              sum {
                minutesViewed
              }
              dimensions {
                date
                clientCountryName
                clientDeviceType
                clientOS
                clientBrowser
                uid
              }
            }
          }
        }
      }
    `;
    
    // GraphQL API 호출
    const response = await fetch(GRAPHQL_ENDPOINT, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ query })
    });
    
    if (!response.ok) {
      throw new Error(`GraphQL API error: ${response.status} ${response.statusText}`);
    }
    
    const data = await response.json();
    
    // 종료 시간 기록 및 소요 시간 계산
    const endTime = performance.now();
    const executionTime = (endTime - startTime) / 1000; // 초 단위로 변환
    
    // 에러 확인
    if (data.errors) {
      console.log(`GraphQL 에러 발생: ${JSON.stringify(data.errors)}`);
      return null;
    }
    
    // 결과 데이터 추출 및 출력
    const statsGroups = data.data.viewer.accounts[0].streamMinutesViewedAdaptiveGroups;
    
    console.log(`\n서버 측 집계 데이터 구조:`);
    console.log(`- API 호출 소요 시간: ${executionTime.toFixed(2)}초`);
    console.log(`- 반환된 레코드 수: ${statsGroups.length}`);
    
    if (statsGroups.length > 0) {
      console.log('\n사용 가능한 집계 필드:');
      console.log('- sum.minutesViewed: 시청 시간(분)');
      if (statsGroups[0].count !== undefined) {
        console.log('- count: 레코드 수');
      }
      
      console.log('\n사용 가능한 차원 필드:');
      const dimensions = statsGroups[0].dimensions;
      for (const [key, value] of Object.entries(dimensions)) {
        console.log(`- ${key}: ${value || '(예시 값 없음)'}`);
      }
      
      console.log('\n데이터 샘플 (첫 번째 레코드):');
      console.log(JSON.stringify(statsGroups[0], null, 2));
    }
    
    return { executionTime, fields: Object.keys(statsGroups[0]?.dimensions || {}) };
  } catch (error) {
    console.error('테스트 실패:', error);
    return null;
  }
}

// 직접 실행 시 테스트 수행
// ES 모듈에서는 import.meta.url을 사용하여 현재 파일이 직접 실행되는지 확인
const isMainModule = import.meta.url.endsWith('/test-server-aggregation.js') || 
                     import.meta.url.endsWith('/test-server-aggregation.ts');
if (isMainModule) {
  testServerAggregationFields().catch(console.error);
}
