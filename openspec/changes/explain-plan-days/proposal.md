## Why

A planner cannot see why the optimizer's proposal puts someone on a day, or why
a shift wish was not met, which makes proposals hard to trust and to explain.

## What Changes

- "Explain this day" on the Proposal tab's employee view (cell menu and cell dialog).
- A read-only agent endpoint, `POST /plan/explain`, deriving the answer from the rules.

## Capabilities

### New Capabilities

- `plan-explanations`: explanations for one employee-day of a proposed plan.

## Impact

Agent (`explain.py`, reason codes in `repair.py`) and UI. No backend, database or
planner change. The consecutive-days check in `repair.py` now counts the confirmed
days around the period, as the plan check does.
