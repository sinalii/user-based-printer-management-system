# PrintPilot database review and approval plan

**Decision requested** Approve validation and preparation of integrity checks. Defer physical removal, time conversion and restructuring until separately reviewed.

I extracted SQL in memory from the 17 December 2026 PostgreSQL 18.7 custom archive **pms_initial backup.sql** using pg_restore. No database connection, restore or SQL execution. The snapshot contains **20 tables, 138 stored columns, 446 rows, 16 foreign keys and one four-column view** including migration metadata. Findings reflect static source and archive review. External consumers, live workload and deployed version alignment remain unverified.

## Role-based access control proposal

Provide a **Role-Permission Matrix** for administering role-based access control (RBAC). Group permissions by functional module, with one row per permission and one column per role. Use independent checkboxes for editable grants. Display protected grants and unavailable actions as locked cells with explanatory text. Before saving, preview additions, revocations and the number of accounts assigned to the affected role.

For individual reviews, provide a filtered **User-Permission Matrix** showing inherited grants, source role and department or ownership limits. Route individual changes through role assignment and explain the impact of editing a shared role. Avoid physical columns for users or roles. Direct personal exceptions would require a separate decision on precedence, expiry and audit.

The existing frontend/role-permissions.js already renders role columns, checkboxes, locks and per-role saves. Extend it with module sections and a change preview. backend/src/user-admin.js limits editing to manager, employee and executive, prevents non-admin self-role edits and limits non-admin delegation to held grants. Preserve server enforcement, transactional edits and auditing. Detect concurrent edits before replacing a selection.

### Actual direct grants

Yes indicates a stored pair. A dash means no direct grant. backend/src/access-control.js also checks role, ownership and department scope. The administrator column is protected. Export is classified as view but has its own permission.

|Module|Permission|Purpose|Type|Administrator|Department Manager|Employee|Executive Viewer|
|---|---|---|---|---|---|---|---|
|Access|`managers.review`|Review manager account and department-access requests|manage|Yes|-|-|-|
|Access|`permissions.manage`|Configure permissions for predefined roles|manage|Yes|-|-|-|
|Access|`roles.assign`|Assign roles and department access|manage|Yes|-|-|-|
|Access|`roles.view`|View predefined roles and their permissions|view|Yes|-|-|-|
|Access|`users.create`|Create new portal accounts|manage|Yes|-|-|-|
|Access|`users.deactivate`|Deactivate portal accounts|manage|Yes|-|-|-|
|Access|`users.update`|Update existing portal accounts|manage|Yes|-|-|-|
|Access|`users.view`|View portal accounts|view|Yes|-|-|-|
|Administration|`agents.manage`|Configure, register and deactivate Print Agents|manage|Yes|-|-|-|
|Administration|`audit.export`|Export administrative audit records|view|Yes|-|-|-|
|Administration|`audit.view`|View administrative changes|view|Yes|-|-|-|
|Administration|`departments.manage`|Create and rename departments|manage|Yes|-|-|-|
|Administration|`departments.view`|View department information within the assigned scope|view|Yes|Yes|Yes|Yes|
|Administration|`policies.manage`|Configure print policies|manage|Yes|-|-|-|
|Administration|`policies.view`|View configured print policies|view|Yes|Yes|Yes|Yes|
|Administration|`printers.manage`|Configure printer queues|manage|Yes|-|-|-|
|Administration|`system.settings.manage`|Configure general PrintPilot settings|manage|Yes|-|-|-|
|Printing|`agents.view`|View agent connections and observed queue activity|view|Yes|-|-|-|
|Printing|`printers.view`|View printer activity and availability|view|Yes|Yes|-|Yes|
|Printing|`printjobs.view_all`|View company-wide print activity|view|Yes|-|-|Yes|
|Printing|`printjobs.view_department`|View print activity for assigned departments|view|Yes|Yes|Yes|-|
|Printing|`printjobs.view_own`|View personal print activity|view|Yes|-|Yes|-|
|Quotas|`quotas.approve`|Approve or reject department quota increase requests|manage|Yes|-|-|-|
|Quotas|`quotas.history.view`|View previous department quota periods within the assigned scope|view|Yes|Yes|Yes|Yes|
|Quotas|`quotas.manage`|Set and adjust department quota allocations|manage|Yes|-|-|-|
|Quotas|`quotas.request`|Request additional quota for a managed department|manage|Yes|Yes|-|-|
|Quotas|`quotas.view`|View shared quota balances within the assigned scope|view|Yes|Yes|Yes|Yes|
|Reporting|`reports.export`|Export reports within the assigned scope|view|Yes|Yes|-|Yes|
|Reporting|`reports.view_all`|View company-wide print totals|view|Yes|-|-|Yes|
|Reporting|`reports.view_department`|View assigned department print totals|view|Yes|Yes|-|-|
|Reporting|`reports.view_own`|View personal print totals|view|Yes|-|Yes|-|
|**Totals**|31 actions|55 grants||31|9|7|8|

