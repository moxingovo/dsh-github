# Changelog

本文件是发布正文的唯一来源:CI 按 tag 名(`v<version>`)抓 `## <version>` 这一节作为
GitHub Release 正文。因此**顶部那一节的标题必须正好等于 `package.json` 的 version**
(例如 `## 0.1.4`),并且这一节要自带完整叙述 —— 正文会一直取到下一个 `## ` 为止。

## 0.4.2

(2026-12-30) **适配 DeepSeek Harness `v0.4.1-alpha.1`（补齐 `0.4.1-0` / `cordis@4.3.1-0` / `schemastery@3.21.1-0` `peerDependencies` 预发布区间与开发依赖基线，消除 `npm` 安装时的 `ERESOLVE` 冲突）**。

### DeepSeek Harness `v0.4.1-alpha.1` 兼容更新

- **补齐 `peerDependencies` 预发布版本线**：为 `@deepseek-ai/dsh-{tools,system-prompt}` 追加 `>=0.4.1-0 <0.5.0-0`，为 `@deepseek-ai/cordis` 追加 `>=4.3.1-0 <5.0.0`，为 `@deepseek-ai/schemastery` 追加 `>=3.21.1-0 <4.0.0`，解决在 `0.4.1-alpha.1` 依赖树下使用 `npm` 严格解析（`includePrerelease: false`）触发 `ERESOLVE` 的问题（`engines.dsh` 维持 `>=0.1.6-0 <0.5.0-0` 不变）。
- **升级开发依赖与锁文件**：`devDependencies` 与 `package-lock.json` 升级至 `@deepseek-ai/dsh-{tools,system-prompt}@0.4.1-alpha.1`、`@deepseek-ai/cordis@~4.3.1-alpha.1` 与 `@deepseek-ai/schemastery@~3.21.1-alpha.1`；核查确认插件源码未受 `cordis@4.3.1-alpha.1` 变更影响（`ctx.effect` 仅在 `apply()` `LOADING` 存活期调用），无运行时破坏性变更。
- **防漂移测试、实机冒烟与文档同步**：`tests/github.test.ts` 新增 `engines.dsh` 与 `peerDependencies`（`>=0.4.1-0`、`>=4.3.1-0`、`>=3.21.1-0`）对 `package-lock.json` 的防漂移校验及双语 README `0.4.1-alpha.1` 断言；`npm run typecheck`、`npm run build`、`npm run typecheck:dist` 与全部 35 项离线测试在 `0.4.1-alpha.1` 依赖树下全部通过；与本版运行时代码一致的实装副本已在 **DeepSeek Harness Desktop `0.4.1-alpha.1`**（PTC 模式）完成全部 4 个工具与 `ctx.skills` 自动注册 `plugin-tool-github`、`#L1-L20` 锚点、PR/diff/评论、Commits/Compare 及跨工具 `[GITHUB_BAD_REQUEST]` 指路的真网端到端实机验证（4/4 通过）。

## 0.4.1

(2026-12-29) **补丁加固版本：修复无 `ctx.credentials` 宿主下 `process.env[GITHUB_TOKEN]` 静默退化匿名的隐蔽缺陷、默认 30s 超时竞态、3 个分页格式化器严格字符预算溢出、raw 二进制早停体积失真、ETag 非 2xx/304 失效与构建/CI/Release 门禁收口**。

### 核心与安全修复

- **修复无 `ctx.credentials` 宿主下环境变量 Token 静默失效**：`apply()` 解析可选 `ctx.credentials` 时仅在存在 `ctx.get` 时调用 `ctx.get('credentials')` 并以 `try/catch` 隔离，不再回落读取会触发 Cordis `cannot get property "credentials" without inject` 异常的 `ctx.credentials` 属性，杜绝该异常被捕获后导致 `process.env[GITHUB_TOKEN]` 静默降级匿名。
- **消除 `requestTimeoutMs` 与 `timeoutMs` 默认 30s 超时竞态**：移除 Schemastery `Config.timeoutMs` 的 `.default(30_000)` 覆写陷阱，将 `DEFAULT_GITHUB_TOOL_TIMEOUT_MS` 调整为 `32_000`，未显式配置 `timeoutMs` 时自动推导为 `min(GITHUB_MAX_TIMEOUT_MS, max(32_000, requestTimeoutMs + 2_000))`；内部请求超时确定性先于工具超时触发并稳定归口 `GITHUB_REQUEST_FAILED`，单调大 `requestTimeoutMs` 时不再被 30s 强行掐断。
- **三个分页格式化器严格 `<= budget` 兜底与目录尾注保护**：`formatIssueCommentsOutput`、`formatPrReviewCommentsOutput`、`formatCommitsOutput` 移除 `bodyBudget` 256 硬下限并补齐末尾严格字符预算截断（保尾部分页提示与 Markdown 代码围栏闭合）；`formatDirOutput` 改为截正文保 `entries omitted` 提示。
- **Raw 二进制回退体积保真与线性探针**：`readRawFileResponse` 仅在无压缩（缺失或 `identity`）`content-encoding` 时采信 `content-length` 为 `reportedSize`，并以 `probeScanned` 偏移将 8 KiB NUL 探针优化为严格线性扫描；200 回退优先保留权威 `record.size`，403 早停体积未知时由 `formatFileOutput` 渲染 `(binary file — content omitted)` 不再误报 `0 bytes`（保持 `output.schema` 零破坏）。
- **ETag 缓存权限/失效清理**：收到 `3xx` / `401` / `403`（非限流权限拒绝） / `404` / `410` 响应时立即清除对应旧 ETag 缓存条目（`403`/`429` 速率限流保留缓存以便恢复后命中免费 `304`），避免失效资源持续发送无意义 `If-None-Match`。
- **映射、URL 与参数边界加固**：
  - `mapContentData` 采样目录 `origin` 时跳过 `submodule`，避免外部子模块污染 GHE 目录链接；
  - `parseRepoArgs` 在换路径/换仓/切分支时清理旧 URL 行号锚点，在斜杠分支 `dir`/`tree` 覆写 `ref` 或换仓时清理残留 `path`/`ref`/`tag`；`parseGitArgs` 在显式覆盖 `ref` 或换仓时清理斜杠分支 URL 解析残留的 `path`/`ref`/`base`/`head`；
  - `formatCommitDetailOutput` 截断超长提交说明改用 `truncateMarkdownText` 保代码围栏闭合；`formatPrFilesOutput` 与 `formatReleasesOutput` 补齐空数组分支 `<= budget` 保护；
  - 全链路整数校验由 `Number.isInteger` 升级为 `Number.isSafeInteger`，拒绝 `1e25` 等超安全整数；
  - `inferWebOriginFromBaseUrl` 仅在 `api.` 之后仍含 `.` 时剥离前缀（保护 `https://api.local`）；`parseGithubUrl` 拒绝未放行域名时列出已配置白名单并提示 `allowedUrlHosts`；
  - 非法 `tokenEnv` / `ctx.credentials` Token 报错透出真实来源名（如 `environment variable GITHUB_TOKEN` / `ctx.credentials(GITHUB_TOKEN)`）而非内部 `tokenResolver`；
  - `presentReadCall` 工具卡片标题拼入关键定位符（`file o/r:path`、`pr o/r#42`、`compare o/r v1...v2`、`commit o/r@sha`、`release o/r@tag`）。

