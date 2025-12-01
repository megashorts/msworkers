// src/dailywork/shared/cfstats-lib/qualificationManager.ts
// 자격 변동 관리 모듈 - 크리에이터 레벨 및 영업팀 미들매니저 자격 변동 처리

import { drizzle } from 'drizzle-orm/d1';
import { sql } from 'drizzle-orm';
import { createClient } from '@supabase/supabase-js';

interface UploaderQualification {
  level: number;
  userRole: number;
  minViews: number;
  shareRatio: number;
}

interface MiddleManagerThreshold {
  level: number; // referral_structure 테이블의 level 값
  name: string;
  enabled: boolean;
  conditions: {
    viewCount: boolean;
    memberCount?: boolean;
  };
  thresholds: {
    viewCount: number;
    memberCount?: number;
  };
  commissionRate: number;
}

interface AgencySettings {
  network?: {
    levels?: any[];
    middleManagers?: MiddleManagerThreshold[];
  };
  binaryNetwork?: {
    requireBothLegs?: boolean;
  };
  defaultCommissionRate?: number;
  masterType?: string;
}

interface QualificationChange {
  userId: string;
  username?: string;
  masterId?: string;
  oldLevel: number;
  newLevel: number;
  levelName: string;
  userRole?: number; // 크리에이터용 (Supabase users.user_role)
  type: 'creator' | 'agency';
  views: number;
}

interface QualificationResult {
  totalChanges: number;
  creatorChanges: QualificationChange[];
  agencyChanges: Record<string, QualificationChange[]>; // masterId별 그룹화
}

/**
 * 주간 커미션 데이터에서 자격 변동 처리
 * @param weekStartDate 주간 시작일 (월요일, YYYY-MM-DD)
 * @param weekEndDate 주간 종료일 (일요일, YYYY-MM-DD)
 * @param env Worker 환경 변수
 * @returns 자격 변동 결과
 */
export async function processWeeklyQualifications(
  weekStartDate: string,
  weekEndDate: string,
  env: any
): Promise<QualificationResult> {
  const db = drizzle(env.DB);
  const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY); // SUPABASE_SERVICE_KEY

  console.log(`\n=== 자격 변동 처리 시작 ===`);
  console.log(`주간 범위: ${weekStartDate} ~ ${weekEndDate}`);

  // 1. cf_stats에서 pointSettings 가져오기
  const pointSettings = await getPointSettings(db, weekEndDate);
  if (!pointSettings) {
    console.warn('⚠️ pointSettings를 찾을 수 없습니다.');
    return { totalChanges: 0, creatorChanges: [], agencyChanges: {} };
  }

  // uploaderQualifications는 userRole을 키로 사용 (20, 22, 24...)
  const uploaderQualifications: Record<string, UploaderQualification> = 
    pointSettings.uploaderQualifications || {};

  console.log(`📋 업로더 자격 기준: ${Object.keys(uploaderQualifications).length}개`);

  // 2. 주간 커미션 배치 데이터 조회
  const weeklyCommissions = await getWeeklyCommissions(db, weekStartDate, weekEndDate);
  console.log(`📊 주간 커미션 레코드: ${weeklyCommissions.length}개`);

  // 3. 크리에이터 자격 변동 처리
  const creatorChanges = await processCreatorQualifications(
    weeklyCommissions,
    uploaderQualifications,
    supabase,
    env
  );

  // 4. 영업팀 미들매니저 자격 변동 처리
  const agencyChanges = await processAgencyQualifications(
    weeklyCommissions,
    db,
    supabase,
    env
  );

  const result: QualificationResult = {
    totalChanges: creatorChanges.length + Object.values(agencyChanges).flat().length,
    creatorChanges,
    agencyChanges,
  };

  console.log(`\n✅ 자격 변동 처리 완료: 총 ${result.totalChanges}건`);
  console.log(`   - 크리에이터: ${creatorChanges.length}건`);
  console.log(`   - 영업팀: ${Object.values(agencyChanges).flat().length}건`);

  return result;
}

