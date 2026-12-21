ALTER TABLE "DepartmentQuota" ADD COLUMN "allocationChangedAt" TIMESTAMPTZ;
ALTER TABLE "QuotaRequest" ADD COLUMN "decidedAt" TIMESTAMPTZ;