### 构建、CI/Release 与测试补强

- **清理重建与 `NodeNext` 声明实测**：`npm run build` 编译前先清空 `lib/` 防删除/重命名源码遗留僵尸产物；新增 `scripts/verify-dist-types.mjs`（`npm run typecheck:dist`）在真实 `moduleResolution: "nodenext"` 下验证外部消费方导入 `lib/index.d.ts` 零报错；`ci.yml`、`release.yml` 与 `prepublishOnly` 统一按 `typecheck → build → lib/ drift gate → typecheck:dist → test` 执行。
- **幂等安全发版与文档修正**：`release.yml` 固定 `softprops/action-gh-release` 至 `v2.6.2` commit SHA、移除先删后建非原子窗口并按 tag 是否含 `-` 自动设置 `prerelease`；修正中英文 README 顶部版本归属列表混写。
- **回归测试补齐（35 项全绿）与双模式实机验证**：新增 `lib/index.js` 动态导入与四工具注册冒烟、ETag LRU 第 6 次请求断言、`rethrowGithubToolError` 构造器漂移回退、`file()` 两跳共享超时 deadline、POSIX `tokenFile` `mkfifo`/`EACCES` 守卫及上述全部修复回归测试；已在真实 **DeepSeek Harness `0.4.0-rc.1`** 桌面端完成 **Standard 模式与 PTC 模式**（4 工具 + 严格 `output.schema`、`GITHUB_TOKEN` 热读取、`#L1C1-L15C20` 锚点与换路径清行号、跨工具指路与 `1e25` 拦截）及 `npm run test:live`（6/6，含真实 HTTP `304`）实机验证。

## 0.4.0

(2026-12-28) **架构大版本升级：拆分 `github_get` 为 3 个正交领域工具（共 4 工具：`github_search` / `github_repo` / `github_issue_pr` / `github_git`），重构核心层为 6 个模块化文件（含双端共享 `formatters.ts`），全面修复两轮白盒审计与独立复查发现的 29 项功能、安全、渲染、声明与 CI 缺陷**。

### Breaking Changes（0.3.x → 0.4.0 迁移指南）

- **工具拆分**：原 18 参、14 分支的单一 `github_get` 工具拆分为 3 个正交领域工具（搭配 `github_search` 共 4 个工具），大幅收紧参数与 DSH PTC `output.schema` 体积：
  - `github_repo`：`repo` / `tree` / `dir` / `file` / `releases` / `release`
  - `github_issue_pr`：`issue` / `issue_comments` / `pr` / `pr_files` / `pr_review_comments`
  - `github_git`：`commits` / `commit` / `compare`
  - 将某领域 URL 误传入其他工具时返回结构化 `GITHUB_BAD_REQUEST` 并精确指路目标工具名。
- **非 2xx 超限错误页语义统一**：非 2xx 响应体不再因超过上限而覆写为 `GITHUB_BAD_RESPONSE`，改为流式读取最多 `64 KiB`（`GITHUB_ERROR_BODY_MAX_BYTES`）后立即取消底层流，完整保留原始 HTTP 状态码映射（如 `429` `GITHUB_RATE_LIMITED`、`502` `GITHUB_API_ERROR`）。
- **`tokenFile` 失败策略收紧**：`ENOENT`/`ENOTDIR` 仍优雅回退环境变量或匿名，但非普通文件（目录/设备/FIFO/socket）与权限错误（`EACCES`/`EPERM`）改为 Fail-Closed 抛出 `GITHUB_BAD_REQUEST`。

### 核心重构与全量修复

- **模块化核心层**：将原单文件 `src/provider.ts` 与 `src/tools.ts` 拆分为 `src/types.ts`、`src/url.ts`、`src/http.ts`、`src/mappers.ts`、`src/provider.ts` 与双端共享 `src/formatters.ts`。
- **P1 功能修复**：
  - `formatPrFilesOutput` 在 `path` 过滤空页但 `hasMore: true` 时保留 `pass page: N+1` 翻页提示；
  - `inferWebOriginFromBaseUrl` 贯通 `mapTreeData` / `mapCompareData` / `mapContentData` / `mapFileData` 与 `file()`，修复 GHE 下 `tree`/空目录/`compare`/回退链接错指公网 `github.com`；
  - `file()` / `mapContentData` / `mapFileData` 统一使用 `encodePathSegments(ref)`，修复含 `/` 分支名生成的 GitHub 网页链接 404；
  - `parseGithubUrl` 支持现代带列号锚点 `#L10C1-L25C15` / `#L42C5`、文件提交历史 `/commits/<ref>/<path>`、评论锚点 `#discussion_rN` / `#issuecomment-N`，并拒绝 `/releases/download/...`、`/pull/N/commits` 与多余尾段；`parseRepoArgs` 实现 `startLine`/`endLine` 对称覆盖；
  - 401 报错删除不存在的 `GITHUB_TOKEN_FILE` 幽灵环境变量指引；
  - `formatIssueOutput`、`formatDirOutput`、`formatRepoOutput` 补齐严格字符上限截断保护；`githubFileOutput` 去除尾随 `\n` 哨兵行避免 `totalLines` 多算 1 行。
- **P2 安全与鲁棒性**：
  - `tokenFile` 改用 `O_RDONLY | O_NONBLOCK` + `fh.stat()` 检查 `isFile()` + 定长 `fh.read()`（兼消 TOCTOU、FIFO/设备文件挂起与 UTF-8 BOM），透传 `AbortSignal`；
  - `causeCode()` 深度解包 Node 22/24 双栈 `AggregateError.errors` 与多层 `cause`（优先识别 TLS 拦截码）；重试集移除 `ETIMEDOUT` / `UND_ERR_CONNECT_TIMEOUT` 并为 `file()` 多跳共享单次总超时 deadline；
  - `readRawFileResponse` 在流式读取前 8 KiB 确认非 UTF-16 BOM 且含 NUL 时立即取消流早停；`readResponseTextWithLimit` 改用流式 `TextDecoder` 降峰值内存；`decodeTextBytes` 剥离 UTF-8 BOM 并对 UTF-16 使用 `{ fatal: true }` + `\u0000` 校验；
  - `EtagLruCache` 修复资源涨超 2 MiB 或新 200 缺 ETag 时未清除旧缓存条目的 Bug；
  - `rethrowGithubToolError` 为 `HarnessError` 反射构造补齐 `try/catch` 与属性断言回退；`registerOptionalBundledSkill` 忽略外部 `candidate.locator` 仅读闭包 `skillFile`，支持 UTF-8 BOM 与多行 YAML `description:`；
  - 公网 UGC（Issue/PR/评论/Release/Commit/Search）剥离高危 Bidi/零宽控制字符并补充不可信外部数据边界提示（源码文件与代码 diff 原样保留）；`formatSearchOutput` 转义 `[` / `]`；diff 与 hunk 使用动态反引号围栏；评论与提交改为按条计预算并自动闭合被截断的代码围栏；`renderDiffFileBlocks` 按剩余有 patch 文件数动态分配配额。
