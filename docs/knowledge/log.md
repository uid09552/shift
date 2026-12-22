# Bundle Update Log

## 2026-12-22

* **Revision**: [Planner settings reference](/solver/planner-settings-reference.md),
  [Infeasibility playbook](/solver/infeasibility-playbook.md),
  [NATS subjects](/interfaces/nats-subjects.md),
  [Labor-law profile](/concepts/labor-law-profile.md) and
  [Automatic planning](/concepts/automatic-planning.md): night blocks, free
  Sundays, pattern weights, several proposals, explained conflicts, progress,
  stop and cancel.
* **Revision**: [Audit log](/concepts/audit-log.md),
  [Agent and MCP service](/architecture/agent-and-mcp-service.md) and
  [Production checklist](/operations/production-checklist.md): the audit log is for
  planners and admins, a chat belongs to its user, secrets are generated.

## 2026-10-31

* **Creation**: [Roster lifecycle](/concepts/roster-lifecycle.md),
  [Roster change notice](/concepts/roster-change-notice.md),
  [Automatic planning](/concepts/automatic-planning.md),
  [Rotation pattern](/concepts/rotation-pattern.md),
  [Personal limits](/concepts/personal-limits.md),
  [Labor-law profile](/concepts/labor-law-profile.md) and the guide
  [Finding cover](/guide/short-notice-replacement.md), from the archived
  specs of those features.
* **Revision**: [Shift swap request](/concepts/shift-swap.md) (review with the
  swap check, reasons and notices on approval),
  [Using the assistant](/guide/using-the-assistant.md) (what it can do by role),
  [Agent and MCP service](/architecture/agent-and-mcp-service.md) and
  [MCP tool surface](/interfaces/mcp-tool-surface.md) — the plan check, repair,
  replacement search and swap check are MCP tools now, run as the caller.

## 2026-10-30

* **Creation**: Added [Analytics report](/guide/analytics-report.md) — the
  Reports › Analytics page: filters and cross-filtering, the six tabs, CSV and
  PNG export, and how its coverage and hours relate to Verify Plan and the
  Fairness page; the four `/analysis/*` fact endpoints behind it.

## 2026-10-08

* **Change**: Contracted hours are weekly. `employees.weekly_working_hours`
  replaces `monthly_working_hours` and is optional: empty follows the new
  tenant setting `default_weekly_working_hours` (40 h). Every period target is
  weekly × days ÷ 7. Migration 33 converts existing values (160 → 37) and moves
  employees at 0 to the default.
* **Revision**: [Employee](/concepts/employee.md), [Planner settings](/concepts/planner-settings.md),
  [Optimizer contract](/interfaces/optimizer-contract.md), [REST API](/interfaces/rest-api.md),
  [Objective terms](/solver/objective-terms.md), [Planner settings reference](/solver/planner-settings-reference.md),
  [Database and migrations](/operations/database-and-migrations.md), the guides naming
  *Match contract hours*.

* **Change**: Shift swaps. An employee requests to trade a confirmed shift with
  a colleague's; the colleague accepts or declines, a planner or admin approves
  (the roster rows are exchanged) or rejects. Rule breaches come from the agent's
  new `POST /api/v1/roster/swap-check` and are warnings only. Planners see a count
  on the header bell.
* **New**: [Shift swap request](/concepts/shift-swap.md).

## 2026-09-19

* **Change**: The project is mirrored to GitHub, with GitHub Actions
  counterparts of the GitLab pipeline (images to ghcr.io, docs to GitHub Pages,
  Renovate).
* **Change**: The Planner Settings page now leads with six use-case presets
  (Balanced, Equal share, Wishes first, Coverage first, Stable rosters, Staff
  wellbeing) and offers every weight as a named level (Off … Very strong); raw
  numbers sit behind an *Expert values* switch. Solver time and threads are one
  *Search effort* choice (Quick / Balanced / Thorough).
* **Revision**: [Troubleshooting playbook](/guide/troubleshooting-playbook.md) —
  setting names as the page now shows them; the Fairness page as the first check
  for an unfair roster.
* **Revision**: [Reading calendars](/guide/reading-calendars.md) — the Employee
  Calendar's Calendar / Hours / Absences tabs.
* **Revision**: [Deployment and CI](/operations/deployment-and-ci.md) — the
  GitHub Actions workflows and their one-time setup.

## 2026-08-31

* **Change**: A proposed plan can now be checked before it is confirmed. New
  agent module `agent/shift_agent/agent/validation.py` re-derives every hard
  constraint of the CP-SAT model from `getOptimizedShift` plus `preparePlan` and
  counts what the plan breaks; the model only writes the findings up. Reached
  from the **Verify Plan** button on the Schedule Optimizer
  (`POST /api/v1/plan/validate` on the agent), from the chat
  (`validateOptimizedPlan`), and from the terminal (`shift-agent validate`).
