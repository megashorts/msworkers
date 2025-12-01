// src/dailywork/shared/schema.ts 

// 이 파일은 Drizzle ORM을 사용하여 D1 데이터베이스 스키마를 정의합니다.
import { integer, real, sqliteTable, text, primaryKey } from 'drizzle-orm/sqlite-core';

// 추천인 구조 테이블 정의
export const referralStructureTable = sqliteTable('referral_structure', {
  // 사용자 ID
  userId: text('user_id').notNull(),
  // 사용자명
  username: text('username').notNull(),
  // 팀마스터 ID
  masterId: text('master_id').notNull(),
  // 팀마스터 사용자명
  masterUsername: text('master_username'),
  // 레벨값
  level: integer('level').default(0),
  // 추천인 체인에서의 상대적 위치 (새로 추가)
  uplineDepth: integer('upline_depth').default(0),
  // 상위 추천인 체인 정보 배열 (JSON 문자열로 저장)
  uplineChain: text('upline_chain').notNull(),
  // 하위 1단계 추천인 배열 (JSON 문자열로 저장)
  downlineUsers: text('downline_users').notNull(),
  // 하위 회원 수
  downlineMemberCount: integer('downline_member_count').default(0),
  // 직접 하위 회원의 시청 기록 건수 누적 숫자
  directViews: integer('direct_views').default(0),
  // 하위 회원의 시청 기록 건수 누적 숫자
  totalDownlineViews: integer('total_downline_views').default(0),
  getDirectPoint: real("get_direct_point").default(0.0), // ✅ 새로 추가
  getDownlinePoint: real("get_downline_point").default(0.0),   // ✅ 새로 추가
  // 마지막 업데이트 시간
  updatedAt: text('updated_at').notNull(),
  // 생성 시간
  createdAt: text('created_at').notNull(),
});

// 추천인 구조 타입 정의
export type ReferralStructure = typeof referralStructureTable.$inferSelect;
export type NewReferralStructure = typeof referralStructureTable.$inferInsert;

// 그룹화된 시청 기록을 저장할 테이블 정의
export const groupedViewsTable = sqliteTable('grouped_views', {
  // 고유 식별자 (업로더ID-마스터ID-추천인ID 형식)
  id: text('id').primaryKey(),
  // 날짜 (YYYY-MM-DD 형식)
  date: text('date').notNull(),
  // 업로더 ID
  uploaderId: text('uploader_id').notNull(),
  // 업로더 역할
  postId: text('post_id').notNull(),
  // 팀마스터 ID
  masterId: text('master_id'),
  // 추천인 ID
  referrerId: text('referrer_id'),
  // 코인 시청 횟수
  coinViewCount: integer('coin_view_count').notNull().default(0),
  // 구독 시청 횟수
  subscriptionViewCount: integer('subscription_view_count').notNull().default(0),
  // 생성 시간
  createdAt: text('created_at').notNull(),
});

// 그룹화된 시청 기록 타입 정의
export type GroupedView = typeof groupedViewsTable.$inferSelect;
export type NewGroupedView = typeof groupedViewsTable.$inferInsert;

export const postViewStatsTable = sqliteTable('post_view_stats', {
  postId: text('post_id').primaryKey(),
  uploaderId: text('uploader_id').notNull(),
  premiumVideo: integer('premium_video').notNull().default(0),
  coinViews: integer('coin_views').notNull().default(0),
  subscriptionViews: integer('subscription_views').notNull().default(0),
  getPoints: real('get_points').notNull().default(0.0),
  updatedAt: text('updated_at').notNull(),
  createdAt: text('created_at').notNull(),
});

// 업로더 포스트 누적기록 타입 정의
export type PostViewStat = typeof postViewStatsTable.$inferSelect;
export type NewPostViewStat = typeof postViewStatsTable.$inferInsert;

export const cfStatsTable = sqliteTable("cf_stats", {
  period: text("period").notNull(),         // daily / weekly / monthly
  date: text("date").notNull(),             // YYYY-MM-DD
  totalMinutes: integer("total_minutes"),   // 총 시청 시간
  totalRequests: integer("total_requests"), // 총 요청 수
  topCountries: text("top_countries"),      // JSON
  topPosts: text("top_posts"),              // JSON
  topCreators: text("top_creators"),        // JSON
  commissionData: text("commission_data"),
  requestList: text("request_list"),
}, (table) => [
  primaryKey({ columns: [table.period, table.date] }) // ✅ 복합 키
]);

// 타입도 그대로 유지
export type CFStat = typeof cfStatsTable.$inferSelect;
export type NewCFStat = typeof cfStatsTable.$inferInsert;

/**
 * 수수료 배치 테이블 - D1 데이터베이스용
 * 집계된 수수료 데이터를 임시 저장하고 Supabase로 지급 후 processed 플래그 업데이트
 */
export const commissionBatchTable = sqliteTable('commission_batch', {
  // 고유 식별자 (UUID V7 사용 권장)
  id: text('id').primaryKey(),
  // 수수료를 받을 사용자 ID
  userId: text('user_id').notNull(),
  masterId: text('master_id'),
  // 처리 대상 날짜 (YYYY-MM-DD 형식)
  date: text('date').notNull(),
  // 코인 시청 수수료 포인트
  pointByCoin: real('point_by_coin').default(0.0),
  // 구독 시청 수수료 포인트
  pointBySubscription: real('point_by_subscription').default(0.0),
  // 수수료 유형
  commissionType: text('commission_type').notNull(), // 'DIRECT' | 'DOWNLINE' | 'CREATOR' | 'MANAGER_BONUS'
  // 코인 시청 횟수
  viewCountCoin: integer('view_count_coin').default(0),
  // 구독 시청 횟수
  viewCountSubscription: integer('view_count_subscription').default(0),
  // 배치 처리 그룹 ID
  batchId: text('batch_id').notNull(),
  // Supabase 지급 완료 여부
  processed: integer('processed').default(0),
  // Supabase 지급 완료 시간
  processedAt: text('processed_at'),
  // 생성 시간
  createdAt: text('created_at').notNull(),

  postId: text('post_id'),
  updatedAt: text('updated_at'),
  metadata: text('metadata'), // JSON 저장 (TEXT)  
});

// 타입 정의
export type CommissionBatch = typeof commissionBatchTable.$inferSelect;
export type NewCommissionBatch = typeof commissionBatchTable.$inferInsert;

/**
 * 인덱스 생성 SQL (마이그레이션 시 사용)
 */
export const commissionBatchIndexes = [
  // 처리 상태별 조회 최적화
  'CREATE INDEX IF NOT EXISTS idx_commission_batch_processed ON commission_batch(processed, batch_id)',
  // 사용자별 및 날짜별 조회 최적화  
  'CREATE INDEX IF NOT EXISTS idx_commission_batch_user_date ON commission_batch(user_id, date)',
  // 배치 ID별 조회 최적화
  'CREATE INDEX IF NOT EXISTS idx_commission_batch_batch_id ON commission_batch(batch_id)',
  // 생성 시간별 조회 최적화
  'CREATE INDEX IF NOT EXISTS idx_commission_batch_created_at ON commission_batch(created_at)'
];