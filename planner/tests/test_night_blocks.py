"""max_consecutive_nights: recovery days after a block of nights, not after each."""

from itertools import product

import pytest

from helpers import MONDAY, days, night, payload, person, run, shift, ward, worked
from shift_planner.optimizer import solve


def _legal(pattern, block, recovery=2):
    """Reference rule, day by day: pattern of 'n', 'd' and '.'."""
    streak = 0
    since = None  # days since the last night
    for c in pattern:
        if c == "n":
            if since is not None and 0 < since <= recovery and not (streak and block > 1):
                return False
            streak += 1
            if streak > block:
                return False
            since = 0
        else:
            streak = 0
            if c == "d" and since is not None and since <= recovery:
                return False
        if since is not None:
            since += 1
    return True


@pytest.mark.parametrize("split", [0, 3])
def test_every_pattern_agrees_with_the_rule(split):
    """All 6-day patterns, whole or with the first days in the history."""
    dates = days(MONDAY, 6)
    names = {"n": "n", "d": "d"}
    wrong = []
    for pattern in product("nd.", repeat=6):
        if not _legal(pattern[:split], 3):
            continue
        row = lambda i: {"employee_id": "a", "date": dates[i], "shift_id": names[pattern[i]], "workstation_id": "w"}
        data = payload(
            dates[split], 6 - split, [night(), shift("d", "14:00", "22:00")], [ward("w", ["n", "d"], 0)], [person("a", ["n", "d"], unavailability=[dates[i] for i in range(split, 6) if pattern[i] == "."])],
            {"max_consecutive_nights": 3, "max_working_days_per_week": 0, "max_consecutive_days": 0, "solver_num_workers": 1,
             "equality_weight": 0, "fatigue_weight": 0},
            history=[row(i) for i in range(split) if pattern[i] != "."],
            locked_assignments=[row(i) for i in range(split, 6) if pattern[i] != "."],
        )
        result = solve(data)
        kept = result.status != "infeasible" and "Ignored locked" not in (result.message or "")
        if all(c == "." for c in pattern[split:]):
            continue  # nothing to plan
        if kept != _legal(pattern, 3):
            wrong.append("".join(pattern))
    assert not wrong


def test_a_rotation_of_four_nights_is_kept():
    fixed = [{"date": d, "shift_id": "n"} for d in days(MONDAY, 4)] + [{"date": d} for d in days(MONDAY, 6)[4:]]
    args = (MONDAY, 6, [night()], [ward("w", ["n"], 0)], [person("a", ["n"], fixed_shifts=fixed)])
    assert worked(run(*args, {"max_consecutive_nights": 4}), "a") == days(MONDAY, 4)
    # 1 keeps the recovery after every single night.
    assert len(worked(run(*args), "a")) == 2
