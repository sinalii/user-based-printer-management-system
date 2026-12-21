CREATE TABLE "WindowsAgent" (
    id TEXT PRIMARY KEY,
    "computerName" TEXT NOT NULL,
    "queueId" TEXT NOT NULL REFERENCES "PrinterQueue"(id) ON UPDATE CASCADE,
    "tokenHash" TEXT NOT NULL,
    "lastSeen" TIMESTAMPTZ,
    "queueHealthy" BOOLEAN
);

CREATE TABLE "SpoolerJob" (
    "agentId" TEXT NOT NULL REFERENCES "WindowsAgent"(id) ON UPDATE CASCADE,
    "windowsJobId" BIGINT NOT NULL,
    "submittedAt" TIMESTAMPTZ NOT NULL,
    "observedAt" TIMESTAMPTZ NOT NULL,
    owner TEXT NOT NULL,
    "documentName" TEXT NOT NULL,
    pages INTEGER,
    status TEXT NOT NULL,
    present BOOLEAN NOT NULL,
    PRIMARY KEY ("agentId", "windowsJobId", "submittedAt")
);

CREATE TABLE "SpoolerEvent" (
    "agentId" TEXT NOT NULL,
    "eventId" UUID NOT NULL,
    "windowsJobId" BIGINT NOT NULL,
    "submittedAt" TIMESTAMPTZ NOT NULL,
    "observedAt" TIMESTAMPTZ NOT NULL,
    pages INTEGER,
    status TEXT NOT NULL,
    present BOOLEAN NOT NULL,
    PRIMARY KEY ("agentId", "eventId"),
    FOREIGN KEY ("agentId", "windowsJobId", "submittedAt")
        REFERENCES "SpoolerJob"("agentId", "windowsJobId", "submittedAt") ON UPDATE CASCADE
);
