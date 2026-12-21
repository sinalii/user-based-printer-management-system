BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE "User" RENAME COLUMN "managerRequestedAt" TO "accessRequestedAt";
-- A pending non-manager would lose its intended role in a boolean conversion.
DO $$ BEGIN
  IF EXISTS (SELECT FROM "User" WHERE "requestedSignupRole" <> 'manager') THEN
    RAISE EXCEPTION 'Resolve pending non-manager signups before migration';
  END IF;
END $$;
ALTER TABLE "User" ADD COLUMN "isSignupPending" boolean NOT NULL DEFAULT false,
  ADD COLUMN "createdAt" timestamptz;
UPDATE "User" SET "isSignupPending" = true WHERE "requestedSignupRole" = 'manager';
-- Apply only to new accounts. Historical creation times are unknown.
ALTER TABLE "User" ALTER COLUMN "createdAt" SET DEFAULT now(),
  DROP COLUMN "requestedSignupRole";
COMMIT;
