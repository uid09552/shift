"""
Shift Planner Optimizer - CP-SAT Solver for Employee Workstation Scheduling.

Builds and solves a constraint programming model that assigns employees to
workstations across shifts and days, respecting skills, availability,
night-shift recovery, minimum rest, and workload balance.

All hard constraints are configurable via the ``constraints`` field in the
input payload.  Setting a numeric constraint to 0 deactivates it entirely.

The model is encapsulated in :class:`ShiftPlanner`; the module-level
:func:`solve` remains the stable entry point used by the CLI, REST API and
NATS handler.
"""

import logging
import time
from collections.abc import Callable
from datetime import datetime, timedelta

from ortools.sat.python import cp_model

from shift_planner import legal, skill_mix, telemetry
from shift_planner.control import SearchWatcher, SolveControl, worker_count
from shift_planner.models import (
    Conflict,
    DailyPlanEntry,
    DaySchedule,
    EmployeeDailyPlan,
    PlanningPeriod,
    SchedulingOutput,
    ShiftAssignment,
    ShiftSchedule,
)

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

_WEEKDAY_MAP = [
    "monday", "tuesday", "wednesday", "thursday",
    "friday", "saturday", "sunday",
]


def weekday_name(date) -> str:
    """Return lowercase English weekday name for a date (0=monday … 6=sunday)."""
    return _WEEKDAY_MAP[date.weekday()]


def weekday_num(date, holidays=()) -> str:
    """Return numeric weekday string matching input format ('0'=monday … '6'=sunday).

    A public holiday is a Sunday: it uses the shift's Sunday times."""
    return "6" if date in holidays else str(date.weekday())


def weekend_key(date, holidays=()):
    """The Saturday of the weekend this day belongs to, or None on a normal weekday.

    A holiday joins the nearest weekend (Mon–Wed the one before, Thu–Fri the one
    after), so a long weekend is still one weekend."""
    wd = date.weekday()
    if wd >= 5:
        return date - timedelta(days=wd - 5)
    if date in holidays:
        return date - timedelta(days=wd + 2) if wd <= 2 else date + timedelta(days=5 - wd)
    return None


def parse_date(s):
    """Parse a YYYY-MM-DD string or date object into a date object."""
    from datetime import date as date_class
    if isinstance(s, date_class):
        return s
    return datetime.strptime(s, "%Y-%m-%d").date()


def date_range(start, end):
    """Yield date objects from start to end inclusive."""
    cur = start
    while cur <= end:
        yield cur
        cur += timedelta(days=1)


def _parse_time_minutes(t) -> int:
    """Convert a time or string to minutes since midnight."""
    if isinstance(t, str):
        parts = t.split(":")
        return int(parts[0]) * 60 + int(parts[1])
    # datetime.time object
    return t.hour * 60 + t.minute


def _shift_duration_hours(weekday_time: dict) -> float:
    """Calculate the duration in hours of a shift's weekday_time entry."""
    start = _parse_time_minutes(weekday_time["start_time"])
    end = _parse_time_minutes(weekday_time["end_time"])
    if end > start:
        return (end - start) / 60.0
    # Night shift wraps midnight
    return (24 * 60 - start + end) / 60.0


# ---------------------------------------------------------------------------
# Default constraint values (used when ``constraints`` key is absent)
# ---------------------------------------------------------------------------

_DEFAULT_CONSTRAINTS = {
    "night_shift_recovery_days": 2,
    "max_consecutive_nights": 1,  # 1: recovery after every night; N: after a block of up to N
    "min_rest_hours": 11.0,
    "max_consecutive_days": 6,
    "max_working_days_per_week": 5,
    "equality_weight": 50000,
    "priority_weights": {"high": 10000, "medium": 1000, "low": 100},
    "shift_continuity_weight": 500,  # Reward for same shift on consecutive days
    "shift_continuity_week_bonus": 2000,  # Bonus for 7+ day streaks on same shift
    "monthly_hours_target_weight": 1000,  # Penalty weight for deviation from monthly hours target
    "weekly_min_hours": None,
    "weekly_max_hours": None,
    "weekly_hours_target_weight": 1000,
    "preference_weight": 300,  # Penalty for violating an employee's preferred_off
    "wish_weight": 20000,  # Reward for fulfilling an employee's shift wish
    "home_workstation_weight": 300,  # Penalty per day worked away from the home workstation
    "skill_downgrade_weight": 200,  # Penalty for covering a slot with a higher-level skill
    "fatigue_weight": 100,  # Weight on worst-off employee's accumulated fatigue
    "night_shift_fatigue_multiplier": 2.0,
    "min_staffing_mode": "soft",  # or "hard" — see ConstraintConfig
    "keep_fixed_assignments": True,  # False: plan as if employees had no fixed_shifts
    "personal_limits_mode": "hard",  # or "soft" — see ConstraintConfig
    "change_weight": 100000,  # Penalty per employee-day changed against published_roster
    "labor_law_profile": "none",  # or "arbzg_de" — see legal.py
    "labor_law_averaging_weeks": 24,
    "on_call_hours_factor": 0.0,  # share of an on-call span counted as hours
    "fairness_weight": 2000,  # long-term balance of nights/weekends/holidays/on-call
    "demand_surplus_weight": 50,  # per person-hour above a demand curve
    "min_free_sundays_per_year": legal.MIN_FREE_SUNDAYS,  # arbzg_de only; 0 = off
    # Healthier patterns, each off at 0 — see _penalize_patterns
    "isolated_day_weight": 0,
    "backward_rotation_weight": 0,
    "split_weekend_weight": 0,
    "proposals": 1,  # 2 or 3: alternatives from the same coverage — see _PROPOSALS
    "coverage_time_share": 0.5,  # most of the time limit the coverage tiers may use
    "solver_time_limit_seconds": 120.0,
    "solver_num_workers": 0,  # 0 = one per available CPU
}


_SOLVED = (cp_model.OPTIMAL, cp_model.FEASIBLE)

# A coverage tier that has found a plan and not improved it for this share of
# its budget (at least _STALL_MIN_SECONDS) stops; what it did not use goes to
# the objective phase, which starts from a complete hint and gains more of it.
_STALL_SHARE = 0.25
_STALL_MIN_SECONDS = 2.0
# The objective phase gives up later: it has many small gains to find.
_OBJECTIVE_STALL_SHARE = 0.5
_OBJECTIVE_STALL_MIN_SECONDS = 10.0

# What the objective weighs a goal at whose own tier never ran (the solver ran
# out of time before it). In the tiers' order, each far above anything the
# ordinary objective can gain.
_UNSETTLED_WEIGHTS = {
    "fixed assignments": 10**11,
    "coverage": 10**10,
    "soft rules": 10**9,
    "changes": 10**8,
    "on-call surplus": 10**7,
    "demand surplus": 10**6,
}

# `proposals`: the same coverage and hard rules, other priorities among the
# rest. Factors on the terms of single goals (the names in _add_objective).
_PROPOSALS = {
    "balanced": {},
    # A wish then outweighs a whole shift of imbalance between two people.
    "wishes": {"wishes": 500, "preferences": 5000},
    "fairest": {"balance": 5, "duties": 20},
}
# Two proposals that differ on fewer employee-days than this share are one.
_SAME_PLAN_SHARE = 0.01


def _listing(title: str, items: list[str], shown: int = 5) -> str | None:
    """'Title: a; b; c; and 4 more.' — or None for an empty list."""
    if not items:
        return None
    more = len(items) - shown
    text = f"{title}: " + "; ".join(items[:shown])
    return text + (f"; and {more} more." if more > 0 else ".")


def _get_constraints(data: dict) -> dict:
    """Merge user-supplied constraints with defaults."""
    user = data.get("constraints") or {}
    merged = dict(_DEFAULT_CONSTRAINTS)
    for k, v in user.items():
        if k in merged and k != "priority_weights":
            merged[k] = v
        elif k == "priority_weights":
            merged["priority_weights"] = {**merged["priority_weights"], **v}
    return merged


# ---------------------------------------------------------------------------
# Planner
# ---------------------------------------------------------------------------


