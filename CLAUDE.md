# Hospital Shift Management System - Project Context

## Overview

This is a **Hospital Shift Management System** - a full-stack application for managing hospital employee shift scheduling, capabilities, and workstation assignments. The system consists of a Rust backend with a PostgreSQL database, an Angular frontend, and a Python-based optimization service.

## Architecture

### Backend (Rust)
- **Framework**: Axum 0.7 (async web framework)
- **ORM**: Diesel 2.1 with PostgreSQL
- **Architecture Pattern**: Hexagonal/Clean Architecture with domain services
- **Message Broker**: NATS (async-nats) for async task processing
- **API Style**: RESTful API with OpenAPI 3.0 specification

### Frontend (Angular)
- **Framework**: Angular 21 with TypeScript
- **Design system**: [`Design.md`](Design.md) — **mandatory** (Cloudscape Design System), see *Design system* below
- **UI Library**: Tailwind CSS 4 (TailAdmin base) themed to Design.md in `ui/src/styles.css`
- **Charts**: ApexCharts
- **Calendar**: FullCalendar
- **UI Components**: Angular Material

### Optimizer Service (Python)
- **Language**: Python 3.11+
- **Solver**: Google OR-Tools CP-SAT solver
- **Framework**: Flask for REST API
- **Message Broker**: NATS JetStream subscriber
- **Package Manager**: uv (modern Python package manager)

## Design system (mandatory)

[`Design.md`](Design.md) is the design source of truth for every screen. It is the
**Cloudscape Design System** (cloudscape.design): its Foundation (colours,
typography, spacing, density, motion, modes), Components and Patterns, applied here as
tokens and rules (Cloudscape is React; this app is Angular, so no component library is
imported). Any UI change — a new page, a component, a tweak — follows it; where existing
code and Design.md disagree, Design.md wins and the code is fixed. A review rejects UI
that breaks these rules; `npm run lint:design` enforces the mechanical ones.

**Where the tokens live.** `ui/src/styles.css` (`@theme`, the `:root.dark` block and the
unlayered rules at its end) maps Cloudscape's design tokens onto the utilities pages
already use. Use utilities, never raw hex in templates or component CSS:

| Design.md | Utility |
|---|---|
| accent `#006ce0` (dark `#42b4ff`), hover `#002b66` | `brand-500` / `brand-700` (`brand-600` #004a9e; also `primary`, `primary-deep`) |
| page / container / header | `bg-white`; shaded surface `bg-chrome` (= `gray-50`), fill `bg-band` (= `gray-100`), tint `bg-band-blue` (= `brand-50`) |
| text: heading and body `#0f141a` → secondary `#424650` → meta `#656871` | `text-gray-900` → `text-gray-700` → `text-gray-500` |
| divider `#c6c6cd` / control border `#8c8c94` | `border-gray-200` / `border-gray-300` |
| status | `success-*`, `error-*`, `warning-*`; info is `brand-*` |
| radius | `rounded-sm` 4px (badges), `rounded-lg` 8px (inputs, items, tokens), `rounded-xl` 12px (alerts, flashbars), `rounded-2xl` 16px (containers, cards), `rounded-[20px]` buttons |
| type styles | `type-page-title` 24/30, `type-container-title` 20/24, `type-card-title` 18/22, `type-label`, `type-body` 14/20, `type-caption` 12/16 |
| overlay elevation | `shadow-overlay` |

**Rules — every one of them, on every screen:**
1. **One acting colour.** `brand-500` only for what acts: primary and normal buttons,
   links, the active tab / nav row / toggle, selection, focus. Success, warning and error
   colours only for status. Shift colours and chart series are data.
2. **White and neutral grey.** Page and containers white (the toolbar layout's page a
   light grey `gray-50`); structure from 1px borders and fills.
3. **Text ladder.** Headings and body `gray-900`, secondary `gray-700`, descriptions and
   captions `gray-500`. Nothing under 12px. Sentence case.
4. **Shadows only for what overlaps** (dropdown, popover, modal, sticky header/column):
   `shadow-overlay`. Containers, cards, tables and buttons are flat; every other
   `shadow-*` utility resolves to none. Inset indicators (`shadow-[inset…]`) are fine.
5. **Corners** as in the radius row above. No pills: text never gets `rounded-full`
   (circles only for avatars, dots and switch knobs).
6. **Type.** Open Sans only (`font-mono` is the code font). Weights 400 body, 700
   headings, buttons and emphasis (`font-medium`/`font-semibold` = 700). No
   letter-spacing: no `tracking-*` classes.
7. **Buttons.** `app-button`: 32px, bold 14px, 20px radius. Primary: blue fill, white
   text, one per page or container. Normal (`outline`): white, 2px blue border, blue
   label. Disabled: grey fill and text. Hand-rolled buttons use the same recipe.
8. **Forms.** Labels bold 14px above the control; description and error in 12px; inputs
   32px high, 8px radius, `gray-300` border, a 2px accent outline on focus, error border
   when invalid. Patterns: single-page create with a sticky Save/Cancel footer,
   confirm before deleting, unsaved-changes modal.
9. **Chrome.** Top navigation: 56px bar that follows the theme (`.top-nav`: white with a
   divider in light, `#0f141a` with inverse text in dark), outlined controls. Side navigation on white, sentence-case section headings,
   active row marked by `brand-500` bold text and a 3px inset bar (`menu-item-active`).
10. **Tables.** The `table-*` utilities: bold header on white, 1px dividers, 16px cells.
11. **Dialogs.** 12px panel with a border and `shadow-overlay`, focus trapped
    (`FocusTrapDirective`).
12. **Density and modes.** Comfortable by default; both light and dark are styled (the
    dark theme maps the same utility names onto Cloudscape's dark neutrals).
13. **Accessible.** Text at 4.5:1 or more in both themes; `ui/src/app/a11y.spec.ts`
    (axe, contrast included) must stay green, and a new page is added to it.

## Project Structure

```
backend/
├── src/
│   ├── main.rs              # Application entry point with CLI
│   ├── lib.rs               # Library exports
│   ├── server.rs            # HTTP server setup and routing
│   ├── config.rs            # Configuration management (Figment)
│   ├── database.rs          # Database connection pool
│   ├── broker.rs            # NATS message broker integration
│   ├── errors.rs            # Error types and handling
│   ├── schema.rs            # Diesel generated schema
│   ├── models/              # Data models and DTOs
│   │   ├── employee.rs      # Employee entity
│   │   ├── shift.rs         # Shift definitions
│   │   ├── capability.rs    # Worker capabilities/skills
│   │   ├── workstation.rs   # Workstation definitions
│   │   ├── unavailability.rs # Employee unavailability
│   │   ├── employee_shift_assignment.rs # Fixed shift assignments
│   │   ├── confirmed_shift_plan.rs # Confirmed monthly plans
│   │   └── optimized_shift_result.rs # Optimizer results
│   ├── repository/          # Data access layer
│   │   ├── domain.rs        # Repository traits
│   │   ├── employeerepository.rs
│   │   ├── shiftrepository.rs
│   │   └── ...
│   └── services/            # Business logic layer
│       ├── employee.rs
│       ├── shift.rs
│       ├── capability.rs
│       ├── workstation.rs
│       ├── optimizer.rs     # Shift optimization service
│       └── ...
├── migrations/              # Diesel database migrations
├── api/
│   └── openapi.yaml         # OpenAPI 3.0 specification
├── planner/                 # Python optimizer service
│   ├── shift_planner/       # Main package
│   │   ├── __init__.py     # Package init & version
│   │   ├── __main__.py     # python -m shift_planner support
│   │   ├── cli.py          # CLI entry point (Click commands)
│   │   ├── models.py       # Pydantic data models & validation
│   │   ├── optimizer.py    # CP-SAT solver logic
│   │   ├── server.py       # Flask REST API
│   │   └── nats_handler.py # NATS JetStream subscriber
│   ├── input.json          # Example input
│   ├── input_shift.json    # Example input (shift-based)
│   ├── output.json         # Generated output
│   ├── pyproject.toml      # Project config & dependencies
│   ├── Makefile            # Common commands
│   └── README.md           # Optimizer documentation
├── ui/                      # Angular frontend
│   └── src/app/
│       ├── pages/
│       │   ├── dashboard/   # roster-overview/ (the page at /), overview/ (/dashboard), my-shifts/
│       │   ├── planner/     # Scheduling components
│       │   │   ├── kalender/        # Schedule page: shell + toolbar · grid · cell · dialogs;
│       │   │   │                    # state in schedule.store.ts, edits in schedule-editor/-swap/-writes
│       │   │   ├── day-view/        # Hourly Gantt of one day — the Schedule page's Day view
│       │   │   ├── scheduler/       # Optimizer, in tabs: Calculate · Proposal · Check & fix · Compare · Runs
│       │   │   │                    # (one component per tab; shared state in scheduler.store.ts)
│       │   │   ├── leave/           # Leave requests; planners: queue · year overview · blackouts & limits
│       │   │   ├── open-shifts/     # Open shifts: volunteer / offer, assign, gaps
│       │   │   ├── scenarios/       # What-if scenarios (planners), compared on the scheduler's Compare tab
│       │   │   └── employee-calendar/
│       │   ├── reports/
│       │   │   ├── ontology/        # Week clock (`/ontology`): when the roster runs thin, and backup depth; read-only
│       │   │   ├── analytics/       # ECharts report: coverage, hours, absences, changes, audit, runs; read-only
│       │   │   └── forecast/        # Capacity forecast: available vs required hours per month (planners)
│       │   └── configuration/  # Admin settings
│       │       ├── shifts/
│       │       ├── workstations/
│       │       ├── capabilities/
│       │       ├── notifications/   # The caller's own e-mail choices and calendar link
│       │       ├── staffing-rules/  # Skill-mix and pairing rules (planners)
│       │       ├── audit-log/       # Who changed what, with a diff per entry
│       │       ├── setup/           # First-run setup guide (admins), sample data
│       │       ├── features/        # Feature toggles: switch optional modules off (admins)
│       │       └── users/           # Organization users & role assignment
│       │   # Add/edit forms are pages of their own (`<list>/new`, `<list>/:id/edit`):
│       │   # `*-form.component.ts` next to each list, on `shared/components/form/form-page`
│       │   # with `unsavedChangesGuard` and `writerGuard`/`adminGuard` (shared/guards)
│       └── shared/
│           ├── services/    # HTTP services for API calls
│           └── components/  # Reusable UI components
├── e2e/                     # Robot Framework UI tests (see e2e/README.md)
│   ├── config/config.yaml   # Target URL, browser settings, accounts
│   ├── resources/           # Keywords + page objects (tests hold no selectors)
│   └── tests/overview/      # Overview page suites
└── deploy/                  # Docker deployment files
```

## Core Domain Concepts

### Employees
- Hospital staff with personal information
- Have associated capabilities (skills/qualifications)
- Can have unavailability periods
- Contracted weekly working hours — their own, or the tenant default
  (`default_weekly_working_hours` in planner settings, 40 h). Prorated to any
  period as × days ÷ 7. Recorded absences and approved leave count as worked: each
  Monday to Friday lowers the target by a fifth of the week (`absence_days`;
  `domain.rs::period_target_hours`). Hours are net of breaks

### Shifts
- Defined work periods (e.g., Early, Late, Night shift)
- Have start/end times for each weekday
- Color-coded for visualization
- Employee limits per shift per weekday
- A **duty type** (`shifts.duty_type`): `regular`, `standby` (on-site standby,
  Bereitschaftsdienst — working time, up to 24 h a day under `arbzg_de`) or
  `on_call` (on call from home, Rufbereitschaft — rest time: no hours, no rest
  around it, no night recovery). What each means lives in `legal.py` (planner +
  agent copy). Personal limit `max_on_call_per_month`. Planners record the
  minutes actually called in afterwards (`/call-ins`, the Schedule cell menu);
  those count as work in the next plans' legal hour windows
  (`history[].called_in_minutes`). The Schedule page marks on-call/standby cells;
  the Fairness page counts on-call duties apart

### Capabilities
- Skills or qualifications required for workstations
- Examples: "Intensive Care", "Emergency Room", "Surgery"
- Assigned to employees and required by workstations
- One an employee holds may lapse: `employee_capabilities.valid_until`, its last
  valid day (`PUT /employees/{id}/capabilities/{capability_id}`). A lapse before
  a planning period drops it from the employee's `skills`; one inside it goes to
  the solver as `skill_expiry`, and the solver, the plan check
  (`capability_expired`), repair, replacement and open shifts stop counting it
  after that day. Planners see what lapses within 60 days above the Employees list
  (`/capability-expiries`)

### Workstations
- Hospital units/departments
- Have required capabilities
- Active shifts assigned per workstation
- Optionally a **demand curve** per weekday: headcount per hour
  (`/workstations/{id}/demand`, on the workstation's form). On a weekday with a
  curve it replaces the per-shift minimum there: the solver covers every hour,
  keeps surplus low and names uncovered hours in `message`. The Day view shows
  demand against who is planned

### Shift Assignments
- Fixed assignments: an employee works this shift on this day — or, with
  `shift_id` null, has this day off
- Written by **rotation patterns** (`/rotation-patterns`, the Rotations page:
  a named cycle of shifts and days off, applied to people with a stagger) or
  one at a time / by import
- The optimizer receives them as `employees[].fixed_shifts` and keeps them
  ahead of every other goal (not hard: one a rule forbids is reported in
  `message`, never makes the plan infeasible) — unless the planner setting
  `keep_fixed_assignments` is off, in which case it ignores them

### Confirmed Shift Plans
- Monthly confirmed schedules per employee
- Store the final approved shift assignments

### Roster lifecycle
- Each calendar month of a tenant's confirmed roster is `draft` → `published`
  → `locked` (`roster_months`; no row = draft). Planners publish; a published
  month locks itself once its last day has passed. `shift-admin` alone
  unpublishes or unlocks (with a reason), and locks a reopened month again
- `shift-viewer` sees confirmed entries of published and locked months only
- Every roster write — manual edit, *Take as Plan*, absence, swap approval,
  replacement — goes through `repository::rostertracking::guarded`, which asks
  `services::roster_guard`: locked → admin with a reason; published day inside
  the freeze window (`freeze_days`, 7) → a reason; published or locked → each
  changed employee-day becomes a **change notice** (`roster_change_notices`) in
  the same transaction. The reason is the `X-Change-Reason` header
  (URL-encoded); without one the answer is 428 `reason_required`
- `X-Change-Source` (`replacement` | `undo`) marks a write's change notices; any
  other source is set by the server. Every confirmed-entry write is audited
  (`roster_entry.create` / `update` / `delete`, or `roster_entry.undo`)
- Deleting a shift, employee or workstation is refused (409) while a published
  or locked month's roster uses it; draft entries go with it (a workstation's
  are detached) via `rostertracking::release_roster_entries`, in the delete's
  transaction. The foreign keys are `RESTRICT`, so nothing cascades
- A draft month is *due* `publish_lead_days` (28) before it starts — a
  warning, nothing is blocked

### Automatic planning
- A planner setting, off by default (`auto_plan_*` on `planner_settings`): every N
  weeks on a weekday at a time, from a start date, planning 2/4/6/8/12 weeks or
  1/2/3 months ahead. `services/auto_plan.rs` ticks every 60 s over all tenants,
  claims a run day with one conditional `UPDATE` (restart- and multi-instance-safe)
  and starts a normal plan run with source `auto`
- The range starts at the first day after the run day without a confirmed shift and
  stops before the next planned day, so it fills gaps and leaves planned days alone. The finished plan becomes the roster **only if clean**: solver status
  optimal/feasible with an empty `message`, every month it touches `draft`, nobody
  planned on a recorded sick/day-off/holiday/unknown absence, no closed workstation.
  Otherwise it stays a proposal and the settings page says why. It writes through
  `apply_automated_plan` (replaces only `automated` entries, never a person's),
  never publishes and never notifies. Audit actor `auto-planner`
- Restart- and crash-safe: the claim is in the database, so a restart on the run day starts nothing again (several instances at once: one wins). A crash between claim and start leaves `running`; the tick fails it after 3 h (`fail_stale_auto_plan_runs`) and the next run day is unaffected. Each tick runs through `guarded_tick`, so a panic in one is logged and the next minute still ticks
- A plan result is stored for the tenant of its task (`find_planning_task`), not
  the server's default tenant

### Steering a calculation
- While a run solves, the planner reports phase, seats short and time on NATS
  `scheduling.progress` (kept in memory, `AppState.plan_progress`); the scheduler
  shows it with **Use current plan** (`/planner/plan/{id}/stop`: keeps the best plan
  so far) and **Cancel calculation** (`/cancel`: task `cancelled`, a late result is
  ignored). Commands go out on `scheduling.control`
- The planner pulls one job at a time and keeps it alive while solving; the backend
  stores a result once, however often it arrives
- **Several proposals**: `proposals` (1–3) on a plan request → balanced, most wishes,
  fairest. Same coverage, shared time limit; each is a result of its own, linked by
  `proposal_group`, the balanced one is the latest. The scheduler opens them on
  Compare
- An infeasible result names what cannot all hold in `conflicts` (locks, hard minimums,
  demand curves, hard skill-mix and pairing rules); the Proposal tab lists them with a
  link to the setting

### Plan-quality KPIs
- The solver puts `kpis` in every result it solves (`optimizer._kpis`): seat
  coverage %, wishes met %, soft rule / personal-limit breaks, fixed assignments
  not kept, fairness spread (max − min of nights, weekend days, shifts) and
  solver seconds. Stored with the result; `/analysis/planning-runs` returns them
  per run. Shown on the scheduler's Runs tab and as a trend + columns on the
  Analytics Runs tab (up to a year)

### Float / pool staff
- In an employee's personal limits: `home_workstation_id`, `is_pool`,
  `max_lent_per_month`. Working on another workstation is a **lent-out day**: the
  solver pays `home_workstation_weight` (300; 0 = off) per day, after coverage
  (soft, never leaves a slot short); the monthly cap follows
  `personal_limits_mode`. Pool staff have neither home nor cap (cleared on save)
- `/analysis/fairness` reports `lent_days` and `home_workstation_id`; the Fairness
  page has a *Lent out* column. `kpis.lent_days` counts them per plan

### My shifts and the installable app
- `/my-shifts` (`pages/dashboard/my-shifts/`): the phone-first page for staff — next
  shifts (confirmed roster, six weeks), open shifts they may take (volunteer in
  place), unread change notices (acknowledge), leave and swap counts, link to the
  calendar feed. 360 px wide, 44 px+ touch targets, no horizontal scroll
- `ui/public/sw.js` (registered in `main.ts`, not on localhost) makes the UI
  installable (with `site.webmanifest`, which opens `/my-shifts`) and keeps a short
  allow-list of read-only API answers (`/self`, shifts, workstations, own roster,
  change notices) for offline reading; the sign-out menu clears them

### Weekly roster (the page at `/`)
- `pages/dashboard/roster-overview/`: the default page, next to the Dashboard
  (`/dashboard`) in the Overview menu. A tree — workstation → shift → people — over a
  day, week, two weeks or month, with staffing per day, open slots, figures and
  filters; `roster-tree.ts` holds the logic (pure, tested)
- Staffing follows the rule of `/open-shifts/gaps`: a workstation's `min_employees` for
  each shift it runs that day, none while closed. Viewers see published months only, so
  they get no minimums and no gaps
- Planners assign an open slot in place: `GET /open-shifts/candidates` says who may take
  it (the open-shift check, nothing is offered or mailed), the write is a normal roster
  write with undo. A slot already offered links to the Open shifts page instead
- Names lead to the existing detail views, taking the period and filters along:
  workstation and shift → Schedule in that lens
  (`/kalender?group=workstation|shift&week=&workstations=&shifts=&capabilities=`, ids
  comma-separated), person → `/employee-calendar?employeeId=&month=`. The page keeps its own
  period and filters in the address, so Back returns to the same view

### Week clock
- Reports › Week clock (`/ontology`, feature key `ontology`; planners and admins), in
  `pages/reports/ontology/`: one turn is a week, one ring per workstation, red where fewer
  people are planned than required; below it the backup depth, everyone qualified for a
  workstation against how many people its week takes. `week-clock.ts` holds the logic
  (pure, tested), SVG drawn by the template, no chart library
- Staffing follows the rule of `/open-shifts/gaps`, a demand curve replacing it on its
  weekday; on call from home is not presence. A gap leads to the Schedule in the
  workstation lens. More than 8 workstations are paged, thinnest first

### Printable roster
- The Schedule page's *Print* button (week/month, A4 or A3) builds
  `kalender/print-roster.ts`: one landscape page per workstation, employee rows ×
  day columns, shift codes + a legend, hatch for absences and grey weekends (no
  colour needed), month status and print date in the footer. Printed from a hidden
  iframe; the browser's dialog saves a PDF. It prints what the grid shows, so a
  `shift-viewer` gets published and locked months only

### Long-term fairness
- A planner setting, `fairness_horizon_months` (6; 0 = off) and `fairness_weight`
  (2000): `services/fairness_history.rs` counts nights, weekend days, holiday
  shifts and on-call duties per employee over that many months of confirmed
  roster before the period and sends them as `employees[].fairness_balance`; the
  solver balances each count per contract hour *including* them
- Holiday rotation: whoever worked Christmas (24–26 Dec) or New Year (31 Dec –
  1 Jan) last year gets this year's days as preferred days off
- The Fairness page shows holiday shifts and on-call duties, over up to 12 months

### What-if scenarios and capacity forecast
- `POST /planner/scenarios`: the real planning input with overrides (extra
  absences, closed workstations, hypothetical hires, a different minimum —
  `services::scenario::apply`), solved as a normal run with source `scenario`.
  Its result is never the latest proposal, is listed only with
  `?scenarios=true`, and Take as Plan refuses it (409). The Scenarios page runs
  them; the scheduler's Compare tab compares them with real proposals
- `GET /analysis/capacity-forecast`: per month, contracted hours minus recorded
  absences against what the workstations need (minimum per shift or demand
  curve), in total and per capability — the Capacity forecast page

### Labor law
- A planner setting (`labor_law_profile`), not a per-ward rule: `arbzg_de`
  makes ArbZG/JArbSchG/MuSchG hard for the solver and the repair; a planner's
  note cannot switch it off for one run
- Protected-group data (`date_of_birth`, `maternity_protection`) sits in an
  employee's personal limits; `shift-viewer` never reads it, audit entries say
  only "changed", and findings name the law, never the reason
- Take as Plan asks before taking a proposal with legal findings

### Shift Wishes
- An employee's request for a specific shift on a specific date
- A soft reward for the optimizer (`wish_weight`), never a guarantee
- Employees with the `shift-viewer` role enter their own; planners and admins
  enter anyone's
- Whether a wish may be placed at all, and for which dates, is the **wish
  window** (`wish_settings`, one row per tenant): `enabled` / `disabled` /
  `date_range` with `window_start`/`window_end`
- The window binds **every** role, `shift-admin` included — it is a lock, not a
  self-service policy. Only `shift-admin` may change it

### Leave requests
- An employee asks for a date range off (`/leave-requests`, the Leave page); a
  planner or admin approves, rejects or — for approved leave — revokes it.
  Planners cannot request, they decide
- Approving writes one hard unavailability per day plus its roster mirror
  (`absence_type: unavailable`) in one guarded transaction: a day that already
  has a whole-day unavailability is left alone, a day marked sick keeps its entry,
  a planned shift or free day makes way. It is a normal roster write (freeze
  window → reason, locked → admin, change notice). `leave_request_days` remembers
  which absences an approval created, so a revoke removes exactly those
- A **blackout period** refuses a request; a per-capability **limit** (at most N
  people with the capability away on one day) only warns the employee and whoever
  decides, never blocks
- Pending leave reaches the optimizer as `preferred_off` (soft); approved leave
  is a hard absence

### Open shifts
- A slot nobody is planned on, offered by a planner (`/open-shifts`, the Open
  shifts page; `/open-shifts/gaps` lists slots below a ward's minimum). Employees
  who may take it volunteer, a planner assigns one — which writes the roster
  under the roster guard
- Who may take a slot is one function, `services::open_shift::ineligible_reasons`:
  not working or absent that day, no hard unavailability, shift available to them,
  the ward's capabilities (or a higher level of the same skill group), minimum rest
  to the neighbouring days. A failing employee is told every reason; a planner
  cannot assign them either. Labor law and personal limits are left to the plan
  check

### Notifications
- E-mail, off unless `smtp.host` is set (nothing is queued then). Events write to
  `notification_outbox`; `services/notifier.rs` delivers them with retries (2, 4,
  8, 16 min, then `failed`), so a mail problem never fails the action behind it
- Events: `roster_published`, `shift_changed` (a sweep of `roster_change_notices`
  every 30 s, one mail per employee; older than a day is never mailed),
  `swap_update`, `leave_update`, `open_shift_offered`. Employees switch the
  channel or single events off (`/notification-preferences`); all on by default
- Mails never carry a legal-rule reason or protected-group data

### Standing availability
- Per employee, `/employees/{id}/availability-rules` (on the employee's page;
  planners keep them, an employee reads their own): `only_shifts`, `not_shifts`,
  `only_weekdays`, `not_weekdays` (0 = Monday), `hard` or `soft`, optionally
  between two dates
- `services::availability::expand` turns them over a planning period into what
  the solver and agent already read: hard weekday rules → whole-day
  `unavailability`, hard shift rules → `blocked_shifts` (`{date, shift_id}`, the
  one new input field), soft ones → `preferred_off`. Open shifts ask
  `availability::hard_block`

### Calendar feed
- Each employee can make a personal iCal link (`/calendar-feed`, on the
  Notifications page) and subscribe to it on their phone. The feed,
  `GET /api/v1/calendar-feeds/<token>.ics`, sits outside the auth middleware (and
  has its own gateway route): calendar apps cannot sign in, the token is the key
- Only the token's SHA-256 is stored, so the link is shown once; a new one
  revokes the old. The feed holds the employee's confirmed shifts in published and
  locked months only (a month back, a year ahead), never draft months or absences

### Skill-mix and pairing rules
- The ward's rules of who has to — or may not — work alongside whom
  (`/skill-mix-rules`, `/pairing-rules`, the Staffing rules page; planners and
  admins only). Sent with every planning input as `skill_mix_rules` /
  `pairing_rules`, capabilities by name
- Skill mix, per slot (day + shift, at one workstation or summed over all):
  `at_least` N holding a capability (or a higher level of its group) or a skill
  group from a level; `at_most` N holding a capability. An empty slot breaks no
  minimum. Pairing: `mentor` (trainee only where the mentor is), `together`
  (same shift when both work), `apart` (never the same shift)
- Each rule is `hard` or `soft`. Soft breaches sit in the solver's tier with the
  soft personal limits — broken only for coverage — and are named in `message`
- What a rule means lives in `planner/shift_planner/skill_mix.py`, copied
  byte-for-byte to `agent/shift_agent/agent/skill_mix.py` (a test fails on
  drift): the plan check reports breaches (`skill_mix`, `pairing`; hard = error,
  soft = warning); repair, replacement and the swap check refuse a placement that
  breaks a hard pairing or at-most rule

### Saved views
- Named filter sets per user and page (`/saved-views`, the Schedule page's Views
  menu): `filters` is the page's JSON (`view`, `group`, `wishesOnly`,
  `workstations`, `shifts`, `capabilities`, `employees`), kept on the server per Keycloak
  subject so they follow the user across devices
- Per user and page a default view (what the page opens with) and the last-used
  one (`/saved-views/preferences`); a link naming a view, month or day wins over it
- Planners and admins may share a view with the tenant; only its owner — or an
  admin — changes or deletes a shared view

### First-run setup
- `/setup-status`: shifts (with times) → capabilities → workstations → employees →
  planner settings (saved once) → first plan (a run or a confirmed entry)
- Admins see a banner on the overview while it is incomplete, can hide it, and
  reopen the guide (`/setup`) from the user menu. `POST /setup/sample-data`
  (admin) fills an **empty** organization only; 409 otherwise

### Undo, loading and empty states
- Single edits apply at once, no confirm dialog: the page hands the inverse to
  `shared/services/undo.service.ts`, `app-undo-toast` (in the layout) offers
  "… · Undo" for 6 s, and Ctrl+Z / ⌘Z walks back the last 10. An undo is a normal
  write with `X-Change-Source: undo` (reason prompt, change notice and audit as
  any write). Only destructive bulk actions confirm (clear a period, Take as Plan)
- Lists, calendars and reports show `app-skeleton` while loading,
  `app-empty-state` (with the next step as its action) when empty and
  `app-load-error` (Retry) when the load failed — `shared/components/ui/`

### Keyboard editing of the Schedule grid
- `kalender/schedule-keyboard.service.ts` (pure helpers in `schedule-keys.ts`): arrow
  keys move the cell cursor (Shift extends a range, Ctrl jumps to the edge), a typed
  shift code (`short_name`) assigns that shift to the cell or range, Del/Backspace
  clears, `-` sets a plain day off, Ctrl/⌘+C and +V copy a cell, range or week to
  other people or weeks, `?` lists the shortcuts. The table is a `role="grid"` with
  one tab stop; a live region reads out what a key did. Planners only edit
  (viewers move and copy); an absence other than a day off is never overwritten.
  A range edit is one write batch and one undo entry (`ScheduleEditor.setMany`)

### Findings in place on the Proposal tab
- After a check, the employee view flags every employee-day a finding is about
  (`findings[].cells`, from `validation.py`). Hovering or focusing the cell lists
  the findings (law and statute, never a protected-group reason); the options come
  from `POST /agent/plan/cell-fixes` (`repair.cell_fixes`: move to a colleague who
  may take it, move elsewhere, leave empty) and are applied as one undoable edit
  (`ProposalTabComponent.editMany`), after which the check runs again

### Changes against the published roster
- The scheduler's Proposal tab shows, for a period touching a published or locked
  month, a bar — people affected · employee-days changed · inside the freeze window —
  and marks each changed employee-day with the old entry struck through (employee
  view; "only affected people" filters the rows). `scheduler/plan-changes.ts` makes
  the same comparison as the backend's dry run (`count_period_changes`), so the counts
  match `changes`; the Take as Plan confirmation repeats them

### Command palette and accessibility
- Ctrl+K / ⌘K on every page (`shared/components/command-palette/`): people,
  workstations, shifts, capabilities, pages and role-filtered actions, and dates
  (`next Monday`, `24.12.`) that open the Schedule page on that day
- Dialogs trap and return focus (`shared/a11y/focus-trap.directive.ts`); axe-core
  checks key pages in both themes in `ui/src/app/a11y.spec.ts`

### Server text in the UI
- The server answers in English. `ui/src/app/shared/i18n/server-messages.de.ts` holds the
  German for every error message and open-shift reason, keyed by the Rust template;
  `serverTextInterceptor` translates error bodies, the `serverText` pipe the reasons
- `ui/scripts/server-messages-lint.mjs` (`npm run lint:messages`, part of `prebuild`) fails on a
  new server message without German, and on an audit action or item type without a name
  in `en.ts` / `de.ts`

### Feature toggles
- Optional modules can be switched off per tenant so the menu keeps to what is needed
  (`/feature-flags`, Configuration → Features; everyone reads, `shift-admin` writes,
  audited as `feature_settings.update`). Stored as `feature_settings.disabled_features`
  (no row = everything on). The catalogue is `FEATURES` in `services/features.rs`,
  mirrored by the UI's `shared/services/feature-catalogue.ts` (key → routes)
- Base functionality — overview, schedule, shifts, workstations, capabilities,
  employees, scheduler, planner settings, users, my shifts — is not in the catalogue
  and cannot be switched off. Switched off = hidden from the menu and the command
  palette, and the route guard (`featureGuard`, on the layout's children) sends the
  visitor to the overview. The data and the API stay; this is a UI switch
- A new optional page is added to the catalogue (both sides) and to `NAV_ITEMS`

### Users and roles
- A user is a **Keycloak** account, not a row in this database; a tenant is a
  Keycloak **organization**, and belonging to one is organization membership
- Three realm roles: `shift-admin`, `shift-planner`, `shift-viewer`. The planner area
  (`/planner/*`, reads included) is for planners and admins
- A token must carry `exp`, in the backend, the agent and the MCP server alike
- A delete of something that does not exist (in the tenant) answers 404 and writes no
  audit entry
- `shift-admin` alone may add users to their own organization and assign roles
  (`/users`, backed by the Keycloak Admin API — see `services/keycloak.rs`)
- A login is an employee by its **verified** e-mail or its username
  (`UserContext::identifiers`); an unverified address never counts, since users can
  edit their own. Accounts an admin creates here start with a verified address
- Shift roles are realm-wide, so an account that also belongs to another organization
  cannot be added and its roles cannot be changed here (409)
- An admin cannot take `shift-admin` off themselves or remove themselves from the
  organization — that would lock the last admin out

### Optimized Shift Results
- Results from the optimization algorithm
- Generated by external Python optimizer service
- A **proposal**, not a roster: editable on the scheduler page, checkable
  (`/agent/plan/validate`) and repairable (`/agent/plan/fix`) until someone
  presses *Take as Plan*

## API Endpoints

Base URL: `http://localhost:8080/api/v1`

### Main Resources
- `GET/POST /employees` - Employee management
- `GET/POST /shifts` - Shift definitions
- `GET/POST /capabilities` - Capability management
- `GET/POST /workstations` - Workstation management
- `GET /workstation-unavailabilities` - Every workstation's closure periods
  (per station: `/workstations/{id}/unavailabilities`; overlaps are refused)
- `GET/POST /unavailability` - Employee unavailability
- `GET/POST /shift-wishes` - Employee shift wishes
- `GET/PUT /wish-settings` - Shift-wish window (PUT: `shift-admin` only)
- `GET/PUT /feature-flags` - Optional modules switched off (PUT: `shift-admin` only)
- `GET/POST /shift-swaps` - Shift swap requests: a viewer offers their confirmed
  shift for a colleague's (`/accept` `/decline` by the colleague, `/cancel` by the
  requester, `/approve` `/reject` by planner/admin; `/pending-count` for the bell).
  Rule breaches are warnings from the agent's `/roster/swap-check`, never a refusal
- `GET/PUT /employees/{id}/personal-limits` - An employee's personal limits: max
  nights / weekends per month, no nights, preferred weekdays off (all: `GET
  /personal-limits`)
- `GET/POST /users` - Users of the caller's organization (`shift-admin` only)
- `PUT /users/{id}/roles` - Replace a user's shift roles (`shift-admin` only)
- `DELETE /users/{id}` - Remove a user from the organization (`shift-admin` only)
- `POST /planner/optimize` - Trigger shift optimization
- `POST /agent/plan/validate` - Check a proposed plan against the rules it was
  solved under (served by the agent, not the Rust backend — see `agent/`)
- `POST /agent/plan/fix` - Repair a proposed plan and save it: move whoever
  breaks a hard rule somewhere legal, fill what is short, and carry out the
  planner's own instruction where the rules allow. `strategy` is `repair`
  (local moves) or `resolve` (re-solve the period, keeping what was pinned).
  Also served by the agent — see `agent/shift_agent/agent/repair.py`
- `POST /agent/roster/replacements` - Short-notice replacement: who may take an
  absent person's shift in the confirmed roster, ranked (wish, preferred day off,
  hours below target, rest), and why everyone else may not. Read-only; the
  Schedule page's *Find replacement…* uses it. See
  `agent/shift_agent/agent/replacement.py`
- `GET /shift-assignments`, `POST /shift-assignments/clear` - Fixed shift
  assignments in a period (per employee: `/employees/{id}/shift-assignments`)
- `GET/POST /rotation-patterns`, `POST /rotation-patterns/{id}/apply` - Rotation
  patterns; apply writes fixed assignments (`dry_run` = preview)
- `GET/POST /leave-requests` - Leave requests (`/pending-count`; `/cancel` by the
  requester, `/approve` `/reject` `/revoke` by planner/admin); `GET/POST
  /leave-blackouts`, `GET/PUT /leave-limits` for the rules
- `GET/POST /open-shifts` - Open shifts (`/count`, `/gaps`, `/candidates`; `/volunteer`
  `/withdraw` by an employee, `/assign` `/close` by planner/admin)
- `PUT /employees/{id}/capabilities/{capability_id}` - `{valid_until}`: when a
  held capability lapses; `GET /capability-expiries?within_days=60` (planner/admin)
- `GET/POST /employees/{id}/availability-rules` (+ `DELETE …/{rule_id}`),
  `GET /availability-rules` - Standing availability
- `GET/POST/DELETE /calendar-feed` - The caller's iCal link (shown once);
  `GET /calendar-feeds/<token>.ics` - the feed itself, no sign-in
- `GET/POST /skill-mix-rules`, `GET/POST /pairing-rules` (+ `DELETE …/{id}`) -
  Staffing rules (planner/admin)
- `GET/PUT /notification-preferences` - The caller's e-mail choices;
  `GET /notification-outbox` (planner/admin) shows recent mails and how they went
- `GET/POST /confirmed-shift-plans` - Confirmed monthly plans (viewers: published
  and locked months only; writes follow the month status, see *Roster lifecycle*)
- `GET /roster-months` - Month statuses and publish deadlines;
  `POST /roster-months/{YYYY-MM}/publish` (planner), `/unpublish` `/unlock`
  (admin, reason), `/lock` (admin, ended months)
- `GET /roster-change-notices` - What changed in a published roster (viewers:
  their own), `/unread-count` for the bell, `POST …/acknowledge` (own only)
- `GET /analysis/*` - Analysis and summary endpoints (`/analysis/fairness`: per
  employee nights, weekends, hours vs target, wishes — the Fairness page)
  and the Analytics page's facts — `/analysis/roster-facts`, `/change-facts`,
  `/audit-activity`, `/planning-runs` (planners and admins, at most a year;
  aggregated in the browser)
- `GET /audit-logs` - Who changed what: filter by `actor` (any part, case-insensitive),
  `action`, `entity_type` + `entity_id` (one item's history) and date range. A
  delete's `changes` holds `{"name": …}` of what was deleted; creates and updates
  hold the new state, so the Audit log page diffs against the item's previous entry.
  Planners and admins only: it names absences and draft months a viewer may not see
- `GET /audit-logs/facets` - The actions, item types and actors on record
- `GET/POST /saved-views` (+ `PUT/DELETE …/{id}`), `PUT /saved-views/preferences` -
  The caller's saved views of a page (self-service; sharing: planners/admins)
- `GET /setup-status`, `POST /setup/sample-data` (admin, empty tenant only) -
  First-run checklist
- `GET /workstation-demand`, `GET/PUT /workstations/{id}/demand` - Staffing demand by hour
- `GET/PUT /call-ins`, `DELETE /call-ins/{employee_id}/{date}` - Call-ins on on-call duties
- `POST /planner/plan` (`proposals`: 1–3), `GET /planner/plan/{id}/status` (with `progress`),
  `POST /planner/plan/{id}/stop` and `/cancel` - Run, watch and end a calculation
- `POST /planner/scenarios` - What-if scenario run (result `source: scenario`, kept apart);
  `GET /planner/optimized-shifts?scenarios=true` lists them
- `GET /analysis/capacity-forecast?from=YYYY-MM&months=6` - Capacity forecast (planner/admin)
- `GET /info` - Version, commit and build date of the running backend (baked in
  by GitLab CI, overridable by the `build` config section; see `services/info.rs`)

## Development Commands

### Backend
```bash
make build        # Build the project
make serve        # Start the server (default: port 8080)
make db-up        # Start PostgreSQL and NATS
make db-down      # Stop PostgreSQL database
make test         # Run tests
make check        # Check code without building
```

### Frontend
```bash
cd ui && npm start    # Start Angular dev server
cd ui && npm run build # Build for production
```

### Optimizer Service (Python)
```bash
cd planner && make install     # Install dependencies with uv
cd planner && make schedule    # Run scheduler with default input
cd planner && make api         # Start REST API server (default: port 8888)
cd planner && make nats       # Start NATS JetStream subscriber
```

### End-to-End UI Tests (Robot Framework)
```bash
make e2e-install                                  # one-time: venv + browsers
make e2e                                          # run against http://localhost
make e2e ARGS="--include smoke"                   # a subset, by tag
cd e2e && make dryrun                             # resolve keywords, no browser
```
Needs a running stack (gateway, UI, backend, Keycloak). Locators are
`data-testid` attributes; see `e2e/README.md`.

### Full Development Setup
```bash
# 1. Start database
make db-up

# 2. Set environment variables
export DATABASE_URL=postgresql://shift_user:shift_password@localhost:5432/shift

# 3. Start backend
make serve

# 4. Start optimizer service (in another terminal)
cd planner && make api

# 5. Start frontend (in another terminal)
make ui-serve
```

## Database Configuration

Default connection settings:
- **Host**: localhost
- **Port**: 5432
- **Database**: shift
- **User**: shift_user
- **Password**: shift_password

Connection URL: `postgresql://shift_user:shift_password@localhost:5432/shift`

## Key Technologies

### Backend Dependencies
- `tokio` - Async runtime
- `axum` - Web framework
- `diesel` - ORM with PostgreSQL support
- `serde` / `serde_json` - Serialization
- `chrono` - Date/time handling
- `uuid` - UUID generation
- `async-nats` - NATS message broker
- `reqwest` - HTTP client for optimizer calls
- `clap` - CLI argument parsing
- `figment` - Configuration management

### Frontend Dependencies
- `@angular/core` 21 - Angular framework
- `@angular/material` - Material Design components
- `tailwindcss` 4 - Utility-first CSS
- `@fullcalendar/angular` - Calendar component
- `apexcharts` / `ng-apexcharts` - Charts
- `rxjs` - Reactive programming

### Optimizer Dependencies (Python)
- `ortools` - Google OR-Tools CP-SAT solver
- `pydantic` - Data validation and models
- `flask` - REST API framework
- `nats-py` - NATS JetStream client
- `click` - CLI framework

## External Services

### Python Optimizer Service
The system integrates with a Python-based optimization service for shift scheduling using constraint programming:

**Location**: `planner/` directory

**Features**:
- **Fixed assignments first** — `fixed_shifts` (rotations) are kept before
  coverage; any a rule forbids is listed in `message`
- **Stable re-planning** — over a published month the backend sends the
  confirmed roster as `published_roster`; right after coverage the solver
  minimises the employee-days it changes (ahead of balance, wishes, fatigue)
  and reports `changes_vs_published`. `change_weight: 0` switches it off
- **Coverage first** — minimum staffing is solved for before anything else;
  balance, wishes and fatigue are optimised afterwards without un-filling a slot.
  Slots still short are listed in the output `message` (tests: `planner/tests/`)
- **Skill-based assignment** — employees only assigned to workstations matching their skills
- **Shift availability** — employees can only work shifts they are available for
- **Unavailability** — respects employee date-specific unavailability
- **Night shift recovery** — employees get 2 days off after a block of nights (`max_consecutive_nights`, 1)
- **Workstation priority** — high-priority workstations are staffed first
- **Workload balancing** — penalizes uneven shift distribution across employees
- **Max 5 shifts/week** — prevents over-scheduling
- **Shift continuity** — rewards same shift on consecutive days

**Integration Modes**:
1. **HTTP REST API** (`planner/shift_planner/server.py`)
   - Endpoint: `POST /api/v1/optimize`
   - Default port: 8888
   - Receives JSON input, returns optimized schedule

2. **NATS JetStream Subscriber** (`planner/shift_planner/nats_handler.py`)
   - Listens for scheduling requests on NATS queue
   - Processes requests asynchronously
   - Responds via NATS reply subject
   - This is how the **backend** plans (`POST /planner/plan` → task id → poll)

The REST mode is what the **agent** uses: the MCP server's `optimizeSchedule`
tool posts to it and waits, which a queue cannot offer. In
`deploy/docker-compose.yml` that is the `planner-api` service (same image as
`planner`, `shift-planner api` instead of the NATS subscriber), reached through
`OPTIMIZER_URL`.

**Input Format** (see `planner/input.json`):
```json
{
  "planning_period": { "start_date": "2024-01-01", "end_date": "2024-01-14" },
  "shifts": [...],
  "workstations": [...],
  "employees": [...],
  "constraints": { ... }
}
```

**Output Format**:
```json
{
  "status": "optimal|feasible|infeasible",
  "objective_value": 12345,
  "schedule": [...],
  "employee_summary": [...]
}
```

**Configurable Constraints**:
- `night_shift_recovery_days`: int (default 2, 0=disabled)
- `max_consecutive_nights`: int (default 1, 1–7) — longest block of night shifts; the
  recovery days follow its last night. A planner setting
- `isolated_day_weight`, `backward_rotation_weight`, `split_weekend_weight`: int
  (default 0 = off) — soft costs of single days, of starting earlier than the day
  before, and of half weekends; counted in `kpis`. Planner settings
- `proposals`: int (default 1, 1–3) — plans to return (`alternatives`), per run
- `min_rest_hours`: float (default 11.0, 0=disabled)
- `max_consecutive_days`: int (default 6, 0=disabled)
- `max_working_days_per_week`: int (default 5, 0=disabled)
- `equality_weight`: int (default 50000)
- `priority_weights`: dict (default {"high":10000,"medium":1000,"low":100})
- `wish_weight`: int (default 20000, 0=disabled) — reward for fulfilling an employee shift wish
- `min_staffing_mode`: "soft" | "hard" (default "soft") — whether each shift's
  and workstation's `min_employees` is a penalised target or a requirement the
  solver may not break (hard can return `infeasible`)
- `keep_fixed_assignments`: bool (default true) — keep employees' `fixed_shifts`
  (rotations) ahead of every other goal, or plan as if there were none. A
  planner setting ("Keep rotations"); the agent's plan check follows it
- `personal_limits_mode`: "soft" | "hard" (default "hard") — employees'
  `max_nights_per_month` / `max_weekends_per_month` (per calendar month) are
  caps, or exceeded only to fill a slot that would stay short (named in
  `message`). `no_night_shifts` is always hard; `preferred_days_off` costs
  `preference_weight`. Set per employee on the Employees page
- `change_weight`: int (default 100000, 0=off) — > 0 keeps a `published_roster`:
  changed employee-days are minimised right after coverage. A planner setting
- `labor_law_profile`: "none" | "arbzg_de" (default "none") — a legal rule set
  the solver holds as hard rules, stricter-of with the settings above:
  ArbZG (10 h/day net of `break_minutes`, 48 h/week average over
  `labor_law_averaging_weeks` (24) incl. `history`, 11 h rest,
  `min_free_sundays_per_year` (15) free Sundays, a replacement rest day for a worked
  Sunday or weekday holiday), JArbSchG for
  employees under 18 (`date_of_birth`) and MuSchG for `maternity_protection`
  (no 20:00–06:00, Sundays or holidays). Rules live in
  `planner/shift_planner/legal.py`, copied byte-for-byte to
  `agent/shift_agent/agent/legal.py` (a test fails on drift). The plan check
  reports breaches in a separate `legal` section with the statute. A modelled
  subset of the law, not legal advice
- `fairness_weight`: int (default 2000, 0=off) — balance of nights, weekend days,
  holiday shifts and on-call duties per contract hour, including
  `employees[].fairness_balance` (the backend sends it when the planner setting
  `fairness_horizon_months` > 0)
- `on_call_hours_factor`: float (default 0.0) — share of an on-call span counted
  towards hours targets and the hour balance
- `demand_surplus_weight`: int (default 50) — cost per person-hour above a demand
  curve (surplus is also minimised in the first phase, after stability)
- `coverage_time_share`: float (default 0.5) — most of the time limit the coverage
  tiers may use. A tier that has a plan and has not improved it for a quarter of its
  budget (at least 2 s) stops and hands the rest on; `kpis.solver_seconds_coverage` /
  `solver_seconds_objective` show where the time went
- `solver_time_limit_seconds`: float (default 120.0)
- `solver_num_workers`: int (default 0 = one per CPU; never more than there are CPUs)

Alongside `constraints`, the input carries `locked_assignments` —
`{employee_id, date, shift_id, workstation_id}` rows the solver must keep. They
turn a re-solve into a repair: the model plans around them instead of
re-deciding them. Impossible locks are dropped and reported in `message`.

And `published_roster` — `{employee_id, date, shift_id, workstation_id}` rows of
the confirmed roster on the period's days in published or locked months
(`shift_id` null = not working). What employees have been told: a re-solve keeps
it unless coverage needs a change (see *Stable re-planning*).

It also carries `history` — `{employee_id, date, shift_id}` rows of the confirmed
roster before the period (filled by the backend: 14 days, back to the first of the
period's month, or the labor-law averaging window). Read-only: they
carry recovery days, minimum rest and running streaks across the period start,
so a night on the 31st still blocks the 1st, and the monthly personal limits count
the whole calendar month together with `later_shifts` (the confirmed roster after the
period: to the end of its last month and at least 14 days). `later_shifts` bind the
period's last days as `history` binds the first — rest (also to a shift two days on),
recovery days, night blocks, days in a row and per week, legal hour windows. The
agent's plan check and repair follow both.

### NATS JetStream
Used for asynchronous task processing:
- Optimization tasks are published to JetStream
- Python optimizer subscribes and processes tasks asynchronously
- Status tracking for optimization jobs
- Default stream: `SCHEDULING`, queue: `scheduling`

## Configuration

Configuration is managed via `config.yaml` and environment variables:

```yaml
# Example configuration structure
server:
  port: 8080
  listen: "127.0.0.1"
  solver_runs_per_minute: 10  # per organization; 0 = no limit (429 beyond it)

database:
  url: "postgresql://..."

nats:
  url: "nats://localhost:4222"

# What a token must say (empty = not checked; Compose sets both)
auth:
  issuer: "http://localhost/auth/realms/shift"  # the realm's public URL
  clients: "shift-gateway"                      # accepted `azp`, comma-separated

# Only the user-management endpoints use this; empty url = they answer 503
keycloak:
  url: "http://keycloak:8080/auth"
  realm: "shift"
  client_id: "shift-gateway"
  client_secret: "..."

optimizer:
  url: "http://optimizer:8000"

# Notification e-mails; empty host = off, nothing is queued
smtp:
  host: ""
  port: 587
  from: "Shift <noreply@localhost>"
  tls: "starttls"     # starttls | tls | none
  app_url: ""         # mails link to it
```

## Testing

Tests are located in the `tests/` directory. Run with:
```bash
make test
```

## Security reviews

Two project skills (`.agents/skills`, linked from `.claude/skills`): `owasp-security`
(OWASP Top 10:2025, ASVS 5.0, LLM and agent lists; from `agamm/claude-code-owasp`, pinned
in `deploy/skills-lock.json`) for the workflow and report format, and `rust-web-security`
for Axum, Diesel and this project's tenant and role rules. Use both when reviewing or
adding a handler, query, import or token check. The repository is public: exploit details
stay out of commits and issues until a fix is released.

## Docker Deployment

`make init` in `deploy/` or `release/` creates the `.env` files and fills empty secrets
with random ones (`release/init-secrets.sh`). No secret has a default: Compose refuses
to start without it, and the gateway's route file reads them as `${{NAME}}`.

Docker files are in `deploy/`:
- `Dockerfile.backend` - Rust backend container
- `Dockerfile.ui` - Angular frontend container
- `docker-compose.yml` - Full stack deployment
- `nginx.conf` - Frontend web server configuration

## Important Files for Development

### Backend (Rust)
- [`api/openapi.yaml`](api/openapi.yaml) - Complete API specification
- [`DATABASE.md`](DATABASE.md) - Database setup details
- [`README.md`](README.md) - Project overview
- [`Makefile`](Makefile) - Build and run commands
- [`src/schema.rs`](src/schema.rs) - Database schema (auto-generated by Diesel)
- [`src/repository/domain.rs`](src/repository/domain.rs) - Repository trait definitions

### End-to-End Tests (Robot Framework)
- [`e2e/README.md`](e2e/README.md) - How to install, run and extend the UI tests
- [`e2e/config/config.yaml`](e2e/config/config.yaml) - Target URL, browser settings, accounts

### Optimizer (Python)
- [`planner/README.md`](planner/README.md) - Optimizer service documentation
- [`planner/pyproject.toml`](planner/pyproject.toml) - Python project config
- [`planner/Makefile`](planner/Makefile) - Optimizer commands
- [`planner/shift_planner/optimizer.py`](planner/shift_planner/optimizer.py) - CP-SAT solver logic
- [`planner/shift_planner/models.py`](planner/shift_planner/models.py) - Pydantic data models
- [`planner/shift_planner/server.py`](planner/shift_planner/server.py) - Flask REST API
- [`planner/shift_planner/nats_handler.py`](planner/shift_planner/nats_handler.py) - NATS subscriber
- [`planner/input.json`](planner/input.json) - Example input data