## Removal summary

**No immediate drops.** The only retirement candidate is **PrintJob.directoryGuid** and its index **PrintJob_directoryGuid_createdAt_idx**. The snapshot has zero PrintJob rows, so production usage remains unknown. Current userId attribution cannot reconstruct an original GUID after reassignment or deletion. Check non-null values, historical identity requirements, exports, external SQL, Prisma clients and index use across a representative period. Preserve a recoverable mapping by queueId and jobId. If any dependency remains, retain it. Otherwise retire readers first and remove the index and column only in a separately approved migration. Keep EmployeePcAssignment.assignedEmployeeAdGuid.

## Modification summary

Proposed checks preserve types and values unless stated. Repeated rules apply separately to each field.

- **Department.name** Require nonblank names and unique lower(btrim(name)) to match roster lookup. Resolve collisions and update upserts and duplicate handling before replacing exact uniqueness.
- **DepartmentQuota.period** Validate real calendar keys YYYY-MM, YYYY-MM-DD or Monday YYYY-MM-DD-W. Length alone permits invalid renewal inputs. Retain text and composite references for API and renewal compatibility.
- **DirectorySyncRun.status** Check queued, running, succeeded or failed to prevent scheduling errors. Coordinate new states with workers.
- **DirectorySyncRun.finishedAt** Require completion at or after start when present. Verify retry path and preserve null while unfinished.
- **DirectorySyncRun.newEmployees, DirectorySyncRun.updatedEmployees, DirectorySyncRun.deactivatedEmployees, DirectorySyncRun.computerCount** Require nonnegative counts. Preserve null for unreported metrics and verify failed runs do not use negative sentinels.
- **PrintJob.pages, SpoolerJob.pages, SpoolerEvent.pages** Check positive when known to match ingestion. Preserve null for unknown pages and investigate legacy zeros before enforcement to avoid rejecting retries.
- **PrintJob.decision** Check allow, hold or block after verifying producers. Observed is synthesized by print-history.js. New decisions require coordinated deployment.
- **PrintJob.createdAt** Consider timestamptz(3) after proving source timezone per writer. The default casts current time to zone-free values while history assumes UTC. Update both UNION branches, quota boundaries, Prisma and exports together or jobs may move between days.
- **QuotaRequest.decidedAt** Require null for pending and a timestamp at or after creation for approved or rejected requests. dashboard.js updates both fields together. Investigate incomplete legacy decisions first.

## Table consolidation and other improvements

- **No merger or table elimination recommended.** Session and verification lifetimes differ. Roles share permissions. Requests have independent histories. Observations, latest spooler state and decisions have distinct write rules.
- **Directory normalization is conditional.** Across 202 assignments, 148 GUIDs occur and 44 have multiple PCs. Username and email agree within every GUID, but three GUIDs have differing raw department values and 108 assignments have null departments. If growth justifies it, store GUID, username and email once per directory identity and retain department on assignment. Compare roster outputs before switching. The 54 repeated identity occurrences alone offer limited savings.
- **Measure storage first.** Profile table and index sizes, write rates, expired sessions, event growth and document retention. Test representative plans for history and quota aggregation. Keep new indexes only where latency gains justify write cost.
- **Optional additions** include reviewer attribution on QuotaRequest and actor attribution on AdminAudit. Review request deletion policy separately. These improve accountability and add storage.

## Individual table reviews

Each row shows archive definition, purpose and recommendation. Checks retain the underlying fact. Keys and outbound references precede the columns. Source filenames refer to backend/src unless otherwise stated.

### 1. AdminAudit (43 rows)

