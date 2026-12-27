/**
 * dsh-github: one DeepSeek Harness plugin that registers the github_search
 * and github_get tools backed by its self-contained GitHub REST API provider.
 * Anonymous by default; an optional token from the environment unlocks code
 * search and raises the rate limit.
 */

import { readFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { GithubApiProvider, GITHUB_DEFAULT_BASE_URL, GITHUB_DEFAULT_REQUEST_TIMEOUT_MS, GITHUB_DEFAULT_USER_AGENT, GITHUB_SEARCH_MAX_PER_PAGE } from './provider.ts'
import { applyGithubGetTool, applyGithubSearchTool, GITHUB_FILE_MAX_CHARS } from './tools.ts'

export { GithubApiProvider, GITHUB_DEFAULT_ALLOWED_URL_HOSTS, GITHUB_DEFAULT_BASE_URL, GITHUB_DEFAULT_REQUEST_TIMEOUT_MS, GITHUB_DEFAULT_USER_AGENT, GITHUB_ERROR_BODY_MAX_BYTES, GITHUB_ETAG_CACHE_MAX_BYTES, GITHUB_ETAG_CACHE_MAX_ENTRIES, GITHUB_JSON_RESPONSE_MAX_BYTES, GITHUB_PROVIDER_ID, GITHUB_RAW_FILE_MAX_BYTES, GITHUB_SEARCH_MAX_PER_PAGE, GITHUB_SEARCH_RESULT_CAP, GITHUB_TOKEN_FILE_MAX_BYTES, assertSafeRepoSegment, buildApiUrl, expandTildePath, inferWebOriginFromBaseUrl, isCredentialSafeUrl, isLoopbackHostname, mapCommitDetailData, mapCommitsData, mapCompareData, mapContentData, mapDiffFiles, mapFileData, mapIssueCommentsData, mapIssueData, mapPrData, mapPrFilesData, mapPrReviewCommentsData, mapReleaseData, mapReleasesData, mapRepoData, mapSearchData, mapTreeData, normalizeGitRef, normalizeReleaseTag, normalizeRepoPath, parseGithubUrl, patchSkipReason } from './provider.ts'
export type { GithubApiProviderOptions, ParseGithubUrlOptions, ParsedGithubUrl } from './provider.ts'
export { GITHUB_ERROR_CODES, GithubError } from './types.ts'
export type {
  GithubCommitDetail,
  GithubCommitSummary,
  GithubCommitsResult,
  GithubCompareResult,
  GithubContentResult,
  GithubDiffFile,
  GithubDirEntry,
  GithubDirResult,
  GithubErrorCode,
  GithubFileResult,
  GithubIssueComment,
  GithubIssueCommentsResult,
  GithubIssueDetail,
  GithubPrDetail,
  GithubPrFilesResult,
  GithubPrReviewComment,
  GithubPrReviewCommentsResult,
  GithubProviderLike,
  GithubReleaseAsset,
  GithubReleaseDetail,
  GithubReleasesResult,
  GithubRepoDetail,
  GithubSearchItem,
  GithubSearchKind,
  GithubSearchOrder,
  GithubSearchRequest,
  GithubSearchResult,
  GithubTreeEntry,
  GithubTreeResult,
} from './types.ts'
export {
  GITHUB_COMMENTS_MAX_CHARS,
  GITHUB_DIFF_MAX_CHARS,
  GITHUB_FILE_MAX_CHARS,
  GITHUB_LIST_DEFAULT_PER_PAGE,
  GITHUB_RELEASES_DEFAULT_PER_PAGE,
  GITHUB_RELEASES_MAX_CHARS,
  GITHUB_RELEASE_MAX_CHARS,
  GITHUB_SEARCH_DEFAULT_PER_PAGE,
  applyGithubGetTool,
  applyGithubSearchTool,
  formatCommitDetailOutput,
  formatCommitsOutput,
  formatCompareOutput,
  formatDirOutput,
  formatFileOutput,
  formatIssueCommentsOutput,
  formatIssueOutput,
  formatPrFilesOutput,
  formatPrOutput,
  formatPrReviewCommentsOutput,
  formatReleaseOutput,
  formatReleasesOutput,
  formatRepoOutput,
  formatSearchOutput,
  formatTreeOutput,
  githubFileOutput,
  parseGetArgs,
  parseSearchArgs,
  rethrowGithubToolError,
  safeSlice,
} from './tools.ts'
export type { GithubFileOutput, GithubGetKind, GithubSearchOutput, GithubSearchOutputItem, ParsedGetArgs } from './tools.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'dsh-plugin-github'

/** Services required before the plugin starts. */
export const inject = ['tools', 'systemPrompt']

/** Default cooperative tool-call timeout budget (ms). */
export const DEFAULT_GITHUB_TOOL_TIMEOUT_MS = 30_000

/** Environment variable naming the optional GitHub access token. */
export const DEFAULT_TOKEN_ENV = 'GITHUB_TOKEN'

/** Plugin config; every field is optional with env and constant defaults. */
export interface Config {
  /** API base URL override; defaults to api.github.com. */
  baseUrl?: string
  /** Optional GitHub Enterprise hostnames allowed by github_get(url=...) in addition to github.com. */
  allowedUrlHosts?: string[]
  /** Literal Bearer token; prefer ctx.credentials, tokenFile, or tokenEnv so no secret enters config files. */
  token?: string
  /**
   * File holding a read-only GitHub token (supports leading `~/`, max 4 KiB).
   * Re-read asynchronously on every request; unreadable files fall through.
   */
  tokenFile?: string
  /** Credential reference / environment variable naming the token; defaults to GITHUB_TOKEN. */
  tokenEnv?: string
  /** User-Agent header. */
  userAgent?: string
  /** Per-request timeout (ms). */
  requestTimeoutMs?: number
  /** Page-size ceiling for github_search. */
  searchMaxPerPage?: number
  /** File character cap for github_get. */
  fileMaxChars?: number
  /** Cooperative timeout budget (ms) for each tool. */
  timeoutMs?: number
}

export const Config: z<Config> = z.object({
  baseUrl: z.string(),
  allowedUrlHosts: z.array(z.string()),
  token: z.string().role('secret'),
  tokenFile: z.string(),
  tokenEnv: z.string().default(DEFAULT_TOKEN_ENV),
  userAgent: z.string(),
  requestTimeoutMs: z.number().min(1).default(GITHUB_DEFAULT_REQUEST_TIMEOUT_MS),
  searchMaxPerPage: z.number().step(1).min(1).max(GITHUB_SEARCH_MAX_PER_PAGE).default(30),
  fileMaxChars: z.number().step(1).min(1).default(GITHUB_FILE_MAX_CHARS),
  timeoutMs: z.number().step(1).min(1).default(DEFAULT_GITHUB_TOOL_TIMEOUT_MS),
})

/** Complete config after schemastery applies every field default. */
type ResolvedConfig = Required<Config>

const CREDENTIAL_REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/
const BUNDLED_SKILL_NAME = 'plugin-tool-github'
const BUNDLED_SKILL_PROVIDER = 'dsh-plugin-github'
const BUNDLED_SKILL_RANK = 600

interface OptionalCredentialsService {
  readonly resolve?: (ref: string) => Promise<{ readonly value?: string } | undefined> | { readonly value?: string } | undefined
}

interface BundledSkillCandidate {
  readonly name: string
  readonly description: string
  readonly invocation: { readonly modelInvocable: boolean; readonly userInvocable: boolean }
  readonly provider: string
  readonly source: 'bundled'
  readonly rank: number
  readonly resourceBase: { readonly kind: 'directory'; readonly path: string }
  readonly locator: string
}

interface OptionalSkillsService {
  readonly registerProvider?: (
    factory: (control: { readonly invalidate: () => void }) => {
      readonly name: string
      list(options: { readonly signal?: AbortSignal }): Promise<{ readonly candidates: readonly BundledSkillCandidate[]; readonly complete: boolean }>
      get(
        candidate: BundledSkillCandidate,
        options: { readonly signal?: AbortSignal },
      ): Promise<(Omit<BundledSkillCandidate, 'rank' | 'locator'> & { readonly content: string }) | undefined>
    },
  ) => () => void
}

/** A non-blank trimmed string reading of an optional config value. */
function configured(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

/** Parse minimal YAML frontmatter (`name`, `description`) from a bundled SKILL.md without extra dependencies. */
function parseBundledSkillMarkdown(raw: string): { readonly description: string; readonly content: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw)
  if (match?.[1] === undefined) {
    throw new Error('bundled SKILL.md is missing YAML frontmatter')
  }
  let description = ''
  for (const line of match[1].split(/\r?\n/)) {
    const descMatch = /^description:\s*(.+)$/.exec(line.trim())
    if (descMatch?.[1] !== undefined) {
      description = descMatch[1].trim().replace(/^['"]|['"]$/g, '')
      break
    }
  }
  if (description.length === 0) {
    throw new Error('bundled SKILL.md is missing description')
  }
  return { description, content: raw.slice(match[0].length).trim() }
}

/**
 * Register the packaged `plugin-tool-github` skill on `ctx.skills` when that optional
 * service is mounted (bundled rank 600, so project/custom/user skills cleanly override it).
 */
function registerOptionalBundledSkill(ctx: Context): void {
  const skillRoot = fileURLToPath(new URL('../skills/', import.meta.url))
  const skillDir = join(skillRoot, BUNDLED_SKILL_NAME)
  const skillFile = join(skillDir, 'SKILL.md')
  ;(ctx as unknown as { inject: (deps: readonly string[], cb: (innerCtx: Context) => void) => void }).inject(['skills'], (innerCtx) => {
    const skills = (
      (innerCtx as unknown as { skills?: OptionalSkillsService }).skills ??
      (innerCtx as unknown as { get?: (key: string) => unknown }).get?.('skills')
    ) as OptionalSkillsService | undefined
    if (skills === undefined || typeof skills.registerProvider !== 'function') return
    const dispose = skills.registerProvider((control) => ({
      name: BUNDLED_SKILL_PROVIDER,
      async list(options) {
        let raw: string
        try {
          raw = await readFile(skillFile, { encoding: 'utf8', signal: options.signal })
        } catch (error: unknown) {
          if (options.signal?.aborted === true) throw error
          const code = error instanceof Error && 'code' in error ? (error as { code?: unknown }).code : undefined
          return { candidates: [], complete: code === 'ENOENT' || code === 'ENOTDIR' }
        }
        try {
          const parsed = parseBundledSkillMarkdown(raw)
          return {
            candidates: [{
              name: BUNDLED_SKILL_NAME,
              description: parsed.description,
              invocation: { modelInvocable: true, userInvocable: true },
              provider: BUNDLED_SKILL_PROVIDER,
              source: 'bundled',
              rank: BUNDLED_SKILL_RANK,
              resourceBase: { kind: 'directory', path: skillDir.split(sep).join('/') },
              locator: skillFile,
            }],
            complete: true,
          }
        } catch {
          return { candidates: [], complete: true }
        }
      },
      async get(candidate, options) {
        let raw: string
        try {
          raw = await readFile(candidate.locator, { encoding: 'utf8', signal: options.signal })
        } catch (error: unknown) {
          if (options.signal?.aborted === true) throw error
          const code = error instanceof Error && 'code' in error ? (error as { code?: unknown }).code : undefined
          if (code === 'ENOENT' || code === 'ENOTDIR') {
            control.invalidate()
            return undefined
          }
          throw error
        }
        try {
          const parsed = parseBundledSkillMarkdown(raw)
          const { rank: _rank, locator: _locator, ...summary } = candidate
          return { ...summary, content: parsed.content }
        } catch {
          control.invalidate()
          return undefined
        }
      },
    }))
    if (typeof dispose === 'function') {
      innerCtx.effect(() => () => {
        try {
          dispose()
        } catch {
          // Ignore double-dispose when the host service already cleaned up the provider.
        }
      })
    }
  })
}

/** The model-facing guidance registered with the system prompt. */
const GUIDANCE = 'Use github_search to find GitHub repositories, issues/PRs, or code (requires token); follow up with github_get (by kind+owner+repo or url) to read repo, issue, issue_comments, pr, pr_files, pr_review_comments, commits, commit, compare, tree, dir, file (with optional startLine/endLine), releases, or release in full. Cite the GitHub URL as a markdown link when you use its content.'

/**
 * Register both GitHub tools and the system prompt section against a
 * self-contained REST provider. Registrations are effect-scoped, so they
 * unregister cleanly with the plugin fiber.
 * @param ctx - context whose tools and systemPrompt registries receive the
 *   registrations.
 * @param config - schemastery-defaulted plugin config.
 */
export function apply(ctx: Context, config: Config): void {
  const resolved = config as ResolvedConfig
  const baseUrl = configured(resolved.baseUrl)
  if (baseUrl !== undefined) {
    try {
      const parsed = new URL(baseUrl)
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('scheme must be http or https')
    } catch (cause: unknown) {
      throw new Error('dsh-github: baseUrl must be a valid http(s) URL: ' + String(cause))
    }
  }
  const allowedUrlHosts = Array.isArray(resolved.allowedUrlHosts)
    ? resolved.allowedUrlHosts.map(h => h.trim()).filter(h => h.length > 0)
    : undefined
  const literalToken = configured(resolved.token)
  const tokenFile = configured(resolved.tokenFile)
  const tokenEnvName = configured(resolved.tokenEnv)
  const tokenResolver = tokenEnvName === undefined
    ? undefined
    : async (): Promise<string | undefined> => {
        const credentials = (ctx as unknown as { get?: (key: string) => unknown }).get?.('credentials') as OptionalCredentialsService | undefined
        if (credentials !== undefined && typeof credentials.resolve === 'function' && CREDENTIAL_REF_PATTERN.test(tokenEnvName)) {
          try {
            const entry = await credentials.resolve(tokenEnvName)
            const stored = entry?.value?.trim()
            if (stored !== undefined && stored.length > 0) return stored
          } catch {
            // Fall through to ambient process.env[tokenEnvName] if credentials lookup fails.
          }
        }
        const envVal = process.env[tokenEnvName]?.trim()
        return envVal !== undefined && envVal.length > 0 ? envVal : undefined
      }
  const provider = new GithubApiProvider({
    baseUrl: baseUrl ?? GITHUB_DEFAULT_BASE_URL,
    ...literalToken === undefined ? {} : { token: literalToken },
    ...tokenFile === undefined ? {} : { tokenFile },
    ...tokenResolver === undefined ? {} : { tokenResolver },
    userAgent: configured(resolved.userAgent) ?? GITHUB_DEFAULT_USER_AGENT,
    requestTimeoutMs: resolved.requestTimeoutMs,
  })
  ctx.effect(() => () => { provider.clearCache() })
  ctx.systemPrompt.section({
    name: 'tool:github',
    order: 2160,
    interpolate: false,
    text: GUIDANCE,
    retirement: 'The GitHub tools are no longer available. Their guidance no longer applies.',
  })
  applyGithubSearchTool(ctx, provider, resolved.searchMaxPerPage, resolved.timeoutMs)
  applyGithubGetTool(ctx, provider, resolved.fileMaxChars, resolved.timeoutMs, allowedUrlHosts)
  registerOptionalBundledSkill(ctx)
}
