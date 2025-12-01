// manager.ts 파일 수정
import { Env } from '../../shared/types';
import { saveLogDirectly } from '../../shared/log-client';

// 워커 타입 정의 - 순차적으로 실행할 워커 타입들
export type WorkerType = 'viewgroup' | 'payments-collector';

// 워커 정보 인터페이스 - 각 워커의 정보를 담는 인터페이스
interface WorkerInfo {
  name: string;        // 워커 이름 (한글)
  url: string;         // 워커 URL
  endpoint: string;    // 워커 엔드포인트
  nextWorker?: WorkerType; // 다음에 실행할 워커 타입
}

interface WorkerResponse {
  data: {
    status: 'continue' | 'success';
    lastId?: string;
  };
}

// 워커 정보 맵 - 각 워커 타입별 정보
export const WORKER_INFO: Record<WorkerType, WorkerInfo> = {
  // 시청 기록 그룹화 워커 - 시청 기록을 그룹화하여 처리
  'viewgroup': {
    name: '시청 기록 그룹화 워커',
    url: 'https://viewgroup.msdevcm.workers.dev',
    endpoint: '/collect-daily-views',
    nextWorker: 'payments-collector' // 다음에 결제 기록 수집 워커 실행
  },
  // 결제 기록 수집 워커 - 결제 기록을 수집하여 처리 (이미 존재하는 워커)
  'payments-collector': {
    name: '결제 기록 수집 워커',
    url: 'https://payments-collector-worker.msdevcm.workers.dev',
    endpoint: '/collect-daily-payments'
    // 다음 워커가 없으므로 nextWorker 속성 없음
  }
};

/**
 * 워커 관리 함수 - 워커 실행 순서를 관리하는 함수
 * @param date 처리할 날짜
 * @param startWorker 시작할 워커 타입
 * @param env 환경 변수
 * @returns 처리 결과
 */
export async function manageWorkers(date: string, startWorker: string, env: Env) {
  console.log(`워커 관리 시작: 날짜=${date}, 시작 워커=${startWorker}`);
  
  // 시작 워커 타입 검증
  const workerType = startWorker as WorkerType;
  if (!WORKER_INFO[workerType]) {
    throw new Error(`유효하지 않은 워커 타입: ${startWorker}`);
  }
  
  // 워커 정보 가져오기
  const workerInfo = WORKER_INFO[workerType];
  
  try {
    // 워커 실행 시작 시간 기록
    const startTime = Date.now();
    
    // 워커 실행 로그 저장
    await saveLogDirectly('system', `${workerInfo.name} 실행 시작`, {
      date,
      workerType,
      startTime: new Date(startTime).toISOString()
    }, env, '/api/workers-manager/worker-start');
    
    // 워커 직접 실행
    const result = await executeWorker(date, workerType, null, env);
    
    // 성공 결과 반환
    return result;
  } catch (error) {
    console.error(`워커 관리 오류:`, error);
    
    // 오류 로그 저장
    await saveLogDirectly('error', `${workerInfo.name} 실행 오류`, {
      date,
      workerType,
      error: error instanceof Error ? error.message : String(error)
    }, env, '/api/workers-manager/worker-error');
    
    throw error;
  }
}

/**
 * 워커 실행 함수 - 실제로 워커를 호출하는 함수
 * @param date 처리할 날짜
 * @param workerType 워커 타입
 * @param lastId 마지막으로 처리한 ID (페이지네이션용)
 * @param env 환경 변수
 * @returns 처리 결과
 */
