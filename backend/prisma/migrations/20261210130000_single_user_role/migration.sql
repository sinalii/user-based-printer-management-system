BEGIN;

LOCK TABLE "User", "UserRole" IN ACCESS EXCLUSIVE MODE;
ALTER TABLE "User" ADD COLUMN "roleId" INTEGER REFERENCES "Role"(id) ON DELETE RESTRICT ON UPDATE CASCADE;

-- Manager replaces Employee. Other combinations need an explicit decision.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "UserRole" ur JOIN "Role" r ON r.id = ur."roleId"
    GROUP BY ur."userId"
    HAVING count(*) > 1 AND array_agg(r.code ORDER BY r.code) <> ARRAY['employee', 'manager']
  ) THEN
    RAISE EXCEPTION 'Resolve ambiguous multi-role accounts before migrating to one role per user';
  END IF;
END
$$;

UPDATE "User" u SET "roleId" = chosen."roleId"
FROM (
  SELECT DISTINCT ON (ur."userId") ur."userId", ur."roleId"
  FROM "UserRole" ur JOIN "Role" r ON r.id = ur."roleId"
  ORDER BY ur."userId", (r.code = 'manager') DESC
) chosen
WHERE u.id = chosen."userId";

CREATE INDEX "User_roleId_idx" ON "User"("roleId");

INSERT INTO "AdminAudit" (action, subject, "createdAt")
SELECT 'Migrated role assignment',
       concat(u."printUsername", ' / ', r.code, ' / assigned by ', COALESCE(actor."printUsername", 'system')),
       ur."assignedAt"
FROM "UserRole" ur
JOIN "User" u ON u.id = ur."userId"
JOIN "Role" r ON r.id = ur."roleId"
LEFT JOIN "User" actor ON actor.id = ur."assignedById";

DELETE FROM "DashboardSession" s USING (
  SELECT "userId" FROM "UserRole" GROUP BY "userId" HAVING count(*) > 1
) changed WHERE s."userId" = changed."userId";

CREATE FUNCTION log_user_role_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."roleId" IS NOT DISTINCT FROM OLD."roleId" THEN RETURN NEW; END IF;
  END IF;
  IF NEW."roleId" IS NOT NULL THEN
    INSERT INTO "AdminAudit" (action, subject)
    SELECT 'Account role set', concat(NEW."printUsername", ' / ', code) FROM "Role" WHERE id = NEW."roleId";
  ELSE
    IF TG_OP = 'UPDATE' THEN
      INSERT INTO "AdminAudit" (action, subject) VALUES ('Account role removed', NEW."printUsername");
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER user_role_change_audit
AFTER INSERT OR UPDATE OF "roleId" ON "User"
FOR EACH ROW EXECUTE FUNCTION log_user_role_change();

DROP TABLE "UserRole";

COMMIT;
