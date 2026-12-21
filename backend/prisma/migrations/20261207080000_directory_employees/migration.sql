CREATE TABLE "DirectoryEmployee" (
    "objectGuid" UUID PRIMARY KEY,
    "username" TEXT NOT NULL,
    "principalName" TEXT,
    "displayName" TEXT,
    "email" TEXT,
    "sourceDepartment" TEXT,
    "departmentId" INTEGER REFERENCES "Department"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    "active" BOOLEAN NOT NULL DEFAULT true
);

CREATE INDEX "DirectoryEmployee_username_active_idx" ON "DirectoryEmployee"("username", "active");
CREATE INDEX "DirectoryEmployee_principalName_active_idx" ON "DirectoryEmployee"("principalName", "active");
