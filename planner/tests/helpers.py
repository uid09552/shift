"""Small builders for tests that go through the validated input, as production does."""

from datetime import date, timedelta

from shift_planner.models import SchedulingInput
from shift_planner.optimizer import solve

ALL = [str(i) for i in range(7)]
MONDAY = "2026-09-07"


def shift(sid, start="08:00", end="16:00", minimum=0, maximum=None, night=False, weekdays=ALL, **extra):
    return {
        "id": sid, "name": sid, "is_night_shift": night, **extra,
        "weekday_times": [
            {"weekday": wd, "start_time": start, "end_time": end, "min_employees": minimum, "max_employees": maximum}
            for wd in weekdays
        ],
    }


def night(sid="n", **extra):
    return shift(sid, "22:00", "06:00", night=True, **extra)


def ward(wid, shifts, minimum=1, skills=("c",), **extra):
    return {
        "id": wid, "name": wid, "required_skills": list(skills), "priority": "medium",
        "operating_shifts": list(shifts), "min_employees": minimum, **extra,
    }


def person(eid, shifts, skills=("c",), **extra):
    return {"id": eid, "name": eid, "skills": list(skills), "available_shifts": list(shifts), **extra}


def days(first, count):
    return [str(date.fromisoformat(first) + timedelta(days=i)) for i in range(count)]


def payload(first, count, shifts, wards, people, constraints=None, **extra):
    return SchedulingInput(
        planning_period={"start_date": first, "end_date": days(first, count)[-1]},
        shifts=shifts, workstations=wards, employees=people,
        constraints={"solver_time_limit_seconds": 6, "solver_num_workers": 4, **(constraints or {})}, **extra,
    ).model_dump()


def run(*args, control=None, **kwargs):
    return solve(payload(*args, **kwargs), control)


def cells(result):
    """{(employee, 'YYYY-MM-DD'): shift id}"""
    return {
        (p.employee_id, e.date): e.shift_id
        for p in result.employee_plans for e in p.daily_plan if e.status == "assigned"
    }


def count(result, eid, sid=None):
    return sum(1 for (e, _d), s in cells(result).items() if e == eid and sid in (None, s))


def worked(result, eid):
    return sorted(d for (e, d) in cells(result) if e == eid)
