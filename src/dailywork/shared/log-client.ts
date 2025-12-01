import { Env } from './types';

// 로그 캐시 - 이미 전송된 로그를 추적하기 위한 맵
// 키: 로그 타입 + 이벤트 + 날짜 (중복 방지용)
// 값: 타임스탬프 (마지막 전송 시간)
const logCache = new Map<string, number>();

/**
 * 로그를 직접 LOGS_BUCKET에 저장
 * @param type 로그 타입 ('system', 'error', 'info' 등)
 * @param event 이벤트 설명
 * @param details 로그 상세 정보
 * @param env 환경 변수
 * @param path API 경로 (기본값: '/api/logs')
 * @returns 성공 여부
 */
export async function saveLogDirectly(type: string, event: string, details: any, env: Env, path: string = '/api/logs'): Promise<boolean> {
  try {
    // 중복 로그 방지를 위한 캐시 키 생성
    // const date = details.date || new Date().toISOString().split('T')[0];
    const now = new Date();
    const formattedDate = now.toISOString().split('T')[0]; // YYYY-MM-DD
    const formattedTime = now.toISOString().split('T')[1].split('.')[0]; // HH:MM:SS
    const cacheKey = `${type}-${event}-${formattedDate}-${formattedTime}`;
    
    const currentTime = Date.now();
    const lastSent = logCache.get(cacheKey) || 0;
    // const fiveMinutes = 5 * 60 * 1000; // 5분을 밀리초로 변환
    const oneSecond = 1000; // 1초 (밀리초 변환)
    
    if (currentTime - lastSent < oneSecond) {
      console.log(`중복 로그 감지 (1초 내 중복), 저장 건너뜀: ${cacheKey} (마지막 저장: ${new Date(lastSent).toISOString()})`);
      return true;
    }
    
    // ActivityLog 인터페이스에 맞게 로그 형식 구성
    const log = {
      timestamp: new Date().toISOString(),
      type,
      method: 'POST',
      path,
      status: type === 'system' ? 200 : 500,
      event,
      ip: '127.0.0.1',
      country: 'KR',
      city: 'Seoul',
      device: {
        browser: 'Worker',
        os: 'Cloudflare',
        type: 'desktop'
      },
      request: {
        body: {
          ...details
        }
      },
      response: {
        data: {
          ...details
        },
        status: type === 'system' ? 200 : 500
      }
    };
    
    // LOGS_BUCKET이 있는지 확인
    if (env.LOGS_BUCKET) {
      try {
        // 현재 날짜와 시간 가져오기
        const now = new Date();
        // 시간대 문제 해결: UTC 기준으로 한국 시간(UTC+9) 계산
        const koreaDate = new Date(now.getTime() + (9 * 60 * 60 * 1000));
        const date = koreaDate.toISOString().split('T')[0];
        const hour = koreaDate.getUTCHours();
        
        // console.log(`한국 시간 기준 날짜: ${date}, 시간: ${hour}`);
        
        // 로그 파일 경로 생성
        const prefix = `logs/${type}/${date}/${hour}`;
        
        // 현재 시간대의 파일들 조회
        const files = await env.LOGS_BUCKET.list({ prefix });
        let currentFile = '1';
        
        if (files.objects.length > 0) {
          // 마지막 파일 찾기
          const lastFile = files.objects[files.objects.length - 1];
          const match = lastFile.key.match(/-(\d+)\.json$/);
          if (match) {
            currentFile = match[1];
          }
        }
        
        const key = `${prefix}-${currentFile}.json`;
        
        // 기존 로그 가져오기
        let existingLogs = [];
        const existing = await env.LOGS_BUCKET.get(key);
        if (existing) {
          try {
            existingLogs = JSON.parse(await existing.text());
            // console.log(`기존 로그 파일 로드 성공: ${key}, 로그 수: ${existingLogs.length}`);
          } catch (parseError) {
            console.error(`기존 로그 파일 파싱 오류: ${key}`, parseError);
            existingLogs = [];
          }
        }
        
        // 새 로그 추가
        const newLogs = [...existingLogs, log];
        const newContent = JSON.stringify(newLogs);
        
        // 5MB 체크
        if (newContent.length > 5 * 1024 * 1024) {
          // 새 파일 생성
          currentFile = (parseInt(currentFile) + 1).toString();
          const newKey = `${prefix}-${currentFile}.json`;
          await env.LOGS_BUCKET.put(newKey, JSON.stringify([log]));
          console.log(`새 로그 파일 생성: ${newKey}`);
        } else {
          // 기존 파일 업데이트
          await env.LOGS_BUCKET.put(key, newContent);
          // console.log(`기존 로그 파일 업데이트: ${key}, 총 로그 수: ${newLogs.length}`);
        }
        
        // console.log('LOGS_BUCKET에 로그 저장 성공');
        
        // 성공 시 캐시 업데이트
        logCache.set(cacheKey, now.getTime());
        
        return true;
      } catch (r2Error) {
        console.error('LOGS_BUCKET에 로그 저장 오류:', r2Error);
        return false;
      }
    } else {
      console.error('LOGS_BUCKET이 설정되지 않았습니다.');
      return false;
    }
  } catch (error) {
    console.error('로그 저장 오류:', error);
    return false;
  }
}

