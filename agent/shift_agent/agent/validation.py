"""
Verifying a proposed shift plan against the rules it was supposed to satisfy.

The optimizer's answer is a proposal, not a promise: the plan a planner sees on
the scheduler page can be hand-edited afterwards, a solver run can be cut short
by its time limit, and the soft constraints are penalties rather than
guarantees. Before anyone presses **Take as Plan**, this module answers the
question the planner actually has — *does this plan break any of my rules?*

Two halves, and the split is the point:

  1. **The checks are arithmetic, not judgement.** Every hard constraint in
     `planner/shift_planner/optimizer.py` is re-derived here from the same
     inputs the solver got, in Python. A model asked to eyeball nine hundred
     assignments for an eleven-hour rest gap will miss some and invent others;
     counting them costs nothing and is exact. `validate(,
                    cells=self._worked(employee_id, [streak_start + timedelta(days=i) for i in range(length)]),
                )` never calls an LLM.

  2. **The explanation is the model's.** Turning "min_rest ×3, shift_over_max
     ×1" into something a ward manager can act on is language work, and that is
     what `narrate()` hands to the agent's LLM — with the findings already
     established, so it summarises rather than searches.

The rules come from `preparePlan`, the same backend endpoint that builds the
optimizer's input, so what is checked is exactly what was (or would be) solved:
the planning period, the shifts and their per-weekday times and staffing bands,
the workstations and their required skills, the employees with their skills,
available shifts and absences, and the tenant's constraint settings.
"""

from __future__ import annotations

import json
import logging
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Any, Callable, Iterable


from shift_agent.agent import legal, skill_mix

logger = logging.getLogger(__name__)

# Backend operations this module drives, exposed by the MCP server from
# api/openapi.yaml. Named here so a spec rename fails loudly in one place.
RESULT_TOOL = "getOptimizedShift"
PREPARE_TOOL = "preparePlan"
CAPABILITY_TOOL = "listCapabilities"

# How many named examples each finding carries. Enough to recognise the
# pattern and go look, small enough to keep the report — and the prompt built
# from it — readable.
MAX_EXAMPLES = 5

# Flagged employee-days a finding lists. A whole plan breaking one rule is still
# a bounded payload.
MAX_CELLS = 500

# Defaults mirroring optimizer.py's _DEFAULT_CONSTRAINTS, for the fields the
# checks below actually use. A tenant that has never opened the planner
# settings page still gets validated against what the solver would have used.
_DEFAULT_CONSTRAINTS = {
    "night_shift_recovery_days": 2,
    "max_consecutive_nights": 1,
    "min_free_sundays_per_year": legal.MIN_FREE_SUNDAYS,
    "min_rest_hours": 11.0,
    "max_consecutive_days": 6,
    "max_working_days_per_week": 5,
    "keep_fixed_assignments": True,
    "personal_limits_mode": "hard",
    "labor_law_profile": "none",
    "labor_law_averaging_weeks": 24,
}

SEVERITY_ERROR = "error"
SEVERITY_WARNING = "warning"


class ValidationError(Exception):
    """Something needed for the check could not be fetched or parsed."""


# ---------------------------------------------------------------------------
# Findings
# ---------------------------------------------------------------------------


@dataclass
class Finding:
    """All breaches of one rule, collapsed into a single entry.

    A plan that puts thirty people on a ten-hour turnaround is one problem, not
    thirty; the count carries the scale and the examples make it concrete.
    """

    rule: str
    severity: str
    title: str
    detail: str
    count: int = 0
    examples: list[str] = field(default_factory=list)
    # The law a legal finding rests on, e.g. "ArbZG §3"; None for the ward's own rules.
    statute: str | None = None
    # Every employee-day the rule is broken on (not only the named examples), so
    # a grid can flag the cell and explain it in place. Rules about a slot or a
    # whole period have none.
    cells: list[tuple[str, date]] = field(default_factory=list)

    def add(self, example: str, cells: Iterable[tuple[str, date]] = ()) -> None:
        self.count += 1
        if len(self.examples) < MAX_EXAMPLES:
            self.examples.append(example)
        for cell in cells:
            if cell not in self.cells and len(self.cells) < MAX_CELLS:
                self.cells.append(cell)

    def as_dict(self) -> dict:
        payload = {
            "rule": self.rule,
            "severity": self.severity,
            "title": self.title,
            "detail": self.detail,
            "count": self.count,
            "examples": self.examples,
        }
        if self.statute:
            payload["statute"] = self.statute
        if self.count > len(self.examples):
            payload["more"] = self.count - len(self.examples)
        if self.cells:
            payload["cells"] = [{"employee_id": e, "date": d.isoformat()} for e, d in sorted(self.cells, key=lambda c: (c[1], c[0]))]
        return payload


class _Findings:
    """Collects findings, one per rule, in the order the rules are checked."""

    def __init__(self) -> None:
        self._by_rule: dict[str, Finding] = {}

    def add(
        self, rule: str, severity: str, title: str, detail: str, example: str,
        statute: str | None = None, cells: Iterable[tuple[str, date]] = (),
    ) -> None:
        finding = self._by_rule.get(rule)
        if finding is None:
            finding = Finding(rule=rule, severity=severity, title=title, detail=detail, statute=statute)
            self._by_rule[rule] = finding
        finding.add(example, cells)

    def all(self) -> list[Finding]:
        # Errors first, then by how often each was broken: the report opens on
        # what would actually block the plan.
        return sorted(
            self._by_rule.values(),
            key=lambda f: (f.severity != SEVERITY_ERROR, -f.count),
        )


# ---------------------------------------------------------------------------
# Small helpers, kept identical to the solver's
# ---------------------------------------------------------------------------


def _parse_date(value: str) -> date:
    return datetime.strptime(value, "%Y-%m-%d").date()


def _date_range(start: date, end: date) -> list[date]:
    days = []
    current = start
    while current <= end:
        days.append(current)
        current += timedelta(days=1)
    return days


def workstation_closed(workstation: dict, day: date) -> bool:
    """Closed that day: deactivated (``available: false``), or inside one of its
    unavailability windows. preparePlan leaves deactivated stations out, so the
    flag only matters for rules that include them anyway."""
    if workstation.get("available") is False:
        return True
    for window in workstation.get("unavailability") or []:
        try:
            if _parse_date(window["from_date"]) <= day <= _parse_date(window["to_date"]):
                return True
        except (KeyError, TypeError, ValueError):
            continue
    return False


def _weekday(day: date, holidays: frozenset | set = frozenset()) -> str:
    """The weekday key used throughout the optimizer contract: '0' = Monday.

    A public holiday is a Sunday, as in the solver."""
    return "6" if day in holidays else str(day.weekday())


def _weekend_key(day: date, holidays: frozenset | set = frozenset()) -> date | None:
    """The Saturday of the weekend a day belongs to (a holiday joins the nearest
    one), or None on an ordinary weekday. Mirrors the solver's weekend_key."""
    wd = day.weekday()
    if wd >= 5:
        return day - timedelta(days=wd - 5)
    if day in holidays:
        return day - timedelta(days=wd + 2) if wd <= 2 else day + timedelta(days=5 - wd)
    return None


def _holidays(rules: dict) -> frozenset:
    out = set()
    for value in rules.get("holidays") or []:
        try:
            out.add(_parse_date(value))
        except (TypeError, ValueError):
            continue
    return frozenset(out)


def _minutes(value: str) -> int:
    parts = str(value).split(":")
    return int(parts[0]) * 60 + int(parts[1] if len(parts) > 1 else 0)


def _duration_hours(weekday_time: dict) -> float:
    start = _minutes(weekday_time["start_time"])
    end = _minutes(weekday_time["end_time"])
    if end > start:
        return (end - start) / 60.0
    return (24 * 60 - start + end) / 60.0


# ---------------------------------------------------------------------------
# Fetching the two halves
# ---------------------------------------------------------------------------


def _call_json(
    call_mcp: Callable[[str, dict], str], tool: str, arguments: dict, subject: str
) -> Any:
    """Call one MCP tool and parse its JSON, failing in the caller's language.

    ``subject`` names what was being fetched — the message reaches a planner
    looking at a dialog, for whom "getOptimizedShift failed" means nothing.
    """
    raw = call_mcp(tool, arguments)
    try:
        payload = json.loads(raw)
    except (TypeError, json.JSONDecodeError) as exc:
        raise ValidationError(f"{subject} came back in a form this check cannot read.") from exc
    if isinstance(payload, dict) and "error" in payload and len(payload) == 1:
        logger.warning("MCP tool %s failed: %s", tool, payload["error"])
        raise ValidationError(f"{subject} could not be loaded: {payload['error']}")
    return payload


