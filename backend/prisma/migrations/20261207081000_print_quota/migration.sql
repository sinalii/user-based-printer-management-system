CREATE TABLE "PrinterQueue" (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL
);

CREATE TABLE "DepartmentQuota" (
    "departmentId" INTEGER NOT NULL REFERENCES "Department"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    period TEXT NOT NULL,
    allocated INTEGER NOT NULL CHECK (allocated >= 0),
    used INTEGER NOT NULL DEFAULT 0 CHECK (used >= 0),
    PRIMARY KEY ("departmentId", period)
);

CREATE TABLE "PrintJob" (
    "queueId" TEXT NOT NULL REFERENCES "PrinterQueue"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    "jobId" TEXT NOT NULL,
    owner TEXT NOT NULL,
    pages INTEGER,
    "employeeName" TEXT,
    "departmentId" INTEGER REFERENCES "Department"(id) ON DELETE SET NULL ON UPDATE CASCADE,
    "departmentName" TEXT,
    decision TEXT NOT NULL,
    reason TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY ("queueId", "jobId")
);

CREATE INDEX "PrintJob_departmentId_createdAt_idx" ON "PrintJob"("departmentId", "createdAt");