- **P3 构建产物、CI 与文档闭环**：
  - `npm run build` 自动执行 `scripts/fix-dts.mjs` 将 `lib/*.d.ts` 中相对 `.ts` 扩展名改写为 `.js`，关闭 `sourceMap` 并从 `package.json` `files` 移除 154.5 kB 断链 `.js.map`；
  - `ci.yml` 增加 Node `[22, 24]` 矩阵与 `lib/` 未跟踪文件检测；`release.yml` 补齐 `lib/` 防漂移校验与 tag / `package.json` 版本一致性校验；`prepublishOnly` 串联 `typecheck` + `test` + `build`；
  - `scripts/live-contract.mjs` 实测拦截断言第 2 项确实发送 `If-None-Match` 且收到 HTTP `304`；统一 `cordis.patch.yml` 与双语 README 插件 `id: github`。

## 0.3.2

(2026-12-27) **安全加固（非回环明文 HTTP 凭据 Fail-Closed、`tokenFile` 展开 `~/` 与 4 KiB/单行校验、非 2xx 错误响应全链路 1 MiB 流式上限）、GHE `allowedUrlHosts` 配置贯通、UTF-16 BOM 解码、`#L` 行号锚点、同源 3xx 重命名提示与可选接入 DSH 原生 `ctx.skills` / `ctx.credentials`**。

### 安全与边界修复

- **非回环明文 HTTP + Token 改为 Fail-Closed 拒绝**：当已配置有效凭据且请求目标为非回环明文 `http://` 时，直接抛出结构化 `GITHUB_BAD_REQUEST` 并中止发包，杜绝静默降级为匿名请求；匿名访问 HTTP 反代与本地回环（`localhost` / `127.0.0.0/8` / `::1`）保持可用。
- **`tokenFile` 加固与 `~/` 路径展开**：修复 `tokenFile` 填 `~/...` 无法展开导致静默匿名的问题；新增 `GITHUB_TOKEN_FILE_MAX_BYTES`（`4 KiB`）文件体积上限，并对所有凭据来源统一校验单行可见 ASCII（阻断多行/空格/非 ASCII 污染 HTTP Authorization 头）。
- **JSON 路径非 2xx 错误响应 1 MiB 流式上限**：修复 `requestJsonWithHeaders` 对非 2xx 错误响应仍沿用 25 MiB 上限的漏洞，统一按 `GITHUB_ERROR_BODY_MAX_BYTES`（`1 MiB`）流式读取并在超限时立即取消底层流。
- **全入口参数清洗补全**：补齐 `parseGetArgs` 中 `file`/`dir` 的 `normalizeGitRef` 校验；`normalizeRepoPath` / `normalizeReleaseTag` / `normalizeGitRef` 统一拦截 ASCII 控制字符与反斜杠。
- **插件卸载即时清理 ETag 缓存**：`GithubApiProvider` 新增 `clearCache()`，在 `apply()` 中通过 `ctx.effect` 绑定卸载清理，防止热卸载后私仓响应滞留内存。

### GHE 闭环、真实 API 边界与 DSH 原生集成

- **新增可选配置 `allowedUrlHosts` 与 GHE origin 推导**：`Config` 暴露可选 `allowedUrlHosts: string[]` 并透传至 `github_get(url=...)` → `parseGithubUrl`；修复 `file()` 遇 403 `too_large` 回退 raw 流时硬编码 `https://github.com` 导致 GHE 丢 origin 的问题。
- **可选接入 DSH 原生 `ctx.skills` 与 `ctx.credentials`（零强依赖）**：
  - 当宿主挂载 `ctx.skills` 时，通过 `ctx.inject(['skills'], ...)` 以 `registerProvider`（`source: 'bundled'`、`rank: 600`）自动注册随包 `plugin-tool-github` 技能，不覆盖用户/项目级自定义技能；
  - 当宿主挂载 `ctx.credentials` 时，优先通过 `ctx.credentials.resolve(tokenEnv)` 热解析凭据，再回退 `process.env[tokenEnv]`，保持“存储层优先于环境变量”语义。
- **同源 HTTPS 3xx 提示、UTF-16 BOM 解码与 `#L` 锚点**：
  - 3xx 重定向继续默认拒绝跟随，但对同源 HTTPS 301/302/307/308 在报错中安全提示目标 `pathname`（便于 Agent 识别改名/迁移仓库），跨源与降级目标严格屏蔽；
  - `mapFileData` 与 raw 流回退识别并正确解码 UTF-16 LE/BE BOM 文本文件，不再误判为二进制；
  - `parseGithubUrl` 支持解析 `blob` 链接的 `#L10` / `#L10-L25` 行号锚点并自动映射为 `startLine`/`endLine`。

### 兼容性、CI 与测试

- **收紧 `engines.dsh` 下界**：`engines.dsh` 收紧至 `>=0.1.6-0 <0.5.0-0`（同步 `peerDependencies` 与 `package-lock.json`），精简 `package.json` `description` 至 ≤220 字符防索引截断。
- **CI 防漂移与契约测试**：`.github/workflows/ci.yml` 增加 `git diff --exit-code lib/` 校验；新增可选真实 API 契约脚本 `scripts/live-contract.mjs`（`npm run test:live`，6/6 通过）；离线单测扩充至 50 项，`npm run typecheck`、`npm run build`、`npm test` 全部通过；已在真实 **DeepSeek Harness `0.4.0-rc.1`** 桌面端完成 Standard 模式与 PTC 模式实机冒烟验证（搜索、目录树、发版、提交/单条提交、`#L` 行号锚点、连续复查及负面边界错误码均通过）。

## 0.3.1

(2026-12-27) **适配 DeepSeek Harness `v0.4.0-rc.1`，并加固非回环明文 HTTP 凭据保护、流式响应字节上限、`parseGithubUrl` 主机白名单、`/contents` HTTP 403 `too_large` raw 回退与 `file()` ref 校验**。

