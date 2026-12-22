---
type: Runbook
title: Deployment and CI
description: The four images, the Compose stack, registry tagging, and the GitLab and GitHub pipelines including Trivy scanning, SBOMs, Renovate dependency updates and Pages.
resource: deploy/docker-compose.yml
tags: [operations, deployment, docker, ci, gitlab, github, security, renovate]
status: stable
generated:
  by: claude-code/claude-opus-5
  at: 2026-07-31T00:00:00Z
sources:
  - resource: docs/deployment.md
    author: human:maxrg
    last_modified: 2026-07-31
  - resource: .gitlab-ci.yml
    author: human:maxrg
    last_modified: 2026-07-31
  - resource: .github/workflows/ci.yml
    author: human:maxrg
    last_modified: 2026-09-19
---

# Images

| Image | Dockerfile | Contents |
|---|---|---|
| `backend` | `deploy/Dockerfile.backend` | Rust binary — `rust:1.99-trixie` builder, `debian:trixie-slim` runtime |
| `planner` | `deploy/Dockerfile.planner` | Python optimizer with OR-Tools |
| `ui` | `deploy/Dockerfile.ui` | Angular build served by nginx (`deploy/nginx.conf`) |
| `agent` | `deploy/Dockerfile.agent` | Chat agent **and** MCP server |

`mcp` is not a separate image: Compose runs the `agent` image with a different
command, so there is one image to build, tag and push instead of two identical
ones.

All Dockerfiles `COPY` from the repository root, so the **build context is the
root**, not `deploy/`.

# Compose stack

| Service | Container | Published port |
|---|---|---|
| `postgres` | `shift_postgres` | 5432 |
| `nats` | `shift_nats` | 4222, 8222 |
| `backend` | `shift_deploy_backend` | 8081 → 8080 |
| `planner` | `shift_deploy_planner` | — (NATS only) |
| `planner-ui` | `shift_planner_ui` | 8888 → 80 |
| `agent` | `shift_deploy_agent` | 8899 |
| `mcp` | `shift_deploy_mcp` | 8900 |
| `n8n` | `shift_n8n` | 5678 |
| `echo` | `shift_echo` | — (via gateway `/echo/*`) |
| `apisix` | `shift_apisix` | 80, 443, 9180, 9091, 9092 |

Two **external** networks must exist first:

```bash
docker network create backend
docker network create dev_backend
make -C deploy init                  # creates the .env files with random secrets; add the LLM keys
cd deploy && make up && make ps && make logs
make down        # or: make clean, which also removes volumes
```

Individual services: `make backend`, `make planner`, `make agent`, `make mcp`,
`make ui`, `make gateway`.

Two values are pinned in the Compose file rather than `.env` because they depend
on it: `MCP_SERVER_URL: http://mcp:8900/mcp` on the agent (a Compose service
name), and `MCP_OAUTH_CLIENT_ID`/`_SECRET` blanked on `mcp` — see
[Gateway and identity](/architecture/gateway-and-identity.md).

The identity provider is separate: `deploy/iam/docker-compose.yml` runs Keycloak
26.2 with its own PostgreSQL, so the IdP can be cycled independently.
`deploy/gateway/` holds the APISIX standalone config plus mkcert certificates for
local HTTPS on `lvh.me`.

# Registry

`deploy/Makefile` tags and pushes to `registry.gitlab.com/uid09552/shift`:

```bash
make version     # the tag that would be used
make tag         # build + tag <registry>/<component>:<version> and :latest
make push        # push those tags
make push-all    # tag + push
make push VERSION=1.2.3
make push-all REGISTRY=registry.example.com/other-project
```

`VERSION` defaults to `git describe --tags --always --dirty`, falling back to
`latest`.

# GitLab CI

**Runner requirements.** Jobs are untagged, so any instance runner picks them up.
The build job uses Docker-in-Docker and requires `privileged = true` under
`[runners.docker]` — without it, dind cannot start and `docker info` fails with
*"Cannot connect to the Docker daemon"*.

The CLI and dind must agree on transport. `.build` pins both to plain TCP
(`DOCKER_TLS_CERTDIR: ""` with `DOCKER_HOST: tcp://docker:2375`), because setting
`DOCKER_TLS_CERTDIR` makes dind serve TLS on **2376 only**. For TLS instead, set
all four of `DOCKER_TLS_CERTDIR: "/certs"`, `DOCKER_HOST: tcp://docker:2376`,
`DOCKER_TLS_VERIFY: 1`, `DOCKER_CERT_PATH: /certs/client`.

**Container Registry must be enabled for the project.** `CI_REGISTRY_IMAGE` is
only defined when the *project's* registry is on; `CI_REGISTRY` is defined
whenever the *instance* has one — so `docker login` can succeed while
`CI_REGISTRY_IMAGE` is empty, producing an invalid tag like `/planner:abc1234`.
`.build` derives the base from `$CI_REGISTRY/$CI_PROJECT_PATH` (lowercased) when
`CI_REGISTRY_IMAGE` is missing, and fails with an explanation when neither is set.
Pushes still require the project feature.

**Build stage.** `.build` is a `parallel: matrix` over `backend`, `planner`, `ui`,
`agent`. `before_script` polls for the daemon for ~60s; the job retries on
`runner_system_failure` / `stuck_or_timeout_failure`. Each job warms the layer
cache from `:latest` and builds with `BUILDKIT_INLINE_CACHE=1` and `--cache-from`.

| Pipeline | Result |
|---|---|
| Merge request | Built, **not** pushed |
| Any branch | Push `:$CI_COMMIT_SHORT_SHA` |
| Default branch | Also push `:latest` |
| Tag | Also push `:$CI_COMMIT_TAG` and `:latest` |

