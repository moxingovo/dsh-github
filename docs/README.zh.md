# dsh-plugin-github

**简体中文** | [English](../README.md) · [更新日志](../CHANGELOG.md) · [下载](https://github.com/moxingovo/dsh-github/releases)

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 打造的 **GitHub 检索插件**。
安装后 Agent 获得两个工具：

- `github_search` —— 用 GitHub 原生搜索语法查找仓库、issue/PR 与代码（`code` 需配置 token，支持 `sort`/`order`，例如
  `repo:vercel/next.js is:issue`、`agent harness language:typescript`）。
- `github_get` —— 通过 `kind` + `owner`/`repo` 或快捷 `url` 完整读取一项资源：仓库元数据（`repo`）、issue/PR 正文（`issue`）、
  issue/PR 评论分页（`issue_comments`）、PR 元数据（`pr`）、PR 改动文件与受控 diff（`pr_files`，自动跳过锁文件/二进制）、行内代码评审评论（`pr_review_comments`）、提交历史（`commits`）、单条提交详情（`commit`）、两版本/分支对比（`compare`）、递归目录树（`tree`）、目录列表（`dir`）、文件解码内容（`file`，支持 `startLine`/`endLine` 按行截取、`#L10-L25` 链接行号锚点、UTF-16 BOM 文本解码及 1–5 MiB raw 流式回退；路径是目录时自动列目录）、Release 分页列表（`releases`）或单条 Release 详情（`release`）。

默认匿名可用（每 IP 每小时 60 次，内置有界 `ETag`/`304` 缓存复查不扣配额）。配置只读 fine-grained token 后解锁代码搜索并提升到每小时
5000 次。只读设计：插件不会创建 issue、发评论或写代码。

> 非官方社区插件，与 DeepSeek、GitHub 官方均无关。
>
> **Harness 兼容性**：**0.3.2** 已在 **DeepSeek Harness 0.4.0-rc.1**（桌面端 Standard 模式与 PTC `scoped-repl` 模式）完成实机验证，并针对 `@deepseek-ai/cordis@4.3.0` / `@deepseek-ai/schemastery@3.21.0` 完成全量类型检查（含 `tests/`）、50 项离线测试与 6 项真实 API 契约测试，声明 `engines.dsh: ">=0.1.6-0 <0.5.0-0"` 覆盖 0.1.6–0.4.x 范围；本系列早期版本已在 **0.2.2-rc.5**、**0.2.0-rc.2**、**0.1.7-rc.2** 与 **0.1.6-alpha.2** 上实机验证。
> 版本对照见[兼容性](#兼容性)。

## 安装

```sh
dsh plugin --profile web add dsh-plugin-github

# 或直接从 Git 安装：
dsh plugin --profile web add git+https://github.com/moxingovo/dsh-github
```

重启 `dsh web`，新会话即获得 `github_search` 与 `github_get`。

只让某个 preset 看见这些工具时，改为在 preset 里挂载：

```yaml
- id: dsh-plugin-github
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
| `baseUrl` | `https://api.github.com` | API 主机（http/https URL；携带凭据访问非回环明文 HTTP 会直接拒绝 Fail-Closed）。 |
| `allowedUrlHosts` | — | 可选：允许 `github_get(url=...)` 解析的额外 GitHub Enterprise 网页域名列表（默认仅允许 `github.com` / `www.github.com`）。 |
| `token` | — | 字面量 token（secret；优先用 `ctx.credentials`、`tokenFile` 或 `tokenEnv`）。 |
| `tokenFile` | — | 存放单行只读 token 的文件路径（支持展开 `~/`，上限 4 KiB；每次请求异步热读取，优先于 `ctx.credentials` 与 `tokenEnv`）。 |
| `tokenEnv` | `GITHUB_TOKEN` | 凭据引用 / 环境变量名（宿主挂载 `ctx.credentials` 时优先热解析托管凭据，再动态回退 `process.env[tokenEnv]`）。 |
| `userAgent` | `dsh-github` | User-Agent 头。 |
| `requestTimeoutMs` | `30000` | 单请求超时（毫秒）。 |
| `searchMaxPerPage` | `30` | `github_search` 页大小上限（API 上限 100）。 |
| `fileMaxChars` | `200000` | `github_get` 文件字符上限（值层截断并带 `truncated` 标记）。 |
| `timeoutMs` | `30000` | 工具协作超时预算。 |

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

`github_search` 参数：`query`（必填）、`kind`（默认 `repositories`，或 `issues` —— 含拉取请求，或 `code` —— 代码搜索需 token）、可选 `sort`/`order`（`desc` | `asc`）、
`page`、`perPage`（默认 `min(10, searchMaxPerPage)`，受 `searchMaxPerPage` 控制，默认上限 30，API 上限 100）。`github_get` 参数：`kind`（`repo` | `issue` | `issue_comments` | `pr` | `pr_files` | `pr_review_comments` | `commits` | `commit` | `compare` | `tree` | `file` | `dir` | `releases` | `release`）、`owner`、
`repo`（或快捷 `url`），按资源类型搭配 `number`、`path`、`ref`、`base`/`head`、`startLine`/`endLine`、`maxDepth`、`author`/`since`/`until`、`page`/`perPage` 与 `tag`。文件路径、Git ref 与 Release 标签均逐段百分号编码，含空格、
中文、`#`、`?` 都能读；带 `ref` 时返回的 `htmlUrl` 指向该版本而不是 HEAD。

工具以结构化错误失败并携带下列代码：

| 代码 | 含义 |
|---|---|
| `GITHUB_UNAUTHORIZED` | 401 —— 需要 token（典型是代码搜索）。 |
| `GITHUB_FORBIDDEN` | 403 —— 权限不足或访问受限（存在时附带限流头）。 |
| `GITHUB_RATE_LIMITED` | 429 或 403 速率限流——含主配额耗尽（`x-ratelimit-remaining: 0`）与次级限流（`retry-after` / abuse limit），透出重试与重置时间。 |
| `GITHUB_NOT_FOUND` | 404 —— 仓库、issue、路径或 release 标签不存在（全 pre-release 仓库省略 `tag` 查 `/releases/latest` 也会 404，改用 `kind="releases"`）。 |
| `GITHUB_BAD_REQUEST` | 参数非法（如非法数字参数、`url`/`startLine`/`endLine` 非法、`dir` 指向文件）、路径/ref/tag 穿越或控制字符拦截、`tokenFile` 超 4 KiB/多行非法字符，或携带凭据访问非回环明文 HTTP `baseUrl`。 |
| `GITHUB_API_ERROR` | 422 请求被拒（如搜索语法非法），或其它非 2xx（含反代 HTML 错误页，保留原始 HTTP 状态语义）。 |
| `GITHUB_BAD_RESPONSE` | HTTP 2xx 响应体不是合法 JSON，或响应流超过字节硬上限（JSON 25 MiB / 错误页 1 MiB）。 |
| `GITHUB_REDIRECT_REFUSED` | 出现重定向被拒 —— 凭据安全保护生效（同源 HTTPS 301/302/307/308 会附带目标路径提示，便于处理改名仓库）。 |
| `GITHUB_TLS_UNTRUSTED` | HTTPS 被代理/杀软/本地加速器重签，而本运行时只信内置 CA —— 启动环境设置 `NODE_EXTRA_CA_CERTS` 或 `NODE_OPTIONS=--use-system-ca`（**勿写入** `~/.dsh/.env`），或改用自有反代 `baseUrl`。 |
| `GITHUB_REQUEST_FAILED` | 网络失败，含超时（瞬断自动重试一次；消息附底层 code 如 `[ECONNREFUSED]`）。 |
| `GITHUB_FILE_TOO_LARGE` | 文件超过 5 MiB 流式下载上限（1–5 MiB 文本会自动从 base64 回退至流式 `vnd.github.raw+json` 读取）。 |

读文件有两条互不相干的边界：Provider 支持流式读取最高 5 MiB 文本（超过即 `GITHUB_FILE_TOO_LARGE`），工具层支持 `startLine`/`endLine`（及 `#L10-L25` 链接锚点）按行截取并在
`fileMaxChars`（默认 200000）处截断并置 `truncated: true`。

## 技能

`skills/` 下附带一份合并精简后的技能：

- `plugin-tool-github` —— 极简跨工具与越界回退策略（宽泛关键词重试、`releases` → `release` 流程、含 `/` 分支名改用显式 `ref`+`path` 提示及严禁匿名直连 `api.github.com` 红线；参数契约与错误处置已内联在工具 schema 与运行时错误消息中）。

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

- token 解析顺序：字面量 `token` → 热读取 `tokenFile`（支持 `~/` 展开、上限 4 KiB、校验单行可见 ASCII）→ DSH `ctx.credentials`（挂载时）→ `process.env[tokenEnv]`，绝不进入日志或工具输出。
- 每次请求拒绝重定向，token 不可能被转发到其他源（同源 HTTPS 3xx 仅安全附带目标 `pathname` 提示，跨源与 HTTP 降级绝不泄露）。
- 携带凭据请求非回环明文 HTTP `baseUrl` 时直接 Fail-Closed 抛 `GITHUB_BAD_REQUEST`；token 仅在 HTTPS 或本地回环地址（`localhost` / `127.0.0.0/8` / `::1`）上发送。
- JSON API（25 MiB）、错误响应（1 MiB）与 raw 文件（5 MiB）全链路实施流式字节上限，超限时立即取消底层流防 OOM；`parseGithubUrl` 默认仅允许 `github.com` / `www.github.com`（GitHub Enterprise 可通过 `allowedUrlHosts` 显式放行）。
- 插件卸载时通过 `ctx.effect` 自动清空进程内 ETag 缓存，不残留私仓数据。
- 没有任何写操作：插件不能创建 issue、不能评论、不能推送代码。

## 开发

需要 Node 24 或更新（DSH 0.3.0+ 要求 Node `^24.22.3 || >=26.13.1`）：

```sh
npm ci
npm test          # 50 项，完全离线（HTTP 全部 mock）
npm run typecheck # 针对已发布的 DeepSeek Harness 包执行（含 src/ 与 tests/）
npm run build
npm run test:live # 可选：针对真实 GitHub 公开仓库执行只读 API 契约冒烟
```

仓库用 `package-lock.json` 钉死依赖树，CI 会执行 `npm ci`、`npm test`、`npm run typecheck`、`npm run build` 与 `git diff --exit-code lib/`
（`.github/workflows/ci.yml`）。发布流程见 [RELEASE.md](../RELEASE.md)。

## 兼容性说明

- **宿主版本门禁（`engines.dsh`）与 npm `peerDependencies`**：DeepSeek Harness 的 `app-boot` 优先按 `includePrerelease: true` 检查 `engines.dsh`（`>=0.1.6-0 <0.5.0-0`），确保已验证的 0.1.6–0.4.x 正常加载并在未来 `0.5.0` 破坏性更新时拦截。npm 解析 `peerDependencies` 默认 `includePrerelease: false`，因此本包在 `peerDependencies` 中显式覆盖各已验证预发布版本线至 `<0.5.0-0`（覆盖 `0.4.0-rc.1`、`@deepseek-ai/cordis@4.3.0` 与 `@deepseek-ai/schemastery@3.21.0`）。
- **聊天模式工具白名单（DSH `0.3.0-rc.3+`）**：自 DeepSeek Harness `0.3.0-rc.3` 起，内置「聊天模式（Chat mode）」通过工具白名单仅启用 `web_search` 与 `web_fetch`，第三方插件工具（`github_*`）在该模式下不会暴露，请在「标准模式（Standard mode）」或 PTC 模式中使用。
- **历史备注（`0.0.1-rc.1/rc.2`）**：上游极早期 rc 包曾引用未发布的 `@deepseek-ai/dsh-type-meta`；若旧解析器命中这些版本，请使用 `npm ci` 或在已有 harness 工作区内执行 `dsh plugin add`。

## 兼容性

| 插件版本 | DeepSeek Harness | 说明 |
|---|---|---|
| 0.3.2 | **0.4.0-rc.1**（实机验证 Standard & PTC）；`engines.dsh`: `0.1.6–0.4.x` | 非回环明文 HTTP + Token 改为 Fail-Closed 拒绝、`tokenFile` 支持 `~/` 展开与 4 KiB/单行 ASCII 校验、JSON 路径非 2xx 错误响应补齐 1 MiB 流式上限、新增 `Config.allowedUrlHosts` 与 403 `too_large` GHE origin 推导、可选接入 DSH 原生 `ctx.skills`（rank 600）与 `ctx.credentials`、同源 HTTPS 3xx 目标路径提示、UTF-16 BOM 解码、`#L` 锚点解析、卸载清 ETag 缓存、收紧 `engines.dsh` 下界、CI `lib/` 防漂移门禁及可选 `test:live` 契约冒烟脚本（50 项离线单测 + 6 项真实契约测试）。 |
| 0.3.1 | **0.4.0-rc.1**（离线验证）；`engines.dsh`: `0.1.0–0.4.x` | 升级 `devDependencies`/锁文件至 `@deepseek-ai/*@0.4.0-rc.1`、`cordis@~4.3.0` 与 `schemastery@~3.21.0`；加固非回环明文 HTTP 剥离 `Authorization`（`isCredentialSafeUrl`）、25 MiB JSON / 1 MiB 错误响应流式上限与流取消、`parseGithubUrl` 默认 `github.com`/`www.github.com` 域名白名单（支持 GHE `allowedHosts`）、`/contents` HTTP 403 `too_large` raw 流式回退及 `file()` `normalizeGitRef` 校验（共 41 项单测）。 |
| 0.3.0 | **0.4.0-alpha.1**（离线验证）；`engines.dsh`: `0.1.0–0.4.x` | `github_get` 新增 `pr`、`pr_files`（跳过锁文件/二进制 patch）、`pr_review_comments`（行内评审评论）、`commits`、`commit`、`compare` 与 `tree`（递归目录树）；支持 `url` 快捷解析、`file` `startLine`/`endLine` 按行截取及 1–5MB `vnd.github.raw+json` 流式回退、进程内有界 `ETag`/`304` 省配额缓存、`tokenFile`/`tokenEnv` 热读取、`github_search` `sort`/`order`，并将 403 `x-ratelimit-remaining: 0` 精确归类为 `GITHUB_RATE_LIMITED`（共 37 项单测）。 |
| 0.2.7 | **0.4.0-alpha.1**（离线验证）；`engines.dsh`: `0.1.0–0.4.x` | 放宽 `engines.dsh`（`>=0.1.0-0 <0.5.0-0`）与 prerelease `peerDependencies`（覆盖 `0.3.1-0`/`0.4.0-0`、`cordis@4.2.2-alpha.x` 与 `schemastery@3.20.2-alpha.x`）；升级 `devDependencies` 与 `package-lock.json` 至 `@deepseek-ai/*@0.4.0-alpha.1`、`cordis@~4.2.2-alpha.3` 与 `schemastery@~3.20.2-alpha.3`；收紧 `GithubErrorCode` 强类型联合（11 项）并补齐 TLS/401/无 tag release 404 运行时自解释提示、精简运行期 `SKILL.md` 为跨工具与越界回退策略、补充 DSH `0.3.0-rc.3+` 聊天模式白名单说明并加固防漂移/回归单测（共 33 项单测）。 |
| 0.2.6 | **0.3.0-alpha.1**（离线验证）；`engines.dsh`: `0.1.0–0.3.x` | `github_get` 新增 `releases`（分页列表，精确 UTC 时间戳与 `Link` 头分页）与 `release`（按 `tag` 或最新正式版读取完整发布说明与资产，含 tag 路径穿越阻断）；`plugin-tool-github` 技能补齐发版查询策略与禁止匿名裸连 `api.github.com` 的越界回退规范（共 32 项单测）。 |
| 0.2.5 | **0.3.0-alpha.1**（离线验证）；`engines.dsh`: `0.1.0–0.3.x` | 新增 `engines.dsh`（`>=0.1.0-0 <0.4.0-0`）与 `engines.node`、修正 prerelease `peerDependencies`、工具出口贯通 `HarnessError` 与 `[CODE]` 前缀、`typecheck` 覆盖 `tests/`、提示词 `order: 2160`、补齐 GHE 目录 origin/编码校验/数字入参/响应体读异常防护，升级 `@types/node` 至 24（共 27 项单测）。 |
| 0.2.4 | **0.3.0-alpha.1**（离线验证）；早期 0.1.6–0.2.2 实机验证 | 两个工具声明 `host: 'independent'`（补齐 `setHosts` 远端主机测试）、系统提示词补充 `retirement` 与 `interpolate: false`（补齐卸载退役测试）、移除未使用依赖 `tsdown`、升级依赖及 `ci.yml`/`release.yml` 至 `0.3.0-alpha.1` 与 Node 24（共 21 项单测）。 |
| 0.2.3 | 0.2.0-rc.2、0.1.7-rc.2、0.1.6-alpha.2 | 工具入口 `parseGetArgs` / `parseSearchArgs` 统一抛出结构化 `GITHUB_BAD_REQUEST`；修复 npm 默认展示中文页问题并全面同步中英文文档。 |
| 0.2.2 | 0.2.0-rc.2、0.1.7-rc.2、0.1.6-alpha.2 | 阻断路径穿越、新增 HTTP 429 `GITHUB_RATE_LIMITED`、非 2xx HTML 错误页保留状态语义、Search 1000 条硬上限、symlink/submodule 与 `Link` 头分页。 |
| 0.2.1 | 0.2.0-rc.2、0.1.7-rc.2、0.1.6-alpha.2 | 修复空文件误报与 Issue 搜索缺编号，新增二进制保护与瞬断自动重试。 |
| 0.2.0 | 0.2.0-rc.2、0.1.7-rc.2、0.1.6-alpha.2 | 新增代码搜索（`code`）、目录列表（`dir`）、Issue 评论（`issue_comments`）、反代路径前缀、403 限流头透出，并合并精简为单份 `plugin-tool-github` 技能。 |
| 0.1.5–0.1.6 | 0.2.0-rc.2、0.1.7-rc.2 | 在 DSH 0.2.0-rc.2（官方桌面端内置运行时）上验证通过；新增 `GITHUB_TLS_UNTRUSTED` 诊断。 |
| 0.1.4 | 0.1.7-rc.2 | 已验证，运行时代码无需改动。 |
| 0.1.3 | 0.1.6-alpha.2 | 已验证，运行时代码无需改动（本插件不使用 typert codec API）。 |
| 0.1.2 | 0.1.0 – 0.1.6 | 路径编码 + ref 感知的 `htmlUrl`。 |
| 0.1.0–0.1.1 | 0.1.0 线 | `github_search` / `github_get`。 |

typecheck（覆盖 `src/` 与 `tests/`）、build 与全部 50 项离线测试针对 `@deepseek-ai/*@0.4.0-rc.1` 通过。

## 许可证

MIT，见 [LICENSE](../LICENSE)。
