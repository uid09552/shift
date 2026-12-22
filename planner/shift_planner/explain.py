"""Why no plan exists.

The model is built once more with everything a planner decided — locked
assignments, hard minimums, hard skill-mix and pairing rules — breakable at a
cost. What the cheapest plan still has to break is in conflict; for a broken
lock, the ones it clashes with are found by keeping it and looking at what
breaks instead. Rest rules and the law stay hard: they are not up for choice."""

import logging

from ortools.sat.python import cp_model

logger = logging.getLogger(__name__)

TIME_LIMIT_SECONDS = 10.0
MAX_CONFLICTS = 50
# Broken locks whose partners are looked up, each with a solve of its own.
_MAX_LOOKUPS = 3


def conflicts(planner) -> list:
    """The conflicts of an infeasible ShiftPlanner, or [] when none is found
    in time or the clash lies between hard rules alone."""
    relaxed = type(planner)(planner.data, relaxed=True)
    relaxed._create_variables()
    relaxed._add_hard_constraints()
    if not relaxed.relaxable:
        return []
    model = relaxed.model
    model.Minimize(sum(violation for violation, _conflict in relaxed.relaxable))

    def broken(seconds: float) -> list[int] | None:
        solver = cp_model.CpSolver()
        solver.parameters.max_time_in_seconds = seconds
        solver.parameters.num_workers = relaxed.num_workers
        if solver.Solve(model) not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            return None
        return [i for i, (violation, _c) in enumerate(relaxed.relaxable) if solver.Value(violation) > 0]

    budget = min(TIME_LIMIT_SECONDS, planner.time_limit)
    found = broken(budget / 2)
    if not found:
        return []
    order = list(found)
    locks = [i for i in found if relaxed.relaxable[i][1].rule == "locked_assignment"][:_MAX_LOOKUPS]
    for i in locks:
        violation, conflict = relaxed.relaxable[i]
        kept = model.NewBoolVar(f"keep_{i}")
        model.Add(violation == 0).OnlyEnforceIf(kept)
        model.ClearAssumptions()
        model.AddAssumption(kept)
        partners = broken(budget / 2 / len(locks))
        if partners is None:
            conflict.text += " (breaks a rest rule, a limit or the labor law on its own)"
        else:
            order += [p for p in partners if p not in order]
    return [relaxed.relaxable[i][1] for i in order[:MAX_CONFLICTS]]
