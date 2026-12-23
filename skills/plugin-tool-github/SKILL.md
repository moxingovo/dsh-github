---
name: plugin-tool-github
description: Cross-tool search, release inspection, and rate-limit-safe fallback rules for GitHub research in DeepSeek Harness.
---

# GitHub 工具套件跨工具与回退策略（plugin-tool-github）

1. **检索与阅读**：`github_search` 使用带引号精确短语返回 0 条时，拆成 2–3 个宽泛关键词重试；读仓库源码先 `github_get(kind="dir")` 或读 `README.md` 再读具体文件；看讨论先 `kind="issue"`，若 `comments > 0` 再调 `kind="issue_comments"`。
2. **发版查询**：先用 `github_get(kind="releases")` 览近期版本（含 pre-release），再按 `tagName` 调 `kind="release"` 读完整说明；省略 `tag` 遇 404 说明仓库无正式版，改用 `kind="releases"`。
3. **能力边界与越界回退（严禁匿名直连 `api.github.com`）**：
   - 本插件只读，不提供 PR diff、`tags`、`commits` 与两版本 `compare`。
   - **禁止使用未认证 `curl`/脚本直接请求 `https://api.github.com/...`**（匿名配额仅 60 次/小时且按出口 IP 共享，极易撞限流）。
   - 查询未覆盖资源按优先级回退：① 本机已登录 `gh` CLI 时用 `gh api` / `gh pr diff`；② 否则抓取公开网页（如 `/releases`、`/compare/...`），查 npm 包时间线用 `npm view <pkg> time`，查远端标签用 `git ls-remote --tags`。