async function executeWorker(date: string, workerType: WorkerType, lastId: string | null, env: Env) {
  // 워커 정보 가져오기
  const workerInfo = WORKER_INFO[workerType];
  if (!workerInfo) {
    throw new Error(`유효하지 않은 워커 타입: ${workerType}`);
  }
  
  // 워커 URL 생성 및 호출
  const workerUrl = new URL(workerInfo.endpoint, workerInfo.url);
  
  // 요청 본문 생성
  const requestBody: Record<string, any> = { date };
  
  // lastId가 있으면 요청 본문에 추가
  if (lastId) {
    requestBody.lastId = lastId;
  }
  
  console.log(`워커 호출: ${workerUrl.toString()}, 요청 본문:`, requestBody);
  
  // HTTP 방식의 서비스 바인딩 요청 생성
  // const request = new Request('https://payments-collector-worker.msdevcm.workers.dev/collect-payments', {
  const request = new Request(workerUrl.toString(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(requestBody)
  });
  
  // HTTP 방식의 서비스 바인딩 호출
  const response = await env.VIEWGROUP.fetch(request);
  
  // if (response.ok) {
  //   const result = await response.json();
  //   console.log('HTTP 방식 결제 데이터 수집 워커 호출 결과:', result);
  // } else {
  //   console.error('HTTP 방식 결제 데이터 수집 워커 호출 실패:', await response.text());
  // }

  // // HTTP 요청 보내기
  // const response = await fetch(workerUrl.toString(), {
  //   method: 'POST',
  //   headers: {
  //     'Content-Type': 'application/json',
  //     'Accept': 'application/json',
  //     'X-Worker-Source': 'workers-manager'
  //   },
  //   body: JSON.stringify(requestBody)
  // });
  
  // 응답 확인
  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`워커 호출 실패 (${response.status}): ${errorText}`);
  }
  
  // 응답 파싱
  const responseData = await response.json() as WorkerResponse;
  console.log(`워커 응답:`, responseData);
  
  // 응답 상태가 'continue'이면 다음 페이지 처리를 위해 큐에 메시지 추가
  if (responseData.data.status === 'continue' && responseData.data.lastId) {
    // 큐에 다음 페이지 처리 메시지 추가
    await addToQueue({
      date,
      workerType,
      lastId: responseData.data.lastId,
      action: 'process'
    }, env);
    
    return {
      date,
      workerType,
      status: 'continue',
      lastId: responseData.data.lastId,
      message: `${workerInfo.name} 계속 실행 중, 다음 페이지 처리를 위해 큐에 메시지 추가함`
    };
  } else if (responseData.data.status === 'success') {
    // 현재 워커 작업 완료 - 다음 워커가 있으면 큐에 메시지 추가
    if (workerInfo.nextWorker) {
      // 다음 워커 실행을 위해 큐에 메시지 추가
      await addToQueue({
        date,
        workerType: workerInfo.nextWorker,
        action: 'process'
      }, env);
      
      return {
        date,
        workerType,
        status: 'complete',
        nextWorker: workerInfo.nextWorker,
        message: `${workerInfo.name} 실행 완료, 다음 워커(${WORKER_INFO[workerInfo.nextWorker].name}) 실행을 위해 큐에 메시지 추가함`
      };
    } else {
      // 모든 워커 실행 완료 - 더 이상 실행할 워커가 없음
      return {
        date,
        workerType,
        status: 'complete',
        message: `${workerInfo.name} 실행 완료, 모든 워커 실행이 완료되었습니다.`
      };
    }
  } else {
    // 예상치 못한 응답 상태
    throw new Error(`예상치 못한 워커 응답 상태: ${JSON.stringify(responseData)}`);
  }
}

/**
 * 워커 실행 함수 - 큐를 통해 워커를 호출하는 함수
 * @param date 처리할 날짜
 * @param workerType 워커 타입
 * @param lastId 마지막으로 처리한 ID (페이지네이션용)
 * @param env 환경 변수
 * @returns 처리 결과
 */
// async function executeWorker(date: string, workerType: WorkerType, lastId: string | null, env: Env) {
//     // 워커 정보 가져오기
//     const workerInfo = WORKER_INFO[workerType];
//     if (!workerInfo) {
//       throw new Error(`유효하지 않은 워커 타입: ${workerType}`);
//     }
    
//     try {
//       // 워커 관리자 큐 사용 - 모든 워커 타입에 대해 동일한 큐 사용
//       const queue = env.WORKERS_MANAGER_QUEUE;
      
