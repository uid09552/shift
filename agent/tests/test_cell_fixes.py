"""A finding names every employee-day it is about, and a flagged day comes with
checked options: someone who may legally take it, or leaving it empty."""

from datetime import date

from shift_agent.agent.repair import cell_fixes
from shift_agent.agent.validation import validate

from test_replacement import _emp, _rules
from test_skill_mix import _finding, _result


def _cells(finding):
    return {(c["employee_id"], c["date"]) for c in finding["cells"]}


def test_a_week_over_the_limit_flags_the_days_worked_in_it():
    rules = _rules([_emp("anna")], max_working_days_per_week=3, max_consecutive_days=0)
    days = ["2026-09-07", "2026-09-08", "2026-09-12", "2026-09-13"]
    report = validate(rules, _result({"anna": [(d, "early") for d in days]}))
    assert _cells(_finding(report, "max_weekly_days")) == {("anna", d) for d in days}


def test_a_short_rest_flags_both_days():
    rules = _rules([_emp("anna")], min_rest_hours=11, max_consecutive_days=0)
    report = validate(rules, _result({"anna": [("2026-09-07", "late"), ("2026-09-08", "early")]}))
    assert _cells(_finding(report, "min_rest")) == {("anna", "2026-09-07"), ("anna", "2026-09-08")}


def test_cells_are_not_cut_to_the_examples():
    rules = _rules([_emp("anna")], max_consecutive_days=0)
    rules["employees"][0]["unavailability"] = [f"2026-09-{d:02d}" for d in range(1, 9)]
    report = validate(rules, _result({"anna": [(f"2026-09-{d:02d}", "early") for d in range(1, 9)]}))
    finding = _finding(report, "employee_unavailable")
    assert len(finding["examples"]) == 5 and len(finding["cells"]) == 8


def test_a_rule_about_a_slot_has_no_cells():
    rules = _rules([_emp("anna")], max_consecutive_days=0)
    report = validate(rules, _result({"anna": []}))
    assert all("cells" not in f for f in report["findings"])


def _plan_with_unavailable_anna():
    rules = _rules([_emp("anna", unavailability=["2026-09-07"]), _emp("ben"), _emp("cleo", skills=[])],
                   max_consecutive_days=0)
    return rules, _result({"anna": [("2026-09-07", "early")], "ben": [("2026-09-08", "early")]})


def test_a_flagged_day_offers_a_colleague_who_may_take_it_and_leaving_it_empty():
    rules, result = _plan_with_unavailable_anna()
    fixes = cell_fixes(rules, result, "anna", date(2026, 9, 7))
    kinds = [f["kind"] for f in fixes]
    assert kinds[0] == "move" and kinds[-1] == "leave_empty"
    move = fixes[0]
    assert move["employee_id"] == "ben" and move["employee_name"] == "Ben"
    assert move["edits"] == [
        {"employee_id": "anna", "date": "2026-09-07", "status": "unassigned", "shift_id": None, "workstation_id": None},
        {"employee_id": "ben", "date": "2026-09-07", "status": "assigned", "shift_id": "early", "workstation_id": "ward"},
    ]


def test_someone_who_may_not_work_it_is_never_offered():
    rules, result = _plan_with_unavailable_anna()
    names = [f.get("employee_id") for f in cell_fixes(rules, result, "anna", date(2026, 9, 7))]
    assert "cleo" not in names  # lacks the ward's skill


def test_a_day_nobody_is_planned_on_has_no_fixes():
    rules, result = _plan_with_unavailable_anna()
    assert cell_fixes(rules, result, "ben", date(2026, 9, 20)) == []


def test_the_endpoint_answers_with_fixes_and_refuses_bad_input(monkeypatch):
    from types import SimpleNamespace

    from shift_agent.agent import server, validation as validation_module

    rules, result = _plan_with_unavailable_anna()
    monkeypatch.setattr(server, "verify_keycloak_token", lambda token: {"sub": "tester"})
    monkeypatch.setattr(server, "_get_or_create_graph", lambda: SimpleNamespace(mcp_client=SimpleNamespace(call_sync=None)))
    monkeypatch.setattr(validation_module, "collect", lambda call, result_id: (rules, result, {}))
    client = server.create_app().test_client()
    headers = {"Authorization": "Bearer t"}

    answer = client.post("/api/v1/plan/cell-fixes", headers=headers,
                         json={"result_id": "r1", "employee_id": "anna", "date": "2026-09-07"})
    assert answer.status_code == 200
    kinds = [f["kind"] for f in answer.get_json()["fixes"]]
    assert kinds[0] == "move" and kinds[-1] == "leave_empty"

    bad = client.post("/api/v1/plan/cell-fixes", headers=headers,
                      json={"result_id": "r1", "employee_id": "anna", "date": "07.09."})
    assert bad.status_code == 400
    assert client.post("/api/v1/plan/cell-fixes", headers=headers, json={"result_id": "r1"}).status_code == 400
    assert client.post("/api/v1/plan/cell-fixes", json={}).status_code == 401
