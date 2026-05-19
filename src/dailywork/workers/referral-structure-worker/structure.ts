import { createClient } from '@supabase/supabase-js';
import { drizzle } from 'drizzle-orm/d1';
import { Env } from '../../shared/types';
import { referralStructureTable } from '../../shared/schema';
import { eq, and, like, sql } from 'drizzle-orm';
import {
  ReferralStructureData,
  UserInfo,
  SyncResponse,
} from './referral-structure-types';
import { saveLogDirectly } from '../../shared/log-client';

// 추천인 구조 테이블 관리 클래스
export class ReferralStructureManager {
  private db;
  private supabase;
  // private usernameToIdCache = new Map<string, string>();
  private usernameToReferrerCache = new Map<string, string>();

  constructor(private env: Env) {
    this.db = drizzle(env.DB);
    this.supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  }

  // 팀마스터 ID로 사용자 정보 조회
  // private async getUsersByMasterId(masterId: string): Promise<UserInfo[]> {
  //   console.log(`팀마스터 ID로 사용자 조회: ${masterId}`);
    
  //   const { data, error } = await this.supabase
  //     .from('users')
  //     .select('id, username, referredBy, teamMaster')
  //     .eq('teamMaster', masterId);
    
  //   if (error) {
  //     throw new Error(`Supabase 쿼리 오류: ${error.message}`);
  //   }
    
  //   return data as UserInfo[];
  // }

  // 사용자 ID로 사용자 정보 조회
  private async getUserById(userId: string): Promise<UserInfo | null> {
    console.log(`사용자 ID로 사용자 조회: ${userId}`);
    
    const { data, error } = await this.supabase
      .from('users')
      .select('id, username, referredBy, teamMaster')
      .eq('id', userId)
      .single();
    
    if (error) {
      if (error.code === 'PGRST116') {
        return null; // 사용자가 없는 경우
      }
      throw new Error(`Supabase 쿼리 오류: ${error.message}`);
    }
    
    return data as UserInfo;
  }

  // 상위 추천인 체인 구성 (캐시 활용)
  private async buildUplineChain(user: UserInfo): Promise<string> {
    console.log(`[DEBUG] Building upline chain for user ${user.username} (ID: ${user.id})`);

    let uplineChain = '/'; // 루트 경로로 시작
    let currentId = user.referredBy;
    
    while (currentId && currentId !== user.teamMaster) {
      // 캐시에서 사용자 정보 확인
      let nextReferrer = this.usernameToReferrerCache.get(currentId);
      
      if (nextReferrer === undefined) {
        // 캐시에 없으면 DB에서 조회
        const referrer = await this.getUserById(currentId);
        if (!referrer) break;
        
        nextReferrer = referrer.referredBy || '';
        
        // 캐시에 저장
        this.usernameToReferrerCache.set(currentId, nextReferrer);
      }
      
      // ID를 경로에 추가
      uplineChain += `${currentId}/`;
      currentId = nextReferrer || null;
    }
    
    // 팀마스터 ID 추가 (필요한 경우)
    if (user.teamMaster && currentId === user.teamMaster) {
      uplineChain += `${user.teamMaster}/`;
    }
    
    return uplineChain;
  }

  // 추천인 구조 데이터 생성
  private async createReferralStructure(user: UserInfo): Promise<ReferralStructureData> {
    console.log(`추천인 구조 데이터 생성: ${user.username}`);
    
    // 상위 추천인 체인 구성
    const uplineChain = await this.buildUplineChain(user);
    
    // 하위 추천인 목록 구성
    // const downlineUsers = await this.buildDownlineUsers(user.id);
    const downlineUsers: any[] = [];
    
    // 마스터 사용자명 조회
    let masterUsername = '';
    if (user.teamMaster) {
    const master = await this.getUserById(user.teamMaster);
      masterUsername = master?.username || '';
    }

    const now = new Date().toISOString();

    // uplineDepth 계산: 팀마스터는 0, 직속 영업자는 1, 그 이하는 체인 길이에 따라 증가
    let uplineDepth = 0;

      // 팀마스터가 아닌 경우. .split('/')으로 /제거하고 .filter(id => id.length > 0)으로 앞뒤에 빈 값("") 제거
    const ids = uplineChain.split('/').filter(id => id.length > 0);
    uplineDepth = ids.length;

    const totalDownlineViews = 0;
    const directViews = 0;
    const getDirectPoint = 0;
    const getDownlinePoint = 0;

    console.log(`사용자 ${user.username}의 uplineChain: ${uplineChain}`);
    console.log(`사용자 ${user.username}의 uplineDepth: ${uplineDepth}`);
    console.log(`사용자 ${user.username}의 ids: ${ids}`);
    
    return {
      userId: user.id, 
      username: user.username,
      masterId: user.teamMaster || '',
      masterUsername,
      level: uplineDepth + 1,
      uplineDepth,
      uplineChain,
      downlineUsers,
      downlineMemberCount: downlineUsers.length,
      directViews,                
      totalDownlineViews,
      getDirectPoint,          
      getDownlinePoint,
      updatedAt: now,
      createdAt: now
    };
  }

