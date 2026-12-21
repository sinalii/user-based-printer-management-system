const { quotaUsage } = require("./print-history");

// Approvals already increase allocated. Aggregate before joining so each plan contributes once.
const budgetQuotaSql = `
  WITH calendar AS (SELECT (now() AT TIME ZONE 'Asia/Colombo')::date AS today),
  requests AS (
    SELECT "quotaId",
      sum(pages) FILTER (WHERE status='approved') AS extra,
      sum(pages) FILTER (WHERE status='pending') AS pending,
      json_agg(json_build_object('request', id, 'pages', pages,
        'approved', to_char("decidedAt" AT TIME ZONE 'Asia/Colombo','YYYY-MM-DD HH24:MI'))
        ORDER BY "decidedAt", id) FILTER (WHERE status='approved') AS approvals
    FROM "QuotaRequest" WHERE status IN ('approved','pending') GROUP BY "quotaId"
  ), plans AS (
    SELECT q.*, CASE WHEN today < q."startDate" THEN 'Upcoming'
      WHEN today > q."endDate" THEN 'Ended' ELSE 'Active' END AS status,
      COALESCE(r.extra,0)::double precision AS extra,
      COALESCE(r.pending,0)::double precision AS pending, r.approvals
    FROM ${quotaUsage} q CROSS JOIN calendar LEFT JOIN requests r ON r."quotaId"=q.id
  ), coverage AS (
    SELECT "departmentId", id FROM plans
    UNION ALL
    SELECT d.id, NULL FROM "Department" d WHERE NOT EXISTS (
      SELECT FROM plans p WHERE p."departmentId"=d.id AND p.status='Active')
  )
  SELECT d.name AS department, COALESCE(p.status,'No active plan') AS status,
    p."periodType"::text AS cycle, p.period,
    to_char(p."startDate",'YYYY-MM-DD') AS start_date, to_char(p."endDate",'YYYY-MM-DD') AS end_date,
    CASE WHEN p.id IS NOT NULL THEN COALESCE(p."recurringAllowance", greatest(0,p.allocated-p.extra)) END AS normal_pages,
    p.extra AS approved_extra_pages,
    p.allocated - p.extra - COALESCE(p."recurringAllowance", greatest(0,p.allocated-p.extra)) AS adjustment_pages,
    p.allocated AS total_pages, p.used AS printed_pages, p.reserved AS reserved_pages,
    p.allocated-p.used-p.reserved AS remaining_pages, p.pending AS pending_pages,
    p."recurringAllowance" AS renewal_pages, p.approvals
  FROM coverage c JOIN "SiteDepartment" d ON d.id=c."departmentId" LEFT JOIN plans p ON p.id=c.id
  ORDER BY CASE p.status WHEN 'Active' THEN 0 WHEN 'Upcoming' THEN 2 WHEN 'Ended' THEN 3 ELSE 1 END,
    p."periodType", p."startDate" DESC, d.name, d.id`;

module.exports = { budgetQuotaSql };