### DeepSeek Harness `v0.4.0-rc.1` 兼容升级

- **升级开发依赖与锁文件**：`devDependencies` 与 `package-lock.json` 升级至 `@deepseek-ai/dsh-{tools,system-prompt}@0.4.0-rc.1`、`@deepseek-ai/cordis@~4.3.0` 与 `@deepseek-ai/schemastery@~3.21.0`；`engines.dsh`（`>=0.1.0-0 <0.5.0-0`）与 `peerDependencies` 均完整覆盖 `0.4.0-rc.1`，运行期零破坏性变更。

### 安全与稳定性加固

- **HTTPS 凭据约束**：新增并导出 `isCredentialSafeUrl` / `isLoopbackHostname`，仅对 HTTPS 或本地回环地址（`localhost` / `127.0.0.0/8` / `::1`）附带 `Authorization` 头，杜绝非回环明文 HTTP `baseUrl` 外泄 Token。
- **全链路流式响应体硬字节上限**：新增并导出 `GITHUB_JSON_RESPONSE_MAX_BYTES`（`25 MiB`），同时对错误响应体实施 `1 MiB` 流式上限保护，先校 `Content-Length` 再流式累加，超限时立即取消底层流防 OOM。
- **`parseGithubUrl` 默认主机白名单**：新增并导出 `GITHUB_DEFAULT_ALLOWED_URL_HOSTS` 与 `ParseGithubUrlOptions`，默认仅允许 `github.com` / `www.github.com`，支持通过 `options.allowedHosts` 显式放行 GitHub Enterprise 主机。
- **`/contents` HTTP 403 `too_large` 回退与 `ref` 校验**：当 `/contents` 对大文件直接返回 HTTP 403 `too_large` 时自动回退 `application/vnd.github.raw+json` 流式读取（保留 `5 MiB` 上限与二进制 NUL 探测）；`file()` 入口对 `ref` 强制执行 `normalizeGitRef` 校验阻断非法穿越。

### 工程、文档与测试

- 更新双语 README 与 `RELEASE.md`；离线单测扩充至 41 项（新增 HTTPS 凭据保护、25 MiB 流式响应上限与取消流、`parseGithubUrl` 主机白名单与 GHE `allowedHosts`、HTTP 403 `too_large` raw 回退及 `file()` 非法 `ref` 阻断回归用例），`npm run typecheck`、`npm run build`、`npm test`、`npm audit`（0 漏洞）全部通过。

## 0.3.0

(2026-12-25) **全面补齐 PR 审查、提交历史、版本对比与递归目录树能力，新增 `file` 行号截取与 >1MB raw 流式回退、有界 `ETag` 304 省配额缓存、`tokenFile` 热读取及 403 主限流精确归类**。

### 新增只读能力与工具增强

- **`github_get` 新增 7 种 `kind`**：
  - `pr`：拉取 PR 专属元数据（`base`/`head` 分支与 SHA、draft/merged 状态、增删行数、改动文件数、issue/行内评论数）；
  - `pr_files`：分页拉取改动文件清单与受控 patch（支持 `path` 前缀过滤，自动跳过锁文件、minified 与二进制文件 patch）；
  - `pr_review_comments`：分页拉取行内代码评审评论（含文件路径、行号、`diffHunk` 与 reactions，补齐 `issue_comments` 盲区）；
  - `commits` / `commit`：支持按 `ref`/`path`/`author`/`since`/`until` 分页查提交历史，以及读取单条 commit 完整说明与受控文件 diff；
  - `compare`：支持 `base...head` 两版本/分支提交与文件变更对比（含 `normalizeGitRef` 路径穿越阻断）；
  - `tree`：通过 `/git/trees/{ref}?recursive=1` 一次请求查看全仓骨架，支持 `path` 前缀与 `maxDepth`（1–20）过滤。
- **`github_get(kind="file")` 按行读取与 1–5 MB 文本回退**：支持可选 1-based `startLine`/`endLine` 按行截取并附带 `L<n>:` 行号；当 `/contents` 因超 1 MB 省略 base64 正文且文件体积 `<= 5 MB` 时，自动走 `Accept: application/vnd.github.raw+json` 实时流式上限读取并保留二进制 NUL 探测保护。
- **URL 快捷解析与搜索排序**：`github_get` 支持可选 `url` 参数自动解析仓库/Issue/PR/PR files/commit/commits/compare/blob/tree/releases 网页链接；`github_search` 新增可选原生 `sort` 与 `order`（`desc`/`asc`）参数并在代码搜索项补齐 `repository` 字段。

### 省配额缓存、热凭据与错误语义

- **有界 `ETag` / `If-None-Match` 条件缓存**：对 `/repos/*` GET 请求默认启用进程内有界 LRU ETag 缓存（上限 100 条 / 12 MiB，按认证指纹 + `Accept` + URL 隔离），复查未变更资源命中 `304 Not Modified` 不消耗 GitHub API 速率配额。
- **`tokenFile` 与 `tokenEnv` 热读取**：`Config` 新增可选 `tokenFile`（每次请求异步热读取，优先于 `tokenEnv`），且 `tokenEnv` 改为每次请求动态读取，轮换 Token 无需重启宿主。
- **403 主/次级速率限流精确归类**：当 GitHub 返回 HTTP 403 且 `x-ratelimit-remaining: 0`、携带 `Retry-After` 或返回主/次级限流提示时，精确归口为 `GITHUB_RATE_LIMITED`；普通权限/访问拒绝仍归 `GITHUB_FORBIDDEN`。

### 工程、文档与测试

- 更新 `cordis.patch.yml`、`skills/plugin-tool-github/SKILL.md`（保持 `<1.5 KB`）及双语 README；离线单测扩充至 37 项（覆盖全部 7 种新 `kind`、按行截取与 raw 回退、ETag 304 复播、403 限流归类、`tokenFile` 热读取、`parseGithubUrl` 与 `normalizeGitRef`），`npm run typecheck`、`npm run build`、`npm test` 全部通过。

## 0.2.7

(2026-12-24) **适配 DeepSeek Harness `v0.4.0-alpha.1`、收紧 `GithubErrorCode` 强类型错误码联合、补齐运行时自解释提示并大幅精简运行期 `SKILL.md`**。

### DeepSeek Harness `v0.4.0-alpha.1` 兼容升级

