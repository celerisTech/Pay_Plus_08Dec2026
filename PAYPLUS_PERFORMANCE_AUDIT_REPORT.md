# PayPlus — Performance Audit Report

**Date:** 2026-11-11
**Scope:** Whole app: Next.js frontend, API routes, MySQL access layer, Electron shell, background jobs
**Method:** Static review of all main code paths, plus measurements taken against the live database without changing anything (network latency, read-only `SELECT` / `SHOW` / `EXPLAIN` inside a `READ ONLY` transaction that was rolled back)
**Constraint honoured:** No source, config, schema, dependency, or data changes. This report is the only file created in the project.

---

## 1. Executive Summary

PayPlus is slow mainly because the database is remote, not because the code does heavy computing. Every server query goes over the internet to a remote MySQL host. One round trip takes **~38–42 ms** (measured). On top of that, the app is built so that one screen can need dozens of these round trips, and they often happen **one after another instead of all at once**.

The production database is still **very small**: 19 employees, 6,578 attendance rows, 9,081 biometric logs. Most queries take only ~1–5 ms on the server. Nearly all of the measured ~40 ms per query is network time. So most of today's slowness comes from:

1. **How many round trips there are, and that they run in a chain**: N+1 loops, schema checks done during requests, auth checks that add queries, and page data that loads in steps (one call has to finish before the next one starts).
2. **One query that really is expensive**: the attendance listing (`GET /api/attendance`). It takes **1,543 ms for one month** (588 rows) even at today's tiny size, and its cost grows with *attendance rows × biometric logs*. It also runs a **full-table `UPDATE` every time anyone reads attendance**.
3. **Client-side waste**: the same API is called several times per navigation, an event-listener leak, the Attendance screen re-renders fully while scrolling, and very large single-component pages (up to 7,542 lines).
4. **Development-only cost**: webpack compiles each page on demand, and pages are huge and import heavy libraries directly. On top of that, the login API **rewrites `.env`**, which makes the dev server reload.

The top 5 fixes are listed in §10. Each of them targets measured or clearly traceable behaviour.

| # | Root cause | Where | Impact today | Impact as data grows |
|---|---|---|---|---|
| 1 | Correlated biometric subquery with `OR` join | `app/api/attendance/route.ts` `GET` | Real GET SQL: 190–280 ms per month today. Subquery forced on every row: **~3 s** (see §16 correction) | Grows quadratically as fallback rows increase |
| 2 | Write-on-read `UPDATE pr_attendance` (full scan) on every attendance GET | same | +1 RTT, full scan, row locks | Scan grows with table size; can block other queries |
| 3 | Payroll N+1: ~20 sequential queries per employee, employees processed one by one | `app/api/payroll/bulk/route.ts` → `lib/db-payroll.ts` | ≈0.8 s per employee → ≈15 s for 19 | Grows linearly; 300 employees ≈ 4 min |
| 4 | Remote DB with ~40 ms RTT, and query chains (one after another) everywhere | `lib/db.ts`, all routes | Every query costs ≥40 ms | Same floor per query |
| 5 | `/api/company` fetched on every navigation + duplicate shell fetches + listener leak | `components/CustomTitleBar.tsx`, `components/Sidebar.tsx`, `app/page.tsx` | Extra requests on every page change | More requests over time due to the leak |

---

## 2. Existing Application Architecture

### 2.1 Stack (installed versions verified)
- **Next.js 15.2.0** (App Router), **React 19.2.3**, Tailwind v4, TypeScript (`ignoreBuildErrors: true`, `eslint.ignoreDuringBuilds: true`)
- **mysql2 3.24.1** to **MySQL 8.0.37** on a **remote host** (`DB_HOST` in `.env`, live configuration)
- **Electron 43** desktop shell (`electron/main.js`) that starts the Next.js **standalone** server (`output: 'standalone'`) as a child process on `127.0.0.1:3000`
- Capacitor Android wrapper and an Expo mobile app (`mobile/`). Both are outside this audit's runtime scope.

### 2.2 Frontend architecture
- `app/layout.tsx` (server component) wraps everything in client components: `ModalProvider` → `CustomTitleBar`, `InputFocusFix`, `GlobalNavigation` → **`AuthWrapper`** → `PermissionsProvider` → `Sidebar` + `<main>` (`PendingApprovalsAlertBanner` + page) + `StatusBar`.
- **All 64 pages are `'use client'`.** No page uses server-side data fetching, so every page renders empty first, then fetches its data in `useEffect`.
- `AuthWrapper` blocks the whole UI behind a spinner until a license check finishes (Electron IPC → HTTP → DB).
- Navigation uses `next/link` (`Sidebar` uses `prefetch={true}` on ~35 links) plus `router.push` in 78 places. Six places force full reloads (`window.location.*`); these happen only on logout, license, or restore flows, not on normal navigation.

### 2.3 State management and caching
- No global data store. Each page keeps its own `useState` (up to 69 `useState` hooks in a single component).
- `lib/auth/PermissionsContext.tsx`: user and permissions are cached in `localStorage`, then refreshed from `/api/auth/verify`.
- `lib/apiCache.ts`: an in-memory + `sessionStorage` cache that serves old data while refreshing in the background (TTL 30 s / 120 s, merges identical in-flight calls). **Only 8 of 64 pages use it.** Shell components (`CustomTitleBar`, `Sidebar`) and most pages call `authenticatedFetch` directly, with no cache and no merging of duplicate calls.
- Active company is stored in `localStorage` and synced with the `storage`, `auth-change`, and `company-switched` window events (`app/utils/companyHelper.ts`).

### 2.4 Backend / API
- ~150 route handlers under `app/api/**`. Each request runs `verifyAuth()` (HMAC check, CPU only), then usually `checkPermission()` (`app/api/utils/auth.js`), then queries through the shared pool.
- No middleware (`middleware.ts` does not exist), so there is **no middleware cost per navigation**.

### 2.5 Database access layer
- **Two separate pool implementations exist:**
  - `lib/db.ts`: the main pool. It is stored on `globalThis` so it survives hot reloads, with `connectionLimit: 25` and keep-alive. Every new connection runs 2 extra `SET` statements. On first use it runs `CREATE DATABASE IF NOT EXISTS`, `CREATE TABLE IF NOT EXISTS pr_license_registry`, and 2× `SHOW TABLES`. It then starts **background migrations: 108 `SHOW COLUMNS`/`ALTER` queries plus up to ~120 index checks (`ensurePerformanceIndexes`), run one after another**.
  - `lib/mysql-db.ts`: a second pool with **no** `globalThis` storage and **no lock against two requests creating it at the same time**. Only `app/api/auth/login/route.js` imports it. Creating it calls `ensureCelerisSchema()`, which opens a **third pool** to the master DB (`lib/celeris-licensing.ts`, `connectionLimit: 10`).
- `app/api/utils/db.js` `executeQuery()` is a thin wrapper over `lib/db.ts`.

### 2.6 Authentication and authorization flow
1. Client stores the token in `localStorage` (`app/utils/authHelper.js`). The token is wiped if the date changes, and there is also a forced logout at midnight (`AuthWrapper`).
2. Every API call sends `Authorization: Bearer …` and `X-Business-Id`.
3. Server: `verifyToken()` tries up to 4 secrets × 2 encodings (CPU only, negligible). `checkPermission()` skips the DB for admins **only when passed the user object**. **100 call sites pass `user.userId`** instead, which forces an extra `SELECT pr_users` query (1 RTT). Non-admin users also get a second query: a permission join with `OR` and a correlated `roles` subquery.