/**
 * cf_stats에서 pointSettings 가져오기
 */
async function getPointSettings(db: any, weekEndDate: string): Promise<any> {
  const result = await db
    .all(sql`
      SELECT commission_data 
      FROM cf_stats 
      WHERE period = 'weekly' AND date = ${weekEndDate}
      LIMIT 1
    `);

  if (result.length === 0) return null;

  try {
    const commissionData = JSON.parse(result[0].commission_data);
    return commissionData.pointSettings;
  } catch (e) {
    console.error('❌ pointSettings 파싱 오류:', e);
    return null;
  }
}

/**
 * 주간 커미션 배치 데이터 조회
 */
async function getWeeklyCommissions(db: any, startDate: string, endDate: string): Promise<any[]> {
  const result = await db
    .all(sql`
      SELECT 
        user_id,
        master_id,
        commission_type,
        view_count_coin + view_count_subscription as total_views,
        post_id
      FROM commission_batch
      WHERE date >= ${startDate} AND date <= ${endDate}
        AND processed = 1
    `);

  return result;
}

/**
 * 크리에이터 자격 변동 처리
 * - commission_type = 'CREATOR'인 지급 건만 처리
 * - 주간 총 조회수를 기준으로 uploaderQualifications의 minViews와 비교
 * - Supabase users 테이블의 user_role 업데이트
 */
async function processCreatorQualifications(
  commissions: any[],
  qualifications: Record<string, UploaderQualification>,
  supabase: any,
  env: any
): Promise<QualificationChange[]> {
  const changes: QualificationChange[] = [];

  // CREATOR 타입의 커미션만 필터링하고 사용자별 총 조회수 집계
  const creatorViews: Record<string, number> = {};
  
  commissions
    .filter(c => c.commission_type === 'CREATOR')
    .forEach(c => {
      creatorViews[c.user_id] = (creatorViews[c.user_id] || 0) + c.total_views;
    });

  console.log(`\n📝 크리에이터 주간 조회수 집계: ${Object.keys(creatorViews).length}명`);

  // 각 크리에이터의 현재 레벨 조회 및 자격 변동 확인
  for (const [userId, totalViews] of Object.entries(creatorViews)) {
    try {
      // Supabase에서 현재 user_role 조회
      const { data: userData, error } = await supabase
        .from('users')
        .select('id, username, "userRole"') 
        .eq('id', userId)                   
        .single();

      if (error || !userData) {
        console.warn(`⚠️ 사용자 조회 실패: ${userId}`);
        continue;
      }

      const currentUserRole = userData.userRole || 0;
      
      // 자격 기준에 따른 새 레벨 결정
      const newQualification = findNewCreatorQualification(totalViews, qualifications);
      
      if (newQualification && newQualification.userRole > currentUserRole) {
        // 레벨 업그레이드: Supabase users.user_role 업데이트
        const { error: updateError } = await supabase
          .from('users')
          .update({ userRole: newQualification.userRole })
          .eq('id', userId);

        if (updateError) {
          console.error(`❌ user_role 업데이트 실패 (${userId}):`, updateError);
          continue;
        }

        changes.push({
          userId,
          username: userData.username,
          oldLevel: currentUserRole,
          newLevel: newQualification.userRole,
          levelName: `Level ${newQualification.level}`,
          userRole: newQualification.userRole,
          type: 'creator',
          views: totalViews,
        });

        console.log(`✨ 크리에이터 레벨 업: ${userData.username} (${userId})`);
        console.log(`   user_role: ${currentUserRole} → ${newQualification.userRole}`);
        console.log(`   주간 조회수: ${totalViews} (기준: ${newQualification.minViews})`);
      }
    } catch (error) {
      console.error(`❌ 크리에이터 자격 처리 오류 (${userId}):`, error);
    }
  }

  return changes;
}