- **放宽宿主与 npm 版本门禁**：`package.json` 的 `engines.dsh` 升级为 `">=0.1.0-0 <0.5.0-0"`（覆盖 0.1.0–0.4.x 并在 `0.5.0` 破坏性大版本拦截）；`@deepseek-ai/dsh-tools` 与 `@deepseek-ai/dsh-system-prompt` 的 `peerDependencies` 上界升至 `<0.5.0-0` 并补齐 `>=0.3.1-0` / `>=0.4.0-0` 分支；`@deepseek-ai/cordis` 与 `@deepseek-ai/schemastery` 分别追加 `>=4.2.2-alpha.0 <5.0.0` 与 `>=3.20.2-alpha.0 <4.0.0` 分支，兼容 `0.4.0-alpha.1` 的 patch 预发布 vendor 包。
- **升级开发依赖与锁文件**：`devDependencies` 与 `package-lock.json` 升级至 `@deepseek-ai/dsh-{tools,system-prompt}@0.4.0-alpha.1`、`@deepseek-ai/cordis@~4.2.2-alpha.3` 与 `@deepseek-ai/schemastery@~3.20.2-alpha.3`；经对照 `0.3.0-rc.5` 与 `0.4.0-alpha.1` 上游全部 29 项升级指南与核心 SDK 源码核验，插件运行时代码零破坏性改动。

### 强类型错误码、运行时自解释提示与 Skill 精简

- **强类型错误码联合**：`src/types.ts` 新增并导出 `GITHUB_ERROR_CODES`（全部 11 个错误码常量）与 `GithubErrorCode` 联合类型，`GithubError.code` 从宽泛 `string` 收紧为 `GithubErrorCode`（并在 `src/index.ts` 重新导出）。
- **运行时自解释错误提示**：`GITHUB_TLS_UNTRUSTED` 补齐严禁将 `NODE_OPTIONS` / `NODE_EXTRA_CA_CERTS` 写入 `~/.dsh/.env` 的警告；`GITHUB_UNAUTHORIZED` 附带 `~/.dsh/.env` 只读 `GITHUB_TOKEN` 配置指引；`release()` 省略 `tag` 遇 404 时在 `GITHUB_NOT_FOUND` 中附带 `use kind="releases" if the repo only has pre-releases` 提示。
- **精简运行期 `SKILL.md`**：`skills/plugin-tool-github/SKILL.md` 删除与 `defineTool` 重复的工具参数清单、与运行时消息重复的 11 行错误码表及历史测试履历，由 6.7 KB 压缩至 1.4 KB（降幅 80%），仅保留检索/发版跨工具策略与“禁止匿名直连 `api.github.com`”越界回退红线。

### 文档与防漂移单测

- **补充 Chat 模式工具白名单说明**：在双语 README 中明确注明自 DSH `0.3.0-rc.3` 起内置聊天模式（Chat mode）仅放行 `web_search` 与 `web_fetch`，第三方插件工具需在标准模式（Standard mode）或 PTC 模式中使用。
- **加固契约与回归单测**：`tests/github.test.ts` 扩充至 33 项，新增 `GITHUB_ERROR_CODES` 全量 11 项双语 README 覆盖巡检、`package.json` / `package-lock.json` 门禁一致性校验、精简 Skill 核心策略与体积校验，以及 TLS/401/无 tag release 404 自解释提示回归测试；针对 `@deepseek-ai/*@0.4.0-alpha.1` 运行 `npm run build`、`npm run typecheck`、`npm test`（33/33）全部通过。

## 0.2.6

(2026-12-13) **`github_get` 新增 `releases` / `release` 只读能力（复用认证与限流保护）并补齐 Skill 越界回退规范**。

### 新增能力

- **`github_get` 新增 `kind="releases"`**：分页拉取仓库 Release 列表（倒序、含 pre-release，默认 `perPage=10`、上限 50），复用 HTTP `Link` 头分页判定，渲染精确 UTC 时间戳（`YYYY-MM-DD HH:mm UTC`）、发布状态、摘要与字符预算截断提示。
- **`github_get` 新增 `kind="release"`**：按可选 `tag` 读取单条 Release 完整说明与资产清单（省略 `tag` 时请求 `/releases/latest`）；`normalizeReleaseTag` 在工具入口与 Provider 双层阻断空段、`.`、`..` 路径穿越并逐段编码（兼容含 `/` 或 `#` 的标签）。
- **系统提示词与 Skill 同步强化**：`tool:github` 提示词与 `skills/plugin-tool-github/SKILL.md` 补齐 `releases` / `release` 调用流程，明确列出未覆盖资源（`tags`、`commits`、`compare`、PR diff）的回退策略并严禁匿名裸连 `api.github.com` 触发 60 次/小时共享 IP 限流。

### 工程与测试

- 离线单测扩充至 32 项（覆盖 `mapReleaseData` / `mapReleasesData`、`Link` 头分页、`normalizeReleaseTag` 路径穿越拦截、`provider.releases()` / `release()` 路由、UTC 渲染与字符预算截断、以及 `ctx.tools.execute()` 端到端回归），同步双语 README 与防漂移校验。

## 0.2.5

(2026-12-12) **全面收口 DeepSeek Harness v0.3.0-alpha.1 兼容契约（`engines.dsh`、`HarnessError` 错误贯通、`SECTION_ORDERS` 对齐）与 Provider/工具边界加固**。

### DSH 契约与兼容门禁

- **声明 `engines.dsh` 与精确 prerelease `peerDependencies`**：在 `package.json` 新增 `engines: { dsh: ">=0.1.0-0 <0.4.0-0", node: ">=22.0.0" }`，明确覆盖 0.1.0–0.3.x 并在 `0.4.0` 破坏性更新时由宿主门禁拦截；修正 `peerDependencies` 覆盖已验证预发布版本线并设明确上界。
- **贯通 DSH `HarnessError` 与 `[CODE]` 模型可见错误码**：工具出口新增 `rethrowGithubToolError`，通过 `Object.getPrototypeOf(ToolArgsError)` 零新增强依赖对接 DSH `HarnessError`（`ctx.tools.execute()` 稳定产出 `result.error.info = { name: 'GithubError', code }`，同时在模型文本前附带 `[CODE]` 前缀），且原样透传 `AbortError`/取消原因不被误包装。
- **对齐系统提示词 `SECTION_ORDERS` 与工具卡片语义**：`tool:github` 的 `order` 由 `112` 调整至 `2160`（位于 `TOOL_WEB_FETCH (2100)` 与 `TOOL_LSP (2200)` 之间，避免排在 Plan/Team/PTC 核心策略之前）；`github_get` 的 `presentCall.kind` 调整为 `'read'`。

### 健壮性与边界修复

