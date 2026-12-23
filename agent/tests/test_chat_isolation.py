"""A conversation, and what was uploaded to it, belongs to the user who started
it: the session id a client sends only tells apart that user's own chats."""

import io

import pytest
from langchain_core.messages import AIMessage
from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import START, MessagesState, StateGraph

from shift_agent.agent import roster, server

USERS = {
    "anna-a": {"sub": "anna", "tenant": ["hospital-a"]},
    "ben-a": {"sub": "ben", "tenant": ["hospital-a"]},
    "anna-b": {"sub": "anna", "tenant": ["hospital-b"]},
    "nobody": {"tenant": ["hospital-a"]},
}


@pytest.fixture
def client(monkeypatch):
    """The real app and checkpointer; the model answers with all it was shown."""

    def model(state):
        return {"messages": [AIMessage(" | ".join(m.content for m in state["messages"] if m.type == "human"))]}

    graph = StateGraph(MessagesState)
    graph.add_node("agent", model)
    graph.add_edge(START, "agent")
    compiled = graph.compile(checkpointer=MemorySaver())
    monkeypatch.setattr(server, "_get_or_create_graph", lambda: compiled)
    monkeypatch.setattr(server, "verify_keycloak_token", USERS.get)
    monkeypatch.setattr(roster, "store", roster.UploadStore())
    return server.create_app().test_client()


def _say(client, user, message, **body):
    response = client.post("/api/v1/chat", json={"message": message, **body}, headers={"X-Access-Token": user})
    return response.status_code, response.get_json()


def test_the_same_session_id_is_a_different_conversation_for_each_user(client):
    _say(client, "anna-a", "secret", session_id="s1")
    assert _say(client, "anna-a", "more", session_id="s1")[1]["reply"] == "secret | more"
    assert _say(client, "ben-a", "hello", session_id="s1")[1]["reply"] == "hello"
    assert _say(client, "anna-b", "hello", session_id="s1")[1]["reply"] == "hello"


def test_without_a_session_id_a_new_conversation_starts(client):
    _, first = _say(client, "anna-a", "secret")
    _, second = _say(client, "anna-a", "hello")
    assert first["session_id"] != second["session_id"]
    assert second["reply"] == "hello"
    assert _say(client, "anna-a", "more", session_id=first["session_id"])[1]["reply"] == "secret | more"


@pytest.mark.parametrize("session_id", [7, ["s1"], "x" * 129])
def test_an_unusable_session_id_is_refused(client, session_id):
    assert _say(client, "anna-a", "hello", session_id=session_id)[0] == 400


def test_a_token_that_names_no_user_is_refused(client):
    assert _say(client, "nobody", "hello")[0] == 401


def test_an_upload_is_only_handed_to_its_own_conversation(client):
    response = client.post(
        "/api/v1/chat/upload",
        data={"file": (io.BytesIO(b"Name,2026-09-07\nAnna,F\n"), "roster.csv"), "session_id": "s1"},
        headers={"X-Access-Token": "anna-a"},
    )
    upload_id = response.get_json()["upload"]["upload_id"]
    own = server._conversation_id(USERS["anna-a"], "s1")
    assert roster.store.get(upload_id, own) is not None
    assert roster.store.get(upload_id, server._conversation_id(USERS["ben-a"], "s1")) is None
    assert roster.store.get(upload_id, None) is None
