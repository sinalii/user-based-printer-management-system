BEGIN;

ALTER TABLE "PrinterQueue"
  ADD COLUMN "ipAddress" TEXT,
  ADD COLUMN driver TEXT,
  ADD COLUMN "windowsQueue" TEXT,
  ADD COLUMN location TEXT,
  ADD COLUMN "groupName" TEXT,
  ADD COLUMN "connectionType" TEXT;

CREATE INDEX "PrintJob_createdAt_idx" ON "PrintJob"("createdAt");

CREATE TABLE "SystemSetting" (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  "directorySyncEnabled" BOOLEAN NOT NULL DEFAULT true,
  "directorySyncIntervalMinutes" INTEGER CHECK ("directorySyncIntervalMinutes" IN (15, 30, 60)),
  "notificationsEnabled" BOOLEAN NOT NULL DEFAULT true,
  "operationalNote" TEXT
);
INSERT INTO "SystemSetting" (id) VALUES (1);

CREATE UNIQUE INDEX "DirectorySyncRun_one_queued_idx"
  ON "DirectorySyncRun" (status) WHERE status = 'queued';

COMMIT;

