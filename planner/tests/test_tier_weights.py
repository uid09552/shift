"""Phase 1 solves its tiers one after the other, so a large month cannot push
a weighted sum past 64 bits (which made the solver reject the model, so the
coverage-first phase silently did nothing)."""

import logging

from shift_planner.optimizer import ShiftPlanner

from test_staffing import _emp, _input, _shift, _ws


def test_many_soft_terms_do_not_overflow_the_coverage_tier(caplog):
    caplog.set_level(logging.INFO)
    ws = {**_ws("w1"), "min_employees": 2}
    data = _input([_shift("day")], [ws], [_emp("alice"), _emp("bob")])
    planner = ShiftPlanner(data)
    planner._create_variables()
    planner._add_hard_constraints()
    planner._add_objective()

    # A big month's worth of tiers: the old weighted sum multiplied their
    # bounds into the tens of quintillions.
    model = planner.model
    planner.change_terms += [model.NewBoolVar(f"change_{i}") for i in range(20000)]
    planner.surplus_vars.append((model.NewIntVar(0, 10**6, "surplus"), 10**6))
    planner.personal_excess.append((model.NewIntVar(0, 10**6, "excess"), 10**6))

    result = planner._solve()
    assert result.status in ("optimal", "feasible"), result.message
    assert "MODEL_INVALID" not in caplog.text
    assert "coverage: coverage" in caplog.text, "each tier is solved on its own"
    assert result.kpis is None or result.kpis["seats_short"] == 0
