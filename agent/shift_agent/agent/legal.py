"""Labor-law rule sets (`constraints.labor_law_profile`).

One profile today, `arbzg_de`: the German Arbeitszeitgesetz for everyone, the
Jugendarbeitsschutzgesetz for employees under 18 and the Mutterschutzgesetz for
employees with maternity protection. `none` applies no legal rule at all — the
tenant's own settings are all there is.

This module is plain Python on purpose: the solver (``optimizer.py``) holds the
rules as hard constraints and the agent's plan check
(``agent/shift_agent/agent/legal.py``, an identical copy — the agent ships
without the planner package) reports breaches of them. A test in
``planner/tests/test_legal.py`` fails when the two copies drift apart.

What is modelled is a subset of the law, and not legal advice:

- ArbZG §3   at most 10 h a working day; on average at most 48 h a week over
             the reference period (`labor_law_averaging_weeks`, 24)
- ArbZG §4   30 min break above 6 h, 45 min above 9 h (checked against the
             shift's `break_minutes`)
- ArbZG §5   11 h rest between two shifts
- JArbSchG   under 18: 8 h a day, 40 h and 5 days a week, 12 h rest, no work
             20:00–06:00, no Sundays or public holidays
- MuSchG     maternity protection: 8.5 h a day, 90 h a double week, no work
             20:00–06:00, no Sundays or public holidays
- ArbZG §7   on-site standby (Bereitschaftsdienst, duty type `standby`) is
             working time, but a collective agreement may extend the day to
             24 h for it — modelled as that extension. Protected groups keep
             their own day limit.
- ArbZG §11  work on a Sunday or public holiday: at least
             `min_free_sundays_per_year` (15) Sundays a year stay free, and a
             replacement rest day (a free Monday–Saturday that is no holiday)
             follows within two weeks of a worked Sunday, eight weeks of a
             worked weekday holiday. A shift counts for the day it starts on.
- ArbZG §2   on-call from home (Rufbereitschaft, duty type `on_call`) is rest
             time: only the time actually called in counts as work, and it
             neither needs nor breaks the rest between two shifts.

Hours are net: a shift's span minus its `break_minutes`.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, timedelta

PROFILES = ("none", "arbzg_de")

# Statutes cited in plan-check findings.
ARBZG_DAY = "ArbZG §3"
ARBZG_AVERAGE = "ArbZG §3"
ARBZG_BREAK = "ArbZG §4"
ARBZG_REST = "ArbZG §5"
JARBSCHG_HOURS = "JArbSchG §8"
JARBSCHG_REST = "JArbSchG §13"
JARBSCHG_NIGHT = "JArbSchG §14"
JARBSCHG_WEEK = "JArbSchG §15"
JARBSCHG_SUNDAY = "JArbSchG §17, §18"
MUSCHG_HOURS = "MuSchG §4"
MUSCHG_NIGHT = "MuSchG §5"
MUSCHG_SUNDAY = "MuSchG §6"
ARBZG_STANDBY = "ArbZG §7"
ARBZG_SUNDAY = "ArbZG §11"

MIN_FREE_SUNDAYS = 15
# Days after the worked day within which its replacement rest day has to fall:
# the two and eight weeks of ArbZG §11 (3) include the worked day itself.
SUNDAY_REST_WITHIN = 13
HOLIDAY_REST_WITHIN = 55

# A shift's duty type (`shifts[].duty_type`): regular work, on-site standby
# (Bereitschaftsdienst) or on-call from home (Rufbereitschaft).
DUTY_TYPES = ("regular", "standby", "on_call")
# The day a collective agreement may allow for on-site standby (ArbZG §7).
STANDBY_MAX_DAY_HOURS = 24.0

# The window protected groups may not work in: 20:00 to 06:00.
_PROTECTED_NIGHT_START = 20 * 60
_PROTECTED_NIGHT_END = 6 * 60


@dataclass(frozen=True)
class LegalRules:
    """What a profile demands of everyone."""

    profile: str
    max_day_hours: float = 10.0
    average_week_hours: float = 48.0
    averaging_weeks: int = 24
    min_rest_hours: float = 11.0
    # (gross hours above which, break minutes required), longest first.
    break_tiers: tuple = ((9.0, 45), (6.0, 30))


@dataclass(frozen=True)
class PersonRules:
    """What applies to one employee on one day: the general rules, tightened
    for a protected group. `group` is "minor", "maternity" or None — never
    shown to anyone as a reason (see `group_label`)."""

    max_day_hours: float
    min_rest_hours: float
    no_protected_night: bool = False
    no_sunday_or_holiday: bool = False
    max_week_hours: float | None = None
    max_week_days: int | None = None
    max_double_week_hours: float | None = None
    group: str | None = None

    @property
    def day_statute(self) -> str:
        return {"minor": JARBSCHG_HOURS, "maternity": MUSCHG_HOURS}.get(self.group or "", ARBZG_DAY)

    @property
    def rest_statute(self) -> str:
        return JARBSCHG_REST if self.group == "minor" else ARBZG_REST

    @property
    def night_statute(self) -> str:
        return MUSCHG_NIGHT if self.group == "maternity" else JARBSCHG_NIGHT

    @property
    def sunday_statute(self) -> str:
        return MUSCHG_SUNDAY if self.group == "maternity" else JARBSCHG_SUNDAY


def rules_for(profile: str | None, averaging_weeks: int | None = None) -> LegalRules | None:
    """The rule set of a profile, or None for `none` (and anything unknown)."""
    if profile != "arbzg_de":
        return None
    return LegalRules(profile=profile, averaging_weeks=int(averaging_weeks or 24))


def _as_date(value) -> date | None:
    if value is None or value == "":
        return None
    if isinstance(value, date):
        return value
    return datetime.strptime(str(value)[:10], "%Y-%m-%d").date()


def is_minor(date_of_birth, day: date) -> bool:
    """Under 18 on `day` — the birthday itself is the first adult day."""
    born = _as_date(date_of_birth)
    if born is None:
        return False
    try:
        adult = born.replace(year=born.year + 18)
    except ValueError:  # born on 29 February
        adult = born.replace(year=born.year + 18, day=28) + timedelta(days=1)
    return day < adult


def person_rules(rules: LegalRules, employee: dict, day: date) -> PersonRules:
    """The rules for `employee` on `day`. A minor with maternity protection
    gets the stricter value of each."""
    minor = is_minor(employee.get("date_of_birth"), day)
    maternity = bool(employee.get("maternity_protection"))
    if not minor and not maternity:
        return PersonRules(max_day_hours=rules.max_day_hours, min_rest_hours=rules.min_rest_hours)
    day_hours = rules.max_day_hours
    if maternity:
        day_hours = min(day_hours, 8.5)
    if minor:
        day_hours = min(day_hours, 8.0)
    return PersonRules(
        max_day_hours=day_hours,
        min_rest_hours=max(rules.min_rest_hours, 12.0 if minor else 0.0),
        no_protected_night=True,
        no_sunday_or_holiday=True,
        max_week_hours=40.0 if minor else None,
        max_week_days=5 if minor else None,
        max_double_week_hours=90.0 if maternity else None,
        group="minor" if minor else "maternity",
    )


def group_label(person: PersonRules) -> str:
    """How a protected-group rule is named to people: the law, never the
    reason it applies (age or pregnancy are nobody's business on a roster)."""
    return "protected-group rule"


def required_break_minutes(rules: LegalRules, gross_hours: float, break_minutes: int | None = 0) -> int:
    """Break the law asks for a shift of `gross_hours` (its span, incl. the break).

    ArbZG §4 ties the tiers to the working time, which does not include the
    break (§2 (1)) — so they apply to the hours left once the shift's own
    `break_minutes` is taken off. 07:00–16:30 with 30 minutes is 9 h of work and
    needs 30, not the 45 its 9.5 h span would suggest. Without `break_minutes`
    the span is taken as the working time."""
    working = net_hours(gross_hours, break_minutes)
    for above, minutes in rules.break_tiers:
        if working > above:
            return minutes
    return 0


def net_hours(gross_hours: float, break_minutes: int | None) -> float:
    return max(0.0, gross_hours - (break_minutes or 0) / 60.0)


def _minutes(value) -> int:
    if isinstance(value, str):
        h, m = value.split(":")[:2]
        return int(h) * 60 + int(m)
    return value.hour * 60 + value.minute


def touches_protected_night(start_time, end_time) -> bool:
    """Whether a shift running start→end (past midnight when end ≤ start)
    overlaps 20:00–06:00 on any day."""
    start = _minutes(start_time)
    end = _minutes(end_time)
    if end <= start:
        end += 24 * 60
    # Night windows that can meet a shift starting on day 0: the one ending
    # 06:00 that morning, the one from 20:00 that evening into day 1.
    for night_start, night_end in (
        (_PROTECTED_NIGHT_START - 24 * 60, _PROTECTED_NIGHT_END),
        (_PROTECTED_NIGHT_START, _PROTECTED_NIGHT_END + 24 * 60),
    ):
        if start < night_end and night_start < end:
            return True
    return False


def is_sunday_or_holiday(day: date, holidays=()) -> bool:
    return day.weekday() == 6 or day in holidays


def duty_type(shift: dict | None) -> str:
    """A shift's duty type; anything unknown is regular work."""
    value = (shift or {}).get("duty_type") or "regular"
    return value if value in DUTY_TYPES else "regular"


def counts_as_work(duty: str) -> bool:
    """Whether the scheduled span is working time. On-call from home is rest
    time until someone is called in."""
    return duty != "on_call"


def working_hours(duty: str, net: float, called_in_minutes: int | None = None) -> float:
    """The working time a duty counts with: its net hours, or — on call — only
    the minutes actually called in (0 while planning)."""
    if counts_as_work(duty):
        return net
    return max(0, called_in_minutes or 0) / 60.0


def day_limit(person: PersonRules, duty: str) -> tuple[float, str]:
    """(hours, statute) a duty may last that day. On-site standby gets the
    24 h of ArbZG §7 unless a protected group's own limit applies."""
    if duty == "standby" and person.group is None:
        return max(person.max_day_hours, STANDBY_MAX_DAY_HOURS), ARBZG_STANDBY
    return person.max_day_hours, person.day_statute


def needs_rest(duty: str) -> bool:
    """Whether the rest before and after this duty is checked. On-call time is
    rest time itself, so it neither needs nor breaks rest."""
    return duty != "on_call"


def sundays_in_year(year: int) -> int:
    first = date(year, 1, 1)
    first_sunday = first + timedelta(days=(6 - first.weekday()) % 7)
    return (date(year, 12, 31) - first_sunday).days // 7 + 1


def max_worked_sundays(year: int, min_free: int) -> int:
    """How many Sundays of `year` may be worked so that `min_free` stay free."""
    return max(0, sundays_in_year(year) - min_free)


def rest_day_deadline(day: date, holidays=()) -> date | None:
    """Last day for the replacement rest day owed for working `day`, or None
    when none is owed."""
    if day.weekday() == 6:
        return day + timedelta(days=SUNDAY_REST_WITHIN)
    if day in holidays:
        return day + timedelta(days=HOLIDAY_REST_WITHIN)
    return None


def is_rest_day_candidate(day: date, holidays=()) -> bool:
    """Whether a free `day` can be a replacement rest day: Monday to Saturday,
    and not a public holiday (that is free anyway)."""
    return day.weekday() != 6 and day not in holidays


def missing_rest_days(worked, first_deadline: date, last_deadline: date, holidays=()) -> list[date]:
    """The worked Sundays and holidays without a replacement rest day, of those
    whose deadline lies in first_deadline … last_deadline. `worked` holds every
    day known to be worked; each free day replaces one worked day, the one with
    the earliest deadline first."""
    worked = set(worked)
    owed = sorted(
        (day, deadline) for day in worked
        if (deadline := rest_day_deadline(day, holidays)) is not None and deadline <= last_deadline
    )
    missing = []
    waiting: list[tuple[date, date]] = []  # (deadline, worked day) still without a rest day
    today = owed[0][0] if owed else last_deadline
    while today <= last_deadline and (owed or waiting):
        for deadline, day in sorted(waiting):
            if deadline < today:
                waiting.remove((deadline, day))
                if deadline >= first_deadline:
                    missing.append(day)
        if waiting and today not in worked and is_rest_day_candidate(today, holidays):
            waiting.remove(min(waiting))
        while owed and owed[0][0] == today:
            day, deadline = owed.pop(0)
            waiting.append((deadline, day))
        if not waiting and owed:
            today = owed[0][0]
        else:
            today += timedelta(days=1)
    missing += [day for deadline, day in waiting if first_deadline <= deadline <= last_deadline]
    return sorted(missing)
