ALTER TABLE "User"
  ADD COLUMN "directoryGuid" UUID REFERENCES "DirectoryEmployee"("objectGuid") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD COLUMN "requestedDepartmentId" INTEGER REFERENCES "Department"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD COLUMN "directoryVerifiedAt" TIMESTAMPTZ;

CREATE UNIQUE INDEX "User_directoryGuid_key" ON "User"("directoryGuid");
