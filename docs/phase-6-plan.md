# Phase 6 plan: staff and payroll

Status: **approved** (2026-12-22), with the answers to the twelve questions in §13 written into the plan.

Same shape as `docs/phase-5-plan.md`: one main decision, the rules in pure packages, the ledger rules, then slices that
are each one commit with all checks green. Terms and conventions come from `CLAUDE.md` (integer money, UUIDv7,
`withTenant` + RLS, posted entries are immutable, US dollars only, every money flow posts a balanced entry, locked
months refuse what a person dates in them).

## 1. Goal

A manager plans the week, staff clock in and out on the tablet, and at the end of the pay period the hours, tips and
pay rates go to payroll without anyone retyping them; when payroll has run, the books show what it cost.

- **Staff records**: who works where, their job roles and pay rates, employment type, start and end dates.
- **Rotas**: weekly schedule per location, by job role, with labour cost against forecast sales; publish to staff.
- **Clock in / out** on the terminal with the PIN that already signs staff in, breaks included, offline through the
  Relay like orders.
- **Timesheets**: shifts worked against the rota, edits with a reason and a manager's approval, locked per pay period.
- **Leave**: requests, approval, balances (paid time off and sick leave), shown on the rota.
- **Pay runs**: per pay period, the hours (regular and overtime), gross pay and tips per person, sent to a payroll
  provider; the provider's results come back and post to the books.
- **Labour reports**: labour cost and hours against sales, by day, location and job role.

## 2. The main decision: Tably counts the time, a payroll provider pays the people

US payroll is law in fifty-one versions (federal plus every state, and some cities): withholding tables, state income
tax, unemployment insurance rates, local taxes, paid sick leave accrual rules, wage garnishments, new-hire reporting,
quarterly and annual filings (941, 940, W-2, state returns). Getting any of it wrong costs the owner penalties, and
the rules change every year. A restaurant POS that tries to own this becomes a payroll company.

So the line is drawn here:

| Tably calculates and owns                                                                                     | The payroll provider calculates and owns                                                   |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Rotas, clock events, breaks, timesheets and their approvals                                                   | Federal, state and local income tax withholding                                            |
| Hours per day and week, split into regular and overtime by the **location's overtime rule** (§4)              | Social Security, Medicare, FUTA, SUTA and any local payroll taxes, employee and employer   |
| Gross pay **estimate** = hours × rate (+ overtime premium), for the rota's labour cost and the pay run check  | Final gross-to-net: deductions, benefits, garnishments, retirement plans                   |
| Tips earned per person (already in phase 5: `earnedTips`), cash tips declared, tips paid out from the drawer  | Tip credit against minimum wage, tip reporting (Form 8027 for large food establishments)   |
| Warnings: overtime coming, missed breaks, a shift under the minimum rest, a rate under the location's minimum | Meal and rest break premiums where a state requires them (e.g. California), sick leave law |
| Leave requests, approvals and **balances as the owner configures them**                                       | Statutory sick leave accrual where the law sets it, if the owner chooses the provider's    |
| The pay run file (hours, rates, tips per person) and the journal entry from the provider's results            | Paying people (direct deposit, cheques), filing returns, W-2s, new-hire reports            |
| Sensitive data kept out: Tably never stores SSNs, bank accounts or tax forms (W-4, I-9)                       | Storing SSNs, bank details, W-4 and I-9, and staff self-onboarding                         |

Tably's overtime and gross numbers are **estimates for planning and checking**; the provider's numbers are the ones
paid and the ones posted. A pay run shows both and flags a difference larger than a cent per person.

