"""
Why one employee-day of a proposed plan looks the way it does.

A planner asks two things of a single cell: why this person works here, and why
a wish of theirs was not met. The solver records no reasons, so nothing here
claims to know why it chose something. What is answered is what can be checked:
the rules of ``repair._Rules`` applied to the plan as it is now, and the facts
in the input the plan was calculated from. Nothing here calls an LLM.

Reasons go out as codes and params, so the page words them in the reader's
language. Every labor-law reason is the one code ``labor_law`` with no params:
a statute or a limit would give away a protected group. Colleagues who may not
take a slot are only counted, never named or explained.
"""

from __future__ import annotations

from datetime import date

from shift_agent.agent.repair import Cell, Reason, RepairError, Repairer, _Plan, _Rules
from shift_agent.agent.validation import _parse_date

# How many colleagues are named, and station-by-station reasons listed.
MAX_NAMES = 3
MAX_REASONS = 5

# Every code this module can send. The UI has a sentence for each (a test
# checks en.ts and de.ts).
REASON_CODES = frozenset({
    # blocking rules (repair.Reason)
    "unknown_employee", "unknown_shift", "unknown_workstation", "outside_period",
    "shift_not_operating", "shift_not_available", "employee_unavailable", "shift_blocked",
    "personal_no_nights", "workstation_shift_mismatch", "workstation_unavailable",
    "capability_expired", "missing_skills", "double_booking", "shift_over_max",
    "workstation_over_max", "max_consecutive_nights", "recovery_after", "recovery_before",
    "rest_before", "rest_after", "max_consecutive_days", "personal_max_on_call",
    "personal_max_nights", "personal_max_weekends", "max_weekly_days", "labor_law",
    "skill_mix", "pairing",
    # facts
    "no_workstation", "fixed", "published", "wished", "needed_workstation", "needed_shift",
    "home_workstation", "wishes_off", "fixed_kept", "published_kept", "needed_elsewhere",
})


def explain_day(
    rules: dict, result: dict, employee_id: str, day: date,
    capability_names: dict[str, str] | None = None,
) -> dict:
    """Both answers for one employee-day. Reads ``result``, changes nothing."""
    repairer = Repairer(rules, result, None, capability_names)
    plan, ruleset = repairer.plan, repairer.rules
    employee = ruleset.employees.get(employee_id)
    if employee is None:
        raise RepairError("This employee is not part of the plan's input.")
    if not ruleset.start <= day <= ruleset.end:
        raise RepairError("The day is outside the planning period.")

    # Everything below asks about placing the person afresh.
    cell = plan.get(employee_id, day)
    plan.clear(employee_id, day)

    return {
        "employee_id": employee_id,
        "employee_name": ruleset.employee_name(employee_id),
        "date": day.isoformat(),
        "assignment": None if cell is None else _assignment(rules, repairer, employee, day, cell),
        "wishes": _wishes(rules, ruleset, plan, employee, day, cell),
    }


def _reason(code: str, workstation: str | None = None, **params) -> dict:
    return {"code": code, "params": params, "workstation": workstation}


def _blocking(reason: Reason, workstation: str | None = None) -> dict:
    return _reason(reason.code, workstation, **reason.params)


def _key(reason: dict) -> tuple:
    return (reason["code"], tuple(sorted(reason["params"].items())))


def _unique(reasons: list[dict]) -> list[dict]:
    return list({(_key(r), r["workstation"]): r for r in reasons}.values())


def _published(rules: dict, employee_id: str, day: date) -> dict | None:
    return next(
        (r for r in rules.get("published_roster") or []
         if r.get("employee_id") == employee_id and r.get("date") == day.isoformat()),
        None,
    )


def _matches_published(row: dict | None, cell: Cell | None) -> bool:
    if row is None:
        return False
    if cell is None:
        return row.get("shift_id") is None
    return (row.get("shift_id"), row.get("workstation_id")) == cell


