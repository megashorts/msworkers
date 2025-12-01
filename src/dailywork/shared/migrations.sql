-- src/dailywork/shared/migrations.sql

-- 추천인 구조를 저장할 테이블 생성
CREATE TABLE IF NOT EXISTS referral_structure (
  user_id TEXT NOT NULL,
  username TEXT NOT NULL,
  master_id TEXT NOT NULL,
  master_username TEXT,
  level INTEGER DEFAULT 0,
  upline_depth INTEGER DEFAULT 0,
  upline_chain TEXT NOT NULL,
  downline_users TEXT NOT NULL,
  downline_member_count INTEGER DEFAULT 0,
  direct_views INTEGER DEFAULT 0, -- 이름 바뀜
  total_downline_views INTEGER DEFAULT 0,
  get_direct_point REAL DEFAULT 0.0, -- 새로 추가
  get_downline_point REAL DEFAULT 0.0, -- 새로 추가
  updated_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- 인덱스 생성
CREATE INDEX IF NOT EXISTS idx_referral_structure_user_id ON referral_structure(user_id);
CREATE INDEX IF NOT EXISTS idx_referral_structure_master_id ON referral_structure(master_id);
CREATE INDEX IF NOT EXISTS idx_referral_structure_username ON referral_structure(username);
CREATE INDEX IF NOT EXISTS idx_referral_structure_upline_chain ON referral_structure(upline_chain);

-- 그룹화된 시청 기록 테이블 생성
CREATE TABLE IF NOT EXISTS grouped_views (
  id TEXT PRIMARY KEY, 
  date TEXT NOT NULL,
  uploader_id TEXT NOT NULL,
  post_id TEXT NOT NULL,
  master_id TEXT,
  referrer_id TEXT,
  coin_view_count INTEGER NOT NULL DEFAULT 0,
  subscription_view_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- 날짜와 업로더 ID에 대한 인덱스 생성
CREATE INDEX IF NOT EXISTS idx_grouped_views_date ON grouped_views(date);
CREATE INDEX IF NOT EXISTS idx_grouped_views_uploader_id ON grouped_views(uploader_id);
CREATE INDEX IF NOT EXISTS idx_grouped_views_post_id ON grouped_views(post_id);
CREATE INDEX IF NOT EXISTS idx_grouped_views_master_id ON grouped_views(master_id);
CREATE INDEX IF NOT EXISTS idx_grouped_views_referrer_id ON grouped_views(referrer_id);

-- 업로더를 위한 포스트 누적 단위 시청 통계 테이블 생성
CREATE TABLE IF NOT EXISTS post_view_stats (
  post_id TEXT PRIMARY KEY,                        -- 단일 기본키로 지정
  uploader_id TEXT NOT NULL,
  premium_video INTEGER NOT NULL DEFAULT 0,        -- 유료 영상 수
  coin_views INTEGER NOT NULL DEFAULT 0,           -- 코인 시청수
  subscription_views INTEGER NOT NULL DEFAULT 0,   -- 구독 시청수
  get_points REAL NOT NULL DEFAULT 0.0,              -- 포인트 합계
  updated_at TEXT NOT NULL,                        -- 마지막 업데이트 시각
  created_at TEXT NOT NULL                         -- 생성 시각
);

-- 인덱스 생성 (필요 시)
CREATE INDEX IF NOT EXISTS idx_post_view_stats_uploader_id ON post_view_stats(uploader_id);

-- Cloudflare 통계 테이블 생성
CREATE TABLE IF NOT EXISTS cf_stats (
  period TEXT NOT NULL,
  date TEXT NOT NULL,
  total_minutes INTEGER,
  total_requests INTEGER,
  top_countries TEXT,
  top_posts TEXT,
  top_creators TEXT,
  commission_data TEXT,
  request_list TEXT,
  PRIMARY KEY (period, date)
);

CREATE INDEX IF NOT EXISTS idx_cf_stats_period ON cf_stats(period);
CREATE INDEX IF NOT EXISTS idx_cf_stats_date ON cf_stats(date);

-- 수수료 배치 테이블 생성
CREATE TABLE IF NOT EXISTS commission_batch (
  id TEXT PRIMARY KEY,                    -- UUID V7 (시계열 특성)
  user_id TEXT NOT NULL,                  -- 수수료 받을 사용자 ID
  master_id TEXT,
  date TEXT NOT NULL,                     -- 처리 대상 날짜 (YYYY-MM-DD)
  point_by_coin REAL DEFAULT 0.0,        -- 코인시청 수수료 포인트
  point_by_subscription REAL DEFAULT 0.0, -- 구독시청 수수료 포인트
  commission_type TEXT NOT NULL,          -- 수수료 유형 ('DIRECT', 'DOWNLINE', 'CREATOR', 'MANAGER_BONUS')
  view_count_coin INTEGER DEFAULT 0,      -- 코인시청 횟수
  view_count_subscription INTEGER DEFAULT 0, -- 구독시청 횟수
  batch_id TEXT NOT NULL,                 -- 배치 처리 그룹 ID
  processed INTEGER DEFAULT 0,            -- Supabase 지급 완료 여부 (0: false, 1: true)
  processed_at TEXT,                      -- Supabase 지급 완료 시간
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  post_id TEXT,                           -- 포스트 ID (nullable)
  updated_at TEXT,                        -- 업데이트 시간
  metadata TEXT                           -- JSON 형태의 메타데이터
);

-- 2. 수수료 관련 인덱스 생성
-- 처리 상태별 조회 최적화 (미처리 데이터 조회용)
CREATE INDEX IF NOT EXISTS idx_commission_batch_processed 
ON commission_batch(processed, batch_id);

CREATE INDEX IF NOT EXISTS idx_commission_batch_lookup 
ON commission_batch (batch_id, user_id, processed);

-- 사용자별 및 날짜별 조회 최적화 (사용자 수수료 이력 조회용)
CREATE INDEX IF NOT EXISTS idx_commission_batch_user_date 
ON commission_batch(user_id, date);

-- 배치 ID별 조회 최적화 (배치 단위 처리용)
CREATE INDEX IF NOT EXISTS idx_commission_batch_batch_id 
ON commission_batch(batch_id);

-- 생성 시간별 조회 최적화 (시계열 분석용)
CREATE INDEX IF NOT EXISTS idx_commission_batch_created_at 
ON commission_batch(created_at);

-- 수수료 유형별 조회 최적화 (통계 분석용)
CREATE INDEX IF NOT EXISTS idx_commission_batch_commission_type 
ON commission_batch(commission_type, date);

CREATE INDEX IF NOT EXISTS idx_commission_batch_compound 
ON commission_batch (user_id, date, commission_type, post_id);

CREATE INDEX IF NOT EXISTS idx_commission_batch_cleanup 
ON commission_batch (date, processed);

CREATE INDEX IF NOT EXISTS idx_commission_batch_postId 
ON commission_batch (post_id) WHERE post_id IS NOT NULL;

-- UNIQUE 인덱스 추가 (UPSERT용)
CREATE UNIQUE INDEX IF NOT EXISTS idx_commission_batch_upsert
ON commission_batch(user_id, date, commission_type, post_id, batch_id);

-- 복합 인덱스: 미처리 데이터의 사용자별 집계 최적화
CREATE INDEX IF NOT EXISTS idx_commission_batch_unprocessed_user 
ON commission_batch(processed, user_id) 
WHERE processed = 0;

-- 3. 수수료 통계용 뷰 생성
-- 일별 수수료 집계 뷰
CREATE VIEW IF NOT EXISTS daily_commission_summary AS
SELECT 
  date,
  commission_type,
  COUNT(*) as commission_count,
  SUM(point_by_coin) as total_coin_points,
  SUM(point_by_subscription) as total_subscription_points,
  SUM(point_by_coin + point_by_subscription) as total_points,
  COUNT(DISTINCT user_id) as unique_users
FROM commission_batch
GROUP BY date, commission_type;

-- 사용자별 수수료 요약 뷰
CREATE VIEW IF NOT EXISTS user_commission_summary AS
SELECT 
  user_id,
  COUNT(*) as total_commissions,
  SUM(point_by_coin) as total_coin_points,
  SUM(point_by_subscription) as total_subscription_points,
  SUM(point_by_coin + point_by_subscription) as total_points,
  MIN(date) as first_commission_date,
  MAX(date) as last_commission_date
FROM commission_batch
WHERE processed = 1
GROUP BY user_id;

-- 배치 처리 상태 뷰
CREATE VIEW IF NOT EXISTS batch_processing_status AS
SELECT 
  batch_id,
  COUNT(*) as total_records,
  SUM(CASE WHEN processed = 1 THEN 1 ELSE 0 END) as processed_records,
  SUM(CASE WHEN processed = 0 THEN 1 ELSE 0 END) as pending_records,
  MIN(created_at) as batch_start_time,
  MAX(processed_at) as batch_complete_time,
  SUM(point_by_coin + point_by_subscription) as total_points
FROM commission_batch
GROUP BY batch_id;

-- 4. 마이그레이션 완료 로그 기록
INSERT INTO commission_batch (
  id, user_id, date, point_by_coin, point_by_subscription,
  commission_type, batch_id, processed, created_at
) VALUES (
  'migration_log_' || datetime('now'),
  'system',
  date('now'),
  0, 0,
  'SYSTEM',
  'migration_' || datetime('now'),
  1,
  datetime('now')
) ON CONFLICT(id) DO NOTHING;

-- 5. (선택) 추후 수동 실행용 쿼리 (주석 처리)
-- DELETE FROM commission_batch 
-- WHERE processed = 1 
-- AND date < date('now', '-30 days');

-- 6. (선택) 통계용 쿼리 예시
-- SELECT 
--   date,
--   SUM(point_by_coin + point_by_subscription) as daily_total,
--   COUNT(DISTINCT user_id) as daily_users
-- FROM commission_batch
-- WHERE date >= date('now', '-7 days')
-- GROUP BY date
-- ORDER BY date DESC;