  // 추천인 구조 데이터 저장
  private async saveReferralStructure(data: ReferralStructureData): Promise<void> {
    console.log(`추천인 구조 데이터 저장: ${data.username}`);
    
    await this.db.insert(referralStructureTable).values({
      userId: data.userId,
      username: data.username,
      masterId: data.masterId,
      masterUsername: data.masterUsername,
      level: data.level,
      uplineDepth: data.uplineDepth,
      uplineChain: data.uplineChain, 
      downlineUsers: JSON.stringify(data.downlineUsers),
      downlineMemberCount: data.downlineMemberCount,
      directViews: data.directViews,
      // totalDownlinePayments: data.totalDownlinePayments,
      totalDownlineViews: data.totalDownlineViews,
      getDirectPoint: data.getDirectPoint,
      getDownlinePoint: data.getDownlinePoint,
      updatedAt: data.updatedAt,
      createdAt: data.createdAt
    });
  }

  // 추천인 구조 데이터 업데이트
  // private async updateReferralStructure(data: ReferralStructureData): Promise<void> {
  //   console.log(`추천인 구조 데이터 업데이트: ${data.username}`);
    
  //   await this.db.update(referralStructureTable)
  //     .set({
  //       username: data.username,
  //       masterUsername: data.masterUsername,
  //       level: data.level,
  //       uplineDepth: data.uplineDepth,
  //       uplineChain: data.uplineChain,
  //       downlineUsers: JSON.stringify(data.downlineUsers),
  //       downlineMemberCount: data.downlineMemberCount,
  //       updatedAt: data.updatedAt
  //     })
  //     .where(and(
  //       eq(referralStructureTable.userId, data.userId),
  //       eq(referralStructureTable.masterId, data.masterId)
  //     ));
  // }

  // 추천인 구조 데이터 삭제
  private async deleteReferralStructure(userId: string, masterId: string): Promise<void> {
    console.log(`추천인 구조 데이터 삭제: ${userId}, 팀마스터: ${masterId}`);
    
    await this.db.delete(referralStructureTable)
      .where(and(
        eq(referralStructureTable.userId, userId),
        eq(referralStructureTable.masterId, masterId)
      ));
  }

  // 상위 직접 추천인의 하위 1단계 사용자 배열에 사용자 추가
  private async addUserToDirectDownlines(referrerId: string, userId: string, username: string, masterId: string): Promise<void> {
    console.log(`상위 직접 추천인 ${referrerId}의 하위 1단계 사용자 배열에 ${userId} 추가`);
    
    // 추천인 구조 조회
    const referrerStructure = await this.getReferralStructure(referrerId, masterId);
    
    if (!referrerStructure) {
      console.warn(`상위 직접 추천인 ${referrerId}의 추천인 구조를 찾을 수 없습니다.`);
      return;
    }
    
    // 이미 존재하는지 확인
    const existingIndex = referrerStructure.downlineUsers.findIndex(u => u.userId === userId);
    
    if (existingIndex >= 0) {
      console.log(`사용자 ${userId}는 이미 상위 직접 추천인 ${referrerId}의 하위 1단계 사용자 배열에 존재합니다.`);
      return;
    }
    
    // 하위 1단계 사용자 배열에 추가
    referrerStructure.downlineUsers.push({
      userId,
      username
    });
    
    // 업데이트
    await this.db.update(referralStructureTable)
      .set({
        downlineUsers: JSON.stringify(referrerStructure.downlineUsers),
        updatedAt: new Date().toISOString()
      })
      .where(and(
        eq(referralStructureTable.userId, referrerId),
        eq(referralStructureTable.masterId, masterId)
      ));
  }