* **Change**: New **Day View** calendar (`/day-view`) — one day as an hourly
  Gantt chart, people down the left, shifts as coloured bars across a 24-hour
  ruler, night shifts drawn on both days they touch.
* **Revision**: [Creating a schedule](/guide/creating-a-schedule.md) — the check
  as step 6, the three verdicts, and why the counting is not the assistant's
  opinion.
* **Revision**: [Reading calendars](/guide/reading-calendars.md) — the day view
  as a fourth calendar, and what its bars and midnight markers mean.
* **Revision**: [Using the assistant](/guide/using-the-assistant.md) — "check a
  plan for me" as a sixth kind of request, plus the limit that it counts rather
  than judges.
* **Revision**: [Agent and MCP service](/architecture/agent-and-mcp-service.md) —
  the third local capability, and the split between counting in Python and
  explaining in the model.

## 2026-08-23

* **Change**: The chat assistant can now read an existing roster out of an
  attached PDF, CSV or XLSX file and turn it into shift assignments, after
  showing the user what it read and being told to go ahead. New agent modules
  `agent/shift_agent/agent/documents.py` (parsing) and `roster.py` (the three
  tools and the per-session upload store); new endpoint
  `POST /api/v1/chat/upload` on the agent, and `POST /shift-assignments/import`
  on the backend.
* **Creation**: Added [Importing a roster](/guide/importing-a-roster.md) — what
  a readable file looks like, what to check in the assistant's summary before
  agreeing, and what the import deliberately does not do.
* **Revision**: [Using the assistant](/guide/using-the-assistant.md) — "read a
  file for me" as a fifth kind of request.
* **Revision**: [Agent and MCP service](/architecture/agent-and-mcp-service.md) —
  the second local capability, and why the grid is expanded in Python while only
  the layout comes from the model.
* **Revision**: [Shift assignment](/concepts/shift-assignment.md) and
  [REST API](/interfaces/rest-api.md) — the bulk import endpoint, its name-based
  matching and its `dry_run` mode.

## 2026-08-01

* **Change**: The chat agent now reads this bundle. `agent/shift_agent/agent/knowledge.py`
  loads it at startup and exposes `searchKnowledge`, `readKnowledgeDoc` and
  `listKnowledgeTopics`, so the assistant answers "how does X work" questions
  from these documents instead of from the model's own recollection. The bundle
  root is `SHIFT_AGENT_KNOWLEDGE_PATH` / `--knowledge-path`, defaulting to
  `docs/knowledge`, and `deploy/Dockerfile.agent` copies it to `/docs/knowledge`
  in the image.
* **Revision**: [Agent and MCP service](/architecture/agent-and-mcp-service.md) —
  documented the knowledge tools, their retrieval model and the path resolution;
  corrected "no tools of its own", which now holds only for backend state.
* **Revision**: [Using the assistant](/guide/using-the-assistant.md) — added
  "explain something" as a fourth kind of request, and the corresponding limit:
  its explanations are only as current as this bundle.
* **Note**: This bundle is now a runtime dependency of the agent image, not only
  reference material. A document added here reaches the assistant on the next
  image build; nothing in the agent needs changing.

## 2026-07-31

* **Creation**: Established the bundle root [index](/index.md) and this log,
  targeting OKF v0.2.
* **Creation**: Added [Concepts](/concepts/index.md) — fourteen domain entities
  extracted from `docs/domain-model.md`, `src/schema.rs` and `migrations/`.
* **Creation**: Added [Architecture](/architecture/index.md) — five service
  concepts, two data stores, the [planning pipeline](/architecture/planning-pipeline.md),
  and three design decisions.
* **Creation**: Added [Interfaces](/interfaces/index.md) — REST, optimizer
  contract, NATS subjects, MCP tool surface, XLSX import/export.
* **Creation**: Added [Solver](/solver/index.md) — constraint model, objective
  terms, settings reference and the infeasibility playbook.
* **Creation**: Added [User Guide](/guide/index.md) — seven task guides derived
  from `docs/guide/`.
* **Creation**: Added [Operations](/operations/index.md) — local development,
  configuration, database, deployment and the production checklist.
* **Note**: [Shift wish](/concepts/shift-wish.md) and its `wish_weight` setting
  (migrations 23 and 24) are documented here from the schema and
  `planner/shift_planner/models.py`; the prose `docs/planner.md` settings table
  does not yet list `wish_weight`.
