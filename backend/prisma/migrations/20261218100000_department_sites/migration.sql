BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TABLE "Site" (id serial PRIMARY KEY, name text NOT NULL UNIQUE);
INSERT INTO "Site" (name) VALUES ('Avissawella'), ('Thalawa'), ('Thambuththegama'), ('Imbulana'), ('Ulapane');

-- Preserve the IDs referenced by historical jobs, assignments and budgets.
ALTER TABLE "Department" ADD COLUMN "siteId" integer NOT NULL DEFAULT 1
  REFERENCES "Site"(id) ON DELETE RESTRICT ON UPDATE CASCADE;
-- Reserve qualified names for directory routing, never as local names.
ALTER TABLE "Department" ADD CONSTRAINT "Department_local_name" CHECK
  (btrim(name) !~* '^(Avissawella|Thalawa|Thambuththegama|Imbulana|Ulapane)[.]');
DROP INDEX "Department_normalized_name_key";
CREATE UNIQUE INDEX "Department_site_normalized_name_key" ON "Department" ("siteId", lower(btrim(name)));

CREATE VIEW "SiteDepartment" AS
SELECT d.id, d."siteId", s.name AS site, d.name AS "localName", s.name || '.' || btrim(d.name) AS name
FROM "Department" d JOIN "Site" s ON s.id=d."siteId";

-- Unqualified directory values retain their original Avissawella meaning.
CREATE VIEW "DepartmentLookup" AS
SELECT id, name FROM "SiteDepartment"
UNION ALL
SELECT id, name FROM "Department" WHERE "siteId"=1;

CREATE OR REPLACE VIEW "EmployeePrintRoster" AS
WITH grouped AS (
  SELECT e.username, e.email,
    CASE WHEN count(DISTINCT lower(nullif(btrim(a.department),'')))=1
      THEN min(nullif(btrim(a.department),'')) END AS department
  FROM "Employee" e JOIN "EmployeePcAssignment" a ON a.email=e.email
  GROUP BY e.username,e.email
)
SELECT g.username, g.email, g.department, d.id AS "departmentId"
FROM grouped g LEFT JOIN LATERAL (
  SELECT min(id) AS id FROM "DepartmentLookup" WHERE lower(btrim(name))=lower(btrim(g.department))
  HAVING count(*)=1
) d ON true;

COMMIT;