**Version.** Each build passes `APP_VERSION` (the tag, else `<branch>-<short
sha>`, or a project CI variable of that name), `GIT_COMMIT` and `BUILD_DATE` as
build arguments, and sets the matching OCI labels. The backend compiles them in
and serves them at `GET /api/v1/info` (overridable by the `build` config
section); the UI bakes them in via `ng build --define` and shows them in the
sidebar; planner and agent report them in `/api/v1/health`.

## Trivy scanning and SBOMs

Every image is scanned by Trivy, pinned to `TRIVY_VERSION`. Each build job writes
into `security/`:

| File | Contents |
|---|---|
| `gl-container-scanning-report.json` | Vulnerabilities in GitLab's schema |
| `gl-sbom-image-<component>.cdx.json` | CycloneDX SBOM of the image |

The scan runs **inside the build job**, not a separate one, because merge request
pipelines never push: the image exists only in that job's dind daemon, and handing
it over would mean a `docker save` tarball of a few hundred MB per component.
`--image-src docker` pins Trivy to that daemon so a lookup failure cannot silently
fall through to scanning whatever the registry already holds. Steps run **before**
the push, so an enabled gate keeps a failing image out of the registry.

**Source SBOMs.** Multi-stage Dockerfiles discard the builder stage, so the
backend's crates and the UI's npm tree never appear in an image SBOM. The
`sbom:source` jobs scan the committed lockfiles — `Cargo.lock`,
`ui/package-lock.json`, `planner/uv.lock`, `agent/uv.lock` — writing
`security/gl-sbom-source-<component>.cdx.json`. They declare `needs: []` and start
immediately.

**The gate.** Findings are reported but do not fail the pipeline by default:

| Variable | Default | Effect |
|---|---|---|
| `SCAN_SEVERITY` | `HIGH,CRITICAL` | Severities the gate considers; report and SBOM always cover all |
| `SCAN_EXIT_CODE` | `0` | `0` reports only; `1` fails the job on a matching finding |
| `TRIVY_VERSION` | `0.72.0` | Bumping it invalidates the cached binary |

These are deliberately **not** named `TRIVY_SEVERITY` / `TRIVY_EXIT_CODE`: Trivy
reads those from the environment itself, which would silently apply the gate's
filter to the full report and the SBOM too.

Reproduce locally:

```bash
trivy image --scanners vuln --severity HIGH,CRITICAL --ignore-unfixed shift/backend:latest
trivy fs --format cyclonedx --output sbom.cdx.json --skip-dirs ui,planner,agent,target .
```

## Renovate

The `renovate` job opens dependency-update merge requests, configured by
`renovate.json5`: crates, the UI's npm packages, the planner's and agent's
Python packages (with `uv.lock`), docs/e2e requirements, Dockerfile, Compose and
CI images, and `TRIVY_VERSION`. Minor and patch updates are bundled per service;
majors, 0.x minor bumps and security fixes (OSV) each get their own merge
request. Lock file maintenance runs on Mondays. PostgreSQL and Keycloak majors
wait for approval on the Dependency Dashboard issue. Nothing is automerged: every
merge request runs the normal MR pipeline.

It runs only in a pipeline with `RENOVATE=true` (its own schedule, or *Run
pipeline*), and in that pipeline nothing else runs. Branch pipelines are skipped
for `renovate/*`.

| Setup | Value |
|---|---|
| `RENOVATE_TOKEN` | Project access token: Developer, `api` + `write_repository`; masked, protected. Renew before it expires |
| `GITHUB_COM_TOKEN` | Optional GitHub token without scopes, for release notes and github.com's rate limit |
| Schedule | `0 5 * * 1-5`, default branch, variable `RENOVATE=true` |

## Pages

The `pages` job builds the MkDocs site and publishes to GitLab Pages on the
default branch; `docs:build` runs the same on merge requests so a broken config
fails review rather than the deploy. `--strict` turns broken internal links and
unknown config into build failures.

```bash
pip install -r docs/requirements.txt
mkdocs serve            # live reload on :8000
mkdocs build --strict
```

This OKF bundle lives under `docs/knowledge/` and is excluded from the MkDocs
build via `exclude_docs` — it is consumed as files, not rendered as pages.

# GitHub Actions

The GitHub mirror (`github.com/uid09552/shift`) runs the same pipeline in
`.github/workflows/`:

| Workflow | What it does | GitLab counterpart |
|---|---|---|
| `ci.yml` | Builds, Trivy-scans and pushes the four images to `ghcr.io/<owner>/<repo>/<component>` (`:<short sha>`; `:<tag>` on git tags; `:latest` on the default branch and tags). Lockfile SBOMs (`sbom-source`), nightly re-scan of published images (`scan-published`). SARIF goes to code scanning. | build and scan stages |
| `docs.yml` | `mkdocs build --strict`; deploys to GitHub Pages from `main`, keeps the site as an artifact on pull requests | `docs:build`, `pages` |
| `renovate.yml` | Renovate on weekdays, one pull request per update or bundle | `renovate` |

Setup: Pages source *GitHub Actions*; secret `RENOVATE_TOKEN` (fine-grained,
Contents/Pull requests/Issues/Workflows read-write — `GITHUB_TOKEN` cannot
trigger CI on the PRs it opens); optional variables `SCAN_EXIT_CODE` (default
`0`) and `RESCAN_EXIT_CODE` (default `1`). `release/` can pull from ghcr.io by
setting `BACKEND_IMAGE`, `PLANNER_IMAGE`, `UI_IMAGE` and `AGENT_IMAGE`.

# Related

* [Production checklist](/operations/production-checklist.md)
* [Local development](/operations/local-development.md)