/**
 * 조회수에 따른 새 크리에이터 자격 찾기
 * uploaderQualifications는 userRole을 키로 사용 (20, 22, 24...)
 */
function findNewCreatorQualification(
  views: number,
  qualifications: Record<string, UploaderQualification>
): UploaderQualification | null {
  // minViews 기준 내림차순 정렬 후 조건 만족하는 최고 레벨 찾기
  const qualArray = Object.values(qualifications);
  const sorted = qualArray.sort((a, b) => b.minViews - a.minViews);
  
  for (const qual of sorted) {
    if (views >= qual.minViews) {
      return qual;
    }
  }
  
  return null;
}

/**
 * 영업팀 미들매니저 자격 변동 처리
 * - commission_type이 'CREATOR'가 아닌 지급 건에서 master_id 추출
 * - master_id가 'HQ'가 아닌 팀만 처리
 * - Supabase system_settings의 agencySettings_{masterId}에서 middleManagers 조회
 * - referral_structure의 direct_views와 비교하여 level 업데이트
 */
async function processAgencyQualifications(
  commissions: any[],
  db: any,
  supabase: any,
  env: any
): Promise<Record<string, QualificationChange[]>> {
  const changesByMaster: Record<string, QualificationChange[]> = {};

  // CREATOR가 아닌 커미션에서 고유 master_id 추출 (HQ 제외)
  const masterIds = Array.from(
    new Set(
      commissions
        .filter(c => c.commission_type !== 'CREATOR' && c.master_id && c.master_id !== 'HQ')
        .map(c => c.master_id)
    )
  );

  console.log(`\n🏢 영업팀 처리 대상: ${masterIds.length}개 팀`);

  for (const masterId of masterIds) {
    try {
      // 1. 해당 팀의 agencySettings 조회
      const agencySettings = await getAgencySettings(supabase, masterId);
      
      if (!agencySettings?.network?.middleManagers) {
        console.log(`⏭️ 미들매니저 설정 없음: ${masterId}`);
        continue;
      }

      // 2. 활성화된 미들매니저 자격 필터링 (viewCount 조건만)
      const activeThresholds = agencySettings.network.middleManagers.filter(
        (mm: MiddleManagerThreshold) => 
          mm.enabled && 
          mm.conditions?.viewCount &&
          mm.level !== undefined // level 속성이 있는 것만
      );

      if (activeThresholds.length === 0) {
        console.log(`⏭️ 활성화된 미들매니저 자격 없음: ${masterId}`);
        continue;
      }

      console.log(`\n📋 영업팀 ${masterId}: ${activeThresholds.length}개 자격 기준`);

      // 3. 해당 팀 소속 멤버들의 direct_views 조회
      const members = await getTeamMembers(db, masterId);
      console.log(`   팀원 수: ${members.length}명`);

      // 4. 각 멤버의 자격 변동 확인
      const teamChanges = await processTeamMemberQualifications(
        members,
        activeThresholds,
        masterId,
        db
      );

      if (teamChanges.length > 0) {
        changesByMaster[masterId] = teamChanges;
      }

    } catch (error) {
      console.error(`❌ 영업팀 처리 오류 (${masterId}):`, error);
    }
  }

  return changesByMaster;
}

/**
 * 영업팀 설정 조회
 * Supabase system_settings 테이블에서 agencySettings_{masterId} 조회
 */
async function getAgencySettings(supabase: any, masterId: string): Promise<AgencySettings | null> {
  const { data, error } = await supabase
    .from('system_settings')
    .select('value')
    .eq('key', `agencySettings_${masterId}`)
    .single();

  if (error || !data) {
    return null;
  }

  try {
    return typeof data.value === 'string' ? JSON.parse(data.value) : data.value;
  } catch (e) {
    console.error(`❌ agencySettings 파싱 오류 (${masterId}):`, e);
    return null;
  }
}

/**
 * 팀 멤버 조회 (referral_structure에서)
 */
