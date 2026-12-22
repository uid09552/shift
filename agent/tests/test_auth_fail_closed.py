"""Sign-in is only ever off when somebody switched it off."""

from dataclasses import replace

import httpx

from shift_agent.agent import auth
from shift_agent.config import settings
from shift_agent.mcp import server as mcp_server


def _configure(monkeypatch, **changes):
    changed = replace(settings, **changes)
    monkeypatch.setattr(auth, "settings", changed)
    monkeypatch.setattr(mcp_server, "settings", changed)


def _unreachable(*_args, **_kwargs):
    raise httpx.ConnectError("Keycloak is down")


def test_the_default_realm_url_does_not_let_anyone_in(monkeypatch):
    _configure(
        monkeypatch,
        auth_disabled=False,
        keycloak_jwks_url=None,
        keycloak_realm_url="http://localhost/auth/realms/shift",
    )

    assert auth.verify_keycloak_token("not-a-token") is None


def test_the_mcp_server_checks_tokens_while_keycloak_is_down(monkeypatch):
    monkeypatch.setattr(httpx, "get", _unreachable)

    for client_id, client_secret in ((None, None), ("shift-gateway", "secret")):
        _configure(
            monkeypatch,
            auth_disabled=False,
            mcp_oauth_client_id=client_id,
            mcp_oauth_client_secret=client_secret,
        )
        assert mcp_server._build_auth() is not None


def test_the_switch_turns_both_off(monkeypatch):
    _configure(monkeypatch, auth_disabled=True)

    assert auth.verify_keycloak_token("")["sub"] == "anonymous"
    assert mcp_server._build_auth() is None
