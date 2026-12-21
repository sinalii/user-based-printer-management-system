BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE "PrintJob" DROP COLUMN "sourceComputerName", DROP COLUMN "assignmentRequired";
COMMIT;
