"""
Shift Agent configuration, sourced from environment variables (see .env.example).
"""

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

load_dotenv()

# shift_agent/config.py -> shift_agent -> agent -> backend/docs/knowledge.
# In deploy/Dockerfile.agent the same two levels up land on the image root,
# where the bundle is copied to /docs/knowledge (same trick as the OpenAPI
# spec in shift_agent/mcp/server.py).
_DEFAULT_KNOWLEDGE_PATH = Path(__file__).resolve().parents[2] / "docs" / "knowledge"


@dataclass(frozen=True)
class Settings:
    # ------------------------------------------------------------------
    # LLM provider
    # ------------------------------------------------------------------
    # One of: "ollama" (local), "ollama-com" (ollama.com cloud), "openai"
    llm_provider: str = os.environ.get("SHIFT_AGENT_LLM_PROVIDER", "ollama")

    # Model name — provider-specific:
    #   ollama:     e.g. "llama3.2", "qwen2.5", "mistral"
    #   ollama-com: e.g. "gpt-oss:20b", "gpt-oss:120b", "kimi-k2.6"
    #   openai:     e.g. "gpt-4o", "gpt-4o-mini"
    model: str = os.environ.get("SHIFT_AGENT_MODEL", "llama3.2")

    max_tokens: int = int(os.environ.get("SHIFT_AGENT_MAX_TOKENS", "4096"))
    temperature: float = float(os.environ.get("SHIFT_AGENT_TEMPERATURE", "0.1"))

    # The model's context window, in tokens. Everything sent in one call counts
    # against it: system prompt, tool definitions, the conversation so far and
    # every tool result in it. When the conversation outgrows what is left
    # after reserving `max_tokens` for the reply, the oldest turns are dropped
    # before the call — see agent/graph.py's _fit_to_context.
    max_context_tokens: int = int(
        os.environ.get("SHIFT_AGENT_MAX_CONTEXT_TOKENS", "131072")
    )

    # IANA timezone the agent reports "today" in (currentDateTime, agent/clock.py) —
    # the ward's timezone, which is not necessarily the server's. Empty = the
    # host's local time.
    timezone: str = os.environ.get("SHIFT_AGENT_TIMEZONE", "")

    # ------------------------------------------------------------------
    # Ollama-specific
    # ------------------------------------------------------------------
    # Local Ollama server URL (used when llm_provider == "ollama")
    ollama_base_url: str = os.environ.get("OLLAMA_BASE_URL", "http://localhost:11434")

    # ollama.com cloud API key (used when llm_provider == "ollama-com")
    ollama_com_api_key: str | None = os.environ.get("OLLAMA_COM_API_KEY") or None
    # ollama.com API base URL (defaults to https://api.ollama.com)
    ollama_com_base_url: str = os.environ.get(
        "OLLAMA_COM_BASE_URL", "https://api.ollama.com"
    )

    # ------------------------------------------------------------------
    # OpenAI fallback (used when llm_provider == "openai")
    # ------------------------------------------------------------------
    # langchain-openai reads OPENAI_API_KEY from the environment automatically
    openai_api_key: str | None = os.environ.get("OPENAI_API_KEY") or None

    # ------------------------------------------------------------------
    # Backend API
    # ------------------------------------------------------------------
    backend_api_url: str = os.environ.get("BACKEND_API_URL", "http://localhost/api/v1")
    # Forwarded as x-access-token on every backend call. Unset when the backend
    # runs with --dev-mode. See README "Multi-tenant auth" for the production story.
    backend_access_token: str | None = os.environ.get("BACKEND_ACCESS_TOKEN") or None

    # ------------------------------------------------------------------
    # Optimizer (the CP-SAT service — planner/shift_planner/server.py)
    # ------------------------------------------------------------------
    # Base URL of the optimizer's REST API, behind the MCP server's
    # `optimizeSchedule` tool. This is the one backend service the MCP server
    # talks to directly rather than through the Rust API: the API's own
    # /planner/plan is asynchronous (NATS, poll for a result id), which a tool
    # call cannot wait on. In deploy/docker-compose.yml that's the
    # "planner-api" service; locally, http://localhost:8888.
    optimizer_url: str = os.environ.get("OPTIMIZER_URL", "http://planner-api:8888")
    # A solve is bounded by the solver's own time limit (default 120s), so this
    # has to leave room for it plus the model build on either side.
    optimizer_timeout_seconds: float = float(
        os.environ.get("OPTIMIZER_TIMEOUT_SECONDS", "300")
    )

    # ------------------------------------------------------------------
    # Keycloak / auth (for the chat REST API — server.py)
    # ------------------------------------------------------------------
    keycloak_realm_url: str = os.environ.get(
        "KEYCLOAK_REALM_URL", "http://localhost/auth/realms/shift"
    )
    # Where the chat API (server.py) gets the keys to verify the incoming
    # token; derived from the realm URL when unset.
    keycloak_jwks_url: str | None = os.environ.get("KEYCLOAK_JWKS_URL") or None

    # The `iss` of accepted tokens (the realm's public URL — not the internal
    # one the keys are fetched from) and the clients (`azp`) they may be issued
    # to, comma-separated. Unset = that check is off in the chat API.
    keycloak_issuer: str | None = os.environ.get("KEYCLOAK_ISSUER") or None
    keycloak_allowed_clients: tuple[str, ...] = tuple(
        c.strip() for c in os.environ.get("KEYCLOAK_ALLOWED_CLIENTS", "").split(",") if c.strip()
    )

    # Calls one user may make per minute to the endpoints that use the language
    # model or the solver (chat, chat upload, plan check, plan fix); 0 = no limit.
    model_calls_per_minute: int = int(os.environ.get("SHIFT_AGENT_CALLS_PER_MINUTE", "20"))

    # Development only: the chat API and the MCP server accept calls without a
    # token. Never inferred from what else is or is not configured or reachable.
    auth_disabled: bool = os.environ.get("SHIFT_AUTH_DISABLED", "").lower() == "true"

    # mcp_server.py's own incoming-client auth (MultiAuth: OIDCProxy + JWTVerifier).
    mcp_base_url: str = os.environ.get("MCP_BASE_URL", "http://localhost:8900")
    mcp_oauth_client_id: str | None = os.environ.get("MCP_OAUTH_CLIENT_ID") or None
    mcp_oauth_client_secret: str | None = os.environ.get("MCP_OAUTH_CLIENT_SECRET") or None

    # ------------------------------------------------------------------
    # MCP server the chat agent talks to (mcp_client.py)
    # ------------------------------------------------------------------
    # Streamable-HTTP endpoint of the MCP server. In deploy/docker-compose.yml
    # that's the "mcp" service; locally, http://localhost:8900/mcp.
    mcp_server_url: str = os.environ.get("MCP_SERVER_URL", "http://mcp:8900/mcp")
    mcp_timeout_seconds: float = float(os.environ.get("MCP_TIMEOUT_SECONDS", "30"))
    # The timeout for tools that run a solve rather than a query — see
    # client.py's LONG_RUNNING_TOOLS. Thirty seconds is right for a database
    # read and far too short for CP-SAT, which is bounded by its own
    # solver_time_limit_seconds (default 120).
    mcp_long_timeout_seconds: float = float(
        os.environ.get("MCP_LONG_TIMEOUT_SECONDS", "300")
    )
    # Optional comma-separated allowlist of MCP tool names to bind to the LLM.
    # Unset = bind everything the server exposes — which for the OpenAPI-generated
    # server is the entire backend API, more than a small local model can handle.
    mcp_tools: tuple[str, ...] = tuple(
        name.strip() for name in os.environ.get("MCP_TOOLS", "").split(",") if name.strip()
    )

    # ------------------------------------------------------------------
    # Knowledge base (the agent's own tools — agent/knowledge.py)
    # ------------------------------------------------------------------
    # Root of the Open Knowledge Format bundle the agent answers product,
    # architecture and how-to questions from. Overridable at startup with
    # `shift-agent chat|api --knowledge-path`. A path that doesn't exist just
    # disables the knowledge tools; everything else still works.
    knowledge_path: str = os.environ.get(
        "SHIFT_AGENT_KNOWLEDGE_PATH", str(_DEFAULT_KNOWLEDGE_PATH)
    )


settings = Settings()
