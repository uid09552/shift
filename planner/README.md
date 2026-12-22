# Shift Planner

A constraint-based employee shift scheduling tool using Google OR-Tools CP-SAT solver.

## Overview

Given a JSON input describing employees, workstations, shifts, skills, unavailability, and priorities, the program produces an optimal 2-week shift plan as a JSON document.

## Features

- **Skill-based assignment** — employees are only assigned to workstations matching their skills
- **Shift availability** — employees can only work shifts they are available for
- **Unavailability** — respects employee date-specific unavailability
- **Shift wishes** — rewards fulfilling an employee's wish to work a specific shift on a specific date (`wish_weight`, soft)
- **Night shift recovery** — employees get 2 days off after a block of up to `max_consecutive_nights` night shifts (1 = after every night)
- **Healthier patterns** — optional weights against single days, changes to an earlier shift and half weekends
- **Several proposals** — `constraints.proposals` (1–3): balanced, most wishes, fairest; same coverage, shared time limit
- **Explained conflicts** — an infeasible input names the locks and hard rules that cannot all hold (`conflicts`)
- **Fixed assignments** — `employees[].fixed_shifts` (`{date, shift_id}`, `shift_id: null` for a day off; rotation patterns write them) are kept ahead of coverage and every other goal; any a rule forbids is listed in `message`, never a reason for `infeasible`. `constraints.keep_fixed_assignments: false` ignores them
- **Coverage first** — minimum staffing is solved for before any other goal; balance, wishes and fatigue are optimised afterwards without un-filling a slot. Slots still short are listed in `message`
- **Stable re-planning** — `published_roster` (`{employee_id, date, shift_id, workstation_id}`, `shift_id: null` for a day not working) is what employees have been told. Right after coverage and soft personal limits, the solver minimises the employee-days that differ from it, ahead of balance, wishes and fatigue, so a re-solve over a published month moves only the people it must. The result reports `changes_vs_published`. `constraints.change_weight: 0` ignores the roster (default 100000 = on)
- **Long-term fairness** — `employees[].fairness_balance` (`{nights, weekend_days, holiday_shifts, on_call}`, filled by the backend from the confirmed roster over `fairness_horizon_months`) is added to what the period plans, and each count is balanced per contract hour across employees (`constraints.fairness_weight`, 2000; 0 = off). Without balances in the input nothing changes
- **Duty types** — `shifts[].duty_type`: `regular`; `standby` (on-site standby — working time, a day of up to 24 h under `arbzg_de`, needs its rest); `on_call` (on call from home — rest time: 0 working hours for the legal windows, no rest needed around it, no night recovery, hours targets count `on_call_hours_factor` (0) of it, a quarter of the fatigue). `history[].called_in_minutes` counts a call-in as work. `employees[].max_on_call_per_month` caps on-call duties per calendar month (hard or soft per `personal_limits_mode`)
- **Demand curves** — `workstations[].demand` (`[{weekday: "0".."6", hours: [24 headcounts]}]`): on a weekday with a curve the per-shift `min_employees` of that workstation is replaced by a headcount for every hour (a shift covers an hour when it is on duty at its middle; overnight shifts cover the next morning). Hours are covered in the coverage tier (soft or hard per `min_staffing_mode`); surplus person-hours are minimised right after stability, so the solver picks the shift mix that fits. Uncovered hours are listed in `message` ("Demand not covered: 2026-09-07 ICU 07:00–09:00 1/2")
- **Workstation priority** — high-priority workstations are staffed first
- **Workload balancing** — penalises uneven shift distribution across employees
- **Max 5 shifts/week** — prevents over-scheduling

## Project Structure

```
shift_planner/           # Main package
├── __init__.py          # Package init & version
├── __main__.py          # python -m shift_planner support
├── cli.py               # CLI entry point (Click commands)
├── models.py            # Pydantic data models & validation
├── optimizer.py         # CP-SAT solver logic
├── legal.py             # Labor-law rules (copied to the agent)
├── skill_mix.py         # Skill-mix and pairing rules (copied to the agent)
├── control.py           # Progress, stop and cancel of a running solve
├── explain.py           # What makes an input infeasible
├── server.py            # Flask REST API
└── nats_handler.py      # NATS JetStream subscriber
input.json               # Example input
input_shift.json         # Example input (shift-based)
output.json              # Generated output
pyproject.toml           # Project config, deps & entry point
Makefile                 # Common commands
README.md                # This file
```

## Input Format

See [`input.json`](input.json) for a full example. Key sections:

| Section | Description |
|---|---|
| `planning_period` | `start_date` and `end_date` (YYYY-MM-DD) covering 2 weeks |
| `shifts` | Shift definitions with id, name, start/end time, valid weekdays, `is_night_shift` flag |
| `workstations` | Workstation definitions with required skills, priority (`high`/`medium`/`low`), and operating shifts |
| `employees` | Employee definitions with skills, available shifts, and unavailability dates |
| `published_roster` | Optional. The published roster of the period's days: kept unless coverage needs a change (see *Stable re-planning*) |

## Output Format

See [`output.json`](output.json) (generated). Key sections:

