ALTER TABLE "DepartmentQuota" ADD COLUMN "monthlyAllowance" INTEGER
  CHECK ("monthlyAllowance" IS NULL OR (length(period) = 7 AND "monthlyAllowance" >= 0));
