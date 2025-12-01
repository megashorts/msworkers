// import { createClient } from '@supabase/supabase-js';
// import { Env, PaymentsQueryResult } from '../../shared/types';
// import { saveLogDirectly } from '../../shared/log-client';
// import { drizzle } from 'drizzle-orm/d1';
// // import { paymentsTable, NewPayment } from '../../shared/schema';
// import { nanoid } from 'nanoid';

// // 일일 데이터 수집
// export async function collectDailyPayments(date: string, env: Env) {
//   console.log(`Requesting daily payments collection for: ${date}`);
  
//   // D1 데이터베이스 클라이언트 초기화
//   const db = drizzle(env.DB);
  
//   try {
//     // 한국 시간 기준으로 날짜 범위 설정 (해당 날짜의 00:00:00부터 23:59:59까지)
//     // UTC+9 시간대 고려
//     const startDate = new Date(date);
//     startDate.setUTCHours(-9, 0, 0, 0); // 한국 시간 00:00:00 (UTC로는 전날 15:00:00)
    
//     const endDate = new Date(date);
//     endDate.setUTCHours(14, 59, 59, 999); // 한국 시간 23:59:59 (UTC로는 14:59:59)
    
//     console.log(`조회 날짜 범위: ${startDate.toISOString()} ~ ${endDate.toISOString()}`);
    
//     // Supabase 클라이언트 초기화
//     const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
    
//     // 결제 데이터 가져오기
//     console.log('Supabase 쿼리 시작: 결제 데이터 가져오기');

//     const { data, error: paymentsError } = await supabase
//       .from('Payment')
//       .select(`
//         id,
//         userId,
//         createdAt,
//         status,
//         amount,
//         method,
//         metadata,
//         user:userId (
//           username,
//           referredBy,
//           teamMaster
//         )
//       `)
//       .gte('createdAt', startDate.toISOString())
//       .lte('createdAt', endDate.toISOString())
//       .eq('status', 'confirm'); // 확정된 결제만 가져오기
    
//     // 타입 단언을 사용하여 명시적으로 타입 지정
//     const paymentsList = data as unknown as PaymentsQueryResult[];
    
//     if (paymentsError) {
//       throw new Error(`Supabase 쿼리 오류: ${paymentsError.message}`);
//     }
    
//     console.log(`DB 쿼리 성공: ${paymentsList.length}개의 결제 데이터 가져옴`);
    
//     // 수정1: 결제 기록이 없을 경우 이후 작업을 하지 않고 로그만 남기고 종료
//     if (paymentsList.length === 0) {
//       console.log(`${date} 날짜에 결제 기록이 없습니다.`);
      
//       // 로그 생성 및 저장
//       await saveLogDirectly('system', `${date} 결제기록 없음`, { 
//         date, 
//         message: '결제 기록이 없어 처리를 종료합니다.'
//       }, env, '/api/payments-collector/no-payments');
      
//       // 결제 기록이 없음을 나타내는 결과 반환
//       return {
//         date,
//         status: 'no_data',
//         message: '결제 기록이 없어 처리를 종료합니다.'
//       };
//     }
    
//     // 1. 추천인과 팀마스터의 유저네임 추출
//     const referrerUsernames = paymentsList
//       .map(payment => payment.user?.referredBy)
//       .filter(username => username !== null && username !== undefined) as string[];
    
//     const masterUsernames = paymentsList
//       .map(payment => payment.user?.masterName)
//       .filter(username => username !== null && username !== undefined) as string[];
    
//     // 2. 중복 제거
//     const uniqueUsernames = [...new Set([...referrerUsernames, ...masterUsernames])];
    
//     // 3. 유저네임으로 ID 조회
//     const { data: usernameToIdData, error: usernameToIdError } = await supabase
//       .from('users')
//       .select('id, username')
//       .in('username', uniqueUsernames);
    
//     if (usernameToIdError) {
//       throw new Error(`추천인 및 팀마스터 ID 조회 오류: ${usernameToIdError.message}`);
//     }
    
//     // 4. 유저네임 → ID 맵 생성
//     const usernameToIdMap = new Map(usernameToIdData.map(user => [user.username, user.id]));
    