| Section | Description |
|---|---|
| `status` | `optimal`, `feasible`, or `infeasible` |
| `objective_value` | Solver objective score |
| `schedule` | Per-day list of assignments (employee → shift → workstation) |
| `employee_summary` | Per-employee totals (shifts, night shifts, assigned dates) |
| `conflicts` | Infeasible only: what cannot all hold — `rule`, `text` and the date, shift, workstation or employee |
| `proposal`, `alternatives` | With `constraints.proposals` > 1: this plan's priorities, and the other plans |
| `changes_vs_published` | Employee-days that differ from `published_roster`; `null` without one |

## Installation

### Prerequisites

- Python >= 3.11
- [uv](https://docs.astral.sh/uv/) (install with `curl -LsSf https://astral.sh/uv/install.sh | sh`)

### Setup

```bash
make install
```

Or manually:

```bash
uv sync
```

## Usage

The package installs a `shift-planner` CLI command. All commands can also be run via `uv run`:

### Run scheduler once (file-based)

```bash
# Default: reads input.json, writes output.json
make schedule

# Custom input/output files
uv run shift-planner schedule my_input.json my_output.json
```

### NATS JetStream subscriber mode

```bash
# Start with defaults
make nats

# Custom options
uv run shift-planner nats --queue-name scheduling --stream-name SCHEDULING --broker-url nats://localhost:4222
```

A broker that asks for a login takes it from `NATS_PASSWORD` (and `NATS_USER`,
default `shift`); `make nats` reads the password from `../deploy/.env`.

Jobs are pulled one at a time and kept alive while they solve, so a long run is
never delivered twice. Besides the job and result subjects:

| Subject | Direction | Payload |
|---|---|---|
| `scheduling.progress` | planner → backend | `{job_id, phase, has_plan, seats_short, elapsed_seconds, seconds_since_improvement}` |
| `scheduling.control` | backend → planner | `{job_id, action}`: `stop` returns the best plan so far, `cancel` returns nothing |

### REST API mode (Flask)

```bash
# Start with defaults (0.0.0.0:8888)
make api

# Custom host/port
make api-custom

# Debug mode
make api-debug
```

#### Endpoints

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/api/v1/optimize` | Submit scheduling input as JSON, receive the computed schedule |
| `GET` | `/api/v1/health` | Health check |
| `GET` | `/api/v1/` | API information |

#### Example request

```bash
curl -X POST http://localhost:8888/api/v1/optimize \
  -H "Content-Type: application/json" \
  -d @input.json
```

#### Example response

```json
{
  "status": "optimal",
  "objective_value": 8500,
  "planning_period": { "start_date": "2026-06-05", "end_date": "2026-07-05" },
  "schedule": [ ... ],
  "employee_summary": [ ... ]
}
```

#### Error responses

- **415** — Content-Type is not `application/json`
- **400** — Malformed JSON body
- **422** — Input validation error (Pydantic) or infeasible schedule
- **500** — Internal solver error

### Running as a Python module

```bash
uv run python -m shift_planner schedule
uv run python -m shift_planner api --port 8080
```

## Makefile Commands

| Command | Description |
|---------|-------------|
| `make install` | Install uv and sync dependencies |
| `make sync` | Re-sync dependencies after pyproject.toml changes |
| `make schedule` | Run scheduler once (input.json → output.json) |
| `make schedule-custom` | Run with input_shift.json |
| `make nats` | Start NATS JetStream subscriber + REST API on :8888 (`--no-api` to leave it out) |
| `make nats-custom` | Start NATS with custom options |
| `make api` | Start REST API on 0.0.0.0:8888 |
| `make api-custom` | Start REST API on 127.0.0.1:8080 |
| `make api-debug` | Start REST API in debug mode |
| `make test-api` | Smoke test the REST API |
| `make clean` | Remove .venv and build artifacts |
| `make help` | Show all available commands |

## Constraints

1. **One assignment per slot** — at most one employee per (day, shift, workstation) and at most one workstation per (employee, day, shift)
2. **No double shifts** — at most one shift per employee per day
3. **Night recovery** — 2 full days off after the last night of a block; a block is at most `max_consecutive_nights` nights (default 1)
4. **Weekly limit** — max 5 working days per employee per calendar week
5. **Skill match** — employee must possess all required skills for the workstation
6. **Shift availability** — employee must be available for the shift
7. **Date availability** — employee must not be marked unavailable on the date
8. **Weekday match** — shift must operate on the given weekday
9. **Labor law** (`constraints.labor_law_profile: "arbzg_de"`, off by default) —
   hard, and stricter-of with the settings above. Hours are net of the shift's
   `break_minutes`:
   - ArbZG: at most 10 h a day; on average 48 h a week over
     `labor_law_averaging_weeks` (24), counting `history`; 11 h rest;
     `min_free_sundays_per_year` (15) free Sundays a year, counting
     `employees[].sundays_worked`, and a rest day in return for a worked Sunday
     (within two weeks) or weekday holiday (within eight)
   - employees under 18 on the day (`date_of_birth`, JArbSchG): 8 h a day,
     40 h and 5 days a calendar week, 12 h rest, nothing 20:00–06:00, no
     Sundays or public holidays
   - `maternity_protection` (MuSchG): 8.5 h a day, 90 h in any 14 days,
     nothing 20:00–06:00, no Sundays or public holidays

   A slot only legally barred people could take stays short, named in
   `message` with the statute. The rules are in `shift_planner/legal.py`; the
   agent's plan check carries an identical copy. This models a subset of the
   law and is not legal advice.