- **`searchMaxPerPage` 边界保护**：`Config.searchMaxPerPage` 补充 `.max(100)` 约束；当配置 `searchMaxPerPage < 10` 时，`github_search` 默认 `perPage` 自动收敛为 `Math.min(10, searchMaxPerPage)` 并同步参数描述。
- **网络读取与资源释放加固**：`response.text()` 纳入 `try/catch`（仅外部取消透传，其余网络读异常归口 `GITHUB_REQUEST_FAILED`）；`response.body?.cancel()` 统一 `.catch()` 防未捕获 rejection。
- **入参、编码与企业版兼容加固**：`GithubApiProvider.issue()` / `issueComments()` 校验数字参数（非法抛 `GITHUB_BAD_REQUEST`）；`dir()` 遇单个文件改抛 `GITHUB_BAD_REQUEST`；`mapFileData` 拒绝非 `base64` 编码或纯空白 base64 的非空文件（抛 `GITHUB_FILE_TOO_LARGE`）；`mapContentData` 从 `entries` 的 `html_url` 提取并保留企业版 GHE `origin`；HTTP 422 提示通用化；`provider.ts` 复用 `safeSlice` 防代理对截断；`configured()` 与 `GITHUB_TOKEN` 环境变量统一 `.trim()`。

### 工程与测试

- **类型检查覆盖测试代码**：新增 `tsconfig.typecheck.json` 覆盖 `src/` 与 `tests/`；`@types/node` 升级至 `^24.19.5` 并同步 `package-lock.json`；`cordis.patch.yml` 归一化 LF 行尾并补全注释；清理 `RELEASE.md` 本机路径并按发布门禁重写；修正英文 `README.md` 底部相对死链并增强防漂移测试。
- 离线单测扩充至 27 项，`npm run typecheck`、`npm run build`、`npm test`（27/27）全部通过。

## 0.2.4

(2026-12-12) **适配 DeepSeek Harness v0.3.0-alpha.1（执行主机声明、系统提示词退役文案与可组合工具注册表测试桩）并收口工程与测试规范**。

### DSH v0.3.0-alpha.1 适配

- **声明 `github_search` 与 `github_get` 为 `host: 'independent'`**：在 `src/tools.ts` 中补充 `host: 'independent'`，兼容 `v0.3.0-alpha.1` 的远端 SSH 执行主机（`exec-host`），避免在远端主机工作区调用网络检索工具时被拒绝（`HOST_UNSUPPORTED`）；旧版 0.1.x–0.2.x 宿主忽略该字段，保持单包全线兼容。
- **系统提示词补充 `retirement` 与 `interpolate: false`**：`src/index.ts` 的 `ctx.systemPrompt.section()` 新增 `retirement` 退役通知文案并显式声明 `interpolate: false`，插件热禁用或卸载时向已有会话发出清晰退役通知，并避免后续文案意外触发 0.3.0 严格模板插值校验。
- **升级依赖、测试桩与 CI/Release 工作流**：`devDependencies` 与锁文件升级至 `@deepseek-ai/*@0.3.0-alpha.1`、`@deepseek-ai/cordis@~4.2.0-alpha.4`、`@deepseek-ai/schemastery@~3.20.0-alpha.4`；`peerDependencies` 兼容 prerelease 版本；测试桩迁移至 `NativeToolRegistry`（`ctx.tools.setRoot` / `getAll` / 批处理 `execute`）与 `sessionProjections`；`ci.yml` 与 `release.yml` 统一升级至 Node 24，新增 `.gitattributes` 统一 LF 行尾。

### 工程清理与验证

- **清理冗余开发依赖与测试 Mock**：移除 `package.json` 与 `package-lock.json` 中未使用的 `tsdown`（实际构建由 `tsc -p tsconfig.json` 完成）；测试中全部 `mockResolvedValue` 替换为每次返回新 `Response` 的 `mockImplementation`。
- 离线单测扩充至 21 项（新增 `retirement` 卸载退役通知与 `ctx.tools.setHosts()` 远端主机跳过 `HOST_UNSUPPORTED` 回归测试），`npm run typecheck`、`npm run build`、`npm test`（21/21）全部通过。

## 0.2.3

(2026-12-07) **统一工具入口参数校验为结构化 `GITHUB_BAD_REQUEST`、修复 npm 线上首页默认展示中文页并全面同步双语文档**。

### 修复与加固

- **工具入口参数校验统一抛结构化 `GITHUB_BAD_REQUEST`**：`src/tools.ts` 中 `assertCleanPath`、`parseGetArgs` 与 `parseSearchArgs` 引入 `GithubError`，对非法 `owner` / `repo` / `path`（含 `.`、`..`、空段）及其他非法入参统一抛出 `new GithubError(..., 'GITHUB_BAD_REQUEST')`，与 `GithubApiProvider` 层保持完全一致，并新增工具入口端到端路径拦截与 `.code === 'GITHUB_BAD_REQUEST'` 回归测试。
- **修复 npm 线上首页默认命中 `README.zh.md`**：将中文文档迁至 `docs/README.zh.md`（规避 npm-packlist 自动强制打包根目录 `README*` 导致 `readmeFilename` 选中中文页），从 `package.json` 的 `files` 中移除 `README.zh.md`，并将英文 `README.md` 顶部的中文文档与 Changelog 链接改为 GitHub 绝对 URL，确保 npm 包首页稳定展示英文 `README.md` 且全部链接可正常跳转。

### 文档与测试同步

- **同步中英文 README**：移除英文 `README.md` 残留的旧技能名 `plugin-web-github`，统一为单份 `plugin-tool-github`；补齐双语错误码表（新增 `GITHUB_RATE_LIMITED`、`GITHUB_BAD_REQUEST` 并修正 `GITHUB_BAD_RESPONSE` 仅对应 HTTP 2xx 非 JSON 响应的语义）；更新测试计数为 19 项并补齐兼容性表至 `0.2.3`（涵盖 `0.2.0-rc.2`）。
- **防漂移断言**：单元测试自动校验 `package.json`、`CHANGELOG.md`、`SKILL.md` 版本一致，且核对双语 README 与 `package.json` 的打包清单不漂移。

### 验证

- `npm run typecheck`、`npm run build`、`npm test`（19/19）全部通过。

## 0.2.2

(2026-12-07) **安全加固（阻断 `..` 路径穿越）、HTTP 429 与非 JSON 错误页语义保留、Search 1000 条上限与 `symlink`/`submodule` 支持**。

### 安全与修复

