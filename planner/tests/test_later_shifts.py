"""The confirmed roster after the period binds its last days, as history binds
the first ones; and rest is measured further than to the next day."""

from shift_planner.optimizer import solve

from test_history import ALL_DAYS, MON, SUN, TUE, WED, _alone, _day, _history, _night
from test_staffing import _emp, _input, _shift, _ws

# The period is Mon 2026-09-07 … Fri 2026-09-11; `later` lies after it.
THU, FRI, SAT = "2026-09-10", "2026-09-11", "2026-09-12"
NEXT_SUN, NEXT_MON = "2026-09-13", "2026-09-14"


def _later(shifts, later, **constraints):
    data = _input(
        shifts,
        [_ws("w1", shifts=[s["id"] for s in shifts])],
        [_emp("alice", shifts=[s["id"] for s in shifts])],
        max_working_days_per_week=constraints.pop("weekly", 0),
        **constraints,
    )
    return solve({**data, "later_shifts": _history(*later)})


def _days(result):
    plan = next(p for p in result.employee_plans)
    return [e.date for e in plan.daily_plan if e.status == "assigned"]


def test_no_night_before_a_confirmed_shift_that_needs_the_recovery():
    shifts = [_shift("day", min_employees=0), _night()]
    shifts[1]["weekday_times"] = [{**w, "min_employees": 1} for w in shifts[1]["weekday_times"]]
    result = _later(shifts, [("alice", SAT, "day")])
    assert _day(result, "alice", FRI).shift_id != "night"
    assert _day(result, "alice", THU).shift_id != "night"


def test_no_late_shift_before_a_confirmed_early_one():
    late = _shift("late", start="14:00", end="22:00", weekdays=ALL_DAYS)
    early = _shift("early", start="06:00", end="14:00", min_employees=0, weekdays=ALL_DAYS)
    result = _later([late, early], [("alice", SAT, "early")])
    assert _day(result, "alice", FRI).shift_id != "late"


def test_the_streak_runs_over_the_period_end():
    later = [("alice", d, "day") for d in (SAT, NEXT_SUN, NEXT_MON)]
    result = _later([_shift("day", weekdays=ALL_DAYS)], later, max_consecutive_days=6)
    # Sat–Mon are three of at most six: of Mon–Fri one day has to stay free so
    # that the run ending at the period end is no longer than three.
    assert not {WED, THU, FRI} <= set(_days(result)) or len(_days(result)) < 5
    assert len(_days(result)) == 4


def test_days_per_week_count_the_confirmed_weekend():
    later = [("alice", SAT, "day"), ("alice", NEXT_SUN, "day")]
    result = _later([_shift("day", weekdays=ALL_DAYS)], later, weekly=5)
    assert len(_days(result)) == 3


def test_a_night_block_may_not_grow_too_long_over_the_end():
    later = [("alice", SAT, "night"), ("alice", NEXT_SUN, "night")]
    data_night = _night()
    data_night["weekday_times"] = [{**w, "min_employees": 1} for w in data_night["weekday_times"]]
    result = _later([data_night], later, max_consecutive_nights=3, night_shift_recovery_days=2)
    worked = _days(result)
    assert not {THU, FRI} <= set(worked)


def test_a_long_duty_needs_rest_two_days_later():
    # 20:00 to 20:00 on Sunday→Monday (history), then 06:00 on Wednesday would
    # be fine, but 06:00 on Tuesday is only 10 h later.
    duty = {**_shift("standby", start="20:00", end="20:00", min_employees=0, weekdays=ALL_DAYS), "duty_type": "standby"}
    early = _shift("day", start="06:00", end="14:00", weekdays=ALL_DAYS)
    result = _alone([early, duty], _history(("alice", SUN, "standby")), night_shift_recovery_days=0)
    assert _day(result, "alice", TUE).shift_id != "day"
    assert _day(result, "alice", WED).shift_id == "day"


def test_replacement_rest_day_when_holidays_take_the_free_days():
    days = ALL_DAYS
    data = _input(
        [_shift("day", weekdays=days, min_employees=0)],
        [_ws("w1", shifts=["day"])],
        [{**_emp("alice", shifts=["day"]), "wishes": [
            {"date": d, "shift_id": "day"} for d in (
                "2026-12-14", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-20", "2026-12-21",
                "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-26", "2026-12-28", "2026-12-29",
                "2026-12-30", "2026-12-31", "2027-01-02",
            )
        ]}],
        max_working_days_per_week=5, labor_law_profile="arbzg_de",
    )
    data["planning_period"] = {"start_date": "2026-12-14", "end_date": "2027-01-02"}
    data["holidays"] = ["2026-12-25", "2026-12-26", "2027-01-01", "2027-01-06"]
    result = solve(data)
    worked = set(_days(result))
    if "2026-12-20" in worked:  # then a weekday within two weeks stays free
        free = [f"2026-12-{d}" for d in range(21, 32)] + ["2027-01-02"]
        holidays = set(data["holidays"])
        assert any(d not in worked and d not in holidays and d != "2026-12-27" for d in free)


def test_hour_limits_count_exact_minutes():
    # Twelve 7.25 h days and one 9.25 h day are 96.25 h, over 96 h in 2 weeks.
    short = {**_shift("short", start="06:00", end="14:00", min_employees=0, weekdays=ALL_DAYS), "break_minutes": 45}
    long = {**_shift("long", start="06:00", end="16:00", weekdays=ALL_DAYS), "break_minutes": 45}
    history = _history(*[("alice", f"2026-08-{d}", "short") for d in range(26, 32)],
                       *[("alice", f"2026-09-0{d}", "short") for d in range(1, 7)])
    data = _input([short, long], [_ws("w1", shifts=["short", "long"])],
                  [_emp("alice", shifts=["short", "long"])],
                  max_working_days_per_week=0, max_consecutive_days=0,
                  labor_law_profile="arbzg_de", labor_law_averaging_weeks=2)
    data["planning_period"] = {"start_date": MON, "end_date": MON}
    result = solve({**data, "history": history})
    assert _day(result, "alice", MON).shift_id != "long"


def test_a_period_ending_with_its_month_still_sees_the_next_one():
    late = _shift("late", start="14:00", end="22:00", weekdays=ALL_DAYS)
    early = _shift("early", start="06:00", end="14:00", min_employees=0, weekdays=ALL_DAYS)
    data = _input([late, early], [_ws("w1", shifts=["late", "early"])],
                  [_emp("alice", shifts=["late", "early"])], max_working_days_per_week=0)
    data["planning_period"] = {"start_date": "2026-09-28", "end_date": "2026-09-30"}
    result = solve({**data, "later_shifts": _history(("alice", "2026-10-01", "early"))})
    assert _day(result, "alice", "2026-09-29").shift_id == "late"
    assert _day(result, "alice", "2026-09-30").shift_id != "late"
