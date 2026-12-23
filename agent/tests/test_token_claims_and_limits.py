"""Who a token may come from, and how often one user may call the model."""

import asyncio
from dataclasses import replace
from types import SimpleNamespace

import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from shift_agent.agent import auth, server
from shift_agent.config import settings
from shift_agent.mcp import server as mcp_server

ISSUER = "https://shift.example/auth/realms/shift"
KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)


class _Keys:
    def get_signing_key_from_jwt(self, _token):
        return SimpleNamespace(key=KEY.public_key())


def _token(**claims):
    return jwt.encode({"sub": "u1", "exp": 4102444800, **claims}, KEY, algorithm="RS256")


def _configure(monkeypatch, **changes):
    changed = replace(settings, auth_disabled=False, **changes)
    monkeypatch.setattr(auth, "settings", changed)
    monkeypatch.setattr(server, "settings", changed)
    monkeypatch.setattr(auth, "_get_jwks_client", lambda: _Keys())


@pytest.mark.parametrize(
    "claims, accepted",
    [
        ({"iss": ISSUER, "azp": "shift-gateway"}, True),
        ({"iss": ISSUER, "azp": "another-client"}, False),
        ({"iss": ISSUER}, False),
        ({"iss": "https://elsewhere.example/realms/shift", "azp": "shift-gateway"}, False),
        ({"azp": "shift-gateway"}, False),
    ],
)
def test_only_the_configured_issuer_and_clients_are_taken(monkeypatch, claims, accepted):
    _configure(
        monkeypatch, keycloak_issuer=ISSUER, keycloak_allowed_clients=("shift-gateway",)
    )

    assert (auth.verify_keycloak_token(_token(**claims)) is not None) is accepted


def test_a_user_gets_their_calls_per_minute_and_no_more(monkeypatch):
    _configure(
        monkeypatch,
        keycloak_issuer=None,
        keycloak_allowed_clients=(),
        model_calls_per_minute=2,
    )
    server._recent_calls.clear()
    client = server.create_app().test_client()

    def chat(sub):
        headers = {"Authorization": f"Bearer {_token(sub=sub)}"}
        # No message: refused by the handler, after being counted.
        return client.post("/api/v1/chat", json={}, headers=headers)

    assert [chat("u1").status_code for _ in range(2)] == [400, 400]
    refused = chat("u1")
    assert refused.status_code == 429
    assert int(refused.headers["Retry-After"]) > 0
    assert chat("u2").status_code == 400


def _without_expiry(**claims):
    return jwt.encode({"sub": "u1", **claims}, KEY, algorithm="RS256")


def test_a_token_without_an_expiry_is_refused(monkeypatch):
    _configure(monkeypatch, keycloak_issuer=ISSUER, keycloak_allowed_clients=("shift-gateway",))
    claims = {"iss": ISSUER, "azp": "shift-gateway"}

    assert auth.verify_keycloak_token(_token(**claims)) is not None
    assert auth.verify_keycloak_token(_without_expiry(**claims)) is None


def test_the_tool_server_refuses_it_too(monkeypatch):
    monkeypatch.setattr(mcp_server, "settings", replace(settings, keycloak_allowed_clients=()))
    verifier = mcp_server._ClientCheckingVerifier(
        public_key=KEY.public_key().public_bytes(
            serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
        ).decode(),
        issuer=ISSUER,
    )

    assert asyncio.run(verifier.load_access_token(_token(iss=ISSUER))) is not None
    assert asyncio.run(verifier.load_access_token(_without_expiry(iss=ISSUER))) is None
