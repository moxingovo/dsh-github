# dsh-plugin-github

[中文](https://github.com/moxingovo/dsh-github/blob/main/docs/README.zh.md) | **English** · [Changelog](https://github.com/moxingovo/dsh-github/blob/main/CHANGELOG.md) · [Releases](https://github.com/moxingovo/dsh-github/releases)

A **GitHub retrieval plugin** for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).
After install the agent gains two tools:

- `github_search` — find repositories, issues/PRs, and code (`code` requires a token) with native GitHub search syntax and optional `sort`/`order`
  (e.g. `repo:vercel/next.js is:issue`, `agent harness language:typescript`).
- `github_get` — read one resource in full by `kind` + `owner`/`repo` or shortcut `url`: repository metadata (`repo`), issue/PR body (`issue`),
  paginated issue/PR comments (`issue_comments`), PR metadata (`pr`), paginated PR diff files (`pr_files`, skipping lockfiles/binaries), inline PR review comments (`pr_review_comments`), commit history (`commits`), single commit diff (`commit`), branch/tag comparison (`compare`), recursive repository tree (`tree`), directory listings (`dir`), a decoded file (`file`, supporting `startLine`/`endLine` slicing, `#L10-L25` URL line anchors, UTF-16 BOM text decoding, and 1–5 MiB raw streaming fallback; auto-lists directories), paginated releases (`releases`), or one release detail (`release`).

Anonymous by default (60 requests per hour per IP; built-in bounded `ETag`/`304` cache saves quota on repeat reads). Set a read-only fine-grained token to unlock code
search and raise the limit to 5000 per hour. Read-only by design: the plugin never creates issues,
comments, or code.

