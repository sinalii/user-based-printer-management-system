BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE "DepartmentQuota" RENAME COLUMN "monthlyAllowance" TO "recurringAllowance";
ALTER VIEW "DepartmentQuotaUsage" RENAME COLUMN "monthlyAllowance" TO "recurringAllowance";
ALTER TABLE "DepartmentQuota" DROP CONSTRAINT "DepartmentQuota_renewal",
  ADD CONSTRAINT "DepartmentQuota_renewal" CHECK ("recurringAllowance" >= 0 AND
    "endDate" = CASE "periodType"
      WHEN 'daily' THEN "startDate"
      WHEN 'weekly' THEN date_trunc('week',"startDate"::timestamp)::date + 6
      ELSE (date_trunc('month',"startDate"::timestamp) + interval '1 month - 1 day')::date END
    OR "recurringAllowance" IS NULL);
COMMIT;
