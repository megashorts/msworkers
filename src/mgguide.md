# MegaShorts Manual
---
## Part I. NEXT 
넥스트의 주요 기능별 구조  

### Post 관련
- src/components/posts/editor/PostEditor.tsx : 포스트 작성 및 수정시의 메인 기본폼 
- src/components/posts/editor/actions.ts : DB 쓰기/읽기, 인증, 외부 API 호출 등 권한이 필요한 무거운 로직을 서버에서만 수행
- src/components/posts/editor/mutations.ts : React Query로 actions.ts의 submitPost() 호출. UI 상태 업데이트 및 페이지 이동 등 후처리
 
## Part II. Worker  

> 1번 시청기록 그룹화 워커 - src/dailywork/workers/viewgroup/index.ts
>
> 2번 유료시청기록 포스트반영 워커 - src/dailywork/workers/postdata/index.ts
>
> 3번 유료시청기록 영업팀반영 워커 - src/dailywork/workers/viewcountteam/index.ts

### 시청기록 그룹화 워커 - src/dailywork/workers/viewgroup/index.ts
- 시간관리
1. 수동테스트 실행시 시스템 시간은 UTC지만, 사용자가 지정한 날짜 입력은 한국 시간(KST) 기준의 날짜여야 의도한 데이터가 처리됨. 후속 워커(POSTDATA_WORKER)를 이 날짜 기준으로 호출
2. 스케쥴 자동실행시 항상 KST 기준 어제 날짜를 내부적으로 구하여 어제 날짜를 처리함. UTC 기준으로는 오늘 15시 지나야 오늘이 되는방식. 후속 워커에도 동일한 어제 날짜가 넘어감

- 로직 : 요청일 기준 전일의 슈파베이스 원본 시청기록 디비로부터 시청기록을 그룹화하여 D1 디비 grouped_views 테이블에 삽입 후 시청기록 유무와 상관없이 포스트데이터워커를 바인딩방식으로 호출

- 수동테스트 : 
```
curl -X POST https://viewgroup.msdevcm.workers.dev/collect-daily-views \
  -H "Content-Type: application/json" \
  -d '{"date": "2025-05-23"}'
```

### 유료시청 포스트별 카운트 워커 src/dailywork/workers/postdata/index.ts  
- 로직
1. 관리자가 /record-daily-views 엔드포인트를 수동으로 호출. processPostDataCollection(…)가 계속 데이터가 남아 있다면 → 다음 배치 작업을 위해 Cloudflare Queue에 read 메시지를 보냄
2. collectPostStats() 호출 → 그룹화된 시청기록 집계. queryDate가 "2025-07-17"이라면 KST 기준 "2025-07-16"을 처리
3. collectPostStats은 groupedViewsTable에서 QUERY_BATCH_SIZE 만큼씩 시청기록을 가져와서 postId별로 정리하고 각 포스트의 통계를 계산후 일정 수량(BULK_WRITE_SIZE)마다 청크를 만들어 write 메시지로 Queue에 전송하는 로직으로 결국 2000개 데이터를 가져와서 40개씩 50청크로 나눔
4. 각 청크를 write 메시지로 Queue에 전송
5. Queue가 자동으로 50번 워커 실행하여 각각의 청크를 D1에 저장
	- Cloudflare Queue - queue()
    	- 읽기 모드 (mode: "read")
		다시 collectPostStats()를 실행해서 다음 데이터를 가져오고 청크로 나눔
		더 처리할 데이터가 있으면 다시 read 메시지를 큐에 보냄 → 재귀적으로 반복
    	- 쓰기 모드 (mode: "write")
		processWriteChunk() 호출 → 청크 데이터를 D1에 저장
6. 실패한 청크는 R2에 저장
7. 집계 완료 후 다음 워커 호출 (viewcountteam-worker)

- 수동테스트 : viewgroup호출로 포스트 자동호출까지 테스트
    ```
    curl -X POST https://viewgroup.msdevcm.workers.dev/collect-daily-views \
        -H "Content-Type: application/json" \
        -d '{"date": "2025-07-18"}' 
    ``` 

### 클라우드플레어 통계 cfstats-worker
공식 문서를 바탕으로 클라우드플레어 스트림 분석통계는 다음과 같이 정리할 수 있습니다:
- 현재 제공되는 통계비디오 재생 시간 (minutesViewed)만 제공되며 다음 기준으로 데이터를 조회할 수 있습니다 : 
날짜/시간 (date, datetime), 국가 (clientCountryName), 비디오 ID (uid) 
- 데이터 제한사항
데이터 보관 기간 : 90일  /  쿼리 간격 제한 : 31일
- cfstat-worker, 포스트워커와 그룹시청기록 워커는 queryDate가 "2025-07-17"이라면 KST 기준 "2025-07-16"을 처리
- Cloudflare API는 UTC 시간 기준으로 동작하므로 parseKSTDate()로 KST 자정 → UTC 시각 변환 후 API 호출. KST 자정: 2025-08-10 00:00 (GMT+9)이면 이를 UTC 값(2025-08-09T15:00:00.000Z)을 Cloudflare GraphQL API에 전달
- 날짜는 targetWeek가 있으면 그걸 우선 사용, 없으면 date 사용, 둘 다 없으면 오늘 날짜 사용



공식 문서를 바탕으로 클라우드플레어 스트림 분석통계는 비디오 재생 시간 (minutesViewed)만 제공되며 날짜/시간 (date, datetime), 국가 (clientCountryName), 비디오 ID (uid)  기준으로 데이터를 조회할 수 있다고 하고 제한사항은 데이터 보관 기간은 90일이고 쿼리 간격 제한은 31일이야. 그러니 지금까지 너가 알려준건 다 병신쓰레기같은 내용이고 전부다 다시 수정해야해. 스트림 분석통계를 통해서는 일/주/월 조회시 거기에 맞는 total_minutes(재생시간합)을 가져오고 나라별로 재생시간이 높은 순으로 top_countries에 [{"country":"KR","minutes":12},{"country":"SG","minutes”:0}]이런식으로 저장하고 하루치를 조회할 경우엔 request_list에는 시간대별 재생시간합을 {"2025-07-13T23”:1}이런식으로 저장하고 전주나 전월을 요청할 경우 request_list에는 {"2025-07-13":22} 이런식으로 일자별 재생시간합을 저장해야해. 현재의 기존코드는 아래 첨부할께. 업로더조회요청시에도 디비저장이 없지만 요청값을 받환하는 형식은 위 관리자용 워커와 같은 형식으로 요청할때 전달된 크리에이터의 유저네임만 식별하여 해당 클리에이터의 컨텐츠들의 정보만 통계정리하여 관리자용 워커처럼 응답하되 실시간 응답해준다는것만 다른거야