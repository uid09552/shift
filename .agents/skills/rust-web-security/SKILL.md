---
name: rust-web-security
description: Security review of Rust web services (Axum, Tower, Diesel, Tokio, reqwest) and of this project's multi-tenant setup (Keycloak roles, NATS, Python planner and agent). Use when reviewing or writing a handler, extractor, middleware, repository query, file import, token check or service-to-service call, or when asked for a security review, OWASP Top 10 or OWASP API Top 10 check of the backend. Complements the owasp-security skill, which holds the general checklists and the report format.
---

# Rust web service security

Use together with `owasp-security`: take its workflow, triage rules and report
format, and this file for what Rust and this codebase add. Safe Rust rules out
memory bugs, not authorization bugs; most real findings here are about who may
read or write which row.

## Before you start

1. List the routes in `src/server.rs`. Note what sits **outside** the
   `tenant::authenticate` layer: a `.route()` added after `.layer()` is not wrapped.
2. List which ports the compose files publish. A header the gateway sets or
   strips is only trustworthy if nothing can reach the service around it.
3. The repository is public: keep exploit details out of commits and issues until
   a fix is released. Never print secrets you find.

## Access control (OWASP A01, API1, API3, API5)

For every handler answer four questions; write the answers down as a table.

| Question | What to look for |
|---|---|
| Which tenant? | `TenantContext` is passed to **every** repository call, reads and writes |
| Which role? | The middleware checks only the HTTP method. A `GET` is open to `shift-viewer` unless the handler checks `RoleContext` |
| Whose record? | Self-service paths (`SELF_SERVICE_SEGMENTS`) compare the caller's employee with the record's owner |
| Whose references? | Every id in the path **and body** belongs to the caller's tenant. A foreign key proves that a row exists, not whose it is |

- Compare endpoints that expose the same facts: a rule on one (draft months hidden)
  is worthless if another (log, export, analysis, calendar) returns them.
- Identity comes from verified token claims. `sub` is stable; e-mail and username
  may be changed by the user, so check who can edit them before matching on them.
- Realm roles are global. Check what a role given in one organization allows in another.
- Audit "who" comes from the verified token, never from a client header alone.

## Tokens (A07, API2)

- Algorithms are an allow-list of asymmetric ones; `exp` is required; `iss` and
  `aud` are checked, or the code says why not.
- Fail closed: an unreachable key server means 401 or 503, never "anonymous", also
  in the Python services. A dev mode must need an explicit switch.
- Secrets and link tokens: from a CSPRNG, stored hashed, compared by hash lookup or
  in constant time (`subtle`), never logged.

## Injection (A05)

- Diesel's query DSL binds values. Review each `sql_query`, `sql::<…>()` and every
  `format!` that builds SQL: only constants may be interpolated, values go through `.bind`.
- Escape `%`, `_` and `\` in user text used with `LIKE` / `ILIKE`.
- `reqwest` URLs: encode path segments from input; never take a host from input.
- HTML, iCal, CSV and e-mail output is escaped for its own format.

## Resource use (API4)

- A body limit caps the **compressed** size. Bound what XLSX, ZIP and PDF expand to.
- Parsing and other CPU work runs in `spawn_blocking`, not on the async workers.
- Outgoing calls have timeouts; list endpoints cap `limit` on the server.
- Expensive endpoints (solver runs, chat) are limited per user.
- No `unwrap`, `expect`, slice index or unchecked arithmetic on request data: release
  builds wrap on overflow, use `checked_*` or `try_from`.

## Errors and logs (A09, A10)

- Clients get a generic message for database and upstream errors.
- Look for `.ok()`, `unwrap_or_default()` and `let _ =` on a security decision.
- Logs hold no tokens, birth dates or absence reasons.

## Python services and messaging

- Per-user state (conversation, upload, cache) is keyed by tenant and verified user,
  never by an id the client chose.
- A service without its own authentication must not have a published port.
- Whoever can publish on the broker can answer for the planner: check who that is.
- Model output is untrusted: it may only cause what the caller's own token allows.

## Commands

```bash
cargo audit                      # cargo install cargo-audit --locked
cargo tree -i <crate>            # is the flagged crate used, and by what?
cd ui && npm audit --omit=dev    # what ships; without the flag: build tools too
cd agent && uv export --frozen --no-dev --no-emit-project --no-hashes -q > /tmp/req.txt \
  && uvx pip-audit -r /tmp/req.txt --no-deps --disable-pip   # same for planner
gitleaks git --redact .          # secrets in the history
grep -rnE "sql_query|sql::<|format!\(.*(SELECT|DELETE|UPDATE)" src
```

An advisory counts only if the vulnerable function is reachable: say which way it is.

## Prove it

Prove an access-control finding with a request, not by reading alone: copy the
`TestApp` setup of `tests/audit_log.rs`, sign tokens for two roles or two tenants
with `TestKeys`, and show the row that should not come back. Turn it into a
regression test with the fix.
