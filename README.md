# dsh-plugin-github

[中文](https://github.com/moxingovo/dsh-github/blob/main/docs/README.zh.md) | **English** · [Changelog](https://github.com/moxingovo/dsh-github/blob/main/CHANGELOG.md) · [Releases](https://github.com/moxingovo/dsh-github/releases)

A **GitHub retrieval plugin** for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).
After install the agent gains **four orthogonal read-only tools**:

- `github_search` — find repositories, issues/PRs, and code (`code` requires a token) with native GitHub search syntax and optional `sort`/`order`
  (e.g. `repo:vercel/next.js is:issue`, `agent harness language:typescript`).
- `github_repo` — inspect repository structure, files, and releases by `kind` + `owner`/`repo` or shortcut `url`: repository metadata (`repo`), recursive repository tree (`tree`, with `path`/`maxDepth`), directory listings (`dir`), decoded text files (`file`, supporting `startLine`/`endLine` slicing, `#L10-L25` / `#L10C1-L25C15` URL anchors, UTF-8/UTF-16 BOM decoding, and 1–5 MiB raw streaming fallback with early binary abort; auto-lists directories), paginated releases (`releases`), or one release detail (`release`).
- `github_issue_pr` — inspect issues, pull requests, diffs, and discussions by `kind` + `owner`/`repo` + `number` or shortcut `url`: issue/PR body (`issue`), paginated issue/PR comments (`issue_comments`), PR metadata (`pr`), paginated PR diff files (`pr_files`, skipping lockfiles/binaries and preserving pagination hints on empty filtered pages), and inline PR review comments (`pr_review_comments`).
- `github_git` — inspect Git history and comparisons by `kind` + `owner`/`repo` or shortcut `url`: commit history (`commits`, supporting `/commits/<ref>/<path>` URLs and `author`/`since`/`until`), single commit detail (`commit`), and branch/tag comparison (`compare`).

Anonymous by default (60 requests per hour per IP; built-in bounded `ETag`/`304` LRU cache saves quota on repeat reads). Set a read-only fine-grained token to unlock code
search and raise the limit to 5000 per hour. Read-only by design: the plugin never creates issues,
comments, or code.

