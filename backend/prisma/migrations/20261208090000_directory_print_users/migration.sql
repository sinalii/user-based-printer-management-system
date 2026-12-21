DO $migration$
BEGIN
-- Some databases already have the view layout that the later computer migration installs.
-- Preserve that layout and let the later migration replace its definition in place.
IF ARRAY(
    SELECT column_name::text
    FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'DirectoryPrintUser'
    ORDER BY ordinal_position
) = ARRAY['computerName', 'department', 'computerAccount'] THEN
    RETURN;
END IF;

CREATE OR REPLACE VIEW "DirectoryPrintUser" AS
WITH account_keys AS (
    SELECT "objectGuid", username AS account_key
    FROM "DirectoryEmployee"
    WHERE active
    UNION ALL
    SELECT "objectGuid", "principalName" AS account_key
    FROM "DirectoryEmployee"
    WHERE active AND "principalName" IS NOT NULL
),
unique_accounts AS (
    SELECT account_key, (array_agg(DISTINCT "objectGuid"))[1] AS "objectGuid"
    FROM account_keys
    GROUP BY account_key
    HAVING count(DISTINCT "objectGuid") = 1
),
latest_owner AS (
    SELECT DISTINCT ON (a."objectGuid") a."objectGuid", j.owner
    FROM "SpoolerJob" j
    JOIN unique_accounts a
      ON a.account_key = CASE
          WHEN starts_with(lower(trim(j.owner)), 'guston' || chr(92))
          THEN substr(lower(trim(j.owner)), 8)
          ELSE lower(trim(j.owner))
      END
    ORDER BY a."objectGuid", j."observedAt" DESC, j.owner
)
SELECT e.username, e."sourceDepartment" AS department,
       COALESCE(j.owner, 'GUSTON' || chr(92) || e.username) AS "pcUsername"
FROM "DirectoryEmployee" e
LEFT JOIN latest_owner j ON j."objectGuid" = e."objectGuid"
WHERE e.active;
END;
$migration$;