Keep the append-only history. The archive has nine triggers including eight audit triggers. Inspect log_admin_change, log_portal_access_change and log_user_role_change before changing source fields. For attribution, consider a nullable actor user reference plus an explicit system source. Pass actor context transactionally and leave legacy actors unknown. Subject text alone cannot reliably identify who made a change.

- `PRIMARY KEY (id)`

|Column|Current definition|Purpose|Recommendation|
|---|---|---|---|
|`id`|`integer NOT NULL`|Event key|Keep|
|`action`|`text NOT NULL`|Operation label|Keep|
|`subject`|`text NOT NULL`|Affected object or context|Keep|
|`createdAt`|`timestamp with time zone DEFAULT now() NOT NULL`|Event instant|Keep|

### 2. DashboardSession (1 rows)

Keep separate for concurrent sessions and independent expiry. User deletion cascades. The expiry index supports cleanup. Test a userId index if account-wide revocation becomes slow. See dashboard-auth.js.

- `PRIMARY KEY ("tokenHash")`
- `FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE`
- `CREATE INDEX "DashboardSession_expiresAt_idx" ON public."DashboardSession" USING btree ("expiresAt");`

|Column|Current definition|Purpose|Recommendation|
|---|---|---|---|
|`tokenHash`|`text NOT NULL`|Session credential digest and key|Keep|
|`userId`|`integer NOT NULL`|Signed-in account|Keep|
|`expiresAt`|`timestamp with time zone NOT NULL`|Expiry instant|Keep|

### 3. Department (3 rows)

Retain the shared entity. EmployeePrintRoster resolves only unambiguous normalized names. Align writes and lookup before switching uniqueness. Renames can interrupt directory matches even when foreign keys remain valid.

- `PRIMARY KEY (id)`
- `CREATE UNIQUE INDEX "Department_name_key" ON public."Department" USING btree (name);`

|Column|Current definition|Purpose|Recommendation|
|---|---|---|---|
|`id`|`integer NOT NULL`|Stable department key|Keep|
|`name`|`text NOT NULL`|Display and directory matching label|Require nonblank names and unique lower(btrim(name)) to match roster lookup. Resolve collisions and update upserts and duplicate handling before replacing exact uniqueness.|

### 4. DepartmentQuota (1 rows)

Keep both dates because active windows can be shortened. Keep monthlyAllowance because a one-off increase need not recur. print-jobs.js locks all applicable plans and charges them together. print-history.js adds unmatched observations for display only. Recomputing used from displayed jobs could double count or change concurrent decisions. Derive remaining and label observed usage separately. Preserve nonnegative checks and date order. Avoid a blanket overlap ban across daily, weekly and monthly caps.

- `PRIMARY KEY ("departmentId", period)`
- `FOREIGN KEY ("departmentId") REFERENCES public."Department"(id) ON UPDATE CASCADE ON DELETE RESTRICT`

|Column|Current definition|Purpose|Recommendation|
|---|---|---|---|
|`departmentId`|`integer NOT NULL`|Plan owner|Keep|
|`period`|`text NOT NULL`|Calendar key within department|Validate real calendar keys YYYY-MM, YYYY-MM-DD or Monday YYYY-MM-DD-W. Length alone permits invalid renewal inputs. Retain text and composite references for API and renewal compatibility.|
|`allocated`|`integer NOT NULL`|Effective page cap|Keep|
|`used`|`integer DEFAULT 0 NOT NULL`|Authorized page counter|Keep|
|`endDate`|`date NOT NULL`|Last active date|Keep|
|`startDate`|`date NOT NULL`|First active date|Keep|
|`allocationChangedAt`|`timestamp with time zone`|Last allocation adjustment|Keep|
|`monthlyAllowance`|`integer`|Recurring monthly baseline|Keep|

### 5. DirectorySyncRun (0 rows)

Retain per-run metrics because sync-directory.js replaces the workstation snapshot. Prior changes cannot be reconstructed from current rows. Retain the partial unique queued index. Recheck worker restart and failure paths in ad-sync-service.js before enforcing lifecycle checks.

- `PRIMARY KEY (id)`
- `CREATE UNIQUE INDEX "DirectorySyncRun_one_queued_idx" ON public."DirectorySyncRun" USING btree (status) WHERE (status = 'queued'::text);`

