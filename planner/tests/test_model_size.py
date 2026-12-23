"""Model size: constraints that look back over a long window stay linear in the
period (running totals), not quadratic (every window re-summed)."""

from shift_planner.optimizer import ShiftPlanner

from test_legal import ALL_DAYS, _data, _person
from test_staffing import _shift

HALF_YEAR = {"start_date": "2026-01-01", "end_date": "2026-06-30"}


def _linear_terms(planner) -> int:
    return sum(len(c.linear.vars) for c in planner.model.Proto().constraints if c.linear.vars)


def test_the_legal_averaging_window_grows_linearly_with_the_period():
    shift = _shift("day", weekdays=ALL_DAYS)
    data = _data([shift], [_person("alice", ("day",)), _person("bob", ("day",))], period=HALF_YEAR,
                 max_working_days_per_week=5)  # keeps the replacement rest days out of the model
    planner = ShiftPlanner(data)
    planner._create_variables()
    planner._add_hard_constraints()

    # One window per day, each re-summing up to 24 weeks, was ~14,000 terms.
    assert _linear_terms(planner) < 6000


def test_replacement_rest_days_share_one_running_total():
    shift = _shift("day", weekdays=ALL_DAYS)
    data = _data([shift], [_person("alice", ("day",)), _person("bob", ("day",))], period=HALF_YEAR)
    planner = ShiftPlanner(data)
    planner._create_variables()
    planner._add_hard_constraints()

    # Re-summing the days of every span was ~43,000 terms.
    assert _linear_terms(planner) < 7000


def test_a_week_streak_nobody_can_reach_is_left_out():
    def variables(**constraints):
        data = _data([_shift("day", weekdays=ALL_DAYS)], [_person("alice", ("day",))], period=HALF_YEAR,
                     labor_law_profile="none", **constraints)
        planner = ShiftPlanner(data)
        planner._create_variables()
        planner._add_hard_constraints()
        planner._add_tier_terms()
        planner._add_objective()
        return sum(v.name.startswith("week_streak") for v in planner.model.Proto().variables)

    assert variables() > 0
    assert variables(max_working_days_per_week=5) == 0
    assert variables(max_consecutive_days=6) == 0
