"""Steering a running solve: stopping it, telling others how far it is, and how
many CPU cores it may use.

CP-SAT calls a solution callback only when it finds a new — normally better —
plan. Anything that has to happen while the search finds *nothing* (a stall, a
planner pressing "Use current plan", a progress message) therefore needs a
clock of its own: :class:`SearchWatcher` runs one in a small thread."""

import logging
import math
import os
import threading
import time
from typing import Callable

from ortools.sat.python import cp_model

logger = logging.getLogger(__name__)

_TICK_SECONDS = 0.2
PROGRESS_INTERVAL_SECONDS = 2.0


class SolveControl:
    """Shared between whoever started a solve and the solve itself.

    `stop()` may be called from any thread: the solver ends its search and
    returns the best plan it has. `on_progress`, when given, receives a dict
    every PROGRESS_INTERVAL_SECONDS and at each phase change."""

    def __init__(self, on_progress: Callable[[dict], None] | None = None):
        self._stop = threading.Event()
        self._on_progress = on_progress
        self._started = time.perf_counter()
        self._last_sent = 0.0

    def stop(self) -> None:
        self._stop.set()

    @property
    def stopped(self) -> bool:
        return self._stop.is_set()

    def report(self, state: dict, force: bool = False) -> None:
        now = time.perf_counter()
        if self._on_progress is None or (not force and now - self._last_sent < PROGRESS_INTERVAL_SECONDS):
            return
        self._last_sent = now
        try:
            self._on_progress({**state, "elapsed_seconds": round(now - self._started, 1)})
        except Exception as e:  # progress is a courtesy: it never costs the plan
            logger.warning("Could not report progress: %s", e)


class SearchWatcher(cp_model.CpSolverSolutionCallback):
    """Ends one search when it has a plan and has not improved it for `stall`
    seconds (None = never), or when `control` asks for it. Use as a context
    manager around `solver.Solve(model, watcher)`."""

    def __init__(self, solver, phase: str, control: SolveControl, stall: float | None = None, seat_vars=()):
        super().__init__()
        self._solver = solver
        self._phase = phase
        self._control = control
        self._stall = stall
        self._seat_vars = list(seat_vars)
        self._best = None
        self._improved_at: float | None = None
        self._seats_short: int | None = None
        self._done = threading.Event()
        self._thread = threading.Thread(target=self._watch, name="solver-watch", daemon=True)
        self.stalled = False

    def on_solution_callback(self) -> None:
        value = self.ObjectiveValue()
        if self._best is None or value != self._best:
            self._best = value
            self._improved_at = time.perf_counter()
            if self._seat_vars:
                self._seats_short = sum(self.Value(v) for v in self._seat_vars)

    def __enter__(self):
        self._report(force=True)
        self._thread.start()
        return self

    def __exit__(self, *_exc) -> None:
        self._done.set()
        self._thread.join()

    def _report(self, force: bool = False) -> None:
        since = None if self._improved_at is None else round(time.perf_counter() - self._improved_at, 1)
        self._control.report({
            "phase": self._phase,
            "has_plan": self._improved_at is not None or self._phase != "coverage",
            "seats_short": self._seats_short,
            "seconds_since_improvement": since,
        }, force)

    def _watch(self) -> None:
        # Asked again every tick: a stop that arrives before the search has
        # really started is not remembered by the solver.
        while not self._done.wait(_TICK_SECONDS):
            improved = self._improved_at
            if self._stall is not None and improved is not None and time.perf_counter() - improved >= self._stall:
                self.stalled = True
            if self.stalled or self._control.stopped:
                self._solver.stop_search()
            self._report()


def _cgroup_cpus() -> float | None:
    """The container's CPU limit, or None without one (cgroup v2, then v1)."""
    try:
        with open("/sys/fs/cgroup/cpu.max", encoding="ascii") as f:
            quota, period = f.read().split()[:2]
        return None if quota == "max" else int(quota) / int(period)
    except (OSError, ValueError):
        pass
    try:
        with open("/sys/fs/cgroup/cpu/cpu.cfs_quota_us", encoding="ascii") as f:
            quota_us = int(f.read())
        with open("/sys/fs/cgroup/cpu/cpu.cfs_period_us", encoding="ascii") as f:
            period_us = int(f.read())
        return quota_us / period_us if quota_us > 0 else None
    except (OSError, ValueError):
        return None


def available_cpus() -> int:
    """CPUs this process may really use: its affinity, capped by the container's limit."""
    try:
        cpus = len(os.sched_getaffinity(0))
    except AttributeError:  # not on Linux
        cpus = os.cpu_count() or 1
    limit = _cgroup_cpus()
    if limit is not None:
        cpus = min(cpus, max(1, math.ceil(limit)))
    return max(1, cpus)


def worker_count(setting: int | None) -> int:
    """Solver workers to run: the setting, never more than the CPUs there are.
    0 (automatic) = one per CPU."""
    cpus = available_cpus()
    return min(setting, cpus) if setting and setting > 0 else cpus
