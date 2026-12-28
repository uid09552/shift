"""Why one employee-day of a proposal looks the way it does (explain.py)."""

import copy
import json
import re
from datetime import date
from pathlib import Path
from types import SimpleNamespace

import pytest

from shift_agent.agent import server, validation as validation_module
from shift_agent.agent.explain import REASON_CODES, explain_day
from shift_agent.agent.repair import RepairError
from tests.test_replacement import _emp, _rules
from tests.test_skill_mix import _result

DAY = date(2026, 9, 9)  # a Wednesday
ISO = DAY.isoformat()


def _explain(rules, cells, who="anna", day=DAY):
    return explain_day(rules, _result(cells), who, day)


def _codes(reasons):
    return [r["code"] for r in reasons]


def _wish(shift):
    return [{"date": ISO, "shift_id": shift}]


def test_why_someone_works_here():
    anna = _emp("anna", wishes=_wish("early"), fixed_shifts=[{"date": ISO, "shift_id": "early"}],
                home_workstation_id="ward")
    rules = _rules([anna, _emp("ben")])
    rules["published_roster"] = [{"employee_id": "anna", "date": ISO, "shift_id": "early", "workstation_id": "ward"}]
    answer = _explain(rules, {"anna": [(ISO, "early")], "ben": []})["assignment"]
    assert _codes(answer["reasons"]) == ["fixed", "published", "wished", "needed_workstation", "home_workstation"]
    assert answer["qualification"] == "exact"
    assert answer["breaks"] == []
    assert answer["colleagues"] == {"could": 1, "names": ["Ben"], "busy": 0, "ruled_out": 0}


def test_only_those_who_could_are_named():
    rules = _rules([_emp("anna"), _emp("ben"), _emp("cleo", skills=[]), _emp("dora"), _emp("emil")])
    cells = {"anna": [(ISO, "early")], "ben": [(ISO, "late")], "cleo": [], "dora": []}
    answer = _explain(rules, cells)["assignment"]
    # emil is not part of this run
    assert answer["colleagues"] == {"could": 1, "names": ["Dora"], "busy": 1, "ruled_out": 1}


@pytest.mark.parametrize("extra", [
    {"preferred_days_off": ["2"]},
    {"preferred_off": [{"date": ISO, "shift_id": None}]},
])
def test_a_preferably_free_day_is_named(extra):
    rules = _rules([_emp("anna", **extra)])
    assert _explain(rules, {"anna": [(ISO, "early")]})["assignment"]["against"] == ["preferred_off"]


def test_a_fulfilled_wish():
    rules = _rules([_emp("anna", wishes=_wish("early"))])
    assert _explain(rules, {"anna": [(ISO, "early")]})["wishes"][0]["outcome"] == "fulfilled"


@pytest.mark.parametrize("extra, shift, code", [
    ({"unavailability": [ISO]}, "early", "employee_unavailable"),
    ({"available_shifts": ["late"]}, "early", "shift_not_available"),
    ({"skills": []}, "early", "missing_skills"),
    ({}, "gone", "unknown_shift"),
])
def test_a_wish_the_rules_never_allow(extra, shift, code):
    rules = _rules([_emp("anna", wishes=_wish(shift), **extra)])
    wish = _explain(rules, {"anna": []})["wishes"][0]
    assert (wish["outcome"], _codes(wish["reasons"])) == ("impossible", [code])


def test_a_wish_blocked_by_the_rest_of_the_plan():
    rules = _rules([_emp("anna", wishes=_wish("early"))])
    wish = _explain(rules, {"anna": [("2026-09-08", "late")]})["wishes"][0]
    assert wish["outcome"] == "blocked"
    assert wish["reasons"] == [{"code": "rest_before", "params": {"hours": 8.0}, "workstation": None}]


def test_a_wish_nothing_forbids():
    rules = _rules([_emp("anna", wishes=_wish("early"))], wish_weight=0)
    nobody = _explain(rules, {"anna": []})["wishes"][0]
    assert (nobody["outcome"], _codes(nobody["reasons"])) == ("outweighed", ["wishes_off"])
    elsewhere = _explain(rules, {"anna": [(ISO, "late")]})["wishes"][0]
    assert _codes(elsewhere["reasons"]) == ["wishes_off", "needed_elsewhere"]