- **阻断 `..` 路径穿越（P0）**：`parseGetArgs` 与 `GithubApiProvider` 双层拒绝 `owner` / `repo` 为 `.` 或 `..`，并拒绝 `file` / `dir` 的 `path` 中包含空段、`.` 或 `..`（抛 `GITHUB_BAD_REQUEST`），彻底防止通过 `../` 逃逸 `/repos/{owner}/{repo}` 边界或反代前缀。
- **HTTP 429 二级限流专有错误码**：新增 `GITHUB_RATE_LIMITED`（HTTP 429），在 403/429 错误中统一解析并透出 `retry-after` 与 `x-ratelimit-remaining` / `x-ratelimit-reset`。
- **反代非 JSON 错误页保留 HTTP 状态语义**：非 2xx 响应即使返回 HTML 错误页（如反代 404 / 502 / 503）也不再被覆盖为 `GITHUB_BAD_RESPONSE`，而是提取文本摘要并保留原始 HTTP 状态映射（如 404 → `GITHUB_NOT_FOUND`）。
- **Search 1000 条硬上限与 Issue 描述折叠**：`mapSearchData` 遵循 GitHub Search API 前 1000 条硬上限计算 `hasMore`，避免翻页撞 422；折叠并截断 Issue 正文空白与换行，防止破坏 Markdown 列表结构与撑爆 JSON 载荷。
- **识别 `symlink` 与 `submodule`**：`mapFileData` 遇到符号链接或 Git 子模块时返回明确的目标路径/子模块 URL 说明，不再误报 `GITHUB_FILE_TOO_LARGE`。
- **精确分页与 UTF-16 安全截断**：`issueComments` 优先依据 HTTP `Link` 头判定 `hasMore`（消除刚好满页时的多余空翻页）；新增 `safeSlice` 防止截断位置切开 UTF-16 代理对（emoji/扩展汉字）；`perPage` 参数描述动态提示当前上限。
- **同步更新 `SKILL.md` 与版本一致性单测**：补齐新错误码表，并在单元测试中自动校验 `package.json`、`CHANGELOG.md` 与 `SKILL.md` 版本号一致性。

### 验证

- `npm run typecheck`、`npm run build`、`npm test` 全部通过。

## 0.2.1

(2026-12-06) **修复空文件误报与 Issue 编号丢失，新增二进制文件保护与瞬断自动重试**。

### 修复与优化

- **修复空文件误报 `GITHUB_FILE_TOO_LARGE`**：读取 0 字节文件（如 `__init__.py`、`.gitkeep`）时不再因 `content: ""` 被误判为超过 1MB，正常返回空正文。
- **修复 Issue 搜索结果缺少编号**：`mapSearchData` 保留 `number`，`formatSearchOutput` 规范输出 `[#<number> <title>](url)`，方便模型直接跟进调用 `github_get(kind="issue", number=...)`。
- **新增二进制文件保护与 `record.html_url` 优先**：检测到 NUL 字节时标记 `isBinary: true` 并省略正文，避免乱码撑爆上下文；文件链接优先采用 API 返回的 `html_url`（兼容 GitHub Enterprise）。
- **瞬时网络断连自动重试**：对幂等 GET 请求遇到的 `ECONNRESET` / `ETIMEDOUT` / `EPIPE` / `UND_ERR_SOCKET` 自动短退避重试一次，提升弱网与代理环境稳定性。
- **清理多余的 `tsdown` 构建步骤**：`build` 统一为 `tsc -p tsconfig.json`，消除无关配置警告；同步完善 `skills/plugin-tool-github/SKILL.md`。

### 验证

- `npm run typecheck`、`npm run build`、`npm test`（13/13）全部通过。

## 0.2.0

(2026-12-03) **补齐代码搜索、目录列表与 Issue 评论读取，并修复反代路径前缀与限流透出**。

### 新增与优化

- **`github_search` 支持 `kind="code"` 代码搜索**：补齐此前文档提及但未实现的 `/search/code` 接口（配置 `GITHUB_TOKEN` 后可用），并返回代码片段摘要（`text-match`）。
- **`github_get` 支持 `kind="dir"` 目录列表，并修复读目录误报 `GITHUB_FILE_TOO_LARGE`**：当 GitHub `contents` 接口返回目录数组时，不再因缺少 `content` 字段而误抛「文件超过 1MB」；显式 `kind="dir"`（`path` 可选，默认仓库根目录）或 `kind="file"` 指向目录时均返回规范目录清单。
- **`github_get` 支持 `kind="issue_comments"`**：分页读取 Issue/PR 讨论评论（支持 `page` / `perPage`，默认每页 20 条，单次输出上限 60000 字符）。
- **兼容带路径前缀的 `baseUrl` 反代**：用 `buildApiUrl()` 替代 `new URL(path, baseUrl)`，不再截断 `https://proxy.example/https://api.github.com` 这类反向代理前缀。
- **403 限流头透出**：HTTP 403 错误消息中自动附带 `x-ratelimit-remaining` 与 `x-ratelimit-reset` 重置时间，便于区分速率耗尽与权限不足。

### 文档与技能

- **技能精简为 1 份**：将 `plugin-web-github` 中必要的凭据、TLS 中间层排查与完整错误码表精炼合并进 `skills/plugin-tool-github/SKILL.md`，移除冗余的 `skills/plugin-web-github/`，并补全 `code`、`dir`、`issue_comments` 说明。
- README（中英）同步更新工具说明、单技能说明与测试计数（8 → 10）。

### 验证

- `npm test`：10 项离线测试全过（新增代码搜索/目录/评论映射、参数校验、反代前缀与 403 限流头测试）。
- `npm run typecheck` 与 `npm run build` 通过。

## 0.1.6

(2026-10-15) **TLS 中间层不再伪装成 `fetch failed`**:新增错误码 `GITHUB_TLS_UNTRUSTED`。
成功路径、配置键、工具签名一律未动 —— 改的只是失败时的映射。

### 起因(实测,不是假想)

本机装了 Watt Toolkit 的 GitHub 加速:它改 hosts 把 `api.github.com` 指向 `127.0.0.1`,再在本地
443 做 TLS 中间人重签(根证书 `CN=SteamTools Certificate`,安装在 Windows 证书库里)。浏览器与
`curl` 一切正常,插件却每次都只报:

    github request failed: TypeError: fetch failed

而真正的原因被 undici 包在两层 `cause` 里,`String(cause)` 恰好丢掉:

    TypeError: fetch failed
      cause: Error: unable to verify the first certificate
        code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'

Node 与 Electron 只信内置 CA 清单、不读系统证书库 —— 这个不对称让「证书被中间人重签」成了唯一
一种错误信息完全指向不了原因的失败。当时靠 `curl --resolve`、`Test-NetConnection` 与
`tls.connect` 逐个排除才定位到证书,代价四五个回合。

### 改了

- 失败时提取 `cause.cause.code`;命中 8 个证书类错误码(`UNABLE_TO_VERIFY_LEAF_SIGNATURE`、
  `UNABLE_TO_GET_ISSUER_CERT_LOCALLY`、`SELF_SIGNED_CERT_IN_CHAIN`、`DEPTH_ZERO_SELF_SIGNED_CERT`、
  `CERT_HAS_EXPIRED` 等)时报 `GITHUB_TLS_UNTRUSTED`,消息里直接说明「连接被中间人重签 + 本运行时
  只信内置 CA」,并给出两条出路(让运行时信任该根 CA / 把 `baseUrl` 指到自有端点)。