//     // 5. 결제 데이터 변환 (추천인과 팀마스터 ID 추가)
//     const formattedPayments = paymentsList.map(payment => {
//       const referrerUsername = payment.user?.referredBy || null;
//       const masterUsername = payment.user?.masterName || null;
      
//       return {
//         id: payment.id,
//         userId: payment.userId,
//         username: payment.user?.username || 'unknown',
//         createdAt: payment.createdAt,
//         status: payment.status,
//         amount: payment.amount,
//         method: payment.method,
//         metadata: payment.metadata,
//         referrerUsername: referrerUsername,
//         referrerId: referrerUsername ? usernameToIdMap.get(referrerUsername) || null : null,
//         masterUsername: masterUsername,
//         masterId: masterUsername ? usernameToIdMap.get(masterUsername) || null : null
//       };
//     });
    
//     // 6. 팀마스터-추천인-사용자 계층 구조로 그룹화
//     // 먼저 사용자별로 결제 데이터 그룹화
//     const userPayments: Record<string, any> = {};
    
//     formattedPayments.forEach(payment => {
//       const userId = payment.userId;
      
//       if (!userPayments[userId]) {
//         userPayments[userId] = {
//           userId: userId,
//           username: payment.username,
//           referrerUsername: payment.referrerUsername,
//           referrerId: payment.referrerId,
//           masterUsername: payment.masterUsername,
//           masterId: payment.masterId,
//           totalAmount: 0,
//           payments: []
//         };
//       }
      
//       userPayments[userId].totalAmount += payment.amount;
//       userPayments[userId].payments.push({
//         id: payment.id,
//         createdAt: payment.createdAt,
//         status: payment.status,
//         amount: payment.amount,
//         method: payment.method,
//         metadata: payment.metadata
//       });
//     });
    
//     // 추천인별로 사용자 그룹화
//     const referrerUsers: Record<string, any> = {};
    
//     Object.values(userPayments).forEach(user => {
//       const referrerKey = user.referrerUsername || 'unknown';
      
//       if (!referrerUsers[referrerKey]) {
//         referrerUsers[referrerKey] = {
//           referrerId: user.referrerId,
//           referrerUsername: user.referrerUsername || 'unknown',
//           masterUsername: user.masterUsername,
//           masterId: user.masterId,
//           totalAmount: 0,
//           users: [] 
//         };
//       }
      
//       referrerUsers[referrerKey].totalAmount += user.totalAmount;
//       referrerUsers[referrerKey].users.push(user);
//     });
    
//     // 팀마스터별로 추천인 그룹화
//     const masterReferrers: Record<string, any> = {};
    
//     Object.values(referrerUsers).forEach(referrer => {
//       const masterKey = referrer.masterUsername || 'unknown';
      
//       if (!masterReferrers[masterKey]) {
//         masterReferrers[masterKey] = {
//           masterId: referrer.masterId,
//           masterUsername: referrer.masterUsername || 'unknown',
//           totalAmount: 0,
//           referrers: []
//         };
//       }
      
//       masterReferrers[masterKey].totalAmount += referrer.totalAmount;
//       masterReferrers[masterKey].referrers.push(referrer);
//     });
    
//     // 7. 최종 결과 객체 생성
//     const result = {
//       date,
//       totalPayments: paymentsList.length,
//       totalAmount: formattedPayments.reduce((sum, payment) => sum + payment.amount, 0),
//       masters: Object.values(masterReferrers)
//     };
    
//     // 수정2: D1 데이터베이스에 결제 기록 저장
//     try {
//       console.log(`D1 데이터베이스에 결제 기록 저장 시작`);
      
//       // 기존 데이터를 D1 형식으로 변환
//       const d1Payments: NewPayment[] = formattedPayments.map(payment => ({
//         id: payment.id, // 기존 ID 사용
//         date: date,
//         userId: payment.userId,
//         username: payment.username,
//         amount: payment.amount,
//         method: typeof payment.method === 'object' ? JSON.stringify(payment.method) : (payment.method || ''),
//         status: payment.status,
//         metadata: typeof payment.metadata === 'object' ? JSON.stringify(payment.metadata) : (payment.metadata || ''),
//         referrerId: payment.referrerId || null,
//         referrerUsername: payment.referrerUsername || null,
//         masterUsername: payment.masterUsername || null,
//         masterId: payment.masterId || null,
//         createdAt: payment.createdAt,
//         rawData: JSON.stringify(payment) // 원본 데이터를 JSON 문자열로 저장
//       }));
      
