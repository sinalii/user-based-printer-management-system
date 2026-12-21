ALTER TABLE "SpoolerJob" ADD COLUMN "sourceComputerName" TEXT;
ALTER TABLE "PrintJob" ADD COLUMN "sourceComputerName" TEXT, ADD COLUMN "documentName" TEXT,
    ADD COLUMN "assignmentRequired" BOOLEAN NOT NULL DEFAULT false;