> Unofficial community plugin — not affiliated with DeepSeek or GitHub.
>
> **Harness compatibility**: **0.4.2** is verified against **DeepSeek Harness `0.4.1-alpha.1`** (`@deepseek-ai/dsh-{tools,system-prompt}@0.4.1-alpha.1`, `@deepseek-ai/cordis@4.3.1-alpha.1`, `@deepseek-ai/schemastery@3.21.1-alpha.1`) with full typecheck (`src/` + `tests/`), clean build + strict `NodeNext` (`skipLibCheck: false`) consumer `.d.ts` check, and 35 offline unit/integration tests, declaring `engines.dsh: ">=0.1.6-0 <0.5.0-0"` for the 0.1.6–0.4.x range. Its identical runtime code is **live-verified end-to-end (all 4 tools + auto-registered `plugin-tool-github` skill)** on **DeepSeek Harness Desktop `0.4.1-alpha.1`** (PTC mode) as well as `0.4.0-rc.1` (Standard & PTC + `npm run test:live` HTTP `304`); earlier plugin releases (`0.3.2`, `0.2.0–0.2.6`) were also live-verified on real hosts (`0.4.0-rc.1`, `0.2.2-rc.5`, `0.2.0-rc.2`, `0.1.7-rc.2`, `0.1.6-alpha.2`).
> Version map in [Compatibility](#compatibility).

## Upgrading from 0.3.x to 0.4.0

`0.4.0` splits the former 18-parameter `github_get` god-tool into three focused read tools (`github_repo`, `github_issue_pr`, `github_git`) alongside `github_search`:

| Former `github_get` `kind` | New tool (`0.4.0+`) |
|---|---|
| `repo`, `tree`, `dir`, `file`, `releases`, `release` | `github_repo` |
| `issue`, `issue_comments`, `pr`, `pr_files`, `pr_review_comments` | `github_issue_pr` |
| `commits`, `commit`, `compare` | `github_git` |

Passing a URL belonging to another domain tool returns a structured `GITHUB_BAD_REQUEST` naming the right tool to call.

## Install

```sh
dsh plugin --profile web add dsh-plugin-github

# or directly from Git:
dsh plugin --profile web add git+https://github.com/moxingovo/dsh-github
```

Restart `dsh web`. New conversations gain `github_search`, `github_repo`, `github_issue_pr`, and `github_git`.

Mount it in an agent preset instead when only that preset should see the tools (keep `id: github` consistent with `cordis.patch.yml` so later config overrides match cleanly):

```yaml
- id: github
  name: 'dsh-plugin-github'
```

## Optional token

Create a fine-grained personal access token with **Repository access = Public Repositories
(read-only)**, then put it in the environment or in your `$DSH_HOME/.env` (the launcher injects every
`KEY=VALUE` line of that file into the server process):

```sh
GITHUB_TOKEN=github_pat_...
```

Without a token everything still works anonymously; only code search and the higher rate limit need it.
The token is never written to configuration files, logs, or tool output.

## Configuration

| Key | Default | Meaning |
|---|---|---|
| `baseUrl` | `https://api.github.com` | API host (http/https URL without query, fragment, or `user:pass@`; credentialed requests fail closed on non-loopback plain HTTP). |
| `allowedUrlHosts` | — | Optional extra bare GitHub Enterprise hostnames (no scheme, path, or port; e.g. `ghe.example.com`) allowed in URL shortcuts in addition to `github.com` / `www.github.com`. |
| `token` | — | Literal token (secret; prefer `ctx.credentials`, `tokenFile`, or `tokenEnv`). |
| `tokenFile` | — | Regular file holding a single-line read-only token (expands `~/`, max 4 KiB, re-read asynchronously per request; missing `ENOENT` falls through, while directories/FIFOs/devices, permission errors, oversized, or malformed tokens fail closed). |
| `tokenEnv` | `GITHUB_TOKEN` | Credential reference / environment variable name (resolves DSH `ctx.credentials` first when mounted and matching `^[A-Za-z_][A-Za-z0-9_]*$`, then falls back to `process.env[tokenEnv]` per request). |
| `userAgent` | `dsh-github` | User-Agent header. |
| `requestTimeoutMs` | `30000` | Per-operation timeout (integer ms, `1..2147483647`). |
| `searchMaxPerPage` | `30` | Page-size ceiling for `github_search` (API maximum 100). |
| `fileMaxChars` | `200000` | File character cap for `github_repo(kind="file")` (value-level, with a `truncated` flag). |
| `timeoutMs` | `max(32000, requestTimeoutMs + 2000)` | Cooperative tool-call timeout budget (integer ms, `1..2147483647`; defaults 2 s above `requestTimeoutMs` so internal timeouts surface `GITHUB_REQUEST_FAILED` cleanly). |

Override any field in `profiles/web/cordis.patch.yml` — later layers win per row:

```yaml
- id: github
  name: 'dsh-plugin-github'
  config:
    searchMaxPerPage: 50
```

This package is self-contained: it registers the tools and carries its own GitHub REST provider
(`github-api`). It does **not** publish a `ctx.github` service, so no other plugin can consume it by
service key (an earlier in-tree line did — see [Compatibility](#compatibility)).

## Tools and error codes

- `github_search`: `query` (required), `kind` (`repositories` default, `issues`, or `code` — requires token), optional `sort`/`order` (`desc` | `asc`), `page`, `perPage` (defaults to `min(10, searchMaxPerPage)`, capped by `searchMaxPerPage`, API max 100).
- `github_repo`: `kind` (`repo` | `tree` | `dir` | `file` | `releases` | `release`), `owner`, `repo` (or shortcut `url`), plus `path`, `ref`, `startLine`/`endLine`, `maxDepth`, `tag`, `page`/`perPage`.
- `github_issue_pr`: `kind` (`issue` | `issue_comments` | `pr` | `pr_files` | `pr_review_comments`), `owner`, `repo`, `number` (or shortcut `url`, including `/pull/N/files`, `#discussion_rN`, and `#issuecomment-N`), plus `path` (for `pr_files`) and `page`/`perPage`.
- `github_git`: `kind` (`commits` | `commit` | `compare`), `owner`, `repo` (or shortcut `url`, including `/commits/<ref>/<path>`), plus `ref`, `path`, `base`/`head`, `author`/`since`/`until`, `page`/`perPage`.

File paths, Git refs (including branch names with `/`), and release tags are percent-encoded segment by segment so spaces, non-ASCII names, `#`, and `?` work while keeping valid GitHub web URLs; GHE `baseUrl` origins are preserved across `file`, `dir`, `tree`, and `compare`.

Tools fail with structured errors carrying these codes:

| Code | Meaning |
|---|---|
| `GITHUB_UNAUTHORIZED` | 401 — needs a token (typically code search). |
| `GITHUB_FORBIDDEN` | 403 — insufficient permissions or restricted access (surfaces rate-limit headers when present). |
| `GITHUB_RATE_LIMITED` | 429 or 403 rate-limit exhaustion — primary (`x-ratelimit-remaining: 0`) or secondary (`retry-after` / abuse limit), surfacing reset time when present (preserved even on multi-MB reverse-proxy error pages). |
| `GITHUB_NOT_FOUND` | 404 — repository, issue, path, or release tag does not exist (also returned by `kind="release"` without `tag` when a repo has only pre-releases; fall back to `kind="releases"`). |
| `GITHUB_BAD_REQUEST` | Invalid arguments (wrong tool for URL, bad numeric params, invalid `url`/`baseUrl`/`allowedUrlHosts`/`startLine`/`endLine`, `dir` pointing at a file), blocked path/ref/tag traversal or control chars, non-regular/unreadable/oversized/malformed `tokenFile`, or credentials paired with a non-loopback plain HTTP `baseUrl`. |
| `GITHUB_API_ERROR` | 422 unprocessable request (e.g. invalid search syntax), or another non-2xx status (including truncated reverse-proxy HTML error pages). |
| `GITHUB_BAD_RESPONSE` | HTTP 2xx response whose body is not valid JSON, or a 2xx JSON response exceeding the 25 MiB streaming byte ceiling. |
| `GITHUB_REDIRECT_REFUSED` | A redirect was refused — the credential-safety guard (same-origin HTTPS 301/302/307/308 responses surface the target path hint for renamed repos). |
| `GITHUB_TLS_UNTRUSTED` | The HTTPS connection was re-signed by a proxy, antivirus scanner, or local accelerator and this runtime trusts only its built-in CA list — start with `NODE_EXTRA_CA_CERTS` or `NODE_OPTIONS=--use-system-ca` (never put `NODE_OPTIONS` in `~/.dsh/.env`), or point `baseUrl` at an endpoint you control. |
| `GITHUB_REQUEST_FAILED` | Network failure, including timeouts (fast transient socket resets retry once; unwraps Node 22/24 dual-stack `AggregateError` codes e.g. `[ECONNREFUSED]`). |
| `GITHUB_FILE_TOO_LARGE` | The file exceeds the 5 MiB raw streaming ceiling (1–5 MiB text files fall back automatically from base64 `/contents` to streaming `vnd.github.raw+json`; large binaries abort early within the first 8 KiB). |

Two independent boundaries apply to file reads: the provider streams text files up to 5 MiB (`GITHUB_FILE_TOO_LARGE`
above), and the tool slices by optional `startLine`/`endLine` (or `#L10-L25` / `#L10C1-L25C15` URL anchors, without counting trailing `\n` as an extra phantom line) and truncates at `fileMaxChars` (default 200000) with `truncated: true`.

## Skills

One consolidated skill ships in `skills/`:

- `plugin-tool-github` — concise cross-tool workflow across `github_search`, `github_repo`, `github_issue_pr`, and `github_git` plus rate-limit-safe fallback rules and untrusted external content reminders.

When DeepSeek Harness mounts `ctx.skills` (DSH `0.4.0+` / `@deepseek-ai/dsh-skill`), **the plugin automatically registers `plugin-tool-github` as a bundled skill provider (`rank: 600`, `source: 'bundled'`)**, so project, custom, and `~/.dsh/skills/` overrides still win. On older setups without `ctx.skills`, copy it from the profile's installed package into `~/.dsh/skills/`, or point `skill-filesystem` at the package:

```sh
# manual fallback — copy from the installed profile directory (e.g. web or desktop)
cp -r ~/.dsh/profiles/web/node_modules/dsh-plugin-github/skills/* ~/.dsh/skills/
```

```yaml
# or, in an agent preset: keep the skills in the package and reference them
- id: skill-filesystem
  name: '@deepseek-ai/dsh-skill-filesystem'
  config:
    customSkillDirs:
      - '<DSH_HOME>/profiles/web/node_modules/dsh-plugin-github/skills'
```

Either way the agent consults the matching skill before calling the tools.

## Security

- The token is resolved in order: literal `token` → hot-reloaded `tokenFile` (regular files only via `O_NONBLOCK` + `fh.stat()`, expands `~/`, max 4 KiB, single-line printable ASCII) → DSH `ctx.credentials` (when mounted and `tokenEnv` matches `^[A-Za-z_][A-Za-z0-9_]*$`) → `process.env[tokenEnv]`; it never enters logs or tool output.
- Every request refuses redirects, so the token can never be forwarded to another origin (same-origin HTTPS 3xx errors surface only the target pathname hint; cross-origin or downgrade targets are never exposed).
- Credentialed requests fail closed (`GITHUB_BAD_REQUEST`) on non-loopback plain HTTP `baseUrl`; credentials are sent only over HTTPS or local loopback (`localhost` / `127.0.0.0/8` / `::1`).
- 2xx JSON API responses enforce a 25 MiB streaming byte ceiling via incremental `TextDecoder`; non-2xx error bodies stream at most 64 KiB before cancelling so original HTTP status codes (429/403/404/502) are always preserved without OOM; raw file downloads enforce 5 MiB with early binary stream cancellation within the first 8 KiB.
- Public GitHub user-authored text (issues, PRs, comments, releases, commits, search hits) is stripped of high-risk Unicode Bidi override and invisible zero-width characters and marked as untrusted external content, while source files and code diffs remain verbatim.
- The bounded in-memory ETag LRU cache isolates keys by auth fingerprint + `Accept` + URL, invalidates stale entries on >2 MiB, tagless 200, or `3xx`/`401`/non-rate-limit `403`/`404`/`410` updates (preserving cache on `403`/`429` rate limits), and clears automatically when the plugin fiber disposes.
- No write operations of any kind: the plugin cannot create issues, comment, or push code.

## Development

Node 22 or 24+ (CI verifies both Node 22 and Node 24; DSH 0.3.0+ requires Node `^24.22.3 || >=26.13.1`):

```sh
npm ci
npm run typecheck      # runs against the published DeepSeek Harness packages (src/ + tests/)
npm run build          # cleans lib/, compiles lib/*.js + lib/*.d.ts, and rewrites relative .ts declaration specifiers to .js
npm run typecheck:dist # verifies emitted lib/index.d.ts resolves cleanly under NodeNext
npm test               # offline suite (mocked HTTP + compiled lib/index.js smoke check)
npm run test:live      # optional opt-in live GitHub API contract smoke test (asserts real HTTP 304 ETag hit)
```

The repo pins its dependency tree in `package-lock.json`, and both `ci.yml` (Node 22/24 matrix) and `release.yml` enforce `npm ci`, `npm run typecheck`, `npm run build`, `lib/` drift/untracked-file checks, `npm run typecheck:dist`, and `npm test`. Release steps live in [RELEASE.md](https://github.com/moxingovo/dsh-github/blob/main/RELEASE.md).

## Compatibility notes

- **Host compatibility gate (`engines.dsh`) vs npm `peerDependencies`**: DeepSeek Harness `app-boot` checks `engines.dsh` (`>=0.1.6-0 <0.5.0-0`) with `includePrerelease: true` so the verified 0.1.6–0.4.x line loads cleanly while future `0.5.0` breaking releases are gated. Because npm evaluates `peerDependencies` with `includePrerelease: false`, the package enumerates the verified prerelease version lines up to `<0.5.0-0` (covering `0.4.1-alpha.1`, `0.4.0-rc.1`/`0.4.0-rc.2`, `@deepseek-ai/cordis@4.3.0`–`4.3.1-alpha.1`, and `@deepseek-ai/schemastery@3.21.0`–`3.21.1-alpha.1`) to avoid false peer conflicts.
- **Chat mode tool allowlist (DSH `0.3.0-rc.3+`)**: Starting in DeepSeek Harness `0.3.0-rc.3`, the built-in **Chat mode** restricts available tools to `web_search` and `web_fetch` via an allowlist; third-party plugin tools (`github_*`) are intentionally hidden in Chat mode and remain available in **Agent mode** (`ptc`, default from `0.4.1-alpha.1`) and **Legacy / Standard mode** (`standard`).
- **Historical note (`0.0.1-rc.1/rc.2`)**: Early upstream rc packages referenced an unpublished `@deepseek-ai/dsh-type-meta`; use `npm ci` with `package-lock.json` or `dsh plugin add` inside an existing harness workspace if an older resolver picks those versions.

## Compatibility

| Plugin | DeepSeek Harness | Notes |
|---|---|---|
| 0.4.2 | **0.4.1-alpha.1** (**live-verified** on Desktop PTC mode across all 4 tools + typecheck/build/NodeNext `.d.ts`/35 tests); `engines.dsh`: `0.1.6–0.4.x` | Added `>=0.4.1-0 <0.5.0-0` (`dsh-*`), `>=4.3.1-0 <5.0.0` (`cordis`), and `>=3.21.1-0 <4.0.0` (`schemastery`) prerelease `peerDependencies` ranges to eliminate strict `npm` `ERESOLVE` conflicts on DSH `0.4.1-alpha.1`; upgraded `devDependencies` & `package-lock.json` to `@deepseek-ai/*@0.4.1-alpha.1`, `cordis@~4.3.1-alpha.1`, and `schemastery@~3.21.1-alpha.1`, expanded manifest/lockfile drift tests, and live-verified all 4 tools + bundled skill on Desktop `0.4.1-alpha.1` (PTC). |
| 0.4.1 | **0.4.0-rc.1** (live-verified Standard & PTC); `engines.dsh`: `0.1.6–0.4.x` | Patch hardening: fixes `process.env` token fallback on Cordis hosts without `ctx.credentials`, resolves `requestTimeoutMs`/`timeoutMs` 30s default race (defaults `timeoutMs` to `max(32000, requestTimeoutMs + 2000)`), enforces strict `<= budget` across comments/review comments/commits/dir formatters (and closes truncated commit-message code fences), preserves authoritative size on raw binary fallbacks (omitting misleading `0 bytes` and ignoring compressed `Content-Length`), purges stale ETag entries on `3xx`/`401`/non-rate-limit `403`/`404`/`410`, skips `submodule` origin poisoning, switches to `Number.isSafeInteger`, cleans stale URL override fields, surfaces real token source names, enriches `presentCall` titles, cleans `lib/` before build, and adds strict `NodeNext` (`skipLibCheck: false`) `.d.ts` + `lib/index.js` smoke verification. |
| 0.4.0 | **0.4.0-rc.1** (offline verified); `engines.dsh`: `0.1.6–0.4.x` | **Breaking tool split**: replaces `github_get` with 3 orthogonal tools (`github_repo`, `github_issue_pr`, `github_git`) alongside `github_search`; modularized core (`types`/`url`/`http`/`mappers`/`provider`/`formatters`); fixes all 29 white-box audit findings (pr_files empty-page pagination, GHE origin & slash-branch URLs, `#L10C1-L25C15` column anchors, trailing `\n` line count, 64 KiB error snippet preserving HTTP status codes, non-blocking regular-file `tokenFile`, Node 24 `AggregateError` unwrapping, early binary raw abort, UGC Bidi sanitization, dynamic diff fences, `.d.ts` `.js` specifier rewrite without broken `.js.map`, and Node 22/24 CI + release gates). |
| 0.3.2 | **0.4.0-rc.1** (live-verified Standard & PTC); `engines.dsh`: `0.1.6–0.4.x` | Fail-closed non-loopback plain HTTP credential rejection, `tokenFile` `~/` expansion + 4 KiB / single-line ASCII guard, 1 MiB streaming ceiling on non-2xx JSON error responses, `Config.allowedUrlHosts` + GHE origin preservation on 403 `too_large`, optional DSH native `ctx.skills` (bundled rank 600) & `ctx.credentials` integration, same-origin HTTPS 3xx path hint, UTF-16 BOM decoding, `#L` URL line anchors, ETag cache dispose cleanup, tightened `engines.dsh` (`>=0.1.6-0`), CI `lib/` drift gate, and opt-in `test:live` contract smoke script. |
| 0.3.1 | **0.4.0-rc.1** (offline verified); `engines.dsh`: `0.1.0–0.4.x` | Upgraded `devDependencies`/lockfile to `@deepseek-ai/*@0.4.0-rc.1`, `cordis@~4.3.0`, and `schemastery@~3.21.0`; hardened HTTPS-only credential forwarding (`isCredentialSafeUrl`), streaming 25 MiB JSON / 1 MiB error response byte ceilings with body cancellation, `parseGithubUrl` default host allowlist, `/contents` HTTP 403 `too_large` raw streaming fallback, and `file()` `normalizeGitRef` validation. |
| 0.3.0 | **0.4.0-alpha.1** (offline verified); `engines.dsh`: `0.1.0–0.4.x` | Added `pr`, `pr_files`, `pr_review_comments`, `commits`, `commit`, `compare`, and `tree`; added `url` shortcut parsing, `file` `startLine`/`endLine` slicing + 1–5 MB raw fallback, bounded in-memory `ETag`/`304` cache, hot-reloaded `tokenFile`/`tokenEnv`, `github_search` `sort`/`order`, and 403 primary rate-limit mapping. |
| 0.2.7 | **0.4.0-alpha.1** (offline verified); `engines.dsh`: `0.1.0–0.4.x` | Raised `engines.dsh` (`>=0.1.0-0 <0.5.0-0`), tightened `GithubErrorCode` union (11 codes) with self-explanatory hints, trimmed runtime `SKILL.md`, and documented Chat mode allowlist. |
| 0.2.0–0.2.6 | **0.3.0-alpha.1**, **0.2.0-rc.2**, **0.1.7-rc.2**, **0.1.6-alpha.2** | Code search, dir/comments/releases, `host: 'independent'`, `retirement`, `HarnessError` propagation, and path-traversal blocking. |
| 0.1.0–0.1.6 | 0.1.0 – 0.2.0-rc.2 | Initial `github_search` / `github_get`, path encoding, and TLS diagnostic. |

## License

MIT — see [LICENSE](https://github.com/moxingovo/dsh-github/blob/main/LICENSE).