  // 상위 직접 추천인의 하위 1단계 사용자 배열에서 사용자 제거
  private async removeUserFromDirectDownlines(referrerId: string, userId: string, masterId: string): Promise<void> {
    console.log(`상위 직접 추천인 ${referrerId}의 하위 1단계 사용자 배열에서 ${userId} 제거`);
    
    // 추천인 구조 조회
    const referrerStructure = await this.getReferralStructure(referrerId, masterId);
    
    if (!referrerStructure) {
      console.warn(`상위 직접 추천인 ${referrerId}의 추천인 구조를 찾을 수 없습니다.`);
      return;
    }
    
    // 사용자 제거
    const updatedDownlineUsers = referrerStructure.downlineUsers.filter(u => u.userId !== userId);
    
    // 변경이 없으면 종료
    if (updatedDownlineUsers.length === referrerStructure.downlineUsers.length) {
      console.log(`사용자 ${userId}는 상위 직접 추천인 ${referrerId}의 하위 1단계 사용자 배열에 존재하지 않습니다.`);
      return;
    }
    
    // 업데이트
    await this.db.update(referralStructureTable)
      .set({
        downlineUsers: JSON.stringify(updatedDownlineUsers),
        updatedAt: new Date().toISOString()
      })
      .where(and(
        eq(referralStructureTable.userId, referrerId),
        eq(referralStructureTable.masterId, masterId)
      ));
  }

  // 하위 회원 통계 일괄 업데이트
  private async updateDownlineMemberCount(
    userIds: string[], 
    masterId: string, 
    memberIncrement: number,
    viewsIncrement: number,
    // paymentsIncrement: number
  ): Promise<number> {
    if (userIds.length === 0) {
      return 0;
    }
    
    console.log(`하위 회원 통계 업데이트, 팀마스터: ${masterId}`);
    
    try {
      // 각 ID를 따옴표로 감싸서 SQL 쿼리에 사용
      const quotedIds = userIds.map(id => `'${id}'`).join(',');

      console.log(`업데이트숫자 :${memberIncrement}, 쿼리배열 : ${quotedIds}`);

      // 각 사용자의 하위 회원 통계 업데이트
      const result = await this.db.update(referralStructureTable)
        .set({
          downlineMemberCount: sql`downline_member_count + ${memberIncrement}`,
          totalDownlineViews: sql`total_downline_views + ${viewsIncrement}`,
          // totalDownlinePayments: sql`total_downline_payments + ${paymentsIncrement}`,
          updatedAt: new Date().toISOString()
        })
        .where(and(
          // sql`user_id IN (${userIds.join(',')})`,
          sql`user_id IN (${sql.join(userIds.map(id => sql`${id}`), sql`,`)})`,
          eq(referralStructureTable.masterId, masterId)
        ));
      
      return (result.meta?.changes || 0) as number;
    } catch (error) {
      console.error('하위 회원 통계 업데이트 오류:', error);
      return 0;
    }
  }

  // 상위 추천인 경로에서 특정 사용자 제거 (벌크 업데이트)
  private async removeUserFromUplineChain(
    userId: string,
    masterId: string
  ): Promise<{ updatedRows: number; directChildren: Array<{ userId: string; username: string }> }> {
    console.log(`상위 추천인 경로에서 ${userId} 제거, 팀마스터: ${masterId}`);
    
    try {
      const descendants = await this.db.select()
        .from(referralStructureTable)
        .where(and(
          like(referralStructureTable.uplineChain, `%/${userId}/%`),
          eq(referralStructureTable.masterId, masterId)
        ));

      let updatedRows = 0;
      const directChildren: Array<{ userId: string; username: string }> = [];

      for (const descendant of descendants) {
        const oldUplineIds = descendant.uplineChain.split('/').filter(id => id.length > 0);

        if (oldUplineIds[0] === userId) {
          directChildren.push({
            userId: descendant.userId,
            username: descendant.username
          });
        }

        const newUplineIds = oldUplineIds.filter(id => id !== userId);
        const newUplineChain = newUplineIds.length > 0 ? `/${newUplineIds.join('/')}/` : '/';
        const newUplineDepth = newUplineIds.length;

        await this.db.update(referralStructureTable)
          .set({
            uplineChain: newUplineChain,
            uplineDepth: newUplineDepth,
            level: newUplineDepth + 1,
            updatedAt: new Date().toISOString()
          })
          .where(and(
            eq(referralStructureTable.userId, descendant.userId),
            eq(referralStructureTable.masterId, masterId)
          ));

        updatedRows += 1;
      }

      return { updatedRows, directChildren };
    } catch (error) {
      console.error('상위 추천인 경로 업데이트 오류:', error);
      return { updatedRows: 0, directChildren: [] };
    }
  }