class ShiftPlanner:
    """Object-oriented CP-SAT model builder and solver for one scheduling input.

    Usage: ``ShiftPlanner(data).solve()``.  The lifecycle is linear —
    parse input → create decision variables → add hard constraints → add
    objective terms → run the solver → build the output.  Each step lives in
    its own small method so individual constraints/objectives can be read
    (and changed) in isolation.
    """

    def __init__(self, data: dict, control: SolveControl | None = None, relaxed: bool = False):
        self.data = data
        self.control = control or SolveControl()
        # Relaxed: hard minimums, locks and hard ward rules may be broken at a
        # cost, to find out which of them clash — see explain.py.
        self.relaxed = relaxed
        self.relaxable: list = []  # (violation expression, Conflict)
        self._parse_period(data)
        self._parse_entities(data)
        self._parse_config(data)
        self._load_capability_catalog(data)
        # Skill-mix and pairing rules (skill_mix.py): hard ones are
        # constraints, soft ones breach terms minimised right after coverage.
        self.mix_rules, self.pair_rules = skill_mix.parse(data)
        self._build_lookups()
        self._load_history()
        self._load_later()
        self._load_published_roster()

        self.model = cp_model.CpModel()

        # Decision variable: x[e, d, s, w] = 1  ⇔  employee e works at
        # workstation w on day d during shift s.
        self.x: dict = {}
        # Secondary indexes over x, filled during variable creation so the
        # constraint/objective builders can do direct lookups instead of
        # scanning the full (e, d, s, w) cross product every time.
        self.vars_by_emp_day: dict = {}         # (e, d)    -> [vars]
        self.vars_by_emp_day_shift: dict = {}   # (e, d, s) -> [vars]
        self.vars_by_day_shift: dict = {}       # (d, s)    -> [vars]
        self.vars_by_day_shift_ws: dict = {}    # (d, s, w) -> [vars]
        # For rules that look at one person, or at the slots a rule names,
        # instead of scanning every variable once per employee or rule.
        self.vars_by_emp: dict = {}             # e -> [(d, s, w, var)]
        self.vars_by_shift_ws: dict = {}        # (s, w) -> [(e, d, var)]

        # works[e, d, s] = 1 ⇔ employee works shift s on day d (any
        # workstation). Created lazily and shared between recovery,
        # continuity and streak constraints.
        self._works_cache: dict = {}

        self.obj_terms: list = []
        # Soft-mode staffing shortfalls as (IntVar, priority weight), one per
        # (day, shift[, workstation]) slot with a minimum. Coverage is solved
        # for first, over exactly these — see _solve.
        self.shortfall_vars: list = []
        # Fixed assignments the model can hold: (e_idx, d_idx, s_idx or None
        # for a day off, violation expression, label). Kept first — see _solve.
        self.fixed_terms: list = []
        # Fixed assignments no plan could keep (absent, not qualified, …).
        self.fixed_warnings: list[str] = []
        # Soft-mode nights/weekends over a personal limit, as (IntVar, upper
        # bound). Minimised right after coverage — see _solve.
        self.personal_excess: list = []
        # One expression per published employee-day the result may change,
        # each 1 when it does. Minimised right after the personal limits —
        # see _track_changes_vs_published and _solve.
        self.change_terms: list = []
        # Soft skill-mix / pairing breaches as (IntVar, upper bound), in the
        # same tier as the soft personal limits — see _solve.
        self.rule_breaches: list = []
        # The workstation minimums among the shortfalls, for progress reports.
        self.seat_vars: list = []
        # On-call assignments, minimised once coverage is settled.
        self.on_call_vars: list = []
        # Names of the goals whose tier found no plan in time — see _solve.
        self.unsettled: list[str] = []
        # goal name -> (first, last + 1) of its terms in obj_terms.
        self.obj_groups: dict | None = None

    # ---- Input parsing -----------------------------------------------------

    def _parse_period(self, data: dict) -> None:
        self.start = parse_date(data["planning_period"]["start_date"])
        self.end = parse_date(data["planning_period"]["end_date"])
        self.days = list(date_range(self.start, self.end))
        self.day_index = {day: idx for idx, day in enumerate(self.days)}
        self.holidays = {parse_date(h) for h in data.get("holidays") or []}
        self.day_wd = [weekday_num(day, self.holidays) for day in self.days]
        self.num_days = len(self.days)

    def _parse_entities(self, data: dict) -> None:
        self.employees = data["employees"]
        self.shifts = data["shifts"]
        self.workstations = data["workstations"]
        self.locked_assignments = data.get("locked_assignments") or []
        self.history = data.get("history") or []
        self.later_shifts = data.get("later_shifts") or []
        self.published_roster = data.get("published_roster") or []
        self.num_emp = len(self.employees)
        self.num_shifts = len(self.shifts)
        self.num_ws = len(self.workstations)
        # Entries of locked_assignments the model has no variable for. Carried
        # to the output rather than raised: a lock that cannot hold is the
        # caller's problem to see, not a reason to return no plan at all.
        self.lock_warnings: list[str] = []

    def _parse_config(self, data: dict) -> None:
        cfg = _get_constraints(data)
        self.cfg = cfg
        self.night_recovery = cfg["night_shift_recovery_days"]
        self.max_nights = max(1, cfg["max_consecutive_nights"] or 1)
        self.min_rest = cfg["min_rest_hours"]
        self.max_consec = cfg["max_consecutive_days"]
        self.max_weekly = cfg["max_working_days_per_week"]
        self.equality_w = cfg["equality_weight"]
        self.prio_weights = cfg["priority_weights"]
        self.shift_continuity_w = cfg["shift_continuity_weight"]
        self.shift_week_bonus = cfg["shift_continuity_week_bonus"]
        self.monthly_weight = cfg["monthly_hours_target_weight"]
        self.weekly_min_hours_cfg = cfg["weekly_min_hours"]
        self.weekly_max_hours_cfg = cfg["weekly_max_hours"]
        self.weekly_hours_w = cfg["weekly_hours_target_weight"]
        self.preference_w = cfg["preference_weight"]
        self.wish_w = cfg["wish_weight"]
        self.skill_downgrade_w = cfg["skill_downgrade_weight"]
        self.fatigue_w = cfg["fatigue_weight"]
        self.night_fatigue_mult = cfg["night_shift_fatigue_multiplier"]
        self.min_staffing_hard = cfg["min_staffing_mode"] == "hard" and not self.relaxed
        self.keep_fixed = cfg["keep_fixed_assignments"] and not self.relaxed
        self.personal_limits_hard = cfg["personal_limits_mode"] == "hard"
        self.change_w = 0 if self.relaxed else cfg["change_weight"]
        self.on_call_factor = float(cfg["on_call_hours_factor"] or 0.0)
        self.fairness_w = cfg["fairness_weight"]
        self.demand_surplus_w = cfg["demand_surplus_weight"]
        # Labor law (legal.py): None = no legal rule. Where the tenant's own
        # setting and the law differ, the stricter one holds — a rest setting
        # of 0 ("off") still gets the legal 11 h.
        self.legal = legal.rules_for(cfg["labor_law_profile"], cfg["labor_law_averaging_weeks"])
        if self.legal:
            self.min_rest = max(self.min_rest, self.legal.min_rest_hours)
        self.time_limit = cfg["solver_time_limit_seconds"]
        self.coverage_share = min(max(cfg["coverage_time_share"], 0.0), 1.0)
        self.phase_seconds: dict = {}
        self.num_workers = worker_count(cfg["solver_num_workers"])
        self.num_proposals = min(max(1, cfg["proposals"] or 1), len(_PROPOSALS))
        logger.info("Constraint config: %s; %d solver worker(s)", cfg, self.num_workers)

    def _build_lookups(self) -> None:
        employees, shifts, workstations = self.employees, self.shifts, self.workstations

        self.emp_unavail = {
            e["id"]: {parse_date(d) for d in e.get("unavailability", [])}
            for e in employees
        }
        self.emp_skills = {e["id"]: set(e["skills"]) for e in employees}
        # A capability's last valid day (a lapsed certificate): after it the
        # skill no longer counts — see _create_variables.
        self.emp_skill_expiry = {
            e["id"]: {skill: parse_date(last) for skill, last in (e.get("skill_expiry") or {}).items()}
            for e in employees
        }
        # (day, shift) pairs a recurring availability rule takes out — hard.
        self.emp_blocked = {
            e["id"]: {(parse_date(b["date"]), b["shift_id"]) for b in e.get("blocked_shifts") or []}
            for e in employees
        }
        self.emp_avail_shifts = {e["id"]: set(e["available_shifts"]) for e in employees}
        self.emp_preferred_off = {e["id"]: e.get("preferred_off", []) for e in employees}
        self.emp_wishes = {e["id"]: e.get("wishes", []) for e in employees}
        self.emp_fixed = {e["id"]: e.get("fixed_shifts") or [] for e in employees}
        self.emp_no_nights = {e["id"] for e in employees if e.get("no_night_shifts")}
        self.emp_days_off = {e["id"]: set(e.get("preferred_days_off") or []) for e in employees}

        self.ws_req_skills = {w["id"]: set(w["required_skills"]) for w in workstations}
        self.ws_op_shifts = {w["id"]: set(w["operating_shifts"]) for w in workstations}
        self.ws_priority = {w["id"]: w["priority"] for w in workstations}
        self.ws_min_emp = {w["id"]: w.get("min_employees", 1) for w in workstations}
        self.ws_max_emp = {w["id"]: w.get("max_employees") for w in workstations}
        self.ws_unavail = {
            w["id"]: [
                (parse_date(u["from_date"]), parse_date(u["to_date"]))
                for u in w.get("unavailability", [])
            ]
            for w in workstations
        }
        self.ws_deactivated = {w["id"] for w in workstations if w.get("available", True) is False}

        self.shift_is_night = {s["id"]: s["is_night_shift"] for s in shifts}
        # regular / standby / on_call (legal.py). On call from home is rest
        # time: no hours, no rest needed around it, no night recovery.
        self.shift_duty = {s["id"]: legal.duty_type(s) for s in shifts}
        # Per-(shift, weekday) time/staffing configuration, keyed by weekday
        # string. A shift only operates on the weekdays present in its
        # weekday_times list.
        self.shift_wt = {
            (s["id"], wt["weekday"]): wt
            for s in shifts
            for wt in s["weekday_times"]
        }
        self.shift_weekdays = {
            s["id"]: {wt["weekday"] for wt in s["weekday_times"]} for s in shifts
        }

        # Shift durations per (shift index, day index), for the days the shift
        # actually operates on: exact hours (fatigue) and integer tenths of
        # hours (hour-balancing terms).
        self.dur_hours = {
            (s_idx, d_idx): _shift_duration_hours(self.shift_wt[(s["id"], wd)])
            for s_idx, s in enumerate(shifts)
            for d_idx, wd in enumerate(self.day_wd)
            if (s["id"], wd) in self.shift_wt
        }
        # Net of the shift's break, for the legal hour limits; on call counts 0.
        self.net_minutes = {
            (s_idx, d_idx): round(
                legal.working_hours(
                    self.shift_duty[shifts[s_idx]["id"]],
                    legal.net_hours(dur, shifts[s_idx].get("break_minutes")),
                ) * 60
            )
            for (s_idx, d_idx), dur in self.dur_hours.items()
        }
        # Hours for targets and balance, net of the break as well (contracts,
        # history and the law count working time, not presence). An on-call
        # span counts with on_call_hours_factor (0: only call-ins are work).
        self.dur_tenths = {
            (s_idx, d_idx): round(
                legal.net_hours(dur, shifts[s_idx].get("break_minutes")) * 10
                * (self.on_call_factor if self._on_call(s_idx) else 1)
            )
            for (s_idx, d_idx), dur in self.dur_hours.items()
        }
        # Workstation demand curves: (w_idx, weekday) -> 24 headcounts.
        self.ws_demand = {
            (w_idx, curve["weekday"]): list(curve["hours"])
            for w_idx, ws in enumerate(workstations)
            for curve in ws.get("demand") or []
            if any(curve["hours"])
        }

        # The legal rules per employee and day (legal.PersonRules), where a
        # profile is selected.
        self.person = {}
        if self.legal:
            for e_idx, emp in enumerate(employees):
                for d_idx, day in enumerate(self.days):
                    self.person[e_idx, d_idx] = legal.person_rules(self.legal, emp, day)
        # (d_idx, s_idx) -> reasons the law kept someone off that slot, for
        # the shortfall report.
        self.legal_blocked: dict = {}

        # Contract hours an absence already accounts for, in tenths: nobody
        # works off their leave. Each absent Monday–Friday is a fifth of the
        # week, never more than the part of the week inside the period.
        self.credit_tenths: dict = {}
        self.week_credit: dict = {}  # (e_idx, monday) -> share of the week's hours
        weeks = self._calendar_weeks()
        for e_idx, emp in enumerate(employees):
            absent = {self.day_index.get(parse_date(d)) for d in emp.get("absence_days") or []}
            for monday, week_days in weeks:
                away = sum(1 for d in week_days if d in absent and self.days[d].weekday() < 5)
                if away:
                    share = min(away / 5, len(week_days) / 7)
                    self.week_credit[e_idx, monday] = share
                    self.credit_tenths[e_idx] = (
                        self.credit_tenths.get(e_idx, 0) + share * 10 * (emp.get("weekly_working_hours") or 0)
                    )
        self.credit_tenths = {e_idx: round(tenths) for e_idx, tenths in self.credit_tenths.items()}

        # Contract-hours targets: weekly hours prorated to the planning period
        # (× days / 7) less that credit, in tenths of hours.
        self.target_tenths_map = {
            e_idx: max(0, round(emp["weekly_working_hours"] * 10 * self.num_days / 7) - self.credit_tenths.get(e_idx, 0))
            for e_idx, emp in enumerate(employees)
            if emp.get("weekly_working_hours", 0.0) > 0
        }

    def _load_published_roster(self) -> None:
        """`published`: (e_idx, d_idx) -> (s_idx, w_idx), or (None, None) for a
        day the employee is not working — what they have already been told.
        (s_idx, None) is a shift whose workstation is not known: keeping the
        shift keeps the promise, wherever it is worked. Rows outside the period, for employees not being planned, or naming a
        shift the input does not know are left out."""
        self.published: dict = {}
        if not self.published_roster:
            return
        emp_idx = {e["id"]: i for i, e in enumerate(self.employees)}
        shift_idx = {s["id"]: i for i, s in enumerate(self.shifts)}
        ws_idx = {w["id"]: i for i, w in enumerate(self.workstations)}
        for row in self.published_roster:
            e_idx = emp_idx.get(row["employee_id"])
            d_idx = self.day_index.get(parse_date(row["date"]))
            if e_idx is None or d_idx is None:
                continue
            sid, wid = row.get("shift_id"), row.get("workstation_id")
            if sid is None:
                self.published[(e_idx, d_idx)] = (None, None)
            elif sid in shift_idx:
                self.published[(e_idx, d_idx)] = (shift_idx[sid], ws_idx.get(wid))

    def _load_history(self) -> None:
        """What the days before the period still demand of the first ones.

        The solver sees only the planning period, so without this a night on
        the 31st would not block the 1st and every streak would restart at the
        period start. From the `history` rows (the confirmed roster just
        before the period) this derives:

        - `history_blocked_days`: (employee id, d_idx) -> reason — a recovery
          day owed after a shift worked before the period;
        - `history_blocked_shifts`: (employee id, d_idx, shift id) -> reason —
          a shift on the first day that would start too soon after the last
          shift before it (min_rest);
        - `history_worked`: e_idx -> days before the period start that were
          worked (1 = the day before), for the consecutive-days limit.

        Blocked slots get no decision variable at all, like an absence: a lock
        or fixed assignment on one is then reported, never made infeasible.
        """
        self.history_blocked_days: dict = {}
        self.history_blocked_shifts: dict = {}
        self.history_worked: dict = {}
        # e_idx -> {days before the period: net hours in tenths}, for the
        # legal hour windows that reach back before the period.
        self.history_tenths: dict = {}
        # The same in exact minutes, for the legal limits.
        self.history_minutes: dict = {}
        # e_idx -> days before the period with a night shift of a block (see
        # max_consecutive_nights), and the first period days on which a block
        # that is already running may only go on without a gap.
        self.history_nights: dict = {}
        self.night_chain_until: dict = {}
        self._load_month_counts()
        if not self.history:
            return

        # (employee id, d_idx, shift id) -> (days before, reason): recovery owed
        # after a night; one worked in the middle of a block is settled below.
        self.history_owed: dict = {}
        emp_idx = {e["id"]: i for i, e in enumerate(self.employees)}
        shift_names = {s["id"]: s["name"] for s in self.shifts}
        used = 0
        for row in self.history:
            e_idx = emp_idx.get(row["employee_id"])
            day = parse_date(row["date"])
            days_before = (self.start - day).days
            if e_idx is None or days_before <= 0:
                continue  # someone not in this run, or not before the period
            used += 1
            eid = row["employee_id"]
            self.history_worked.setdefault(e_idx, set()).add(days_before)

            sid = row["shift_id"]
            if sid not in shift_names:
                continue  # a shift since deleted: it still counts as a worked day
            wday = weekday_num(day, self.holidays)
            duty = self.shift_duty[sid]
            if legal.counts_as_work(duty):
                self.history_tenths.setdefault(e_idx, {})[days_before] = self._history_net_tenths(sid, wday)
                self.history_minutes.setdefault(e_idx, {})[days_before] = self._history_net_minutes(sid, wday)
            else:  # on call: only the minutes actually called in are work
                self.history_tenths.setdefault(e_idx, {})[days_before] = round(
                    legal.working_hours(duty, 0.0, row.get("called_in_minutes")) * 10
                )
                self.history_minutes.setdefault(e_idx, {})[days_before] = round(
                    legal.working_hours(duty, 0.0, row.get("called_in_minutes")) * 60
                )
            label = f"{shift_names[sid]} on {day}"
            if (sid, wday) in self.shift_wt:
                recovery = self._shift_recovery_days(sid, wday)
            else:  # hand-entered on a weekday the shift no longer runs
                recovery = self.night_recovery if self.shift_is_night[sid] and legal.needs_rest(duty) else 0
            block = self._block_night(sid)
            if block:
                self.history_nights.setdefault(e_idx, set()).add(days_before)
            for d_idx in range(0, recovery - days_before + 1):
                if d_idx < self.num_days and block:
                    # The block may go on; anything else has to wait.
                    for other in self.shifts:
                        if days_before > 1 or not self._block_night(other["id"]):
                            self.history_owed.setdefault((eid, d_idx, other["id"]), (days_before, f"recovery day after {label}"))
                    if days_before == 1:
                        self.night_chain_until[e_idx] = max(self.night_chain_until.get(e_idx, 0), d_idx)
                elif d_idx < self.num_days:
                    self.history_blocked_days.setdefault(
                        (eid, d_idx), f"recovery day after {label}",
                    )
            # A long duty can leave too little rest even two days on.
            if (days_before > 1 or recovery == 0 or block) and (sid, wday) in self.shift_wt:
                for d_idx in range(min(self.num_days, self._rest_reach() - days_before + 1)):
                    for s2 in self.shifts:
                        sid2 = s2["id"]
                        if (sid2, self.day_wd[d_idx]) not in self.shift_wt:
                            continue
                        rest = self._rest_hours(sid, wday, sid2, self.day_wd[d_idx], days_before + d_idx)
                        rest_needed = legal.needs_rest(duty) and legal.needs_rest(self.shift_duty[sid2])
                        if rest < 0 or (rest_needed and rest < self._rest_for(e_idx, d_idx)):
                            self.history_blocked_shifts.setdefault(
                                (eid, d_idx, sid2), f"too little rest after {label}",
                            )

        for (eid, d_idx, sid), (days_before, reason) in self.history_owed.items():
            # A night followed by another one only passes its recovery on to it.
            if days_before > 1 and self._block_night(sid) and 1 in self.history_nights.get(emp_idx[eid], ()):
                continue
            self.history_blocked_shifts.setdefault((eid, d_idx, sid), reason)

        logger.info(
            "History: %d of %d row(s) before %s used; %d day(s) and %d first-day "
            "shift(s) blocked",
            used, len(self.history), self.start,
            len(self.history_blocked_days), len(self.history_blocked_shifts),
        )

    def _load_later(self) -> None:
        """What the confirmed roster after the period (`later_shifts`) already
        demands of its last days — the mirror image of _load_history: a shift
        that would still owe recovery days, or leave too little rest, before a
        confirmed one is ruled out. Streaks, weeks and night blocks over the
        period end read `later_worked` and `later_nights`."""
        self.later_worked: dict = {}  # e_idx -> {days after the period end}
        self.later_nights: dict = {}  # ... those with a night of a block
        self.later_minutes: dict = {}  # e_idx -> {days after: net minutes}
        emp_idx = {e["id"]: i for i, e in enumerate(self.employees)}
        shift_names = {s["id"]: s["name"] for s in self.shifts}
        for row in self.later_shifts:
            e_idx = emp_idx.get(row["employee_id"])
            day = parse_date(row["date"])
            after = (day - self.end).days
            if e_idx is None or after <= 0:
                continue
            self.later_worked.setdefault(e_idx, set()).add(after)
            sid = row["shift_id"]
            if sid not in shift_names:
                continue
            eid = row["employee_id"]
            wday = weekday_num(day, self.holidays)
            duty = self.shift_duty[sid]
            if legal.counts_as_work(duty):
                self.later_minutes.setdefault(e_idx, {})[after] = self._history_net_minutes(sid, wday)
            night = self._block_night(sid)
            if night:
                self.later_nights.setdefault(e_idx, set()).add(after)
            label = f"{shift_names[sid]} on {day}"
            day_idx = self.num_days - 1 + after
            for d_idx in range(max(0, self.num_days - 14), self.num_days):
                gap = day_idx - d_idx
                wd1 = self.day_wd[d_idx]
                for s1 in self.shifts:
                    sid1 = s1["id"]
                    if (sid1, wd1) not in self.shift_wt:
                        continue
                    recovery = self._shift_recovery_days(sid1, wd1)
                    block = self._block_night(sid1)
                    # Nights of one block are settled in _add_night_blocks.
                    if gap <= recovery and not block:
                        self.history_blocked_shifts.setdefault(
                            (eid, d_idx, sid1), f"recovery days needed before {label}",
                        )
                        continue
                    if gap > self._rest_reach() or (sid, wday) not in self.shift_wt:
                        continue
                    rest = self._rest_hours(sid1, wd1, sid, wday, gap)
                    rest_needed = legal.needs_rest(self.shift_duty[sid1]) and legal.needs_rest(duty)
                    if rest < 0 or (rest_needed and rest < self._rest_on(e_idx, day)):
                        self.history_blocked_shifts.setdefault(
                            (eid, d_idx, sid1), f"too little rest before {label}",
                        )

    def _rest_reach(self) -> int:
        """How many days apart two shifts can still be too close: a duty ends
        less than 48 h after the start of its day."""
        longest = max([self.min_rest, *(p.min_rest_hours for p in self.person.values())])
        return int(longest // 24) + 2

    def _rest_on(self, e_idx: int, day) -> float:
        """Minimum rest before a shift on a day outside the period."""
        if not self.legal:
            return self.min_rest
        person = legal.person_rules(self.legal, self.employees[e_idx], day)
        return max(self.min_rest, person.min_rest_hours)

    def _block_night(self, sid: str) -> bool:
        """A night shift that may be worked several nights in a row, with the
        recovery days after the last one (max_consecutive_nights > 1)."""
        return self.max_nights > 1 and self.shift_is_night[sid] and legal.needs_rest(self.shift_duty[sid])

    def _load_month_counts(self) -> None:
        """What the confirmed roster around the period (`history` before it,
        `later_shifts` after it) already uses up of the personal limits, which
        count per calendar month: (e_idx, year, month) -> number."""
        self.month_nights: dict = {}
        self.month_on_call: dict = {}
        self.month_lent: dict = {}
        self.month_weekends: dict = {}  # -> {Saturdays}
        emp_idx = {e["id"]: i for i, e in enumerate(self.employees)}
        for row in [*self.history, *self.later_shifts]:
            e_idx = emp_idx.get(row["employee_id"])
            day = parse_date(row["date"])
            if e_idx is None or self.start <= day <= self.end:
                continue
            key = (e_idx, day.year, day.month)
            sid = row["shift_id"]
            if self.shift_duty.get(sid) == "on_call":
                self.month_on_call[key] = self.month_on_call.get(key, 0) + 1
            elif self.shift_is_night.get(sid):
                self.month_nights[key] = self.month_nights.get(key, 0) + 1
            home = self._home_index(self.employees[e_idx])
            if home is not None and row.get("workstation_id") not in (None, self.workstations[home]["id"]):
                self.month_lent[key] = self.month_lent.get(key, 0) + 1
            saturday = weekend_key(day, self.holidays)
            if saturday is not None:
                self.month_weekends.setdefault((e_idx, saturday.year, saturday.month), set()).add(saturday)

    def _history_net_tenths(self, sid: str, wday: str) -> int:
        """Net hours (tenths) of a shift worked outside the period."""
        return round(self._history_net_minutes(sid, wday) / 6)

    def _history_net_minutes(self, sid: str, wday: str) -> int:
        """Net minutes of a shift worked outside the period. A weekday the
        shift no longer runs on counts its longest configured day."""
        shift = next(s for s in self.shifts if s["id"] == sid)
        times = [self.shift_wt[(sid, wday)]] if (sid, wday) in self.shift_wt else shift["weekday_times"]
        gross = max(_shift_duration_hours(wt) for wt in times)
        return round(legal.net_hours(gross, shift.get("break_minutes")) * 60)

    def _rest_for(self, e_idx: int, d_idx: int) -> float:
        """Minimum rest before a shift on d_idx: the setting, or the law's
        when stricter (12 h for a minor)."""
        person = self.person.get((e_idx, d_idx))
        return max(self.min_rest, person.min_rest_hours) if person else self.min_rest

    def _legal_block(self, e_idx: int, d_idx: int, s_idx: int) -> str | None:
        """Why the law rules this employee out of this shift that day, or
        None. A protected group is named by its law, never by its reason."""
        person = self.person.get((e_idx, d_idx))
        if person is None or (s_idx, d_idx) not in self.net_minutes:
            return None
        limit, statute = legal.day_limit(person, self.shift_duty[self.shifts[s_idx]["id"]])
        if self.net_minutes[s_idx, d_idx] > round(limit * 60):
            return f"more than {limit:g} h a day ({statute})"
        if person.group is None:
            return None
        day = self.days[d_idx]
        wt = self.shift_wt[(self.shifts[s_idx]["id"], self.day_wd[d_idx])]
        if person.no_protected_night and legal.touches_protected_night(wt["start_time"], wt["end_time"]):
            return f"{legal.group_label(person)}: no work 20:00–06:00 ({person.night_statute})"
        if person.no_sunday_or_holiday and legal.is_sunday_or_holiday(day, self.holidays):
            return f"{legal.group_label(person)}: no Sundays or public holidays ({person.sunday_statute})"
        return None

    def _history_block(self, eid: str, d_idx: int, sid: str) -> str | None:
        """Why history rules this slot out, or None."""
        return (
            self.history_blocked_days.get((eid, d_idx))
            or self.history_blocked_shifts.get((eid, d_idx, sid))
        )

    def _rest_hours(self, sid1: str, wd1: str, sid2: str, wd2: str, gap: int = 1) -> float:
        """Hours between the end of sid1 on one day and the start of sid2
        `gap` days later. A shift whose end_time is at or before its start_time runs
        past midnight; a negative result means the two overlap."""
        start1 = _parse_time_minutes(self.shift_wt[(sid1, wd1)]["start_time"])
        end1 = _parse_time_minutes(self.shift_wt[(sid1, wd1)]["end_time"])
        if end1 <= start1:
            end1 += 24 * 60  # runs into the next day
        # Day 2 starts `gap` days after day 1.
        start2 = gap * 24 * 60 + _parse_time_minutes(self.shift_wt[(sid2, wd2)]["start_time"])
        return (start2 - end1) / 60.0

    def _load_capability_catalog(self, data: dict) -> None:
        """Skill-level catalog (see CapabilityInfo): capabilities without a
        shared skill_group never substitute for one another, so tenants that
        don't set this up see identical behaviour to a plain required-skills
        subset match."""
        catalog = data.get("capabilities", [])
        self.cap_level = {c["id"]: c.get("level", 1) for c in catalog}
        self.cap_group = {c["id"]: c.get("skill_group") for c in catalog}
        self.mix_catalog = skill_mix.catalog_of(data)

    # ---- Small per-entity helpers ------------------------------------------

    def _on_call(self, s_idx: int) -> bool:
        return self.shift_duty[self.shifts[s_idx]["id"]] == "on_call"

    def _shift_min_emp(self, sid: str, wday: str) -> int:
        return self.shift_wt[(sid, wday)].get("min_employees", 1)

    def _shift_max_emp(self, sid: str, wday: str):
        return self.shift_wt[(sid, wday)].get("max_employees")

    def _shift_recovery_days(self, sid: str, wday: str) -> int:
        """Forced rest days after working this shift on this weekday: explicit
        free_days_after_shift, or night_shift_recovery_days for night shifts
        (whichever is larger)."""
        wt = self.shift_wt[(sid, wday)]
        # An overnight on-call duty is rest time: no night recovery owed.
        night = self.shift_is_night[sid] and legal.needs_rest(self.shift_duty[sid])
        return max(
            wt.get("free_days_after_shift", 0),
            self.night_recovery if night else 0,
        )

    def _ws_unavailable_on(self, wid: str, day) -> bool:
        """Closed that day: deactivated outright, or inside a closure period."""
        if wid in self.ws_deactivated:
            return True
        return any(start <= day <= end for start, end in self.ws_unavail.get(wid, []))

    def _shift_open_somewhere(self, sid: str, day) -> bool:
        """Some workstation runs this shift and is open that day. When none is,
        the shift's own minimum cannot apply."""
        return any(
            sid in self.ws_op_shifts[w["id"]] and not self._ws_unavailable_on(w["id"], day)
            for w in self.workstations
        )

    def _compat_gap_for(self, eid: str, wid: str, skills: set | None = None):
        """Skill compatibility & downgrade gap for one (employee, workstation)
        pair. A pair is compatible if every skill the workstation requires is
        either held directly (gap 0) or covered by a higher-level capability in
        the same skill_group (gap = level difference, penalised via
        skill_downgrade_weight rather than blocked). Requirements with no
        matching skill_group must be held directly. None = incompatible."""
        held = self.emp_skills[eid] if skills is None else skills
        total_gap = 0
        for req_cap in self.ws_req_skills[wid]:
            if req_cap in held:
                continue
            req_group = self.cap_group.get(req_cap)
            if req_group is None:
                return None
            req_level = self.cap_level.get(req_cap, 1)
            best_gap = None
            for e_cap in held:
                if self.cap_group.get(e_cap) != req_group:
                    continue
                e_level = self.cap_level.get(e_cap, 1)
                if e_level >= req_level:
                    gap = e_level - req_level
                    if best_gap is None or gap < best_gap:
                        best_gap = gap
            if best_gap is None:
                return None
            total_gap += best_gap
        return total_gap

    def _works_var(self, e_idx: int, d_idx: int, s_idx: int):
        """Shared BoolVar that is 1 ⇔ the employee works this shift on this
        day (at any workstation), or None when no assignment variable exists
        for the triple. Cached so recovery/continuity/streak constraints reuse
        one variable instead of each creating their own copy."""
        key = (e_idx, d_idx, s_idx)
        if key in self._works_cache:
            return self._works_cache[key]
        shift_vars = self.vars_by_emp_day_shift.get(key)
        if not shift_vars:
            self._works_cache[key] = None
            return None
        works = self.model.NewBoolVar(f"works_{e_idx}_{d_idx}_{s_idx}")
        self.model.Add(sum(shift_vars) == works)
        self._works_cache[key] = works
        return works

    # ---- Decision variables ------------------------------------------------

    def _create_variables(self) -> None:
        # Precompute skill compatibility once per (employee, workstation) pair
        # since it doesn't depend on day/shift.
        self.compat_gap = {}
        for e_idx, emp in enumerate(self.employees):
            for w_idx, ws in enumerate(self.workstations):
                gap = self._compat_gap_for(emp["id"], ws["id"])
                if gap is not None:
                    self.compat_gap[e_idx, w_idx] = gap
        # The same question for the days on which a skill has expired, asked
        # once per distinct set of expired skills.
        expired_compat: dict = {}

        def compatible_on(e_idx: int, w_idx: int, eid: str, day) -> bool:
            if (e_idx, w_idx) not in self.compat_gap:
                return False
            expired = frozenset(s for s, last in self.emp_skill_expiry[eid].items() if day > last)
            if not expired:
                return True
            key = (e_idx, w_idx, expired)
            if key not in expired_compat:
                remaining = self.emp_skills[eid] - expired
                expired_compat[key] = self._compat_gap_for(eid, self.workstations[w_idx]["id"], remaining) is not None
            return expired_compat[key]

        for e_idx, emp in enumerate(self.employees):
            eid = emp["id"]
            for d_idx, day in enumerate(self.days):
                wday = self.day_wd[d_idx]
                if day in self.emp_unavail[eid]:
                    continue
                for s_idx, shift in enumerate(self.shifts):
                    sid = shift["id"]
                    if wday not in self.shift_weekdays[sid]:
                        continue
                    if sid not in self.emp_avail_shifts[eid]:
                        continue
                    if self._history_block(eid, d_idx, sid):
                        continue
                    if eid in self.emp_no_nights and self.shift_is_night[sid]:
                        continue
                    if (day, sid) in self.emp_blocked[eid]:
                        continue
                    barred = self._legal_block(e_idx, d_idx, s_idx)
                    if barred:
                        self.legal_blocked.setdefault((d_idx, s_idx), set()).add(barred)
                        continue
                    for w_idx, ws in enumerate(self.workstations):
                        wid = ws["id"]
                        if sid not in self.ws_op_shifts[wid]:
                            continue
                        if not compatible_on(e_idx, w_idx, eid, day):
                            continue
                        if self._ws_unavailable_on(wid, day):
                            continue
                        var = self.model.NewBoolVar(f"x_{e_idx}_{d_idx}_{s_idx}_{w_idx}")
                        self.x[e_idx, d_idx, s_idx, w_idx] = var
                        self.vars_by_emp_day.setdefault((e_idx, d_idx), []).append(var)
                        self.vars_by_emp_day_shift.setdefault((e_idx, d_idx, s_idx), []).append(var)
                        self.vars_by_day_shift.setdefault((d_idx, s_idx), []).append(var)
                        self.vars_by_day_shift_ws.setdefault((d_idx, s_idx, w_idx), []).append(var)
                        self.vars_by_emp.setdefault(e_idx, []).append((d_idx, s_idx, w_idx, var))
                        self.vars_by_shift_ws.setdefault((s_idx, w_idx), []).append((e_idx, d_idx, var))

        logger.info(
            "Model has %d decision variables "
            "(search space: %d employees × %d days × %d shifts × %d workstations)",
            len(self.x), self.num_emp, self.num_days, self.num_shifts, self.num_ws,
        )

    # ---- Hard constraints --------------------------------------------------

    def _add_hard_constraints(self) -> None:
        # strong but not blocking (soft mode only — see _require_min_staffing)
        self.min_emp_penalty = max(self.prio_weights.values()) * 20
        self.hard_staffing_count = 0
        self._pin_locked_assignments()
        self._add_fixed_assignments()
        self._limit_one_workstation_per_shift()
        self._limit_workstation_staffing()
        self._limit_one_shift_per_day()
        self._limit_shift_staffing()
        self._cover_demand_curves()
        self._add_recovery_days()
        self._limit_weekly_days()
        self._limit_min_rest()
        self._limit_consecutive_days()
        self._limit_personal_nights_and_weekends()
        self._add_legal_hour_limits()
        self._add_sunday_rest()
        self._add_skill_mix_rules()
        self._add_pairing_rules()

    def _rule_breach(self, name: str, upper: int, hard: bool, conflict: Callable[[], Conflict] | None = None):
        """A soft rule's breach variable (0 … upper), or None for a hard rule.
        While looking for what clashes (`relaxed`) a hard rule gets one too."""
        if hard and not self.relaxed:
            return None
        var = self.model.NewIntVar(0, upper, name)
        if hard:
            self.relaxable.append((var, conflict()))
            return var
        self.rule_breaches.append((var, upper))
        return var

    def _skills_on(self, e_idx: int, d_idx: int) -> set:
        """What an employee holds on a period day: their skills without those
        whose skill_expiry has passed by then."""
        eid = self.employees[e_idx]["id"]
        day = self.days[d_idx]
        expiry = self.emp_skill_expiry[eid]
        if not any(day > last for last in expiry.values()):
            return self.emp_skills[eid]
        return {s for s in self.emp_skills[eid] if not (s in expiry and day > expiry[s])}

    def _add_skill_mix_rules(self) -> None:
        """Skill mix per slot (skill_mix.py): a staffed slot needs at least
        `count` people who count toward an at_least rule, and may hold at most
        `count` toward an at_most one. A slot is a (day, shift) at one
        workstation, or summed over all of them when the rule names none."""
        for r_idx, rule in enumerate(self.mix_rules):
            slots: dict = {}
            for (s_idx, w_idx), members in self.vars_by_shift_ws.items():
                if not skill_mix.applies(rule, self.shifts[s_idx]["id"], self.workstations[w_idx]["id"]):
                    continue
                for e_idx, d_idx, var in members:
                    key = (d_idx, s_idx, w_idx) if rule.workstation_id else (d_idx, s_idx)
                    everyone, matching = slots.setdefault(key, ([], []))
                    everyone.append(var)
                    if skill_mix.counts_toward(rule, self._skills_on(e_idx, d_idx), self.mix_catalog):
                        matching.append(var)
            for key, (everyone, matching) in slots.items():
                name = f"mix_{r_idx}_" + "_".join(map(str, key))
                if rule.kind == skill_mix.AT_MOST:
                    if len(matching) <= rule.count:
                        continue
                    over = self._rule_breach(name, len(matching) - rule.count, rule.hard, lambda r=rule, k=key: self._mix_conflict(r, k))
                    self.model.Add(sum(matching) <= rule.count + (over if over is not None else 0))
                elif rule.count > 0:
                    staffed = self.model.NewBoolVar(name + "_staffed")
                    self.model.AddMaxEquality(staffed, everyone)
                    short = self._rule_breach(name, rule.count, rule.hard, lambda r=rule, k=key: self._mix_conflict(r, k))
                    self.model.Add(sum(matching) + (short if short is not None else 0) >= rule.count * staffed)
        if self.mix_rules:
            logger.info("Skill-mix rules: %d (%d soft breach terms)", len(self.mix_rules), len(self.rule_breaches))

    def _mix_conflict(self, rule, key: tuple) -> Conflict:
        shift_names = {s["id"]: s["name"] for s in self.shifts}
        ws_names = {w["id"]: w["name"] for w in self.workstations}
        shift = self.shifts[key[1]]
        ws = self.workstations[key[2]] if len(key) > 2 else None
        what = skill_mix.describe(rule, lambda i: shift_names.get(i, i), lambda i: ws_names.get(i, i))
        return Conflict(
            rule="skill_mix", date=self.days[key[0]], shift_id=shift["id"], workstation_id=ws and ws["id"],
            text=f"Skill mix on {self.days[key[0]]} {shift['name']}: {what}",
        )

    def _pair_conflict(self, rule, d_idx: int) -> Conflict:
        names = {e["id"]: e["name"] for e in self.employees}
        a, b = names.get(rule.employee_id, rule.employee_id), names.get(rule.partner_id, rule.partner_id)
        what = {
            skill_mix.MENTOR: f"{a} only works alongside {b}",
            skill_mix.TOGETHER: f"{a} and {b} work the same shift",
            skill_mix.APART: f"{a} and {b} never share a shift",
        }[rule.kind]
        return Conflict(
            rule="pairing", date=self.days[d_idx], employee_id=rule.employee_id,
            text=f"Pairing on {self.days[d_idx]}: {what}",
        )

    def _add_pairing_rules(self) -> None:
        """Pairing (skill_mix.py): a trainee only where their mentor is, two
        people on the same shift whenever both work, or never on the same one."""
        index = {e["id"]: i for i, e in enumerate(self.employees)}
        for r_idx, rule in enumerate(self.pair_rules):
            a, b = index.get(rule.employee_id), index.get(rule.partner_id)
            if a is None or b is None:
                continue
            if rule.kind == skill_mix.MENTOR:
                for d_idx, s_idx, w_idx, var in self.vars_by_emp.get(a, []):
                    mentor = self.x.get((b, d_idx, s_idx, w_idx))
                    slack = self._rule_breach(f"mentor_{r_idx}_{d_idx}_{s_idx}_{w_idx}", 1, rule.hard, lambda r=rule, d=d_idx: self._pair_conflict(r, d))
                    self.model.Add(var <= (mentor if mentor is not None else 0) + (slack if slack is not None else 0))
            elif rule.kind == skill_mix.APART:
                for d_idx in range(self.num_days):
                    for s_idx in range(self.num_shifts):
                        both = (self._works_var(a, d_idx, s_idx), self._works_var(b, d_idx, s_idx))
                        if any(v is None for v in both):
                            continue
                        slack = self._rule_breach(f"apart_{r_idx}_{d_idx}_{s_idx}", 1, rule.hard, lambda r=rule, d=d_idx: self._pair_conflict(r, d))
                        self.model.Add(both[0] + both[1] <= 1 + (slack if slack is not None else 0))
            elif rule.kind == skill_mix.TOGETHER:
                for d_idx in range(self.num_days):
                    day_a = self.vars_by_emp_day.get((a, d_idx))
                    day_b = self.vars_by_emp_day.get((b, d_idx))
                    if not day_a or not day_b:
                        continue
                    works_a, works_b = sum(day_a), sum(day_b)
                    slack = self._rule_breach(f"together_{r_idx}_{d_idx}", 1, rule.hard, lambda r=rule, d=d_idx: self._pair_conflict(r, d))
                    extra = slack if slack is not None else 0
                    for s_idx in range(self.num_shifts):
                        on_a = self._works_var(a, d_idx, s_idx)
                        on_b = self._works_var(b, d_idx, s_idx)
                        if on_a is None and on_b is None:
                            continue
                        on_a = on_a if on_a is not None else 0
                        on_b = on_b if on_b is not None else 0
                        # Both working that day ⇒ the same shift.
                        self.model.Add(on_a - on_b <= 1 - works_b + extra)
                        self.model.Add(on_b - on_a <= 1 - works_a + extra)

    def _pin_locked_assignments(self) -> None:
        """0) Assignments the caller fixed: solve around them, don't re-decide them.

        Each locked row forces its decision variable to 1, which every other
        constraint then has to accommodate — the plan that comes back contains
        the row, or no plan comes back at all. A row with no variable behind it
        (the employee is marked absent that day, lacks the skill, or the
        workstation doesn't run that shift) is impossible by construction: it
        is dropped with a note instead, so one stale lock cannot cost the
        caller the whole solve.
        """
        if not self.locked_assignments:
            return

        emp_idx = {e["id"]: i for i, e in enumerate(self.employees)}
        shift_idx = {s["id"]: i for i, s in enumerate(self.shifts)}
        ws_idx = {w["id"]: i for i, w in enumerate(self.workstations)}

        pinned = 0
        for lock in self.locked_assignments:
            e_idx = emp_idx.get(lock["employee_id"])
            s_idx = shift_idx.get(lock["shift_id"])
            w_idx = ws_idx.get(lock["workstation_id"])
            d_idx = self.day_index.get(parse_date(lock["date"]))
            where = (
                f"{lock['employee_id']} on {lock['date']} "
                f"(shift {lock['shift_id']}, workstation {lock['workstation_id']})"
            )
            if None in (e_idx, s_idx, w_idx, d_idx):
                self.lock_warnings.append(f"{where}: unknown employee, shift, workstation or date")
                continue
            var = self.x.get((e_idx, d_idx, s_idx, w_idx))
            if var is None:
                history = self._history_block(lock["employee_id"], d_idx, lock["shift_id"])
                if history:
                    self.lock_warnings.append(f"{where}: {history}")
                elif self._ws_unavailable_on(lock["workstation_id"], self.days[d_idx]):
                    self.lock_warnings.append(f"{where}: the workstation is closed that day")
                else:
                    self.lock_warnings.append(
                        f"{where}: not a possible assignment (absence, missing skill, "
                        f"or the workstation does not run that shift)"
                    )
                continue
            if self.relaxed:
                emp, shift = self.employees[e_idx], self.shifts[s_idx]
                self.relaxable.append((1 - var, Conflict(
                    rule="locked_assignment", date=self.days[d_idx], shift_id=shift["id"],
                    workstation_id=lock["workstation_id"], employee_id=emp["id"],
                    text=f"{emp['name']} locked on {shift['name']} at "
                         f"{self.workstations[w_idx]['name']} on {self.days[d_idx]}",
                )))
            else:
                self.model.Add(var == 1)
            pinned += 1

        logger.info(
            "Locked assignments: %d pinned, %d dropped",
            pinned, len(self.lock_warnings),
        )

    def _add_fixed_assignments(self) -> None:
        """0b) Fixed assignments — rotations, recurring commitments.

        Not hard constraints: a typical rotation (six working days out of
        eight) breaks the weekly day cap somewhere, and one clash must not cost
        the whole plan. Each becomes a violation term instead, which _solve
        minimises before anything else — so every fixed assignment that can be
        kept is kept, and the rest are named in the result.

        With `keep_fixed_assignments` off they are not in the model at all:
        the plan is what the solver would do without any rotation.
        """
        if not self.keep_fixed:
            if any(self.emp_fixed.values()):
                logger.info("Fixed assignments ignored (keep_fixed_assignments=False)")
            return
        shift_index = {s["id"]: i for i, s in enumerate(self.shifts)}
        for e_idx, emp in enumerate(self.employees):
            for fixed in self.emp_fixed.get(emp["id"], []):
                day = parse_date(fixed["date"])
                d_idx = self.day_index.get(day)
                if d_idx is None:
                    continue  # outside the period — not this plan's concern
                sid = fixed.get("shift_id")
                if sid is None:
                    day_vars = self.vars_by_emp_day.get((e_idx, d_idx))
                    if day_vars:  # nothing to keep off when they cannot work anyway
                        label = f"{emp['name']} {day} off"
                        self.fixed_terms.append((e_idx, d_idx, None, sum(day_vars), label))
                    continue
                s_idx = shift_index.get(sid)
                shift_name = self.shifts[s_idx]["name"] if s_idx is not None else sid
                label = f"{emp['name']} {day} {shift_name}"
                works = self._works_var(e_idx, d_idx, s_idx) if s_idx is not None else None
                if works is None:
                    self.fixed_warnings.append(f"{label} ({self._why_not(emp, day, d_idx, sid)})")
                    continue
                self.fixed_terms.append((e_idx, d_idx, s_idx, 1 - works, label))
        if self.fixed_terms or self.fixed_warnings:
            logger.info(
                "Fixed assignments: %d to keep, %d impossible",
                len(self.fixed_terms), len(self.fixed_warnings),
            )

    def _why_not(self, emp: dict, day, d_idx: int, sid: str) -> str:
        """Why no variable exists for this employee on this shift that day."""
        if sid not in self.shift_weekdays:
            return "unknown shift"
        if day in self.emp_unavail[emp["id"]]:
            return "absent that day"
        if sid not in self.emp_avail_shifts[emp["id"]]:
            return "the shift is not among their available shifts"
        history = self._history_block(emp["id"], d_idx, sid)
        if history:
            return history
        if emp["id"] in self.emp_no_nights and self.shift_is_night.get(sid):
            return "they do not work night shifts"
        if not hasattr(self, "_shift_pos"):
            self._shift_pos = {s["id"]: i for i, s in enumerate(self.shifts)}
            self._emp_pos = {e["id"]: i for i, e in enumerate(self.employees)}
        s_idx = self._shift_pos.get(sid)
        barred = self._legal_block(self._emp_pos[emp["id"]], d_idx, s_idx) if s_idx is not None else None
        if barred:
            return f"labor law: {barred}"
        if self.day_wd[d_idx] not in self.shift_weekdays[sid]:
            return "the shift does not run on that weekday"
        if not self._shift_open_somewhere(sid, day):
            return "every workstation running that shift is closed"
        return "no workstation running that shift needs their capabilities"

    def _limit_one_workstation_per_shift(self) -> None:
        """1) At most one workstation per (employee, day, shift)."""
        for terms in self.vars_by_emp_day_shift.values():
            self.model.Add(sum(terms) <= 1)

    def _limit_workstation_staffing(self) -> None:
        """2) Minimum and maximum employees per (day, shift, workstation).
        Multiple employees may be assigned to the same workstation+shift,
        bounded by the workstation's configured staffing limits
        (max_employees=None means no explicit cap beyond what other constraints
        allow). The minimum is soft or hard per `min_staffing_mode`; the maximum
        is always hard."""
        for (d_idx, s_idx, w_idx), terms in self.vars_by_day_shift_ws.items():
            wid = self.workstations[w_idx]["id"]
            # A demand curve for this weekday replaces the per-shift minimum.
            min_emp = 0 if (w_idx, self.day_wd[d_idx]) in self.ws_demand else self.ws_min_emp.get(wid, 1)
            max_emp = self.ws_max_emp.get(wid)
            if min_emp > 0:
                self._require_min_staffing(
                    terms, min_emp, f"ws_shortfall_{w_idx}_{d_idx}_{s_idx}",
                    self.prio_weights.get(self.ws_priority[wid], 100),
                    lambda d=d_idx, s=s_idx, w=w_idx, n=min_emp: self._staffing_conflict(d, s, w, n),
                    seat=True,
                )
            if max_emp is not None:
                self.model.Add(sum(terms) <= max_emp)

    def _limit_one_shift_per_day(self) -> None:
        """3) At most one shift per (employee, day) – no double shifts."""
        for terms in self.vars_by_emp_day.values():
            self.model.Add(sum(terms) <= 1)

    def _staffing_conflict(self, d_idx: int, s_idx: int, w_idx: int | None, need: int, have: int | None = None) -> Conflict:
        shift = self.shifts[s_idx]
        ws = self.workstations[w_idx] if w_idx is not None else None
        where = f"at {ws['name']}" if ws else "over all workstations"
        text = f"{self.days[d_idx]} {shift['name']} {where} needs {need}"
        if have is not None:
            text += f", only {have} qualified and available" if have else ", nobody is qualified and available"
        return Conflict(
            rule="min_staffing", date=self.days[d_idx], shift_id=shift["id"],
            workstation_id=ws and ws["id"], text=text,
        )

    def _demand_conflict(self, d_idx: int, w_idx: int, hour: int, need: int) -> Conflict:
        ws = self.workstations[w_idx]
        return Conflict(
            rule="demand", date=self.days[d_idx], workstation_id=ws["id"],
            text=f"{self.days[d_idx]} {ws['name']} needs {need} from {hour:02d}:00 to {hour + 1:02d}:00",
        )

    def unfillable_slots(self) -> list[Conflict]:
        """Minimums no plan can reach, because fewer people are qualified and
        available than the slot needs. A slot nobody can take has no decision
        variable at all, so the model itself would never notice it."""
        out = []
        for d_idx, day in enumerate(self.days):
            wday = self.day_wd[d_idx]
            for s_idx, shift in enumerate(self.shifts):
                sid = shift["id"]
                if wday not in self.shift_weekdays[sid]:
                    continue
                for w_idx, ws in enumerate(self.workstations):
                    if sid not in self.ws_op_shifts[ws["id"]] or self._ws_unavailable_on(ws["id"], day):
                        continue
                    if (w_idx, wday) in self.ws_demand:
                        continue
                    need = self.ws_min_emp.get(ws["id"], 1)
                    have = len(self.vars_by_day_shift_ws.get((d_idx, s_idx, w_idx), []))
                    if have < need:
                        out.append(self._staffing_conflict(d_idx, s_idx, w_idx, need, have))
                need = self._shift_min_emp(sid, wday)
                if need > 0 and self._shift_open_somewhere(sid, day):
                    have = sum(1 for e_idx in range(self.num_emp) if self.vars_by_emp_day_shift.get((e_idx, d_idx, s_idx)))
                    if have < need:
                        out.append(self._staffing_conflict(d_idx, s_idx, None, need, have))
            for w_idx, ws in enumerate(self.workstations):
                curve = self.ws_demand.get((w_idx, wday))
                if curve is None or self._ws_unavailable_on(ws["id"], day):
                    continue
                for hour, need in enumerate(curve):
                    if d_idx == 0:
                        need -= self._history_on_duty(w_idx, hour)
                    if need > 0 and len(self._demand_cover_terms(d_idx, w_idx, hour)) < need:
                        out.append(self._demand_conflict(d_idx, w_idx, hour, need))
        return out

    def _require_min_staffing(
        self, terms, min_emp: int, name: str, weight: int, conflict: Callable[[], Conflict], seat: bool = False,
    ) -> None:
        """Enforce `min_emp` over `terms`, the way `min_staffing_mode` asks for.

        Hard: the sum may not fall below the minimum, so a period that cannot be
        staffed comes back infeasible rather than quietly understaffed. Soft
        (the default): a shortfall variable is minimised before anything else
        (see _solve), so the solver fills every slot it can and still returns a
        plan when some cannot be filled. `weight` ranks slots against each other
        when not all of them can be — a high-priority workstation first.
        """
        if self.min_staffing_hard:
            self.model.Add(sum(terms) >= min_emp)
            self.hard_staffing_count += 1
            return
        shortfall = self.model.NewIntVar(0, min_emp, name)
        self.model.Add(shortfall >= min_emp - sum(terms))
        self.shortfall_vars.append((shortfall, weight, min_emp))
        if seat:
            self.seat_vars.append(shortfall)
        if self.relaxed and self.cfg["min_staffing_mode"] == "hard":
            self.relaxable.append((shortfall, conflict()))

    def _limit_shift_staffing(self) -> None:
        """3b) Minimum and maximum employees per (day, shift), summed across all
        workstations operating that shift. The minimum follows
        `min_staffing_mode` (see `_require_min_staffing`); max_employees is
        always a hard constraint."""
        for (d_idx, s_idx), shift_day_terms in self.vars_by_day_shift.items():
            sid = self.shifts[s_idx]["id"]
            wday = self.day_wd[d_idx]
            min_emp = self._shift_min_emp(sid, wday)
            max_emp = self._shift_max_emp(sid, wday)
            if min_emp > 0:
                # A shift's minimum is house-wide, so it ranks with the most
                # important workstation.
                self._require_min_staffing(
                    shift_day_terms, min_emp, f"shortfall_{s_idx}_{d_idx}",
                    max(self.prio_weights.values()),
                    lambda d=d_idx, s=s_idx, n=min_emp: self._staffing_conflict(d, s, None, n),
                )
            if max_emp is not None:
                self.model.Add(sum(shift_day_terms) <= max_emp)

        if self.min_staffing_hard:
            logger.info(
                "Hard staffing minimum: %d mandatory coverage constraints "
                "(a period that cannot be staffed will come back infeasible)",
                self.hard_staffing_count,
            )
        else:
            logger.info(
                "Soft staffing minimum: %d shortfall terms, covered first",
                len(self.shortfall_vars),
            )

    def _add_recovery_days(self) -> None:
        """4) Per-shift forced recovery days (night-shift recovery generalized
        to any shift via free_days_after_shift; 0 recovery days = disabled for
        that shift)."""
        if self.max_nights <= 1 and not any(
            self._shift_recovery_days(sid, wday) > 0 for (sid, wday) in self.shift_wt
        ):
            return

        # (e, d) -> [(recovery days, work vars)] of the shifts that need rest,
        # nights that may form a block apart from everything else.
        resting: dict = {}
        nights: dict = {}
        for (e_idx, d_idx, s_idx), shift_vars in self.vars_by_emp_day_shift.items():
            sid = self.shifts[s_idx]["id"]
            rec_days = self._shift_recovery_days(sid, self.day_wd[d_idx])
            if self._block_night(sid):
                nights.setdefault((e_idx, d_idx), []).append((rec_days, shift_vars))
            elif rec_days > 0 and shift_vars:
                resting.setdefault((e_idx, d_idx), []).append((rec_days, shift_vars))
        # One linear row per (employee, day, offset): at most one shift a day
        # means each side sums to <= 1, so "tired + working the day after <= 1"
        # is exactly "a shift needing rest rules the next days out".
        for (e_idx, d_idx), groups in resting.items():
            for offset in range(1, max(rec for rec, _ in groups) + 1):
                rd = d_idx + offset
                nxt = self.vars_by_emp_day.get((e_idx, rd), [])
                if rd >= self.num_days or not nxt:
                    continue
                tired = [v for rec, vs in groups if rec >= offset for v in vs]
                self.model.Add(sum(tired) + sum(nxt) <= 1)
        if self.max_nights > 1:
            self._add_night_blocks(nights)

    def _add_night_blocks(self, nights: dict) -> None:
        """Nights in a row (max_consecutive_nights > 1): the recovery days come
        after the last one. For a night on day d and a day d+k inside its
        recovery, another shift is ruled out, and a night is allowed only when
        the night before it is worked too — so a block has no gaps. No more
        than max_consecutive_nights in a row, counting a block already running
        at the period start."""
        on = {key: [v for _rec, vs in groups for v in vs] for key, groups in nights.items()}
        for (e_idx, d_idx), groups in nights.items():
            for offset in range(1, max(rec for rec, _ in groups) + 1):
                rd = d_idx + offset
                tired = sum(v for rec, vs in groups if rec >= offset for v in vs)
                if rd >= self.num_days:
                    # Confirmed after the period: only a night may follow, and
                    # only in an unbroken block.
                    after = rd - self.num_days + 1
                    if after not in self.later_worked.get(e_idx, ()):
                        continue
                    later = self.later_nights.get(e_idx, ())
                    if after not in later:
                        self.model.Add(tired == 0)
                    elif rd - 1 < self.num_days:
                        self.model.Add(tired <= sum(on.get((e_idx, rd - 1), [])))
                    elif after - 1 not in later:
                        self.model.Add(tired == 0)
                    continue
                tonight = on.get((e_idx, rd), [])
                other = [
                    v for s_idx, shift in enumerate(self.shifts) if not self._block_night(shift["id"])
                    for v in self.vars_by_emp_day_shift.get((e_idx, rd, s_idx), [])
                ]
                if other:
                    self.model.Add(tired + sum(other) <= 1)
                if offset > 1 and tonight:
                    self.model.Add(tired + sum(tonight) <= 1 + sum(on.get((e_idx, rd - 1), [])))
        for e_idx in range(self.num_emp):
            for first in range(self.num_days - self.max_nights):
                window = [on.get((e_idx, d), []) for d in range(first, first + self.max_nights + 1)]
                if all(window):
                    self.model.Add(sum(v for day in window for v in day) <= self.max_nights)
            later = self.later_nights.get(e_idx, set())
            running = 0
            while running + 1 in later:
                running += 1
            for already in range(1, min(running, self.max_nights) + 1):
                first = max(0, self.num_days - (self.max_nights - already + 1))
                window = [v for d in range(first, self.num_days) for v in on.get((e_idx, d), [])]
                if len(window) > self.max_nights - already:
                    self.model.Add(sum(window) <= self.max_nights - already)
            before = self.history_nights.get(e_idx, set())
            running = 0
            while running + 1 in before:
                running += 1
            for already in range(1, min(running, self.max_nights) + 1):
                window = [v for d in range(min(self.max_nights - already + 1, self.num_days)) for v in on.get((e_idx, d), [])]
                if len(window) > self.max_nights - already:
                    self.model.Add(sum(window) <= self.max_nights - already)
            for d_idx in range(1, min(self.night_chain_until.get(e_idx, 0), self.num_days - 1) + 1):
                if on.get((e_idx, d_idx)):
                    self.model.Add(sum(on[e_idx, d_idx]) <= sum(on.get((e_idx, d_idx - 1), [])))

    def _calendar_weeks(self) -> list[tuple[int, list[int]]]:
        """Monday–Sunday weeks the period touches: (index of the Monday,
        negative when it lies before the period, [period day indices])."""
        weeks: dict = {}
        for d_idx, day in enumerate(self.days):
            weeks.setdefault(d_idx - day.weekday(), []).append(d_idx)
        return sorted(weeks.items())

    def _limit_weekly_days(self) -> None:
        """5) Maximum working days per calendar week, Monday to Sunday
        (configurable, 0 = disabled). Days already worked in the week before
        the period starts (history) count, so a period starting on a Thursday
        does not reopen the week."""
        if self.max_weekly <= 0:
            return
        for e_idx in range(self.num_emp):
            worked_before = self.history_worked.get(e_idx, set())
            for monday, week_days in self._calendar_weeks():
                already = sum(1 for d in range(monday, 0) if -d in worked_before)
                already += self._later_in_week(e_idx, monday)
                terms = [var for d_idx in week_days for var in self.vars_by_emp_day.get((e_idx, d_idx), [])]
                workable = sum(1 for d_idx in week_days if self.vars_by_emp_day.get((e_idx, d_idx)))
                if terms and already + workable > self.max_weekly:
                    self.model.Add(sum(terms) <= max(0, self.max_weekly - already))

    def _later_in_week(self, e_idx: int, monday: int) -> int:
        """Confirmed days after the period in the week starting at `monday`."""
        worked = self.later_worked.get(e_idx, ())
        return sum(1 for d in range(self.num_days, monday + 7) if d - self.num_days + 1 in worked)

    def _limit_min_rest(self) -> None:
        """6) Minimum rest between shifts on consecutive days (configurable).

        A shift whose end_time is at or before its start_time runs past
        midnight, so it eats into the following day: its end lies at
        end_time + 24h counted from the day it started. Rest is measured
        between that absolute end and the next day's absolute start, which also
        makes a straight overlap (negative rest) visible. Overlaps are forbidden
        even with min_rest disabled — nobody works two shifts at once.
        """
        # Start/end times are per-weekday, so forbidden shift-to-shift
        # transitions are cached per (weekday1, weekday2) pair rather than
        # computed once globally.
        forbidden_cache: dict = {}

        def _forbidden_transitions(wd1: str, wd2: str, min_rest: float, gap: int):
            key = (wd1, wd2, min_rest, gap)
            if key in forbidden_cache:
                return forbidden_cache[key]
            pairs = []
            for s1_idx, s1 in enumerate(self.shifts):
                sid1 = s1["id"]
                if (sid1, wd1) not in self.shift_wt:
                    continue
                recovers = self._shift_recovery_days(sid1, wd1) > 0
                for s2_idx, s2 in enumerate(self.shifts):
                    sid2 = s2["id"]
                    if (sid2, wd2) not in self.shift_wt:
                        continue
                    if gap == 1 and recovers and not (self._block_night(sid1) and self._block_night(sid2)):
                        # Already covered, and more strictly: the next day is
                        # off entirely. Shifts with no forced recovery, and
                        # two nights of one block, still need the rest check.
                        continue
                    rest_hours = self._rest_hours(sid1, wd1, sid2, wd2, gap)
                    # On-call time is rest time: it needs no rest around it,
                    # but nobody is on two duties at once.
                    rest_needed = legal.needs_rest(self.shift_duty[sid1]) and legal.needs_rest(self.shift_duty[sid2])
                    if rest_hours < 0 or (rest_needed and rest_hours < min_rest):
                        pairs.append((s1_idx, s2_idx))
            forbidden_cache[key] = pairs
            return pairs

        total_forbidden = 0
        reach = self._rest_reach()
        for e_idx in range(self.num_emp):
            for gap in range(1, reach + 1):
                for d_idx in range(self.num_days - gap):
                    d2 = d_idx + gap
                    for s1_idx, s2_idx in _forbidden_transitions(
                        self.day_wd[d_idx], self.day_wd[d2], self._rest_for(e_idx, d2), gap,
                    ):
                        late_vars = self.vars_by_emp_day_shift.get((e_idx, d_idx, s1_idx))
                        early_vars = self.vars_by_emp_day_shift.get((e_idx, d2, s2_idx))
                        if not late_vars or not early_vars:
                            continue
                        self.model.Add(sum(late_vars) + sum(early_vars) <= 1)
                        total_forbidden += 1

        if total_forbidden:
            logger.info(
                "Added %d forbidden shift-transition constraints "
                "(rest < %.1fh, or the shifts overlap past midnight)",
                total_forbidden, self.min_rest,
            )

    def _limit_consecutive_days(self) -> None:
        """7) Maximum consecutive working days (configurable, 0 = disabled)."""
        if self.max_consec <= 0:
            return
        for e_idx in range(self.num_emp):
            for d_idx in range(self.num_days - self.max_consec):
                window_terms = []
                for d in range(d_idx, d_idx + self.max_consec + 1):
                    day_terms = self.vars_by_emp_day.get((e_idx, d))
                    if not day_terms:
                        break
                    window_terms.extend(day_terms)
                else:
                    self.model.Add(sum(window_terms) <= self.max_consec)

            # Windows that begin before the period: the days already worked
            # there (history) use up part of the allowance.
            worked_before = self.history_worked.get(e_idx, set())
            for first in range(-self.max_consec, 0):
                already = sum(1 for d in range(first, 0) if -d in worked_before)
                if not already:
                    continue
                allowed = self.max_consec - already
                window_terms = []
                days_in_period = 0
                for d in range(0, min(first + self.max_consec + 1, self.num_days)):
                    day_terms = self.vars_by_emp_day.get((e_idx, d))
                    if not day_terms:
                        break  # a day they cannot work ends the streak anyway
                    window_terms.extend(day_terms)
                    days_in_period += 1
                else:
                    if days_in_period > allowed:
                        self.model.Add(sum(window_terms) <= allowed)

            # ... and windows that end after it: with every day outside the
            # period worked, at least one inside has to stay free.
            worked_after = self.later_worked.get(e_idx, set())
            for last in range(self.num_days, self.num_days + self.max_consec):
                first = last - self.max_consec
                inside = range(max(first, 0), self.num_days)
                outside_free = any(d - self.num_days + 1 not in worked_after for d in range(self.num_days, last + 1)) or any(
                    -d not in worked_before for d in range(first, 0)
                )
                if outside_free or not all(self.vars_by_emp_day.get((e_idx, d)) for d in inside):
                    continue
                terms = [v for d in inside for v in self.vars_by_emp_day[e_idx, d]]
                self.model.Add(sum(terms) <= len(inside) - 1)

    def _limit_personal_nights_and_weekends(self) -> None:
        """8) Personal limits: max_nights_per_month and max_weekends_per_month,
        per employee and calendar month. What the confirmed roster already holds
        of that month outside the period counts (_load_month_counts).

        A weekend counts when Saturday or Sunday is worked; it belongs to the
        month of its Saturday. Hard mode caps the count; soft mode lets it go
        over, minimised in _solve right after coverage — so it only goes over
        to fill a slot that would otherwise stay empty.
        (no_night_shifts is handled at variable creation: always hard.)
        """
        night_idx = [i for i, s in enumerate(self.shifts) if self.shift_is_night[s["id"]] and not self._on_call(i)]
        on_call_idx = [i for i in range(self.num_shifts) if self._on_call(i)]
        for e_idx, emp in enumerate(self.employees):
            max_nights = emp.get("max_nights_per_month")
            max_weekends = emp.get("max_weekends_per_month")
            max_on_call = emp.get("max_on_call_per_month")
            max_lent = emp.get("max_lent_per_month")
            home = self._home_index(emp)
            if max_lent is not None and home is not None:
                by_month = {}
                for d_idx, _s, w_idx, var in self.vars_by_emp.get(e_idx, []):
                    if w_idx != home:
                        day = self.days[d_idx]
                        by_month.setdefault((day.year, day.month), []).append(var)
                for (year, month), terms in by_month.items():
                    self._cap_personal(terms, max(0, max_lent - self.month_lent.get((e_idx, year, month), 0)), f"lent_{e_idx}_{year}_{month}")
            if max_on_call is not None and on_call_idx:
                by_month: dict = {}
                for d_idx, day in enumerate(self.days):
                    for s_idx in on_call_idx:
                        by_month.setdefault((day.year, day.month), []).extend(
                            self.vars_by_emp_day_shift.get((e_idx, d_idx, s_idx), [])
                        )
                for (year, month), terms in by_month.items():
                    self._cap_personal(terms, max(0, max_on_call - self.month_on_call.get((e_idx, year, month), 0)), f"on_call_{e_idx}_{year}_{month}")
            if max_nights is not None and night_idx:
                by_month: dict = {}
                for d_idx, day in enumerate(self.days):
                    for s_idx in night_idx:
                        by_month.setdefault((day.year, day.month), []).extend(
                            self.vars_by_emp_day_shift.get((e_idx, d_idx, s_idx), [])
                        )
                for (year, month), terms in by_month.items():
                    self._cap_personal(terms, max(0, max_nights - self.month_nights.get((e_idx, year, month), 0)), f"nights_{e_idx}_{year}_{month}")
            if max_weekends is not None:
                weekends: dict = {}  # Saturday -> [vars of that Saturday and Sunday]
                for d_idx, day in enumerate(self.days):
                    saturday = weekend_key(day, self.holidays)
                    if saturday is None:
                        continue
                    weekends.setdefault(saturday, []).extend(
                        self.vars_by_emp_day.get((e_idx, d_idx), [])
                    )
                by_month = {}
                for saturday, terms in weekends.items():
                    if not terms:
                        continue
                    if saturday in self.month_weekends.get((e_idx, saturday.year, saturday.month), ()):
                        continue  # already begun outside the period: not one more
                    worked = self.model.NewBoolVar(f"weekend_{e_idx}_{saturday}")
                    for var in terms:
                        self.model.AddImplication(var, worked)
                    by_month.setdefault((saturday.year, saturday.month), []).append(worked)
                for (year, month), terms in by_month.items():
                    already = len(self.month_weekends.get((e_idx, year, month), ()))
                    self._cap_personal(terms, max(0, max_weekends - already), f"weekends_{e_idx}_{year}_{month}")

    def _cap_personal(self, terms: list, limit: int, name: str) -> None:
        if len(terms) <= limit:
            return  # cannot be exceeded
        if self.personal_limits_hard:
            self.model.Add(sum(terms) <= limit)
            return
        excess = self.model.NewIntVar(0, len(terms), f"excess_{name}")
        self.model.Add(sum(terms) - excess <= limit)
        self.personal_excess.append((excess, len(terms)))

    def _add_legal_hour_limits(self) -> None:
        """9) Labor law over more than one day (legal.py), net hours:

        - the 48 h weekly average over `labor_law_averaging_weeks`, as a cap
          on every window of that many weeks ending inside the period;
        - a minor: 40 h and 5 days per calendar week (Monday–Sunday);
        - maternity protection: 90 h in any 14 days.

        Days before the period count with what `history` says was worked
        there; days before the history are taken as free. Day caps, nights
        and Sundays are ruled out at variable creation (_legal_block).
        """
        if not self.legal:
            return
        window = self.legal.averaging_weeks * 7
        cap = round(self.legal.average_week_hours * self.legal.averaging_weeks * 60)
        # (e_idx, d_idx) -> net-hour terms, and the longest shift they could work.
        hour_terms: dict = {}
        longest: dict = {}
        for (e_idx, d_idx, s_idx), shift_vars in self.vars_by_emp_day_shift.items():
            minutes = self.net_minutes[s_idx, d_idx]
            hour_terms.setdefault((e_idx, d_idx), []).extend(minutes * v for v in shift_vars)
            longest[e_idx, d_idx] = max(longest.get((e_idx, d_idx), 0), minutes)

        for e_idx in range(self.num_emp):
            before = self.history_minutes.get(e_idx, {})
            after = self.later_minutes.get(e_idx, {})
            prefix: list = []  # prefix[d] = net minutes worked on days 0..d, built when first needed

            def _prefix_sums(e_idx=e_idx, prefix=prefix) -> list:
                """Running totals of the person's planned hours: a window is then
                the difference of two of them, so the windows of a long
                averaging period stay one small constraint each instead of
                re-summing every day inside them."""
                if not prefix:
                    running = None
                    for d in range(self.num_days):
                        top = sum(longest.get((e_idx, d2), 0) for d2 in range(d + 1))
                        total = self.model.NewIntVar(0, top, f"legal_hours_{e_idx}_{d}")
                        todays = sum(hour_terms.get((e_idx, d), []))
                        self.model.Add(total == (running if running is not None else 0) + todays)
                        prefix.append(total)
                        running = total
                return prefix

            def _cap(first: int, last: int, limit: int, e_idx=e_idx, before=before, after=after, prefix_sums=_prefix_sums) -> None:
                """sum over days first..last (period indices; < 0 = history,
                beyond the period = later shifts) <= limit."""
                worked_before = sum(before.get(-d, 0) for d in range(first, min(0, last + 1)))
                worked_before += sum(after.get(d - self.num_days + 1, 0) for d in range(self.num_days, last + 1))
                days = range(max(first, 0), min(last, self.num_days - 1) + 1)
                if worked_before + sum(longest.get((e_idx, d), 0) for d in days) <= limit:
                    return  # cannot be exceeded
                if not days:
                    return
                running = prefix_sums()
                inside = running[days[-1]] - (running[days[0] - 1] if days[0] > 0 else 0)
                self.model.Add(inside <= max(0, limit - worked_before))

            ends = self.num_days + (max(after) if after else 0)  # windows reaching confirmed days
            for last in range(ends):
                _cap(last - window + 1, last, cap)

            groups = {d_idx: self.person[e_idx, min(d_idx, self.num_days - 1)] for d_idx in range(ends)}
            if any(p.max_double_week_hours for p in groups.values()):
                for last in range(ends):
                    person = groups[last]
                    if person.max_double_week_hours:
                        _cap(last - 13, last, round(person.max_double_week_hours * 60))

            for monday in sorted({d_idx - self.days[d_idx].weekday() for d_idx in range(self.num_days)}):
                person = groups[max(monday, 0)]
                if person.max_week_hours:
                    _cap(monday, monday + 6, round(person.max_week_hours * 60))
                if person.max_week_days:
                    already = sum(1 for d in range(monday, 0) if -d in self.history_worked.get(e_idx, set()))
                    already += self._later_in_week(e_idx, monday)
                    day_terms = [
                        v for d in range(max(monday, 0), min(monday + 6, self.num_days - 1) + 1)
                        for v in self.vars_by_emp_day.get((e_idx, d), [])
                    ]
                    if day_terms:
                        self.model.Add(sum(day_terms) <= max(0, person.max_week_days - already))

    def _add_sunday_rest(self) -> None:
        """10) ArbZG §11: enough free Sundays in the calendar year (counting
        `sundays_worked`, the confirmed ones outside the period), and a
        replacement rest day for every worked Sunday and weekday holiday whose
        deadline falls into the period. Later deadlines are the next period's
        concern, which finds this one in its history. On-call duties are rest
        time and count for neither."""
        if not self.legal:
            return
        min_free = self.cfg["min_free_sundays_per_year"] or 0
        duties: dict = {}  # (e_idx, d_idx) -> [vars of working duties]
        for (e_idx, d_idx, s_idx), shift_vars in self.vars_by_emp_day_shift.items():
            if not self._on_call(s_idx):
                duties.setdefault((e_idx, d_idx), []).extend(shift_vars)
        worked_before: dict = {}
        emp_idx = {e["id"]: i for i, e in enumerate(self.employees)}
        for row in self.history:
            day = parse_date(row["date"])
            if row["employee_id"] in emp_idx and day < self.start and self.shift_duty.get(row["shift_id"]) != "on_call":
                worked_before.setdefault(emp_idx[row["employee_id"]], set()).add(day)

        for e_idx, emp in enumerate(self.employees):
            if min_free > 0:
                sundays: dict = {}
                for d_idx, day in enumerate(self.days):
                    if day.weekday() == 6 and duties.get((e_idx, d_idx)):
                        sundays.setdefault(day.year, []).append(sum(duties[e_idx, d_idx]))
                already = emp.get("sundays_worked") or {}
                for year, terms in sundays.items():
                    left = max(0, legal.max_worked_sundays(year, min_free) - int(already.get(str(year)) or 0))
                    if len(terms) > left:
                        self.model.Add(sum(terms) <= left)
            before = worked_before.get(e_idx, set())
            # Five days a week always leave enough — unless a public holiday
            # takes one of the free days a Sunday could be made up on.
            first = min(before) if before else self.start
            holiday = any(first <= h <= self.end for h in self.holidays)
            if holiday or not 0 < self.max_weekly <= 5:
                self._add_replacement_rest(e_idx, duties, before)

    def _add_replacement_rest(self, e_idx: int, duties: dict, before: set) -> None:
        """In every span from the day after a worked Sunday or holiday to a
        deadline, there are at least as many free Monday–Saturdays as worked
        days that need one inside that span (Hall's condition: exactly when
        each can get a day of its own)."""
        first = min(before) if before else self.start
        owing = []  # (worked day, deadline), worked for certain or possibly
        for day in date_range(first, self.end):
            deadline = legal.rest_day_deadline(day, self.holidays)
            if deadline is None or deadline > self.end:
                continue
            if day in before or duties.get((e_idx, self.day_index.get(day))):
                owing.append((day, deadline))
        worked: list = []  # worked[d] = duties on period days 0..d, built when first needed

        def _worked_through(d_idx: int):
            """Running total, so a span is the difference of two of them."""
            if d_idx < 0:
                return 0
            if not worked:
                for d in range(self.num_days):
                    total = self.model.NewIntVar(0, d + 1, f"duties_{e_idx}_{d}")
                    self.model.Add(total == (worked[-1] if worked else 0) + sum(duties.get((e_idx, d), [])))
                    worked.append(total)
            return worked[d_idx]

        for begin in sorted({day for day, _deadline in owing}):
            for finish in sorted({deadline for _day, deadline in owing if deadline >= self.start and deadline > begin}):
                inside = {day for day, deadline in owing if day >= begin and deadline <= finish}
                if not inside:
                    continue
                counted = inside | {
                    day for day in date_range(begin + timedelta(days=1), finish)
                    if legal.is_rest_day_candidate(day, self.holidays)
                }
                owed_before = len(inside & before)
                free = sum(1 for day in counted - inside if day not in before)
                # What the past already spoiled cannot be planned away.
                room = max(0, free - owed_before)
                possible = [day for day in counted if duties.get((e_idx, self.day_index.get(day)))]
                if len(possible) <= room:
                    continue
                first_day = max(0, (begin - self.start).days)
                last_day = (finish - self.start).days
                left_out = [
                    v for d in range(first_day, last_day + 1) if self.days[d] not in counted
                    for v in duties.get((e_idx, d), [])
                ]
                self.model.Add(_worked_through(last_day) - _worked_through(first_day - 1) - sum(left_out) <= room)

    # ---- Objective (soft constraints) --------------------------------------

    def _add_objective(self) -> None:
        """The weighted goals of the last phase. Built only once the coverage
        tiers are done: they need none of these variables, and solve faster
        without them. Terms are kept per goal, so that a second proposal can
        weigh a single goal differently."""
        if self.obj_groups is not None:
            return
        self.obj_groups = {}
        for goal, *steps in (
            ("shortfall", self._penalize_staffing_shortfalls, self._penalize_unsettled),
            ("coverage", self._reward_coverage, self._penalize_skill_downgrades, self._weigh_demand_surplus),
            ("balance", self._compute_employee_hours, self._balance_workload),
            ("duties", self._balance_duties_long_term),
            ("hours", self._penalize_monthly_hours_deviation, self._penalize_weekly_hours_band),
            ("preferences", self._penalize_preference_violations, self._penalize_preferred_days_off),
            ("wishes", self._reward_wishes),
            ("home", self._prefer_home_workstation),
            ("fatigue", self._penalize_fatigue),
            ("patterns", self._reward_shift_continuity, self._penalize_patterns),
        ):
            first = len(self.obj_terms)
            for step in steps:
                step()
            self.obj_groups[goal] = (first, len(self.obj_terms))

    def _objective_for(self, factors: dict):
        """The objective with single goals weighed `factors` times as much."""
        return sum(
            sum(self.obj_terms[first:last]) * factors.get(goal, 1)
            for goal, (first, last) in self.obj_groups.items()
            if last > first
        )

    def _add_tier_terms(self) -> None:
        """What the tiers minimise besides coverage — see _tiers."""
        self._penalize_demand_surplus()
        self._collect_on_call()
        self._track_changes_vs_published()

    def _tiers(self) -> list:
        """(name, expression to minimise), most important first: fixed
        assignments, coverage, personal limits and ward rules, stability, then
        surplus. One weighted sum cannot hold that order without the weights
        multiplying past 64 bits on a large month, so each tier is minimised on
        its own and then bounded before the next one is solved."""
        surplus_vars = getattr(self, "surplus_vars", [])
        return [
            (name, expr)
            for name, terms, expr in (
                ("fixed assignments", self.fixed_terms,
                 sum(violation for *_, violation, _label in self.fixed_terms)),
                ("coverage", self.shortfall_vars, sum(w * v for v, w, _ub in self.shortfall_vars)),
                ("soft rules", self.personal_excess + self.rule_breaches,
                 sum(v for v, _ub in self.personal_excess + self.rule_breaches)),
                ("changes", self.change_terms, sum(self.change_terms)),
                ("on-call surplus", self.on_call_vars, sum(self.on_call_vars)),
                ("demand surplus", surplus_vars, sum(v for v, _ub in surplus_vars)),
            )
            if terms
        ]

    def _penalize_unsettled(self) -> None:
        """Goals whose tier never ran have no bound: weigh them here, in their
        order and above everything else, instead of losing them."""
        for name, expr in self._tiers():
            if name in self.unsettled:
                self.obj_terms.append(-_UNSETTLED_WEIGHTS[name] * expr)

    def _collect_on_call(self) -> None:
        """An on-call duty counts no hours, so nothing in the objective would
        hold back a second or third person on one: their number is minimised
        right after coverage. More than the minimum is on call only where a
        fixed assignment or the published roster says so."""
        self.on_call_vars = [var for (_e, _d, s_idx, _w), var in self.x.items() if self._on_call(s_idx)]

    def _track_changes_vs_published(self) -> None:
        """Stability: a re-solve over a published roster moves as few people
        as it must. Each published employee-day becomes a 0/1 expression —
        1 when the result differs from it — and _solve minimises their sum
        right after coverage and the personal limits, before balance, wishes
        or fatigue: those are priced per hour and would otherwise outbid a
        per-day weight. change_weight 0 switches this off. The published plan
        also seeds the solver's hint.

        A published shift the model has no variable for (the employee is now
        absent, the station closed) is a change no plan can avoid; it is
        counted in the output but costs nothing here."""
        if self.change_w <= 0 or not self.published:
            return
        for (e_idx, d_idx), (s_idx, w_idx) in self.published.items():
            if s_idx is None:
                day_vars = self.vars_by_emp_day.get((e_idx, d_idx), [])
                if day_vars:
                    self.change_terms.append(sum(day_vars))
                continue
            if w_idx is None:
                kept = self.vars_by_emp_day_shift.get((e_idx, d_idx, s_idx), [])
            else:
                kept = [v for v in [self.x.get((e_idx, d_idx, s_idx, w_idx))] if v is not None]
            if kept:
                self.change_terms.append(1 - sum(kept))
        for (e_idx, d_idx, s_idx, w_idx), var in self.x.items():
            was = self.published.get((e_idx, d_idx))
            if was is not None and was != (s_idx, None):
                self.model.AddHint(var, int(was == (s_idx, w_idx)))

    def _changes_vs_published(self, assigned: dict) -> int | None:
        """Employee-days whose result differs from the published roster."""
        if not self.published:
            return None
        return sum(
            1
            for (e_idx, d_idx), was in self.published.items()
            if not self._as_published(assigned.get((e_idx, d_idx), (None, None)), was)
        )

    @staticmethod
    def _as_published(now: tuple, was: tuple) -> bool:
        """Same shift, and the same workstation where the published row names one."""
        return now[0] == was[0] and (was[1] is None or now[1] == was[1])

    def _penalize_staffing_shortfalls(self) -> None:
        """0) Staffing shortfall penalties (negated because we maximise).

        Coverage is already settled before this objective runs (see _solve);
        the penalty only matters when that first phase stopped short of its
        optimum, and then it keeps pushing the shortfall further down."""
        for shortfall, _weight, _ub in self.shortfall_vars:
            self.obj_terms.append(-self.min_emp_penalty * shortfall)
        # Settled in phase 1 as well; this only keeps pushing if that phase
        # stopped short of its optimum.
        for _e, _d, _s, violation, _label in self.fixed_terms:
            self.obj_terms.append(-self.min_emp_penalty * violation)

    def _reward_coverage(self) -> None:
        """1) Coverage: reward assignments weighted by workstation priority."""
        for (e_idx, d_idx, s_idx, w_idx), var in self.x.items():
            if (w_idx, self.day_wd[d_idx]) in self.ws_demand:
                continue  # a demand curve says how many: more is surplus, not coverage
            if self._on_call(s_idx):
                continue  # the minimum is enough — see _collect_on_call
            wid = self.workstations[w_idx]["id"]
            weight = self.prio_weights.get(self.ws_priority[wid], 100)
            self.obj_terms.append(weight * var)

    def _penalize_skill_downgrades(self) -> None:
        """1b) Skill downgrade: discourage (but allow) covering a requirement
        with a higher-level capability from the same skill_group instead of an
        exact match."""
        if self.skill_downgrade_w <= 0:
            return
        for (e_idx, d_idx, s_idx, w_idx), var in self.x.items():
            gap = self.compat_gap.get((e_idx, w_idx), 0)
            if gap > 0:
                self.obj_terms.append(-self.skill_downgrade_w * gap * var)

    def _compute_employee_hours(self) -> None:
        """Total working hours per employee (tenths of hours), shared by the
        equality and monthly-hours objectives. Keyed by e_idx (not a plain
        list) so lookups stay aligned even when some employees have no
        feasible hour terms at all."""
        self.emp_hour_totals: dict = {}
        max_tenths = self.num_days * 24 * 10
        per_emp_terms: dict = {e_idx: [] for e_idx in range(self.num_emp)}
        for (e_idx, d_idx, s_idx), shift_vars in self.vars_by_emp_day_shift.items():
            dur = self.dur_tenths[(s_idx, d_idx)]
            per_emp_terms[e_idx].extend(dur * var for var in shift_vars)
        for e_idx, hour_terms in per_emp_terms.items():
            if hour_terms:
                total_h = self.model.NewIntVar(0, max_tenths, f"emp_hours_{e_idx}")
                self.model.Add(total_h == sum(hour_terms))
                self.emp_hour_totals[e_idx] = total_h

    def _contract_factor(self, e_idx: int) -> int:
        """Scale that turns an employee's hours into hours per contract:
        100 for a 40 h contract, 200 for 20 h. Without contract hours the
        40 h standard stands in."""
        hours = self.employees[e_idx].get("weekly_working_hours") or 0
        return max(1, round(4000 / hours)) if hours > 0 else 100

    def _balance_workload(self) -> None:
        """2) Equal treatment: minimise spread of working hours across
        employees, each measured against their contract
        (a half-time employee is level with a full-time one at half the
        hours), so the balance does not fight the contract-hours target.

        Whoever can reach less than half their target (away most of the
        period) stays out: they would hold the minimum down for everyone
        and the spread could never close."""
        if len(self.emp_hour_totals) < 2 or self.equality_w <= 0:
            return
        capacity: dict = {}
        for (e_idx, d_idx, s_idx), shift_vars in self.vars_by_emp_day_shift.items():
            if shift_vars:
                best = capacity.setdefault((e_idx, d_idx), 0)
                capacity[e_idx, d_idx] = max(best, self.dur_tenths[(s_idx, d_idx)])
        reach: dict = {}
        for (e_idx, _d), tenths in capacity.items():
            reach[e_idx] = reach.get(e_idx, 0) + tenths
        included = [
            e_idx for e_idx in self.emp_hour_totals
            if reach.get(e_idx, 0) * 2 >= self.target_tenths_map.get(e_idx, 0)
        ]
        if len(included) < 2:
            return
        factors = {e_idx: self._contract_factor(e_idx) for e_idx in included}
        top = max(factors.values())
        max_tenths = self.num_days * 24 * 10
        scaled_hours = []
        for e_idx in included:
            # An absence counts as the contract hours it stands for.
            credit = self.credit_tenths.get(e_idx, 0)
            scaled = self.model.NewIntVar(0, (max_tenths + credit) * factors[e_idx], f"emp_hours_scaled_{e_idx}")
            self.model.Add(scaled == factors[e_idx] * (self.emp_hour_totals[e_idx] + credit))
            scaled_hours.append(scaled)
        upper = 2 * max_tenths * top  # a credit is at most the period itself
        max_hours = self.model.NewIntVar(0, upper, "max_hours")
        min_hours = self.model.NewIntVar(0, upper, "min_hours")
        self.model.AddMaxEquality(max_hours, scaled_hours)
        self.model.AddMinEquality(min_hours, scaled_hours)
        # The scaled unit is 1/100 of a tenth-hour at a 40 h contract.
        weight = max(1, self.equality_w // 100)
        self.obj_terms.append(-weight * max_hours)
        self.obj_terms.append(weight * min_hours)

    def _penalize_monthly_hours_deviation(self) -> None:
        """3) Contract hours target: penalise deviation from each employee's
        weekly working hours prorated to the period (× days / 7)."""
        if self.monthly_weight <= 0:
            return
        max_possible = self.num_days * 24 * 10  # tenths of hours
        for e_idx, target_tenths in self.target_tenths_map.items():
            if e_idx not in self.emp_hour_totals:
                continue
            over_dev = self.model.NewIntVar(0, max_possible, f"over_dev_{e_idx}")
            under_dev = self.model.NewIntVar(0, max_possible, f"under_dev_{e_idx}")
            self.model.Add(self.emp_hour_totals[e_idx] - target_tenths == over_dev - under_dev)
            # Penalise deviation from target (symmetric penalty)
            self.obj_terms.append(-self.monthly_weight * over_dev)
            self.obj_terms.append(-self.monthly_weight * under_dev)

    def _penalize_weekly_hours_band(self) -> None:
        """3b) Weekly hour band: soft min/max hours per calendar week (Monday
        to Sunday, history included), distinct from the monthly target above
        and from the hard max_working_days_per_week day-count cap. A week the
        period cuts off at its end has its minimum prorated to the days it
        holds; its maximum stays, since those hours are all there is."""
        if self.weekly_hours_w <= 0 or not (self.weekly_min_hours_cfg or self.weekly_max_hours_cfg):
            return
        weekly_min_tenths = int((self.weekly_min_hours_cfg or 0) * 10)
        weekly_max_tenths = int((self.weekly_max_hours_cfg or 24 * 7) * 10)
        day_terms: dict = {}
        for (e_idx, d_idx, s_idx), shift_vars in self.vars_by_emp_day_shift.items():
            dur = self.dur_tenths[(s_idx, d_idx)]
            day_terms.setdefault((e_idx, d_idx), []).extend(dur * v for v in shift_vars)
        for e_idx in range(self.num_emp):
            before = self.history_tenths.get(e_idx, {})
            for monday, week_days in self._calendar_weeks():
                week_terms = [t for d_idx in week_days for t in day_terms.get((e_idx, d_idx), [])]
                if not week_terms:
                    continue
                worked_before = sum(before.get(-d, 0) for d in range(monday, 0))
                known_days = len(week_days) + max(0, -monday)  # the period's days + the history ones
                min_tenths = weekly_min_tenths * known_days // 7
                min_tenths = round(min_tenths * (1 - self.week_credit.get((e_idx, monday), 0)))
                tag = f"{e_idx}_{monday}"
                week_total = self.model.NewIntVar(0, 14 * 24 * 10, f"week_hours_{tag}")
                self.model.Add(week_total == worked_before + sum(week_terms))
                if self.weekly_min_hours_cfg and min_tenths > 0:
                    under = self.model.NewIntVar(0, 7 * 24 * 10, f"week_under_{tag}")
                    self.model.Add(under >= min_tenths - week_total)
                    self.obj_terms.append(-self.weekly_hours_w * under)
                if self.weekly_max_hours_cfg:
                    over = self.model.NewIntVar(0, 14 * 24 * 10, f"week_over_{tag}")
                    self.model.Add(over >= week_total - weekly_max_tenths)
                    self.obj_terms.append(-self.weekly_hours_w * over)

    def _penalize_preference_violations(self) -> None:
        """3c) Soft shift/day preferences: employees may mark days (optionally
        a specific shift) they'd rather not work. Unlike `unavailability` this
        never blocks assignment — it only costs `preference_weight` when
        violated."""
        if self.preference_w <= 0:
            return
        for e_idx, emp in enumerate(self.employees):
            for pref in self.emp_preferred_off.get(emp["id"], []):
                pd = parse_date(pref["date"])
                if pd not in self.day_index:
                    continue
                d_idx = self.day_index[pd]
                pref_shift = pref.get("shift_id")
                terms = [
                    var
                    for s_idx, shift in enumerate(self.shifts)
                    if pref_shift is None or shift["id"] == pref_shift
                    for var in self.vars_by_emp_day_shift.get((e_idx, d_idx, s_idx), [])
                ]
                if not terms:
                    continue
                violated = self.model.NewBoolVar(
                    f"pref_violation_{e_idx}_{d_idx}_{pref_shift or 'any'}"
                )
                # Safe as equality: "at most one shift per employee per day"
                # already guarantees sum(terms) is 0 or 1.
                self.model.Add(sum(terms) == violated)
                self.obj_terms.append(-self.preference_w * violated)

    def _penalize_preferred_days_off(self) -> None:
        """3d) Recurring preferred days off (personal limits): each day worked
        on one of the employee's preferred_days_off weekdays costs
        preference_weight, exactly like a one-off preferred_off day."""
        if self.preference_w <= 0:
            return
        for e_idx, emp in enumerate(self.employees):
            weekdays = self.emp_days_off.get(emp["id"])
            if not weekdays:
                continue
            for d_idx, wday in enumerate(self.day_wd):
                if wday in weekdays:
                    for var in self.vars_by_emp_day.get((e_idx, d_idx), []):
                        self.obj_terms.append(-self.preference_w * var)

    def _reward_wishes(self) -> None:
        """3c-bis) Shift wishes: employees may wish to work a specific shift on
        a specific date. The positive counterpart of preferred_off — fulfilling
        a wish earns `wish_weight`, but the wish never forces the assignment.

        Wishes that no decision variable can satisfy (wrong period, employee not
        available for that shift, no compatible workstation open that day, …)
        are logged rather than silently dropped: an unschedulable wish is the
        usual reason a plan comes back "ignoring" what an employee asked for."""
        if self.wish_w <= 0:
            logger.info("Wish handling disabled (wish_weight=0)")
            return
        shift_index = {shift["id"]: s_idx for s_idx, shift in enumerate(self.shifts)}
        considered = 0
        unschedulable: list[str] = []
        for e_idx, emp in enumerate(self.employees):
            for wish in self.emp_wishes.get(emp["id"], []):
                wd = parse_date(wish["date"])
                sid = wish["shift_id"]

                def _skip(reason: str) -> None:
                    unschedulable.append(f"{emp['name']} {wd} shift {sid}: {reason}")

                if wd not in self.day_index:
                    _skip("date outside the planning period")
                    continue
                d_idx = self.day_index[wd]
                s_idx = shift_index.get(sid)
                if s_idx is None:
                    _skip("unknown shift")
                    continue
                fulfilled = self._works_var(e_idx, d_idx, s_idx)
                if fulfilled is None:
                    if wd in self.emp_unavail[emp["id"]]:
                        _skip("employee is marked unavailable that day")
                    elif sid not in self.emp_avail_shifts[emp["id"]]:
                        _skip("shift is not among the employee's available shifts")
                    elif self.day_wd[d_idx] not in self.shift_weekdays[sid]:
                        _skip("shift does not run on that weekday")
                    elif not self._shift_open_somewhere(sid, wd):
                        _skip("every workstation running that shift is closed that day")
                    else:
                        _skip("no compatible workstation runs that shift that day")
                    continue
                self.obj_terms.append(self.wish_w * fulfilled)
                considered += 1

        logger.info(
            "Shift wishes: %d schedulable (weight %d each), %d unschedulable",
            considered, self.wish_w, len(unschedulable),
        )
        for line in unschedulable:
            logger.warning("Wish cannot be fulfilled — %s", line)

    def _home_index(self, emp: dict) -> int | None:
        """Index of the employee's home workstation; None for pool staff, for
        no home ward, or a home that is not part of this planning input."""
        if emp.get("is_pool") or not emp.get("home_workstation_id"):
            return None
        if not hasattr(self, "_ws_pos"):
            self._ws_pos = {ws["id"]: w_idx for w_idx, ws in enumerate(self.workstations)}
        return self._ws_pos.get(emp["home_workstation_id"])

    def _prefer_home_workstation(self) -> None:
        """3c-ter) Home ward: every day an employee works away from their home
        workstation ("lent out") costs `home_workstation_weight`. Soft, so it
        never keeps a slot empty — coverage is settled first. Pool staff and
        employees without a home ward are not penalised."""
        weight = self.cfg["home_workstation_weight"]
        if weight <= 0:
            return
        homes = {e_idx: self._home_index(emp) for e_idx, emp in enumerate(self.employees)}
        for (e_idx, _d, _s, w_idx), var in self.x.items():
            home = homes[e_idx]
            if home is not None and w_idx != home:
                self.obj_terms.append(-weight * var)

    def _lent_days(self, assigned: dict) -> dict:
        """employee id -> days worked away from the home workstation."""
        lent: dict = {}
        for (e_idx, _d), (_s, w_idx) in assigned.items():
            home = self._home_index(self.employees[e_idx])
            if home is not None and w_idx != home:
                eid = self.employees[e_idx]["id"]
                lent[eid] = lent.get(eid, 0) + 1
        return lent

    def _penalize_fatigue(self) -> None:
        """3d) Fatigue-aware objective (ergonomic factor, simplified from the
        paper's half-hour sinusoidal fatigue/rest model): each shift
        contributes a fatigue cost that grows faster than linearly with
        duration and is amplified for night shifts. The solver minimises the
        WORST-OFF employee's accumulated fatigue (minimax), a distinct goal
        from balancing total hours — nobody gets pushed to the brink even if
        hours stay even."""
        if self.fatigue_w <= 0:
            return

        def _shift_fatigue_cost(s_idx: int, d_idx: int) -> int:
            dur = self.dur_hours[(s_idx, d_idx)]
            cost = dur * dur * 10  # tenths of a "fatigue point", quadratic in duration
            if self._on_call(s_idx):
                return int(cost * 0.25)  # at home, mostly not called in
            if self.shift_is_night[self.shifts[s_idx]["id"]]:
                cost *= self.night_fatigue_mult
            return int(cost)

        fatigue_upper_bound = (
            self.num_days * int(24 * 24 * 10 * max(self.night_fatigue_mult, 1.0)) + 1
        )
        per_emp_terms: dict = {e_idx: [] for e_idx in range(self.num_emp)}
        for (e_idx, d_idx, s_idx), shift_vars in self.vars_by_emp_day_shift.items():
            cost = _shift_fatigue_cost(s_idx, d_idx)
            per_emp_terms[e_idx].extend(cost * var for var in shift_vars)

        emp_fatigue_totals = []
        for e_idx, terms in per_emp_terms.items():
            if terms:
                total_f = self.model.NewIntVar(0, fatigue_upper_bound, f"fatigue_{e_idx}")
                self.model.Add(total_f == sum(terms))
                emp_fatigue_totals.append(total_f)

        if emp_fatigue_totals:
            max_fatigue = self.model.NewIntVar(0, fatigue_upper_bound, "max_fatigue")
            self.model.AddMaxEquality(max_fatigue, emp_fatigue_totals)
            self.obj_terms.append(-self.fatigue_w * max_fatigue)

    def _reward_shift_continuity(self) -> None:
        """4) Shift continuity: reward employees for keeping the same shift
        across consecutive days, with a bonus for 7+ day streaks. Encourages
        assigning the same shift to an employee for at least a week."""
        if self.shift_continuity_w <= 0:
            return
        for e_idx in range(self.num_emp):
            for s_idx in range(self.num_shifts):
                for d_idx in range(self.num_days - 1):
                    works_d = self._works_var(e_idx, d_idx, s_idx)
                    works_next = self._works_var(e_idx, d_idx + 1, s_idx)
                    if works_d is None or works_next is None:
                        continue
                    # Maximised, so only "1 implies both days" is needed.
                    continuity_var = self.model.NewBoolVar(f"continuity_{e_idx}_{s_idx}_{d_idx}")
                    self.model.AddImplication(continuity_var, works_d)
                    self.model.AddImplication(continuity_var, works_next)
                    self.obj_terms.append(self.shift_continuity_w * continuity_var)

        # Bonus for week-long streaks (7+ consecutive days on same shift)
        if self.shift_week_bonus <= 0 or self.num_days < 7:
            return
        if 0 < self.max_consec < 7 or 0 < self.max_weekly < 7:
            return  # nobody may work seven days running: only dead variables
        for e_idx in range(self.num_emp):
            for s_idx in range(self.num_shifts):
                night_limit = self.max_nights if self._block_night(self.shifts[s_idx]["id"]) else 1
                if night_limit < 7 and any(
                    self._shift_recovery_days(self.shifts[s_idx]["id"], wd) > 0
                    for wd in self.shift_weekdays[self.shifts[s_idx]["id"]]
                ):
                    continue
                for start_d in range(self.num_days - 6):
                    streak_vars = []
                    for d_offset in range(7):
                        works_day = self._works_var(e_idx, start_d + d_offset, s_idx)
                        if works_day is None:
                            # If any day is not feasible, break the streak
                            streak_vars = []
                            break
                        streak_vars.append(works_day)
                    if len(streak_vars) == 7:
                        week_streak = self.model.NewBoolVar(f"week_streak_{e_idx}_{s_idx}_{start_d}")
                        self.model.Add(sum(streak_vars) >= 7 * week_streak)
                        self.obj_terms.append(self.shift_week_bonus * week_streak)

    def _worked_on(self, e_idx: int, d_idx: int):
        """1 when the employee works that day (0/1 expression; a day before the
        period reads the history), None when they cannot work it anyway."""
        if d_idx < 0:
            return int(-d_idx in self.history_worked.get(e_idx, ()))
        day_vars = self.vars_by_emp_day.get((e_idx, d_idx))
        return sum(day_vars) if day_vars else None

    def _penalize_patterns(self) -> None:
        """4b) Healthier patterns, each with its own weight (0 = off): no
        single working day between days off and no single day off between
        working days; no change to an earlier start from one day to the next;
        whole weekends, not one half. The days just before the period count;
        what follows it is unknown, so its last day is judged by nobody."""
        def cost(weight: int, name: str, at_least) -> None:
            var = self.model.NewBoolVar(name)
            self.model.Add(var >= at_least)
            self.obj_terms.append(-weight * var)

        cfg = self.cfg
        isolated_w, backward_w, split_w = (
            cfg["isolated_day_weight"] or 0, cfg["backward_rotation_weight"] or 0, cfg["split_weekend_weight"] or 0,
        )
        first_known = -1 if self.history else 1
        for e_idx in range(self.num_emp):
            work = {d: self._worked_on(e_idx, d) for d in range(-2 if self.history else 0, self.num_days)}
            on = {d: 0 if w is None else w for d, w in work.items()}
            if isolated_w > 0:
                for d in range(max(0, first_known), self.num_days - 1):
                    if work[d] is not None:
                        cost(isolated_w, f"single_on_{e_idx}_{d}", on[d] - on[d - 1] - on[d + 1])
                    if work[d + 1] is not None:
                        cost(isolated_w, f"single_off_{e_idx}_{d}", on[d - 1] + on[d + 1] - on[d] - 1)
            if backward_w > 0:
                for d in range(self.num_days - 1):
                    starts = self._starts_on(e_idx, d)
                    following = self._starts_on(e_idx, d + 1)
                    for start in {s for s, _v in starts}:
                        later = [v for s, vs in starts if s >= start for v in vs]
                        earlier = [v for s, vs in following if s < start for v in vs]
                        if earlier:
                            cost(backward_w, f"backward_{e_idx}_{d}_{start}", sum(later) + sum(earlier) - 1)
            if split_w > 0:
                for d, day in enumerate(self.days):
                    if day.weekday() == 6 and d - 1 in on and (work[d] is not None or work[d - 1] is not None):
                        half = self.model.NewBoolVar(f"split_weekend_{e_idx}_{d}")
                        self.model.Add(half >= on[d] - on[d - 1])
                        self.model.Add(half >= on[d - 1] - on[d])
                        self.obj_terms.append(-split_w * half)

    def _starts_on(self, e_idx: int, d_idx: int) -> list:
        """(start minute, [vars]) of the shifts someone may take on a day."""
        return [
            (_parse_time_minutes(self.shift_wt[shift["id"], self.day_wd[d_idx]]["start_time"]), shift_vars)
            for s_idx, shift in enumerate(self.shifts)
            if (shift_vars := self.vars_by_emp_day_shift.get((e_idx, d_idx, s_idx)))
        ]

    def _pattern_counts(self, assigned: dict) -> dict:
        """The patterns _penalize_patterns avoids, counted in a plan."""
        isolated = backward = split = 0
        first = -2 if self.history else 0
        for e_idx in range(self.num_emp):
            on = {
                d: (e_idx, d) in assigned if d >= 0 else -d in self.history_worked.get(e_idx, ())
                for d in range(first, self.num_days)
            }
            for d in range(self.num_days - 1):
                if d - 1 in on and on[d] != on[d - 1] and on[d] != on[d + 1]:
                    isolated += 1
                if on[d] and on[d + 1]:
                    starts = [
                        _parse_time_minutes(self.shift_wt[self.shifts[assigned[e_idx, x][0]]["id"], self.day_wd[x]]["start_time"])
                        for x in (d, d + 1)
                    ]
                    backward += starts[1] < starts[0]
            split += sum(
                1 for d, day in enumerate(self.days) if day.weekday() == 6 and d - 1 in on and on[d] != on[d - 1]
            )
        return {"isolated_days": isolated, "backward_changes": backward, "split_weekends": split}

    # ---- Demand curves (headcount by hour) ---------------------------------

    def _covers_hour(self, s_idx: int, d_idx: int, hour: int, offset_days: int) -> bool:
        """Whether shift s_idx, started on d_idx, is on duty at the middle of
        `hour` of the day `offset_days` after it (0 = same day, 1 = next)."""
        if self._on_call(s_idx):
            return False  # at home, not on the ward
        sid = self.shifts[s_idx]["id"]
        # -1 is the day before the period (an overnight shift from history).
        wd = self.day_wd[d_idx] if d_idx >= 0 else weekday_num(self.start - timedelta(days=1), self.holidays)
        wt = self.shift_wt.get((sid, wd))
        if wt is None:
            return False
        start = _parse_time_minutes(wt["start_time"])
        end = _parse_time_minutes(wt["end_time"])
        if end <= start:
            end += 24 * 60
        mid = offset_days * 24 * 60 + hour * 60 + 30
        return start <= mid < end

    def _demand_cover_terms(self, d_idx: int, w_idx: int, hour: int) -> list:
        """The assignments on duty at workstation w_idx in that hour of d_idx —
        shifts started that day, and overnight ones started the day before."""
        terms = []
        for s_idx in range(self.num_shifts):
            if self._covers_hour(s_idx, d_idx, hour, 0):
                terms.extend(self.vars_by_day_shift_ws.get((d_idx, s_idx, w_idx), []))
            if d_idx > 0 and self._covers_hour(s_idx, d_idx - 1, hour, 1):
                terms.extend(self.vars_by_day_shift_ws.get((d_idx - 1, s_idx, w_idx), []))
        return terms

    def _history_on_duty(self, w_idx: int, hour: int) -> int:
        """People still on an overnight shift of the day before the period at
        workstation w_idx in that hour of its first day — fixed, not decided.
        Only history rows that name their workstation can be placed."""
        wid = self.workstations[w_idx]["id"]
        shift_pos = {s["id"]: i for i, s in enumerate(self.shifts)}
        return sum(
            1
            for row in self.history
            if row.get("workstation_id") == wid
            and (self.start - parse_date(row["date"])).days == 1
            and row["shift_id"] in shift_pos
            and self._covers_hour(shift_pos[row["shift_id"]], -1, hour, 1)
        )

    def _cover_demand_curves(self) -> None:
        """2c) A workstation's demand curve: every hour of a day with a curve
        needs its headcount on duty — soft or hard as min_staffing_mode says,
        in the coverage tier like any minimum. Which shift types are used to
        get there is the solver's choice; surplus hours cost a little
        (_penalize_demand_surplus)."""
        self.demand_cover: list = []  # (d_idx, w_idx, hour, need, terms)
        self.surplus_vars: list = []  # (var, upper bound), see _penalize_demand_surplus
        for d_idx, day in enumerate(self.days):
            for w_idx, ws in enumerate(self.workstations):
                curve = self.ws_demand.get((w_idx, self.day_wd[d_idx]))
                if curve is None or self._ws_unavailable_on(ws["id"], day):
                    continue
                weight = self.prio_weights.get(self.ws_priority[ws["id"]], 100)
                for hour, need in enumerate(curve):
                    terms = self._demand_cover_terms(d_idx, w_idx, hour)
                    self.demand_cover.append((d_idx, w_idx, hour, need, terms))
                    if d_idx == 0:  # still on duty from the night before the period
                        need -= self._history_on_duty(w_idx, hour)
                    if need <= 0:
                        continue
                    if not terms:
                        continue  # nobody can: hard mode has already refused (unfillable_slots)
                    self._require_min_staffing(
                        terms, need, f"demand_{w_idx}_{d_idx}_{hour}", weight,
                        lambda d=d_idx, w=w_idx, h=hour, n=need: self._demand_conflict(d, w, h, n),
                    )
        if self.demand_cover:
            logger.info("Demand curves: %d workstation-hour(s) to cover", len(self.demand_cover))

    def _penalize_demand_surplus(self) -> None:
        """Person-hours planned above a demand curve cost demand_surplus_weight:
        the solver prefers the shift mix that fits the curve."""
        for d_idx, w_idx, hour, need, terms in getattr(self, "demand_cover", []):
            if d_idx == 0:
                need -= self._history_on_duty(w_idx, hour)
            if len(terms) <= need:
                continue
            surplus = self.model.NewIntVar(0, len(terms) - need, f"demand_surplus_{w_idx}_{d_idx}_{hour}")
            self.model.Add(surplus >= sum(terms) - need)
            # Minimised in _solve's first phase, below stability: otherwise the
            # hour balance (everyone gets work) outbids it and staffs the
            # whole team on a curve that asks for three.
            self.surplus_vars.append((surplus, len(terms) - need))

    def _weigh_demand_surplus(self) -> None:
        if self.demand_surplus_w > 0:
            self.obj_terms.extend(-self.demand_surplus_w * surplus for surplus, _ub in self.surplus_vars)

    def _demand_hours(self, assigned: dict):
        """(d_idx, w_idx, hour, have, need) for every hour under a demand curve."""
        on_duty: dict = {}
        for (_e, d_idx), (s_idx, w_idx) in assigned.items():
            on_duty[d_idx, s_idx, w_idx] = on_duty.get((d_idx, s_idx, w_idx), 0) + 1
        for d_idx, w_idx, hour, need, _terms in getattr(self, "demand_cover", []):
            have = 0
            for s_idx in range(self.num_shifts):
                if self._covers_hour(s_idx, d_idx, hour, 0):
                    have += on_duty.get((d_idx, s_idx, w_idx), 0)
                if d_idx > 0 and self._covers_hour(s_idx, d_idx - 1, hour, 1):
                    have += on_duty.get((d_idx - 1, s_idx, w_idx), 0)
            if d_idx == 0:
                have += self._history_on_duty(w_idx, hour)
            yield d_idx, w_idx, hour, have, need

    def _demand_gaps(self, assigned: dict) -> list[str]:
        """'2026-09-01 ICU 07:00–09:00 1/2' for every run of hours a curve
        asks more for than the plan has, merged per day and workstation."""
        short: dict = {}
        for d_idx, w_idx, hour, have, need in self._demand_hours(assigned):
            if have < need:
                short.setdefault((d_idx, w_idx), []).append((hour, have, need))
        lines = []
        for (d_idx, w_idx), hours in sorted(short.items()):
            run = [hours[0]]
            for item in hours[1:] + [None]:
                if item is not None and item[0] == run[-1][0] + 1 and item[1:] == run[-1][1:]:
                    run.append(item)
                    continue
                first, last = run[0][0], run[-1][0] + 1
                lines.append(
                    f"{self.days[d_idx]} {self.workstations[w_idx]['name']} "
                    f"{first:02d}:00–{last:02d}:00 {run[0][1]}/{run[0][2]}"
                )
                if item is not None:
                    run = [item]
        return lines

    # ---- Long-term fairness ------------------------------------------------

    def _balance_duties_long_term(self) -> None:
        """Nights, weekend days, public-holiday shifts and on-call duties, each
        balanced per contract hour across employees — counting what they
        already did over the fairness horizon (`fairness_balance`, from the
        backend), so whoever carried the unpopular duties lately gets fewer
        now. Only when the backend sent balances; fairness_weight 0 = off."""
        if self.fairness_w <= 0 or not any(e.get("fairness_balance") is not None for e in self.employees):
            return
        categories = {
            "nights": lambda d_idx, s_idx: self.shift_is_night[self.shifts[s_idx]["id"]] and not self._on_call(s_idx),
            "weekend_days": lambda d_idx, s_idx: weekend_key(self.days[d_idx], self.holidays) is not None and not self._on_call(s_idx),
            "holiday_shifts": lambda d_idx, s_idx: self.days[d_idx] in self.holidays and not self._on_call(s_idx),
            "on_call": lambda d_idx, s_idx: self._on_call(s_idx),
        }
        for name, counts in categories.items():
            people = []  # (e_idx, factor, duties before, their vars)
            for e_idx, emp in enumerate(self.employees):
                hours = emp.get("weekly_working_hours") or 0
                if hours <= 0:
                    continue  # no contract hours to prorate against
                terms = [
                    var for d_idx, s_idx, _w, var in self.vars_by_emp.get(e_idx, [])
                    if counts(d_idx, s_idx)
                ]
                if terms:  # who cannot take the duty in this period is no yardstick
                    factor = max(1, round(4000 / hours))  # 40 h -> 100
                    before = int((emp.get("fairness_balance") or {}).get(name) or 0)
                    people.append((e_idx, factor, before, terms))
            if len(people) < 2:
                continue
            # Rising cost: someone's n-th duty costs their level at that point
            # (duties so far per contract hour) above the lowest level there
            # is. So a duty is always cheapest for whoever stands lowest —
            # compared with everyone, not only with the two extremes. Shared
            # out over the people, or the sum would outgrow every other goal
            # with the size of the ward: next to a wish, one duty more than a
            # colleague weighs little and a long lead a lot.
            floor = min(factor * before for _e, factor, before, _t in people)
            for e_idx, factor, before, terms in people:
                most = len({d_idx for d_idx, s_idx, _w, _v in self.vars_by_emp[e_idx] if counts(d_idx, s_idx)})
                extra = self.model.NewIntVar(0, most * (most + 1) // 2, f"fair_{name}_{e_idx}")
                for n in range(1, most + 1):  # extra >= 1 + 2 + … + count
                    self.model.Add(extra >= n * sum(terms) - n * (n - 1) // 2)
                level = factor * before - floor
                per_duty, per_step = (round(self.fairness_w * x / len(people)) for x in (level, factor))
                self.obj_terms.append(-(per_duty * sum(terms) + per_step * extra))

    # ---- Solving & output --------------------------------------------------

    def _run_solver(self, time_limit: float, phase: str, stall: float | None = None):
        solver = cp_model.CpSolver()
        solver.parameters.max_time_in_seconds = max(time_limit, 1.0)
        solver.parameters.num_workers = self.num_workers
        key = "coverage" if phase.startswith("coverage") else "objective"
        started = time.perf_counter()
        with SearchWatcher(solver, key, self.control, stall, self.seat_vars) as watcher:
            status = solver.Solve(self.model, watcher)
        self.phase_seconds[key] = self.phase_seconds.get(key, 0.0) + time.perf_counter() - started
        logger.info(
            "Solver status (%s): %s  (objective=%.0f, %.1fs%s)",
            phase,
            solver.StatusName(status),
            solver.ObjectiveValue() if status in _SOLVED else 0,
            time.perf_counter() - started,
            ", stopped improving" if watcher.stalled else "",
        )
        return solver, status

    def _hint_solution(self, solver) -> None:
        """Hint every variable, not just x: the solution satisfies the whole
        model, so the hint is complete and feasible and the next solve starts
        from it. A partial hint leaves the solver to rebuild the auxiliaries
        under a now-tight bound, which on a busy month it may not manage.
        Replaces the hint before it (a hint lists each variable once)."""
        self.model.ClearHints()
        for index, value in enumerate(solver.ResponseProto().solution):
            self.model.AddHint(self.model.get_int_var_from_proto_index(index), value)

    def _complete_hint(self) -> None:
        """The objective brings new variables the hinted plan has no values
        for. With the plan itself fixed they follow at once."""
        completer = cp_model.CpSolver()
        completer.parameters.num_workers = self.num_workers
        completer.parameters.fix_variables_to_their_hinted_value = True
        completer.parameters.max_time_in_seconds = 5.0
        completer.parameters.relative_gap_limit = 0.05
        if completer.Solve(self.model) in _SOLVED:
            self._hint_solution(completer)

    def _solve(self) -> SchedulingOutput:
        """Solve lexicographically: staffing coverage first, everything else second.

        One weighted objective cannot keep coverage on top. Hour balancing,
        fatigue and the hours targets are priced per tenth of an hour, so a
        long shift (a 24h on-call, a night) can cost more there than filling
        its slot earns — and the solver leaves the slot empty. Instead:

        1. Minimise, one tier after the other and bounding each before the
           next, what _tiers lists. Should one find no plan in time, it and
           the ones after it are weighed in the objective instead.
        2. Hint that plan, then optimise balance, wishes, fatigue,
           continuity, … within those bounds — once per proposal asked for.

        A stop asked for in between (SolveControl) returns the best plan so far.
        """
        started = time.perf_counter()
        fallback = None  # phase-1 plan, if phase 2 finds nothing in time
        coverage_proven = True

        tiers = self._tiers()
        phase_budget = self.time_limit * self.coverage_share
        for position, (name, expr) in enumerate(tiers):
            if self.control.stopped:
                break
            self.model.Minimize(expr)
            left = phase_budget - (time.perf_counter() - started)
            share = left / (len(tiers) - position)
            solver, status = self._run_solver(
                share, f"coverage: {name}",
                stall=max(_STALL_MIN_SECONDS, share * _STALL_SHARE),
            )
            if status == cp_model.MODEL_INVALID:
                return self._infeasible_output(
                    "The planning model was rejected by the solver as invalid "
                    f"(tier '{name}'); this is a planner bug, not a problem with the input."
                )
            if status == cp_model.INFEASIBLE and position == 0:
                return self._explained_infeasible()
            if status not in _SOLVED:
                # No plan in time: the later goals keep their order inside the
                # objective (_penalize_unsettled).
                coverage_proven = False
                self.unsettled = [later for later, _expr in tiers[position:]]
                break
            coverage_proven = coverage_proven and status == cp_model.OPTIMAL
            fallback = {key: solver.Value(var) for key, var in self.x.items()}
            self.model.Add(expr <= round(solver.ObjectiveValue()))
            self._hint_solution(solver)

        if self.control.stopped:
            return self._stopped_output(fallback)

        self._add_objective()
        if fallback is not None:
            self._complete_hint()

        plans: list = []  # (name, values, objective, optimal)
        names = list(_PROPOSALS)[: self.num_proposals]
        for position, name in enumerate(names):
            if self.control.stopped and plans:
                break
            self.model.Maximize(self._objective_for(_PROPOSALS[name]))
            left = (self.time_limit - (time.perf_counter() - started)) / (len(names) - position)
            solver, status = self._run_solver(
                left, f"objective: {name}",
                stall=max(_OBJECTIVE_STALL_MIN_SECONDS, left * _OBJECTIVE_STALL_SHARE),
            )
            if status not in _SOLVED:
                if status == cp_model.INFEASIBLE and not plans and fallback is None:
                    return self._explained_infeasible()
                break
            values = {key: solver.Value(var) for key, var in self.x.items()}
            optimal = status == cp_model.OPTIMAL and coverage_proven and not self.control.stopped
            plans.append((name, values, solver.ObjectiveValue(), optimal))
            if position + 1 < len(names):
                self._hint_solution(solver)

        if plans:
            return self._proposals_output(plans)
        if self.control.stopped:
            return self._stopped_output(fallback)
        if fallback is not None:
            logger.warning("Objective phase found no plan in time — returning the coverage plan")
            return self._build_output(
                fallback, 0.0, False,
                "Only staffing coverage was optimised; balance and wishes "
                "were not (the solver ran out of time).",
            )
        return self._infeasible_output(
            "No plan was found within the time limit. Give the solver more time, "
            "or plan a shorter period."
        )

    def _unsettled_note(self) -> str | None:
        if not self.unsettled:
            return None
        return f"The solver ran out of time before settling: {', '.join(self.unsettled)}."

    def _stopped_output(self, values: dict | None) -> SchedulingOutput:
        if values is None:
            return SchedulingOutput(
                status="stopped",
                planning_period=PlanningPeriod(start_date=self.start, end_date=self.end),
                message="Stopped before a first plan was found.",
            )
        return self._build_output(
            values, 0.0, False, "Stopped early: balance and wishes were not optimised.",
        )

    def _proposals_output(self, plans: list) -> SchedulingOutput:
        """The first plan, with the others as its `alternatives` — without any
        that is as good as the same plan as one before it."""
        note = " ".join(filter(None, [
            self._unsettled_note(),
            "Stopped early: this is the best plan found so far." if self.control.stopped else None,
        ])) or None
        kept: list = []
        outputs = []
        for name, values, objective, optimal in plans:
            assigned = self._extract_assignments(values)
            if any(self._nearly_same(assigned, other) for other in kept):
                logger.info("Proposal '%s' is nearly identical to an earlier one — left out", name)
                continue
            kept.append(assigned)
            output = self._build_output(values, objective, optimal, note)
            if self.num_proposals > 1:
                output.proposal = name
            outputs.append(output)
        outputs[0].alternatives = outputs[1:]
        return outputs[0]

    def _nearly_same(self, a: dict, b: dict) -> bool:
        differing = sum(1 for key in a.keys() | b.keys() if a.get(key) != b.get(key))
        return differing <= _SAME_PLAN_SHARE * max(1, len(a))

    def _explained_infeasible(self) -> SchedulingOutput:
        """No plan exists: say which locks, minimums and ward rules clash."""
        output = self._infeasible_output(self._infeasible_message())
        if self.relaxed:
            return output
        from shift_planner import explain
        try:
            output.conflicts = explain.conflicts(self)
        except Exception:
            logger.exception("Could not explain why the plan is infeasible")
        if output.conflicts:
            output.message += " " + _listing("In conflict", [c.text for c in output.conflicts])
        return output

    def _infeasible_message(self) -> str:
        # Mandatory minimum staffing is the constraint most likely to have
        # caused this, and the one a planner can act on, so name it.
        hint = (
            " Minimum staffing is set to 'hard', so every shift and "
            "workstation must reach its min_employees — switch it back to "
            "'soft' to allow understaffed slots."
            if self.min_staffing_hard else ""
        )
        if self.locked_assignments:
            hint += (
                f" {len(self.locked_assignments)} assignment(s) were locked; "
                "they are enforced as given, so a set of them that cannot "
                "coexist makes the whole plan infeasible."
            )
        hard_rules = sum(1 for r in self.mix_rules if r.hard) + sum(1 for r in self.pair_rules if r.hard)
        if hard_rules:
            hint += (
                f" {hard_rules} skill-mix or pairing rule(s) are hard; making "
                "them soft lets the solver break them where staffing needs it."
            )
        return "No feasible schedule found. Relax constraints or add more employees." + hint

    def _rule_breaches_in(self, assigned: dict) -> list[str]:
        """The skill-mix and pairing breaches of the plan, in words."""
        if not self.mix_rules and not self.pair_rules:
            return []
        rows = [
            (
                self.employees[e_idx]["id"],
                self.days[d_idx].isoformat(),
                self.shifts[s_idx]["id"],
                self.workstations[w_idx]["id"],
            )
            for (e_idx, d_idx), (s_idx, w_idx) in assigned.items()
        ]
        names = {e["id"]: e.get("name") or e["id"] for e in self.employees}
        emp_index = {e["id"]: i for i, e in enumerate(self.employees)}
        shift_names = {s["id"]: s.get("name") or s["id"] for s in self.shifts}
        ws_names = {w["id"]: w.get("name") or w["id"] for w in self.workstations}
        breaches = skill_mix.check(
            self.mix_rules, self.pair_rules, rows, self.emp_skills, self.mix_catalog,
            lambda e: names.get(e, e), lambda s: shift_names.get(s, s), lambda w: ws_names.get(w, w),
            skills_on=lambda e, day: self._skills_on(emp_index[e], self.day_index[parse_date(day)]),
        )
        return [b.text for b in breaches]

    def _infeasible_output(self, message: str) -> SchedulingOutput:
        return SchedulingOutput(
            status="infeasible",
            planning_period=PlanningPeriod(start_date=self.start, end_date=self.end),
            message=message,
        )

    def _extract_assignments(self, values: dict) -> dict:
        """One pass over the solved decision variables: (e_idx, d_idx) ->
        (s_idx, w_idx). Unique because the model allows at most one shift per
        employee per day."""
        assigned = {}
        for (e_idx, d_idx, s_idx, w_idx), value in values.items():
            if value == 1:
                assigned[(e_idx, d_idx)] = (s_idx, w_idx)
        return assigned

    def _staffing_gaps(self, assigned: dict) -> list[str]:
        return self._staffing_stats(assigned)[2]

    def _demand_stats(self, assigned: dict) -> tuple[int, int]:
        """(person-hours the demand curves ask for, person-hours short)."""
        required = short = 0
        for _d, _w, _hour, have, need in self._demand_hours(assigned):
            required += need
            short += max(0, need - have)
        return required, short

    def _staffing_stats(self, assigned: dict) -> tuple[int, int, list[str]]:
        """(seats required, seats short, gap lines) over the whole period.

        A seat is one place of a workstation's minimum on a day and shift, plus
        what a shift's all-workstation minimum asks for beyond those — someone
        missing from both counts once. Workstations covered by a demand curve
        are left out here (see `_demand_stats`).

        Every slot the plan leaves below its minimum, and why.

        Includes slots the model had no variable for at all — nobody qualified
        and present could take them — which the solver cannot even see as a
        shortfall, so without this they would pass as silently fine."""
        per_slot: dict = {}
        per_shift: dict = {}
        for (e_idx, d_idx), (s_idx, w_idx) in assigned.items():
            per_slot[d_idx, s_idx, w_idx] = per_slot.get((d_idx, s_idx, w_idx), 0) + 1
            per_shift[d_idx, s_idx] = per_shift.get((d_idx, s_idx), 0) + 1

        gaps = []
        required = short = 0
        for d_idx, day in enumerate(self.days):
            wday = self.day_wd[d_idx]
            for s_idx, shift in enumerate(self.shifts):
                sid = shift["id"]
                if wday not in self.shift_weekdays[sid]:
                    continue
                seats = seats_short = 0  # of the workstations, on this shift
                for w_idx, ws in enumerate(self.workstations):
                    wid = ws["id"]
                    if sid not in self.ws_op_shifts[wid] or self._ws_unavailable_on(wid, day):
                        continue
                    if (w_idx, wday) in self.ws_demand:
                        continue  # covered hour by hour instead (_demand_gaps)
                    need = self.ws_min_emp.get(wid, 1)
                    have = per_slot.get((d_idx, s_idx, w_idx), 0)
                    seats += need
                    seats_short += max(0, need - have)
                    if have < need:
                        if (d_idx, s_idx, w_idx) in self.vars_by_day_shift_ws:
                            why = "not enough staff left"
                        elif (d_idx, s_idx) in self.legal_blocked:
                            why = "labor law: " + "; ".join(sorted(self.legal_blocked[d_idx, s_idx]))
                        else:
                            why = "nobody qualified and available"

                        gaps.append(f"{day} {shift['name']} @ {ws['name']} {have}/{need} ({why})")
                need = self._shift_min_emp(sid, wday)
                have = per_shift.get((d_idx, s_idx), 0)
                if not self._shift_open_somewhere(sid, day):
                    need = 0
                required += max(seats, need)
                short += max(seats_short, need - have)
                if have < need:
                    gaps.append(f"{day} {shift['name']} (all workstations) {have}/{need}")
        return required, short, gaps

    def _wish_counts(self, assigned: dict) -> tuple[int, int]:
        """(wishes inside the period, wishes the plan fulfils)."""
        total = met = 0
        for e_idx, emp in enumerate(self.employees):
            for wish in self.emp_wishes.get(emp["id"], []):
                wd = parse_date(wish["date"])
                if wd not in self.day_index:
                    continue
                total += 1
                hit = assigned.get((e_idx, self.day_index[wd]))
                if hit is not None and self.shifts[hit[0]]["id"] == wish["shift_id"]:
                    met += 1
        return total, met

    def _fairness_spread(self, assigned: dict) -> dict:
        """Max minus min per employee of nights, weekend days and shifts —
        over the employees who could work at all (at least one possible
        assignment): someone away all period is no one's yardstick."""
        able = sorted({e_idx for e_idx, _d in self.vars_by_emp_day})
        nights = {e_idx: 0 for e_idx in able}
        weekend_days = {e_idx: 0 for e_idx in able}
        shifts = {e_idx: 0 for e_idx in able}
        for (e_idx, d_idx), (s_idx, _w) in assigned.items():
            if self._on_call(s_idx) or e_idx not in shifts:
                continue
            shifts[e_idx] += 1
            if self.shift_is_night[self.shifts[s_idx]["id"]]:
                nights[e_idx] += 1
            if weekend_key(self.days[d_idx], self.holidays) is not None:
                weekend_days[e_idx] += 1
        def spread(counts: dict) -> int:
            return (max(counts.values()) - min(counts.values())) if counts else 0
        return {
            "nights": spread(nights),
            "weekend_days": spread(weekend_days),
            "shifts": spread(shifts),
        }

    def _kpis(self, assigned: dict, not_kept: list, rule_breaches: list, limits: list) -> dict:
        """Plan-quality figures stored with the result, see issue 'Plan-quality
        KPIs'. `solver_seconds` is added by `solve()`."""
        required, short, _gaps = self._staffing_stats(assigned)
        wishes_total, wishes_met = self._wish_counts(assigned)
        hours, hours_short = self._demand_stats(assigned)
        seat_pct = round(100.0 * (required - short) / required, 1) if required else None
        demand_pct = round(100.0 * (hours - hours_short) / hours, 1) if hours else None
        return {
            "seats_required": required,
            "seats_short": short,
            "demand_hours_required": hours,
            "demand_hours_short": hours_short,
            "demand_coverage_pct": demand_pct,
            # The lower of seats and demand hours: 100 means nothing is short.
            "coverage_pct": min((pct for pct in (seat_pct, demand_pct) if pct is not None), default=100.0),
            "wishes_total": wishes_total,
            "wishes_met": wishes_met,
            "wishes_met_pct": round(100.0 * wishes_met / wishes_total, 1) if wishes_total else None,
            "soft_rule_breaks": len(rule_breaches) + len(limits),
            "fixed_not_kept": len(not_kept),
            "legal_breaks": 0,  # a hard rule for the solver; the plan check reports any in an edited plan
            "assignments": len(assigned),
            "lent_days": sum(self._lent_days(assigned).values()),
            "fairness_spread": self._fairness_spread(assigned),
            **self._pattern_counts(assigned),
        }

    def _personal_limits_exceeded(self, assigned: dict) -> list[str]:
        """'Alice: 5 nights in 2026-09 (max 4)' for every personal limit the
        plan goes over — only possible in soft mode. The whole month counts,
        with what the confirmed roster holds of it outside the period; a month
        this plan adds nothing to is not its doing."""
        nights: dict = {}
        weekends: dict = {}
        on_call: dict = {}
        lent: dict = {}
        for (e_idx, d_idx), (s_idx, w_idx) in assigned.items():
            day = self.days[d_idx]
            key = (e_idx, day.year, day.month)
            home = self._home_index(self.employees[e_idx])
            if home is not None and w_idx != home:
                lent[key] = lent.get(key, 0) + 1
            if self._on_call(s_idx):
                on_call[key] = on_call.get(key, 0) + 1
            elif self.shift_is_night[self.shifts[s_idx]["id"]]:
                nights[key] = nights.get(key, 0) + 1
            saturday = weekend_key(day, self.holidays)
            if saturday is not None and saturday not in self.month_weekends.get((e_idx, saturday.year, saturday.month), ()):
                weekends.setdefault((e_idx, saturday.year, saturday.month), set()).add(saturday)
        for counts, before in ((nights, self.month_nights), (on_call, self.month_on_call), (lent, self.month_lent)):
            for key in counts:
                counts[key] += before.get(key, 0)
        for key in weekends:
            weekends[key] |= self.month_weekends.get(key, set())
        over = []
        for (e_idx, year, month), count in sorted(nights.items()):
            limit = self.employees[e_idx].get("max_nights_per_month")
            if limit is not None and count > limit:
                name = self.employees[e_idx]["name"]
                over.append(f"{name}: {count} nights in {year}-{month:02d} (max {limit})")
        for (e_idx, year, month), count in sorted(lent.items()):
            limit = self.employees[e_idx].get("max_lent_per_month")
            if limit is not None and count > limit:
                name = self.employees[e_idx]["name"]
                over.append(f"{name}: {count} days lent out in {year}-{month:02d} (max {limit})")
        for (e_idx, year, month), count in sorted(on_call.items()):
            limit = self.employees[e_idx].get("max_on_call_per_month")
            if limit is not None and count > limit:
                name = self.employees[e_idx]["name"]
                over.append(f"{name}: {count} on-call duties in {year}-{month:02d} (max {limit})")
        for (e_idx, year, month), saturdays in sorted(weekends.items()):
            limit = self.employees[e_idx].get("max_weekends_per_month")
            if limit is not None and len(saturdays) > limit:
                name = self.employees[e_idx]["name"]
                over.append(f"{name}: {len(saturdays)} weekends in {year}-{month:02d} (max {limit})")
        return over

    def _build_schedule(self, assigned: dict) -> list:
        """Per-day schedule grouped by shift."""
        by_day_shift: dict = {}
        for (e_idx, d_idx), (s_idx, w_idx) in assigned.items():
            by_day_shift.setdefault((d_idx, s_idx), []).append((w_idx, e_idx))

        schedule: list[DaySchedule] = []
        for d_idx, day in enumerate(self.days):
            day_shifts: list[ShiftSchedule] = []
            for s_idx, shift in enumerate(self.shifts):
                pairs = by_day_shift.get((d_idx, s_idx))
                if not pairs:
                    continue
                assignments = [
                    ShiftAssignment(
                        date=day,
                        employee_id=self.employees[e_idx]["id"],
                        employee_name=self.employees[e_idx]["name"],
                        workstation_id=self.workstations[w_idx]["id"],
                        workstation_name=self.workstations[w_idx]["name"],
                    )
                    for w_idx, e_idx in sorted(pairs)
                ]
                day_shifts.append(ShiftSchedule(
                    shift_id=shift["id"],
                    shift_name=shift["name"],
                    assigned_dates=assignments,
                ))
            schedule.append(DaySchedule(
                date=day,
                weekday=weekday_name(day),
                shifts=day_shifts,
            ))
        return schedule

    def _build_employee_plans(self, assigned: dict) -> list:
        """Per-employee daily plan: one DailyPlanEntry per day for every
        employee, covering the full roster so callers always receive a
        complete grid. Each entry is "assigned" (with shift + workstation
        details) or "free" (no shift planned for that day, for any reason)."""
        employee_plans: list[EmployeeDailyPlan] = []
        for e_idx, emp in enumerate(self.employees):
            daily_plan: list[DailyPlanEntry] = []
            for d_idx, day in enumerate(self.days):
                day_str = day.strftime("%Y-%m-%d")
                hit = assigned.get((e_idx, d_idx))
                if hit is None:
                    daily_plan.append(DailyPlanEntry(date=day_str, status="free"))
                    continue
                s_idx, w_idx = hit
                daily_plan.append(DailyPlanEntry(
                    date=day_str,
                    status="assigned",
                    shift_id=self.shifts[s_idx]["id"],
                    shift_name=self.shifts[s_idx]["name"],
                    workstation_id=self.workstations[w_idx]["id"],
                    workstation_name=self.workstations[w_idx]["name"],
                ))
            employee_plans.append(EmployeeDailyPlan(
                employee_id=emp["id"],
                employee_name=emp["name"],
                daily_plan=daily_plan,
            ))
        return employee_plans

    def _build_output(
        self, values: dict, objective: float, optimal: bool, note: str | None = None,
    ) -> SchedulingOutput:
        assigned = self._extract_assignments(values)
        gaps = self._staffing_gaps(assigned)
        if gaps:
            logger.warning("Plan leaves %d slot(s) below minimum staffing", len(gaps))
            for line in gaps:
                logger.warning("Understaffed — %s", line)
        not_kept = self.fixed_warnings + [
            f"{label} (clashes with rest rules or day limits)"
            for e_idx, d_idx, s_idx, _violation, label in self.fixed_terms
            if (assigned.get((e_idx, d_idx)) is not None) != (s_idx is not None)
            or (s_idx is not None and assigned[(e_idx, d_idx)][0] != s_idx)
        ]
        if not_kept:
            logger.warning("Fixed assignments not kept: %d", len(not_kept))
        limits = self._personal_limits_exceeded(assigned)
        rule_breaches = self._rule_breaches_in(assigned)
        parts = [
            _listing("Fixed assignment(s) not kept", not_kept),
            _listing("Ignored locked assignment(s)", self.lock_warnings),
            _listing("Below minimum staffing", gaps),
            _listing("Demand not covered", self._demand_gaps(assigned)),
            _listing("Personal limit(s) exceeded", limits),
            _listing("Skill-mix or pairing rule(s) not met", rule_breaches),
            note,
        ]
        return SchedulingOutput(
            status="optimal" if optimal else "feasible",
            objective_value=objective,
            planning_period=PlanningPeriod(start_date=self.start, end_date=self.end),
            schedule=self._build_schedule(assigned),
            employee_plans=self._build_employee_plans(assigned),
            message=" ".join(p for p in parts if p) or None,
            changes_vs_published=self._changes_vs_published(assigned),
            kpis=self._kpis(assigned, not_kept, rule_breaches, limits),
        )

    # ---- Entry point -------------------------------------------------------

    def solve(self) -> SchedulingOutput:
        self._create_variables()
        if self.min_staffing_hard:
            impossible = self.unfillable_slots()
            if impossible:
                output = self._infeasible_output(
                    "Minimum staffing is set to 'hard', and " + str(len(impossible))
                    + " slot(s) cannot reach it whatever the plan. "
                    + _listing("Not enough people for", [c.text for c in impossible])
                )
                output.conflicts = impossible[:50]
                return output
        if not self.x and self.legal_blocked:
            # Nobody may legally take any slot: an empty plan whose message
            # names every slot and the law that keeps it empty.
            return self._build_output({}, 0.0, True)
        if not self.x:
            logger.error(
                "No feasible assignment variables created – "
                "check input data and weekday format"
            )
            return self._infeasible_output(
                "No feasible assignments possible. "
                "Check that shift weekdays match the date range and "
                "employees have the required skills."
            )

        self._add_hard_constraints()
        self._add_tier_terms()
        result = self._solve()
        for output in [result, *result.alternatives]:
            if output.kpis is not None:
                output.kpis["solver_workers"] = self.num_workers
                for phase, seconds in self.phase_seconds.items():
                    output.kpis[f"solver_seconds_{phase}"] = round(seconds, 2)
        return result


def solve(data: dict, control: SolveControl | None = None) -> SchedulingOutput:
    """Build and solve the CP-SAT model, return the schedule.

    Stable entry point for the CLI, REST API and NATS handler; the actual
    model lives in :class:`ShiftPlanner`. Being the one entry point, this is
    also where a solve gets traced and measured — see telemetry.record_solve.
    """
    period = data.get("planning_period") or {}
    started = time.perf_counter()

    with telemetry.span(
        "planner.solve",
        **{
            "planner.employees": len(data.get("employees") or []),
            "planner.workstations": len(data.get("workstations") or []),
            "planner.shifts": len(data.get("shifts") or []),
            "planner.period.start": str(period.get("start_date") or ""),
            "planner.period.end": str(period.get("end_date") or ""),
        },
    ) as span:
        result = ShiftPlanner(data, control).solve()

        duration = time.perf_counter() - started
        telemetry.set_attributes(
            span,
            **{
                "planner.status": result.status,
                "planner.objective_value": float(result.objective_value),
            },
        )
        telemetry.record_solve(duration, result.status)
        for output in [result, *result.alternatives]:
            if output.kpis is not None:
                output.kpis["solver_seconds"] = round(duration, 2)

    return result
