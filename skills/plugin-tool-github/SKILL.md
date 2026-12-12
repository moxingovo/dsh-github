---
name: plugin-tool-github
description: Use before calling github_search or github_get — search GitHub repositories, issues/PRs, and code; read repo metadata, issue bodies/comments, directory listings, file content, and releases; covers search syntax, error codes, TLS troubleshooting, and fallbacks in DeepSeek Harness.
---

# GitHub 工具套件使用与排查指南（plugin-tool-github）

插件版本：0.2.6（独立插件 `dsh-plugin-github`，已针对 DeepSeek Harness 0.3.0-alpha.1 完成类型检查与离线测试，`engines.dsh` 兼容 0.1.0–0.3.x；早期版本已在 0.2.2-rc.5 / 0.2.0-rc.2 / 0.1.7-rc.2 / 0.1.6-alpha.2 上实机验证）。

## 工具总览（2 个只读工具）

- `github_search`：支持 GitHub 原生搜索语法（如 `repo:vercel/next.js is:issue`、`agent harness language:typescript`、`stars:>1000`）。
  - `kind`：`repositories`（默认）、`issues`（含 PR）、`code`（代码搜索，需配置 `GITHUB_TOKEN`）。
  - `page`（默认 1）、`perPage`（默认 10，默认上限 30，受插件配置 `searchMaxPerPage` 控制，GitHub Search API 单查询最多返回前 1000 条结果）。
- `github_get`：按 `kind` 读取单项资源（必填 `owner`、`repo`）：
  - `repo`：仓库元数据（stars、forks、默认分支、license、topics、最近推送时间等）。
  - `issue`：Issue 或 PR 主楼正文与标签（需 `number`）。
  - `issue_comments`：分页读取 Issue/PR 讨论评论（需 `number`，可选 `page`、`perPage` 1–50 默认 20）。
  - `dir`：列出仓库目录条目（`path` 可选，留空默认根目录；可选 `ref`）。
  - `file`：解码读取文本文件内容（需 `path`，可选 `ref`；含空格/中文/`#`/`?` 自动逐段编码；若路径是目录自动返回目录清单，若为 `symlink`/`submodule` 自动返回指向的目标路径或子模块地址）。
  - `releases`：分页列出仓库 Release（按发布时间倒序，含 pre-release，输出精确 UTC 时间戳与摘要；可选 `page`、`perPage` 1–50 默认 10）。
  - `release`：读取单条 Release 完整发布说明与资产清单（可选 `tag`；省略或仅空白字符的 `tag` 均视为留空并查最新正式版 `/releases/latest`；若仓库全为 pre-release 导致 404，改用 `kind="releases"`）。

> 只读设计：不能创建 issue、发评论或写代码；对 PR 仅支持读取主楼（`kind="issue"`）与讨论评论（`kind="issue_comments"`），不支持直接拉取 PR diff/变更文件列表，也不直接提供 `tags`、`commits` 或两版本 `compare`。读取二进制文件时会自动省略正文并返回 `htmlUrl`；空文件正常返回空正文。匿名每 IP 每小时 60 次；在 `~/.dsh/.env` 配只读 fine-grained `GITHUB_TOKEN` 后提升至 5000 次/小时并解锁 `kind=code`。

## 推荐调用策略与越界回退

1. **调研生态**：先 `github_search(kind="repositories")`；带引号精确短语常返回 0 结果，拆成 2–3 个宽泛关键词重试。
2. **读仓库源码**：先 `github_get(kind="dir", path="")` 或读 `README.md`，再按路径读具体文件。
3. **看 Issue 讨论**：先 `github_get(kind="issue")`，若 `comments > 0` 再调 `github_get(kind="issue_comments")`。
4. **查发版时间线与说明**：先 `github_get(kind="releases")` 看最近版本（含 pre-release 与精确 UTC 时间），再按 `tagName` 调 `github_get(kind="release", tag="...")` 读完整说明；若只看最新正式版可省略 `tag`（遇 404 说明无正式版，改用 `releases`）。
5. **不支持资源的回退策略（严禁匿名直连 `api.github.com`）**：
   - **禁止使用未认证 `curl`/脚本直接请求 `https://api.github.com/...`**（匿名配额仅 60 次/小时且按出口 IP 共享，在代理/NAT 环境下极易直接触发 `API rate limit exceeded`）。
   - 需要查询当前工具未覆盖的资源（如 `tags`、`commits`、两版本 `compare` 或 PR diff）时，按优先级回退：① 本机已登录 `gh` CLI 时优先使用 `gh api` / `gh pr diff`；② 否则抓取公开网页（如 `https://github.com/<owner>/<repo>/releases` 或 `/compare/...`），查 npm 包发版时间线优先 `npm view <pkg> time`，查远端标签可用 `git ls-remote --tags`。
6. 引用时附带返回的 `htmlUrl`。

## 错误码分流与环境排查

工具失败时均返回 `[CODE]` 前缀错误消息并向宿主透出结构化 `error.info.code`：

| 错误码 | 含义与处置 |
|---|---|
| `GITHUB_UNAUTHORIZED` | 401，需要 Token（典型为 `kind=code`）；换用仓库/Issue 搜索或提醒检查 `~/.dsh/.env` 中的 `GITHUB_TOKEN`。 |
| `GITHUB_FORBIDDEN` | 403，速率限制或权限不足（错误消息附带 `rate-limit remaining` 与重置时间）；限流时复用已有摘要、减少调用。 |
| `GITHUB_RATE_LIMITED` | 429，触发 GitHub 二级速率限制（错误消息附带 `retry-after` 秒数与 `rate-limit` 信息）；按提示等待或减少并发检索。 |
| `GITHUB_NOT_FOUND` | 404，核对 `owner`/`repo`/`path`/`ref`/`tag` 拼写（若全 pre-release 仓库调用 `kind="release"` 省略 `tag` 触发 404，改用 `kind="releases"`）。 |
| `GITHUB_BAD_REQUEST` | 参数非法（如 `owner`/`repo`/`path`/`tag` 含空段、`.` 或 `..` 路径段、非法数字入参，或 `kind="dir"` 指向了单个文件）。 |
| `GITHUB_BAD_RESPONSE` | HTTP 2xx 响应体不是合法 JSON（常见于错误的反代 `baseUrl` 返回了 HTML 登录页或静态页）；检查 `baseUrl` 配置。 |
| `GITHUB_FILE_TOO_LARGE` | API 不内联超过 1MB 或非 `base64` 编码的文件（工具层另在 200000 字符处截断）；引用 `htmlUrl` 让用户自查。 |
| `GITHUB_API_ERROR` | 422 请求被拒（如搜索语法非法）或其它非 2xx；检查参数或简化 query。 |
| `GITHUB_REDIRECT_REFUSED` | 拒绝重定向（凭据安全保护生效）。 |
| `GITHUB_TLS_UNTRUSTED` | **本机 HTTPS 被代理、杀软或本地加速器（如 Watt Toolkit）中间人重签**，而 Node/Electron 只信内置 CA。不要重试，给出两条出路：① 在**启动环境**导出 `NODE_EXTRA_CA_CERTS=<pem>` 或 `NODE_OPTIONS=--use-system-ca`（⚠️ 绝对不要写进 `~/.dsh/.env`，`readEnvLayer` 会直接 fatal 导致 app 无法启动）；② 将 `baseUrl` 指向自有中转/反代端点（0.2.0 起原生支持带路径前缀的反代）。 |
| `GITHUB_REQUEST_FAILED` | 网络失败/超时（附底层 code 如 `[ECONNREFUSED]`），最多重试一次。 |
