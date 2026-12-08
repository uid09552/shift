"""The plan check counts working days per calendar week, Monday to Sunday, as
the solver does — including days worked before the period (history)."""

from shift_agent.agent.validation import validate

from test_replacement import _emp, _rules
from test_skill_mix import _finding, _result


def _check(cells, history=(), limit=3):
    rules = _rules([_emp("anna")], max_working_days_per_week=limit, max_consecutive_days=0)
    rules["history"] = [{"employee_id": "anna", "date": d, "shift_id": "early"} for d in history]
    return validate(rules, _result({"anna": [(d, "early") for d in cells]}))


def test_a_calendar_week_over_the_limit_is_an_error():
    # Mon, Tue, Sat, Sun of the week of 2026-09-07: four days. Seven-day blocks
    # from the period start (Tue 09-01) would split them 1 + 3 and miss it.
    report = _check(["2026-09-07", "2026-09-08", "2026-09-12", "2026-09-13"])
    finding = _finding(report, "max_weekly_days")
    assert finding and "2026-09-07" in finding["examples"][0], report["findings"]


def test_days_before_the_period_count_toward_its_first_week():
    # The period starts on Tuesday 09-01; Monday 08-31 was worked.
    report = _check(["2026-09-01", "2026-09-02", "2026-09-03"], history=["2026-08-31"])
    assert _finding(report, "max_weekly_days")


def test_within_the_limit_is_fine():
    report = _check(["2026-09-01", "2026-09-02", "2026-09-03"])
    assert _finding(report, "max_weekly_days") is None
