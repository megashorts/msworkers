import { ActivityLog } from "./types";

interface Env {
  LOGS_BUCKET: R2Bucket;
  API_KEY?: string;
  PUBLIC_LOG_WRITE_KEY?: string;
}

interface ScheduledEvent {
  cron: string;
  scheduledTime: number;
  type: string;
}

// 허용된 오리진 목록
const ALLOWED_ORIGINS = [
  'https://www.megashorts.com',
  'https://megashorts.com',
  'http://localhost:3000'
];

// CORS 헤더 설정
const corsHeaders = (origin: string | null) => {
  const allowedOrigin = origin && ALLOWED_ORIGINS.includes(origin)
    ? origin
    : ALLOWED_ORIGINS[0];

  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Methods': 'GET, POST',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-API-Key',
    'Access-Control-Max-Age': '86400',
    'Access-Control-Allow-Credentials': 'true',
    'Vary': 'Origin'
  };
};

function isAllowedOrigin(origin: string | null): boolean {
  return !origin || ALLOWED_ORIGINS.includes(origin);
}

function getRequestApiKey(request: Request): string {
  return request.headers.get('X-API-Key')
    || request.headers.get('X-Log-Write-Key')
    || request.headers.get('Authorization')?.replace('Bearer ', '')
    || '';
}

function isAuthorizedAdmin(request: Request, env: Env): boolean {
  return Boolean(env.API_KEY && getRequestApiKey(request) === env.API_KEY);
}

function isAuthorizedWrite(request: Request, env: Env): boolean {
  const apiKey = getRequestApiKey(request);
  return Boolean(
    (env.API_KEY && apiKey === env.API_KEY)
    || (env.PUBLIC_LOG_WRITE_KEY && apiKey === env.PUBLIC_LOG_WRITE_KEY)
  );
}

function unauthorizedResponse(origin: string | null, message = 'Unauthorized'): Response {
  return new Response(JSON.stringify({
    success: false,
    message,
    timestamp: new Date().toISOString()
  }), {
    status: 401,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders(origin)
    }
  });
}

// 파일 압축 함수 (JSON 문자열을 압축)
async function compressJSON(jsonString: string): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const data = encoder.encode(jsonString);
  
  // CompressionStream API 사용
  const compressedStream = new ReadableStream({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    }
  }).pipeThrough(new CompressionStream('gzip'));
  
  // 압축된 데이터를 Uint8Array로 변환
  const reader = compressedStream.getReader();
  const chunks: Uint8Array[] = [];
  
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  
  // 모든 청크를 하나의 Uint8Array로 결합
  const totalLength = chunks.reduce((acc, chunk) => acc + chunk.length, 0);
  const result = new Uint8Array(totalLength);
  
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  
  return result;
}

