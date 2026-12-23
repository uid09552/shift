"""Rules the plan check and the repair share with the solver: blocks of nights,
monthly limits over the whole month, absences in the hours target, ArbZG §11."""

from datetime import date, timedelta

import pytest

from shift_agent.agent.repair import _Plan, _Rules
from shift_agent.agent.validation import validate

ALL = [str(i) for i in range(7)]


def _shift(sid, start, end, **extra):
    return {"id": sid, "name": sid, **extra,
            "weekday_times": [{"weekday": w, "start_time": start, "end_time": end} for w in ALL]}


SHIFTS = [
    _shift("day", "08:00", "16:30", break_minutes=30),
    _shift("late", "14:00", "22:00"),
    _shift("night", "22:00", "06:00", is_night_shift=True),
    _shift("home", "18:00", "08:00", duty_type="on_call", is_night_shift=True),
]


def _days(first, count):
    return [str(date.fromisoformat(first) + timedelta(days=i)) for i in range(count)]


def _rules(first, count, employee=None, constraints=None, **extra):
    span = _days(first, count)
    return {
        "planning_period": {"start_date": span[0], "end_date": span[-1]},
        "shifts": SHIFTS, "workstations": [],
        "employees": [{"id": "a", "name": "Alice", "skills": [], "available_shifts": [s["id"] for s in SHIFTS], **(employee or {})}],
        "constraints": {"max_working_days_per_week": 0, "max_consecutive_days": 0, **(constraints or {})},
        **extra,
    }


def _rows(plan):
    return [{"employee_id": "a", "date": d, "shift_id": s} for d, s in plan.items()]


def _check(rules, plan):
    report = validate(rules, {
        "planning_period": rules["planning_period"], "schedule": [],
        "employee_plans": [{"employee_id": "a", "daily_plan": [
            {"date": d, "status": "assigned", "shift_id": s, "workstation_id": None} for d, s in plan.items()
        ]}],
    })
    return {f["rule"]: f for f in [*report["findings"], *report["legal"]["findings"]]}


def _reasons(rules, plan, day, shift_id):
    r, p = _Rules(rules), _Plan()
    for d, s in plan.items():
        p.place("a", date.fromisoformat(d), (s, None))
    return list(r.blocking_reasons("a", date.fromisoformat(day), shift_id, None, p))


WEEK = _days("2026-09-07", 7)
BLOCKS = {"max_consecutive_nights": 3}


@pytest.mark.parametrize("pattern, broken", [
    ("nnn..d.", None),
    ("nnnn...", "max_consecutive_nights"),
    ("nn.d...", "recovery_day_violation"),
    ("n.n....", "recovery_day_violation"),
])
def test_blocks_of_nights(pattern, broken):
    names = {"n": "night", "d": "day"}
    plan = {d: names[c] for d, c in zip(WEEK, pattern) if c != "."}
    rules = _rules(WEEK[0], 7, constraints=BLOCKS)
    found = {"max_consecutive_nights", "recovery_day_violation"} & _check(rules, plan).keys()
    assert found == ({broken} if broken else set())
    # The repair refuses exactly the plans the check complains about.
    last = max(plan)
    rest = {d: s for d, s in plan.items() if d != last}
    assert bool(_reasons(rules, rest, last, plan[last])) == bool(broken)


def test_one_night_at_a_time_is_still_the_default():
    plan = {WEEK[0]: "night", WEEK[1]: "night"}
    assert "recovery_day_violation" in _check(_rules(WEEK[0], 7), plan)
    assert _reasons(_rules(WEEK[0], 7), {WEEK[0]: "night"}, WEEK[1], "night")


def test_a_block_running_at_the_period_start_counts():
    rules = _rules(WEEK[3], 4, constraints=BLOCKS, history=_rows({d: "night" for d in WEEK[:3]}))
    assert "max_consecutive_nights" in _check(rules, {WEEK[3]: "night"})
    assert "4 night shifts in a row" in _reasons(rules, {}, WEEK[3], "night")[0]
    assert "recovering" in _reasons(rules, {}, WEEK[3], "day")[0]


@pytest.mark.parametrize("limit, shift_id, rule", [
    ("max_nights_per_month", "night", "personal_max_nights"),
    ("max_on_call_per_month", "home", "personal_max_on_call"),
])
def test_monthly_limits_count_the_roster_around_the_period(limit, shift_id, rule):
    outside = {
        "history": _rows({"2026-09-01": shift_id, "2026-08-31": shift_id}),
        "later_shifts": _rows({"2026-09-28": shift_id}),
    }
    two = _rules("2026-09-14", 7, {limit: 2}, **outside)
    three = _rules("2026-09-14", 7, {limit: 3}, **outside)
    plan = {"2026-09-16": shift_id}
    assert rule in _check(two, plan) and rule not in _check(three, plan)
    assert _reasons(two, {}, "2026-09-16", shift_id) and not _reasons(three, {}, "2026-09-16", shift_id)


def test_an_on_call_night_is_not_a_night_shift():
    rules = _rules("2026-09-14", 7, {"max_nights_per_month": 0})
    assert "personal_max_nights" not in _check(rules, {"2026-09-16": "home"})


def test_a_weekend_split_by_the_period_counts_once():
    rules = _rules("2026-09-13", 7, {"max_weekends_per_month": 1}, history=_rows({"2026-09-12": "day"}))
    assert "personal_max_weekends" not in _check(rules, {"2026-09-13": "day"})
    assert not _reasons(rules, {}, "2026-09-13", "day")
    assert "personal_max_weekends" in _check(rules, {"2026-09-19": "day"})


def test_absences_lower_the_hours_target():
    plan = {d: "day" for d in WEEK[:5]}  # five times 8 h net
    away = _days("2026-09-14", 7)
    assert "hours_off_target" in _check(_rules(WEEK[0], 14, {"weekly_working_hours": 40}), plan)
    assert "hours_off_target" not in _check(_rules(WEEK[0], 14, {"weekly_working_hours": 40, "absence_days": away}), plan)


LAW = {"labor_law_profile": "arbzg_de"}


def test_free_sundays_of_the_year():
    plan = {"2026-09-13": "day"}
    for already, broken in ((36, False), (37, True)):
        rules = _rules(WEEK[0], 7, {"sundays_worked": {"2026": already}}, LAW)
        found = _check(rules, plan)
        assert ("legal_free_sundays" in found) == broken
        assert bool(_reasons(rules, {}, "2026-09-13", "day")) == broken
    assert found["legal_free_sundays"]["statute"] == "ArbZG §11"
    assert not _check(_rules(WEEK[0], 7, {"sundays_worked": {"2026": 37}}, LAW), {"2026-09-13": "home"}).get("legal_free_sundays")


def test_a_worked_sunday_needs_a_free_weekday_in_two_weeks():
    span = _days("2026-09-13", 14)
    # Working every day but one Sunday: no weekday is free.
    plan = {d: "day" for d in span if d != "2026-09-20"}
    rules = _rules(span[0], 14, constraints=LAW)
    assert "legal_replacement_rest" in _check(rules, plan)
    del plan["2026-09-16"]
    assert "legal_replacement_rest" not in _check(rules, plan)
    assert any("replacement rest" in r for r in _reasons(rules, plan, "2026-09-16", "day"))