def collect(
    call_mcp: Callable[[str, dict], str], result_id: str
) -> tuple[dict, dict, dict[str, str]]:
    """Fetch the proposed plan and the rules it has to hold against.

    Returns ``(rules, result, capability_names)`` — the ``preparePlan`` TaskDTO
    for the plan's own period, the stored optimizer result's ``result`` payload,
    and a capability id → name map, since the TaskDTO carries qualification ids
    only and "missing 3f2a…" tells a planner nothing.
    """
    # `resultId`, not `result_id`: MCP tool arguments carry the OpenAPI
    # parameter names verbatim, and this path parameter is camelCase in the spec.
    stored = _call_json(call_mcp, RESULT_TOOL, {"resultId": result_id}, "The proposed plan")
    if not isinstance(stored, dict):
        raise ValidationError(f"No optimizer result '{result_id}'.")
    result = stored.get("result") or stored
    period = result.get("planning_period") or {}
    if not period.get("start_date") or not period.get("end_date"):
        raise ValidationError("The stored result has no planning period to check against.")

    rules = _call_json(
        call_mcp,
        PREPARE_TOOL,
        {"start_date": period["start_date"], "end_date": period["end_date"]},
        "The rules for that period",
    )
    if not isinstance(rules, dict) or "employees" not in rules:
        raise ValidationError("Could not load the current rules for that period.")

    # Names are a nicety, not a requirement: a failure here costs readability,
    # not the check, so it must not fail the whole call.
    capability_names: dict[str, str] = {}
    try:
        # The endpoint pages at 50 by default; a ward's whole catalogue is small.
        catalog = _call_json(
            call_mcp, CAPABILITY_TOOL, {"limit": 500}, "The qualification list"
        )
        rows = catalog.get("data") if isinstance(catalog, dict) else catalog
        for row in rows or []:
            if isinstance(row, dict) and row.get("id"):
                capability_names[row["id"]] = row.get("name") or row["id"]
    except Exception:
        logger.warning("Could not load capability names for the validation report", exc_info=True)

    return rules, result, capability_names


# ---------------------------------------------------------------------------
# The plan, normalised
# ---------------------------------------------------------------------------


@dataclass
class Assignment:
    employee_id: str
    day: date
    shift_id: str
    workstation_id: str | None
    # History only: minutes called in on an on-call duty (legal.working_hours).
    called_in_minutes: int | None = None


def _assignments(result: dict) -> list[Assignment]:
    """One row per (employee, day) the plan puts someone on a shift.

    ``employee_plans`` is the authoritative side — it is what the scheduler
    page edits — and ``schedule`` is the same data grouped the other way.
    Prefer the former, fall back to the latter for results written before it
    existed. Rows without a shift ('free', 'unassigned') are not assignments.
    """
    rows: list[Assignment] = []
    for plan in result.get("employee_plans") or []:
        for entry in plan.get("daily_plan") or []:
            if entry.get("status") != "assigned" or not entry.get("shift_id"):
                continue
            try:
                day = _parse_date(entry["date"])
            except (KeyError, ValueError):
                continue
            rows.append(
                Assignment(
                    employee_id=plan.get("employee_id", ""),
                    day=day,
                    shift_id=entry["shift_id"],
                    workstation_id=entry.get("workstation_id"),
                )
            )
    if rows:
        return rows

    for day_entry in result.get("schedule") or []:
        for shift in day_entry.get("shifts") or []:
            for assignment in shift.get("assigned_dates") or []:
                try:
                    day = _parse_date(assignment.get("date") or day_entry["date"])
                except (KeyError, ValueError):
                    continue
                rows.append(
                    Assignment(
                        employee_id=assignment.get("employee_id", ""),
                        day=day,
                        shift_id=shift.get("shift_id", ""),
                        workstation_id=assignment.get("workstation_id"),
                    )
                )
    return rows


def skills_on(employee: dict, day: date | None = None) -> set[str]:
    """The capabilities an employee holds on ``day``: their ``skills`` without
    those whose ``skill_expiry`` (last valid date, like the solver's) has passed.
    Without a day, every skill they hold."""
    held = set(employee.get("skills") or [])
    if day is None:
        return held
    for skill, last in (employee.get("skill_expiry") or {}).items():
        try:
            if day > _parse_date(last):
                held.discard(skill)
        except (TypeError, ValueError):
            continue
    return held


def blocked_on(employee: dict) -> set[tuple[str, str]]:
    """``(date, shift_id)`` pairs the employee's recurring availability rules out."""
    return {
        (row.get("date"), row.get("shift_id"))
        for row in employee.get("blocked_shifts") or []
        if isinstance(row, dict)
    }


def compat_gap(employee: dict, workstation: dict, capabilities: dict, day: date | None = None) -> int | None:
    """Skill match between one employee and one workstation, with the solver's
    downgrade rule.

    A requirement is met by holding the capability, or by holding a
    higher-level one in the same ``skill_group`` (which the solver penalises
    but allows). The return value is the total number of levels over-qualified
    — 0 for an exact match — or ``None`` when the pair is incompatible, which
    is a hard breach. Shared with repair.py, which has to ask the same question
    about assignments that do not exist yet.
    """
    held = skills_on(employee, day)
    total_gap = 0
    for required in workstation.get("required_skills") or []:
        if required in held:
            continue
        group = (capabilities.get(required) or {}).get("skill_group")
        if group is None:
            return None
        required_level = (capabilities.get(required) or {}).get("level", 1)
        best: int | None = None
        for capability in held:
            info = capabilities.get(capability) or {}
            if info.get("skill_group") != group:
                continue
            level = info.get("level", 1)
            if level >= required_level:
                gap = level - required_level
                best = gap if best is None else min(best, gap)
        if best is None:
            return None
        total_gap += best
    return total_gap


# ---------------------------------------------------------------------------
# The checks
# ---------------------------------------------------------------------------


def absence_weeks(employee: dict, start: date, end: date) -> float:
    """Weeks of contract hours the employee's `absence_days` stand for, as the
    solver credits them: a fifth of a week per absent Monday–Friday, never more
    than the part of that week inside start … end."""
    absent = set()
    for raw in employee.get("absence_days") or []:
        try:
            absent.add(_parse_date(raw))
        except (TypeError, ValueError):
            continue
    weeks: dict[date, int] = defaultdict(int)
    for day in absent:
        if start <= day <= end and day.weekday() < 5:
            weeks[day - timedelta(days=day.weekday())] += 1
    return sum(
        min(away / 5, ((min(end, monday + timedelta(days=6)) - max(start, monday)).days + 1) / 7)
        for monday, away in weeks.items()
    )