|Column|Current definition|Purpose|Recommendation|
|---|---|---|---|
|`id`|`integer NOT NULL`|Run key|Keep|
|`startedAt`|`timestamp with time zone DEFAULT now() NOT NULL`|Initial or running timestamp|Keep|
|`finishedAt`|`timestamp with time zone`|Completion instant|Require completion at or after start when present. Verify retry path and preserve null while unfinished.|
|`status`|`text DEFAULT 'running'::text NOT NULL`|Worker lifecycle|Check queued, running, succeeded or failed to prevent scheduling errors. Coordinate new states with workers.|
|`newEmployees`|`integer`|Added identity count|Require nonnegative counts. Preserve null for unreported metrics and verify failed runs do not use negative sentinels.|
|`updatedEmployees`|`integer`|Changed identity count|Require nonnegative counts. Preserve null for unreported metrics and verify failed runs do not use negative sentinels.|
|`deactivatedEmployees`|`integer`|Removed identity count|Require nonnegative counts. Preserve null for unreported metrics and verify failed runs do not use negative sentinels.|
|`computerCount`|`integer`|Computer total|Require nonnegative counts. Preserve null for unreported metrics and verify failed runs do not use negative sentinels.|
|`error`|`text`|Failure diagnostic|Keep|

### 6. EmployeeOnboardingCode (0 rows)

Keep independent because verification can precede account creation. Preserve the 0 to 5 bound and one challenge per email. Use consistent email normalization and expire stale challenges. Zero rows does not establish disuse.

- `PRIMARY KEY (email)`

|Column|Current definition|Purpose|Recommendation|
|---|---|---|---|
|`email`|`text NOT NULL`|Email challenge key|Keep|
|`codeHash`|`text NOT NULL`|Verification digest|Keep|
|`expiresAt`|`timestamp with time zone NOT NULL`|Validity deadline|Keep|
|`attempts`|`integer DEFAULT 0 NOT NULL`|Failed attempts|Keep|

### 7. EmployeePcAssignment (202 rows)

Keep separate from portal users. Sync uses GUIDs for identity comparison and email fallback. Raw department text survives failed mappings. Keep both exact PK and normalized uniqueness until all writers use canonical keys. Consider a directory identity parent only if repeated GUIDs have consistent attributes and material growth. Preserve null GUIDs, ambiguous email suppression, sync replacement and the roster view.

- `PRIMARY KEY ("computerName")`
- `CREATE UNIQUE INDEX "EmployeePcAssignment_normalized_computerName_key" ON public."EmployeePcAssignment" USING btree (lower(btrim("computerName")));`

|Column|Current definition|Purpose|Recommendation|
|---|---|---|---|
|`computerName`|`text NOT NULL`|Current workstation key|Keep|
|`username`|`text NOT NULL`|Directory account|Keep|
|`department`|`text`|Raw directory department|Keep|
|`email`|`text`|Directory contact|Keep|
|`assignedEmployeeAdGuid`|`uuid`|Stable directory identity|Keep|

### 8. Permission (31 rows)

Keep all five. The matrix displays descriptions, codes and access types. user-admin.js orders by module. Permission suffixes include export and scoped reads, so parsing a suffix cannot replace the checked classification. A manage grant does not automatically establish a view grant.

- `UNIQUE (code)`
- `PRIMARY KEY (id)`

|Column|Current definition|Purpose|Recommendation|
|---|---|---|---|
|`id`|`integer NOT NULL`|Catalog key|Keep|
|`code`|`text NOT NULL`|Machine authorization identifier|Keep|
|`description`|`text NOT NULL`|Human-readable action|Keep|
|`module`|`text NOT NULL`|Catalog grouping|Keep|
|`accessType`|`text NOT NULL`|View or manage classification|Keep|

### 9. PrintJob (0 rows)

Preserve the composite key for retries and held-job reconsideration. Department and user references can become null on deletion. Names preserve context after renames or deletion. Owner exists even for unmatched jobs. Keep document labels subject to retention review. Queue deletion is restricted. The migration 20261209160000_workstation_account_roster removed the GUID foreign key and linked history to users. Current decision inserts and history projections omit the GUID.