### 2.7 Background processes
| Process | Where | Frequency | Cost |
|---|---|---|---|
| Pending-approvals polling | `components/PendingApprovalsAlertBanner.tsx` | every 15 s + on window focus | 3 COUNT queries run one after another (≈129 ms measured) |
| Mess WhatsApp check | `electron/main.js` `startMessCronTimer` → `/api/mess-settings/cron-check` | every 60 s | settings read + counts, each a round trip |
| Auto-backup | `electron/main.js` `performAutoBackup` → `/api/backup/export` | 10 s after every app start | `mysqldump` of the remote DB over the WAN |
| License monitor | `components/license/LicenseMonitor.jsx` | on mount + every 24 h | 1 query (duplicate of AuthWrapper's check at startup) |
| Status bar clock | `components/StatusBar.tsx` | every 1 s | re-renders only the StatusBar (fine) |
| Startup schema migrations | `lib/db.ts` `runBackgroundMigrations` | once per server process | ~108–230 sequential queries ≈ 4–9 s of background DB traffic |

### 2.8 Request lifecycle (data flow)
```
Click Sidebar <Link> → client route change (no server render, all pages client)
  → page JS chunk (prefetched in prod / compiled on demand in dev)
  → layout stays mounted; CustomTitleBar effect re-runs on [pathname] → GET /api/company
  → page mounts → useEffect: fetch companies → (setState) → fetch filters/employees → (setState) → fetch data
       each API: verifyAuth (CPU) → checkPermission (0–2 DB RTT) → [schema checks] → query(ies) (≥1 RTT each, often sequential)
       each RTT ≈ 40 ms to the remote MySQL
  → JSON → setState → full re-render of a 1k–7.5k line component
```

---

## 3. Current Performance Problems (mapped to the symptoms you reported)

| Symptom | Main causes found |
|---|---|
| Page-to-page navigation slow | Dev: compiling each page on first visit (huge pages, heavy libraries imported directly). Both modes: `/api/company` re-fetched on every navigation (§4.1), page data loads in steps (§4.3), spinners until the last request finishes |
| API data fetching slow | ~40 ms RTT per query × chains of queries (§5); expensive attendance query (§5.1); N+1 in payroll (§5.3); schema checks during requests (§5.6) |
| Page loading time high | `AuthWrapper` license check before first render; startup pool init + migrations; duplicate shell requests (§4.1) |
| Some pages take long to show content | Attendance (0.5–1.5 s+ query), Payroll calculate/bulk (N+1), Employee edit (~15 requests in 3 levels of steps) |
| Poor overall responsiveness | Attendance scroll re-renders (§7.1), 7.5k-line single component re-renders on every keystroke (§7.2), MutationObserver on the whole `body` (§7.4), listener leak (§4.2) |

---

## 4. Page Navigation Performance Findings

### 4.1 `CustomTitleBar` refetches `/api/company` on **every** navigation — High
- **File:** `components/CustomTitleBar.tsx`, `useEffect(..., [pathname])` (lines 22–94)
- **Root cause:** The effect that registers listeners and calls `fetchCompanies()` depends on `pathname`. Every route change tears down and re-adds 5 window listeners and fires `GET /api/company` (handler: verifyAuth → checkPermission → company query with a correlated `COUNT(*)` per company, ≈46 ms DB time measured).
- **Duplicates on the same screen:** `components/Sidebar.tsx` (`fetchCompany`, on mount and on every `auth-change`), `app/page.tsx` dashboard, and most pages (`fetchCompanies`). They don't share requests, because the shell bypasses `apiCache`. Opening Home after login fires `/api/company` **3×**.
- **Event fan-out:** `setActiveCompany()` dispatches `storage` + `auth-change` + `company-switched`. `CustomTitleBar` listens to both `storage` and `auth-change`, so **one company switch triggers 2 more `/api/company` calls from the title bar, plus 1 from the Sidebar**.
- **Fix:** Fetch the company list once per session through a shared cached source (`fetchWithCache` or a small context). Remove `pathname` from that effect's dependencies; keep only `setCustomTitle(null)` running on path change.
- **Benefit:** −1 API call per navigation; −3 to −5 calls per company switch.

### 4.2 Dashboard leaks `auth-change` listeners — High (accumulates)
- **File:** `app/page.tsx` lines 51–70
- **Root cause:** `window.addEventListener('auth-change', () => fetchDashboardStats())` is removed with a *new* arrow function, so the removal does nothing. Every time Home mounts (each visit), one more listener stays attached forever. Each leaked listener runs `fetchDashboardStats()`: full employee list + company + payroll dashboard, with up to 3 retries.
- **Effect:** After visiting Home *N* times, one company switch (which fires `auth-change`) triggers ***N* stale dashboard fetch batches** (3N API calls, ~6N DB queries). The app gets slower the longer it stays open.
- **Fix:** Keep a stable handler reference and remove that same reference.

### 4.3 Data loads in steps on page mount — High
| Page | Chain (each step waits for the previous one) | Steps |
|---|---|---|
| `app/attendance/page.tsx` | `fetchCompanies` → `selectedCompanyId` → (`fetchEmployees`, `fetchDepartments`) and `fetchAttendance` (effect at line 613) | 2 |
| `app/attendance-records/page.tsx` | company → department/employees → attendance (effect at line 815) | 2–3 |
| `app/employee/edit/[id]/page.tsx` | (`fetchCompanies`, `fetchDepartments`, bank types, employment statuses, employee) → `employee.pr_department_id` → designations + subdepartments; `employee.pr_company_id` → shifts + OT rules + leave types; `id` → shift assignments + permission categories + permissions; attendance timeline; `setTimeout(600)` → full employee list | 3 levels, ~15 requests |
| `app/payroll/page.tsx` | company → department → dashboard | 2 |
| `app/page.tsx` | waits for `permissionsLoading` → 3 parallel calls | 1–2 |

The active company ID is already in `localStorage` (`getActiveCompanyId()`) before the companies call returns. The second step can start immediately, in parallel with step 1.

### 4.4 Endpoint that doesn't exist, called on every mount — Medium
- `fetchWithCache('/api/employment-status')` in `app/employee/edit/[id]/page.tsx:458`. `apiCache.getCacheDuration()` also references this route. **There is no `app/api/employment-status/route.*`**, so every call is a 404. `fetchWithCache` only caches successful responses, so it retries on every visit. In dev, a 404 also compiles the `_not-found` page.

### 4.5 `AuthWrapper` blocks the first paint — Medium
- `components/AuthWrapper.tsx` `initializeApp()`: renders only a spinner until the license status comes back (Electron IPC → `net.request` → `/api/license/status` → DB). In Electron, `main.js` already called the same endpoint (`isLicenseValid`) seconds earlier, and `LicenseMonitor` calls it again right after login. That is 3 checks per startup.
- **Fix:** Render the app shell right away using the last known license result (`payplus_license_valid` is already saved to `localStorage`) and re-check in the background. Remove the duplicate check in `LicenseMonitor` on mount.

### 4.6 Things that are *not* causing slow navigation
- No `middleware.ts`, so no per-navigation middleware cost.
- `reactStrictMode: false`, so effects do not run twice in dev.
- Normal navigation is client-side (`<Link>` / `router.push`). Full page reloads happen only on logout, license, or restore flows.
- `app/loading.tsx` exists, so route chunk loading shows a skeleton.

### 4.7 Slowest navigations (ranked by evidence)
1. **Attendance Management / Attendance Records**: steps (§4.3) + the 0.5–1.5 s+ attendance query (§5.1) + full re-render while scrolling (§7.1).
2. **Employee Edit / View** (`/employee/edit/[id]`, 7,542 lines): ~15 requests in 3 levels; in dev, the largest compile in the app.
3. **Payroll Calculate (monthly / weekly)**: actions run N+1 payroll calculations (§5.3).
4. **Home**: 3× `/api/company`, a full employee list just to count it (§5.2), plus the leak (§4.2).

---

## 5. API Performance Findings

All figures marked "measured" were collected on 2026-11-11 against the live DB, read-only. RTT ≈ 38–42 ms per query on an open connection.

### 5.1 `GET /api/attendance` — **Critical**
1. **Endpoint:** `GET /api/attendance`
2. **File / function:** `app/api/attendance/route.ts`, `GET` (lines 1279–1595)
3. **Current flow:**
   1. `verifyAuth` → `checkPermission(user,'ATTENDANCE','view')`
   2. **`UPDATE pr_attendance SET pr_status='ABSENT' … WHERE … TIMESTAMPDIFF(HOUR, CONCAT(pr_attendance_date,' ',…), NOW()) >= 24`**. This writes on every read, for every company, every time.
   3. A large `SELECT` with correlated subqueries for *each row*: `biometric_logs` `GROUP_CONCAT`, latest `pr_shift_assignment`, approved `pr_leave_request`. The joins use `OR` conditions (`a.pr_employee_id = e.id OR a.pr_employee_id = e.pr_employee_id`, `b.employee_id = e.pr_employee_id OR b.employee_id = e.id`).
   4. If the result is empty, a debug `SELECT … LIMIT 5` runs and its output is logged.
4. **Root cause (measured):**
   - `EXPLAIN` of the biometric subquery: `DEPENDENT SUBQUERY | b | type=ref | key=idx_biometric_comp_time | rows=8852`. Because of the `OR`, MySQL cannot use the existing `(employee_id, pr_company_id, log_time)` index. It matches only on `pr_company_id` and checks **~8,852 logs for every attendance row**.
   - Joining `pr_employee_master` shows `type=ALL … Range checked for each record`, again because of the `OR`.
   - **Measured (subquery isolated, forced on every row):** October 2026 (588 rows): **1,543 ms**; 1–11 Nov (173 rows): **462 ms**. Cost ≈ attendance rows × company logs, so it grows **quadratically**.
   - **Correction (Phase 1 re-measurement, §16):** in the real query this subquery sits inside a `CASE` and only runs for rows where `pr_punch_records` is empty and a punch exists (0–2 rows per month today). So the real GET SQL measured **190–280 ms** for October, not 1.5 s. The quadratic risk remains for data where many rows lack `pr_punch_records`.
   - The `UPDATE`'s `WHERE` cannot use an index (`EXPLAIN` as a SELECT: `type=ALL rows=6125`). It scans and locks the whole table on every attendance view, and competes with biometric imports and manual entries.
5. **Recommended optimization:**
   - Move the "missed punch → ABSENT after 24 h" rule out of the GET path. Run it once a day or after a biometric sync, scoped by company and date range.
   - Settle which employee key (`id` vs `pr_employee_id`) is used once (they are 1:1). Then replace the correlated subquery with **one** aggregated query: `biometric_logs WHERE pr_company_id=? AND log_time >= ? AND log_time < ?`, grouped by `employee_id, DATE(log_time)`. Join or merge it in Node. That query uses `idx_biometric_comp_time (pr_company_id, log_time)` as a range scan, once per request.
   - Load shifts and leaves for the range once, the same way, and merge them in memory.
   - Remove the debug `SELECT`/`console.log` from this hot path.
6. **Expected benefit:** 1,543 ms → about 50–100 ms (1–3 indexed range queries + RTT). Cost then grows linearly instead of quadratically, and table-wide locks on reads go away.

### 5.2 `GET /api/employee` — High (scales badly)
1. **Endpoint:** `GET /api/employee`
2. **File / function:** `app/api/employee/route.ts`, `GET` (562–761)
3. **Flow:** `checkPermission` → one 12-join query → per-row date formatting → de-duplication in JS.
4. **Root causes:**
   - **Photo payload:** without `exclude_photo=true` it selects `e.*`, which includes `pr_photo LONGTEXT` (base64 images). **About 30 call sites don't pass `exclude_photo=true`.** That includes `app/page.tsx:82`, which downloads the whole employee list only to show `data.length`. Today `with_photo = 0` (measured), so the cost is hidden. Once photos are uploaded (~50–200 KB each), 300 employees ≈ 15–60 MB per call, sent over the WAN on every dashboard load.
   - Derived tables `pr_salary_structure`, `pr_shift_assignment`, and `face_templates` are **grouped across the whole table, with no company filter**, on every call.
   - `ft.employee_id = CAST(e.pr_employee_id AS CHAR)` while `face_templates.employee_id` is `INT` (verified). The CAST forces type conversion and prevents index use.
   - Filters like `UPPER(e.pr_employment_status) …` can't use an index. `ORDER BY CASE … REGEXP …` forces a filesort.
   - No pagination. The list page (`app/employee/page.tsx`) paginates **on the client** after downloading everything.
   - Measured core cost today: 41.8 ms (all of it RTT; the data is tiny).
5. **Fix:** Default to the column list without the photo (serve photos from a separate per-employee endpoint or file URL). Add a `count`/stats endpoint for the dashboard. Filter the derived tables by company. Remove the `CAST`. Add server-side paging for list views.
6. **Benefit:** Dashboard: no list download at all. List payload shrinks by the full photo size (orders of magnitude once photos exist).

### 5.3 Payroll calculation N+1 — **Critical** (actions) / High (UX)
1. **Endpoints:** `POST /api/payroll/bulk`, also `POST /api/payroll` (single), `app/api/payroll/report/bulk/route.ts`
2. **File / function:** `app/api/payroll/bulk/route.ts` loops `for (const employeeId of employeeIds)` → `lib/db-payroll.ts` `calculatePayroll()` → `getAttendanceSummary()` (≈7 queries: employee master, attendance, allocations, requests, shift assignments, company, holidays) + `getActiveSalaryStructure`, `getOvertimeRules`, `getEmployeeCompanyId`, `getIncentiveAmount`, `getTotalDeductionAmount`, `getEmployeeOtRatePerHour` → `savePayroll()` (`payrollExists`, `getEmployeeCompanyId` again, `ensurePayrollOtCols` = 2× `SHOW COLUMNS` **on every save**, transaction, insert, `logActivity`).
3. **Root cause:** About 20+ sequential round trips per employee, and employees are processed one at a time. Company-level data (company, holidays, OT rules, working days) is re-read for every employee. `ensurePayrollOtCols` has no "already done" flag.
4. **Estimated cost (from measured RTT):** ~20 × 40 ms ≈ **0.8 s per employee → ~15 s for 19 employees, ~4 min for 300.**
5. **Fix:** Load company-wide data once per batch (holidays, company, OT rules, active salary structures for all selected employees, attendance for the month with `WHERE pr_employee_id IN (…)`). Calculate in memory. Bulk-insert results in one transaction. Add a process-wide flag around `ensurePayrollOtCols`.
6. **Benefit:** ~20·N queries → ~10–15 queries total. For 19 employees: ~15 s → about 1 s.

### 5.4 `GET /api/payroll/dashboard` — Medium
- **File:** `app/api/payroll/dashboard/route.ts`. 3 independent queries run **one after another** (employees+payroll status, totals, today's attendance), each ≈40 ms. All joins use `ON (e.id = x.pr_employee_id OR e.pr_employee_id = x.pr_employee_id)`; `EXPLAIN` shows `p | type=ALL | Range checked for each record`.
- `statsOnly=true` still runs the full per-employee grouped query and only skips the formatting step.
- **Fix:** Run the 3 queries with `Promise.all`. Remove the `OR` (use a single key). For `statsOnly`, use `COUNT`/`SUM` instead of fetching rows.
- **Benefit:** −80 ms now. Avoids join cost that grows as employees × payroll rows later.

### 5.5 `GET /api/pending-requests/summary` (polled every 15 s) — Medium
- **File:** `app/api/pending-requests/summary/route.ts`. 3 COUNT queries in sequence: **51.4 + 38.8 + 38.6 ms measured**. This runs every 15 s and on every window focus, from every open desktop window.
- **Fix:** One query with three scalar subqueries, or `Promise.all`. Poll every 60 s, or pause polling while the window is hidden.
- **Benefit:** ~129 ms → ~40 ms per poll, and 4× less background DB traffic.

### 5.6 Schema checks (DDL) inside request handlers — High
| Location | Check | Guarded? |
|---|---|---|
| `app/api/utils/notifications.js` `ensureNotificationsTable()` (called by `app/api/notifications/route.ts` ×3 and on each notification write) | `CREATE TABLE IF NOT EXISTS pr_notifications` | **No guard. Runs on every call.** It is DDL, so it takes a metadata lock |
| `lib/db-payroll.ts` `ensurePayrollOtCols()` | 2× `SHOW COLUMNS` per `savePayroll` | **No** |
| `lib/db.ts` `ensure*Col` (employee routes) | `SHOW COLUMNS` | Module-level flag (resets on every dev hot reload) |
| `app/api/utils/rbac.js` `ensureRbacTables()` | `SHOW TABLES` + `COUNT` | `globalThis` flag ✔ |
| `app/api/bank-type/route.ts` `ensureBankTypesTable()` | DDL | check needed |
- **Fix:** Move every DDL check into the one-time startup migration and delete it from request paths. Until then, guard each one with a `globalThis` flag.

### 5.7 `checkPermission()` adds round trips — Medium
- **File:** `app/api/utils/auth.js` `checkPermission`. 100 call sites (e.g. `leave-request`, `payroll`, `leave-entitlements`) pass `user.userId`, so the in-memory admin shortcut is skipped and `SELECT pr_username, pr_role FROM pr_users` runs (+1 RTT ≈ 40 ms per request, even for admins). Non-admins get a second query whose join uses `OR` and `UPPER()` plus a correlated `roles` subquery, so no index can be used.
- `app/api/leave-request/route.ts GET` calls `checkPermission` up to **3×** in a row (`LEAVE_REQUEST || LEAVE || LEAVE_ENTITLEMENT`).
- **Fix:** Pass the verified `user` object, which already contains `role`. Cache role → permissions in memory per role for 30–60 s.

### 5.8 `POST /api/auth/login` — High (login only; also hurts dev)
- **File:** `app/api/auth/login/route.js`
- Looks up the master DB through a **separate pool** (`lib/celeris-licensing.ts`). If that fails, it may **scan every database** on localhost and on the remote host (`SHOW DATABASES`, then for each DB `SHOW TABLES … LIKE 'pr_users'` and an `OR`-heavy user lookup).
- When it switches tenant it calls `updateEnvFileOnDisk(...)`, which **rewrites `.env`**, then resets both pools. **In `next dev`, a change to `.env` makes the dev server reload its environment and recompile**, so the first navigations after login are slow. In production the reset forces pool re-creation (handshake + init queries, ≈6–8 RTT).
- It imports `lib/mysql-db.ts`, which creates yet another pool (no `globalThis` storage, no lock against concurrent creation, so two simultaneous first requests can each create one).
- **Fix:** Keep tenant selection in memory or in a separate runtime file outside the project root. Never write `.env` at runtime. Remove `lib/mysql-db.ts` usage from the login route.

### 5.9 `GET /api/auth/verify` — Low
- One permission query (`EXPLAIN`: `pm | type=ALL | Using temporary`; `pr_module_master` is 54 rows, fine) plus 3 `console.log` per call, including a JSON dump of the first permission row.

### 5.10 Other API observations
- **Response headers:** most reads explicitly set `Cache-Control: no-store`. That is correct for user data. Static metadata (departments, designations, leave types, shifts, bank types) could get short private caching.
- **No timeouts:** client fetches have none (`authenticatedFetch`). The DB has `connectTimeout: 30000` but no statement timeout, so one slow query (e.g. §5.1) can hold the UI spinner indefinitely.
- **Retries:** `app/page.tsx` (3× with 1 s waits) and `AuthWrapper` (3× with 500 ms waits) retry on failure. That's acceptable, but combined with the leak in §4.2 it multiplies load.
- **177 `console.log`** calls in `app/api` and `lib`. Several sit in hot paths (`verify`, `attendance`, `db.ts` error logging that dumps SQL and params). Synchronous stdout writes add latency. In the Electron build, stdout is piped into `server-production.log`.

---

## 6. Database Performance Findings

### 6.1 Measured database facts (read-only)
| Metric | Value |
|---|---|
| Server | MySQL 8.0.37, remote |
| TCP connect + MySQL greeting | 66.1, 66.4, 66.8, 73.9, 77.1, 85.6 ms |
| `SELECT 1` on an open connection (RTT floor) | 37.8–42.0 ms (8 samples, median ≈ 39 ms) |
| `pr_employee_master` | 19 rows (1 company, id 36), **0 photos** |
| `pr_attendance` | 6,578 rows (2.48 MB data, 1.41 MB index) |
| `biometric_logs` | 9,081 rows |
| `pr_payroll` / `pr_salary_structure` / `pr_shift_assignment` | 2 / 10 / 12 rows |
| Simple queries (counts, company list, license, employee core, dashboard) | 38–52 ms, i.e. almost all RTT |
| Attendance listing (Oct, 588 rows) | **1,543 ms** |
| Attendance listing (1–11 Nov, 173 rows) | **462 ms** |

**Conclusion:** with today's data volume, what matters most is **how many round trips happen and in what order**. The single exception is the attendance listing, which is already expensive on the server and grows quadratically.

### 6.2 Indexes — what exists vs. what queries need
Index list verified with `SHOW INDEX`. Most needed indexes **already exist**, created by `ensurePerformanceIndexes`. The problem is mostly that **queries are written so MySQL can't use them**:

| Query | Needed access path | Index present? | Why it isn't used / what to change |
|---|---|---|---|
| Attendance biometric subquery (§5.1) | `biometric_logs (employee_id, pr_company_id, log_time)` | ✔ `idx_biometric_lookup` (and a duplicate `employee_id`) | `OR employee_id = e.pr_employee_id OR = e.id` blocks it. Use one key or a range-aggregate query |
| Attendance ↔ employee join | `pr_employee_master.id` (PK) / `uq_emp_business_id` | ✔ | `OR` in the `ON` clause leads to "Range checked for each record" |
| Payroll dashboard joins | `pr_payroll (pr_employee_id, pr_payroll_month)` | ✔ `idx_payroll_lookup` | `OR` join |
| Auto-absent `UPDATE` | none possible | — | `TIMESTAMPDIFF(CONCAT(...))` can't use an index; remove it from the GET path (§5.1) |
| Employee list face count | `face_templates (employee_id)` | ✔ `idx_face_templates_employee` | `CAST(e.pr_employee_id AS CHAR)` compares INT with CHAR |
| Employee list status filters | `idx_employee_active (pr_is_active, pr_employment_status, pr_company_id)` | ✔ | `UPPER(pr_employment_status)` and `OR … IS NULL` can't use it; normalise the stored values |
| Pending password requests | `pr_users (pr_password_update_status)` | ✘ | 3 rows today, no need yet. Add only if `pr_users` grows into the thousands |
| `checkPermission` role lookup | `roles(name)` unique, `pr_role_permission(pr_role_name, …)` | ✔ | `UPPER(...)` on both sides can't use them |

**Not recommended right now:** adding new indexes. The real fix is query shape. Twenty-one `OR`-join sites across 13 files use the `id`/`pr_employee_id` pattern (largest: `lib/db-payroll.ts` ×11, `app/api/leave-request/route.ts` ×4, `app/api/auth/login/route.js` ×4).

### 6.3 Duplicate indexes (write overhead) — Low
These indexes duplicate others exactly or are covered by another index's leading columns:
- `pr_attendance`: `pr_employee_id` = `idx_attendance_lookup`; `idx_att_company_date` = `idx_attendance_company_date`; `idx_attendance_late_early` covers `idx_attendance_lookup`'s prefix.
- `biometric_logs`: `employee_id` = `idx_biometric_lookup`.
- `pr_employee_master`: `pr_department_id` = `idx_employee_dept`; `fk_pr_employee_subcategory` = `idx_employee_subcat`; `pr_designation_id` = `idx_employee_designation`; `pr_company_id(pr_company_id, pr_employee_id)` covers `idx_employee_company`.
They slow down inserts and updates (biometric import, attendance writes) a little. Remove them later during a schema-maintenance window, **after confirming no foreign key depends on them**.

### 6.4 Connection management
- `lib/db.ts` pool: `connectionLimit 25`, keep-alive ✔, `globalThis` storage ✔. Every new connection runs 2 extra `SET` statements, which could be moved into pool config (`timezone` is already set).
- **Retry on connection error resets the whole pool** (`resetDbPool()` + 300 ms sleep). With a WAN link, one transient `ECONNRESET` drops every connection, and all in-flight requests pay the handshake again.
- Three pools exist per process (`lib/db.ts`, `lib/mysql-db.ts`, the master pool in `lib/celeris-licensing.ts`).
- `ensuredFlags` in `lib/db.ts` is module-level, so it resets on every dev hot reload and the schema checks run again.

### 6.5 Startup migrations
- `runBackgroundMigrations` runs **108 queries**, plus `ensurePerformanceIndexes` with **39 index specs × 2–3 `SHOW` queries each**: about 190–230 sequential queries ≈ **7–9 s** of DB traffic at 40 ms each, on every server (app) start. It runs in the background, but it holds a pool connection and competes with the first user requests.
- **Fix:** Store a schema version in a one-row table. Skip the whole block when the version matches.

### 6.6 Transactions and locking
- The auto-absent `UPDATE` (§5.1) on every attendance read is the main lock risk.
- The Electron auto-backup (`mysqldump`, default options) takes table locks for the length of the dump. Because it starts 10 s after launch, that window overlaps with the user's first actions.

---

## 7. Frontend Rendering Findings

### 7.1 Attendance tables re-render fully on every scroll event — High
- **Files:** `app/attendance/page.tsx` `updateFloatingGuides` (lines ~940–1042), and the same pattern in `components/AttendanceReportView.tsx`.
- **Root cause:** `scroll` listeners on `window`, the table, and `#main-content`, plus a `ResizeObserver`, all call `updateFloatingGuides()`. It reads `getBoundingClientRect()` several times (forcing layout) and then calls `setTableFloatingGuides({...})` **with a new object every time**. That re-renders the whole 3,857-line page component, including `displayedRows.map(...)` with no memoized row component, **on every scroll tick**.
- **Fix:** Throttle with `requestAnimationFrame`, and only call `setState` when the numbers actually change. Better: move the floating buttons into their own small component that owns this state, so the table doesn't re-render. Use `React.memo` on the row component.

### 7.2 Very large single components — High (typing/interaction lag)
| Component | Lines | `useState` | Effect |
|---|---|---|---|
| `app/employee/edit/[id]/page.tsx` | 7,542 | 69 | Every keystroke re-renders the whole form tree (all steps, modals, tables) |
| `app/employee/add/page.tsx` | 4,455 | 32 | same |
| `app/attendance/page.tsx` | 3,857 | 40 | §7.1 |
| `app/payroll/calculate/page.tsx` | 3,381 | 62 | — |
| `components/AttendanceReportView.tsx` | 3,318 | 33 | §7.1 |
| `app/attendance_group_entry/page.tsx` | 3,086 | 64 | 15 effects |
- **Fix:** Split by step or tab into child components with their own state (`React.memo`). Load rarely used modals and tabs on demand with `next/dynamic`. This also cuts dev compile time and production chunk size.

### 7.3 Heavy libraries imported directly — Medium (bundle) / High (dev compile)
- `jspdf` + `jspdf-autotable` are imported at the top of 8 client files (`app/attendance/page.tsx`, `app/attendance/attendance-pdf-generator.ts`, `app/attendance-records/page.tsx`, `app/employee/page.tsx`, `app/payroll/ot-amount/page.tsx`, `app/payroll/split-amount/page.tsx`, `app/reports/department-history/page.tsx`, `components/AttendanceReportView.tsx`).
- `xlsx` (~400 KB minified) is imported directly in 6 client files.
- These are only needed when the user clicks Export / PDF. Only 3 dynamic `import()` calls exist in the whole client code.
- **Fix:** `const { jsPDF } = await import('jspdf')` inside the export handlers. Same for `xlsx`.

### 7.4 Global DOM observers — Medium
- `components/InputFocusFix.tsx`: a `MutationObserver` on `document.body` with `subtree: true` loops over **every added node** on every DOM change. A big table re-render (§7.1) produces thousands of nodes for it to inspect. A global `mousedown` handler also runs `querySelector` on every click.
- **Fix:** Watch only portal/modal containers, or trigger focus from the modal component itself.

### 7.5 Context re-renders — Low
- `lib/auth/PermissionsContext.tsx`: the provider `value` object isn't memoized, and `fetchPermissions` always calls `setUser(newObject)` even when nothing changed. After every `/api/auth/verify`, `hasPermission` gets a new identity and **every consumer re-renders** (Sidebar, banner, every page).
- In development, `hasPermission` runs `console.log` on **every call**. There are 243 call sites, and the Sidebar alone checks ~35 modules per render. That is hundreds of console writes per navigation in dev (DevTools console cost).

### 7.6 Lists without paging — Medium (scales)
- `app/employee/page.tsx` paginates on the client after downloading the whole list. `app/payroll/page.tsx`, `app/leave-request/page.tsx`, `app/attendance-records/page.tsx` render everything. Fine at 19 employees; needs server paging or virtualization at a few hundred employees × 31 days.

### 7.7 Minor
- `components/StatusBar.tsx` 1 s clock: only re-renders the StatusBar. Acceptable.
- Fonts: `next/font/google` (Geist), self-hosted at build time. No external font request at runtime ✔.
- Unused dependencies (no imports found): `@mui/material`, `@mui/icons-material`, `@mui/x-date-pickers`, `@emotion/*`, `formik`, `yup`, `react-hook-form`, `axios`, `uuid`, `react-native-webview`, `csv-parser`. They are **not bundled**, so no runtime cost. They only add install size. Clean up later, separately.

---

## 8. Local Development vs Production Build

### 8.1 Development-only issues (don't judge production by these)
| Issue | Evidence | Effect |
|---|---|---|
| On-demand webpack compile per route | `"dev": "next dev -p 3000 -H 0.0.0.0"` (webpack; `--turbo` only in `dev:fast`) | First visit to each page waits for compilation; worst for the 3–7.5k line pages that import jspdf/xlsx directly |
| `.env` rewritten by login | `app/api/auth/login/route.js` → `updateEnvFileOnDisk` | Dev server reloads its environment and recompiles after login |
| Schema-check flags reset on hot reload | `ensuredFlags` (module-level) in `lib/db.ts`; `lib/mysql-db.ts` pool not on `globalThis` | `SHOW COLUMNS` / pool init run again after every edit |
| RBAC console logging | `PermissionsContext.hasPermission` logs in dev | Hundreds of console writes per navigation |
| `typescript.ignoreBuildErrors` / huge files | `next.config.ts` | Not a perf cost by itself, but large files slow down Fast Refresh |
| 404 compile | `/api/employment-status` missing | Dev compiles `_not-found` on every Employee Edit visit |

### 8.2 Problems present in production too
| Issue | Section |
|---|---|
| ~40 ms RTT per query to the remote MySQL | §6.1 |
| Attendance query 0.5–1.5 s+, growing quadratically; write-on-read UPDATE | §5.1 |
| Payroll N+1 | §5.3 |
| Page data loading in steps; duplicate `/api/company`; listener leak | §4 |
| Schema checks in request paths | §5.6 |
| Startup chain: server spawn (waits up to 10 s for "Ready") → license check (first query triggers pool init ≈6–8 RTT) → load URL → splash (simulated progress, ~1.3 s minimum) → `AuthWrapper` license check again → verify → shell fetches | §2.7, `electron/main.js` |
| Startup background migrations ≈190–230 queries; auto-backup `mysqldump` at +10 s | §6.5, §6.6 |
| Full re-render while scrolling; huge components | §7.1, §7.2 |

### 8.3 Production bundle / caching
- No production build exists in the workspace (`.next/` is absent). Chunk sizes **could not be measured** (see §13).
- Static analysis: every page is a client component and heavy libraries are imported directly (§7.3), so page chunks will be large. `Sidebar` prefetches ~35 routes with `prefetch={true}`, which downloads those chunks early from the local server. That helps navigation, and costs little because the server is local.
- API responses use `no-store` (correct for user data). Static assets get Next.js's default immutable caching.

---

## 9. Root Cause Analysis

Grouping the findings by underlying cause:

1. **Remote DB × chatty access pattern.** The app was designed like a local-DB desktop app (many small queries in a row) but runs against a database ~40 ms away. Every extra query, every step in a chain, and every duplicate request costs real time. Evidence: §6.1, §5.3, §5.4, §5.5, §5.7, §4.1, §4.3.
2. **Queries written so indexes can't help.** The `id`/`pr_employee_id` uncertainty led to `OR` joins in 21 places, plus `CAST`, `UPPER()`, and correlated subqueries. Indexes exist but go unused. Evidence: `EXPLAIN` in §5.1, §5.4, §6.2.
3. **Side effects mixed into read and request paths.** An `UPDATE` inside GET, DDL inside request handlers, `.env` writes inside login, pool resets on transient errors. Evidence: §5.1, §5.6, §5.8, §6.4.
4. **No shared client data layer.** Every component fetches for itself, there's no request merging (except on 8 pages), effects are keyed on `pathname`, and listeners leak. Evidence: §4.1, §4.2.
5. **Monolithic client components.** A few huge components with many state hooks, heavy imports at the top, and scroll-driven `setState`. Evidence: §7.1–§7.3.

---

## 10. Critical Issues and Priority Ranking

| ID | Priority | Problem | File / function | Root cause | Impact | Recommended solution | Complexity |
|---|---|---|---|---|---|---|---|
| C1 | **Critical** | Attendance listing quadratic cost | `app/api/attendance/route.ts` `GET` | Correlated biometric/shift/leave subqueries with `OR` joins | 0.46–1.54 s measured; grows quadratically | Range-aggregate queries + merge in memory; single employee key | Medium |
| C2 | **Critical** | Write-on-read `UPDATE` | `app/api/attendance/route.ts` `GET` (≈1302–1326) | Status fixup on every read, full scan | Full scan + locks on every attendance view | Move to daily job / after sync, scoped by company and date | Low |
| C3 | **Critical** | Payroll N+1 | `app/api/payroll/bulk/route.ts`, `lib/db-payroll.ts` `calculatePayroll`/`getAttendanceSummary`/`savePayroll` | ~20 sequential queries per employee, employees one at a time | ≈0.8 s per employee (est.) | Batch-load per company and month, calculate in memory, bulk insert | High |
| H1 | High | `/api/company` on every navigation + duplicates | `components/CustomTitleBar.tsx` effect `[pathname]`; `components/Sidebar.tsx`; `app/page.tsx` | Effect deps, no shared cache, event fan-out | +1 call per navigation, +3–5 per company switch | One cached source; remove `pathname` dependency | Low |
| H2 | High | Dashboard listener leak | `app/page.tsx` effect (51–70) | Removing a new arrow function does nothing | N stale fetch batches after N Home visits | Stable handler reference | Low |
| H3 | High | Data loads in steps | `app/attendance/page.tsx`, `app/attendance-records/page.tsx`, `app/employee/edit/[id]/page.tsx`, `app/payroll/page.tsx` | Waiting for companies before using the saved company ID | +1–2 RTT chains per page open | Start with `getActiveCompanyId()`; run independent fetches in parallel | Low–Medium |
| H4 | High | Dashboard downloads all employees (incl. photos) to count them | `app/page.tsx` `fetchDashboardStats`; `app/api/employee/route.ts` | `e.*` incl. `pr_photo LONGTEXT`, no count endpoint | Hidden today (0 photos); MBs per load later | Count/stats endpoint; exclude photo by default | Low |
| H5 | High | Scroll-driven full re-render | `app/attendance/page.tsx` `updateFloatingGuides`; `components/AttendanceReportView.tsx` | `setState` on every scroll event + forced layout | Scroll jank on the main module | rAF throttle, compare before setState, isolate component, memo rows | Low–Medium |
| H6 | High | DDL / schema checks in request paths | `app/api/utils/notifications.js`, `lib/db-payroll.ts` `ensurePayrollOtCols`, others in §5.6 | Unguarded `CREATE TABLE` / `SHOW COLUMNS` | +1–2 RTT per call + metadata locks | Move to versioned startup migration | Low |
| H7 | High | Login rewrites `.env` and resets pools; DB scan | `app/api/auth/login/route.js` | Tenant switch via env file | Dev recompile after login; pool re-init in prod | Keep tenant in memory or a runtime config file; drop `lib/mysql-db.ts` | Medium |
| H8 | High | Huge monolithic components | `app/employee/edit/[id]/page.tsx` (7,542 lines) and others in §7.2 | Single component, 30–69 state hooks | Keystroke lag; slow dev compile; big chunks | Split by step/tab; `next/dynamic` for modals | High |
| M1 | Medium | `checkPermission` extra query | `app/api/utils/auth.js` + 100 call sites passing `userId` | Admin shortcut needs the user object | +40 ms per request; more for non-admins | Pass `user`; per-role permission cache | Low |
| M2 | Medium | Payroll dashboard runs 3 queries in sequence + `OR` joins | `app/api/payroll/dashboard/route.ts` | Sequential awaits | +80 ms; join cost grows later | `Promise.all`; single key; real COUNT for `statsOnly` | Low |
| M3 | Medium | Pending summary polling | `components/PendingApprovalsAlertBanner.tsx`, `app/api/pending-requests/summary/route.ts` | 3 sequential COUNTs every 15 s | ~129 ms per poll per window | One query; 60 s interval; pause when hidden | Low |
| M4 | Medium | Heavy libraries imported directly | 8 files (jspdf), 6 (xlsx) | Top-level imports | Bigger chunks, slower dev compile | Dynamic `import()` on export | Low |
| M5 | Medium | `AuthWrapper` blocking license check (×3 per startup) | `components/AuthWrapper.tsx`, `components/license/LicenseMonitor.jsx`, `electron/main.js` | Sequential gate before first paint | +IPC + HTTP + RTT before any UI | Optimistic render from saved result; remove duplicate | Low |
| M6 | Medium | Missing `/api/employment-status` | `app/employee/edit/[id]/page.tsx:458` | Route doesn't exist | 404 per visit; dev 404 compile | Remove the call or add the route | Low |
| M7 | Medium | Startup migrations ≈190–230 queries | `lib/db.ts` `runBackgroundMigrations`, `ensurePerformanceIndexes` | No schema version | ~7–9 s of startup DB traffic | Schema-version gate | Low–Medium |
| M8 | Medium | Global MutationObserver | `components/InputFocusFix.tsx` | Watches the whole `body` subtree | Extra work proportional to DOM changes | Narrow the scope | Low |
| M9 | Medium | Employee list query shape | `app/api/employee/route.ts` `GET` | Whole-table derived tables, `CAST`, `UPPER`, no paging | Fine now; grows with data | Company-scoped derived tables, server paging | Medium |
| M10 | Medium | Pool reset on any connection error | `lib/db.ts` `dbWrapper.query/execute` | `resetDbPool()` on transient error | All connections re-handshake | Retry on a fresh connection; don't end the pool | Low |
| L1 | Low | `PermissionsContext` value identity / dev logging | `lib/auth/PermissionsContext.tsx` | Unmemoized value, `setUser` on every verify | One extra app-wide re-render; dev console spam | `useMemo` value; skip `setUser` if unchanged; remove dev log | Low |
| L2 | Low | Auto-backup `mysqldump` at +10 s | `electron/main.js` `performAutoBackup` | Remote dump at startup | WAN usage + locks during first use | Schedule when idle / once a day | Low |
| L3 | Low | Duplicate indexes | §6.3 | Index created twice | Slightly slower writes | Drop after checking foreign keys | Low |
| L4 | Low | Hot-path `console.log` (177 server-side) | `app/api/**`, `lib/**` | Debug logging | Small sync I/O per request | Gate behind a debug flag | Low |
| L5 | Low | Unused dependencies | `package.json` | Leftovers | Install size only | Remove in a separate change | Low |

---

## 11. Recommended Solutions (technical detail for the top items)

**C1 — Attendance listing**
- Settle the employee key once, in Node: one `SELECT id, pr_employee_id FROM pr_employee_master WHERE pr_company_id=?` gives a two-way map.
- Run 3–4 range queries, all of which can use existing indexes:
  - `pr_attendance WHERE pr_company_id=? AND pr_attendance_date BETWEEN ? AND ?` → `idx_attendance_company_date`
  - `biometric_logs WHERE pr_company_id=? AND log_time >= ? AND log_time < ?` → `idx_biometric_comp_time`, grouped in Node by `(employee_id, date)`
  - shift assignments and approved leaves overlapping the range (company-scoped)
- Merge in memory (O(n)). Keep the response shape identical so the UI doesn't change.

**C2 — Auto-absent rule:** run it once per day or after each biometric sync, with `WHERE pr_company_id=? AND pr_attendance_date BETWEEN ? AND ?`. The date-range predicate uses `idx_attendance_company_date`, and the 24 h condition is computed once in Node for those dates.

**C3 — Payroll batch**
- Load once per company and month: company row, holidays, OT rules, leave allocations/requests, shift assignments, active salary structures, incentives, deductions, attendance for all selected employees (`WHERE pr_employee_id IN (…)`).
- Calculate everything in memory.
- Save with one multi-row `INSERT … ON DUPLICATE KEY UPDATE` inside a single transaction, plus one activity-log insert.
- Move `ensurePayrollOtCols` into the startup migration.

**H1/H2/H3 — Client data layer**
- Route shell and page metadata fetches through `fetchWithCache` (which already merges in-flight duplicate requests).
- Fix the `CustomTitleBar` effect dependencies and the leaking listener in `app/page.tsx`.
- Use `getActiveCompanyId()` right away to fire company-scoped requests in parallel with the companies list.

**H5 — Scroll:** wrap `updateFloatingGuides` in `requestAnimationFrame`, compare the new values with the previous ones before calling `setState`, and move the guides into a separate memoized component.

---

## 12. Implementation Roadmap

**Phase 1 — Critical bottlenecks** *(largest measured gains, low risk, no schema change)*
1. C2: take the `UPDATE` out of `GET /api/attendance`.
2. C1: rewrite the attendance listing query and merge in memory.
3. H2: fix the dashboard listener leak.
4. H1: stop the `/api/company` refetch on every navigation.
5. H6: guard or move DDL out of request paths.
*Why first:* these are the only items with measured second-level costs or behaviour that gets worse the longer the app runs, and each one is a small, contained change.

**Phase 2 — API and database**
1. C3: batch payroll calculation.
2. M1: pass `user` to `checkPermission`, plus a per-role cache.
3. M2, M3: parallelise and merge dashboard and pending-summary queries.
4. H7: stop rewriting `.env` at login; consolidate to one tenant pool.
5. M7: schema-version gate for startup migrations. M10: smarter connection-error retry.
6. M9 / H4: count endpoint, photo excluded by default, server paging.
7. Replace `OR` joins on `id`/`pr_employee_id` across the 13 files (after confirming the key mapping).

**Phase 3 — Frontend rendering and navigation**
1. H3: remove the data-loading steps on Attendance, Attendance Records, Employee Edit, and Payroll.
2. H5: scroll throttling and isolation; memoized table rows.
3. M5: optimistic license render; remove duplicate checks.
4. M8: narrow `InputFocusFix`. L1: memoize the context value.
5. M6: remove the call to the missing endpoint.

**Phase 4 — Production build and bundle**
1. M4: dynamic imports for `jspdf`/`jspdf-autotable`/`xlsx`.
2. H8: split the largest components by step/tab and lazy-load their modals.
3. Switch the default dev script to Turbopack (`dev:fast` already exists) after checking compatibility.
4. L2: reschedule the auto-backup. L4: gate the logs. L5: remove unused dependencies.

**Phase 5 — Testing and verification** (see §13)

**Order rationale:** fix server-side round trips and expensive queries first, because they dominate wall-clock time in *both* dev and prod. Then client-side duplicate requests and loading steps. Then rendering. Bundle work comes last, because the server is local in Electron and chunk size is a smaller factor than DB round trips.

---

## 13. Performance Testing Strategy

### 13.1 What was measured in this audit
| Measurement | Result | Method |
|---|---|---|
| Network to DB (TCP + greeting) | 66–86 ms | Node `net.connect` ×6 |
| Query RTT floor | 37.8–42.0 ms | `SELECT 1` ×8 on one connection |
| Representative simple queries | 38–52 ms | Read-only timings (§6.1) |
| Attendance listing | 462 ms (173 rows) / 1,543 ms (588 rows) | Read-only SELECT + `EXPLAIN` |
| Query plans | §5.1, §5.4, §6.2 | `EXPLAIN` |
| ICMP ping | blocked by host (100% loss) | not usable |

### 13.2 What was **not** measured, and why
| Missing metric | Reason |
|---|---|
| Page navigation time, initial load, render time (dev and prod) | Running the app would call `GET /api/attendance`, which **writes to the production DB** (§5.1), and login **rewrites `.env`** (§5.8). Both break the "no data modification / no config change" rule. |
| Production JS bundle / chunk sizes | No `.next/` build exists. `next build` would create build artifacts and can rewrite `tsconfig.json` / `next-env.d.ts`, which breaks the "no config change" rule. |
| Electron startup time | Requires a packaged build. |
| API end-to-end latency (HTTP layer) | Requires a running server (same reason as above). |

**No numbers were invented for these.** Estimates elsewhere in this report (e.g. payroll ≈0.8 s per employee) are labelled as estimates and computed from the measured RTT × the query counts in the code.

### 13.3 Recommended verification plan
1. **Test database:** point `.env` at a **staging copy** (local MySQL and a remote copy, to compare RTT impact). Seed realistic volume, e.g. 300 employees, 12 months of attendance and biometric logs, photos on some employees.
2. **Server timing:** add `Server-Timing` headers or a timing wrapper in `lib/db.ts` (query count + total DB ms per request), with logging enabled only in staging.
3. **Client:** Chrome/Electron DevTools Performance + Network panels. Record cold start, Home → Attendance → Employee Edit → Payroll; record request counts and waterfalls before and after each phase.
4. **Bundle:** `next build` on a separate branch/CI, plus `@next/bundle-analyzer` (dev-only, after approval).
5. **Load:** bulk payroll for 300 employees (time and query count); attendance month view for 300 employees.
6. **Pass criteria (proposed):** navigation to interactive < 300 ms (prod, cached metadata); attendance month list < 300 ms server time at 300 employees; bulk payroll for 300 employees < 10 s; at most 1 request per resource per navigation.

---

## 14. Expected Improvements

These are estimates based on the measured RTT (~40 ms) and the query counts in the code:

| Area | Today | After fixes | Basis |
|---|---|---|---|
| Attendance month listing (current data) | 1.54 s server | ~0.05–0.15 s | 3–4 indexed range queries instead of 588 × 8.8k row checks |
| Attendance listing at 300 employees, 1 year of logs | tens of seconds (quadratic) | sub-second (linear) | Query shape |
| Bulk payroll, 19 employees | ~15 s (est.) | ~1 s | ~20N → ~15 queries |
| Bulk payroll, 300 employees | ~4 min (est.) | ~5–10 s | same |
| Requests per navigation (shell) | +1 `/api/company` every time | 0 (cached) | H1 |
| Company switch | 3–5+ extra calls, + N leaked dashboard batches | 1 | H1, H2 |
| Attendance / Employee-edit page open | 2–3 chained steps (~80–250 ms of waiting) | 1 step | H3 |
| Pending-summary poll | ~129 ms × every 15 s | ~40 ms × every 60 s | M3 |
| Per-request auth overhead (100 routes) | +40 ms | 0 | M1 |
| Startup DB traffic | ~190–230 migration queries + duplicate license checks | ~1–2 queries | M5, M7 |
| Attendance scrolling | full page re-render per scroll event | no page re-render | H5 |
| Dev first-visit compile on heavy pages | slow (large modules, jspdf/xlsx) | noticeably faster | M4, H8, Turbopack |

---

## 15. Final Technical Assessment

PayPlus has no single bug that makes everything slow. Its **database access pattern doesn't suit a remote database**:
- Every query pays ~40 ms of network time.
- The code commonly issues queries one after another, repeats them across components, and mixes writes and schema checks into reads.
- One central query (attendance listing) is written so its cost grows quadratically, and already takes 1.5 s on tiny data.
- The client side adds duplicate requests, data loading in steps, a listener leak, and full re-renders of very large components.

The good news:
- Most needed **indexes already exist**. Fixing query shape will unlock them without schema changes.
- The pool and caching infrastructure (`globalThis` pool, `apiCache` with SWR and request merging) already exists. It just isn't used consistently.
- Phase 1 fixes are small, contained, and remove the biggest measured costs.

If Phases 1–3 are done in the recommended order, the app should feel responsive in day-to-day use: page switches without waiting on repeated requests, and attendance/payroll screens returning in a fraction of a second at today's data size, with linear (not quadratic) growth as the data increases.

---

## 16. Phase 1 — Implementation Results (2026-11-11)

### 16.1 Changes made
| ID | Change | Files |
|---|---|---|
| C2 | Missed-punch → ABSENT `UPDATE` moved out of the request path. It now runs fire-and-forget, at most once every 10 min per server process. The response is unchanged: the `SELECT` already derives the ABSENT `status` on the fly. Only the persisted `pr_attendance_detail` suffix can now lag by ≤10 min. | `app/api/attendance/route.ts` (`scheduleAutoAbsentMissedPunches`) |
| C1 | Correlated biometric `GROUP_CONCAT` subquery replaced with a marker plus **one** range query on `biometric_logs (pr_company_id, log_time)`, merged in Node (`fillBiometricPunchRecords`). The extra query runs only when fallback rows exist. The debug DOJ `SELECT` and `console.log` were removed. | `app/api/attendance/route.ts` |
| H2 | Dashboard `auth-change` listener leak fixed (stable handler reference). | `app/page.tsx` |
| H1 | `CustomTitleBar` no longer refetches `/api/company` on every navigation. Listeners are registered once. Path change only resets the custom title. Requests are de-duplicated in flight (`storage` + `auth-change` fire together). The list refreshes in the background when the company selector is clicked. | `components/CustomTitleBar.tsx` |
| H6 | Schema checks guarded once per process **per tenant DB** (keyed by `DB_NAME`, because login can switch tenants). A failed check retries on the next call. | `lib/ensure-once.ts` (new), `app/api/utils/notifications.js`, `lib/db-payroll.ts` (`ensurePayrollOtCols`), `app/api/bank-type/route.ts` |

### 16.2 Verification (read-only probes against the live DB, company 36)
- **Full-row equality:** the route's actual `SELECT` (text extracted from `route.ts`) was run old vs new for Oct 2026, Nov 2026, and 11 Nov 2026: **0 differing rows** (465 / 149 / 15 rows). The `punchRecords` comparison also covered Sep–Nov across all companies: 0 differences.
- **Timings (3 runs each):**

| Range | Old real GET SQL | New (SQL + merge) |
|---|---|---|
| Oct 2026 (465 rows, 0 fallback rows) | 279 / 191 / 200 ms | 213 / 186 / 171 ms |
| Nov 2026 (149 rows, 2 fallback rows) | 118 / 72 / 68 ms | 117 / 89 / 111 ms |
| 11 Nov (15 rows, 2 fallback rows) | 69 / 68 / 46 ms | 108 / 87 / 77 ms |
| Worst case: subquery on all 588 Oct rows | **2,915–3,215 ms** | bounded by one indexed range query |

- **Honest note:** with today's data, C1 is roughly neutral. It costs +1 RTT (~40 ms) whenever fallback rows exist, and protects against the ~3 s+ worst case. Rewriting the subquery with `IN (...)` instead of `OR` was tested and does **not** help (2.8 s, same full-scan plan).
- C2 removes one full-table-scan `UPDATE` (plus row locks) from every attendance GET, saving at least 1 RTT.
- `tsc --noEmit` (whole project): **0 errors**.
- **Not verified at runtime:** the app was not started, because doing so writes to the production DB and `.env` (§13.2). UI changes (H1, H2) were verified by code review and type checking only.

## 17. Phase 2 — Implementation Results (2026-11-11)

### 17.1 Changes made
| ID | Change | Files |
|---|---|---|
| C3 (partial) | Bulk payroll processes employees **in parallel with a cap** (new `mapWithConcurrency` helper). Server `/api/payroll/bulk` POST and DELETE run 5 at a time. The client-side bulk loops in Calculate (Monthly) and Calculate (Weekly), which sent one HTTP request per employee **sequentially**, now run 4 at a time. Calculation logic is unchanged. Each employee already used independent queries and its own save transaction, and there is no module-level state in `lib/db-payroll.ts` / `lib/db-payroll-weekly.ts`. | `lib/concurrency.ts` (new), `app/api/payroll/bulk/route.ts`, `app/payroll/calculate/page.tsx`, `app/payroll/weekly-calculation/page.tsx` |
| M1 | `checkPermission()` caches user-role lookups and role/module/action results per process for 30 s, keyed by tenant `DB_NAME`. The cache is cleared at the start of every mutation in the roles, permissions, role-permissions, user-roles, and user routes. All 100 `checkPermission(user.userId, …)` call sites benefit without touching them. | `app/api/utils/auth.js` (`clearPermissionCache`), `app/api/{permissions,role-permissions,roles,user-roles,user,user/[id]}/route.ts` |
| M2 | Payroll dashboard: the 3 independent queries run with `Promise.all`. | `app/api/payroll/dashboard/route.ts` |
| M3 | Pending summary: 3 COUNTs run with `Promise.all`. Banner polling is skipped while the window is hidden; window focus still refreshes immediately, and the 15 s interval is kept. | `app/api/pending-requests/summary/route.ts`, `components/PendingApprovalsAlertBanner.tsx` |
| M10 | A connection error no longer tears down the whole pool. Recovery order: retry on a fresh pooled connection → if that still fails, rebuild the pool and retry once. `query`/`execute` share one implementation (`runPooled`). | `lib/db.ts` |
| M7 (partial) | `ensurePerformanceIndexes` loads columns and indexes for all target tables with 2 `information_schema` queries, instead of 2–3 `SHOW` queries per index (39 specs). | `lib/db.ts` |
| H4 (partial) | The dashboard requests the employee list with `exclude_photo=true`. Only the row count is used, so the result is the same. | `app/page.tsx` |

### 17.2 Verification (read-only, live DB, 4 runs each)
| Check | Before | After |
|---|---|---|
| Payroll dashboard (3 queries) | 162 / 118 / 117 / 116 ms | **39 / 38 / 38 / 38 ms** |
| Pending summary (3 COUNTs) | 120 / 114 / 113 / 115 ms | **40 / 38 / 38 / 39 ms** |
| Index existence check (8 specs) | 651 ms | 91 ms (all 39 specs: still 2 queries) — results identical |
| `tsc --noEmit` (whole project) | — | **0 errors** |

- **Bulk payroll:** not measured. Running it writes payroll rows to the production DB. Expected speed-up is about 4–5× (bounded by the concurrency cap: 19 employees, ~15 s → ~3–4 s, estimated). True batching (company-level data loaded once per run, bulk insert) is still open.
- **`checkPermission`:** saves ~40 ms (1 RTT) per request on the 100 `userId` call sites after the first hit in each 30 s window. Permission edits take effect immediately via cache clearing. Only a request racing with the mutation could see the old value, for at most 30 s.

### 17.3 Deferred from Phase 2 (and why)
- **H7 — `.env` rewrite on login:** the `.env` write is how the selected tenant persists across app restarts. Replacing it needs a new persistence mechanism plus a decision on where it lives (packaged app vs dev). Needs your input.
- **`OR` joins on `id` / `pr_employee_id` (21 sites):** needs confirmation of which key each child table stores, for every tenant DB, before rewriting. A wrong guess would silently drop rows.
- **Full M7 (schema-version gate):** needs a new version table, which is a schema change.

## 18. Phase 3 — Implementation Results (2026-11-11)

### 18.1 Changes made
| ID | Change | Files |
|---|---|---|
| H5 | Scroll-driven guide updates are throttled to one per animation frame (`requestAnimationFrame`; `ResizeObserver` uses the same throttled handler). `setTableFloatingGuides` now returns the previous state when top/left/right are unchanged, so horizontal table scrolling and most vertical scrolling no longer re-render the whole page or report. | `app/attendance/page.tsx`, `components/AttendanceReportView.tsx` |
| H3 | Attendance Records initialises `selectedCompanyId` from the saved active company (`getActiveCompanyId()`). Departments, employees, and attendance now load in parallel with the company list, instead of waiting for it. `resolveActiveCompany` picks the same company, so the final state is unchanged. | `app/attendance-records/page.tsx` |
| M5 | `AuthWrapper` renders immediately when the last license check was valid (`payplus_license_valid` in `localStorage`) and re-verifies in the background. An invalid result still switches to the activation screen. Rendering is still gated by `mounted`, so there is no hydration mismatch. | `components/AuthWrapper.tsx` |
| L1 | `PermissionsContext`: provider value memoized. After `/api/auth/verify`, the previous `user` object is kept when the data is identical, so the whole app no longer re-renders once after every verify. The dev-only `console.log` on every `hasPermission` call was removed (243 call sites). | `lib/auth/PermissionsContext.tsx` |

### 18.2 Corrections to the audit (found while implementing)
- **§4.3 Attendance Management and Payroll Dashboard:** these pages **already** initialise the company from `localStorage` (`app/attendance/page.tsx:418`, `app/payroll/page.tsx:76`), so they have no company → data waterfall. Only Attendance Records had one.
- **§4.3 Employee Edit:** the remaining steps (department → designations, company → shifts/OT/leave types) depend on the employee's own department and company, which are unknown until that employee is fetched. Removing them needs a combined server endpoint, which is out of Phase 3 scope.
- **§7.4 `InputFocusFix` (M8):** on review, the observer only inspects attributes and classes of *top-level* added nodes (microseconds of work). Pages render modals inline anywhere in the tree, so subtree observation is required. Downgraded to no action.

### 18.3 Left for your decision
- **`/api/employment-status` does not exist**, but Add/Edit Employee both GET it (to list statuses) and POST to it (to create a status). Status creation is therefore a broken feature, not just a wasted request. In production the GET is a fast local 404 with no DB access. Options: restore the route (needs a statuses table, which is a schema change), or remove the status-creation UI and the calls.
- `LicenseMonitor` still runs its own license check on mount, in parallel and non-blocking. De-duplicating it needs AuthWrapper's result passed down as a prop. Low value.

### 18.4 Verification
- `tsc --noEmit` (whole project): **0 errors**.
- Not verified at runtime: UI changes were reviewed in code and type-checked only. The app was not started because doing so writes to the production DB and `.env` (§13.2).

## 19. Phase 4 — Implementation Results (2026-11-11)

### 19.1 Changes made
| ID | Change | Files |
|---|---|---|
| M4 | `jspdf`, `jspdf-autotable`, and `xlsx` are loaded on demand inside the export/import handlers through a shared loader (`loadJsPdf`, `loadXlsx`). Employee Excel import also loads `excelEmployeeParser` (which imports `xlsx`) lazily. `attendance-pdf-generator.ts` was already loaded dynamically and was left unchanged. | `lib/lazy-export-libs.ts` (new), `app/attendance/page.tsx`, `components/AttendanceReportView.tsx`, `app/attendance-records/page.tsx`, `app/employee/page.tsx`, `app/payroll/ot-amount/page.tsx`, `app/payroll/split-amount/page.tsx`, `app/reports/department-history/page.tsx` |
| — | Removed `handleDownloadPDF_old` (205 and 223 lines). It was never referenced (dead code) and was the only remaining static `jspdf` user in those files. | `app/attendance/page.tsx`, `components/AttendanceReportView.tsx` |
| L4 (partial) | Removed 3 `console.log` calls (including a JSON dump) from `/api/auth/verify`, which runs on every app load. Error logging is kept. | `app/api/auth/verify/route.js` |

### 19.2 Measured production bundle (`next build`, before → after)
| Route | First Load JS before | After | Δ |
|---|---|---|---|
| `/attendance-records` | 444 kB | **165 kB** | −279 kB |
| `/attendance` | 423 kB | **144 kB** | −279 kB |
| `/payroll/split-amount` | 405 kB | **126 kB** | −279 kB |
| `/reports/department-history` | 405 kB | **127 kB** | −278 kB |
| `/employee` | 275 kB | **134 kB** | −141 kB |
| `/payroll/ot-amount` | 269 kB | **130 kB** | −139 kB |
| Shared by all routes | 117 kB | 118 kB | +1 kB (chunk map) |
| Other 59 routes | 118–165 kB | ±1 kB | — |

- Build time: 596 s (cold) → 392 s.
- **Method:** the existing `.next` (a dev cache from 12:21–12:29) was moved outside the project and restored afterwards. Both build outputs were deleted. `tsconfig.json`, `next-env.d.ts`, `package.json`, and `package-lock.json` were compared against a pre-build snapshot and are byte-identical. Building does not execute API routes; Next 15 route handlers are dynamic by default.
- `tsc --noEmit` (whole project): **0 errors**.
- **Not verified at runtime:** clicking Export PDF/Excel and Import Excel in the UI. The handlers now `await` the library before running. Please spot-check one export per page.

### 19.3 New production-build observation
- `next build` prints repeated warnings: `Failed to copy traced files … .next\standalone\C:\Users\praba\AppData\Roaming\Antigravity IDE\…`. Output file tracing is following a path into the developer's **AppData** (the `getAppDataDir()` / `APPDATA` usage in `app/api/utils/db.js` and related code). The `'**/AppData/**/*'` exclude in `next.config.ts` doesn't match these absolute Windows paths. The build still succeeds, but the standalone output can pick up unrelated local files. Fix later in `next.config.ts` (`outputFileTracingExcludes`) after checking what the Electron package needs.

### 19.4 Deferred from Phase 4 (and why)
- **H8 — splitting the 3–7.5k-line components:** a large structural refactor of form and state code. Without runtime/UI testing it carries real regression risk. Recommended as a separate task, page by page, with manual QA. Start with `app/employee/edit/[id]/page.tsx`.
- **Default dev script → Turbopack:** changes the team's dev workflow. `npm run dev:fast` already uses `--turbo`; try it first and switch the default only if every page compiles.
- **L2 (auto-backup timing) and L5 (unused dependencies):** L5 has no runtime effect, because unused packages are not bundled. L2 changes backup behaviour. Both are better handled as separate decisions.

## 20. Phase 5 — End-to-End Verification (2026-11-11)

### 20.1 Test environment (production data untouched)
- **Staging DB:** `sreevathsan_payplus_perf_staging`, created on the same remote MySQL server, so it has the real ~40 ms RTT. It was a full copy of production (86 tables, 16,578 rows; every table's row count matched). Production was read with `SELECT` / `SHOW` only. **The staging DB was dropped after the run.**
- **Server:** production build (`next build`, 235 s, exit 0) of the current code, running `next start` on `127.0.0.1:3100`. It was built in an isolated copy outside the project (`node_modules` linked through a junction), because the developer's own `npm run dev:electron` session was using `.next` at the time. The copy and the junction link were removed afterwards; the project's `.next` and `node_modules` were never touched (`npm ls`: no missing packages).
- **Isolation:** DB overrides were passed as process env (`.env` file unchanged). Master DB, MSG91/WhatsApp, and Webuzo were pointed at unreachable values. App login was not used (it can rewrite `.env`); requests used signed test tokens for the Owner (user 1) and Manager (user 5).
- **Production check after the run:** `pr_payroll` rows for 2026-09 in production = **0** (the save test wrote to staging only).

### 20.2 Results — all endpoints `200`, server log clean
| Endpoint | Cold | Warm (median of 5) |
|---|---|---|
| `GET /api/license/status` | 88 ms | 45 ms |
| `GET /api/auth/verify` | 61 ms | 58 ms |
| `GET /api/company` | 46 ms | 43 ms |
| `GET /api/employee` (15 rows, no photo) | 58 ms | 50 ms |
| `GET /api/payroll/dashboard` (stats) | 270 ms | **47 ms** |
| `GET /api/pending-requests/summary` | 57 ms | **44 ms** |
| `GET /api/attendance` — Oct 2026 (465 rows, 386 KB) | 229 ms | **111 ms** |
| `GET /api/attendance` — today (13 rows) | 46 ms | 49 ms |
| `GET /api/notifications` | 209 ms | 154 ms |
| `GET /api/bank-type` | 84 ms | 47 ms |
| `GET /api/department` | 56 ms | 50 ms |
| `GET /api/leave-request` (Manager, `checkPermission` userId path) | 243 ms | 143 ms |
| `GET /api/leave-type` / `GET /api/shift` (Manager) | 56 / 47 ms | 47 / 44 ms |
| Page HTML shells (`/`, `/attendance`, `/attendance-records`, `/employee`, `/payroll`, `/payroll/calculate`) | 3–19 ms | 2–3 ms |
| Server start → ready | 548 ms | — |

- Most endpoints now cost **one DB round trip (~40–50 ms end-to-end)**, which is the floor for a remote DB.
- Attendance: the internal `__BIO_PUNCH_LOOKUP__` marker leaked into **0** rows.
- Server log: no runtime errors. The only messages were the expected "No active salary structure found" for 5 employees.

### 20.3 Payroll — old vs new behaviour, same code, same data (15 employees, calculation only)
| Method | Time | Result |
|---|---|---|
| Old client behaviour: one `/api/payroll` request per employee, sequentially | **9,695 ms** (646 ms/employee) | 10 ok |
| New Calculate page: 4 requests in parallel | **2,935 ms** (3.3× faster) | 10 ok |
| New `/api/payroll/bulk` (server, 5 in parallel) | **2,160 ms** (4.5× faster) | 10 processed / 5 failed |
| Bulk **save** path (Sep 2026, staging) | 2,712 ms | 10 saved / 5 failed |

The 5 failures are data, not code: those employees have no active salary structure (same result in every method).

### 20.4 Remaining slow spots seen in this run (next candidates)
- `GET /api/notifications` (~154 ms): `autoSeedInitialNotifications()` runs several sequential checks on every call.
- `GET /api/leave-request` (~143 ms): multiple sequential queries per request (Phase 2 deferred `OR`-join item applies here).
- Bulk payroll is still about 20 queries per employee (concurrency only). True batching (company data loaded once per run, bulk insert) would take 15 employees from ~2 s to under ~1 s.

### 20.5 Pass criteria (§13.3) status
| Criterion | Status |
|---|---|
| Attendance month list < 300 ms server time | ✔ 111 ms warm at current data size (300-employee volume not tested) |
| At most 1 request per resource per navigation (shell) | ✔ by code (Phase 1 H1/H2); not measured in the browser |
| Bulk payroll for 300 employees < 10 s | ✘ not yet. Extrapolated ~43 s at 5-way concurrency; needs true batching |
| Navigation to interactive < 300 ms | Not measured. Needs a browser profile in the Electron app (manual DevTools run) |

## 21. Sidebar Navigation in Development Mode (2026-11-11)

**Reported:** sidebar clicks still felt slow. The developer was testing with `npm run dev:electron` (dev mode).

**Measured on the running webpack dev server** (page request per sidebar route; first hit includes on-demand compile):
| | Webpack dev (old `dev`) | Turbopack dev (new `dev`) | Production build (§20) |
|---|---|---|---|
| First visit per route | **1.2–5.1 s** (avg 2.1 s) | **0.7–1.9 s** (avg 1.4 s; the very first route takes 6.1 s once, because it compiles the shared layout) | 2–3 ms (page shell) |
| Repeat visit | ~100–200 ms | ~80–200 ms | 2–3 ms |

- **Root cause:** dev-mode on-demand compilation, not application code. Each route compiles the first time it is opened, and again after any edit to its files. `<Link prefetch>` is disabled in dev. In the production build the same pages are served in milliseconds and links are prefetched.
- **Change:** `dev` now runs Turbopack (`next dev --turbopack`), so `npm run dev:electron` uses it automatically. `dev:webpack` was added as a fallback. `dev:fast` was removed because it is now identical to `dev:electron`. Turbopack compiled every sidebar route with status 200 and no compile errors or warnings.
- **Judging real-user speed:** use `npm run test:speed` (production build + Electron) or the packaged app. Dev-mode timings will always include compile time.

### Appendix A — Out-of-scope observations (security, noted while auditing)
- **New (seen in Phase 2):** `app/api/permissions`, `app/api/role-permissions`, `app/api/roles`, and `app/api/user-roles` route handlers do **not** call `verifyAuth()`. Anyone who can reach the server can read and change roles and permissions.
These don't affect performance, but they are serious enough to flag:
- `app/api/utils/auth.js` `verifyToken()` has a **"permissive fallback"**: any token with a well-formed payload containing `username`/`userId`/`id` is accepted **even if its signature is invalid**. It also accepts plain base64 JSON tokens.
- `checkPermission()` returns `true` when the DB check throws, and also when no permission record exists for `view`.
- `lib/db-config.ts` and `app/api/auth/login/route.js` contain **hard-coded fallback DB credentials** for the remote host. `.env` contains live DB, Webuzo, and MSG91 credentials, and the backup route passes the DB password on the `mysqldump` command line.
- Recommendation: fix these in a separate security task. Rotate the exposed credentials and remove the hard-coded fallbacks.

### Appendix B — Audit artefacts
- The read-only probe scripts were kept **outside the project** (`%TEMP%\payplus_audit\`). They connected with a `SET SESSION TRANSACTION READ ONLY` + `START TRANSACTION READ ONLY` session and used only `SELECT` / `SHOW` / `EXPLAIN`, ending with `ROLLBACK`.
- No project files other than this report were created or modified.