/**
 * 로그 워커에 로그 전송
 * @param type 로그 타입 ('system', 'error', 'info' 등)
 * @param event 이벤트 설명
 * @param details 로그 상세 정보
 * @param env 환경 변수
 * @returns 성공 여부
 */
export async function sendLogToWorker(type: string, event: string, details: any, env: Env): Promise<boolean> {
  try {
    // 중복 로그 방지를 위한 캐시 키 생성
    const date = details.date || new Date().toISOString().split('T')[0];
    const cacheKey = `${type}-${event}-${date}`;
    
    // 최근에 동일한 로그를 전송했는지 확인 (5분 이내)
    const now = Date.now();
    const lastSent = logCache.get(cacheKey) || 0;
    const fiveMinutes = 5 * 60 * 1000; // 5분을 밀리초로 변환
    
    if (now - lastSent < fiveMinutes) {
      console.log(`중복 로그 감지, 전송 건너뜀: ${cacheKey} (마지막 전송: ${new Date(lastSent).toISOString()})`);
      return true; // 이미 최근에 전송됨
    }
    
    // ActivityLog 인터페이스에 맞게 로그 형식 구성
    const log = {
      timestamp: new Date().toISOString(),
      type,
      method: 'POST',
      path: '/api/agency/views-export',
      status: type === 'system' ? 200 : 500,
      event,
      ip: '127.0.0.1',
      country: 'KR',
      city: 'Seoul',
      device: {
        browser: 'Worker',
        os: 'Cloudflare',
        type: 'desktop'
      },
      request: {
        body: {
          ...details,
          _logId: encodeURIComponent(cacheKey)  // 고유 ID 추가 (URL 인코딩)
        }
      },
      response: {
        data: {
          ...details,
          _logId: encodeURIComponent(cacheKey)  // 고유 ID 추가 (URL 인코딩)
        },
        status: type === 'system' ? 200 : 500
      }
    };
    
    try {
      // 로그 저장 시도
      console.log('로그 전송 시도:', JSON.stringify(log));
      
      // 먼저 로그 워커로 전송 시도
      let logWorkerSuccess = false;
      
      try {
        const logWorkerUrl = env.LOG_WORKER_URL || 'https://megashorts-logs.msdevcm.workers.dev';
        console.log('로그 워커 URL:', logWorkerUrl);
        
        // 환경 변수에서 로그 워커 API 키 가져오기
        const logWorkerApiKey = env.LOG_WORKER_API_KEY;
        
        if (!logWorkerApiKey) {
          console.error('LOG_WORKER_API_KEY 환경 변수가 설정되지 않았습니다.');
          return false;
        }
        
        // 로그 전송 헤더 설정 - CORS 헤더 및 인증 헤더 추가
        const headers = {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'Origin': 'https://megashorts.com',
          'Authorization': `Bearer ${logWorkerApiKey}`,
          'X-API-Key': logWorkerApiKey
        };
        
        // 타임아웃 설정 (5초)
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5000);
        
        // 로그 전송 시도
        console.log('로그 워커로 전송 시도...');
        console.log('로그 전송 헤더:', JSON.stringify(headers));
        console.log('로그 전송 본문:', JSON.stringify([log]));
        
        const response = await fetch(logWorkerUrl, {
          method: 'POST',
          headers: headers,
          body: JSON.stringify([log]),
          signal: controller.signal
        });
        
        clearTimeout(timeoutId);
        
        console.log('로그 전송 응답 상태:', response.status);
        
        // 응답 확인
        const responseText = await response.text();
        console.log('로그 전송 응답 본문:', responseText);
        
        if (response.ok) {
          logWorkerSuccess = true;
          console.log('로그 워커로 전송 성공');
        } else {
          console.error('로그 워커로 전송 실패 응답:', responseText);
        }
      } catch (error: any) {
        if (error.name === 'AbortError') {
          console.error('로그 워커로 전송 타임아웃');
        } else {
          console.error('로그 워커로 전송 오류:', error);
        }
      }
      
      // 로그 워커 전송 실패 또는 백업을 위해 R2 버킷에도 저장
      if (env.POINTS_BUCKET) {
        try {
          // 현재 날짜와 시간 가져오기
          const now = new Date();
          // 시간대 문제 해결: UTC 기준으로 한국 시간(UTC+9) 계산
          const koreaDate = new Date(now.getTime() + (9 * 60 * 60 * 1000));
          const date = koreaDate.toISOString().split('T')[0];
          const hour = koreaDate.getUTCHours();
          
          console.log(`한국 시간 기준 날짜: ${date}, 시간: ${hour}`);
          
          // 로그 파일 경로 생성
          const prefix = `logs/${type}/${date}/${hour}`;
          
          // 현재 시간대의 파일들 조회
          const files = await env.POINTS_BUCKET.list({ prefix });
          let currentFile = '1';
          
          if (files.objects.length > 0) {
            // 마지막 파일 찾기
            const lastFile = files.objects[files.objects.length - 1];
            const match = lastFile.key.match(/-(\d+)\.json$/);
            if (match) {
              currentFile = match[1];
            }
          }
          
          const key = `${prefix}-${currentFile}.json`;
          
          // 기존 로그 가져오기
          let existingLogs = [];
          const existing = await env.POINTS_BUCKET.get(key);
          if (existing) {
            try {
              existingLogs = JSON.parse(await existing.text());
              console.log(`기존 로그 파일 로드 성공: ${key}, 로그 수: ${existingLogs.length}`);
            } catch (parseError) {
              console.error(`기존 로그 파일 파싱 오류: ${key}`, parseError);
              existingLogs = [];
            }
          }
          
          // 새 로그 추가
          const newLogs = [...existingLogs, log];
          const newContent = JSON.stringify(newLogs);
          
          // 5MB 체크
          if (newContent.length > 5 * 1024 * 1024) {
            // 새 파일 생성
            currentFile = (parseInt(currentFile) + 1).toString();
            const newKey = `${prefix}-${currentFile}.json`;
            await env.POINTS_BUCKET.put(newKey, JSON.stringify([log]));
            console.log(`새 로그 파일 생성: ${newKey}`);
          } else {
            // 기존 파일 업데이트
            await env.POINTS_BUCKET.put(key, newContent);
            console.log(`기존 로그 파일 업데이트: ${key}, 총 로그 수: ${newLogs.length}`);
          }
          
          console.log('R2 버킷에 로그 저장 성공');
          
          // 성공 시 캐시 업데이트
          logCache.set(cacheKey, now.getTime());
          
          // 로그 워커 또는 R2 버킷 중 하나라도 성공하면 성공으로 간주
          return true;
        } catch (r2Error) {
          console.error('R2 버킷에 로그 저장 오류:', r2Error);
          
          // 로그 워커 전송이 성공했으면 전체 성공으로 간주
          if (logWorkerSuccess) {
            return true;
          }
          
          // 둘 다 실패하면 실패 반환
          return false;
        }
      }
      
      // R2 버킷이 없는 경우 로그 워커 성공 여부 반환
      return logWorkerSuccess;
    } catch (error) {
      console.error('로그 전송 오류:', error);
      return false;
    }
  } catch (error) {
    console.error('Error sending logs to worker:', error);
    return false;
  }
}
