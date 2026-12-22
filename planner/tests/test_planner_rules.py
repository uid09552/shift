"""Rules reported as wrong or missing: staffing minimums, on-call duties, hours
targets with absences, limits per calendar month, fairness, published shifts,
KPIs, Sundays and patterns."""

from datetime import date, timedelta

import pytest

from helpers import ALL, MONDAY, cells, count, days, night, payload, person, run, shift, ward, worked
from shift_planner import legal
from shift_planner.optimizer import ShiftPlanner


def _curve(headcount, first=8, last=16):
    return [{"weekday": wd, "hours": [headcount if first <= h < last else 0 for h in range(24)]} for wd in ALL]


ON_CALL = shift("oc", "18:00", "08:00", duty_type="on_call")
NO_BALANCE = {"equality_weight": 0, "fatigue_weight": 0, "monthly_hours_target_weight": 0, "shift_continuity_weight": 0}


# ---- hard minimums ---------------------------------------------------------


def test_hard_minimum_refuses_a_slot_nobody_can_take():
    wards = [ward("w1", ["d"]), ward("w2", ["d"], skills=["x"])]
    hard = run(MONDAY, 1, [shift("d")], wards, [person("a", ["d"])], {"min_staffing_mode": "hard"})
    assert hard.status == "infeasible"
    assert [(c.rule, c.workstation_id, str(c.date)) for c in hard.conflicts] == [("min_staffing", "w2", MONDAY)]
    assert "w2" in hard.message
    assert run(MONDAY, 1, [shift("d")], wards, [person("a", ["d"])]).status == "optimal", "soft still plans"


def test_hard_shift_wide_minimum_without_anyone():
    result = run(MONDAY, 1, [shift("d", minimum=2), shift("e")], [ward("w", ["d"], 0), ward("v", ["e"])],
                 [person("a", ["e"])], {"min_staffing_mode": "hard"})
    assert result.status == "infeasible"


def test_hard_minimum_ignores_closed_workstations():
    closed = ward("w2", ["d"], skills=["x"], unavailability=[{"from_date": MONDAY, "to_date": MONDAY}])
    assert run(MONDAY, 1, [shift("d")], [ward("w1", ["d"]), closed], [person("a", ["d"])],
               {"min_staffing_mode": "hard"}).status == "optimal"


# ---- on call ---------------------------------------------------------------


def test_on_call_staff_do_not_cover_demand_on_the_ward():
    at_home = shift("oc", duty_type="on_call")
    result = run(MONDAY, 1, [shift("d"), at_home], [ward("w", ["d", "oc"], demand=_curve(1))], [person("a", ["oc"])])
    assert "Demand not covered" in result.message
    on_site = {**at_home, "duty_type": "standby"}
    result = run(MONDAY, 1, [shift("d"), on_site], [ward("w", ["d", "oc"], demand=_curve(1))], [person("a", ["oc"])])
    assert result.message is None


def test_no_more_people_on_call_than_needed():
    result = run(MONDAY, 7, [ON_CALL], [ward("w", ["oc"])], [person(e, ["oc"], weekly_working_hours=40) for e in "abcdef"])
    assert len(cells(result)) == 7


# ---- hours -----------------------------------------------------------------


@pytest.mark.parametrize("credited, expected", [(False, 5), (True, 3)])
def test_an_absence_lowers_the_hours_target(credited, expected):
    """20 h contract, the first of two weeks away: one week's 20 h are left."""
    away = days(MONDAY, 7)
    part = person("p", ["d"], weekly_working_hours=20, unavailability=away, absence_days=away if credited else [])
    result = run(MONDAY, 14, [shift("d")], [ward("w", ["d"], 0)], [part])
    # 20 h is 2.5 shifts of 8 h: two or three are equally close.
    assert count(result, "p") == expected if not credited else count(result, "p") in (2, 3)


def test_absence_credit_counts_weekdays_up_to_a_full_week():
    def target(away, length=7):
        data = payload(MONDAY, length, [shift("d")], [ward("w", ["d"])], [person("a", ["d"], weekly_working_hours=40, absence_days=away)])
        return ShiftPlanner(data).target_tenths_map[0]

    assert target([]) == 400
    assert target(days(MONDAY, 5)) == 0
    assert target(days(MONDAY, 7)) == 0
    assert target(days(MONDAY, 2)) == 240
    assert target(days(MONDAY, 7)[5:]) == 400, "a free weekend is not leave"


def test_hours_are_net_of_breaks_everywhere():
    data = payload("2026-09-08", 6, [shift("d", "08:00", "16:30", break_minutes=30)], [ward("w", ["d"])], [person("a", ["d"])],
                   history=[{"employee_id": "a", "date": MONDAY, "shift_id": "d"}])
    planner = ShiftPlanner(data)
    assert planner.dur_tenths[0, 0] == planner.history_tenths[0][1] == 80


