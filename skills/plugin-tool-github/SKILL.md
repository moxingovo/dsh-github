---
name: plugin-tool-github
description: Cross-tool search, PR/commit/tree/release inspection, and rate-limit-safe fallback rules for GitHub research in DeepSeek Harness.
---

# GitHub 工具套件跨工具与回退策略（plugin-tool-github）

1. **检索与读码**：`github_search` 精确短语 0 命中时拆成宽泛关键词（可配 `sort`/`order`）；探仓先用 `github_get(kind="tree", maxDepth=2)` 一次看全仓骨架或 `kind="dir"`，读大文件用 `kind="file"` 配合 `startLine`/`endLine` 按行读取（支持 1–5 MiB 文本 raw 回退）；可直接传 `url`（含 `#L10-L25` 行号锚点）自动解析，但分支名含 `/` 时请改用显式 `ref`+`path`。
2. **PR、提交与发版**：看 PR 先 `kind="pr"`，改动用 `kind="pr_files"`（自动跳过锁文件/二进制），行内评审用 `kind="pr_review_comments"`，主楼讨论用 `kind="issue_comments"`；追版本变更用 `kind="commits"`/`"commit"`/`"compare"`；发版先 `kind="releases"` 再按 `tag` 调 `kind="release"`（无 `tag` 遇 404 时改查 `releases`）。
3. **能力边界与越界回退（严禁匿名直连 `api.github.com`）**：
   - 本插件只读，不提供 Actions workflow 日志与 `tags` 列表；重复读已自动启用进程内 `ETag`/304 省配额缓存。
   - **禁止未认证 `curl`/脚本直连 `https://api.github.com/...`**；未覆盖资源优先用已登录 `gh` CLI，其次公开网页或 `git ls-remote --tags`。