//       // 배치 삽입 (한 번에 여러 레코드 삽입)
//       if (d1Payments.length > 0) {
//         await db.insert(paymentsTable).values(d1Payments);
//         console.log(`D1 데이터베이스에 ${d1Payments.length}개의 결제 기록 저장 완료`);
//       }
      
//       // 워커에서 R2에 JSON 파일 저장
//       // 새로운 파일 경로 생성
//       const dateObj = new Date(date);
//       const year = dateObj.getFullYear();
//       const month = String(dateObj.getMonth() + 1).padStart(2, '0');
//       const day = String(dateObj.getDate()).padStart(2, '0');
      
//       // 새 폴더 경로 생성 (연-월)
//       const folderPath = `daily/${year}-${month}`;
//       const newFilePath = `${folderPath}/${year}-${month}-${day}-payments.json`;
      
//       console.log(`R2에 파일 저장 시작: ${newFilePath}`);
      
//       // R2 버킷에 데이터 저장
//       await env.POINTS_BUCKET.put(newFilePath, JSON.stringify(result));
      
//       console.log(`R2에 파일 저장 완료: ${newFilePath}`);
      
//       // 로그 생성 및 저장
//       await saveLogDirectly('system', `${date} 결제 데이터 저장`, { 
//         date, 
//         success: true,
//         filePath: newFilePath,
//         recordCount: paymentsList.length,
//         dbRecordCount: d1Payments.length
//       }, env, '/api/payments-collector/save');
      
//       // // 수정3: 추가 워커 호출
//       // try {
//       //   console.log(`추가 워커 호출 시작`);
        
//       //   // 추가 워커 호출
//       //   const additionalWorkerResponse = await fetch('https://abc.msdevcm.workers.dev', {
//       //     method: 'POST',
//       //     headers: {
//       //       'Content-Type': 'application/json',
//       //     },
//       //     body: JSON.stringify({ date }),
//       //   });
        
//       //   const additionalWorkerResult = await additionalWorkerResponse.json() as { success: boolean, data?: any };
        
//       //   console.log(`추가 워커 호출 결과:`, additionalWorkerResult);
        
//       //   // 로그 생성 및 저장
//       //   await saveLogDirectly('system', `${date} 추가 워커 호출 완료`, { 
//       //     date, 
//       //     success: additionalWorkerResult.success || false,
//       //     result: additionalWorkerResult
//       //   }, env, '/api/payments-collector/additional-worker-call');
//       // } catch (additionalWorkerError) {
//       //   console.error('추가 워커 호출 오류:', additionalWorkerError);
        
//       //   // 로그 생성 및 저장 (오류는 아님)
//       //   await saveLogDirectly('system', `${date} 추가 워커 호출 실패`, { 
//       //     date, 
//       //     error: String(additionalWorkerError)
//       //   }, env, '/api/payments-collector/additional-worker-error');
//       // }
      
//       // 성공 결과 반환
//       return {
//         date,
//         status: 'success',
//         filePath: newFilePath,
//         recordCount: paymentsList.length,
//         dbRecordCount: d1Payments.length
//       };
//     } catch (r2Error) {
//       console.error('R2 저장 오류:', r2Error);
      
//       // 로그 생성 및 저장
//       await saveLogDirectly('error', `${date}.json R2 저장 실패`, { 
//         date, 
//         error: String(r2Error)
//       }, env, '/api/payments-collector/r2-error');
      
//       throw new Error(`R2 저장 오류: ${String(r2Error)}`);
//     }
//   } catch (error: any) {
//     console.error(`Error in collectDailyPayments for ${date}:`, error);
    
//     // 오류 로그 생성 및 저장
//     await saveLogDirectly('error', `${date}.json 결제 데이터 저장 실패`, { 
//       date, 
//       error: error.message || String(error),
//       stack: error.stack
//     }, env, '/api/payments-collector/general-error');
    
//     // 오류 다시 던지기
//     throw error;
//   }
// }