  // 추천인 구조 데이터 조회
  private async getReferralStructure(userId: string, masterId: string): Promise<ReferralStructureData | null> {
    console.log(`추천인 구조 데이터 조회: ${userId}, 팀마스터: ${masterId}`);
    
    const result = await this.db.select()
      .from(referralStructureTable)
      .where(and(
        eq(referralStructureTable.userId, userId),
        eq(referralStructureTable.masterId, masterId)
      ))
      .limit(1);
    
    if (result.length === 0) {
      return null;
    }
    
    const record = result[0];
    
    return {
      // id 필드 제거
      userId: record.userId,
      username: record.username,
      masterId: record.masterId,
      masterUsername: record.masterUsername || '',
      level: record.level || 0,
      uplineDepth: record.uplineDepth || 0, 
      uplineChain: record.uplineChain,
      downlineUsers: JSON.parse(record.downlineUsers),
      downlineMemberCount: record.downlineMemberCount || 0,
      directViews: record.directViews ?? 0,
      totalDownlineViews: record.totalDownlineViews ?? 0,
      getDirectPoint: record.getDirectPoint ?? 0,
      getDownlinePoint: record.getDownlinePoint ?? 0,


      updatedAt: record.updatedAt,
      createdAt: record.createdAt
    };
  }

  // 팀마스터별 추천인 구조 데이터 조회
  // private async getReferralStructuresByMasterId(masterId: string): Promise<ReferralStructureData[]> {
  //   console.log(`팀마스터별 추천인 구조 데이터 조회: ${masterId}`);
    
  //   const result = await this.db.select()
  //     .from(referralStructureTable)
  //     .where(eq(referralStructureTable.masterId, masterId));
    
  //   return result.map(record => ({
  //     // id 필드 제거
  //     userId: record.userId,
  //     username: record.username,
  //     masterId: record.masterId,
  //     masterUsername: record.masterUsername || '',
  //     level: record.level || 0,
  //     uplineDepth: record.uplineDepth || 0, 
  //     uplineChain: record.uplineChain,
  //     downlineUsers: JSON.parse(record.downlineUsers),
  //     downlineMemberCount: record.downlineMemberCount || 0,
  //     directViews: record.directViews ?? 0,
  //     totalDownlineViews: record.totalDownlineViews ?? 0,
  //     getDirectPoint: record.getDirectPoint ?? 0,
  //     getDownlinePoint: record.getDownlinePoint ?? 0,
  //     updatedAt: record.updatedAt,
  //     createdAt: record.createdAt
  //   }));
  // }