- 其余传输失败仍是 `GITHUB_REQUEST_FAILED`,但消息里带上底层 code(如 `[ECONNREFUSED]`)。

### 文档

- `plugin-web-github` 的「环境相关」整节重写:症状、成因、判定、两条出路,并**明确警告
  `NODE_OPTIONS` / `NODE_EXTRA_CA_CERTS` 只能由启动环境导出、不能写进 `~/.dsh/.env`** ——
  `.env` 层禁止启动期变量,`readEnvLayer` 会直接 fatal,整个 app 停在启动阶段(真踩过,记档)。
- `plugin-tool-github` 的网络失败条目改为指向上述排查,并拆出 `GITHUB_TLS_UNTRUSTED` 的处置。
- README(中英)错误码表各补一行,测试条数 7 → 8。

### 验证

- `npm test`:8 项全过(新增一项:同一段代码在 `UNABLE_TO_VERIFY_LEAF_SIGNATURE` 下报
  `GITHUB_TLS_UNTRUSTED`、在 `ECONNREFUSED` 下仍报 `GITHUB_REQUEST_FAILED`;HTTP 全部 mock,
  离线可跑)。
- `npm run typecheck` 通过。
## 0.1.5

(2026-09-30) 在 **DeepSeek Harness 0.2.0-rc.2** 上验证通过 —— 也就是**官方桌面端内置的那个
运行时**(macOS/Windows 桌面端自带 dsh 运行时与插件管理,不再需要另装 Node 或 pnpm)。
**运行时代码零改动**;本版只是把 `devDependencies` 指向 `@deepseek-ai/*@0.2.0-rc.2`,让
`npm run typecheck` 从此就是对桌面端运行时的真实兼容性验证。

### 为什么可以断定兼容

逐个包比对过 0.1.7-rc.2 与 0.2.0-rc.2 的源码,本插件用到的接口一处没变:
`@deepseek-ai/dsh-tools`(defineTool、`ctx.tools.register`)、`@deepseek-ai/dsh-system-prompt`
(`section`)零改动。本插件的两个工具都是纯读取型、不注入上下文,因此也避开了 0.2.0
在会话/消息投影方向上的所有改动。

### 验证

- `npm run typecheck`:针对 `@deepseek-ai/*@0.2.0-rc.2` 通过。
- `npm test`:7 项全过(HTTP 全部 mock,离线可跑)。
- `npm run build`:产物随本提交更新。
- 依赖面:`dsh-tools@0.2.0-rc.2` 要求 `@deepseek-ai/cordis ~4.0.4`,本插件声明
  `>=4.0.0` 且 devDeps 用 `4.0.4`,满足。

### 桌面端注意事项

桌面端用**同一套 profile 机制**(`~/.dsh`)加载外部插件,因此本插件照常出现在它的插件管理里;
它默认监听 **19387** 而不是 Web 的 3080,但本插件不碰宿主端口,无需配置。

## 0.1.4

(2026-09-28) 在 **DeepSeek Harness 0.1.7-rc.2** 上完成验证:**运行时代码无需任何改动**。
本插件只使用 `defineTool`、`ctx.tools.register` 与 `ctx.systemPrompt.section`,0.1.7 对这三个
接口只有增量改动(新增可选的 `projectContent` / `deferLoading` / `displayReason`);
`typecheck`、`build` 与 7 项测试全过,`github_search` 与 `github_get` 已在 0.1.7-rc.2 上实测。

### 兼容性
- `devDependencies` 指向 `@deepseek-ai/*@0.1.7-rc.2`:因此 `npm run typecheck` 本身就是对
  0.1.7 的真实兼容性验证。`peerDependencies` 保持 `>=0.0.1-rc.1` 之类的下界不变 ——
  本插件在 0.1.0–0.1.7 各线上都能用。
- 0.1.7 的破坏性改动集中在别处(消息来源 kind、`tool-result` 块与 `tool` 角色、工具结果内容
  投影),本插件的两个工具都是纯读取型、不注入上下文,因此不受影响。

### 实测(0.1.7-rc.2)
- `github_search`(repositories / issues 两种 kind)与 `github_get`(repo / file;
  issue 走同一路径)实测可用。
- 匿名速率上限与 token 加成不变(每 IP 每小时 60 → 5000 次);token 从 `GITHUB_TOKEN`
  环境变量读取(通常写在 `$DSH_HOME/.env`,由 launcher 注入进程环境)。

### 文档与技能
- README(中英)按 DSH Sidebar 同一套门面重构:顶部语言互链与 Changelog/Releases 入口、
  兼容性提示与免责声明、安装/配置/工具与错误码/技能/安全/开发分节、版本对照表。
- 两个 `SKILL.md` 按**独立插件**的真实架构重写。原先它们描述的是内置包时代的宿主服务
  (`ctx.github`、provider 选择键、credentials seam、`GITHUB_PROVIDER_*` 错误码)——
  这些随内置包一起移除了,照旧文档排查会得出错误结论。现在:提供方 `GithubApiProvider`
  随插件加载、不发布服务;凭据只有「字面量 `token` → `process.env[tokenEnv]`」两步;
  配置键以插件 Config schema 为准;错误码表按源码逐个核对,并补上 1MB 文件边界与
  fake-IP/TUN 代理下「curl 失败但 Node fetch 正常」的判断提醒。
- 新增 `RELEASE.md`(发布指南)与 `.github/workflows/release.yml`(tag 驱动的发布流程)。

### 测试
- `npm test`:7 项全过(HTTP 全部 mock,离线可跑)。
- `npm run typecheck`:针对 `@deepseek-ai/*@0.1.7-rc.2` 通过。
- `npm run build`:产物(`lib/`、`dist/`)已随本次提交更新。

## 0.1.3

(2026-09-22) 在 DeepSeek Harness 0.1.6-alpha.2(Typert API Gateway)上验证:无需改代码
(本插件不使用 typert codec API)。随后修复 `package.json` 带 BOM 导致 harness 解析插件清单
JSON 失败的问题。

## 0.1.2

(2026-09-20) 两处取回修复:
- **文件路径逐段 URL 编码**:含空格、中文、`#`、`?` 的文件名不再请求失败。
- **ref 感知的 `htmlUrl`**:指定 `ref` 时返回的链接指向该分支/标签版本,而不是固定的 HEAD。

## 0.1.1

(2026-09-16) 包名改为 `dsh-plugin-github`;修复 README 编码;加入 CI(install / test /
typecheck / build,Node 22)。

## 0.1.0

(2026-09-15) 首个版本:`github_search`(仓库与 issue/PR 搜索,GitHub 原生搜索语法)与
`github_get`(仓库元数据、issue/PR 正文、文件解码内容)两个工具,REST 提供方、
拒绝重定向、可选只读 token。