def _fixed(rules: dict, employee: dict, day: date) -> list[dict]:
    if (rules.get("constraints") or {}).get("keep_fixed_assignments") is False:
        return []
    return [f for f in employee.get("fixed_shifts") or [] if f.get("date") == day.isoformat()]


def _understaffed(ruleset: _Rules, plan: _Plan, day: date, cell: Cell) -> list[dict]:
    """The minimums this slot would miss without the person (their cell is
    already cleared). Demand curves are not evaluated here, so this never says
    that somebody is *not* needed."""
    shift_id, workstation_id = cell
    found: list[dict] = []
    station = ruleset.workstations.get(workstation_id or "")
    if station and ruleset.workstation_open(workstation_id, day):
        minimum = station.get("min_employees")
        minimum = 1 if minimum is None else minimum
        staffed = plan.per_ws.get((day, shift_id, workstation_id), 0)
        if staffed < minimum:
            found.append(_reason(
                "needed_workstation", workstation=None,
                shift=ruleset.shift_name(shift_id), station=ruleset.workstation_name(workstation_id),
                staffed=staffed, minimum=minimum,
            ))
    minimum = (ruleset.weekday_time(shift_id, day) or {}).get("min_employees") or 0
    staffed = plan.per_shift.get((day, shift_id), 0)
    if staffed < minimum:
        found.append(_reason("needed_shift", shift=ruleset.shift_name(shift_id), staffed=staffed, minimum=minimum))
    return found


def _assignment(
    rules: dict, repairer: Repairer, employee: dict, day: date, cell: Cell
) -> dict:
    ruleset, plan = repairer.rules, repairer.plan
    employee_id = employee["id"]
    shift_id, workstation_id = cell

    reasons: list[dict] = []
    if any(f.get("shift_id") == shift_id for f in _fixed(rules, employee, day)):
        reasons.append(_reason("fixed"))
    if _matches_published(_published(rules, employee_id, day), cell):
        reasons.append(_reason("published"))
    if any(w.get("date") == day.isoformat() and w.get("shift_id") == shift_id for w in employee.get("wishes") or []):
        reasons.append(_reason("wished"))
    reasons += _understaffed(ruleset, plan, day, cell)
    if workstation_id and employee.get("home_workstation_id") == workstation_id:
        reasons.append(_reason("home_workstation", station=ruleset.workstation_name(workstation_id)))

    gap = ruleset.compat(employee_id, workstation_id, day) if workstation_id else None
    preferred_off = str(day.weekday()) in (employee.get("preferred_days_off") or []) or any(
        p.get("date") == day.isoformat() and p.get("shift_id") in (None, shift_id)
        for p in employee.get("preferred_off") or []
    )

    return {
        "shift_id": shift_id,
        "shift_name": ruleset.shift_name(shift_id),
        "workstation_id": workstation_id,
        "workstation_name": ruleset.workstation_name(workstation_id) if workstation_id else None,
        "reasons": reasons,
        "qualification": None if gap is None else ("higher" if gap > 0 else "exact"),
        "breaks": _unique([
            _blocking(r) for r in ruleset.blocking_reasons(employee_id, day, shift_id, workstation_id, plan)
        ]),
        "against": ["preferred_off"] if preferred_off else [],
        "colleagues": _colleagues(repairer, employee_id, day, cell),
    }


def _colleagues(repairer: Repairer, employee_id: str, day: date, cell: Cell) -> dict:
    """Who else could have taken this slot: named only when they could."""
    ruleset, plan = repairer.rules, repairer.plan
    # People outside a partial run were never the solver's to choose from.
    scope = {p.get("employee_id") for p in repairer.result.get("employee_plans") or []}
    scope = scope or {who for who, _ in plan.cells}
    could: list[tuple[float, str]] = []
    busy = ruled_out = 0
    for other in ruleset.employees:
        if other == employee_id or other not in scope:
            continue
        if plan.get(other, day) is not None:
            busy += 1
        elif ruleset.blocking_reason(other, day, cell[0], cell[1], plan) is None:
            could.append((repairer.hours.get(other, 0.0), other))
        else:
            ruled_out += 1
    return {
        "could": len(could),
        "names": [ruleset.employee_name(who) for _, who in sorted(could)[:MAX_NAMES]],
        "busy": busy,
        "ruled_out": ruled_out,
    }


