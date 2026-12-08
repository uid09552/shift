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
    data = _data([shift], [_person("alice", ("day",)), _person("bob", ("day",))], period=HALF_YEAR)
    planner = ShiftPlanner(data)
    planner._create_variables()
    planner._add_hard_constraints()

    # One window per day, each re-summing up to 24 weeks, was ~14,000 terms.
    assert _linear_terms(planner) < 6000