//       // 큐 객체 검증
//       if (!queue) {
//         throw new Error('WORKERS_MANAGER_QUEUE가 설정되지 않았습니다.');
//       }
      
//       // 메시지 생성
//       const message = {
//         date,
//         workerType,
//         lastId: lastId || undefined,
//         action: 'process'
//       };
      
//       console.log(`${workerInfo.name}에 큐 메시지 전송: ${JSON.stringify(message)}`);
      
//       // 큐에 메시지 추가
//       await queue.send(message);
      
//       // 큐 메시지 전송 결과 반환
//       return {
//         date,
//         workerType,
//         status: 'queued',
//         message: `${workerInfo.name} 실행 요청이 큐에 추가되었습니다.`
//       };
//     } catch (error) {
//       console.error(`워커 실행 오류:`, error);
//       throw error;
//     }
//   }

/**
 * 큐 처리 함수 - 클라우드플레어 큐에서 메시지를 받아 처리하는 함수
 * @param message 큐 메시지
 * @param env 환경 변수
 * @returns 처리 결과
 */
export async function processQueue(message: any, env: Env) {
  console.log(`큐 메시지 처리:`, message);
  
  // 메시지에서 필요한 정보 추출
  const { date, workerType, lastId, action } = message;
  
  // 날짜 검증
  if (!date) {
    throw new Error('날짜가 지정되지 않았습니다.');
  }
  
  // 워커 타입 검증
  if (!workerType) {
    throw new Error('워커 타입이 지정되지 않았습니다.');
  }
  
  // 워커 정보 가져오기
  const workerInfo = WORKER_INFO[workerType as WorkerType];
  if (!workerInfo) {
    throw new Error(`유효하지 않은 워커 타입: ${workerType}`);
  }
  
  try {
    // 워커 실행 시작 시간 기록
    const startTime = Date.now();
    
    // 워커 실행 로그 저장
    await saveLogDirectly('system', `${workerInfo.name} 큐 처리 시작`, {
      date,
      workerType,
      lastId,
      action,
      startTime: new Date(startTime).toISOString()
    }, env, '/api/workers-manager/queue-process-start');
    
    if (action === 'process') {
      // 워커 직접 실행
      const result = await executeWorker(date, workerType as WorkerType, lastId || null, env);
      
      // 워커 실행 완료 시간 기록
      const endTime = Date.now();
      const executionTime = endTime - startTime;
      
      // 워커 실행 완료 로그 저장
      await saveLogDirectly('system', `${workerInfo.name} 큐 처리 완료`, {
        date,
        workerType,
        lastId,
        executionTime,
        result
      }, env, '/api/workers-manager/queue-process-complete');
      
      return result;
    } else {
      throw new Error(`지원되지 않는 액션 타입: ${action}`);
    }
  } catch (error) {
    console.error(`큐 처리 오류:`, error);
    
    // 오류 로그 저장
    await saveLogDirectly('error', `${workerInfo.name} 큐 처리 오류`, {
      date,
      workerType,
      lastId,
      error: error instanceof Error ? error.message : String(error)
    }, env, '/api/workers-manager/queue-process-error');
    
    throw error;
  }
}

/**
 * 큐에 메시지 추가 - 클라우드플레어 큐에 메시지를 추가하는 함수
 * @param message 큐 메시지
 * @param env 환경 변수
 */
async function addToQueue(message: any, env: Env) {
  try {
    // 큐 객체 가져오기
    const queue = env.WORKERS_MANAGER_QUEUE;
    
    // 큐 객체 검증
    if (!queue) {
      throw new Error('WORKERS_MANAGER_QUEUE가 설정되지 않았습니다.');
    }
    
    // 큐에 메시지 추가
    await queue.send(message);
    
    console.log(`큐에 메시지 추가 성공:`, JSON.stringify(message));
  } catch (error) {
    console.error(`큐에 메시지 추가 오류:`, error);
    throw error;
  }
}