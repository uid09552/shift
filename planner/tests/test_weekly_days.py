"""max_working_days_per_week counts calendar weeks, Monday to Sunday, and the
days of the current week already worked before the period (history)."""

from shift_planner.optimizer import solve

from test_staffing import _emp, _input, _shift, _ws

ALL_DAYS = ["0", "1", "2", "3", "4", "5", "6"]


def _alone(period, history=(), **constraints):
    """Alice alone on a post that runs every day: she works every day the
    rules allow her to."""
    data = _input(
        [_shift("day", weekdays=ALL_DAYS)],
        [_ws("w1")],
        [_emp("alice")],
        max_consecutive_days=0,
        **constraints,
    )
    data["planning_period"] = period
    data["history"] = [{"employee_id": "alice", "date": d, "shift_id": "day"} for d in history]
    return solve(data)


def _worked(result):
    plan = next(p for p in result.employee_plans if p.employee_id == "alice")
    return {e.date for e in plan.daily_plan if e.status == "assigned"}


def test_a_period_starting_on_thursday_caps_each_calendar_week():
    # Thu 2026-09-10 … Wed 2026-09-16: Thu–Sun is one week, Mon–Wed the next.
    result = _alone({"start_date": "2026-09-10", "end_date": "2026-09-23"}, max_working_days_per_week=3)
    worked = _worked(result)
    weeks = {
        "Thu–Sun": [d for d in worked if "2026-09-10" <= d <= "2026-09-13"],
        "Mon–Sun": [d for d in worked if "2026-09-14" <= d <= "2026-09-20"],
        "Mon–Wed": [d for d in worked if "2026-09-21" <= d <= "2026-09-23"],
    }
    assert {name: len(days) for name, days in weeks.items()} == {"Thu–Sun": 3, "Mon–Sun": 3, "Mon–Wed": 3}


def test_days_worked_earlier_in_the_week_count():
    # Worked Mon–Wed before a period that starts on Thursday: with 5 a week,
    # two days are left until Sunday.
    history = ["2026-09-07", "2026-09-08", "2026-09-09"]
    result = _alone({"start_date": "2026-09-10", "end_date": "2026-09-13"}, history, max_working_days_per_week=5)
    assert len(_worked(result)) == 2


def test_history_of_the_week_before_does_not_count():
    history = ["2026-09-04", "2026-09-05", "2026-09-06"]  # Fri–Sun of the week before
    result = _alone({"start_date": "2026-09-07", "end_date": "2026-09-13"}, history, max_working_days_per_week=5)
    assert len(_worked(result)) == 5