class _Validator:
    """One validation run: the rules, the plan, and the findings between them.

    Each ``_check_*`` method mirrors one constraint of the CP-SAT model. Where
    the solver makes a rule soft (a penalty it may pay), the finding is a
    warning rather than an error — a plan that leaves a workstation one person
    short is worth seeing, but it is not invalid.
    """

    def __init__(
        self, rules: dict, result: dict, capability_names: dict[str, str] | None = None
    ) -> None:
        self.rules = rules
        self.result = result
        self.capability_names = capability_names or {}
        self.hours_by_employee: dict[str, float] = {}
        self.findings = _Findings()

        period = rules.get("planning_period") or result.get("planning_period") or {}
        try:
            self.start = _parse_date(period["start_date"])
            self.end = _parse_date(period["end_date"])
        except (KeyError, ValueError) as exc:
            raise ValidationError("The plan has no usable planning period.") from exc
        self.days = _date_range(self.start, self.end)
        self.holidays = _holidays(rules)

        cfg = dict(_DEFAULT_CONSTRAINTS)
        for key, value in (rules.get("constraints") or {}).items():
            if key in cfg and value is not None:
                cfg[key] = value
        self.cfg = cfg
        # Labor law (legal.py), reported apart from the ward's own rules.
        self.legal = legal.rules_for(cfg["labor_law_profile"], cfg["labor_law_averaging_weeks"])
        self.legal_findings = _Findings()

        self.employees = {e["id"]: e for e in rules.get("employees") or []}
        self.shifts = {s["id"]: s for s in rules.get("shifts") or []}
        self.workstations = {w["id"]: w for w in rules.get("workstations") or []}
        self.capabilities = {c["id"]: c for c in rules.get("capabilities") or []}
        # The ward's skill-mix and pairing rules (skill_mix.py, shared with the solver).
        self.mix_rules, self.pair_rules = skill_mix.parse(rules)

        self.shift_wt = {
            (s["id"], wt["weekday"]): wt
            for s in self.shifts.values()
            for wt in s.get("weekday_times") or []
        }

        self.assignments = _assignments(result)
        # Who this run actually covered. A plan can be calculated for a subset of
        # the ward ("All Employees" on the scheduler page), while preparePlan
        # always describes the whole of it — so per-person checks that would
        # otherwise fire for everyone who simply wasn't in the run are scoped to
        # the people the result itself mentions.
        self.scope_ids = (
            {
                plan.get("employee_id")
                for plan in result.get("employee_plans") or []
                if plan.get("employee_id")
            }
            or {a.employee_id for a in self.assignments}
            or set(self.employees)
        )
        # (employee, day) -> assignments, so double bookings are visible rather
        # than silently collapsed.
        self.by_emp_day: dict[tuple[str, date], list[Assignment]] = defaultdict(list)
        self.days_by_employee: dict[str, set[date]] = defaultdict(set)
        for a in self.assignments:
            self.by_emp_day[(a.employee_id, a.day)].append(a)
            self.days_by_employee[a.employee_id].add(a.day)

        # The confirmed roster just before the period (preparePlan's
        # `history`): never checked itself, but its recovery days, rest and
        # running streaks bind the period's first days — as in the solver.
        self.history: list[Assignment] = []
        for row in rules.get("history") or []:
            try:
                day = _parse_date(row["date"])
            except (KeyError, ValueError):
                continue
            if day < self.start and row.get("employee_id") and row.get("shift_id"):
                self.history.append(
                    Assignment(row["employee_id"], day, row["shift_id"], None, row.get("called_in_minutes"))
                )
        self.history_by_emp_day: dict[tuple[str, date], list[Assignment]] = defaultdict(list)
        self.history_days: dict[str, set[date]] = defaultdict(set)
        for a in self.history:
            self.history_by_emp_day[(a.employee_id, a.day)].append(a)
            self.history_days[a.employee_id].add(a.day)
        # The confirmed roster after the period, to the end of its month
        # (preparePlan's `later_shifts`): never checked itself either, but it
        # binds the period's last days, as `history` binds the first.
        self.later: list[Assignment] = []
        for row in rules.get("later_shifts") or []:
            try:
                day = _parse_date(row["date"])
            except (KeyError, ValueError):
                continue
            if day > self.end and row.get("employee_id") and row.get("shift_id"):
                self.later.append(
                    Assignment(row["employee_id"], day, row["shift_id"], None, row.get("called_in_minutes"))
                )
        self.later_by_emp_day: dict[tuple[str, date], list[Assignment]] = defaultdict(list)
        self.later_days: dict[str, set[date]] = defaultdict(set)
        for a in self.later:
            self.later_by_emp_day[(a.employee_id, a.day)].append(a)
            self.later_days[a.employee_id].add(a.day)

    # -- naming ------------------------------------------------------------

    def _emp_name(self, employee_id: str) -> str:
        return (self.employees.get(employee_id) or {}).get("name") or employee_id

    def _shift_name(self, shift_id: str) -> str:
        return (self.shifts.get(shift_id) or {}).get("name") or shift_id

    def _capability_name(self, capability_id: str) -> str:
        return self.capability_names.get(capability_id, capability_id)

    def _ws_name(self, workstation_id: str | None) -> str:
        if not workstation_id:
            return "—"
        return (self.workstations.get(workstation_id) or {}).get("name") or workstation_id

    def _where(self, a: Assignment) -> str:
        return (
            f"{self._emp_name(a.employee_id)} · {a.day.isoformat()} · "
            f"{self._shift_name(a.shift_id)} · {self._ws_name(a.workstation_id)}"
        )

    # -- entry point -------------------------------------------------------

    def run(self) -> list[Finding]:
        self._check_known_entities()
        self._check_period()
        self._check_one_shift_per_day()
        self._check_eligibility()
        self._check_skills()
        self._check_staffing()
        self._check_skill_mix()
        self._check_recovery_days()
        self._check_night_blocks()
        self._check_weekly_days()
        self._check_min_rest()
        self._check_consecutive_days()
        self._check_personal_limits()
        self._check_preferences()
        self._check_fixed_assignments()
        self._check_hours()
        self._check_legal()
        return self.findings.all()

    # -- the rules ---------------------------------------------------------

    def _check_known_entities(self) -> None:
        """Ids in the plan that no longer exist in the configuration.

        A plan outlives the data it was built from: someone deletes a
        workstation, and the stored result still points at it.
        """
        for a in self.assignments:
            if a.employee_id not in self.employees:
                self.findings.add(
                    "unknown_employee", SEVERITY_ERROR,
                    "Assigned to someone who is no longer in the plan's staff list",
                    "The plan assigns an employee the current configuration does not "
                    "contain — they were removed, or excluded from this planning run.",
                    f"{a.employee_id} · {a.day.isoformat()}",
                    cells=[(a.employee_id, a.day)],
                )
            if a.shift_id not in self.shifts:
                self.findings.add(
                    "unknown_shift", SEVERITY_ERROR,
                    "Assigned to a shift that no longer exists",
                    "The plan uses a shift the current configuration does not contain.",
                    f"{self._emp_name(a.employee_id)} · {a.day.isoformat()} · {a.shift_id}",
                    cells=[(a.employee_id, a.day)],
                )
            if a.workstation_id and a.workstation_id not in self.workstations:
                self.findings.add(
                    "unknown_workstation", SEVERITY_ERROR,
                    "Assigned to a deactivated or deleted workstation",
                    "The plan uses a workstation that is not planned any more — it was "
                    "deactivated, deleted, or has no active shifts.",
                    f"{self._emp_name(a.employee_id)} · {a.day.isoformat()} · {a.workstation_id}",
                    cells=[(a.employee_id, a.day)],
                )

    def _check_period(self) -> None:
        for a in self.assignments:
            if not (self.start <= a.day <= self.end):
                self.findings.add(
                    "outside_period", SEVERITY_ERROR,
                    "Assignment outside the planning period",
                    f"The plan covers {self.start.isoformat()} to {self.end.isoformat()}; "
                    "these assignments fall outside it.",
                    self._where(a),
                    cells=[(a.employee_id, a.day)],
                )

    def _check_one_shift_per_day(self) -> None:
        """Hard: at most one shift per employee per day (optimizer rule 3)."""
        for (employee_id, day), rows in self.by_emp_day.items():
            if len(rows) > 1:
                shifts = ", ".join(sorted({self._shift_name(r.shift_id) for r in rows}))
                self.findings.add(
                    "double_booking", SEVERITY_ERROR,
                    "Two shifts on the same day",
                    "Nobody may work more than one shift a day.",
                    f"{self._emp_name(employee_id)} · {day.isoformat()} · {shifts}",
                    cells=[(employee_id, day)],
                )

    def _check_eligibility(self) -> None:
        """Hard: the conditions under which the solver creates a variable at all
        — the shift runs that weekday, the employee may work it and is not
        away, the workstation runs that shift and is open."""
        for a in self.assignments:
            employee = self.employees.get(a.employee_id)
            shift = self.shifts.get(a.shift_id)
            if employee is None or shift is None:
                continue  # Already reported as an unknown entity.

            weekday = _weekday(a.day, self.holidays)
            if (a.shift_id, weekday) not in self.shift_wt:
                self.findings.add(
                    "shift_not_operating", SEVERITY_ERROR,
                    "Shift scheduled on a weekday it does not run",
                    "A shift only exists on the weekdays it has times configured for.",
                    self._where(a),
                    cells=[(a.employee_id, a.day)],
                )

            if a.shift_id not in set(employee.get("available_shifts") or []):
                self.findings.add(
                    "shift_not_available", SEVERITY_ERROR,
                    "Assigned to a shift the employee does not work",
                    "Employees may only be given shifts on their available-shifts list.",
                    self._where(a),
                    cells=[(a.employee_id, a.day)],
                )

            if (a.day.isoformat(), a.shift_id) in blocked_on(employee):
                self.findings.add(
                    "shift_blocked", SEVERITY_ERROR,
                    "Assigned to a shift the employee does not work that day",
                    "The employee's recurring availability rules this shift out on this day.",
                    self._where(a),
                    cells=[(a.employee_id, a.day)],
                )

            if a.day.isoformat() in set(employee.get("unavailability") or []):
                self.findings.add(
                    "employee_unavailable", SEVERITY_ERROR,
                    "Assigned on a day the employee is away",
                    "The employee has a hard absence on this date.",
                    self._where(a),
                    cells=[(a.employee_id, a.day)],
                )

            workstation = self.workstations.get(a.workstation_id or "")
            if workstation is None:
                continue

            if a.shift_id not in set(workstation.get("operating_shifts") or []):
                self.findings.add(
                    "workstation_shift_mismatch", SEVERITY_ERROR,
                    "Workstation does not run this shift",
                    "A workstation can only be staffed during the shifts it operates.",
                    self._where(a),
                    cells=[(a.employee_id, a.day)],
                )

            if workstation_closed(workstation, a.day):
                self.findings.add(
                    "workstation_unavailable", SEVERITY_ERROR,
                    "Workstation is closed on this date",
                    "The workstation is deactivated, or has a closure period covering this day.",
                    self._where(a),
                    cells=[(a.employee_id, a.day)],
                )

    def _compat_gap(self, employee_id: str, workstation_id: str, day: date | None = None) -> int | None:
        return compat_gap(
            self.employees.get(employee_id) or {},
            self.workstations.get(workstation_id) or {},
            self.capabilities,
            day,
        )

    def _check_skills(self) -> None:
        """Hard: an employee may only staff a workstation whose required skills
        they cover (directly, or by a same-group downgrade)."""
        for a in self.assignments:
            if not a.workstation_id or a.workstation_id not in self.workstations:
                continue
            if a.employee_id not in self.employees:
                continue
            gap = self._compat_gap(a.employee_id, a.workstation_id, a.day)
            if gap is None and self._compat_gap(a.employee_id, a.workstation_id) is not None:
                employee = self.employees[a.employee_id]
                expired = sorted(set(employee.get("skills") or []) - skills_on(employee, a.day))
                self.findings.add(
                    "capability_expired", SEVERITY_ERROR,
                    "Relies on a qualification that has expired",
                    "The employee held what the workstation requires, but it was only "
                    "valid until a date before this one (e.g. a lapsed certificate).",
                    f"{self._where(a)} — {', '.join(self._capability_name(c) for c in expired)} expired",
                    cells=[(a.employee_id, a.day)],
                )
            elif gap is None:
                held = set(self.employees[a.employee_id].get("skills") or [])
                missing = sorted(
                    self._capability_name(c)
                    for c in (self.workstations[a.workstation_id].get("required_skills") or [])
                    if c not in held
                )
                self.findings.add(
                    "missing_skills", SEVERITY_ERROR,
                    "Staffed by someone without the required qualification",
                    "The workstation requires capabilities the employee does not hold "
                    "and cannot cover from a higher level in the same skill group.",
                    f"{self._where(a)} — missing {', '.join(missing) or 'a required skill'}",
                    cells=[(a.employee_id, a.day)],
                )
            elif gap > 0:
                self.findings.add(
                    "skill_downgrade", SEVERITY_WARNING,
                    "Covered by a higher qualification than needed",
                    "Allowed, but the solver penalises it: someone over-qualified is "
                    "tied up where a lower level would do.",
                    self._where(a),
                    cells=[(a.employee_id, a.day)],
                )

    def _check_skill_mix(self) -> None:
        """The ward's skill-mix and pairing rules: hard ones are errors (the
        solver would never break them), soft ones warnings (it breaks them only
        to fill a slot)."""
        if not self.mix_rules and not self.pair_rules:
            return
        skills = {eid: set(e.get("skills") or []) for eid, e in self.employees.items()}
        rows = [(a.employee_id, a.day.isoformat(), a.shift_id, a.workstation_id) for a in self.assignments]
        for breach in skill_mix.check(
            self.mix_rules, self.pair_rules, rows, skills, skill_mix.catalog_of(self.rules),
            self._emp_name, self._shift_name, lambda w: self._ws_name(w) if w else "",
            skills_on=lambda e, day: skills_on(self.employees[e], _parse_date(day)) if e in self.employees else set(),
        ):
            pairing = breach.kind in skill_mix.PAIR_KINDS
            rule = ("pairing" if pairing else "skill_mix") + ("" if breach.hard else "_soft")
            title = (
                ("Pairing rule broken" if pairing else "Skill mix not met")
                + ("" if breach.hard else " (soft rule)")
            )
            detail = (
                "Who works with whom: a trainee beside their mentor, two people together or apart."
                if pairing else
                "Who has to be on a shift: enough of one qualification, or not too many of another."
            )
            self.findings.add(rule, SEVERITY_ERROR if breach.hard else SEVERITY_WARNING, title, detail, breach.text)

    def _check_staffing(self) -> None:
        """Per-shift and per-workstation staffing bands.

        Maximums are hard in the solver; minimums are a penalty it may choose to
        pay, so a shortfall is a warning, not a breach.
        """
        per_shift: dict[tuple[date, str], int] = defaultdict(int)
        per_ws: dict[tuple[date, str, str], int] = defaultdict(int)
        for a in self.assignments:
            per_shift[(a.day, a.shift_id)] += 1
            if a.workstation_id:
                per_ws[(a.day, a.shift_id, a.workstation_id)] += 1

        for day in self.days:
            weekday = _weekday(day, self.holidays)
            for shift_id, shift in self.shifts.items():
                weekday_time = self.shift_wt.get((shift_id, weekday))
                if weekday_time is None:
                    continue
                staffed = per_shift.get((day, shift_id), 0)
                minimum = weekday_time.get("min_employees") or 0
                maximum = weekday_time.get("max_employees")
                label = f"{day.isoformat()} · {shift.get('name', shift_id)}"
                if maximum is not None and staffed > maximum:
                    self.findings.add(
                        "shift_over_max", SEVERITY_ERROR,
                        "More people on a shift than it allows",
                        "A shift's max_employees for that weekday is a hard limit.",
                        f"{label} — {staffed} of at most {maximum}",
                    )
                # With every station that runs the shift closed, there is nowhere
                # to put anyone, so the shift's own minimum does not apply.
                open_somewhere = any(
                    shift_id in set(w.get("operating_shifts") or []) and not workstation_closed(w, day)
                    for w in self.workstations.values()
                )
                if minimum and staffed < minimum and open_somewhere:
                    self.findings.add(
                        "shift_under_min", SEVERITY_WARNING,
                        "Shift below its minimum staffing",
                        "The solver treats the minimum as a strong penalty rather than a "
                        "hard rule, so it under-staffs when nobody eligible is left.",
                        f"{label} — {staffed} of {minimum} needed",
                    )

                for workstation_id, workstation in self.workstations.items():
                    if shift_id not in set(workstation.get("operating_shifts") or []):
                        continue
                    if workstation_closed(workstation, day):
                        continue
                    staffed_ws = per_ws.get((day, shift_id, workstation_id), 0)
                    ws_min = workstation.get("min_employees")
                    ws_min = 1 if ws_min is None else ws_min
                    ws_max = workstation.get("max_employees")
                    ws_label = (
                        f"{day.isoformat()} · {shift.get('name', shift_id)} · "
                        f"{workstation.get('name', workstation_id)}"
                    )
                    if ws_max is not None and staffed_ws > ws_max:
                        self.findings.add(
                            "workstation_over_max", SEVERITY_ERROR,
                            "More people at a workstation than it allows",
                            "A workstation's max_employees is a hard limit.",
                            f"{ws_label} — {staffed_ws} of at most {ws_max}",
                        )
                    if ws_min and staffed_ws < ws_min:
                        self.findings.add(
                            "workstation_under_min", SEVERITY_WARNING,
                            "Workstation below its minimum staffing",
                            "Left short by the solver — a penalty it paid, usually because "
                            "nobody qualified was still available.",
                            f"{ws_label} — {staffed_ws} of {ws_min} needed",
                        )

    def _block_night(self, shift_id: str) -> bool:
        """A night shift that may be worked several nights in a row, with the
        recovery days after the last one (max_consecutive_nights > 1)."""
        shift = self.shifts.get(shift_id) or {}
        return bool(
            (self.cfg["max_consecutive_nights"] or 1) > 1
            and shift.get("is_night_shift") and legal.needs_rest(legal.duty_type(shift))
        )

    def _night_on(self, employee_id: str, day: date) -> bool:
        rows = (
            self.by_emp_day.get((employee_id, day))
            or self.history_by_emp_day.get((employee_id, day))
            or self.later_by_emp_day.get((employee_id, day), [])
        )
        return any(self._block_night(a.shift_id) for a in rows)

    def _check_night_blocks(self) -> None:
        """Hard: no more than max_consecutive_nights nights in a row, counting
        a block already running at the period start."""
        limit = self.cfg["max_consecutive_nights"] or 1
        if limit <= 1:
            return
        for employee_id, worked in self.days_by_employee.items():
            for day in sorted(worked | self.later_days.get(employee_id, set())):
                if not self._night_on(employee_id, day):
                    continue
                run = 1
                while self._night_on(employee_id, day - timedelta(days=run)):
                    run += 1
                # A run wholly outside the period is not this plan's to answer for.
                if run > limit and day - timedelta(days=run - 1) <= self.end:
                    self.findings.add(
                        "max_consecutive_nights", SEVERITY_ERROR,
                        "Too many night shifts in a row",
                        f"At most {limit} night shifts in a row, then the recovery days.",
                        f"{self._emp_name(employee_id)} — night {run} in a row on {day.isoformat()}",
                        cells=[(employee_id, day)],
                    )

    def _check_recovery_days(self) -> None:
        """Hard: forced rest after a shift — ``free_days_after_shift``, or the
        tenant's ``night_shift_recovery_days`` for night shifts, whichever is
        larger. Inside a block of nights it follows the last one."""
        night_recovery = self.cfg["night_shift_recovery_days"] or 0
        for a in [*self.history, *self.assignments]:
            shift = self.shifts.get(a.shift_id)
            # No weekday time: a history row on a day the shift no longer runs
            # still owes the night recovery, as in the solver.
            weekday_time = self.shift_wt.get((a.shift_id, _weekday(a.day, self.holidays))) or {}
            if shift is None:
                continue
            night = shift.get("is_night_shift") and legal.needs_rest(legal.duty_type(shift))
            recovery = max(
                weekday_time.get("free_days_after_shift") or 0,
                night_recovery if night else 0,
            )
            for offset in range(1, recovery + 1):
                following = a.day + timedelta(days=offset)
                # Confirmed on both sides of the plan: nothing it decides.
                if following > self.end and a.day < self.start:
                    break
                if self._block_night(a.shift_id) and self._night_on(a.employee_id, following):
                    if offset == 1:
                        break  # the block goes on: the next night owes the recovery
                rows = self.by_emp_day if following <= self.end else self.later_by_emp_day
                for other in rows.get((a.employee_id, following), []):
                    self.findings.add(
                        "recovery_day_violation", SEVERITY_ERROR,
                        "Working during a required recovery day",
                        f"{self._shift_name(a.shift_id)} owes {recovery} free day(s) "
                        "afterwards before the next shift.",
                        f"{self._emp_name(a.employee_id)} — {self._shift_name(a.shift_id)} on "
                        f"{a.day.isoformat()}, then {self._shift_name(other.shift_id)} on "
                        f"{following.isoformat()}",
                    cells=[(a.employee_id, a.day), (a.employee_id, following)],
                )

    def _check_weekly_days(self) -> None:
        """Hard: maximum working days per calendar week, Monday to Sunday.

        As in the solver: the days of a week the period starts in that were
        worked before it (history) count toward that week.
        """
        limit = self.cfg["max_working_days_per_week"] or 0
        if limit <= 0:
            return
        mondays = sorted({d - timedelta(days=d.weekday()) for d in self.days})
        for employee_id, worked in self.days_by_employee.items():
            before = self.history_days.get(employee_id, set()) | self.later_days.get(employee_id, set())
            for monday in mondays:
                week = [monday + timedelta(days=i) for i in range(7)]
                days_worked = sum(1 for day in week if day in worked or day in before)
                if days_worked > limit:
                    self.findings.add(
                        "max_weekly_days", SEVERITY_ERROR,
                        "More working days in a week than allowed",
                        f"At most {limit} working days per calendar week (Monday to "
                        "Sunday), counting days worked before the period.",
                        f"{self._emp_name(employee_id)} — {days_worked} days in the week of "
                        f"{monday.isoformat()}",
                    cells=self._worked(employee_id, week),
                )

    def _rest_pairs(self) -> Iterable[tuple[str, date, Assignment, date, Assignment, float]]:
        """Every two shifts of one person close enough to matter: (employee,
        day, shift, later day, shift, hours between them). At least one of the
        two is planned; the other may lie in the roster around the period. A
        long duty can leave too little rest even two days on."""
        rows: dict[tuple[str, date], list[Assignment]] = {
            **self.history_by_emp_day, **self.later_by_emp_day, **self.by_emp_day,
        }
        for (employee_id, day), firsts in sorted(rows.items(), key=lambda item: item[0]):
            for gap in (1, 2, 3):
                following = day + timedelta(days=gap)
                if not (self.start <= day <= self.end or self.start <= following <= self.end):
                    continue
                for first in firsts:
                    first_time = self.shift_wt.get((first.shift_id, _weekday(day, self.holidays)))
                    if first_time is None:
                        continue
                    end = _minutes(first_time["end_time"])
                    if end <= _minutes(first_time["start_time"]):
                        end += 24 * 60  # runs into the next day
                    for second in rows.get((employee_id, following), []):
                        second_time = self.shift_wt.get((second.shift_id, _weekday(following, self.holidays)))
                        if second_time is None:
                            continue
                        rest = (gap * 24 * 60 - end + _minutes(second_time["start_time"])) / 60.0
                        yield employee_id, day, first, following, second, rest

    def _recovers(self, a: Assignment) -> int:
        """Free days owed after this shift."""
        shift = self.shifts.get(a.shift_id) or {}
        weekday_time = self.shift_wt.get((a.shift_id, _weekday(a.day, self.holidays))) or {}
        night = shift.get("is_night_shift") and legal.needs_rest(legal.duty_type(shift))
        return max(
            weekday_time.get("free_days_after_shift") or 0,
            (self.cfg["night_shift_recovery_days"] or 0) if night else 0,
        )

    def _check_min_rest(self) -> None:
        """Hard: minimum rest between two shifts.

        Where the earlier one owes recovery days that cover the later, the
        recovery finding says so already — except between nights of one block.
        """
        min_rest = self.cfg["min_rest_hours"] or 0
        if min_rest <= 0:
            return
        for employee_id, day, first, following, second, rest in self._rest_pairs():
            covered = (following - day).days <= self._recovers(first)
            if covered and not (self._block_night(first.shift_id) and self._block_night(second.shift_id)):
                continue
            if not (
                legal.needs_rest(legal.duty_type(self.shifts.get(first.shift_id)))
                and legal.needs_rest(legal.duty_type(self.shifts.get(second.shift_id)))
            ):
                continue  # on call from home is rest time
            if rest < min_rest and not self._legal_rest_breach(employee_id, following, rest):
                self.findings.add(
                    "min_rest", SEVERITY_ERROR,
                    "Too little rest between two shifts",
                    f"At least {min_rest:g} hours are required between the end of one "
                    "shift and the start of the next.",
                    f"{self._emp_name(employee_id)} — {self._shift_name(first.shift_id)} "
                    f"on {day.isoformat()} to {self._shift_name(second.shift_id)} on "
                    f"{following.isoformat()}: {rest:.1f} h",
                    cells=[(employee_id, day), (employee_id, following)],
                )

    def _check_consecutive_days(self) -> None:
        """Hard: maximum consecutive working days."""
        limit = self.cfg["max_consecutive_days"] or 0
        if limit <= 0:
            return
        for employee_id, days in self.days_by_employee.items():
            # A streak already running before the period counts; one that
            # ends before it is not this plan's to answer for.
            worked = sorted(
                days | self.history_days.get(employee_id, set()) | self.later_days.get(employee_id, set())
            )
            streak_start = None
            previous = None
            for day in [*worked, None]:
                if previous is not None and (day is None or day != previous + timedelta(days=1)):
                    length = (previous - streak_start).days + 1
                    if length > limit and previous >= self.start and streak_start <= self.end:
                        self.findings.add(
                            "max_consecutive_days", SEVERITY_ERROR,
                            "Too many days worked in a row",
                            f"At most {limit} consecutive working days are allowed.",
                            f"{self._emp_name(employee_id)} — {length} days, "
                            f"{streak_start.isoformat()}…{previous.isoformat()}",
                        )
                    streak_start = day
                elif previous is None:
                    streak_start = day
                previous = day

    def _check_personal_limits(self) -> None:
        """The employee's own limits (preparePlan's employees[]): no night
        shifts is always an error; max nights / weekends per calendar month
        are errors in hard personal_limits_mode and warnings in soft, where the
        solver may go over to fill a slot. Preferred days off are soft and
        reported as a warning."""
        over_severity = (
            SEVERITY_ERROR if self.cfg["personal_limits_mode"] == "hard" else SEVERITY_WARNING
        )
        nights: dict[tuple[str, int, int], int] = defaultdict(int)
        weekends: dict[tuple[str, int, int], set[date]] = defaultdict(set)
        on_call: dict[tuple[str, int, int], int] = defaultdict(int)
        for a in self.assignments:
            employee = self.employees.get(a.employee_id) or {}
            shift = self.shifts.get(a.shift_id) or {}
            if shift.get("is_night_shift"):
                if employee.get("no_night_shifts"):
                    self.findings.add(
                        "personal_no_nights", SEVERITY_ERROR,
                        "Night shift for someone who does not work nights",
                        "Their personal limits rule out night shifts.",
                        f"{self._emp_name(a.employee_id)} — {self._shift_name(a.shift_id)} "
                        f"on {a.day.isoformat()}",
                    cells=[(a.employee_id, a.day)],
                )
            self._count_duty(a, nights, on_call)
            if _weekend_key(a.day, self.holidays) is not None:
                saturday = _weekend_key(a.day, self.holidays)
                weekends[(a.employee_id, saturday.year, saturday.month)].add(saturday)
            if str(a.day.weekday()) in (employee.get("preferred_days_off") or []):
                self.findings.add(
                    "personal_preferred_day_off", SEVERITY_WARNING,
                    "Working on a preferred day off",
                    "The employee would rather have this weekday off (a preference, "
                    "not a rule).",
                    f"{self._emp_name(a.employee_id)} — {a.day.isoformat()}",
                    cells=[(a.employee_id, a.day)],
                )
        # The rest of the month, confirmed outside the period, counts too — for
        # the months this plan adds something to, as in the solver.
        earlier_nights: dict[tuple[str, int, int], int] = defaultdict(int)
        earlier_on_call: dict[tuple[str, int, int], int] = defaultdict(int)
        earlier_weekends: dict[tuple[str, int, int], set[date]] = defaultdict(set)
        for a in [*self.history, *self.later]:
            self._count_duty(a, earlier_nights, earlier_on_call)
            saturday = _weekend_key(a.day, self.holidays)
            if saturday:
                earlier_weekends[(a.employee_id, saturday.year, saturday.month)].add(saturday)
        for counts, earlier in ((nights, earlier_nights), (on_call, earlier_on_call)):
            for key in counts:
                counts[key] += earlier.get(key, 0)
        for (employee_id, year, month), count in sorted(on_call.items()):
            limit = (self.employees.get(employee_id) or {}).get("max_on_call_per_month")
            if limit is not None and count > limit:
                self.findings.add(
                    "personal_max_on_call", over_severity,
                    "More on-call duties in a month than the person's limit",
                    "On-call duties per calendar month are capped per employee.",
                    f"{self._emp_name(employee_id)} — {count} on-call duties in "
                    f"{year}-{month:02d} (max {limit})",
                )
        for (employee_id, year, month), count in sorted(nights.items()):
            limit = (self.employees.get(employee_id) or {}).get("max_nights_per_month")
            if limit is not None and count > limit:
                self.findings.add(
                    "personal_max_nights", over_severity,
                    "More night shifts in a month than the person's limit",
                    "Night shifts per calendar month are capped per employee.",
                    f"{self._emp_name(employee_id)} — {count} nights in "
                    f"{year}-{month:02d} (max {limit})",
                    cells=self._worked(employee_id, [d for d in self.days if d.year == year and d.month == month], night=True),
                )
        for (employee_id, year, month), saturdays in sorted(weekends.items()):
            limit = (self.employees.get(employee_id) or {}).get("max_weekends_per_month")
            earlier = earlier_weekends.get((employee_id, year, month), set())
            # Only a weekend the plan adds can be its breach (as in the solver).
            added = saturdays - earlier
            saturdays = saturdays | earlier
            if limit is not None and added and len(saturdays) > limit:
                self.findings.add(
                    "personal_max_weekends", over_severity,
                    "More weekends in a month than the person's limit",
                    "Weekends worked (Saturday and/or Sunday) per calendar month are "
                    "capped per employee.",
                    f"{self._emp_name(employee_id)} — {len(saturdays)} weekends in "
                    f"{year}-{month:02d} (max {limit})",
                    cells=self._worked(employee_id, [d for d in self.days if d.year == year and d.month == month and _weekend_key(d, self.holidays) is not None]),
                )

    def _count_duty(self, a: Assignment, nights: dict, on_call: dict) -> None:
        shift = self.shifts.get(a.shift_id) or {}
        key = (a.employee_id, a.day.year, a.day.month)
        if legal.duty_type(shift) == "on_call":
            on_call[key] += 1
        elif shift.get("is_night_shift"):
            nights[key] += 1

    def _check_preferences(self) -> None:
        """Soft: the days people asked to have off. Never a breach — the solver
        pays a penalty and moves on — but a planner wants to see them."""
        for employee_id, employee in self.employees.items():
            if employee_id not in self.scope_ids:
                continue
            for preference in employee.get("preferred_off") or []:
                try:
                    day = _parse_date(preference["date"])
                except (KeyError, ValueError):
                    continue
                shift_id = preference.get("shift_id")
                for a in self.by_emp_day.get((employee_id, day), []):
                    if shift_id and a.shift_id != shift_id:
                        continue
                    self.findings.add(
                        "preferred_off_violated", SEVERITY_WARNING,
                        "Working on a day they asked to keep free",
                        "A soft preference the solver may override when it has to.",
                        self._where(a),
                    cells=[(a.employee_id, a.day)],
                )

    def _check_fixed_assignments(self) -> None:
        """Fixed assignments (rotation patterns write them) the plan does not
        keep. The solver keeps them before anything else, so one left out means
        a rule stood in the way — or someone edited the proposal by hand.

        Not a finding at all when the tenant has switched rotations off
        (`keep_fixed_assignments`): the solver was told to ignore them."""
        if not self.cfg.get("keep_fixed_assignments", True):
            return
        for employee_id, employee in self.employees.items():
            if employee_id not in self.scope_ids:
                continue
            for fixed in employee.get("fixed_shifts") or []:
                try:
                    day = _parse_date(fixed["date"])
                except (KeyError, ValueError):
                    continue
                if not (self.start <= day <= self.end):
                    continue
                shift_id = fixed.get("shift_id")
                worked = [a.shift_id for a in self.by_emp_day.get((employee_id, day), [])]
                if shift_id is None and worked:
                    detail = f"{self._shift_name(worked[0])} instead of the fixed day off"
                elif shift_id is not None and shift_id not in worked:
                    detail = (
                        f"{self._shift_name(worked[0])} instead of {self._shift_name(shift_id)}"
                        if worked else f"off instead of {self._shift_name(shift_id)}"
                    )
                else:
                    continue
                self.findings.add(
                    "fixed_assignment_not_kept", SEVERITY_WARNING,
                    "A fixed assignment is not kept",
                    "Fixed assignments — rotations, recurring commitments — come first in "
                    "the solver; one left out clashed with a rule or was edited by hand.",
                    f"{self._emp_name(employee_id)} · {day.isoformat()} — {detail}",
                    cells=[(employee_id, day)],
                )

    def _check_hours(self) -> None:
        """Soft: hours worked (net of breaks) against the employee's contract
        hours, prorated to the planning period the way the solver does it:
        weekly × days / 7, less what their absences account for."""
        if not self.days:
            return
        hours: dict[str, float] = defaultdict(float)
        for a in self.assignments:
            hours[a.employee_id] += self._net_hours(a.shift_id, a.day) or 0.0
        self.hours_by_employee = dict(hours)
        for employee_id, employee in self.employees.items():
            if employee_id not in self.scope_ids:
                continue
            weekly = employee.get("weekly_working_hours") or 0
            if weekly <= 0:
                continue
            target = weekly * (len(self.days) / 7.0 - absence_weeks(employee, self.start, self.end))
            actual = hours.get(employee_id, 0.0)
            deviation = actual - target
            # Two thresholds together: a relative one so small targets aren't
            # flagged for an hour, an absolute one so large ones aren't ignored.
            if abs(deviation) > max(8.0, target * 0.25):
                self.findings.add(
                    "hours_off_target", SEVERITY_WARNING,
                    "Well off the contract hours target",
                    "Weekly hours prorated to this planning period. The solver balances hours as a "
                    "soft objective, so a gap is a signal rather than a fault.",
                    f"{self._emp_name(employee_id)} — {actual:.1f} h against a target of "
                    f"{target:.1f} h ({deviation:+.1f} h)",
                )

    # -- labor law (legal.py) ----------------------------------------------

    def _person(self, employee_id: str, day: date):
        return legal.person_rules(self.legal, self.employees.get(employee_id) or {}, day)

    def _net_hours(self, shift_id: str, day: date, called_in_minutes: int | None = None) -> float | None:
        """Working hours of a shift that day, net of its break; an on-call duty
        counts only what was called in (0 while planning)."""
        weekday_time = self.shift_wt.get((shift_id, _weekday(day, self.holidays)))
        if weekday_time is None:
            return None
        shift = self.shifts.get(shift_id) or {}
        net = legal.net_hours(_duration_hours(weekday_time), shift.get("break_minutes"))
        return legal.working_hours(legal.duty_type(shift), net, called_in_minutes)

    def _legal_rest_breach(self, employee_id: str, day: date, rest: float) -> bool:
        """Whether a rest gap before `day` is too short by law — then the legal
        section reports it and the ward's rest rule stays quiet."""
        return bool(self.legal) and rest < self._person(employee_id, day).min_rest_hours

    def _legal(
        self, rule: str, title: str, detail: str, example: str, statute: str,
        cells: Iterable[tuple[str, date]] = (),
    ) -> None:
        self.legal_findings.add(rule, SEVERITY_ERROR, title, detail, example, statute, cells)

    def _worked(self, employee_id: str, days: Iterable[date], night: bool = False) -> list[tuple[str, date]]:
        """The employee-days among `days` the employee is planned on (only
        night shifts when `night`) — the cells a window or monthly rule points at."""
        out = []
        for day in days:
            rows = self.by_emp_day.get((employee_id, day), [])
            if night:
                rows = [r for r in rows if (self.shifts.get(r.shift_id) or {}).get("is_night_shift")]
            if rows:
                out.append((employee_id, day))
        return out

    def _check_legal(self) -> None:
        """Hard by law, as the solver holds them: day hours, protected groups'
        nights and Sundays, rest, the weekly average and the protected groups'
        weekly limits, and breaks in the shift definitions. Hours are net of
        the shift's break. A protected group is named by its law only."""
        if not self.legal:
            return
        self._check_legal_breaks()
        for a in self.assignments:
            if a.employee_id not in self.employees or a.shift_id not in self.shifts:
                continue
            person = self._person(a.employee_id, a.day)
            hours = self._net_hours(a.shift_id, a.day)
            limit, statute = legal.day_limit(person, legal.duty_type(self.shifts.get(a.shift_id)))
            if hours is not None and hours > limit + 1e-9:
                self._legal(
                    f"legal_day_hours_{statute}", f"More than {limit:g} hours in a day",
                    f"At most {limit:g} working hours a day (net of breaks).",
                    f"{self._where(a)} — {hours:g} h", statute,
                    cells=[(a.employee_id, a.day)],
                )
            if person.group is None:
                continue
            weekday_time = self.shift_wt.get((a.shift_id, _weekday(a.day, self.holidays)))
            if weekday_time and legal.touches_protected_night(weekday_time["start_time"], weekday_time["end_time"]):
                self._legal(
                    f"legal_protected_night_{person.night_statute}", "Protected-group rule: work between 20:00 and 06:00",
                    "This person may not work between 20:00 and 06:00.",
                    self._where(a), person.night_statute,
                    cells=[(a.employee_id, a.day)],
                )
            if legal.is_sunday_or_holiday(a.day, self.holidays):
                self._legal(
                    f"legal_protected_sunday_{person.sunday_statute}", "Protected-group rule: Sunday or public holiday",
                    "This person may not work on Sundays or public holidays.",
                    self._where(a), person.sunday_statute,
                    cells=[(a.employee_id, a.day)],
                )
        self._check_legal_rest()
        self._check_legal_sundays()
        self._check_legal_hour_windows()

    def _check_legal_breaks(self) -> None:
        """Once per shift the plan uses: its break is shorter than its length needs."""
        used = {a.shift_id for a in self.assignments}
        for shift_id, shift in self.shifts.items():
            if shift_id not in used:
                continue
            worst = None
            for wt in shift.get("weekday_times") or []:
                gross = _duration_hours(wt)
                need = legal.required_break_minutes(self.legal, gross, shift.get("break_minutes"))
                if need > (shift.get("break_minutes") or 0) and (worst is None or gross > worst[0]):
                    worst = (gross, need)
            if worst:
                self._legal(
                    "legal_break", "Shift break shorter than the law asks",
                    "30 minutes above 6 hours, 45 above 9 — set the shift's break on the Shifts page.",
                    f"{self._shift_name(shift_id)} — {worst[0]:g} h with {shift.get('break_minutes') or 0} min, "
                    f"needs {worst[1]} min",
                    legal.ARBZG_BREAK,
                )

    def _check_legal_rest(self) -> None:
        for employee_id, day, first, following, second, rest in self._rest_pairs():
            if not (
                legal.needs_rest(legal.duty_type(self.shifts.get(first.shift_id)))
                and legal.needs_rest(legal.duty_type(self.shifts.get(second.shift_id)))
            ):
                continue  # on-call time is rest time
            person = self._person(employee_id, following)
            if rest < person.min_rest_hours:
                self._legal(
                    f"legal_rest_{person.rest_statute}", f"Less than {person.min_rest_hours:g} hours of rest",
                    f"At least {person.min_rest_hours:g} hours between the end of one shift and the next.",
                    f"{self._emp_name(employee_id)} — {self._shift_name(first.shift_id)} on "
                    f"{day.isoformat()} to {self._shift_name(second.shift_id)} on "
                    f"{following.isoformat()}: {rest:.1f} h",
                    person.rest_statute,
                    cells=[(employee_id, day), (employee_id, following)],
                )

    def _check_legal_sundays(self) -> None:
        """ArbZG §11: enough free Sundays in the year, and a replacement rest
        day for every worked Sunday and weekday holiday whose deadline falls
        into the period. On-call duties are rest time and count for neither."""
        def working(rows: Iterable[Assignment]) -> dict[str, set[date]]:
            days: dict[str, set[date]] = defaultdict(set)
            for a in rows:
                if legal.needs_rest(legal.duty_type(self.shifts.get(a.shift_id))):
                    days[a.employee_id].add(a.day)
            return days

        planned, before = working(self.assignments), working(self.history)
        min_free = self.cfg["min_free_sundays_per_year"] or 0
        for employee_id in sorted(planned):
            if employee_id not in self.employees:
                continue
            already = self.employees[employee_id].get("sundays_worked") or {}
            sundays: dict[int, list[date]] = defaultdict(list)
            for day in sorted(planned[employee_id]):
                if day.weekday() == 6:
                    sundays[day.year].append(day)
            for year, worked in sundays.items():
                total = len(worked) + int(already.get(str(year)) or 0)
                most = legal.max_worked_sundays(year, min_free)
                if min_free > 0 and total > most:
                    self._legal(
                        "legal_free_sundays", f"Fewer than {min_free} free Sundays in the year",
                        f"At least {min_free} Sundays a year stay free, counting the confirmed roster.",
                        f"{self._emp_name(employee_id)} — {total} Sundays worked in {year} (max {most})",
                        legal.ARBZG_SUNDAY,
                        cells=[(employee_id, d) for d in worked],
                    )
            for day in legal.missing_rest_days(
                planned[employee_id] | before[employee_id], self.start, self.end, self.holidays,
            ):
                self._legal(
                    "legal_replacement_rest", "No replacement rest day after a Sunday or holiday",
                    "A worked Sunday is made up for by a free weekday within two weeks, a public "
                    "holiday on a weekday within eight.",
                    f"{self._emp_name(employee_id)} — worked {day.isoformat()}, no free weekday by "
                    f"{legal.rest_day_deadline(day, self.holidays).isoformat()}",
                    legal.ARBZG_SUNDAY,
                    cells=[(employee_id, day)],
                )

    def _check_legal_hour_windows(self) -> None:
        """The 48 h weekly average over the reference period (with history),
        a minor's 40 h / 5 days a calendar week, maternity's 90 h in 14 days.
        One finding per person and rule: the worst window."""
        hours: dict[str, dict[date, float]] = defaultdict(dict)
        for a in [*self.history, *self.assignments, *self.later]:
            h = self._net_hours(a.shift_id, a.day, a.called_in_minutes) if a.shift_id in self.shifts else None
            if h is not None:
                hours[a.employee_id][a.day] = hours[a.employee_id].get(a.day, 0.0) + h

        def total(employee_id: str, first: date, last: date) -> float:
            return sum(h for d, h in hours[employee_id].items() if first <= d <= last)

        window = self.legal.averaging_weeks * 7
        cap = self.legal.average_week_hours * self.legal.averaging_weeks
        for employee_id in sorted(hours):
            if employee_id not in self.employees:
                continue
            name = self._emp_name(employee_id)
            # Windows ending after the period count while they still hold planned days.
            last_later = max(self.later_days.get(employee_id, ()), default=self.end)
            ends = _date_range(self.start, last_later)
            worst = max(
                (
                    (total(employee_id, last - timedelta(days=window - 1), last), last)
                    for last in ends if last - timedelta(days=window - 1) <= self.end
                ),
                default=(0.0, None),
            )
            if worst[0] > cap + 1e-9:
                self._legal(
                    "legal_average", f"Over {self.legal.average_week_hours:g} hours a week on average",
                    f"On average at most {self.legal.average_week_hours:g} h a week over "
                    f"{self.legal.averaging_weeks} week(s), counting the confirmed roster before the period.",
                    f"{name} — {worst[0]:g} h in the {self.legal.averaging_weeks} week(s) to "
                    f"{worst[1].isoformat()} (max {cap:g} h)",
                    legal.ARBZG_AVERAGE,
                    cells=self._worked(
                        employee_id, [worst[1] - timedelta(days=i) for i in range(window)],
                    ),
                )
            for day in ends:
                if day - timedelta(days=13) > self.end:
                    break
                person = self._person(employee_id, day)
                if person.max_double_week_hours:
                    worked = total(employee_id, day - timedelta(days=13), day)
                    if worked > person.max_double_week_hours + 1e-9:
                        self._legal(
                            "legal_double_week", "Protected-group rule: hours in two weeks",
                            f"At most {person.max_double_week_hours:g} h in any two weeks.",
                            f"{name} — {worked:g} h in the 14 days to {day.isoformat()}",
                            legal.MUSCHG_HOURS,
                            cells=self._worked(employee_id, [day - timedelta(days=i) for i in range(14)]),
                        )
                        break
            for monday in sorted({d - timedelta(days=d.weekday()) for d in self.days}):
                person = self._person(employee_id, max(monday, self.start))
                sunday = monday + timedelta(days=6)
                if person.max_week_hours:
                    worked = total(employee_id, monday, sunday)
                    if worked > person.max_week_hours + 1e-9:
                        self._legal(
                            "legal_week_hours", "Protected-group rule: hours in a week",
                            f"At most {person.max_week_hours:g} h a calendar week.",
                            f"{name} — {worked:g} h in the week of {monday.isoformat()}",
                            legal.JARBSCHG_HOURS,
                            cells=self._worked(employee_id, [monday + timedelta(days=i) for i in range(7)]),
                        )
                if person.max_week_days:
                    days = sum(1 for d in hours[employee_id] if monday <= d <= sunday)
                    if days > person.max_week_days:
                        self._legal(
                            "legal_week_days", "Protected-group rule: days in a week",
                            f"At most {person.max_week_days} working days a calendar week.",
                            f"{name} — {days} days in the week of {monday.isoformat()}",
                            legal.JARBSCHG_WEEK,
                            cells=self._worked(employee_id, [monday + timedelta(days=i) for i in range(7)]),
                        )

    def legal_report(self) -> dict:
        if not self.legal:
            return {"profile": "none", "compliant": None, "error_count": 0, "findings": []}
        findings = self.legal_findings.all()
        errors = sum(f.count for f in findings)
        return {
            "profile": self.legal.profile,
            "averaging_weeks": self.legal.averaging_weeks,
            "compliant": errors == 0,
            "error_count": errors,
            "findings": [f.as_dict() for f in findings],
        }

    # -- statistics --------------------------------------------------------

    def _changes_vs_published(self) -> int | None:
        """Employee-days of the plan that differ from the published roster
        (preparePlan's ``published_roster`` — what employees have been told),
        counted as the solver counts them; None when the period has none."""
        published = self.rules.get("published_roster") or []
        if not published:
            return None
        changed = 0
        for row in published:
            employee_id = row.get("employee_id")
            try:
                day = _parse_date(row["date"])
            except (KeyError, ValueError):
                continue
            if employee_id not in self.scope_ids or not (self.start <= day <= self.end):
                continue
            was = (row.get("shift_id"), row.get("workstation_id")) if row.get("shift_id") else None
            planned = self.by_emp_day.get((employee_id, day), [])
            now = (planned[0].shift_id, planned[0].workstation_id) if planned else None
            if was != now:
                changed += 1
        return changed

    def stats(self) -> dict:
        wishes_total = 0
        wishes_met = 0
        for employee_id, employee in self.employees.items():
            if employee_id not in self.scope_ids:
                continue
            for wish in employee.get("wishes") or []:
                try:
                    day = _parse_date(wish["date"])
                except (KeyError, ValueError):
                    continue
                wishes_total += 1
                if any(
                    a.shift_id == wish.get("shift_id")
                    for a in self.by_emp_day.get((employee_id, day), [])
                ):
                    wishes_met += 1

        return {
            "days": len(self.days),
            "changes_vs_published": self._changes_vs_published(),
            "employees_in_scope": len(self.scope_ids),
            "employees_scheduled": len({a.employee_id for a in self.assignments}),
            "assignments": len(self.assignments),
            "hours_planned": round(sum(self.hours_by_employee.values()), 1),
            "wishes_total": wishes_total,
            "wishes_fulfilled": wishes_met,
        }


