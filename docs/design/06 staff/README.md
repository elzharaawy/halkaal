# Tably staff and payroll designs (phase 6, slice 0)

Boards for the screens in `docs/phase-6-plan.md`, drawn in the same style as the inventory and finance boards (same
tokens, HQ sidebar and top bar, the terminal's tablet shell). There was no HR image before these. Money is US dollars;
pay rates are shown only to owners and payroll admins; Tably never shows or stores Social Security numbers, bank details
or tax forms. Overtime follows the federal rule (over 40 hours in a work week); a location in a state with its own
rules shows a warning (`labour-settings`).

## Contents

- `screens/` one PNG per board at 2x
- `source/` the static HTML of each board (open in a browser). Generated, not hand-edited.
- `tools/` the generator: `lib.mjs` (re-exports the finance boards' pieces and adds a few icons, staff initials and rota
  blocks), `boards.mjs` (the boards), `render.mjs` (writes `source/` and `screens/`). Change a board in `boards.mjs`, then
  run `node "docs/design/06 staff/tools/render.mjs"` (needs `pnpm --filter @tably/hq exec playwright install chromium` once).

## Boards

| PNG | Screen | Slice |
|---|---|---|
| staff-list | Staff: job roles, location, pay, type, start date, sign-in | 1 |
| staff-profile | A person's job roles and pay rates, rate history, employment and payroll id | 1 |
| labour-settings | A location's labour rules: state, work week, overtime rule, rounding, breaks, minimum wage; the state warning | 1 |
| terminal-clock | Terminal after PIN sign-in: clock in as a job role, my week | 2 |
| timesheets | Hours, overtime, gross estimate and tips per person; an edit waiting for approval | 4 |
| rota-week | The week by person and day, open shifts, leave, labour cost and % of forecast sales | 5 |
| leave | Requests to approve, balances, Request leave dialog | 6 |
| pay-run | Pay run steps, Gusto's numbers against Tably's estimate, the posting | 7 |
| labour-report | Labour cost, hours and overtime by job role against net sales | 8 |