export default {
  // 스케줄된 작업 (매일 한국 시간 자정에 실행)
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    console.log('Starting scheduled task...');
    console.log('R2 Bucket:', env.LOGS_BUCKET ? 'Available' : 'Not available');
    
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const date = yesterday.toISOString().split('T')[0];
    console.log('Processing date:', date);

    try {
      // 모든 로그 파일 조회
      console.log('Listing all log files...');
      const allFiles = await env.LOGS_BUCKET.list({
        prefix: 'logs/'
      });
      console.log('Found total files:', allFiles.objects.length);

      // 어제 날짜의 파일만 필터링
      const yesterdayFiles = allFiles.objects.filter(file => {
        const parts = file.key.split('/');
        return parts.length >= 3 && parts[2] === date;
      });
      console.log('Found yesterday files:', yesterdayFiles.length);
      console.log('File keys:', yesterdayFiles.map(f => f.key));

      // 타입별로 파일 그룹화
      const filesByType: Record<string, R2Object[]> = {};
      
      for (const file of yesterdayFiles) {
        const parts = file.key.split('/');
        if (parts.length >= 2) {
          const type = parts[1];
          if (!filesByType[type]) {
            filesByType[type] = [];
          }
          filesByType[type].push(file);
        }
      }
      
      // 각 타입별로 시간별 파일 압축
      for (const [type, files] of Object.entries(filesByType)) {
        console.log(`Processing ${files.length} files for type: ${type}`);
        
        // 시간별로 파일 그룹화
        const filesByHour: Record<string, R2Object[]> = {};
        
        for (const file of files) {
          const parts = file.key.split('/');
          if (parts.length >= 4) {
            const hour = parts[3].split('-')[0]; // 시간 부분만 추출
            if (!filesByHour[hour]) {
              filesByHour[hour] = [];
            }
            filesByHour[hour].push(file);
          }
        }
        
        // 각 시간별로 파일 압축
        for (const [hour, hourFiles] of Object.entries(filesByHour)) {
          console.log(`Processing ${hourFiles.length} files for hour: ${hour}`);
          
          // 모든 로그 수집
          const allLogs: ActivityLog[] = [];
          const processedFiles: string[] = [];
          
          for (const file of hourFiles) {
            console.log(`Reading file: ${file.key}`);
            const content = await env.LOGS_BUCKET.get(file.key);
            if (!content) {
              console.log(`No content for file: ${file.key}`);
              continue;
            }
            
            try {
              const logs = JSON.parse(await content.text());
              console.log(`Parsed ${logs.length} logs from ${file.key}`);
              allLogs.push(...logs);
              processedFiles.push(file.key);
            } catch (error) {
              console.error(`Error processing file: ${file.key}`, error);
            }
          }
          
          if (allLogs.length === 0) {
            console.log(`No logs found for ${type}/${date}/${hour}, skipping`);
            continue;
          }
          
          // 로그를 압축 JSON 파일로 저장
          console.log(`Compressing ${allLogs.length} logs for ${type}/${date}/${hour}`);
          
          // 100MB 제한을 고려하여 로그 분할
          const MAX_FILE_SIZE = 100 * 1024 * 1024; // 100MB
          const logsChunks: ActivityLog[][] = [];
          let currentChunk: ActivityLog[] = [];
          let currentSize = 0;
          
          for (const log of allLogs) {
            const logSize = JSON.stringify(log).length;
            
            // 현재 청크에 로그를 추가했을 때 최대 크기를 초과하는 경우
            if (currentSize + logSize > MAX_FILE_SIZE) {
              logsChunks.push(currentChunk);
              currentChunk = [log];
              currentSize = logSize;
            } else {
              currentChunk.push(log);
              currentSize += logSize;
            }
          }
          
          // 마지막 청크 추가
          if (currentChunk.length > 0) {
            logsChunks.push(currentChunk);
          }
          
          // 각 청크를 압축하여 저장
          for (let i = 0; i < logsChunks.length; i++) {
            const chunk = logsChunks[i];
            const fileIndex = logsChunks.length > 1 ? `-${i + 1}` : '';
            const compressedKey = `compressed/${type}/${date}/${hour}${fileIndex}.json.gz`;
            
            console.log(`Saving compressed file: ${compressedKey} with ${chunk.length} logs`);
            
            // JSON 문자열로 변환 후 압축
            const jsonString = JSON.stringify(chunk);
            const compressedData = await compressJSON(jsonString);
            
            // 압축된 데이터 저장
            await env.LOGS_BUCKET.put(compressedKey, compressedData, {
              httpMetadata: {
                contentType: 'application/gzip',
                contentEncoding: 'gzip'
              }
            });
            
            console.log(`Successfully saved compressed file: ${compressedKey}`);
          }
          
          // 압축 성공 확인
          const compressedFiles = await env.LOGS_BUCKET.list({
            prefix: `compressed/${type}/${date}/${hour}`
          });
          
          if (compressedFiles.objects.length > 0) {
            console.log(`Compression verified. Deleting ${processedFiles.length} original files`);
            
            // 원본 파일 삭제
            for (const fileKey of processedFiles) {
              console.log(`Deleting original file: ${fileKey}`);
              await env.LOGS_BUCKET.delete(fileKey);
            }
          } else {
            console.error(`Compression verification failed for ${type}/${date}/${hour}. Keeping original files.`);
          }
        }
      }

      console.log('Scheduled task completed successfully');
      return new Response('Scheduled task completed successfully');
    } catch (error) {
      console.error('Error in scheduled task:', error);
      throw error;
    }
  },

  // HTTP 요청 처리
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const origin = request.headers.get('Origin');

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders(origin) });
    }
    
    try {
      const url = new URL(request.url);

      // if (request.method === 'OPTIONS') {
      //   return new Response(null, {
      //     status: 204,
      //     headers: corsHeaders(origin)
      //   });
      // }
      
      if (!isAllowedOrigin(origin)) {
        return unauthorizedResponse(origin, 'Origin not allowed');
      }

      if (request.method === 'POST' && !isAuthorizedWrite(request, env)) {
        return unauthorizedResponse(origin);
      }

      if (request.method !== 'POST' && !isAuthorizedAdmin(request, env)) {
        return unauthorizedResponse(origin);
      }

      // scheduled 함수 직접 호출 처리
      if (url.pathname === '/__scheduled') {
        const dummyEvent: ScheduledEvent = {
          cron: '0 0 * * *',
          scheduledTime: Date.now(),
          type: 'scheduled'
        };
        return this.scheduled(dummyEvent, env, ctx);
      }

      if (request.method === 'POST') {
        console.log('Authenticated log write request:', {
          url: request.url,
          method: request.method
        });
        
        const body = await request.json() as ActivityLog | ActivityLog[];
        const logs = Array.isArray(body) ? body : [body];
        
        // UTC 시간 사용 (저장 시)
        const now = new Date();
        const date = now.toISOString().split('T')[0];
        const hour = now.getUTCHours();
        
        console.log(`로그 저장 시작: UTC 시간 ${date} ${hour}시`);

        // 타입별로 로그 분류
        const categorizedLogs: Record<string, ActivityLog[]> = {};
        for (const log of logs) {
          // 이전 버전 호환성: category -> type 변환
          const type = log.type || log.category || 'general';
          
          if (!categorizedLogs[type]) {
            categorizedLogs[type] = [];
          }
          categorizedLogs[type].push(log);
        }

        // 각 타입별로 저장
        for (const [type, typeLogs] of Object.entries(categorizedLogs)) {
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
          let existingLogs: ActivityLog[] = [];
          const existing = await env.LOGS_BUCKET.get(key);
          if (existing) {
            const parsedLogs = JSON.parse(await existing.text());
            existingLogs = Array.isArray(parsedLogs) ? parsedLogs : [parsedLogs];
          }

          // 새 로그 추가
          const newLogs = [...existingLogs, ...typeLogs];
          const newContent = JSON.stringify(newLogs);

          // 100MB 체크 (단일 파일 크기 제한)
          if (newContent.length > 100 * 1024 * 1024) {
            // 새 파일 생성
            currentFile = (parseInt(currentFile) + 1).toString();
            const newKey = `${prefix}-${currentFile}.json`;
            await env.LOGS_BUCKET.put(newKey, JSON.stringify(typeLogs));
          } else {
            // 기존 파일 업데이트
            await env.LOGS_BUCKET.put(key, newContent);
          }
        }

        return new Response(JSON.stringify({
          success: true,
          message: '로그가 성공적으로 저장되었습니다',
          timestamp: new Date().toISOString()
        }), {
          headers: {
            'Content-Type': 'application/json',
            ...corsHeaders(origin)
          }
        });
      }

      if (request.method === 'GET') {
        const url = new URL(request.url);
        const startDate = url.searchParams.get('startDate');
        const endDate = url.searchParams.get('endDate');
        const type = url.searchParams.get('type');
        const userId = url.searchParams.get('userId');
        const country = url.searchParams.get('country');

        if (!startDate || !endDate) {
          return new Response(JSON.stringify({
            success: false,
            message: '시작 날짜와 종료 날짜가 필요합니다',
            timestamp: new Date().toISOString()
          }), { 
            status: 400,
            headers: {
              'Content-Type': 'application/json',
              ...corsHeaders(origin)
            }
          });
        }

        const logs: ActivityLog[] = [];
        
        // 1. 일반 JSON 파일 조회
        const jsonPrefix = type ? `logs/${type}/` : 'logs/';
        const jsonFiles = await env.LOGS_BUCKET.list({ prefix: jsonPrefix });
        
        for (const file of jsonFiles.objects) {
          const parts = file.key.split('/');
          if (parts.length >= 3) {
            const fileDate = parts[2];
            if (fileDate >= startDate && fileDate <= endDate) {
              const content = await env.LOGS_BUCKET.get(file.key);
              if (content) {
                try {
                  const fileLogs = JSON.parse(await content.text());
                  logs.push(...fileLogs);
                } catch (error) {
                  console.error(`Error parsing JSON from ${file.key}:`, error);
                }
              }
            }
          }
        }
        
        // 2. 압축된 JSON 파일 조회
        const compressedPrefix = type ? `compressed/${type}/` : 'compressed/';
        const compressedFiles = await env.LOGS_BUCKET.list({ prefix: compressedPrefix });
        
        for (const file of compressedFiles.objects) {
          const parts = file.key.split('/');
          if (parts.length >= 3) {
            const fileDate = parts[2];
            if (fileDate >= startDate && fileDate <= endDate) {
              const content = await env.LOGS_BUCKET.get(file.key);
              if (content) {
                try {
                  // 압축 해제
                  const compressedData = await content.arrayBuffer();
                  const decompressedStream = new Response(compressedData).body
                    ?.pipeThrough(new DecompressionStream('gzip'));
                  
                  if (decompressedStream) {
                    const reader = decompressedStream.getReader();
                    const chunks: Uint8Array[] = [];
                    
                    while (true) {
                      const { done, value } = await reader.read();
                      if (done) break;
                      chunks.push(value);
                    }
                    
                    // 모든 청크를 하나의 Uint8Array로 결합
                    const totalLength = chunks.reduce((acc, chunk) => acc + chunk.length, 0);
                    const result = new Uint8Array(totalLength);
                    
                    let offset = 0;
                    for (const chunk of chunks) {
                      result.set(chunk, offset);
                      offset += chunk.length;
                    }
                    
                    // Uint8Array를 문자열로 변환
                    const decoder = new TextDecoder();
                    const jsonString = decoder.decode(result);
                    
                    // JSON 파싱
                    const fileLogs = JSON.parse(jsonString);
                    logs.push(...fileLogs);
                  }
                } catch (error) {
                  console.error(`Error processing compressed file ${file.key}:`, error);
                }
              }
            }
          }
        }

        // 필터링
        let filteredLogs = logs;
        
        if (userId) {
          filteredLogs = filteredLogs.filter(log => log.userId === userId);
        }
        
        if (country) {
          filteredLogs = filteredLogs.filter(log => log.country === country);
        }
        
        // 한국 시간으로 변환 (표시용)
        const logsWithKoreanTime = filteredLogs.map(log => {
          if (log.timestamp) {
            const utcDate = new Date(log.timestamp);
            const koreanTime = new Date(utcDate.getTime() + (9 * 60 * 60 * 1000));
            return {
              ...log,
              koreanTimestamp: koreanTime.toISOString()
            };
          }
          return log;
        });

        return new Response(JSON.stringify(logsWithKoreanTime), {
          headers: {
            'Content-Type': 'application/json',
            ...corsHeaders(origin)
          }
        });
      }

      return new Response(JSON.stringify({
        success: false,
        message: '허용되지 않은 메서드',
        timestamp: new Date().toISOString()
      }), { 
        status: 405,
        headers: {
          'Content-Type': 'application/json',
          ...corsHeaders(origin)
        }
      });
    } catch (error) {
      console.error('Error processing request:', error);
      return new Response(JSON.stringify({
        success: false,
        message: '서버 내부 오류',
        error: error instanceof Error ? error.message : String(error),
        timestamp: new Date().toISOString()
      }), { 
        status: 500,
        headers: {
          'Content-Type': 'application/json',
          ...corsHeaders(origin)
        }
      });
    }
  }
};