- `PRIMARY KEY ("queueId", "jobId")`
- `FOREIGN KEY ("departmentId") REFERENCES public."Department"(id) ON UPDATE CASCADE ON DELETE SET NULL`
- `FOREIGN KEY ("queueId") REFERENCES public."PrinterQueue"(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- `FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL`
- `CREATE INDEX "PrintJob_createdAt_idx" ON public."PrintJob" USING btree ("createdAt");`
- `CREATE INDEX "PrintJob_departmentId_createdAt_idx" ON public."PrintJob" USING btree ("departmentId", "createdAt");`
- `CREATE INDEX "PrintJob_directoryGuid_createdAt_idx" ON public."PrintJob" USING btree ("directoryGuid", "createdAt");`
- `CREATE INDEX "PrintJob_userId_createdAt_idx" ON public."PrintJob" USING btree ("userId", "createdAt");`

|Column|Current definition|Purpose|Recommendation|
|---|---|---|---|
|`queueId`|`text NOT NULL`|Queue identity|Keep|
|`jobId`|`text NOT NULL`|Queue-local retry key|Keep|
|`owner`|`text NOT NULL`|Submitted owner|Keep|
|`pages`|`integer`|Known page count|Check positive when known to match ingestion. Preserve null for unknown pages and investigate legacy zeros before enforcement to avoid rejecting retries.|
|`employeeName`|`text`|Employee snapshot|Keep|
|`departmentId`|`integer`|Billing reference|Keep|
|`departmentName`|`text`|Billing label snapshot|Keep|
|`decision`|`text NOT NULL`|Enforcement result|Check allow, hold or block after verifying producers. Observed is synthesized by print-history.js. New decisions require coordinated deployment.|
|`reason`|`text NOT NULL`|Decision explanation|Keep|
|`createdAt`|`timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL`|Decision record time|Consider timestamptz(3) after proving source timezone per writer. The default casts current time to zone-free values while history assumes UTC. Update both UNION branches, quota boundaries, Prisma and exports together or jobs may move between days.|
|`sourceComputerName`|`text`|Origin workstation|Keep|
|`documentName`|`text`|Document label|Keep|
|`assignmentRequired`|`boolean DEFAULT false NOT NULL`|Assignment verification context|Keep|
|`directoryGuid`|`uuid`|Legacy directory identity|Conditional retirement only. See removal summary.|
|`userId`|`integer`|Attributed portal account|Keep|

### 10. PrintPolicy (0 rows)

Keep independently configurable rules. print-jobs.js prioritizes block then threshold and ID. Preserve positive thresholds, checked decisions and unique names. An empty rule set still permits future configuration.

- `UNIQUE (name)`
- `PRIMARY KEY (id)`

|Column|Current definition|Purpose|Recommendation|
|---|---|---|---|
|`id`|`integer NOT NULL`|Rule key|Keep|
|`name`|`text NOT NULL`|Unique policy label|Keep|
|`maxPages`|`integer NOT NULL`|Page threshold|Keep|
|`decision`|`text NOT NULL`|Block or hold action|Keep|
|`enabled`|`boolean DEFAULT true NOT NULL`|Activation switch|Keep|

### 11. PrinterQueue (1 rows)

Keep separate from agent instances. Queue authentication in print-jobs.js differs from agent authentication in agents.js. Metadata is accepted by admin.js. Verify endpoint formats before considering inet because hostnames would fail. Preserve the 500 to 30000 ms central configuration check and the trigger on Windows target and polling changes. Do not infer the revision from agent acknowledgements.

- `PRIMARY KEY (id)`
- `FOREIGN KEY ("departmentId") REFERENCES public."Department"(id) ON UPDATE CASCADE ON DELETE SET NULL`

|Column|Current definition|Purpose|Recommendation|
|---|---|---|---|
|`id`|`text NOT NULL`|Queue key|Keep|
|`name`|`text NOT NULL`|Display label|Keep|
|`tokenHash`|`text NOT NULL`|Queue credential digest|Keep|
|`departmentId`|`integer`|Default department|Keep|
|`ipAddress`|`text`|Network endpoint|Keep|
|`driver`|`text`|Driver metadata|Keep|
|`windowsQueue`|`text`|Windows spooler target|Keep|
|`location`|`text`|Physical location|Keep|
|`groupName`|`text`|Administrative grouping|Keep|
|`connectionType`|`text`|Connection metadata|Keep|
|`pollIntervalMs`|`integer`|Polling cadence|Keep|
|`configVersion`|`integer DEFAULT 1 NOT NULL`|Desired configuration revision|Keep|

### 12. QuotaRequest (1 rows)

Keep the composite plan reference. Multiple requests can target one plan. Preserve positive pages and requester deletion restriction. Parent deletion currently cascades to requests. Decide whether approval history must survive removal before changing to RESTRICT and updating plan cleanup. Consider an optional reviewer reference for future decisions. Do not infer past reviewers.

- `PRIMARY KEY (id)`
- `FOREIGN KEY ("departmentId", period) REFERENCES public."DepartmentQuota"("departmentId", period) ON UPDATE CASCADE ON DELETE CASCADE`
- `FOREIGN KEY ("requesterId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- `CREATE INDEX "QuotaRequest_departmentId_createdAt_idx" ON public."QuotaRequest" USING btree ("departmentId", "createdAt");`

|Column|Current definition|Purpose|Recommendation|
|---|---|---|---|
|`id`|`integer NOT NULL`|Request key|Keep|
|`departmentId`|`integer NOT NULL`|Plan owner|Keep|
|`period`|`text NOT NULL`|Plan calendar key|Keep|
|`requesterId`|`integer NOT NULL`|Submitting user|Keep|
|`pages`|`integer NOT NULL`|Requested increment|Keep|
|`reason`|`text NOT NULL`|Business justification|Keep|
|`status`|`text DEFAULT 'pending'::text NOT NULL`|Review state|Keep|
|`createdAt`|`timestamp with time zone DEFAULT now() NOT NULL`|Submission instant|Keep|
|`decidedAt`|`timestamp with time zone`|Review instant|Require null for pending and a timestamp at or after creation for approved or rejected requests. dashboard.js updates both fields together. Investigate incomplete legacy decisions first.|

### 13. Role (4 rows)

Retain separate roles. access-control.js branches on role codes for scope and user-admin.js uses them for assignment and editing. Renaming a label must not alter privileges. Description is served by the API even though the matrix header uses name. A role description conveys intent beyond current grants.

- `UNIQUE (code)`
- `PRIMARY KEY (id)`

|Column|Current definition|Purpose|Recommendation|
|---|---|---|---|
|`id`|`integer NOT NULL`|Role key|Keep|
|`code`|`text NOT NULL`|Stable application identifier|Keep|
|`name`|`text NOT NULL`|Display label|Keep|
|`description`|`text NOT NULL`|Role guidance|Keep|

### 14. RolePermission (55 rows)

Keep the two-column junction. Its primary key prevents duplicate grants. Role deletion cascades and permission deletion is restricted. Inserts and deletes trigger auditing. No surrogate ID, granted flag or column per account is needed. Missing pairs represent absent direct grants.

- `PRIMARY KEY ("roleId", "permissionId")`
- `FOREIGN KEY ("permissionId") REFERENCES public."Permission"(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- `FOREIGN KEY ("roleId") REFERENCES public."Role"(id) ON UPDATE CASCADE ON DELETE CASCADE`

|Column|Current definition|Purpose|Recommendation|
|---|---|---|---|
|`roleId`|`integer NOT NULL`|Role receiving access|Keep|
|`permissionId`|`integer NOT NULL`|Granted catalog action|Keep|

### 15. SpoolerEvent (44 rows)

Keep immutable observations and retry keys. The three job fields form one foreign key to SpoolerJob. Deleting events can allow retries to be processed again. Set retention only after defining replay and reporting windows. Benchmark an index on agentId, windowsJobId, submittedAt, observedAt for history retrieval.

- `PRIMARY KEY ("agentId", "eventId")`
- `FOREIGN KEY ("agentId", "windowsJobId", "submittedAt") REFERENCES public."SpoolerJob"("agentId", "windowsJobId", "submittedAt") ON UPDATE CASCADE ON DELETE RESTRICT`

|Column|Current definition|Purpose|Recommendation|
|---|---|---|---|
|`agentId`|`text NOT NULL`|Agent identity|Keep|
|`eventId`|`uuid NOT NULL`|Retry-safe event UUID|Keep|
|`windowsJobId`|`bigint NOT NULL`|Windows job number|Keep|
|`submittedAt`|`timestamp with time zone NOT NULL`|Job submission instant|Keep|
|`observedAt`|`timestamp with time zone NOT NULL`|Observation instant|Keep|
|`pages`|`integer`|Pages at observation|Check positive when known to match ingestion. Preserve null for unknown pages and investigate legacy zeros before enforcement to avoid rejecting retries.|
|`status`|`text NOT NULL`|Reported state|Keep|
|`present`|`boolean NOT NULL`|Presence at observation|Keep|

### 16. SpoolerJob (13 rows)

Keep the current snapshot. agents.js updates it only for equally recent or newer observations. Events lack owner, document and workstation. Rebuilding on every read would need extra data and deterministic tie handling. Keep status open to Windows values. Presence and status answer different questions. print-history.js excludes observations with matching decision keys.

- `PRIMARY KEY ("agentId", "windowsJobId", "submittedAt")`
- `FOREIGN KEY ("agentId") REFERENCES public."WindowsAgent"(id) ON UPDATE CASCADE ON DELETE RESTRICT`

|Column|Current definition|Purpose|Recommendation|
|---|---|---|---|
|`agentId`|`text NOT NULL`|Reporting agent|Keep|
|`windowsJobId`|`bigint NOT NULL`|Reusable Windows job number|Keep|
|`submittedAt`|`timestamp with time zone NOT NULL`|Submission distinguishing reused numbers|Keep|
|`observedAt`|`timestamp with time zone NOT NULL`|Latest observation instant|Keep|
|`owner`|`text NOT NULL`|Windows owner|Keep|
|`documentName`|`text NOT NULL`|Current document label|Keep|
|`pages`|`integer`|Latest page count|Check positive when known to match ingestion. Preserve null for unknown pages and investigate legacy zeros before enforcement to avoid rejecting retries.|
|`status`|`text NOT NULL`|Latest Windows state|Keep|
|`present`|`boolean NOT NULL`|Latest queue presence|Keep|
|`sourceComputerName`|`text`|Known source workstation|Keep|

### 17. SystemSetting (1 rows)

Keep typed settings together. The id = 1 check permits at most one row. Verify provisioning creates it. Preserve nullable cadence and allowed 15, 30, 60 minute values. admin-analytics.js edits the note and notifications.js reads the switch.

- `PRIMARY KEY (id)`

|Column|Current definition|Purpose|Recommendation|
|---|---|---|---|
|`id`|`integer NOT NULL`|Singleton key|Keep|
|`directorySyncEnabled`|`boolean DEFAULT true NOT NULL`|Sync switch|Keep|
|`directorySyncIntervalMinutes`|`integer`|Schedule override|Keep|
|`notificationsEnabled`|`boolean DEFAULT true NOT NULL`|Notification switch|Keep|
|`operationalNote`|`text`|Operator message|Keep|

### 18. User (3 rows)

Keep pending and effective values distinct. dashboard-auth.js supports pending accounts without a role. dashboard.js orders requests by timestamp. A managed department may differ from the roster home. employeeId is editable and unique, distinct from a directory GUID. Keep one nullable role FK unless multiple simultaneous roles become a requirement. Preserve unique username and email constraints.

- `PRIMARY KEY (id)`
- `UNIQUE ("printUsername")`
- `UNIQUE ("workEmail")`
- `FOREIGN KEY ("departmentId") REFERENCES public."Department"(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- `FOREIGN KEY ("requestedDepartmentId") REFERENCES public."Department"(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- `FOREIGN KEY ("roleId") REFERENCES public."Role"(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- `CREATE UNIQUE INDEX "User_employeeId_key" ON public."User" USING btree ("employeeId");`
- `CREATE INDEX "User_roleId_idx" ON public."User" USING btree ("roleId");`

|Column|Current definition|Purpose|Recommendation|
|---|---|---|---|
|`id`|`integer NOT NULL`|Account key|Keep|
|`passwordHash`|`text NOT NULL`|Authentication verifier|Keep|
|`departmentId`|`integer`|Assigned department|Keep|
|`requestedDepartmentId`|`integer`|Pending department|Keep|
|`managerRequestedAt`|`timestamp with time zone`|Request timing|Keep|
|`accountEnabled`|`boolean DEFAULT true CONSTRAINT "User_enabled_not_null" NOT NULL`|Account availability|Keep|
|`workEmail`|`text`|Portal and roster email|Keep|
|`printUsername`|`text NOT NULL`|Windows account match|Keep|
|`displayName`|`text`|Editable personal label|Keep|
|`mustChangePassword`|`boolean DEFAULT false NOT NULL`|Forced credential rotation|Keep|
|`requestedSignupRole`|`text`|Pending signup intent|Keep|
|`roleId`|`integer`|Granted role|Keep|
|`employeeId`|`text`|Business employee identifier|Keep|

### 19. WindowsAgent (1 rows)

Retain per-installation state. A queue can have multiple agents. Unknown health differs from failed health. Derive online state from heartbeat and configuration lag from queue revision. Test a queueId index for fleet lookups before adding it.

- `PRIMARY KEY (id)`
- `FOREIGN KEY ("queueId") REFERENCES public."PrinterQueue"(id) ON UPDATE CASCADE ON DELETE RESTRICT`

|Column|Current definition|Purpose|Recommendation|
|---|---|---|---|
|`id`|`text NOT NULL`|Installation identity|Keep|
|`computerName`|`text NOT NULL`|Reporting host|Keep|
|`queueId`|`text NOT NULL`|Served queue|Keep|
|`tokenHash`|`text NOT NULL`|Agent credential digest|Keep|
|`lastSeen`|`timestamp with time zone`|Last heartbeat|Keep|
|`queueHealthy`|`boolean`|Reported queue health|Keep|
|`appliedConfigVersion`|`integer`|Acknowledged revision|Keep|

### 20. _prisma_migrations (42 rows)

Preserve all Prisma-managed metadata. Do not prune logs or modify keys as application cleanup. Verify deployment history against repository migrations before rollout.

- `PRIMARY KEY (id)`

|Column|Current definition|Purpose|Recommendation|
|---|---|---|---|
|`id`|`character varying(36) NOT NULL`|Migration key|Keep|
|`checksum`|`character varying(64) NOT NULL`|Content fingerprint|Keep|
|`finished_at`|`timestamp with time zone`|Completion instant|Keep|
|`migration_name`|`character varying(255) NOT NULL`|Migration identifier|Keep|
|`logs`|`text`|Execution details|Keep|
|`rolled_back_at`|`timestamp with time zone`|Rollback marker|Keep|
|`started_at`|`timestamp with time zone DEFAULT now() NOT NULL`|Start instant|Keep|
|`applied_steps_count`|`integer DEFAULT 0 NOT NULL`|Applied step count|Keep|

### Derived view EmployeePrintRoster

|Output|Purpose and recommendation|
|---|---|
|username|Keep the normalized grouping key for login matching.|
|email|Keep the single unambiguous normalized email. Shared addresses across usernames are suppressed.|
|department|Keep the unambiguous department label for fallback display.|
|departmentId|Keep the unique normalized department match. Ambiguous or missing matches must remain unresolved.|

This view avoids a stored roster copy. An unrestricted join could multiply rows or incorrectly link accounts. Test shared emails, missing departments and multiple computers through onboarding, login and print attribution.

## Approval and rollout plan

1. **Approve evidence gathering first.** Compare deployed DDL and Prisma migration history with the archive. Inventory external jobs and reports. Profile invalid values, normalized name collisions, old GUIDs, timezone configuration and quota windows. Record storage, query plans and latency. Defer changes where semantics remain unresolved.
2. **Prepare integrity checks on a disposable copy.** Test existing data and application writes. Resolve exceptions individually. Stage checks before validation. Coordinate department uniqueness with all writers and retain existing uniqueness until the replacement is validated.
3. **Review access separately.** Compare all 124 role/action cells with the baseline including 55 grants. Test locked admin grants, self-edit prevention, unauthorized delegation, scoped exports, approval paths and audit records. Require zero grant changes from presentation work.
4. **Isolate time conversion.** Compare a parallel timestamp projection with known events around UTC and Colombo midnight, month ends and held-job retries. Require unchanged intended billing dates, report totals and observation deduplication. Defer conversion if instants cannot be recovered.
5. **Test operations and performance.** Replay duplicate and out-of-order events, concurrent quota consumption, monthly renewals, one-off approvals and failed directory syncs. Compare roster rows and access scopes. Benchmark candidate indexes on realistic volumes. Reject regressions in attribution or critical writes.
6. **Request separate approval for retirement and release.** Demonstrate a tested restore, preserve the old schema and data through the rollback window and release compatible readers first. Roll back on mismatched grants, quota totals, missing history or unexpected write failures. Restore archived values by composite key if necessary. Recheck after a complete quota and directory cycle.

No changes have been applied.

