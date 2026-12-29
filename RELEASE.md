# 发布指南 / Release Guide

把 `dsh-plugin-github` 发布到 GitHub（带 `.tgz` 产物）与 npm 官方源的标准流程。

**GitHub Release 是 tag 驱动的**：本地打 tag → push → CI 自动跑验证、打包、建 Release；随后仍需手动将包发布到 npm 官方源（`release.yml` 不自动执行 `npm publish`）。

## 0. 发布前自查（每次都要过一遍）

- 只提交 **dsh-github 独立仓库目录** 里的内容，不要在包含多个插件仓库的父目录初始化 git。
- `node_modules/` 在 `.gitignore` 里，不要用 `git add -f` 把它带上去。
- ⚠️ **`package.json` 不能带 BOM**：harness 解析插件清单时按 UTF-8 读取该文件，带 BOM 会导致插件挂载失败。编辑后可用以下命令确认头三字节不是 `239 187 191`：
  ```powershell
  node -e "const b=require('fs').readFileSync('package.json');console.log(b[0],b[1],b[2])"
  ```
- `~/.dsh` 下的 `GITHUB_TOKEN` 与任何密钥文件永远不会进入本项目。
- 提交前确认 `git status --short` 干净、无本机绝对路径泄漏，且所有暂存均按明确路径执行（**禁止 `git add .` 或 `git add -A`**）。

## 1. 改版本号与同步文档（顺序不能颠倒）

1. 更新 `package.json` 的 `version`（可用 `npm version <x.y.z> --no-git-tag-version` 同步 `package-lock.json`）。
2. 在 `CHANGELOG.md` **顶部**新增一节，标题必须严格等于 `## <version>`（例如 `## 0.4.2`），供 Release CI 截取正文。
3. 同步更新 `skills/plugin-tool-github/SKILL.md`、`README.md` 与 `docs/README.zh.md` 中的版本号、测试条数、工具清单与错误码表。

## 2. 本地验证与 Pre-Tag 门禁

```powershell
cd path/to/dsh-github

git fetch origin --tags
npm ci --registry=https://registry.npmjs.org/
npm run typecheck      # 覆盖 src/ 与 tests/
npm run build          # 先清空 lib/，重新编译并改写 lib/*.d.ts 相对后缀，随提交一起更新
git diff --exit-code -- lib/
npm run typecheck:dist # 验证 lib/index.d.ts 在 NodeNext 消费方下解析零报错
npm test               # 离线测试（HTTP 全部 mock + 编译产物 lib/index.js 冒烟）

# 提前校验 npm 登录状态与真实打包清单（防止先推 Tag 后发包失败）
npm whoami --registry=https://registry.npmjs.org/
npm pack --dry-run --registry=https://registry.npmjs.org/
```

确认 `npm pack --dry-run` 包含 `lib/`、`skills/`、`cordis.patch.yml`、`CHANGELOG.md`、`README.md`、`LICENSE`、`package.json`，且不包含 `README.zh.md`、`.env`、临时文件或 `*.tgz`。

## 3. 安全暂存、打 tag 并推送 GitHub

```powershell
cd path/to/dsh-github
git status --short
git add src lib tests scripts skills docs .github package.json package-lock.json tsconfig.json tsconfig.typecheck.json cordis.patch.yml CHANGELOG.md README.md RELEASE.md
git diff --cached --stat
git commit -m "release: v0.4.2 — <一句话说明>"
git tag v0.4.2
git push origin main
git push origin v0.4.2
```

推上去之后 `.github/workflows/release.yml` 会依次执行 `npm ci`、`npm run typecheck`、`npm run build`、`lib/` 防漂移检查、`npm run typecheck:dist`、`npm test`、`npm pack` 并按 `CHANGELOG.md` 首节幂等创建/更新带 `.tgz` 附件的 GitHub Release（含 `-` 预发布标签自动标记 `prerelease`）。

## 4. 发布到 npm 官方源与线上验收

始终显式指定 `--registry=https://registry.npmjs.org/`，避免本机镜像配置导致只读报错：

```powershell
npm publish --access public --registry=https://registry.npmjs.org/
npm view dsh-plugin-github version readmeFilename --registry=https://registry.npmjs.org/
```

确认线上 `version` 等于目标版本且 `readmeFilename` 为 `README.md`。若账号开启 2FA，请在交互终端执行 `npm publish` 完成浏览器确认。

### 兜底：CI 不可用时手工发 GitHub Release

```powershell
npm pack --registry=https://registry.npmjs.org/   # 产出 dsh-plugin-github-<version>.tgz
```

在仓库页 **Releases → Draft a new release** → 选/建 tag `v<version>` → 贴 `CHANGELOG.md` 对应小节 → 上传 `.tgz` → **Publish release**（随后删除本地 `.tgz`）。

## 5. 仓库首页与上架

**About**（上限 350 字符）：

> Unofficial DeepSeek Harness plugin: four orthogonal read-only GitHub tools (github_search,
> github_repo, github_issue_pr, github_git) for search, repo/tree/file/releases, PR diffs &
> reviews, commits, and compare. Anonymous by default, optional read-only token. 非官方社区插件。