# ---- per calendar month ----------------------------------------------------


def _rows(eid, sid, dates, wid="w"):
    return [{"employee_id": eid, "date": d, "shift_id": sid, "workstation_id": wid} for d in dates]


def test_nights_before_and_after_the_period_use_up_the_month():
    args = ("2026-09-15", 8, [night()], [ward("w", ["n"])], [person("a", ["n"], max_nights_per_month=3)])
    before = _rows("a", "n", ["2026-09-01", "2026-09-04"])
    assert count(run(*args), "a") == 3
    assert count(run(*args, history=before), "a") == 1
    assert count(run(*args, history=before, later_shifts=_rows("a", "n", ["2026-09-28"])), "a") == 0
    assert count(run(*args, history=_rows("a", "n", ["2026-08-30"])), "a") == 3, "another month"


def test_soft_limits_name_the_whole_months_count():
    result = run("2026-09-15", 1, [night()], [ward("w", ["n"])], [person("a", ["n"], max_nights_per_month=2)],
                 {"personal_limits_mode": "soft"}, history=_rows("a", "n", ["2026-09-01", "2026-09-04"]))
    assert "a: 3 nights in 2026-09 (max 2)" in result.message


def test_a_weekend_split_by_the_period_start_counts_once():
    # Saturday the 12th is worked; the period starts on Sunday the 13th.
    args = ("2026-09-13", 8, [shift("d", weekdays=["5", "6"])], [ward("w", ["d"])], [person("a", ["d"], max_weekends_per_month=1)])
    result = run(*args, history=_rows("a", "d", ["2026-09-12"]))
    assert worked(result, "a") == ["2026-09-13"]


# ---- long-term fairness ----------------------------------------------------


def test_fairness_works_between_fixed_extremes():
    def balance(n):
        return {"weekly_working_hours": 40, "fairness_balance": {"nights": n}}
    people = [
        person("top", ["n"], unavailability=days(MONDAY, 5), **balance(30)),
        person("never", ["n"], no_night_shifts=True, **balance(0)),
        person("much", ["n"], **balance(20)),
        person("few", ["n"], preferred_off=[{"date": d} for d in days(MONDAY, 5)], **balance(5)),
    ]
    result = run(MONDAY, 5, [night()], [ward("w", ["n"], max_employees=1)], people, {**NO_BALANCE, "night_shift_recovery_days": 0})
    assert count(result, "few") == 5


# ---- published roster ------------------------------------------------------


@pytest.mark.parametrize("nights_before,granted", [(6, True), (20, False)])
def test_a_wish_outweighs_a_small_lead_in_duties_but_not_a_long_one(nights_before, granted):
    # Twenty colleagues with five nights each: the goal must not grow with the ward.
    team = [
        person(f"p{i}", ["n"], weekly_working_hours=40, fairness_balance={"nights": nights_before if i == 0 else 5},
               wishes=[{"date": MONDAY, "shift_id": "n"}] if i == 0 else [])
        for i in range(20)
    ]
    result = run(MONDAY, 1, [night()], [ward("w", ["n"])], team, NO_BALANCE)
    assert (count(result, "p0") == 1) is granted


def test_a_published_shift_without_a_workstation_is_kept():
    published = [{"employee_id": "a", "date": MONDAY, "shift_id": "d", "workstation_id": None}]
    people = [person("a", ["d"]), person("b", ["d"], wishes=[{"date": MONDAY, "shift_id": "d"}])]
    result = run(MONDAY, 1, [shift("d")], [ward("w", ["d"], max_employees=1)], people, published_roster=published)
    assert cells(result) == {("a", MONDAY): "d"}
    assert result.changes_vs_published == 0


# ---- KPIs ------------------------------------------------------------------


def test_coverage_kpi_counts_shift_wide_minimums_and_demand():
    result = run(MONDAY, 1, [shift("d", minimum=3)], [ward("w", ["d"], 0)], [person("a", ["d"])])
    assert (result.kpis["seats_required"], result.kpis["seats_short"], result.kpis["coverage_pct"]) == (3, 2, 33.3)
    # Missing from the ward's minimum and from the shift's: one person, counted once.
    result = run(MONDAY, 1, [shift("d", minimum=2)], [ward("w", ["d"], 2)], [person("a", ["d"])])
    assert (result.kpis["seats_required"], result.kpis["seats_short"]) == (2, 1)
    result = run(MONDAY, 1, [shift("d")], [ward("w", ["d"], demand=_curve(4))], [person("a", ["d"])])
    assert result.kpis["demand_coverage_pct"] == result.kpis["coverage_pct"] == 25.0


# ---- Sundays (ArbZG §11) ---------------------------------------------------