def test_reasons_station_by_station():
    rules = _rules([_emp("anna", wishes=_wish("early"))])
    rules["workstations"] = [
        {"id": "icu", "name": "ICU", "required_skills": ["icu"], "operating_shifts": ["early"]},
        {"id": "er", "name": "ER", "required_skills": ["er"], "operating_shifts": ["early"]},
    ]
    wish = _explain(rules, {"anna": []})["wishes"][0]
    assert wish["outcome"] == "impossible"
    assert [r["workstation"] for r in wish["reasons"]] == ["ICU", "ER"]


@pytest.mark.parametrize("extra", [{"date_of_birth": "2010-01-01"}, {"maternity_protection": True}])
def test_a_protected_group_is_never_given_away(extra):
    anna = _emp("anna", wishes=_wish("night"), **extra)
    rules = _rules([anna], labor_law_profile="arbzg_de")
    answer = _explain(rules, {"anna": []})
    assert _codes(answer["wishes"][0]["reasons"]) == ["labor_law"]
    assert answer["wishes"][0]["reasons"][0]["params"] == {}
    text = json.dumps(answer).lower()
    for word in ("muschg", "jarbschg", "protect", "matern", "minor", "statute"):
        assert word not in text


def test_the_plan_is_left_alone():
    rules = _rules([_emp("anna", wishes=_wish("late"))])
    result = _result({"anna": [(ISO, "early")]})
    before = copy.deepcopy(result)
    explain_day(rules, result, "anna", DAY)
    assert result == before


def test_unknown_person_or_day():
    rules = _rules([_emp("anna")])
    with pytest.raises(RepairError):
        _explain(rules, {"anna": []}, who="zoe")
    with pytest.raises(RepairError):
        _explain(rules, {"anna": []}, day=date(2026, 10, 1))


def test_the_endpoint(monkeypatch):
    rules = _rules([_emp("anna")])
    result = _result({"anna": [(ISO, "early")]})
    monkeypatch.setattr(server, "verify_keycloak_token", lambda token: {"sub": "tester"})
    monkeypatch.setattr(server, "_get_or_create_graph", lambda: SimpleNamespace(mcp_client=SimpleNamespace(call_sync=None)))
    monkeypatch.setattr(validation_module, "collect", lambda call, result_id: (rules, result, {}))
    client = server.create_app().test_client()
    headers = {"Authorization": "Bearer t"}
    body = {"result_id": "r1", "employee_id": "anna", "date": ISO}

    answer = client.post("/api/v1/plan/explain", headers=headers, json=body)
    assert answer.status_code == 200
    assert answer.get_json()["assignment"]["shift_id"] == "early"
    assert client.post("/api/v1/plan/explain", headers=headers, json={**body, "date": "9.9."}).status_code == 400
    assert client.post("/api/v1/plan/explain", headers=headers, json={"result_id": "r1"}).status_code == 400
    assert client.post("/api/v1/plan/explain", json=body).status_code == 401
    assert client.post("/api/v1/plan/explain", headers=headers, json={**body, "employee_id": "zoe"}).status_code == 404

    def refused(call, result_id):
        raise validation_module.ValidationError("The plan could not be read.")

    monkeypatch.setattr(validation_module, "collect", refused)
    assert client.post("/api/v1/plan/explain", headers=headers, json=body).status_code == 404


def test_every_reason_has_a_sentence_in_both_languages():
    i18n = Path(__file__).parents[2] / "ui/src/app/shared/i18n"
    if not i18n.is_dir():
        pytest.skip("no ui/ in this checkout")
    for name in ("en.ts", "de.ts"):
        keys = set(re.findall(r"'scheduler\.explain\.reason\.(\w+)'", (i18n / name).read_text()))
        assert REASON_CODES - keys == set(), name


def test_a_wish_for_a_closed_station():
    rules = _rules([_emp("anna", wishes=_wish("early"))])
    rules["workstations"][0]["unavailability"] = [{"from_date": ISO, "to_date": ISO}]
    wish = _explain(rules, {"anna": []})["wishes"][0]
    assert wish["outcome"] == "impossible"
    assert wish["reasons"] == [{"code": "workstation_unavailable", "params": {"station": "Ward"}, "workstation": None}]
