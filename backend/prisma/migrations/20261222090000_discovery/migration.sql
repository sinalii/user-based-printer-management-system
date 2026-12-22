CREATE TABLE "PrintHost" (
 id text PRIMARY KEY, host text NOT NULL, credential text NOT NULL, ip text NOT NULL,
 version text NOT NULL, installed timestamptz NOT NULL DEFAULT now(), seen timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE "QueueRequest" (
 id text PRIMARY KEY, installation text NOT NULL REFERENCES "PrintHost"(id),
 queue text NOT NULL, driver text NOT NULL, port text NOT NULL,
 status text NOT NULL DEFAULT 'pending', binding text, present boolean NOT NULL DEFAULT true,
 created timestamptz NOT NULL DEFAULT now(), history jsonb NOT NULL DEFAULT '[]'
);
CREATE UNIQUE INDEX "QueueRequest_identity" ON "QueueRequest"(installation, lower(queue));
CREATE UNIQUE INDEX "QueueRequest_active" ON "QueueRequest"(binding) WHERE status='approved';
