# dsh-plugin-github

**简体中文** | [English](../README.md) · [更新日志](../CHANGELOG.md) · [下载](https://github.com/moxingovo/dsh-github/releases)

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 打造的 **GitHub 检索插件**。
安装后 Agent 获得 **4 个正交只读工具**：

- `github_search` —— 用 GitHub 原生搜索语法查找仓库、issue/PR 与代码（`code` 需配置 token，支持 `sort`/`order`，例如 `repo:vercel/next.js is:issue`、`agent harness language:typescript`）。
- `github_repo` —— 通过 `kind` + `owner`/`repo` 或快捷 `url` 读取仓库结构、文件与发版：仓库元数据（`repo`）、递归目录树（`tree`，支持 `path`/`maxDepth`）、目录列表（`dir`）、文件解码内容（`file`，支持 `startLine`/`endLine` 按行截取、`#L10-L25`/`#L10C1-L25C15` 链接锚点、UTF-8/UTF-16 BOM 解码及 1–5 MiB raw 流式回退与二进制早停；路径是目录时自动列目录）、Release 分页列表（`releases`）或单条 Release 详情（`release`）。
- `github_issue_pr` —— 通过 `kind` + `owner`/`repo` + `number` 或快捷 `url` 审查 Issue、PR 与讨论：Issue/PR 正文（`issue`）、主楼评论分页（`issue_comments`）、PR 元数据（`pr`）、PR 改动文件与受控 diff（`pr_files`，跳过锁文件/二进制并保留空页翻页提示）及行内代码评审评论（`pr_review_comments`）。
- `github_git` —— 通过 `kind` + `owner`/`repo` 或快捷 `url` 追踪 Git 历史与版本对比：提交历史（`commits`，支持 `/commits/<ref>/<path>` 链接与 `author`/`since`/`until`）、单条提交详情（`commit`）及两版本/分支对比（`compare`）。

默认匿名可用（每 IP 每小时 60 次，内置有界 `ETag`/`304` LRU 缓存复查不扣配额）。配置只读 fine-grained token 后解锁代码搜索并提升到每小时 5000 次。只读设计：插件不会创建 issue、发评论或写代码。

> 非官方社区插件，与 DeepSeek、GitHub 官方均无关。
>
> **Harness 兼容性**：**0.4.2** 已针对 **DeepSeek Harness `0.4.1-alpha.1`**（`@deepseek-ai/dsh-{tools,system-prompt}@0.4.1-alpha.1`、`@deepseek-ai/cordis@4.3.1-alpha.1`、`@deepseek-ai/schemastery@3.21.1-alpha.1`）完成全量类型检查（含 `tests/`）、清理构建 + 严格 `NodeNext`（`skipLibCheck: false`）消费方 `.d.ts` 声明校验与 35 项离线单测/集成测试，并声明 `engines.dsh: ">=0.1.6-0 <0.5.0-0"` 覆盖 0.1.6–0.4.x 范围；完全一致的运行时代码已在真实 **DeepSeek Harness Desktop `0.4.1-alpha.1`**（PTC 模式，全 4 工具与 `ctx.skills` 自动注册 `plugin-tool-github` 通过）及 `0.4.0-rc.1`（Standard/PTC 双模式 + `npm run test:live` 真实 HTTP `304` 命中）完成真网实机验证；本系列早期插件版本（**0.3.2**、**0.2.0–0.2.6**）亦在真实 DeepSeek Harness 宿主（**0.4.0-rc.1**、**0.2.2-rc.5**、**0.2.0-rc.2**、**0.1.7-rc.2**、**0.1.6-alpha.2**）上完成过实机验证。
> 版本对照见[兼容性](#兼容性)。

## 从 0.3.x 升级到 0.4.0

`0.4.0` 将原 18 参的单一 `github_get` 工具拆分为 3 个正交领域只读工具（搭配 `github_search` 共 4 个工具）：

| 原 `github_get` `kind` | 新工具（`0.4.0+`） |
|---|---|
| `repo`、`tree`、`dir`、`file`、`releases`、`release` | `github_repo` |
| `issue`、`issue_comments`、`pr`、`pr_files`、`pr_review_comments` | `github_issue_pr` |
| `commits`、`commit`、`compare` | `github_git` |

若将某领域 URL 误传入其他工具，将返回结构化 `GITHUB_BAD_REQUEST` 并精确提示应调用的目标工具名。

## 安装

```sh
dsh plugin --profile web add dsh-plugin-github

# 或直接从 Git 安装：
dsh plugin --profile web add git+https://github.com/moxingovo/dsh-github
```

重启 `dsh web`，新会话即获得 `github_search`、`github_repo`、`github_issue_pr` 与 `github_git`。

只让某个 preset 看见这些工具时，改为在 preset 里挂载（`id: github` 与 `cordis.patch.yml` 保持一致，便于后层配置覆盖生效）：

```yaml
- id: github
  name: 'dsh-plugin-github'
```

## 可选 token

创建 fine-grained personal access token（**Repository access 选 Public Repositories，只读**），
写入环境变量或 `$DSH_HOME/.env`（launcher 会把该文件里每一条 `KEY=VALUE` 注入服务器进程环境）：

```sh
GITHUB_TOKEN=github_pat_...
```

不配置 token 时全部功能仍可匿名使用；只有代码搜索和更高速率需要它。token 绝不写入配置文件、
日志或工具输出。

## 配置

| 键 | 默认 | 含义 |
|---|---|---|
| `baseUrl` | `https://api.github.com` | API 主机（http/https URL，禁止含 query、fragment 或 `user:pass@`；携带凭据访问非回环明文 HTTP 会直接拒绝 Fail-Closed）。 |
| `allowedUrlHosts` | — | 可选：允许 URL 快捷解析的额外 GitHub Enterprise **裸域名**列表（不含协议、路径或端口，如 `ghe.example.com`；默认仅允许 `github.com` / `www.github.com`）。 |
| `token` | — | 字面量 token（secret；优先用 `ctx.credentials`、`tokenFile` 或 `tokenEnv`）。 |
| `tokenFile` | — | 存放单行只读 token 的普通文件路径（支持展开 `~/`，上限 4 KiB，每次请求异步热读取；文件不存在 `ENOENT` 时优雅回退，非普通文件/无权限/超限/非法字符 Fail-Closed 报错）。 |
| `tokenEnv` | `GITHUB_TOKEN` | 凭据引用 / 环境变量名（宿主挂载 `ctx.credentials` 且名称匹配 `^[A-Za-z_][A-Za-z0-9_]*$` 时优先热解析托管凭据，再动态回退 `process.env[tokenEnv]`）。 |
| `userAgent` | `dsh-github` | User-Agent 头。 |
| `requestTimeoutMs` | `30000` | 单操作超时（正整数毫秒，上限 `2147483647`）。 |
| `searchMaxPerPage` | `30` | `github_search` 页大小上限（API 上限 100）。 |
| `fileMaxChars` | `200000` | `github_repo(kind="file")` 文件字符上限（值层截断并带 `truncated` 标记）。 |
| `timeoutMs` | `max(32000, requestTimeoutMs + 2000)` | 工具协作超时预算（正整数毫秒，上限 `2147483647`；默认比 `requestTimeoutMs` 多 2 秒，确保内部超时稳定归口为 `GITHUB_REQUEST_FAILED`）。 |

可在 `profiles/web/cordis.patch.yml` 中覆盖任意字段 —— 按行后层覆盖前层：

```yaml
- id: github
  name: 'dsh-plugin-github'
  config:
    searchMaxPerPage: 50
```

本包是自包含的：它注册工具并自带 GitHub REST 提供方（`github-api`），**不发布** `ctx.github`
服务，因此其它插件无法按服务名取用（早期内置包那条线会发布，见[兼容性](#兼容性)）。

## 工具与错误码

- `github_search`：`query`（必填）、`kind`（默认 `repositories`、`issues` 或需 token 的 `code`）、可选 `sort`/`order`（`desc` | `asc`）、`page`、`perPage`（默认 `min(10, searchMaxPerPage)`，上限 `searchMaxPerPage`，API 最大 100）。
- `github_repo`：`kind`（`repo` | `tree` | `dir` | `file` | `releases` | `release`）、`owner`、`repo`（或快捷 `url`），按需搭配 `path`、`ref`、`startLine`/`endLine`、`maxDepth`、`tag`、`page`/`perPage`。
- `github_issue_pr`：`kind`（`issue` | `issue_comments` | `pr` | `pr_files` | `pr_review_comments`）、`owner`、`repo`、`number`（或快捷 `url`，含 `/pull/N/files`、`#discussion_rN`、`#issuecomment-N`），按需搭配 `path`（`pr_files`）与 `page`/`perPage`。
- `github_git`：`kind`（`commits` | `commit` | `compare`）、`owner`、`repo`（或快捷 `url`，含 `/commits/<ref>/<path>`），按需搭配 `ref`、`path`、`base`/`head`、`author`/`since`/`until`、`page`/`perPage`。

文件路径、含 `/` 的 Git 分支 ref 与 Release 标签均逐段百分号编码，含空格、中文、`#`、`?` 都能读且生成的网页链接可直接访问；GHE `baseUrl` 推导的 origin 在 `file`/`dir`/`tree`/`compare` 全链路保持一致。

工具以结构化错误失败并携带下列代码：

| 代码 | 含义 |
|---|---|
| `GITHUB_UNAUTHORIZED` | 401 —— 需要 token（典型是代码搜索）。 |
| `GITHUB_FORBIDDEN` | 403 —— 权限不足或访问受限（存在时附带限流头）。 |
| `GITHUB_RATE_LIMITED` | 429 或 403 速率限流——含主配额耗尽（`x-ratelimit-remaining: 0`）与次级限流（`retry-after` / abuse limit），透出重试与重置时间（即使反代返回数 MB 错误页亦保留此状态码）。 |
| `GITHUB_NOT_FOUND` | 404 —— 仓库、issue、路径或 release 标签不存在（全 pre-release 仓库省略 `tag` 查 `/releases/latest` 也会 404，改用 `kind="releases"`）。 |
| `GITHUB_BAD_REQUEST` | 参数非法（URL 跨工具不匹配、非法数字参数、非法 `url`/`baseUrl`/`allowedUrlHosts`/`startLine`/`endLine`、`dir` 指向文件）、路径/ref/tag 穿越或控制字符拦截、非普通文件/无权限/超 4 KiB/非法字符 `tokenFile`，或携带凭据访问非回环明文 HTTP `baseUrl`。 |
| `GITHUB_API_ERROR` | 422 请求被拒（如搜索语法非法），或其它非 2xx（含截断后的反代 HTML 错误页，保留原始 HTTP 状态语义）。 |
| `GITHUB_BAD_RESPONSE` | HTTP 2xx 响应体不是合法 JSON，或 2xx JSON 响应超过 25 MiB 流式字节上限。 |
| `GITHUB_REDIRECT_REFUSED` | 出现重定向被拒 —— 凭据安全保护生效（同源 HTTPS 301/302/307/308 会附带目标路径提示，便于处理改名仓库）。 |
| `GITHUB_TLS_UNTRUSTED` | HTTPS 被代理/杀软/本地加速器重签，而本运行时只信内置 CA —— 启动环境设置 `NODE_EXTRA_CA_CERTS` 或 `NODE_OPTIONS=--use-system-ca`（**勿写入** `~/.dsh/.env`），或改用自有反代 `baseUrl`。 |
| `GITHUB_REQUEST_FAILED` | 网络失败，含超时（仅瞬时连接重置自动重试一次；深度解包 Node 22/24 双栈 `AggregateError` 底层错误码如 `[ECONNREFUSED]`）。 |
| `GITHUB_FILE_TOO_LARGE` | 文件超过 5 MiB 流式下载上限（1–5 MiB 文本自动从 base64 回退至流式 `vnd.github.raw+json`；大二进制文件在读取前 8 KiB 内即早停取消）。 |

读文件有两条互不相干的边界：Provider 支持流式读取最高 5 MiB 文本（超过即 `GITHUB_FILE_TOO_LARGE`），工具层支持 `startLine`/`endLine`（及 `#L10-L25` / `#L10C1-L25C15` 链接锚点，不将末尾 `\n` 误算作多出的空行）并在 `fileMaxChars`（默认 200000）处截断并置 `truncated: true`。

## 技能

`skills/` 下附带一份合并精简后的技能：

- `plugin-tool-github` —— 面向 `github_search`、`github_repo`、`github_issue_pr`、`github_git` 四工具的极简跨工具策略、不可信外部数据提示与严禁匿名直连 `api.github.com` 越界回退红线。

当宿主挂载了 `ctx.skills`（DSH `0.4.0+` / `@deepseek-ai/dsh-skill`）时，**本插件会自动通过 `registerProvider`（`rank: 600`、`source: 'bundled'`）随包注册 `plugin-tool-github`**，无需手工复制，且项目/自定义/`~/.dsh/skills/` 中的用户覆写依然优先。在未挂载 `ctx.skills` 的旧版环境中，可从已安装 profile 目录复制或通过 `skill-filesystem` 引用：

```sh
# 旧版手动兜底 —— 从已安装 profile 目录（如 web 或 desktop）复制到用户根目录
cp -r ~/.dsh/profiles/web/node_modules/dsh-plugin-github/skills/* ~/.dsh/skills/
```

```yaml
# 或：把技能留在包里，在 agent preset 里引用
- id: skill-filesystem
  name: '@deepseek-ai/dsh-skill-filesystem'
  config:
    customSkillDirs:
      - '<DSH_HOME>/profiles/web/node_modules/dsh-plugin-github/skills'
```

两种方式都能让 Agent 在调用工具前先查阅对应技能。

## 安全

- token 解析顺序：字面量 `token` → 热读取 `tokenFile`（`O_NONBLOCK` + `fh.stat()` 仅允许普通文件、支持 `~/` 展开、上限 4 KiB、单行可见 ASCII）→ DSH `ctx.credentials`（挂载且 `tokenEnv` 符合 `^[A-Za-z_][A-Za-z0-9_]*$` 时）→ `process.env[tokenEnv]`，绝不进入日志或工具输出。
- 每次请求拒绝重定向，token 不可能被转发到其他源（同源 HTTPS 3xx 仅安全附带目标 `pathname` 提示，跨源与 HTTP 降级绝不泄露）。
- 携带凭据请求非回环明文 HTTP `baseUrl` 时直接 Fail-Closed 抛 `GITHUB_BAD_REQUEST`；token 仅在 HTTPS 或本地回环地址（`localhost` / `127.0.0.0/8` / `::1`）上发送。
- 2xx JSON API 使用增量 `TextDecoder` 实施 25 MiB 流式上限；非 2xx 错误响应最多流式读取 64 KiB 即取消，既防 OOM 又完整保留原始 HTTP 状态码；raw 文件读取实施 5 MiB 上限并在前 8 KiB 检测到二进制 NUL 时立即早停取消。
- 公网不可信 UGC（Issue/PR/评论/Release/Commit/搜索摘要）自动剥离高危 Bidi 覆盖与零宽隐藏字符并标注不可信外部内容边界，同时保持源码文件与代码 diff 原样不篡改。
- 有界内存 ETag LRU 缓存按认证指纹 + `Accept` + URL 隔离，在资源涨超 2 MiB、新 200 缺 ETag 或收到 `3xx`/`401`/非限流 `403`/`404`/`410` 时主动失效旧缓存（`403`/`429` 限流保留以便恢复后命中 304），插件卸载时通过 `ctx.effect` 自动清空。
- 没有任何写操作：插件不能创建 issue、不能评论、不能推送代码。

## 开发

支持 Node 22 与 Node 24+（CI 覆盖 Node 22/24 矩阵；DSH 0.3.0+ 要求 Node `^24.22.3 || >=26.13.1`）：

```sh
npm ci
npm run typecheck      # 针对已发布的 DeepSeek Harness 包执行（含 src/ 与 tests/）
npm run build          # 清空 lib/、编译 lib/*.js + lib/*.d.ts 并改写相对 .ts 声明后缀为 .js
npm run typecheck:dist # 验证编译产物 lib/index.d.ts 在 NodeNext 消费方下解析零报错
npm test               # 离线单测与集成测试（HTTP 全部 mock + 编译产物 lib/index.js 冒烟）
npm run test:live      # 可选：针对真实 GitHub 公开仓库执行只读 API 契约冒烟（真实断言 HTTP 304）
```

仓库用 `package-lock.json` 钉死依赖树，`ci.yml`（Node 22/24 矩阵）与 `release.yml` 均强制校验 `npm ci`、`npm run typecheck`、`npm run build`、`lib/` 防漂移与未跟踪文件门禁、`npm run typecheck:dist` 及 `npm test`。发布流程见 [RELEASE.md](../RELEASE.md)。

## 兼容性说明

- **宿主版本门禁（`engines.dsh`）与 npm `peerDependencies`**：DeepSeek Harness 的 `app-boot` 优先按 `includePrerelease: true` 检查 `engines.dsh`（`>=0.1.6-0 <0.5.0-0`），确保已验证的 0.1.6–0.4.x 正常加载并在未来 `0.5.0` 破坏性更新时拦截。npm 解析 `peerDependencies` 默认 `includePrerelease: false`，因此本包在 `peerDependencies` 中显式覆盖各已验证预发布版本线至 `<0.5.0-0`（覆盖 `0.4.1-alpha.1`、`0.4.0-rc.1`/`0.4.0-rc.2`、`@deepseek-ai/cordis@4.3.0`–`4.3.1-alpha.1` 与 `@deepseek-ai/schemastery@3.21.0`–`3.21.1-alpha.1`）。
- **聊天模式工具白名单（DSH `0.3.0-rc.3+`）**：自 DeepSeek Harness `0.3.0-rc.3` 起，内置「聊天模式（Chat mode）」通过工具白名单仅启用 `web_search` 与 `web_fetch`，第三方插件工具（`github_*`）在该模式下不会暴露，请在「智能体模式（PTC，`0.4.1-alpha.1+` 默认）」或「传统/标准模式（`standard`）」中使用。
- **历史备注（`0.0.1-rc.1/rc.2`）**：上游极早期 rc 包曾引用未发布的 `@deepseek-ai/dsh-type-meta`；若旧解析器命中这些版本，请使用 `npm ci` 或在已有 harness 工作区内执行 `dsh plugin add`。

## 兼容性

| 插件版本 | DeepSeek Harness | 说明 |
|---|---|---|
| 0.4.2 | **0.4.1-alpha.1**（**桌面端 PTC 4 工具全绿实机验证** + typecheck/build/NodeNext `.d.ts`/35 项单测）；`engines.dsh`: `0.1.6–0.4.x` | 补齐 `peerDependencies` 的 `>=0.4.1-0 <0.5.0-0`（`dsh-*`）、`>=4.3.1-0 <5.0.0`（`cordis`）与 `>=3.21.1-0 <4.0.0`（`schemastery`）预发布区间，消除 `npm` 在 DSH `0.4.1-alpha.1` 依赖树下的 `ERESOLVE` 冲突；升级 `devDependencies` 与 `package-lock.json` 至 `@deepseek-ai/*@0.4.1-alpha.1`、`cordis@~4.3.1-alpha.1` 与 `schemastery@~3.21.1-alpha.1`，补齐清单与锁文件防漂移校验并在 DSH Desktop `0.4.1-alpha.1`（PTC）实机 4/4 通过。 |
| 0.4.1 | **0.4.0-rc.1**（实机验证 Standard & PTC）；`engines.dsh`: `0.1.6–0.4.x` | 补丁加固：修复无 `ctx.credentials` 宿主下 `process.env` Token 静默失效；消除 `requestTimeoutMs`/`timeoutMs` 30s 超时竞态（默认自动推导为 `max(32000, requestTimeoutMs + 2000)`）；补齐评论/评审评论/提交/目录格式化器严格字符预算与尾注保留及超长提交说明围栏闭合；修复 raw 二进制回退体积失真（忽略压缩 `Content-Length`、优先 `record.size`、早停无体积时不报 `0 bytes`）；`3xx`/`401`/非限流 `403`/`404`/`410` 失效旧 ETag 缓存；目录 `origin` 跳过 `submodule`；全链路 `Number.isSafeInteger`、URL 覆写残留清理、真实 Token 来源文案与 `presentCall` 定位符标题；`build` 前清空 `lib/` 并新增严格 `NodeNext`（`skipLibCheck: false`）`.d.ts` 消费方与 `lib/index.js` 冒烟校验。 |
| 0.4.0 | **0.4.0-rc.1**（离线验证）；`engines.dsh`: `0.1.6–0.4.x` | **破坏性工具拆分**：将 `github_get` 拆为 3 个正交工具（`github_repo`、`github_issue_pr`、`github_git`）搭配 `github_search`；核心层模块化为 `types`/`url`/`http`/`mappers`/`provider`/`formatters`；修复两轮白盒审计与独立复查全部 29 项缺陷（`pr_files` 空页翻页、GHE origin 与含 `/` 分支链接、`#L10C1-L25C15` 列号锚点、尾随 `\n` 行号、非 2xx 64 KiB 截断保留原状态码、`O_NONBLOCK` 普通文件 `tokenFile`、Node 24 `AggregateError` 解包、大二进制流式早停、UGC Bidi 净化、动态 diff 围栏、`.d.ts` `.js` 重写并剔除断链 `.js.map`、Node 22/24 CI 与 Release 门禁）。 |
| 0.3.2 | **0.4.0-rc.1**（实机验证 Standard & PTC）；`engines.dsh`: `0.1.6–0.4.x` | 非回环明文 HTTP + Token Fail-Closed、`tokenFile` `~/` 展开与 4 KiB/单行校验、非 2xx 1 MiB 流式上限、`Config.allowedUrlHosts`、可选接入 DSH 原生 `ctx.skills` 与 `ctx.credentials`、同源 3xx 路径提示、UTF-16 BOM 解码、`#L` 锚点、卸载清缓存与 `test:live` 冒烟。 |
| 0.3.1 | **0.4.0-rc.1**（离线验证）；`engines.dsh`: `0.1.0–0.4.x` | 升级依赖至 `0.4.0-rc.1`、`cordis@~4.3.0`、`schemastery@~3.21.0`；HTTPS 凭据约束、25 MiB 流式上限、URL 域名白名单与 403 `too_large` raw 回退。 |
| 0.3.0 | **0.4.0-alpha.1**（离线验证）；`engines.dsh`: `0.1.0–0.4.x` | 新增 PR/diff/review/commits/commit/compare/tree、`url` 快捷解析、按行截取与 raw 回退、有界 `ETag` 304 缓存、`tokenFile` 热读取与 403 主限流精确归类。 |
| 0.2.7 | **0.4.0-alpha.1**（离线验证）；`engines.dsh`: `0.1.0–0.4.x` | `engines.dsh` 升至 `<0.5.0-0`、收紧 `GithubErrorCode`（11 项）、精简 `SKILL.md` 并记录 Chat 模式白名单。 |
| 0.2.0–0.2.6 | **0.3.0-alpha.1**、**0.2.0-rc.2**、**0.1.7-rc.2**、**0.1.6-alpha.2** | 代码搜索、目录/评论/Release、`host: 'independent'`、`retirement`、`HarnessError` 透传与路径穿越阻断。 |
| 0.1.0–0.1.6 | 0.1.0 – 0.2.0-rc.2 | 初始 `github_search` / `github_get`、路径编码与 TLS 诊断。 |

## 许可证

MIT，见 [LICENSE](../LICENSE)。