def validate(
    rules: dict, result: dict, capability_names: dict[str, str] | None = None
) -> dict:
    """Check one proposed plan against the rules. No LLM, no I/O."""
    validator = _Validator(rules, result, capability_names)
    findings = validator.run()

    errors = sum(f.count for f in findings if f.severity == SEVERITY_ERROR)
    warnings = sum(f.count for f in findings if f.severity == SEVERITY_WARNING)
    legal_section = validator.legal_report()
    verdict = "invalid" if errors or legal_section["error_count"] else ("issues" if warnings else "valid")

    return {
        "verdict": verdict,
        "planning_period": {
            "start_date": validator.start.isoformat(),
            "end_date": validator.end.isoformat(),
        },
        "solver_status": result.get("status"),
        "objective_value": result.get("objective_value"),
        "constraints": validator.cfg,
        "stats": validator.stats(),
        "error_count": errors,
        "warning_count": warnings,
        "findings": [f.as_dict() for f in findings],
        # Labor law, apart from the ward's own rules: a breach here is never
        # also listed above.
        "legal": legal_section,
    }


def headline(report: dict) -> str:
    """The verdict in one sentence, without asking a model for it.

    Used as the reply when no LLM is reachable, and as the fallback whenever
    narration fails — the check itself is still worth reporting.
    """
    stats = report.get("stats") or {}
    scope = (
        f"{stats.get('assignments', 0)} assignments over {stats.get('days', 0)} day(s) "
        f"for {stats.get('employees_scheduled', 0)} of {stats.get('employees_in_scope', 0)} people"
    )
    changes = stats.get("changes_vs_published")
    if changes:
        scope += f", {changes} change(s) to the published roster"
    if report["verdict"] == "valid":
        return f"No rule violations found — {scope}."
    parts = []
    legal_errors = (report.get("legal") or {}).get("error_count") or 0
    if legal_errors:
        parts.append(f"{legal_errors} labor-law violation(s)")
    if report["error_count"]:
        parts.append(f"{report['error_count']} hard rule violation(s)")
    if report["warning_count"]:
        parts.append(f"{report['warning_count']} soft-rule warning(s)")
    return f"{' and '.join(parts)} across {scope}."