def _wishes(
    rules: dict, ruleset: _Rules, plan: _Plan, employee: dict, day: date, cell: Cell | None
) -> list[dict]:
    wished = dict.fromkeys(
        w.get("shift_id") for w in employee.get("wishes") or []
        if w.get("shift_id") and w.get("date") == day.isoformat()
    )
    return [_wish(rules, ruleset, plan, employee, day, cell, shift_id) for shift_id in wished]


def _wish(
    rules: dict, ruleset: _Rules, plan: _Plan, employee: dict, day: date,
    cell: Cell | None, shift_id: str,
) -> dict:
    employee_id = employee["id"]

    def answer(outcome: str, reasons: list[dict] | None = None, more: int = 0) -> dict:
        return {
            "shift_id": shift_id, "shift_name": ruleset.shift_name(shift_id),
            "outcome": outcome, "reasons": reasons or [], "more": more,
        }

    if cell is not None and cell[0] == shift_id:
        return answer("fulfilled")

    # Against the person or the shift itself: true whatever else is planned.
    reason = ruleset.eligible(employee_id, day, shift_id, None)
    if reason:
        return answer("impossible", [_blocking(reason)])
    stations = [
        ws for ws, station in ruleset.workstations.items()
        if shift_id in set(station.get("operating_shifts") or [])
    ]
    if not stations:
        return answer("impossible", [_reason("no_workstation")])

    ineligible = {ws: ruleset.eligible(employee_id, day, shift_id, ws) for ws in stations}
    open_to_them = [ws for ws in stations if ineligible[ws] is None]
    if not open_to_them:
        return _by_station(answer, "impossible", ruleset, {ws: [ineligible[ws]] for ws in stations})

    blocked = {
        ws: list(ruleset.blocking_reasons(employee_id, day, shift_id, ws, plan)) for ws in open_to_them
    }
    if all(blocked.values()):
        return _by_station(answer, "blocked", ruleset, blocked)

    # Nothing forbids it: only facts that stood against it, if any.
    facts: list[dict] = []
    weight = (rules.get("constraints") or {}).get("wish_weight")
    if weight is not None and weight <= 0:
        facts.append(_reason("wishes_off"))
    for fixed in _fixed(rules, employee, day):
        if fixed.get("shift_id") == (cell[0] if cell else None):
            name = ruleset.shift_name(cell[0]) if cell else None
            facts.append(_reason("fixed_kept", shift=name))
            break
    if _matches_published(_published(rules, employee_id, day), cell):
        facts.append(_reason("published_kept"))
    if cell is not None:
        for short in _understaffed(ruleset, plan, day, cell):
            facts.append(_reason("needed_elsewhere", **{
                "station": ruleset.workstation_name(cell[1]) if cell[1] else None,
                **short["params"],
            }))
            break
    return answer("outweighed", facts)


def _by_station(answer, outcome: str, ruleset: _Rules, per_station: dict[str, list[Reason]]) -> dict:
    """What rules out every station, said once; otherwise station by station."""
    found = [[_blocking(r) for r in reasons] for reasons in per_station.values()]
    shared = set.intersection(*[{_key(r) for r in reasons} for reasons in found])
    if shared:
        return answer(outcome, _unique([r for r in found[0] if _key(r) in shared]))
    listed = _unique([
        _blocking(r, ruleset.workstation_name(ws))
        for ws, reasons in per_station.items() for r in reasons
    ])
    return answer(outcome, listed[:MAX_REASONS], max(0, len(listed) - MAX_REASONS))
