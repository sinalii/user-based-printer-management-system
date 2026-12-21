ALTER TABLE "User" ADD COLUMN role TEXT CHECK (role IN ('admin', 'manager'));
ALTER TABLE "User" ADD COLUMN "accessTokenHash" TEXT;
CREATE UNIQUE INDEX "User_accessTokenHash_key" ON "User"("accessTokenHash");