LAW = {"labor_law_profile": "arbzg_de", "max_working_days_per_week": 0, "max_consecutive_days": 0}


def test_free_sundays_are_kept_for_the_year():
    def sundays(already, minimum=15):
        who = person("a", ["d"], sundays_worked={"2026": already})
        result = run(MONDAY, 28, [shift("d", weekdays=["6"])], [ward("w", ["d"])], [who], {**LAW, "min_free_sundays_per_year": minimum})
        return count(result, "a")

    assert legal.max_worked_sundays(2026, 15) == 37
    assert sundays(0) == 4
    assert sundays(35) == 2
    assert sundays(40) == 0
    assert sundays(40, minimum=0) == 4


def test_a_worked_sunday_gets_its_rest_day():
    start = "2026-09-13"  # a Sunday
    result = run(start, 14, [shift("d")], [ward("w", ["d"])], [person("a", ["d"])], LAW)
    on = [date.fromisoformat(d) for d in worked(result, "a")]
    assert len(on) == 13
    assert legal.missing_rest_days(on, date(2026, 9, 13), date(2026, 9, 26)) == []


def test_the_solver_and_the_check_agree_on_rest_days():
    """Every way to be off on two of eleven days, Sunday worked before the period."""
    first = date(2026, 9, 16)  # deadline of Sunday the 13th: the 26th
    span = [first + timedelta(days=i) for i in range(11)]
    before = [date(2026, 9, d) for d in (13, 14, 15)]
    for off in range(11):
        on = [d for i, d in enumerate(span) if i != off]
        rows = [{"employee_id": "a", "date": str(d), "shift_id": "d", "workstation_id": "w"} for d in on]
        result = run(str(first), 11, [shift("d")], [ward("w", ["d"], 0)], [person("a", ["d"])], LAW,
                     history=_rows("a", "d", [str(d) for d in before]), locked_assignments=rows)
        expected = legal.missing_rest_days([*before, *on], first, span[-1]) == []
        assert (result.status != "infeasible") == expected, off


def test_missing_rest_days_matches_each_day_once():
    sundays = [date(2026, 9, 13), date(2026, 9, 20)]
    working = {date(2026, 9, 13) + timedelta(days=i) for i in range(21)}
    last = date(2026, 10, 3)
    assert legal.missing_rest_days(working, sundays[0], last) == sundays
    assert legal.missing_rest_days(working - {date(2026, 9, 22)}, sundays[0], last) == sundays[1:]
    assert legal.missing_rest_days(working - {date(2026, 9, 22), date(2026, 9, 30)}, sundays[0], last) == []
    assert legal.missing_rest_days(working - {date(2026, 9, 22)}, sundays[0], last, [date(2026, 9, 22)]) == sundays, "a holiday is no rest day"


# ---- healthier patterns ----------------------------------------------------


def test_isolated_days_are_avoided():
    fixed_off = [{"date": days(MONDAY, 5)[2]}]
    people = [person("a", ["d"], fixed_shifts=fixed_off), person("b", ["d"])]
    result = run(MONDAY, 5, [shift("d")], [ward("w", ["d"], max_employees=1)], people,
                 {**NO_BALANCE, "isolated_day_weight": 1000, "max_working_days_per_week": 3})
    assert result.kpis["seats_short"] == 0
    assert result.kpis["isolated_days"] == 0


def test_forward_rotation_is_preferred():
    early, late = shift("e", "06:00", "14:00"), shift("l", "14:00", "22:00")
    only = lambda sid, d: {"date": days(MONDAY, 2)[d], "shift_id": sid}
    # Day 1 needs one early and one late, day 2 a middle shift from either.
    middle = shift("m", "10:00", "18:00", weekdays=["1"])
    people = [person("a", ["e", "l", "m"], fixed_shifts=[only("e", 0)]), person("b", ["e", "l", "m"], fixed_shifts=[only("l", 0)])]
    early["weekday_times"] = early["weekday_times"][:1]
    late["weekday_times"] = late["weekday_times"][:1]
    result = run(MONDAY, 2, [early, late, middle], [ward("w", ["e", "l", "m"], max_employees=1)], people,
                 {**NO_BALANCE, "min_rest_hours": 0, "backward_rotation_weight": 1000})
    assert cells(result)[("a", days(MONDAY, 2)[1])] == "m"
    assert result.kpis["backward_changes"] == 0


def test_whole_weekends_off():
    weekend = "2026-09-12"
    people = [person(e, ["d"]) for e in "ab"]
    result = run(weekend, 2, [shift("d")], [ward("w", ["d"], max_employees=1)], people, {**NO_BALANCE, "split_weekend_weight": 1000})
    assert len(cells(result)) == 2
    assert result.kpis["split_weekends"] == 0
