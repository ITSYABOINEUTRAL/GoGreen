-- Rollback: 059_csp_reports
-- Description: Remove csp_reports table and associated index

DROP INDEX IF EXISTS idx_csp_reports_created_at;
DROP TABLE IF EXISTS csp_reports;