async function getTeamMembers(db: any, masterId: string): Promise<any[]> {
  const result = await db
    .all(sql`
      SELECT user_id, username, level, direct_views
      FROM referral_structure
      WHERE master_id = ${masterId}
    `);

  return result;
}

/**
 * 팀 멤버들의 자격 변동 처리
 * referral_structure의 direct_views를 기준으로 미들매니저 자격 부여
 */
async function processTeamMemberQualifications(
  members: any[],
  thresholds: MiddleManagerThreshold[],
  masterId: string,
  db: any
): Promise<QualificationChange[]> {
  const changes: QualificationChange[] = [];

  for (const member of members) {
    try {
      const currentLevel = member.level || 0;
      const directViews = member.direct_views || 0;

      // 자격 기준에 따른 새 레벨 결정
      const newThreshold = findNewMiddleManagerLevel(directViews, thresholds);

      if (newThreshold && newThreshold.level > currentLevel) {
        // referral_structure의 level 업데이트
        await db.run(sql`
          UPDATE referral_structure
          SET level = ${newThreshold.level},
              updated_at = ${new Date().toISOString()}
          WHERE user_id = ${member.user_id}
        `);

        changes.push({
          userId: member.user_id,
          username: member.username,
          masterId,
          oldLevel: currentLevel,
          newLevel: newThreshold.level,
          levelName: newThreshold.name,
          type: 'agency',
          views: directViews,
        });

        console.log(`✨ 미들매니저 레벨 업: ${member.username} (${member.user_id})`);
        console.log(`   level: ${currentLevel} → ${newThreshold.level} (${newThreshold.name})`);
        console.log(`   직접 조회수: ${directViews} (기준: ${newThreshold.thresholds.viewCount})`);
      }
    } catch (error) {
      console.error(`❌ 팀원 자격 처리 오류 (${member.user_id}):`, error);
    }
  }

  return changes;
}

/**
 * 조회수에 따른 새 미들매니저 레벨 찾기
 * thresholds.viewCount 기준으로 가장 높은 레벨 반환
 */
function findNewMiddleManagerLevel(
  views: number,
  thresholds: MiddleManagerThreshold[]
): MiddleManagerThreshold | null {
  // viewCount 기준 내림차순 정렬 후 조건 만족하는 최고 레벨 찾기
  const sorted = [...thresholds].sort(
    (a, b) => b.thresholds.viewCount - a.thresholds.viewCount
  );

  for (const threshold of sorted) {
    if (views >= threshold.thresholds.viewCount) {
      return threshold;
    }
  }

  return null;
}

/**
 * 자격 변동 결과를 commission_data 형식으로 변환
 */
export function formatQualificationChanges(result: QualificationResult): any {
  const formatted: any = {
    totalChanges: result.totalChanges,
    timestamp: new Date().toISOString(),
  };

  // 크리에이터 변동
  if (result.creatorChanges.length > 0) {
    formatted.creators = {
      count: result.creatorChanges.length,
      changes: result.creatorChanges.map(c => ({
        userId: c.userId,
        username: c.username,
        userRoleChange: `${c.oldLevel} → ${c.newLevel}`,
        levelName: c.levelName,
        weeklyViews: c.views,
      })),
    };
  }

  // 영업팀 변동
  const agencyCount = Object.values(result.agencyChanges).flat().length;
  if (agencyCount > 0) {
    formatted.agencies = {
      count: agencyCount,
      teamCount: Object.keys(result.agencyChanges).length,
      changesByTeam: Object.entries(result.agencyChanges).map(([masterId, changes]) => ({
        masterId,
        memberCount: changes.length,
        members: changes.map(c => ({
          userId: c.userId,
          username: c.username,
          levelChange: `${c.oldLevel} → ${c.newLevel}`,
          levelName: c.levelName,
          directViews: c.views,
        })),
      })),
    };
  }

  return formatted;
}