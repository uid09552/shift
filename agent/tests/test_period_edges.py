"""The plan check and the repair read the confirmed roster after the period as
they read the history before it, and measure rest further than the next day."""

from datetime import date

from shift_agent.agent.repair import _Plan, _Rules
from shift_agent.agent.validation import validate

from test_replacement import _emp, _rules, _shift
from test_skill_mix import _finding, _result

# The period is September 2026; 09-30 is its last day.


def _around(rules, **rows):
    for key, value in rows.items():
        rules[key] = [{"employee_id": "anna", "date": d, "shift_id": s} for d, s in value]
    return rules


def _check(cells, **kwargs):
    constraints = {k: kwargs.pop(k) for k in list(kwargs) if k not in ("history", "later_shifts")}
    rules = _around(_rules([_emp("anna")], **constraints), **kwargs)
    return validate(rules, _result({"anna": cells}))


def test_a_night_before_a_confirmed_shift_is_reported():
    report = _check([("2026-09-30", "night")], later_shifts=[("2026-10-01", "early")])
    assert _finding(report, "recovery_day_violation")
    assert report["verdict"] == "invalid"


def test_too_little_rest_before_a_confirmed_shift_is_reported():
    report = _check([("2026-09-30", "late")], later_shifts=[("2026-10-01", "early")])
    assert _finding(report, "min_rest")


def test_a_streak_and_a_week_run_over_the_period_end():
    later = [(f"2026-10-0{d}", "early") for d in range(1, 5)]
    cells = [(f"2026-09-{d}", "early") for d in (28, 29, 30)]
    report = _check(cells, later_shifts=later, max_consecutive_days=6, max_working_days_per_week=5)
    assert _finding(report, "max_consecutive_days")
    assert _finding(report, "max_weekly_days")


def test_confirmed_days_alone_are_not_the_plans_fault():
    later = [(f"2026-10-0{d}", "early") for d in range(1, 8)]
    report = _check([("2026-09-15", "early")], later_shifts=later, max_consecutive_days=6)
    assert _finding(report, "max_consecutive_days") is None


def test_a_long_duty_needs_rest_two_days_later():
    rules = _around(_rules([_emp("anna", available_shifts=["early", "standby"])], night_shift_recovery_days=0),
                    history=[("2026-08-31", "standby")])
    rules["shifts"].append({**_shift("standby", "20:00", "20:00"), "duty_type": "standby"})
    # 20:00 Monday to 20:00 Tuesday: Wednesday 06:00 is 10 h later.
    report = validate(rules, _result({"anna": [("2026-09-02", "early")]}))
    assert _finding(report, "min_rest")
    assert _finding(validate(rules, _result({"anna": [("2026-09-03", "early")]})), "min_rest") is None
    assert "rest" in _Rules(rules).blocking_reason("anna", date(2026, 9, 2), "early", "ward", _Plan())


def test_repair_will_not_place_a_shift_the_later_roster_rules_out():
    rules = _around(_rules([_emp("anna")]), later_shifts=[("2026-10-01", "early")])
    checker = _Rules(rules)
    assert checker.blocking_reason("anna", date(2026, 9, 30), "late", "ward", _Plan())
    assert checker.blocking_reason("anna", date(2026, 9, 30), "early", "ward", _Plan()) is None


def test_a_holiday_on_a_weekend_already_worked_adds_no_weekend():
    # Two weekends worked before the period although the limit is one; the
    # holiday on Tuesday 09-01 belongs to the weekend of 08-29.
    rules = _around(_rules([_emp("anna", max_weekends_per_month=1)]),
                    history=[("2026-08-22", "early"), ("2026-08-29", "early")])
    rules["holidays"] = ["2026-09-01"]
    report = validate(rules, _result({"anna": [("2026-09-01", "early")]}))
    assert _finding(report, "personal_max_weekends") is None


def test_a_streak_from_before_the_period_blocks_the_next_day():
    from datetime import date

    from shift_agent.agent.repair import _Plan, _Rules
    from tests.test_replacement import _emp, _rules

    rules = _rules([_emp("anna")], max_consecutive_days=3)
    rules["history"] = [
        {"employee_id": "anna", "date": d, "shift_id": "early"}
        for d in ("2026-08-29", "2026-08-30", "2026-08-31")
    ]
    reason = _Rules(rules).blocking_reason("anna", date(2026, 9, 1), "early", "ward", _Plan())
    assert reason.code == "max_consecutive_days"
    assert reason.params == {"count": 4, "limit": 3}
