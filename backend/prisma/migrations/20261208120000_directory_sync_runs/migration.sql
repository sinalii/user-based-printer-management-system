CREATE TABLE IF NOT EXISTS "DirectorySyncRun" (
    id SERIAL PRIMARY KEY,
    "startedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
    "finishedAt" TIMESTAMPTZ,
    status TEXT NOT NULL DEFAULT 'running',
    "newEmployees" INTEGER,
    "updatedEmployees" INTEGER,
    "deactivatedEmployees" INTEGER,
    "computerCount" INTEGER,
    error TEXT
);