# ---------------------------------------------------------------------------
# The model's half: turning findings into something a planner can act on
# ---------------------------------------------------------------------------

NARRATION_PROMPT = """You are reviewing a proposed hospital shift plan for the \
planner who has to approve it.

The plan has already been checked mechanically against the ward's rules — every \
violation below was counted exactly, from the same data the optimizer was given. \
Do not re-derive them, doubt them, or invent any others.

Write a short review in markdown:
- Open with one sentence saying whether the plan can be confirmed as it stands.
- Then, for each finding, one bullet: what it is, how many, and what the planner \
can do about it (move someone, relax a setting, accept it). Name the people and \
dates from the examples where it helps.
- Errors are breaches of hard rules and must be fixed before confirming. Warnings \
are soft objectives the solver traded away — worth seeing, not blocking.
- `labor_law` lists breaches of the law (each with its statute) apart from the \
ward's own rules. When it has findings, give them their own short section first: \
the plan must not be confirmed while they stand. A "protected-group rule" applies \
to that person by law — never guess or state why.
- If nothing was found, say so in one or two sentences and stop.

Be concrete and brief. No preamble, no headings above level 3, no raw JSON."""


def narrate(report: dict, llm: Any) -> str:
    """Ask the agent's LLM to explain the findings. Never raises.

    Falls back to :func:`headline` if there is no model configured or the call
    fails: a plain verdict beats an error where the whole point is to tell the
    planner what is wrong.
    """
    if llm is None:
        return headline(report)

    payload = {
        "verdict": report["verdict"],
        "planning_period": report["planning_period"],
        "solver_status": report.get("solver_status"),
        "settings_applied": report.get("constraints"),
        "statistics": report.get("stats"),
        "findings": report.get("findings"),
        "labor_law": report.get("legal"),
    }
    try:
        from langchain_core.messages import HumanMessage, SystemMessage

        response = llm.invoke([
            SystemMessage(content=NARRATION_PROMPT),
            HumanMessage(content=json.dumps(payload, indent=2, default=str)),
        ])
        text = (getattr(response, "content", "") or "").strip()
        return text or headline(report)
    except Exception:
        logger.exception("Plan validation narration failed — falling back to the plain verdict")
        return headline(report)