  // 사용자 추가/삭제 및 관련 상위 추천인 업데이트
  public async syncUserReferralStructure(userId: string, action: 'add' | 'remove', masterId: string): Promise<SyncResponse> {
    console.log(`사용자 추천인 구조 ${action === 'add' ? '추가' : '삭제'} 시작: ${userId}, 팀마스터: ${masterId}`);
    
    try {
      // 사용자 정보 조회
      const user = await this.getUserById(userId);
      
      if (!user) {
        throw new Error(`사용자 정보를 찾을 수 없습니다: ${userId}`);
      }
      
      // 팀마스터 정보 조회
      const master = await this.getUserById(masterId);
      
      if (!master) {
        throw new Error(`팀마스터 정보를 찾을 수 없습니다: ${masterId}`);
      }
      
      if (action === 'add') {
        const existingStructure = await this.getReferralStructure(user.id, master.id);

        if (existingStructure) {
          console.log(`사용자 ${user.username}의 추천인 구조가 이미 존재합니다. 중복 추가를 건너뜁니다.`);

          return {
            success: true,
            userId: user.id,
            username: user.username,
            action: 'add',
            masterId: master.id,
            masterUsername: master.username,
            updatedUplines: 0,
            timestamp: new Date().toISOString()
          };
        }

        // 사용자 추가
        const structureData = await this.createReferralStructure({
          ...user,
          teamMaster: master.id
        });
        
        console.log('[DEBUG] structureData:', JSON.stringify(structureData, null, 2));
        
        await this.saveReferralStructure(structureData);

        console.log('[DEBUG] uplineChain:', structureData.uplineChain);

        // 상위 추천인 ID 목록 추출 (중요: 문자열 처리 개선)
        const uplineChain = structureData.uplineChain;
        console.log(`[DEBUG] uplineChain: ${uplineChain}`);

        // 상위 추천인 업데이트 (개선 코드)
        const uplineIds = structureData.uplineChain.split('/')
          .filter(id => id.length > 0); // 빈 문자열 제거

        console.log(`[DEBUG] Upline IDs for user ${user.username}:`, JSON.stringify(uplineIds));

        // const updatedUplines = await this.updateDownlineMemberCount(uplineIds, master.id, 1, 0, 0);
        const updatedUplines = await this.updateDownlineMemberCount(uplineIds, master.id, 1, 0);

        console.log(`[DEBUG] Updated upline counts for user ${user.username}:`, updatedUplines);

        // 상위 직접 추천인의 하위 1단계 사용자 배열 업데이트 (추가)
        if (uplineIds.length > 0) {
          const directReferrerId = uplineIds[0];

          await this.addUserToDirectDownlines(directReferrerId, user.id, user.username, master.id);
          console.log(`[DEBUG] Added user ${user.username} to direct downlines of ${directReferrerId}`);
        }
        
        // 로그 생성 및 저장
        await saveLogDirectly('system', `사용자 ${user.username} 추천인 구조 추가 완료`, {
          userId: user.id,
          username: user.username,
          masterId: master.id,
          masterUsername: master.username,
          updatedUplines
        }, this.env, '/api/referral-structure/sync-add-complete');
        
        return {
          success: true,
          userId: user.id,
          username: user.username,
          action: 'add',
          masterId: master.id,
          masterUsername: master.username,
          updatedUplines,
          timestamp: new Date().toISOString()
        };
      } else {
        // 사용자 삭제 전에 구조 정보 조회
        const structureData = await this.getReferralStructure(userId, master.id);
        
        if (!structureData) {
          throw new Error(`사용자 추천인 구조 정보를 찾을 수 없습니다: ${userId}, 팀마스터: ${master.username}`);
        }

        console.log('[DEBUG] delete uplineChain:', structureData.uplineChain);

        // 상위 추천인 ID 목록 추출 (중요: 문자열 처리 개선)
        const uplineChain = structureData.uplineChain;
        console.log(`[DEBUG] delete uplineChain: ${uplineChain}`);

        // 상위 추천인 업데이트 (하위 회원 통계 감소)
        const uplineIds = structureData.uplineChain.split('/')
          .filter(id => id.length > 0); // 빈 문자열 제거
        
        console.log(`[DEBUG] delete Upline IDs for user ${user.username}:`, JSON.stringify(uplineIds));

        // 하위 회원 통계 일괄 감소 (회원 수, 시청 건수, 결제 금액)
        const updatedUplines = await this.updateDownlineMemberCount(
          uplineIds, 
          master.id, 
          -1,  // 하위 회원은 상위 추천인으로 승격되므로 삭제 대상 본인만 차감
          -structureData.directViews,   // 승격되는 하위 회원의 시청 실적은 상위라인에 유지
          // -structureData.totalDownlinePayments // 결제 금액 감소
        );

        console.log(`[DEBUG] delete Updated upline counts for user ${user.username}:`, updatedUplines);
      
        // 삭제할 사용자의 추천인 찾기 (경로에서 첫 번째 ID)
        if (uplineIds.length > 0) {
          const directReferrerId = uplineIds[0]; // 첫 번째 상위 추천인
          await this.removeUserFromDirectDownlines(directReferrerId, userId, master.id);
          
          // 상위 추천인 경로에서 삭제할 사용자 제거 및 대체
          // await this.removeUserFromUplineChain(userId, master.username, directReferrerId);
          const chainUpdate = await this.removeUserFromUplineChain(userId, master.id);

          for (const child of chainUpdate.directChildren) {
            await this.addUserToDirectDownlines(directReferrerId, child.userId, child.username, master.id);
          }

          console.log(`[DEBUG] delete Updated descendant chains: ${chainUpdate.updatedRows}, promoted direct children: ${chainUpdate.directChildren.length}`);
        }
      
        // 사용자 삭제
        await this.deleteReferralStructure(userId, master.id);
        
        // 로그 생성 및 저장
        await saveLogDirectly('system', `사용자 ${user.username} 추천인 구조 삭제 완료`, {
          userId: user.id,
          username: user.username,
          masterId: master.id,
          masterUsername: master.username,
          updatedUplines,
          decreasedViews: structureData.totalDownlineViews,
          // decreasedPayments: structureData.totalDownlinePayments
        }, this.env, '/api/referral-structure/sync-remove-complete');
        
        return {
          success: true,
          userId: user.id,
          username: user.username,
          action: 'remove',
          masterId: master.id,
          masterUsername: master.username,
          updatedUplines,
          timestamp: new Date().toISOString()
        };
      }
    } catch (error: any) {
      console.error(`사용자 추천인 구조 ${action === 'add' ? '추가' : '삭제'} 오류: ${error.message}`);
      
      // 오류 로그 생성 및 저장
      await saveLogDirectly('error', `사용자 추천인 구조 ${action === 'add' ? '추가' : '삭제'} 오류`, {
        userId,
        action,
        masterId,
        error: error.message || String(error),
        stack: error.stack
      }, this.env, '/api/referral-structure/sync-error');
      
      throw error;
    }
  }

}
