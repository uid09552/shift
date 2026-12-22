"""Stopping, stalling, progress, time-outs, several proposals and explanations."""

import threading
import time

from ortools.sat.python import cp_model

import shift_planner.optimizer as optimizer
from helpers import MONDAY, cells, days, night, payload, person, run, shift, ward
from shift_planner import control
from shift_planner.control import SolveControl
from shift_planner.optimizer import ShiftPlanner


def _busy(limit, people=24, length=28, **constraints):
    """A month whose coverage cannot be proven optimal within seconds."""
    shifts = [shift("e", "06:00", "14:00"), shift("l", "14:00", "22:00"), night()]
    wards = [ward(f"w{i}", ["e", "l", "n"], skills=[f"s{i % 3}"]) for i in range(6)]
    staff = [
        person(f"p{i}", ["e", "l", "n"], skills=[f"s{i % 3}", f"s{(i * i + 1) % 3}"], weekly_working_hours=40 - 10 * (i % 3),
               wishes=[{"date": days(MONDAY, length)[(7 * i) % length], "shift_id": "eln"[i % 3]}])
        for i in range(people)
    ]
    return payload(MONDAY, length, shifts, wards, staff, {"solver_time_limit_seconds": limit, **constraints})


def test_a_stalled_search_ends_before_its_budget():
    planner = ShiftPlanner(_busy(60))
    planner._create_variables()
    planner._add_hard_constraints()
    planner.model.Minimize(sum(w * v for v, w, _ in planner.shortfall_vars))
    started = time.perf_counter()
    _solver, status = planner._run_solver(25, "coverage: test", stall=1.0)
    if status == cp_model.OPTIMAL:
        return  # solved outright: nothing to stall
    assert status == cp_model.FEASIBLE
    assert time.perf_counter() - started < 20


def test_stop_returns_the_best_plan_and_reports_progress():
    reports = []
    ctl = SolveControl(reports.append)

    def stop_with_a_plan():
        while not any(r["has_plan"] for r in reports):
            time.sleep(0.1)
        ctl.stop()

    threading.Thread(target=stop_with_a_plan, daemon=True).start()
    started = time.perf_counter()
    result = optimizer.solve(_busy(60), ctl)
    assert result.status == "feasible"
    assert "Stopped early" in result.message
    assert cells(result)
    assert time.perf_counter() - started < 30
    assert {"phase", "elapsed_seconds", "seats_short", "seconds_since_improvement"} <= reports[-1].keys()


def test_stop_before_a_first_plan():
    ctl = SolveControl()
    ctl.stop()
    result = optimizer.solve(_busy(20), ctl)
    assert result.status == "stopped"
    assert "before a first plan" in result.message


def test_goals_whose_tier_timed_out_stay_in_force(monkeypatch):
    real = ShiftPlanner._run_solver

    def no_coverage_plan(self, limit, phase, stall=None):
        if phase == "coverage: coverage":
            return cp_model.CpSolver(), cp_model.UNKNOWN
        return real(self, limit, phase, stall)

    monkeypatch.setattr(ShiftPlanner, "_run_solver", no_coverage_plan)
    week = days(MONDAY, 5)
    published = [{"employee_id": "a", "date": d, "shift_id": "d", "workstation_id": "w"} for d in week]
    published += [{"employee_id": "b", "date": d} for d in week]
    people = [person(e, ["d"], weekly_working_hours=40) for e in "ab"]
    result = run(MONDAY, 5, [shift("d")], [ward("w", ["d"], max_employees=1)], people, published_roster=published)
    assert result.changes_vs_published == 0
    assert "ran out of time before settling: coverage, changes" in result.message
    assert result.status == "feasible"


def test_workers_never_exceed_the_cpus(monkeypatch):
    monkeypatch.setattr(control, "available_cpus", lambda: 4)
    assert [control.worker_count(n) for n in (0, None, 2, 8)] == [4, 4, 2, 4]


# ---- proposals -------------------------------------------------------------


def test_proposals_share_coverage_and_differ_in_priorities():
    week = days(MONDAY, 7)
    people = [
        person("a", ["d"], weekly_working_hours=40, wishes=[{"date": d, "shift_id": "d"} for d in week]),
        person("b", ["d"], weekly_working_hours=40),
        person("c", ["d"], weekly_working_hours=40),
    ]
    result = run(MONDAY, 7, [shift("d")], [ward("w", ["d"], max_employees=1)], people, {"proposals": 3, "max_working_days_per_week": 7,
                 "max_consecutive_days": 0, "fatigue_weight": 0})
    plans = [result, *result.alternatives]
    assert result.proposal == "balanced"
    assert "wishes" in [p.proposal for p in plans]
    assert len({p.kpis["seats_short"] for p in plans}) == 1
    by_name = {p.proposal: p for p in plans}
    assert by_name["wishes"].kpis["wishes_met"] > result.kpis["wishes_met"]
    assert len({tuple(sorted(cells(p).items())) for p in plans}) == len(plans)


def test_identical_proposals_are_shown_once():
    result = run(MONDAY, 3, [shift("d")], [ward("w", ["d"])], [person("a", ["d"])], {"proposals": 3})
    assert result.proposal == "balanced"
    assert result.alternatives == []


# ---- why there is no plan --------------------------------------------------


def _lock(eid, day, sid, wid="w"):
    return {"employee_id": eid, "date": day, "shift_id": sid, "workstation_id": wid}


def test_two_locks_that_clash_are_both_named():
    first, second = days(MONDAY, 2)
    result = run(MONDAY, 2, [shift("d"), night()], [ward("w", ["d", "n"])], [person("a", ["d", "n"])],
                 locked_assignments=[_lock("a", first, "n"), _lock("a", second, "d")])
    assert result.status == "infeasible"
    assert {(c.rule, str(c.date)) for c in result.conflicts} == {("locked_assignment", first), ("locked_assignment", second)}
    assert "In conflict: " in result.message


def test_an_unreachable_hard_minimum_names_its_slot():
    # Alice could take either ward, but not both.
    result = run(MONDAY, 1, [shift("d")], [ward("w1", ["d"]), ward("w2", ["d"])], [person("a", ["d"])], {"min_staffing_mode": "hard"})
    assert result.status == "infeasible"
    assert len(result.conflicts) == 1 and result.conflicts[0].workstation_id in ("w1", "w2")


def test_a_hard_pairing_rule_in_conflict_with_a_lock():
    rules = [{"id": "r", "kind": "apart", "employee_id": "a", "partner_id": "b"}]
    result = run(MONDAY, 1, [shift("d")], [ward("w", ["d"])], [person("a", ["d"]), person("b", ["d"])],
                 pairing_rules=rules, locked_assignments=[_lock("a", MONDAY, "d"), _lock("b", MONDAY, "d")])
    assert "pairing" in {c.rule for c in result.conflicts} or len(result.conflicts) >= 2