> Unofficial community plugin — not affiliated with DeepSeek or GitHub.
>
> **Harness compatibility**: **0.3.2** is live-verified on **DeepSeek Harness 0.4.0-rc.1** (Desktop Standard mode & PTC `scoped-repl` mode) as well as typechecked (including `tests/`), offline-tested (50 tests), and live-contract-tested (6 checks) against `@deepseek-ai/cordis@4.3.0` / `@deepseek-ai/schemastery@3.21.0`, declaring `engines.dsh: ">=0.1.6-0 <0.5.0-0"` for the 0.1.6–0.4.x range. Earlier releases in this line were live-verified on **0.2.2-rc.5**, **0.2.0-rc.2**, **0.1.7-rc.2**, and **0.1.6-alpha.2**.
> Version map in [Compatibility](#compatibility).

## Install

```sh
dsh plugin --profile web add dsh-plugin-github

# or directly from Git:
dsh plugin --profile web add git+https://github.com/moxingovo/dsh-github
```

Restart `dsh web`. New conversations gain `github_search` and `github_get`.

Mount it in an agent preset instead when only that preset should see the tools:

```yaml
- id: dsh-plugin-github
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
| `baseUrl` | `https://api.github.com` | API host (http/https URL; requests carrying credentials fail closed on non-loopback plain HTTP). |
| `allowedUrlHosts` | — | Optional extra GitHub Enterprise hostnames allowed by `github_get(url=...)` in addition to `github.com` / `www.github.com`. |
| `token` | — | Literal token (secret; prefer `ctx.credentials`, `tokenFile`, or `tokenEnv`). |
| `tokenFile` | — | File holding a single-line read-only token (expands `~/`, max 4 KiB; re-read asynchronously per request, wins over `ctx.credentials` and `tokenEnv`). |
| `tokenEnv` | `GITHUB_TOKEN` | Credential reference / environment variable name (resolves DSH `ctx.credentials` first when mounted, then falls back to `process.env[tokenEnv]` per request). |
| `userAgent` | `dsh-github` | User-Agent header. |
| `requestTimeoutMs` | `30000` | Per-request timeout (ms). |
| `searchMaxPerPage` | `30` | Page-size ceiling for `github_search` (API maximum 100). |
| `fileMaxChars` | `200000` | File character cap for `github_get` (value-level, with a `truncated` flag). |
| `timeoutMs` | `30000` | Cooperative tool-call timeout budget. |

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

`github_search` takes `query` (required), `kind` (`repositories` default, `issues` — which includes
pull requests, or `code` — requires token), optional `sort`/`order` (`desc` | `asc`), `page`, and `perPage` (defaults to `min(10, searchMaxPerPage)`, capped by `searchMaxPerPage`, default 30, API max 100). `github_get` takes `kind` (`repo` | `issue` | `issue_comments` | `pr` | `pr_files` | `pr_review_comments` | `commits` | `commit` | `compare` | `tree` | `file` | `dir` | `releases` | `release`),
`owner`, `repo` (or shortcut `url`), plus `number` for issue/PR kinds, `path`/`ref`/`startLine`/`endLine` for `file`/`dir`/`commits`/`commit`/`tree`/`pr_files`, `base`/`head` for `compare`, `maxDepth` for `tree`, `author`/`since`/`until` for `commits`, `page`/`perPage` for paginated kinds, and optional `tag` for `release`. File paths, Git refs, and release tags are
percent-encoded segment by segment, so spaces, non-ASCII names and `#`/`?` work; with `ref` the returned
`htmlUrl` points at that revision rather than HEAD.

Tools fail with structured errors carrying these codes:

| Code | Meaning |
|---|---|
| `GITHUB_UNAUTHORIZED` | 401 — needs a token (typically code search). |
| `GITHUB_FORBIDDEN` | 403 — insufficient permissions or restricted access (surfaces rate-limit headers when present). |
| `GITHUB_RATE_LIMITED` | 429 or 403 rate-limit exhaustion — primary (`x-ratelimit-remaining: 0`) or secondary (`retry-after` / abuse limit), surfacing reset time when present. |
| `GITHUB_NOT_FOUND` | 404 — repository, issue, path, or release tag does not exist (also returned by `kind="release"` without `tag` when a repo has only pre-releases; fall back to `kind="releases"`). |
| `GITHUB_BAD_REQUEST` | Invalid arguments (e.g. bad numeric params, invalid `url`/`startLine`/`endLine`, `dir` pointing at a file), blocked path/ref/tag traversal or control chars, invalid/oversized `tokenFile`, or credentials paired with a non-loopback plain HTTP `baseUrl`. |
| `GITHUB_API_ERROR` | 422 unprocessable request (e.g. invalid search syntax), or another non-2xx status (including reverse-proxy HTML error pages). |
| `GITHUB_BAD_RESPONSE` | HTTP 2xx response whose body is not valid JSON, or any response exceeding the streaming byte ceiling (25 MiB JSON / 1 MiB error). |
| `GITHUB_REDIRECT_REFUSED` | A redirect was refused — the credential-safety guard (same-origin HTTPS 301/302/307/308 responses surface the target path hint for renamed repos). |
| `GITHUB_TLS_UNTRUSTED` | The HTTPS connection was re-signed by a proxy, antivirus scanner, or local accelerator and this runtime trusts only its built-in CA list — start with `NODE_EXTRA_CA_CERTS` or `NODE_OPTIONS=--use-system-ca` (never put `NODE_OPTIONS` in `~/.dsh/.env`), or point `baseUrl` at an endpoint you control. |
| `GITHUB_REQUEST_FAILED` | Network failure, including timeouts (transient socket resets retry once; carries underlying code e.g. `[ECONNREFUSED]`). |
| `GITHUB_FILE_TOO_LARGE` | The file exceeds the 5 MiB raw streaming ceiling (1–5 MiB files fall back automatically from base64 `/contents` to streaming `vnd.github.raw+json`). |

Two independent boundaries apply to file reads: the provider streams text files up to 5 MiB (`GITHUB_FILE_TOO_LARGE`
above), and the tool slices by optional `startLine`/`endLine` (or `#L10-L25` URL anchors) and truncates at `fileMaxChars` (default 200000) with `truncated: true`.

## Skills

One consolidated skill ships in `skills/`:

- `plugin-tool-github` — concise cross-tool workflow and rate-limit-safe fallback rules (broader search retry, `releases` → `release` flow, explicit `ref`+`path` reminder for branches containing `/`, and strict prohibition against unauthenticated `api.github.com` requests; parameter schemas and error recovery guidance live directly in `defineTool` and runtime error messages).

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

- The token is resolved in order: literal `token` → hot-reloaded `tokenFile` (expands `~/`, max 4 KiB, single-line printable ASCII) → DSH `ctx.credentials` (when mounted) → `process.env[tokenEnv]`; it never enters logs or tool output.
- Every request refuses redirects, so the token can never be forwarded to another origin (same-origin HTTPS 3xx errors surface only the target pathname hint; cross-origin or downgrade targets are never exposed).
- Credentialed requests fail closed (`GITHUB_BAD_REQUEST`) on non-loopback plain HTTP `baseUrl`; credentials are sent only over HTTPS or local loopback (`localhost` / `127.0.0.0/8` / `::1`).
- All JSON API (25 MiB), error (1 MiB), and raw file (5 MiB) responses enforce streaming byte ceilings with immediate body cancellation to prevent OOM; `parseGithubUrl` allows only `github.com` / `www.github.com` by default (opt-in `allowedUrlHosts` for GitHub Enterprise).
- The bounded in-memory ETag cache is cleared automatically when the plugin fiber disposes.
- No write operations of any kind: the plugin cannot create issues, comment, or push code.

## Development

Node 24 or newer (DSH 0.3.0+ requires Node `^24.22.3 || >=26.13.1`):

```sh
npm ci
npm test          # 50 tests, fully offline (mocked HTTP)
npm run typecheck # runs against the published DeepSeek Harness packages (src/ + tests/)
npm run build
npm run test:live # optional opt-in live GitHub API contract smoke test
```

The repo pins its dependency tree in `package-lock.json`, and CI runs `npm ci`, `npm test`, `npm run typecheck`, `npm run build`, and `git diff --exit-code lib/`
(`.github/workflows/ci.yml`). Release steps live in [RELEASE.md](https://github.com/moxingovo/dsh-github/blob/main/RELEASE.md).

## Compatibility notes

- **Host compatibility gate (`engines.dsh`) vs npm `peerDependencies`**: DeepSeek Harness `app-boot` checks `engines.dsh` (`>=0.1.6-0 <0.5.0-0`) with `includePrerelease: true` so the verified 0.1.6–0.4.x line loads cleanly while future `0.5.0` breaking releases are gated. Because npm evaluates `peerDependencies` with `includePrerelease: false`, the package enumerates the verified prerelease version lines up to `<0.5.0-0` (covering `0.4.0-rc.1`, `@deepseek-ai/cordis@4.3.0`, and `@deepseek-ai/schemastery@3.21.0`) to avoid false peer conflicts.
- **Chat mode tool allowlist (DSH `0.3.0-rc.3+`)**: Starting in DeepSeek Harness `0.3.0-rc.3`, the built-in **Chat mode** restricts available tools to `web_search` and `web_fetch` via an allowlist; third-party plugin tools (`github_*`) are intentionally hidden in Chat mode and remain available in **Standard mode** (and PTC mode).
- **Historical note (`0.0.1-rc.1/rc.2`)**: Early upstream rc packages referenced an unpublished `@deepseek-ai/dsh-type-meta`; use `npm ci` with `package-lock.json` or `dsh plugin add` inside an existing harness workspace if an older resolver picks those versions.

## Compatibility

| Plugin | DeepSeek Harness | Notes |
|---|---|---|
| 0.3.2 | **0.4.0-rc.1** (live-verified Standard & PTC); `engines.dsh`: `0.1.6–0.4.x` | Fail-closed non-loopback plain HTTP credential rejection, `tokenFile` `~/` expansion + 4 KiB / single-line ASCII guard, 1 MiB streaming ceiling on non-2xx JSON error responses, `Config.allowedUrlHosts` + GHE origin preservation on 403 `too_large`, optional DSH native `ctx.skills` (bundled rank 600) & `ctx.credentials` integration, same-origin HTTPS 3xx path hint, UTF-16 BOM decoding, `#L` URL line anchors, ETag cache dispose cleanup, tightened `engines.dsh` (`>=0.1.6-0`), CI `lib/` drift gate, and opt-in `test:live` contract smoke script (50 offline tests + 6 live contract checks). |
| 0.3.1 | **0.4.0-rc.1** (offline verified); `engines.dsh`: `0.1.0–0.4.x` | Upgraded `devDependencies`/lockfile to `@deepseek-ai/*@0.4.0-rc.1`, `cordis@~4.3.0`, and `schemastery@~3.21.0`; hardened HTTPS-only credential forwarding (`isCredentialSafeUrl`), streaming 25 MiB JSON / 1 MiB error response byte ceilings with body cancellation, `parseGithubUrl` default host allowlist (`github.com`/`www.github.com` + `allowedHosts` for GHE), `/contents` HTTP 403 `too_large` raw streaming fallback, and `file()` `normalizeGitRef` validation (41 tests). |
| 0.3.0 | **0.4.0-alpha.1** (offline verified); `engines.dsh`: `0.1.0–0.4.x` | Added `github_get` kinds `pr`, `pr_files` (lockfile/binary patch skip), `pr_review_comments`, `commits`, `commit`, `compare`, and `tree` (recursive skeleton); added `url` shortcut parsing, `file` `startLine`/`endLine` slicing + 1–5 MB `vnd.github.raw+json` streaming fallback, bounded in-memory `ETag`/`304` quota-saving cache, hot-reloaded `tokenFile`/`tokenEnv`, `github_search` `sort`/`order`, and 403 primary rate-limit mapping to `GITHUB_RATE_LIMITED` (37 tests). |
| 0.2.7 | **0.4.0-alpha.1** (offline verified); `engines.dsh`: `0.1.0–0.4.x` | Raised `engines.dsh` (`>=0.1.0-0 <0.5.0-0`) and prerelease `peerDependencies` (`>=0.3.1-0`, `>=0.4.0-0`, `cordis >=4.2.2-alpha.0`, `schemastery >=3.20.2-alpha.0`); upgraded `devDependencies` & `package-lock.json` to `@deepseek-ai/*@0.4.0-alpha.1` + `cordis@~4.2.2-alpha.3` + `schemastery@~3.20.2-alpha.3`; tightened `GithubErrorCode` union (11 codes) with self-explanatory TLS/auth/latest-release-404 hints, trimmed runtime `SKILL.md` to concise cross-tool & fallback rules, documented DSH `0.3.0-rc.3+` Chat mode allowlist, and expanded drift/regression tests (33 tests). |
| 0.2.6 | **0.3.0-alpha.1** (offline verified); `engines.dsh`: `0.1.0–0.3.x` | Added `github_get` `kind="releases"` (paginated list with UTC timestamps and `Link`-header pagination) and `kind="release"` (by `tag` or latest stable, with full notes, assets, and tag traversal blocking); expanded `plugin-tool-github` skill with release workflow and non-anonymous API fallback rules (32 tests). |
| 0.2.5 | **0.3.0-alpha.1** (offline verified); `engines.dsh`: `0.1.0–0.3.x` | Added `engines.dsh` (`>=0.1.0-0 <0.4.0-0`) & `engines.node`, precise prerelease `peerDependencies`, `HarnessError` + `[CODE]` error propagation through `ctx.tools.execute()`, `tsconfig.typecheck.json` covering `tests/`, `order: 2160`, GHE origin preservation, `encoding`/numeric/body-read hardening, and `@types/node` 24 (27 tests). |
| 0.2.4 | **0.3.0-alpha.1** (offline verified); earlier 0.1.6–0.2.2 live-verified | Declared `host: 'independent'` on both tools (verified via `setHosts` remote-host test), added `retirement` + `interpolate: false` on system prompt (verified on unload), removed unused `tsdown`, upgraded `devDependencies`/`peerDependencies` and both `ci.yml`/`release.yml` to `0.3.0-alpha.1` & Node 24 (21 tests). |
| 0.2.3 | 0.2.0-rc.2, 0.1.7-rc.2, 0.1.6-alpha.2 | Tool-entry `parseGetArgs` / `parseSearchArgs` emit structured `GITHUB_BAD_REQUEST`; English npm homepage (`readmeFilename`) and bilingual docs synchronized. |
| 0.2.2 | 0.2.0-rc.2, 0.1.7-rc.2, 0.1.6-alpha.2 | Path traversal blocking, HTTP 429 `GITHUB_RATE_LIMITED`, non-2xx HTML status preservation, 1000-result search cap, symlink/submodule & `Link`-header pagination. |
| 0.2.1 | 0.2.0-rc.2, 0.1.7-rc.2, 0.1.6-alpha.2 | Empty file fix, issue `#number` in search output, binary file protection, transient network retry. |
| 0.2.0 | 0.2.0-rc.2, 0.1.7-rc.2, 0.1.6-alpha.2 | Added `kind="code"`, `kind="dir"`, `kind="issue_comments"`, reverse-proxy `baseUrl` path prefix, 403 rate-limit headers, and consolidated single `plugin-tool-github` skill. |
| 0.1.5–0.1.6 | 0.2.0-rc.2, 0.1.7-rc.2 | Verified on DSH 0.2.0-rc.2 (official desktop runtime); added `GITHUB_TLS_UNTRUSTED` diagnostic. |
| 0.1.4 | 0.1.7-rc.2 | Verified; runtime unchanged. |
| 0.1.3 | 0.1.6-alpha.2 | Verified; runtime unchanged (the plugin uses no typert codec API). |
| 0.1.2 | 0.1.0 – 0.1.6 | Path encoding + ref-aware `htmlUrl`. |
| 0.1.0–0.1.1 | 0.1.0 line | `github_search` / `github_get`. |

Typecheck (covering `src/` and `tests/`), build, and all 50 offline tests pass against `@deepseek-ai/*@0.4.0-rc.1`.

## License

MIT — see [LICENSE](https://github.com/moxingovo/dsh-github/blob/main/LICENSE).