**Topics**：`ai-agent` `deepseek` `deepseek-harness` `dsh-plugin` `github` `github-api` `llm-tools`

## 6. 版本线备忘

- `0.1.0`–`0.1.6`：基础检索与读取工具、路径编码、TLS 中间层诊断。
- `0.2.0`–`0.2.3`：代码搜索、目录与评论读取、反代前缀、路径穿越阻断、429 限流与英文首页防呆。
- `0.2.4`–`0.2.5`：DeepSeek Harness `v0.3.0-alpha.1` 适配（`host: 'independent'`、`retirement`、`engines.dsh`、`HarnessError` + `[CODE]` 贯通、全仓含测试类型检查与边界加固）。
- `0.2.6`：`github_get` 新增 `releases` / `release` 只读能力（UTC 时间戳、`Link` 分页、tag 路径穿越防护）与 Skill 越界回退规范。
- `0.2.7`：DeepSeek Harness `v0.4.0-alpha.1` 适配（`engines.dsh` 放宽至 `<0.5.0-0`、补齐 `0.4.0` 与 `cordis@4.2.2-alpha.x` / `schemastery@3.20.2-alpha.x` prerelease peers、升级 `devDependencies` 与锁文件、收紧 `GithubErrorCode` 强类型联合并补齐运行时自解释提示、精简运行期 `SKILL.md` 并补充 `0.3.0-rc.3+` Chat 模式白名单提示）。
- `0.3.0`：新增 `pr`/`pr_files`/`pr_review_comments`/`commits`/`commit`/`compare`/`tree`、`url` 快捷解析、`file` 行号截取与 1–5MB raw 回退、有界 `ETag` 304 省配额缓存、`tokenFile` 热读取、`search` `sort`/`order` 与 403 主限流精确归类。
- `0.3.1`：适配 DeepSeek Harness `v0.4.0-rc.1`（`cordis@~4.3.0`、`schemastery@~3.21.0`），并加固非回环明文 HTTP 凭据保护、25 MiB JSON / 1 MiB 错误流式响应上限、`parseGithubUrl` 域名白名单（支持 GHE `allowedHosts`）、`/contents` HTTP 403 `too_large` raw 回退与 `file()` `ref` 校验。
- `0.3.2`：非回环明文 HTTP + Token Fail-Closed、`tokenFile` `~/` 展开与 4 KiB/单行校验、JSON 错误响应 1 MiB 流式上限、`Config.allowedUrlHosts` 透传与 GHE origin 推导、可选接入 DSH 原生 `ctx.skills`（bundled rank 600）与 `ctx.credentials`、同源 HTTPS 3xx 提示、UTF-16 BOM 解码、`#L` 锚点、卸载清缓存、`engines.dsh` 收紧至 `>=0.1.6-0`、CI `lib/` 防漂移与可选 `test:live` 契约冒烟。
- `0.4.0`：破坏性拆分 `github_get` 为 3 个正交工具（`github_repo` / `github_issue_pr` / `github_git`）搭配 `github_search`；核心层模块化为 `types`/`url`/`http`/`mappers`/`provider`/`formatters`；修复两轮白盒审计与独立复查全部 29 项缺陷并补齐 `.d.ts` `.js` 重写、无断链 `.js.map` 与 Node 22/24 CI/Release 门禁。
- `0.4.1`：补丁加固——修复无 `ctx.credentials` 宿主下 `process.env` Token 静默失效；消除 `requestTimeoutMs`/`timeoutMs` 30s 超时竞态；修复 3 个分页格式化器严格预算与目录尾注截断；修复 raw 二进制回退体积失真与探针线性扫描；`3xx`/`401`/`403`/`404`/`410` 清理旧 ETag 缓存；目录 `origin` 跳过 `submodule`；全链路 `Number.isSafeInteger`、URL 覆写清理、真实 Token 来源提示与 `presentCall` 定位符标题；`build` 前清空 `lib/`、`NodeNext` `.d.ts` 消费方与 `lib/index.js` 冒烟校验及幂等固定 SHA 的 `release.yml`。
- `0.4.2`：适配 DeepSeek Harness `v0.4.1-alpha.1`（补齐 `dsh-* >=0.4.1-0`、`cordis >=4.3.1-0`、`schemastery >=3.21.1-0` `peerDependencies` 预发布区间消除 `npm` `ERESOLVE` 冲突，升级 `devDependencies`/锁文件至 `0.4.1-alpha.1`、`cordis@~4.3.1-alpha.1` 与 `schemastery@~3.21.1-alpha.1`，补齐清单与锁文件防漂移断言并同步双语文档；35 项单测与 `NodeNext` `.d.ts` 校验全绿并在 Desktop `0.4.1-alpha.1` PTC 完成 4/4 真网实机验证）。
- 四个工具的参数/返回结构是对模型与用户的契约，改动时 `skills/plugin-tool-github/SKILL.md`、`README.md`、`docs/README.zh.md` 与 `tests/` 须同步更新。
