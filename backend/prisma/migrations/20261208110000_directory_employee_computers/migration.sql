CREATE OR REPLACE VIEW "DirectoryEmployeeComputer" AS
WITH computer_names AS (
    SELECT "computerAccount", "computerName", department,
           lower(substring(upper("computerName") FROM '^[^-]+-(.+)-(?:L|LN|D|DN)$')) AS account_name
    FROM "DirectoryComputer"
),
ranked_matches AS (
    SELECT c."computerAccount", c."computerName", c.department, e."objectGuid",
           dense_rank() OVER (
               PARTITION BY c."computerAccount"
               ORDER BY (lower(e.username) = c.account_name) DESC
           ) AS match_rank
    FROM computer_names c
    JOIN "DirectoryEmployee" e ON e.active AND (
        lower(e.username) = c.account_name OR split_part(lower(e.username), '.', 1) = c.account_name
    )
),
best_matches AS (
    SELECT *, count(*) OVER (PARTITION BY "computerAccount") AS candidate_count
    FROM ranked_matches
    WHERE match_rank = 1
)
SELECT e.username, e.email, COALESCE(e."sourceDepartment", m.department) AS department, m."computerName"
FROM "DirectoryEmployee" e
LEFT JOIN best_matches m ON m."objectGuid" = e."objectGuid" AND m.candidate_count = 1
WHERE e.active;
