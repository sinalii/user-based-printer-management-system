BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE "PrinterQueue" DROP COLUMN "tokenHash";
COMMIT;