The integration is two files at first, through an interface so a provider's API can replace them later (like
`SettlementSource` in phase 5): `PayrollExport` (Tably → provider: hours and earnings per person per pay period, in the
provider's import format) and `PayrollResults` (provider → Tably: the payroll journal or register, per run).

## 3. Words

| Word                | Meaning                                                                                                                 |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| **Job role**        | What someone does on a shift (server, bartender, line cook, host), with a default pay rate. Not a permission role.      |
| **Rota**            | The planned week: shifts per person, location and job role. Published when staff may see it.                            |
| **Shift (planned)** | One block on the rota. Not the cash drawer `shifts` table: in code it is `rota_shifts`.                                 |
| **Time entry**      | One clock in to clock out, with its breaks, for one job role at one location.                                           |
| **Timesheet**       | A person's time entries for one pay period, approved by a manager, then locked.                                         |
| **Pay period**      | Weekly, every two weeks, twice a month or monthly, per business.                                                        |
| **Pay run**         | One pay period sent to the provider and the results that came back.                                                     |
| **Overtime rule**   | How hours split into regular, overtime (1.5×) and double time (2×) at a location: federal weekly 40 h, or a state rule. |

## 4. Time, money and rules

- Time entries are stored as UTC instants (`clocked_in_at`, `clocked_out_at`) with the location's time zone; a shift
  belongs to the **trading day** it started in (`tradingDay()`, as sales do), and to the **workweek** the business sets
  (a fixed start day, required for FLSA overtime).
- Durations are integer **seconds**; hours are shown with two decimals and paid hours are rounded only where the
  owner chooses a rounding rule (none, or to the nearest 5 / 6 / 15 minutes, applied evenly as the FLSA allows).
- Pay rates are integer cents per hour (`rate_minor`), salaried staff a yearly amount in cents. Gross estimates use
  `multiply` (half-even) per time entry and add up, so totals equal their parts to the cent.
- Overtime rules are data, not code paths: `weekly40` (federal), `daily8_weekly40` (e.g. Alaska, Nevada with
  conditions), `california` (over 8 h a day and 40 h a week at 1.5×, over 12 h a day at 2×, seventh consecutive day
  rules). Tably ships a small set and says plainly which states it has **not** modelled; a location without a rule
  gets federal weekly overtime and a warning.
- Minimum wage per location (cents per hour, with the tipped minimum) is typed by the owner, with the date it takes
  effect; Tably warns, it does not decide what is lawful.

## 5. Rules in pure packages

A new pure package `@tably/labour` (like `@tably/stock`), property-tested with fast-check:

- `workedSeconds(entry)`: clock in to out less unpaid breaks; refuses overlaps and negative spans.
- `splitOvertime(entries, rule, workweekStart)`: regular, overtime and double-time seconds per entry, so a week's
  parts always add up to the time worked (property test), and moving an entry between days changes only what the
  rule says it should.
- `grossEstimate(split, rates)`: cents per entry and total.
- `rotaCost(shifts, rates, rule)`: planned labour cost of a week, with the same overtime split.
- `leaveBalance(policy, events, asOf)`: accrued, taken and left, in seconds.
- `checks(entries, policy)`: warnings (missed break, short rest between shifts, overtime coming, under minimum wage).

`@tably/ledger` adds `payrollEntry(results)` (§7). The Relay uses `@tably/labour` too, so clock-ins work offline with
the same rules.

## 6. Data model (Postgres; every table a tenant table unless noted)

| Table                | Level    | What                                                                                                                                                     |
| -------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `job_roles`          | business | Name, default rate, tipped or not, colour for the rota. Archived, never deleted.                                                                         |
| `staff_profiles`     | org      | One per membership that works shifts: employment type (hourly / salaried), start and end date, payroll id at the provider. **No SSN, bank or tax data.** |
| `staff_rates`        | business | Rate per person and job role, `valid_from` (insert-only versions, like recipes).                                                                         |
| `labour_settings`    | location | Overtime rule, minimum wage and tipped minimum with effective dates, break policy, rounding rule.                                                        |
| `rota_shifts`        | location | Planned shifts: person (or open), job role, start, end, unpaid break minutes; `published_at`.                                                            |
| `time_entries`       | location | Clock in / out, job role, source (terminal, Relay, HQ edit), device; one open entry per person (partial unique index).                                   |
| `time_breaks`        | location | Break start / end per entry, paid or unpaid.                                                                                                             |
| `time_entry_changes` | location | **Insert-only**: every edit of a time entry with before, after, reason, who and the approving manager.                                                   |
| `leave_policies`     | business | Type (PTO, sick, unpaid), accrual (per hours worked or per period), cap, carry-over.                                                                     |
| `leave_requests`     | org      | Person, type, from / to, hours, status draft / pending / approved / rejected / cancelled (forward only).                                                 |
| `pay_periods`        | business | Start, end, pay date, status open / approved / exported / posted; approved locks its timesheets (trigger).                                               |
| `pay_runs`           | business | One per period (re-runs are new rows): the export sent, the results file received, totals, who and when.                                                 |
| `pay_run_lines`      | business | **Insert-only**: per person: Tably's hours and gross estimate, the provider's gross, taxes, net, employer cost.                                          |

New accounts in `US_HOSPITALITY_CHART` and, by migration, existing charts: **7000 Wages and salaries**, **7010
Employer payroll taxes**, **7020 Benefits**, **2400 Wages payable** (named in phase 5), **2410 Payroll taxes payable**,
**2420 Benefit deductions payable**. 2400 and 2410 join the system accounts (manual lines refused) once payroll posts
to them.

## 7. The books

- **Accrual at period end** (optional, for a pay date in the next month): Dr 7000 / Cr 2400 for the gross estimate of
  work done, reversed automatically on the pay date (the phase 5 auto-reversal), so the P&L shows the month's labour.
- **Pay run posted** from the provider's results, dated the pay date: Dr 7000 gross wages, Dr 7010 employer taxes,
  Dr 7020 employer benefits, Dr **2200 Tips payable** for tips paid through payroll (closing what phase 5 holds), Cr
  1100 bank for what the provider debited (net pay plus taxes it remits), Cr 2410 / 2420 for anything the business
  still owes and pays itself. Source `pay_run`, one entry per run, by location when the provider's file carries one,
  otherwise to the head office location (phase 5 §4).
- Cash tips paid from the drawer keep the phase 5 tip payout entry; the pay run only reports them to the provider.
- A posted pay run is never edited: a correction is a new run (off-cycle) or a reversal plus a new run.
- Invariants: every approved time entry belongs to exactly one pay period; a pay run's lines add up to its entry; tips
  owed per person (phase 5) minus tips sent to payroll equals 2200 at the location.

## 8. Offline and the Relay

Clock in / out must work when the internet is down, like orders. On a Relay location the terminal sends
`time.clocked_in`, `time.clocked_out`, `time.break_*` to the Relay, which applies `@tably/labour` rules against its
snapshot (staff, job roles, rates are added to `GET /relay/snapshot`) and queues the events; the cloud applies them in
seq order like money events, at the tablet's time (`eventTime()`). The terminal's own offline queue (phase 2 slice 8)
gets clock events too, so a tablet cut off from the Relay still records them. Rotas and timesheet edits stay in the
cloud (HQ only). One writer: while a location has a Relay, the cloud refuses clock events for it (`assertNotRelayOwned`).

## 9. HQ, terminal and designs

No image exists for any of this (the HQ sidebar shows "HR" as not built). Slice 0 draws boards in
`docs/design/06 staff/` like phases 4 and 5: staff list and profile, job roles and rates, rota week (drag to plan,
labour % against forecast sales), terminal clock-in screen and "my shifts", timesheet approval, leave calendar and
request, pay run (hours, tips, warnings, export, results, posting), labour report. Navigation: **HR** in the sidebar
(`/staff`, `/rota`, `/timesheets`, `/leave`, `/payroll`), labour reports under Reports.

Permissions (new): `staff:schedule` (rotas), `time:approve` (timesheets and leave at a location), `payroll:run` (pay
runs, business-wide, like finance). Managers get the first two at their location; owners and a new **Payroll admin**
role get all three. Staff see only their own shifts, time and leave.

## 10. Slices (each its own commit, all checks green)

0. **Designs and decisions** (done): the answers to §13 written in; boards in `docs/design/06 staff/`, entries in
   `docs/design-map.md`.
1. **Job roles, rates and staff profiles** (built): tables, `staff_rates` versions, HQ staff profile with job roles and rates,
   labour settings per location (overtime rule, minimum wage, breaks, rounding). Seed demo roles and rates.
   As built:
   - Tables (migrations 0068 / 0069): `job_roles` (unique name per business, archived not deleted), `staff_profiles` (one per
     membership: hourly / salaried, exempt, salary, home location, default job role, dates, payroll id; **no SSN, bank or
     tax data**), `staff_rates` and `minimum_wages` (insert-only versions: no UPDATE/DELETE for `tably_app`, a trigger for
     the owner), `labour_settings` (one per location: US state, work week start, overtime rule, rounding, automatic break).
   - `@tably/domain` `labour.ts`: `US_STATES`, `OVERTIME_RULES` (`weekly40` only, a closed list a daily rule joins),
     `STATES_WITH_OWN_OVERTIME` (AK, CA, CO, NV) and `overtimeWarning(state)`, `ratesOn` (each role's rate on a day; a later
     change on the same day wins; `active: false` takes the role away), `rateSpans`, `minimumOn`.
   - Permission `payroll:run` (owners): job role writes, pay and profiles, business-wide. Job role names (without rates)
     are readable with `staff:manage` or `location:manage`; labour settings are `location:manage` at the location. The
     **Payroll admin** role waits for slice 7, when there is a pay run to run.
   - API `routes/labour.ts`: `GET|POST /businesses/:id/job-roles`, `PATCH /job-roles/:id`, `GET /businesses/:id/staff-pay`,
     `GET /businesses/:id/staff/:membershipId/pay` (today's rates, history, warnings: the state's overtime rules and any
     rate under the location's minimum, tipped roles against the tipped minimum), `PUT .../profile`, `POST .../rates`,
     `GET|PUT /locations/:id/labour-settings`, `POST /locations/:id/minimum-wages`.
   - HQ: a "Job roles & pay" column on `/staff` (payroll only), `/staff/job-roles`, `/staff/:membershipId/pay` (design
     `staff-profile`), `/locations/:id/labour` (design `labour-settings`, linked from the locations list) with the warning.
   - Seed: five demo job roles, New York labour rules, rates for Marco and Ana's salary. No minimum wage is seeded.

2. **Clock in / out (cloud)** (built): `time_entries`, `time_breaks`, terminal clock screen after PIN sign-in, choose a job
   role, one open entry per person, breaks; HQ "who is on now". `@tably/labour` `workedSeconds`, `checks`.
   As built:
   - `@tably/labour` (new pure package): `workedSeconds` (span less unpaid breaks, overlaps once, an automatic break only
     when none was clocked), `breakSeconds`, `checks` (no break in a shift over 6 h, still open after 16 h, under 8 h
     since the last shift: warnings only). Property test: worked + breaks = the span.
   - Tables (migrations 0070 / 0071): `time_entries` (location, person, job role or none, trading day, in / out, source,
     device; one open entry per person) and `time_breaks` (paid or unpaid; one open per entry). The only change allowed is
     the clock out or the break's end, once (triggers); no DELETE. Corrections come with slice 4.
   - API `routes/clock.ts`: `GET /terminal/clock`, `POST /terminal/clock-in|clock-out|break-start|break-end` for a PIN
     sign-in on a terminal (403 `NOT_ON_TERMINAL` otherwise), at that terminal's location; a person with job roles must
     clock in as one of them (409 `NOT_YOUR_JOB_ROLE`), someone without any may clock in with none; clocking out ends a
     break. The terminal never sees pay. Refused at a head office and, until slice 3, on a Relay location (409 `RELAY_OWNED`).
     `GET /locations/:id/on-now` (`location:manage`, `staff:manage` or `payroll:run`).
   - Terminal: "Clock in / out" on the floor opens the clock (design `terminal-clock`; "My week" waits for the rota, so the
     right side lists today's entries). HQ: an "On now" table on `/staff` for the selected location.

3. **Clock in / out offline** (built): Relay events and snapshot, terminal offline queue, apply in the cloud, quarantine and
   drills like phase 2.
   As built:
   - Events (pos-core): `time.clocked_in`, `time.break_started`, `time.break_ended`, `time.clocked_out`, each carrying the
     whole entry (`TimeEntryState` with its breaks); the aggregate is the entry.
   - HQ copy: every person in `GET /relay/snapshot` carries the job roles they may clock in as today (names only, never
     pay), and the location's automatic break (`breakPolicy`). Both are optional, so a copy kept from before still reads.
     Takeover: people still clocked in at the location come with the first answer and clock out on the Relay.
   - Relay (`clock-routes.ts`, SQLite `live_time_entries`, migration 0007): the cloud's `/terminal/clock*` paths, rules and
     errors. Times come from `eventTime` (a change the tablet queued keeps its time, corrected for its clock) and never fall
     before what is already recorded.
   - Cloud (`relay/apply.ts`): inserts the entry the first time (`source = 'relay'`, trading day from when it happened, the
     tablet as device), adds breaks, sets each end once; a replay changes nothing. A person still clocked in elsewhere is
     `ALREADY_CLOCKED_IN` in quarantine (their later events `HELD_BEHIND`) until that entry is clocked out, then replay.
   - Terminal: on a Relay that cannot be reached, clock in / break / clock out apply on the tablet (`local-clock.ts`, from the
     last answer it kept) and queue in the outbox under `clock:<membership>` with the tablet's time; the clock screen says
     it is saved on the tablet. It needs the clock screen opened once while the Relay answered.
   - Drills (`relay-sync.test.ts` > "clock in and out on the Relay"): a whole shift offline with a lost answer, the takeover,
     the quarantine and replay; `relay-offline.spec.ts` clocks in on the tablet while the Relay is stopped.
4. **Timesheets** (built): per pay period, edits with reason and approval (`time_entry_changes`), manager approval, overtime
   split (`splitOvertime`) and gross estimate shown, `pay_periods` with the lock trigger.
   As built:
   - `@tably/labour` `pay.ts`: `workweekOf`, `splitOvertime` (federal `weekly40`: past 40 h in a workweek, in clock-in
     order), `grossEstimate` (regular + 1.5x overtime + 2x double time, exact BigInt, half-even), `roundTime` / `roundEntry`
     (the location's rounding, for pay only; the clocked times stay as they are).
   - Tables (migrations 0072 / 0073): `pay_periods` (per business, never overlapping, status open → approved → exported →
     posted only forward, dates fixed once approved), `time_entry_changes` (kind close / correct, `before` and `after`
     snapshots of the entry with its breaks, reason, who asked, who decided, status pending → applied / rejected once; one
     pending per entry; no DELETE), `timesheet_approvals` (per period, location and person, with the hours approved; gone
     again when an applied edit changes that person's time in an open period).
   - Triggers: in an approved period nothing about time changes (409 `TIMESHEET_LOCKED`, also a clock-in dated into it).
     `time_entries` / `time_breaks` still only take a clock out or a break's end, **except** inside an applied edit: the
     route sets `app.time_change` to the change's id and the trigger checks it names an applied change of that entry.
   - Permission `time:approve` (managers and owners; migration 0073 adds it to existing roles). An edit by someone with it
     applies at once; someone with only `staff:manage` creates a pending edit that a manager approves or rejects with a
     reason (409 `STALE_EDIT` when the entry moved since). Checks: out after in, not in the future, at most 24 h, breaks
     inside the shift, no overlap with the person's other shifts (`BAD_TIMES`, `BREAK_MISSING`, `OVERLAPS`, `NOT_OPEN`).
     A break cannot be removed, only made zero long.
   - **Relay**: an applied edit that closes an entry replays the person's clock events held in sync quarantine (the
     `ALREADY_CLOCKED_IN` of slice 3 and what is `HELD_BEHIND` it) in the same transaction; the answer carries
     `released { replayed, stillHeld }`. Drill: `relay-sync.test.ts` > "holds the clock-ins of someone still clocked in
     elsewhere; closing that entry in HQ replays them once".
   - API `routes/timesheets.ts`: `GET|POST /businesses/:id/pay-periods` (POST `payroll:run`, 409 `PERIOD_OVERLAPS`),
     `POST /pay-periods/:id/approve` (`payroll:run`; 409 `NOT_READY` while anyone is clocked in, an edit waits or a
     timesheet is unapproved), `GET /locations/:id/timesheets?periodId` and `.../timesheets/:membershipId` (`time:approve`,
     `payroll:run` or `staff:manage`; gross only for `payroll:run`), `POST /locations/:id/timesheets/approve`
     (`time:approve`), `POST /time-entries/:id/changes`, `POST /time-entry-changes/:id/approve|reject`. Overtime is
     counted per person across the business (one employer), with the viewed location's workweek start.
   - HQ: `/timesheets` (design `timesheets`: tiles, staff table with status, edits waiting with Approve / Reject, Approve N
     timesheets, Lock for payroll, pay period picker and Add pay period, CSV at `/timesheets/export`) and
     `/timesheets/:membershipId` (shifts with breaks, checks, Close for a forgotten clock-in and Correct, each with a
     required reason, and the history of edits with the original times and who made and decided them). A "Timesheets" tab
     next to Staff. The design's Tips column waits for slice 7 (tips go to payroll there). e2e `timesheets.spec.ts`.
5. **Rotas** (built): plan the week, copy last week, open shifts, publish; labour cost and % of forecast sales (last year's same
   week or the last four weeks' average); staff see their shifts on the terminal; rota vs actual on the timesheet.
   As built:
   - `@tably/labour` `rota.ts`: `plannedSeconds` (span less the unpaid break), `rotaCost` (each person's shifts split
     like a timesheet, `weekly40`; each shift at its rate; open shifts never count towards anyone's overtime;
     shifts without a rate reported as `unpriced`, never guessed), `NEAR_OVERTIME_SECONDS` (36 h), `labourPpm`.
   - Table `rota_shifts` (migrations 0074 / 0075; a plan, so rows change and go): location, person or none (open shift),
     job role, trading day, start, end, unpaid break minutes, note, `published_at`. A shift changed after publishing
     shows as a draft until published again; staff see the current version of published shifts.
   - Permission `staff:schedule` (managers and owners; migration 0075 adds it to existing roles). Those who approve time
     or run payroll may look (`canEdit: false`). Planners see labour cost totals, never a person's rate.
   - API `routes/rota.ts`: `GET /locations/:id/rota?week` (the location's workweek; people with a job role here, and
     anyone on this week's rota; totals, near overtime, unpublished count; forecast = net sales of the same week last
     year (52 weeks back) from the rollups, else the average of the four weeks before it; labour %, target
     `LABOUR_TARGET_PPM` 30%), `POST /locations/:id/rota-shifts`, `PUT|DELETE /rota-shifts/:id` (409 `SHIFT_OVERLAPS`
     with the person's other shifts anywhere in the business, `NOT_THEIR_JOB_ROLE`, `NOT_HERE`, `JOB_ROLE_ARCHIVED`;
     up to `MAX_ROTA_SHIFT_HOURS` 16), `POST /locations/:id/rota/copy` (into an empty week, 409 `WEEK_NOT_EMPTY` /
     `NOTHING_TO_COPY`; copies are unpublished), `POST /locations/:id/rota/publish`.
   - Terminal: the clock state carries `week` (the person's published shifts this workweek, never pay); the clock
     screen shows "My week" and "Today on the rota". On a Relay the snapshot carries each person's published shifts
     for this workweek and the next plus `workweekStart`, so it shows offline too (drill in `relay-sync.test.ts`).
   - Timesheets: `rotaSeconds` per person and in total (published shifts in the period), shown as "Rota" beside the
     hours worked and in the CSV.
   - HQ `/rota` (design `rota-week`): week grid by person and day with job role colours, open shifts row, previous /
     next week, Copy last week, Publish, tiles (planned hours, labour cost, forecast sales, labour %). A day or a shift
     opens the shift dialog (person or open, job role, day, times; an end before the start is the next day). Not built:
     drag to move or resize (later). Leave on the rota came with slice 6, the per-location target after slice 5. e2e `rota.spec.ts`.
     **After slice 5: two gaps closed** (migrations 0076 / 0077):
   - _Rates from rota totals._ A planner could work a person's rate out of a total that covers only them, or out of how
     a total moves when a shift is added or removed. So only `payroll:run` gets the cost at people's own rates
     (`totals.costBasis = 'pay_rates'`); everyone else gets it at each **job role's standard (default) rate** for every
     shift, theirs or open (`standard_rates`), overtime at 1.5x that rate. A person's own rate never enters a number a
     planner sees, however the shifts are arranged. What a planner can still work out is a role's standard rate, a
     planning figure and not anyone's pay; a role without one is unpriced. Labour % uses the same cost. HQ says which
     rates the tile used. Test: `rota.test.ts` > "costs the rota at job roles' standard rates ...".
   - _Approving one's own hours._ Nobody applies an edit of their own time or approves their own timesheet: their edit
     waits (pending) for another person with `time:approve`, and approving it or their timesheet is 403 `OWN_TIME`.
     "Own" means the same user (a user may have several memberships). **Owners** may, and it is recorded:
     `time_entry_changes.self_approved` / `timesheet_approvals.self_approved`, shown on the timesheet ("Self-approved
     (owner)", "Self-approved by the owner" on the edit). Edits now record `decided_by_membership_id`. Triggers back it
     up (`OWN_TIME`; a flag only for an owner's own). Rejecting one's own waiting edit is allowed (it withdraws it). HQ
     leaves one's own timesheet out of Approve N and shows who must decide.
   - _Labour target per location_ (migration 0078): `labour_settings.labour_target_ppm` (1% to 100%, default
     `LABOUR_TARGET_PPM` 30%), set under the location's labour rules ("Labour cost target (% of sales)"; left out of a
     PUT = unchanged); the rota's `targetPpm` is the location's.
6. **Leave**: policies, requests, approval, balances, shown on the rota; time off feeds the pay run as hours by type.
   **As built** (migrations 0079 / 0080, `routes/leave.ts`, maths in `@tably/labour` `leave.ts`, schemas in `@tably/domain`
   `leave.ts`):
   - `leave_policies` per business: kind `pto` / `sick` / `unpaid`, `tracked_by` `tably` / `provider` / `none` (unpaid has
     no balance; paid leave is kept by Tably or by the payroll provider). Tably-kept: accrual per hour worked
     (`accrual_ppm`, 33 333 = 1 h per 30 h), a yearly grant, a cap (no accrual or grant above it) and a carry-over limit
     into a new calendar year. `leaveBalance(rule, events, asOf)` works it out from clocked time, grants, approved leave
     and adjustments, exactly (BigInt), year by year; property tests in `leave.test.ts`. Provider-kept (sick leave the law
     requires): the balance is what the provider last reported (`leave_adjustments` kind `reported`), shown "from Gusto".
     Kind and tracking are fixed once made (409 `POLICY_KIND_FIXED`); policies are archived, not deleted. Policies and
     adjustments need `payroll:run`. `seedDemoLeave`: Paid time off (1 h / 30 h, cap 80 h, carry 40 h), Sick leave
     (provider), Unpaid leave.
   - `leave_requests` (tenant table, location level): days, hours (part days are fine: the hours are typed, the dialog
     suggests the rota shifts' hours from `GET /locations/:id/leave-preview`), note, status pending to approved / rejected /
     cancelled and approved to cancelled; nothing else changes (trigger). Staff ask for themselves; `staff:manage` or
     `time:approve` ask for anyone. Overlapping leave is 409 `LEAVE_OVERLAPS`, more than a Tably-kept balance 409
     `NOT_ENOUGH_LEAVE` (pending requests count), at most `MAX_LEAVE_DAYS` (60). Requests of one person queue on an advisory
     lock. `time:approve` approves or rejects (a reason); **nobody approves their own leave** (403 `OWN_TIME`), owners may
     (`self_approved`, shown); nothing changes in a locked pay period (409 `TIMESHEET_LOCKED`). The trigger backs both up.
   - **On the rota**: approving takes the person off their shifts on those days: shifts with a job role become open shifts,
     ones without are removed (the answer says how many). The rota week carries `leave` (pending and approved) and HQ shows
     it on the person's days (dashed while waiting); planning a shift on a day of approved leave is 409 `ON_LEAVE`.
   - For the pay run: `leaveSecondsBetween` (`apps/api/src/labour/leave.ts`) gives each person's approved leave hours by
     kind in a period (spread evenly over the leave's days).
   - HQ `/leave` (design `leave`): Waiting for approval (Reject / Approve, clashes, balance after), Approved leave (cancel),
     Balances (Tably-kept left, taken this year, sick from the provider), Request leave dialog with the rota clash warning,
     and for payroll the policies (edit) and Adjust a balance. e2e `leave.spec.ts`.
   - **On the terminal** (2026-12-25, `routes/terminal-leave.ts`, `leave/requests.ts`): Clock in / out > Ask for leave shows a
     person their own balances and requests and sends a new one, which a manager decides in HQ. It needs the internet, also at
     a Relay location (the Relay passes it on, 503 `CLOUD_UNREACHABLE`): balances live in the cloud.
   - Not built: changing or cancelling a request on the terminal; cancelling approved leave does not put the person back
     on the shifts it opened (they are open shifts by then, maybe taken); leave in the Relay snapshot.
7. **Pay runs and the books**: `PayrollExport` (first provider, §13), `PayrollResults` import with a mapping step,
   comparison with Tably's estimates, `payrollEntry` posting, accrual with auto-reversal, the new accounts, tips sent
   to payroll closing 2200.
   **As built** (migrations 0081 / 0082, `routes/payroll.ts`, `payrollEntry` in `@tably/ledger` `payroll.ts`, file maths in
   `@tably/domain` `payroll.ts`):
   - **Payroll admin** system role (`payroll_admin`: `payroll:run`, `time:approve`, `staff:schedule`, `reports:read`; no
     finance or staff management). Only someone with `payroll:run` may make or change one (403, like bookkeepers and
     `finance:manage`). Migration 0082 adds it to existing organisations.
   - **Accounts** 7000 Wages and salaries, 7010 Employer payroll taxes, 7020 Employee benefits, 2410 Payroll taxes payable,
     2420 Payroll deductions payable (starter chart, and 0082 for existing charts).
   - A pay run is a pay period's payroll, one per period (`pay_runs`, status exported, imported, posted, forward only, never
     deleted; trigger). It needs the period locked (409 `PERIOD_NOT_APPROVED`). What goes out per person and location
     (`pay_run_lines`, insert-only, kept when the period is marked sent): regular and overtime hours from the timesheets'
     maths (`timeSheetOf`, now shared), approved leave by kind, card and cash tips earned in the period (card tips capped
     at what that location still owes them), and the gross estimate.
   - **Files**: `PayrollExport` keys `csv` (plain CSV, `PLAIN_PAYROLL_COLUMNS`: employee, Tably ID, location, hours by
     kind, tips, estimate) and `gusto`, **switched off and marked "needs template"** (409 `NEEDS_TEMPLATE`): Gusto's
     columns are not guessed; it is built once its template is in hand (§13.1).
   - **Results**: `POST /pay-runs/:id/results` with per person gross (wages), tips paid, employee taxes, deductions, net,
     employer taxes and benefits, and whether the provider pays the taxes over. Net must equal gross + tips - employee
     taxes - deductions (400 `RESULTS_DONT_ADD_UP`; a check constraint backs it), tips at most the card tips sent (409
     `TIPS_MORE_THAN_SENT`). Insert-only `pay_run_imports` / `pay_run_results`; the latest import before posting counts.
     HQ reads the provider's CSV in the browser (`parseCsv`), guesses which column is which (`guessColumn`) and lets the
     person change it (the mapping step), finds people by Tably ID or name (`readPayrollResults`) and shows problems
     before importing. Differences from Tably's estimate are shown, never changed.
   - **Posting** (`POST /pay-runs/:id/post`): one entry per location, source `pay_run`, id `<run>:<location>`, dated the
     pay date (a locked month is 409 `PERIOD_LOCKED`; it is not in `POSTS_LATE`): Dr 7000 / 7010 / 7020, Dr 2200 tips;
     Cr 1100 net pay (plus employee and employer taxes when the provider pays them over, else Cr 2410), Cr 2420
     deductions and benefits. Each person's numbers are spread over the locations they worked at by hours (tips by the
     card tips sent from each; someone with no hours goes to the head office, else the first location). The tips paid
     are `tip_payouts` with method `payroll` and `pay_run_id`, so tips owed and 2200 go down together; they cannot be
     undone on the tips page (409 `PAID_THROUGH_PAYROLL`). Nothing is added to a posted run (trigger).
   - Timesheets show a **Tips** column (card and cash tips earned, `payroll:run` only) and in the CSV.
   - HQ `/payroll` (pay periods and where their payroll is), `/payroll/:periodId` (design `pay-run`: steps, tiles, people
     with estimate against the provider's gross, what posting writes and a link to the entry), Payroll tab for
     `payroll:run`. e2e `payroll.spec.ts`.
   - **Reversing a posted run** (added after slice 7, migrations 0083 / 0084, `POST /pay-runs/:id/reverse`): owner or Payroll
     admin only (by role, business-wide; a custom role with `payroll:run` cannot), with a required reason and a date on or
     after the pay date (default the pay date; a locked month is 409 `PERIOD_LOCKED`, like anything a person dates). Each
     location's entry gets an opposite entry linked to it (`reverses_entry_id`); nothing is deleted. The card tips the run
     paid are undone on the tips page (owed again, 2200 back), the run is `reversed` with who, when and why, and the pay
     period goes back to open so the timesheets can be corrected, approved and locked again for a corrected run (a new run;
     one live run per period). Posting is the payment here (net pay leaves 1100 on the pay date), so "already paid" means
     the run's 1100 line is ticked on a matched bank statement: then it is refused (409 `WAGES_ALREADY_PAID`) with what to
     do: take the statement back if the match was wrong, else correct with the provider (off-cycle) and a manual entry.
     HQ: Reverse pay run on `/payroll/:periodId` and the reversed runs listed under the page with both entries.
   - Not built: the Gusto file (needs the template); the accrual at period end with auto-reversal (§7) and 2400 Wages
     payable; off-cycle runs (a correction after payment is a manual entry for now); results by API.
8. **Labour reports**: labour cost and hours by day, location and job role against net sales (from the ledger), rota
   vs actual, overtime, on the reports hub and in scheduled e-mails.
   **As built** (`routes/labour-report.ts`, `@tably/domain` `labour-report.ts`): `GET /businesses/:id/labour-report?from&to
&locationId` (`reports:read`, the member's scope and range rules like the sales reports, `scopeOf`). Hours are clocked
   time through the timesheets' maths (`timeSheetOf`: rounding, breaks, overtime over whole workweeks at every location),
   per job role, trading day and location; rota hours are the **published** shifts with a person; net sales are the
   revenue of the sale and refund entries of those trading days (the same figure as the sales summary). **Cost follows the
   rota's rule** (the gap closed after slice 5): people's own rates and salaries only for `payroll:run` (`costBasis:
'pay_rates'`); everyone else gets every hour at its job role's standard rate (overtime 1.5x) and no salaried line
   (`standard_rates`, `salaried: null`), so no row, total or change in one gives a person's pay away; hours with no rate
   are counted but unpriced. Salaried staff: yearly salary × days employed in the range / 365 (`salaryForDays`,
   `employedDays`, half-even), at their home location (no home location: only in a report of every location). Labour % =
   cost / net sales; sales per labour hour; the target when every location shown shares one. HQ `/reports/labour` (design
   `labour-report`; on the hub's new **Staff** section; CSV at `/reports/labour/export`), and the hub's schedules mail it
   (`labourRows`). e2e `labour-report.spec.ts`.
   - Differs from the design: the shared range chips (Today, Yesterday, Last 7 days, This month, Last month, Custom) rather
     than This / Last week; cost from all clocked time, not only approved time (so the current week shows); tables by
     location and day added under the job roles.
   - Not built: labour by hour of day; scheduled-hours cost (the rota tile has it); employer taxes in the cost (they come
     from the provider's results once a run is posted, in the P&L).

Slices 1 to 4 are useful on their own (hours for the owner's existing payroll); 5 and 6 can swap.

## 11. Decisions proposed

1. **Tably never computes taxes or net pay** and never stores SSNs, bank accounts, W-4s or I-9s (§2).
2. **The provider's numbers are the posted ones**; Tably's gross is an estimate and a check.
3. **Overtime rules are data**, a small shipped set; unmodelled states fall back to federal weekly overtime with a
   warning shown on the timesheet and the pay run.
4. **Clock events are insert-only facts**; corrections are changes with a reason and a manager, kept forever.
5. **A shift belongs to the trading day it started**, so labour and sales reports line up.
6. **Pay periods lock their timesheets when approved**, and a pay run posts on its pay date, which must be in an open
   month (phase 5 locks apply).

## 12. Not in this phase

Tax calculation and filings, direct deposit, benefits administration, staff self-onboarding and document storage,
tip pooling (still open from phase 5), scheduling by AI, availability matching across locations, geofenced clock-in,
biometric clock-in, union rules, contractors (1099), multi-state employees working in two states in one week.

## 13. Questions and the answers (2026-12-22)

1. **Payroll provider?** **Gusto first, by file**, behind `PayrollExport` / `PayrollResults` so others can be added.
   Gusto's help centre does not publish the hours file's columns: it offers a CSV template to download from the
   payroll screen of a Gusto account, and its Smart Import matches columns itself
   ([Run payroll with CSV upload](https://support.gusto.com/article/999914471000000/Run-payroll-with-CSV-upload),
   [Smart Import](https://support.gusto.com/article/999914471000000/run-payroll-with-smart-import)). So slice 7 starts
   by getting that template from a real Gusto account (the owner's or a demo company), and the export matches it
   column for column, with a test against the saved template.
2. **File or API?** Files first; an API later behind the same interface.
3. **Overtime rules?** **The federal rule first**: over 40 hours in the location's work week at 1.5×. The rule is a
   **per-location setting** (`labour_settings.overtime_rule`, a closed list in `@tably/domain` with `weekly40` the only
   value at first), and `splitOvertime` takes daily thresholds as data, so daily overtime (California's 8 / 12 hours,
   seventh day) is a new rule value, not a redesign. Each location records its **US state**; HQ shows a warning on the
   location's labour settings, the staff pages and later the timesheets when the state has overtime rules Tably has not
   built (`STATES_WITH_OWN_OVERTIME`: Alaska, California, Colorado and Nevada have daily overtime), and when no state is set.
   Other state pay rules Tably does not calculate get the same kind of warning (`STATES_WITH_OTHER_PAY_RULES`): New York's
   **spread of hours** (12 NYCRR 146-1.6: a workday spanning more than 10 hours, breaks included, earns one extra hour at the
   minimum wage, [NY DOL FAQ](https://dol.ny.gov/hospitality-wage-order-faq)); the payroll provider applies it.
4. **Statutory sick leave?** The provider keeps it where it offers it; Tably shows imported balances and keeps its own
   only for policies the owner defines.
5. **Where may staff clock in?** Only on the location's own terminals; no phone clock-in this phase.
6. **Must clock-in match the rota?** No: warn on early, late and unscheduled; managers may require approval for
   unscheduled shifts per location.
7. **Breaks?** Clocked, with an optional automatic unpaid break per location shown as automatic; missed meal breaks
   flagged, any premium left to the provider.
8. **Rounding?** None by default; nearest 5 / 6 / 15 minutes only as an explicit choice, rounding both ways.
9. **Salaried staff?** Recorded (yearly rate, exempt, no clock-in) so labour cost is complete; paid by the provider.
10. **Tips?** Card tips go through payroll by default (closing 2200 in the pay run); cash tips paid from the drawer stay as
    in phase 5 and are reported for tax.
11. **Labour % forecast?** The same week last year, else the average of the last four weeks, from the sales rollups.
12. **Who sees pay rates?** `payroll:run` and owners only; rota planners see labour cost totals.
