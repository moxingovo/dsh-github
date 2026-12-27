/**
 * The GitHub REST API provider: repository/issue/code search, repository,
 * issue, pull request, review comments, commits, compare, recursive tree,
 * release details, directory listings, base64/raw file content decoding, and
 * bounded in-memory ETag/304 conditional caching. Anonymous by default; an
 * optional token (literal, tokenFile, tokenEnv, or tokenResolver) unlocks code
 * search and raises the rate limit. Every request refuses redirects, and the
 * token is only ever sent to the configured API host.
 */

import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type {
  GithubCommitDetail,
  GithubCommitSummary,
  GithubCommitsResult,
  GithubCompareResult,
  GithubContentResult,
  GithubDiffFile,
  GithubDirEntry,
  GithubDirResult,
  GithubFileResult,
  GithubIssueComment,
  GithubIssueCommentsResult,
  GithubIssueDetail,
  GithubPrDetail,
  GithubPrFilesResult,
  GithubPrReviewComment,
  GithubPrReviewCommentsResult,
  GithubReleaseAsset,
  GithubReleaseDetail,
  GithubReleasesResult,
  GithubRepoDetail,
  GithubSearchItem,
  GithubSearchRequest,
  GithubSearchResult,
  GithubTreeEntry,
  GithubTreeResult,
} from './types.ts'
import { GithubError } from './types.ts'

export { GITHUB_ERROR_CODES, GithubError } from './types.ts'
export type { GithubErrorCode } from './types.ts'

/** Provider registry id for the REST API implementation. */
export const GITHUB_PROVIDER_ID = 'github-api'

/** Default API base URL. */
export const GITHUB_DEFAULT_BASE_URL = 'https://api.github.com'

/** Default User-Agent header (GitHub requires one). */
export const GITHUB_DEFAULT_USER_AGENT = 'dsh-github'

/** Default per-request timeout (ms). */
export const GITHUB_DEFAULT_REQUEST_TIMEOUT_MS = 30_000

/** The search endpoints' hard ceiling on page size (the API maximum). */
export const GITHUB_SEARCH_MAX_PER_PAGE = 100

/** GitHub Search API returns at most the first 1000 results for any query. */
export const GITHUB_SEARCH_RESULT_CAP = 1000

/** Ceiling for streaming raw file downloads when `/contents` omits base64 (>1 MB). */
export const GITHUB_RAW_FILE_MAX_BYTES = 5 * 1024 * 1024

/** Ceiling for streaming JSON API response reads (25 MiB). */
export const GITHUB_JSON_RESPONSE_MAX_BYTES = 25 * 1024 * 1024

/** Ceiling for streaming non-2xx error response body reads (1 MiB). */
export const GITHUB_ERROR_BODY_MAX_BYTES = 1 * 1024 * 1024

/** Maximum allowed size for a `tokenFile` (4 KiB) to prevent accidental large-file reads. */
export const GITHUB_TOKEN_FILE_MAX_BYTES = 4 * 1024

/** Default allowed hostnames for `parseGithubUrl`. */
export const GITHUB_DEFAULT_ALLOWED_URL_HOSTS: readonly string[] = ['github.com', 'www.github.com']

/** Default bounded ETag cache entry ceiling. */
export const GITHUB_ETAG_CACHE_MAX_ENTRIES = 100

/** Default bounded ETag cache total estimated byte ceiling (12 MiB). */
export const GITHUB_ETAG_CACHE_MAX_BYTES = 12 * 1024 * 1024

const GITHUB_ETAG_SINGLE_ENTRY_MAX_BYTES = 2 * 1024 * 1024

const REPO_SEGMENT_PATTERN = /^[A-Za-z0-9_.-]+$/

const LOCKFILE_BASENAMES: ReadonlySet<string> = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'cargo.lock',
  'poetry.lock',
  'composer.lock',
  'go.sum',
  'podfile.lock',
  'gemfile.lock',
  'uv.lock',
  'bun.lock',
  'bun.lockb',
])

const BINARY_EXTENSIONS: ReadonlySet<string> = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.tiff', '.psd',
  '.pdf', '.zip', '.tar', '.gz', '.tgz', '.7z', '.rar', '.bz2', '.xz',
  '.wasm', '.exe', '.dll', '.so', '.dylib', '.bin', '.o', '.a',
  '.sqlite', '.db', '.mp4', '.mov', '.webm', '.mp3', '.wav', '.ogg', '.flac',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
])

/** Slice text to at most maxChars UTF-16 code units without splitting a surrogate pair. */
export function safeSlice(text: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  if (text.length <= maxChars) return text
  const last = text.charCodeAt(maxChars - 1)
  if (last >= 0xd800 && last <= 0xdbff) {
    return text.slice(0, maxChars - 1)
  }
  return text.slice(0, maxChars)
}

function assertPositiveInt(value: number, label: string, max?: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new GithubError('github ' + label + ' must be a positive integer', 'GITHUB_BAD_REQUEST')
  }
  if (max !== undefined && value > max) {
    throw new GithubError('github ' + label + ' exceeds the maximum of ' + String(max), 'GITHUB_BAD_REQUEST')
  }
  return value
}

/** Reject blank names, invalid characters, and dot/dot-dot traversal segments. */
export function assertSafeRepoSegment(value: string, label: 'owner' | 'repo'): string {
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed === '.' || trimmed === '..' || !REPO_SEGMENT_PATTERN.test(trimmed)) {
    throw new GithubError(
      'github ' + label + ' must be a valid repository identifier (letters, digits, dots, dashes, underscores; "." and ".." are forbidden)',
      'GITHUB_BAD_REQUEST',
    )
  }
  return trimmed
}

/** Normalize a repository-relative path and reject any "." or ".." traversal segments or control characters. */
export function normalizeRepoPath(rawPath: string): string {
  if (/[\x00-\x1f\x7f\\]/.test(rawPath)) {
    throw new GithubError('github path must not contain control characters or backslashes', 'GITHUB_BAD_REQUEST')
  }
  const cleaned = rawPath.trim().replace(/^\/+|\/+$/g, '')
  if (cleaned.length === 0) return ''
  const segments = cleaned.split('/')
  for (const seg of segments) {
    if (seg.length === 0 || seg === '.' || seg === '..') {
      throw new GithubError('github path must not contain empty, ".", or ".." segments', 'GITHUB_BAD_REQUEST')
    }
  }
  return cleaned
}

/** Validate a release tag name and reject blank values, control characters, or empty/"."/".." path segments. */
export function normalizeReleaseTag(rawTag: string): string {
  const trimmed = rawTag.trim()
  if (trimmed.length === 0) {
    throw new GithubError('github tag must be a non-empty string', 'GITHUB_BAD_REQUEST')
  }
  if (/[\x00-\x1f\x7f\\]/.test(trimmed)) {
    throw new GithubError('github tag must not contain control characters or backslashes', 'GITHUB_BAD_REQUEST')
  }
  for (const seg of trimmed.split('/')) {
    if (seg.length === 0 || seg === '.' || seg === '..') {
      throw new GithubError('github tag must not contain empty, ".", or ".." segments', 'GITHUB_BAD_REQUEST')
    }
  }
  return trimmed
}

/** Validate a Git ref (branch, tag, or SHA) and reject traversal segments, spaces, control chars, or query/fragment delimiters. */
export function normalizeGitRef(rawRef: string, label = 'ref'): string {
  const trimmed = rawRef.trim()
  if (trimmed.length === 0) {
    throw new GithubError('github ' + label + ' must be a non-empty string', 'GITHUB_BAD_REQUEST')
  }
  if (/[\x00-\x1f\x7f\s?#\\]/.test(trimmed) || trimmed.includes('..')) {
    throw new GithubError('github ' + label + ' must not contain whitespace, control characters, "..", "?", "#", or "\\"', 'GITHUB_BAD_REQUEST')
  }
  for (const seg of trimmed.split('/')) {
    if (seg.length === 0 || seg === '.' || seg === '..') {
      throw new GithubError('github ' + label + ' must not contain empty, ".", or ".." segments', 'GITHUB_BAD_REQUEST')
    }
  }
  return trimmed
}

/** Parsed fields extracted from a canonical GitHub web URL (e.g. PR, issue, blob, tree, commit, compare, release). */
export interface ParsedGithubUrl {
  readonly kind: 'repo' | 'issue' | 'pr' | 'pr_files' | 'commit' | 'commits' | 'compare' | 'file' | 'dir' | 'releases' | 'release'
  readonly owner: string
  readonly repo: string
  readonly number?: number
  readonly path?: string
  readonly ref?: string
  readonly tag?: string
  readonly base?: string
  readonly head?: string
  readonly startLine?: number
  readonly endLine?: number
}

function normalizeHostname(hostname: string): string {
  let host = hostname.trim().toLowerCase()
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  while (host.endsWith('.')) host = host.slice(0, -1)
  return host
}

/** Return true when hostname points to a local loopback interface (localhost, 127.0.0.0/8, ::1). */
export function isLoopbackHostname(hostname: string): boolean {
  const host = normalizeHostname(hostname)
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') return true
  if (/^127(?:\.\d{1,3}){3}$/.test(host)) {
    return host.split('.').every(part => Number(part) >= 0 && Number(part) <= 255)
  }
  return false
}

/** Only send Authorization headers over HTTPS, or explicit local loopback URLs for testing. */
export function isCredentialSafeUrl(url: URL): boolean {
  return url.protocol === 'https:' || isLoopbackHostname(url.hostname)
}

/** Options for `parseGithubUrl`. */
export interface ParseGithubUrlOptions {
  /** Additional allowed GitHub Enterprise hostnames (exact host match, case-insensitive). */
  readonly allowedHosts?: readonly string[]
}

/** Parse a GitHub repository/resource web URL into normalized github_get parameters. */
export function parseGithubUrl(rawUrl: string, options: ParseGithubUrlOptions = {}): ParsedGithubUrl {
  const trimmed = rawUrl.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch (cause: unknown) {
    throw new GithubError('github url must be a valid http(s) URL', 'GITHUB_BAD_REQUEST', { cause })
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new GithubError('github url must use http or https', 'GITHUB_BAD_REQUEST')
  }
  const host = normalizeHostname(parsed.hostname)
  const allowedHosts = new Set<string>(GITHUB_DEFAULT_ALLOWED_URL_HOSTS)
  if (options.allowedHosts !== undefined) {
    for (const h of options.allowedHosts) {
      const normalized = normalizeHostname(h)
      if (normalized.length > 0) allowedHosts.add(normalized)
    }
  }
  if (!allowedHosts.has(host)) {
    throw new GithubError('github url host "' + parsed.hostname + '" is not allowed (expected github.com)', 'GITHUB_BAD_REQUEST')
  }
  const segments = parsed.pathname.split('/').filter(seg => seg.length > 0).map(seg => {
    try {
      return decodeURIComponent(seg)
    } catch {
      return seg
    }
  })
  if (segments.length < 2) {
    throw new GithubError('github url must include owner and repo (e.g. https://github.com/owner/repo)', 'GITHUB_BAD_REQUEST')
  }
  const owner = assertSafeRepoSegment(segments[0]!, 'owner')
  const rawRepo = segments[1]!.endsWith('.git') ? segments[1]!.slice(0, -4) : segments[1]!
  const repo = assertSafeRepoSegment(rawRepo, 'repo')
  if (segments.length === 2) {
    return { kind: 'repo', owner, repo }
  }
  const section = segments[2]
  if (section === 'issues' && segments[3] !== undefined && /^\d+$/.test(segments[3])) {
    return { kind: 'issue', owner, repo, number: assertPositiveInt(Number(segments[3]), 'number') }
  }
  if (section === 'pull' && segments[3] !== undefined && /^\d+$/.test(segments[3])) {
    const number = assertPositiveInt(Number(segments[3]), 'number')
    if (segments[4] === 'files') return { kind: 'pr_files', owner, repo, number }
    return { kind: 'pr', owner, repo, number }
  }
  if (section === 'commit' && segments[3] !== undefined) {
    return { kind: 'commit', owner, repo, ref: normalizeGitRef(segments[3], 'ref') }
  }
  if (section === 'commits') {
    const ref = segments.length > 3 ? normalizeGitRef(segments.slice(3).join('/'), 'ref') : undefined
    return { kind: 'commits', owner, repo, ...(ref === undefined ? {} : { ref }) }
  }
  if (section === 'compare' && segments[3] !== undefined) {
    const spec = segments.slice(3).join('/')
    const dotsIdx = spec.includes('...') ? spec.indexOf('...') : spec.indexOf('..')
    const sepLen = spec.includes('...') ? 3 : 2
    if (dotsIdx <= 0 || dotsIdx + sepLen >= spec.length) {
      throw new GithubError('github compare url must follow /compare/<base>...<head>', 'GITHUB_BAD_REQUEST')
    }
    const base = normalizeGitRef(spec.slice(0, dotsIdx), 'base')
    const head = normalizeGitRef(spec.slice(dotsIdx + sepLen), 'head')
    return { kind: 'compare', owner, repo, base, head }
  }
  if (section === 'blob' && segments.length >= 5) {
    const ref = normalizeGitRef(segments[3]!, 'ref')
    const path = normalizeRepoPath(segments.slice(4).join('/'))
    if (path.length === 0) throw new GithubError('github blob url is missing a file path', 'GITHUB_BAD_REQUEST')
    let startLine: number | undefined
    let endLine: number | undefined
    if (parsed.hash.length > 0) {
      const lineMatch = /^#L(\d+)(?:-L?(\d+))?$/i.exec(parsed.hash)
      if (lineMatch !== null) {
        startLine = assertPositiveInt(Number(lineMatch[1]), 'startLine')
        endLine = lineMatch[2] !== undefined
          ? assertPositiveInt(Number(lineMatch[2]), 'endLine')
          : startLine
        if (endLine < startLine) {
          throw new GithubError('github url line range endLine must be >= startLine', 'GITHUB_BAD_REQUEST')
        }
      }
    }
    return {
      kind: 'file',
      owner,
      repo,
      ref,
      path,
      ...(startLine === undefined ? {} : { startLine }),
      ...(endLine === undefined ? {} : { endLine }),
    }
  }
  if (section === 'tree' && segments.length >= 4) {
    const ref = normalizeGitRef(segments[3]!, 'ref')
    const path = segments.length > 4 ? normalizeRepoPath(segments.slice(4).join('/')) : ''
    return { kind: 'dir', owner, repo, ref, path }
  }
  if (section === 'releases') {
    if (segments[3] === 'tag' && segments.length >= 5) {
      return { kind: 'release', owner, repo, tag: normalizeReleaseTag(segments.slice(4).join('/')) }
    }
    if (segments[3] === 'latest') {
      return { kind: 'release', owner, repo }
    }
    return { kind: 'releases', owner, repo }
  }
  throw new GithubError('unsupported GitHub URL path: ' + parsed.pathname, 'GITHUB_BAD_REQUEST')
}

/** Classify diff files whose patch should be omitted to protect context budgets. */
export function patchSkipReason(filename: string): string | undefined {
  const lower = filename.toLowerCase()
  const base = lower.split('/').pop() ?? lower
  if (LOCKFILE_BASENAMES.has(base)) return 'lockfile'
  if (base.endsWith('.min.js') || base.endsWith('.min.css') || base.endsWith('.map')) return 'minified'
  const dot = base.lastIndexOf('.')
  if (dot !== -1 && BINARY_EXTENSIONS.has(base.slice(dot))) return 'binary'
  return undefined
}

/** Options for one provider instance. */
export interface GithubApiProviderOptions {
  /** API base URL; defaults to GITHUB_DEFAULT_BASE_URL. Supports reverse proxies with path prefixes. */
  baseUrl?: string
  /** Optional Bearer token; highest precedence over tokenFile/tokenEnv/tokenResolver. */
  token?: string
  /**
   * File holding a read-only GitHub token. Re-read asynchronously on every
   * request so rotating the token requires no restart; unreadable files fall through.
   */
  tokenFile?: string
  /** Environment variable naming the token, read dynamically on every request when token/tokenFile are absent. */
  tokenEnv?: string
  /** Optional async/sync fallback token resolver checked after token/tokenFile/tokenEnv. */
  tokenResolver?: () => Promise<string | undefined> | string | undefined
  /** User-Agent header; defaults to GITHUB_DEFAULT_USER_AGENT. */
  userAgent?: string
  /** Per-request timeout (ms); defaults to GITHUB_DEFAULT_REQUEST_TIMEOUT_MS. */
  requestTimeoutMs?: number
  /** Bounded in-memory ETag cache max entries (default 100; set 0 to disable). */
  etagCacheMaxEntries?: number
  /** Bounded in-memory ETag cache total estimated bytes (default 12 MiB). */
  etagCacheMaxBytes?: number
}

interface EtagCacheEntry {
  readonly etag: string
  readonly body: unknown
  readonly headers: ReadonlyArray<readonly [string, string]>
  readonly bytes: number
}

/**
 * Join baseUrl and an API path without stripping any path prefix in baseUrl
 * (e.g. `https://proxy.example/https://api.github.com` stays intact).
 */
export function buildApiUrl(baseUrl: string, path: string, params: Readonly<Record<string, string | number>>): URL {
  const normalizedBase = baseUrl.replace(/\/+$/, '')
  const normalizedPath = path.startsWith('/') ? path : '/' + path
  const url = new URL(normalizedBase + normalizedPath)
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value))
  return url
}

function encodePathSegments(value: string): string {
  return value.split('/').map(segment => encodeURIComponent(segment)).join('/')
}

/** Expand a leading `~` or `~/` (or `~\`) segment against the current user's home directory. */
export function expandTildePath(filePath: string): string {
  if (filePath === '~') return homedir()
  if (filePath.startsWith('~/') || filePath.startsWith('~\\')) {
    return join(homedir(), filePath.slice(2))
  }
  return filePath
}

/** Validate a resolved Bearer token to keep multiline/non-ASCII values out of HTTP headers. */
function assertValidTokenValue(raw: string, source: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return ''
  if (!/^[\x21-\x7e]+$/.test(trimmed)) {
    throw new GithubError(
      'github token from ' + source + ' must be a single-line printable ASCII token without spaces or control characters',
      'GITHUB_BAD_REQUEST',
    )
  }
  return trimmed
}

/** Infer the GitHub web origin for fallback HTML links from the configured API baseUrl. */
export function inferWebOriginFromBaseUrl(baseUrl: string): string {
  try {
    const parsed = new URL(baseUrl)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return 'https://github.com'
    const host = normalizeHostname(parsed.hostname)
    if (host === 'api.github.com' || parsed.pathname.toLowerCase().includes('api.github.com')) {
      return 'https://github.com'
    }
    if (host.startsWith('api.') && host.length > 4) {
      const portPart = parsed.port.length > 0 ? ':' + parsed.port : ''
      return parsed.protocol + '//' + host.slice(4) + portPart
    }
    return parsed.origin
  } catch {
    return 'https://github.com'
  }
}

/** Build the structured message for refused 3xx responses, surfacing same-origin HTTPS rename hints safely. */
function formatRedirectRefusedMessage(status: number, requestUrl: URL, headers: Headers): string {
  const base = 'github refused a redirect (HTTP ' + String(status) + ') from ' + requestUrl.host
  if (requestUrl.protocol !== 'https:' || (status !== 301 && status !== 302 && status !== 307 && status !== 308)) {
    return base
  }
  const location = headers.get('location')?.trim()
  if (location === undefined || location.length === 0) return base
  try {
    const target = new URL(location, requestUrl)
    if (target.origin === requestUrl.origin && target.protocol === 'https:') {
      return base + '; same-origin target: ' + target.pathname + ' (the repository may have been renamed or moved)'
    }
  } catch {
    // Ignore malformed Location headers.
  }
  return base
}

/** The REST provider with bounded in-memory ETag/304 conditional caching and dynamic token resolution. */
export class GithubApiProvider {
  readonly id = GITHUB_PROVIDER_ID

  private readonly options: GithubApiProviderOptions
  private readonly etagCache = new Map<string, EtagCacheEntry>()
  private readonly etagMaxEntries: number
  private readonly etagMaxBytes: number
  private etagCurrentBytes = 0

  constructor(options: GithubApiProviderOptions = {}) {
    this.options = options
    this.etagMaxEntries = Math.max(0, options.etagCacheMaxEntries ?? GITHUB_ETAG_CACHE_MAX_ENTRIES)
    this.etagMaxBytes = Math.max(0, options.etagCacheMaxBytes ?? GITHUB_ETAG_CACHE_MAX_BYTES)
  }

  /** Always usable: anonymous access needs no credentials. */
  available(): boolean {
    return true
  }

  /** Clear all in-memory ETag cache entries (invoked on plugin dispose). */
  clearCache(): void {
    this.etagCache.clear()
    this.etagCurrentBytes = 0
  }

  /** Search repositories, issues, or code. */
  async search(request: GithubSearchRequest, signal?: AbortSignal): Promise<GithubSearchResult> {
    const scope = request.kind === 'repositories' ? 'repositories' : request.kind === 'code' ? 'code' : 'issues'
    const extraHeaders = request.kind === 'code'
      ? { accept: 'application/vnd.github.text-match+json' }
      : undefined
    const params: Record<string, string | number> = {
      q: request.query,
      page: request.page,
      per_page: request.perPage,
    }
    if (request.sort !== undefined && request.sort.trim().length > 0) params.sort = request.sort.trim()
    if (request.order !== undefined) params.order = request.order
    const data = await this.requestJson('/search/' + scope, params, signal, extraHeaders, false)
    return mapSearchData(data, request.kind, request.page, request.perPage)
  }

  /** Fetch one repository's metadata. */
  async repo(request: { readonly owner: string; readonly repo: string }, signal?: AbortSignal): Promise<GithubRepoDetail> {
    const owner = assertSafeRepoSegment(request.owner, 'owner')
    const repo = assertSafeRepoSegment(request.repo, 'repo')
    const data = await this.requestJson('/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo), {}, signal)
    return mapRepoData(data)
  }

  /** Fetch one issue or pull request. */
  async issue(request: { readonly owner: string; readonly repo: string; readonly number: number }, signal?: AbortSignal): Promise<GithubIssueDetail> {
    const owner = assertSafeRepoSegment(request.owner, 'owner')
    const repo = assertSafeRepoSegment(request.repo, 'repo')
    const issueNumber = assertPositiveInt(request.number, 'number')
    const data = await this.requestJson('/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/issues/' + String(issueNumber), {}, signal)
    return mapIssueData(data)
  }

  /** Fetch one page of comments under an issue or pull request. */
  async issueComments(
    request: { readonly owner: string; readonly repo: string; readonly number: number; readonly page: number; readonly perPage: number },
    signal?: AbortSignal,
  ): Promise<GithubIssueCommentsResult> {
    const owner = assertSafeRepoSegment(request.owner, 'owner')
    const repo = assertSafeRepoSegment(request.repo, 'repo')
    const issueNumber = assertPositiveInt(request.number, 'number')
    const page = assertPositiveInt(request.page, 'page')
    const perPage = assertPositiveInt(request.perPage, 'perPage', GITHUB_SEARCH_MAX_PER_PAGE)
    const { body, headers } = await this.requestJsonWithHeaders(
      '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/issues/' + String(issueNumber) + '/comments',
      { page, per_page: perPage },
      signal,
    )
    return mapIssueCommentsData(body, owner, repo, issueNumber, page, perPage, headers)
  }

  /** Fetch one pull request's full metadata (branches, SHAs, diff stats, merge status). */
  async pr(request: { readonly owner: string; readonly repo: string; readonly number: number }, signal?: AbortSignal): Promise<GithubPrDetail> {
    const owner = assertSafeRepoSegment(request.owner, 'owner')
    const repo = assertSafeRepoSegment(request.repo, 'repo')
    const prNumber = assertPositiveInt(request.number, 'number')
    const data = await this.requestJson('/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/pulls/' + String(prNumber), {}, signal)
    return mapPrData(data)
  }

  /** Fetch one page of changed files & bounded patches for a pull request (optionally filtered by path prefix). */
  async prFiles(
    request: { readonly owner: string; readonly repo: string; readonly number: number; readonly page: number; readonly perPage: number; readonly path?: string },
    signal?: AbortSignal,
  ): Promise<GithubPrFilesResult> {
    const owner = assertSafeRepoSegment(request.owner, 'owner')
    const repo = assertSafeRepoSegment(request.repo, 'repo')
    const prNumber = assertPositiveInt(request.number, 'number')
    const page = assertPositiveInt(request.page, 'page')
    const perPage = assertPositiveInt(request.perPage, 'perPage', GITHUB_SEARCH_MAX_PER_PAGE)
    const pathPrefix = request.path === undefined || request.path.trim().length === 0 ? undefined : normalizeRepoPath(request.path)
    const { body, headers } = await this.requestJsonWithHeaders(
      '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/pulls/' + String(prNumber) + '/files',
      { page, per_page: perPage },
      signal,
    )
    return mapPrFilesData(body, owner, repo, prNumber, page, perPage, headers, pathPrefix)
  }

  /** Fetch one page of inline code-review comments for a pull request. */
  async prReviewComments(
    request: { readonly owner: string; readonly repo: string; readonly number: number; readonly page: number; readonly perPage: number },
    signal?: AbortSignal,
  ): Promise<GithubPrReviewCommentsResult> {
    const owner = assertSafeRepoSegment(request.owner, 'owner')
    const repo = assertSafeRepoSegment(request.repo, 'repo')
    const prNumber = assertPositiveInt(request.number, 'number')
    const page = assertPositiveInt(request.page, 'page')
    const perPage = assertPositiveInt(request.perPage, 'perPage', GITHUB_SEARCH_MAX_PER_PAGE)
    const { body, headers } = await this.requestJsonWithHeaders(
      '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/pulls/' + String(prNumber) + '/comments',
      { page, per_page: perPage },
      signal,
    )
    return mapPrReviewCommentsData(body, owner, repo, prNumber, page, perPage, headers)
  }

  /** Fetch one page of repository commits (optionally filtered by ref/sha, path, author, since, until). */
  async commits(
    request: { readonly owner: string; readonly repo: string; readonly ref?: string; readonly path?: string; readonly author?: string; readonly since?: string; readonly until?: string; readonly page: number; readonly perPage: number },
    signal?: AbortSignal,
  ): Promise<GithubCommitsResult> {
    const owner = assertSafeRepoSegment(request.owner, 'owner')
    const repo = assertSafeRepoSegment(request.repo, 'repo')
    const page = assertPositiveInt(request.page, 'page')
    const perPage = assertPositiveInt(request.perPage, 'perPage', GITHUB_SEARCH_MAX_PER_PAGE)
    const params: Record<string, string | number> = { page, per_page: perPage }
    const ref = request.ref !== undefined && request.ref.trim().length > 0 ? normalizeGitRef(request.ref, 'ref') : undefined
    const path = request.path !== undefined && request.path.trim().length > 0 ? normalizeRepoPath(request.path) : undefined
    if (ref !== undefined) params.sha = ref
    if (path !== undefined && path.length > 0) params.path = path
    if (request.author !== undefined && request.author.trim().length > 0) params.author = request.author.trim()
    if (request.since !== undefined && request.since.trim().length > 0) params.since = request.since.trim()
    if (request.until !== undefined && request.until.trim().length > 0) params.until = request.until.trim()
    const { body, headers } = await this.requestJsonWithHeaders(
      '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/commits',
      params,
      signal,
    )
    return mapCommitsData(body, owner, repo, page, perPage, headers, ref, path)
  }

  /** Fetch one commit's full metadata, diff stats, and bounded file patches. */
  async commit(request: { readonly owner: string; readonly repo: string; readonly ref: string }, signal?: AbortSignal): Promise<GithubCommitDetail> {
    const owner = assertSafeRepoSegment(request.owner, 'owner')
    const repo = assertSafeRepoSegment(request.repo, 'repo')
    const ref = normalizeGitRef(request.ref, 'ref')
    const data = await this.requestJson(
      '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/commits/' + encodePathSegments(ref),
      {},
      signal,
    )
    return mapCommitDetailData(data)
  }

  /** Compare two Git refs (`base...head`) returning commits and changed files. */
  async compare(
    request: { readonly owner: string; readonly repo: string; readonly base: string; readonly head: string },
    signal?: AbortSignal,
  ): Promise<GithubCompareResult> {
    const owner = assertSafeRepoSegment(request.owner, 'owner')
    const repo = assertSafeRepoSegment(request.repo, 'repo')
    const base = normalizeGitRef(request.base, 'base')
    const head = normalizeGitRef(request.head, 'head')
    const data = await this.requestJson(
      '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/compare/' + encodePathSegments(base) + '...' + encodePathSegments(head),
      {},
      signal,
    )
    return mapCompareData(data, owner, repo, base, head)
  }

  /** Fetch a recursive repository tree (`/git/trees/{ref}?recursive=1`) with optional path prefix and maxDepth filter. */
  async tree(
    request: { readonly owner: string; readonly repo: string; readonly ref?: string; readonly path?: string; readonly maxDepth?: number },
    signal?: AbortSignal,
  ): Promise<GithubTreeResult> {
    const owner = assertSafeRepoSegment(request.owner, 'owner')
    const repo = assertSafeRepoSegment(request.repo, 'repo')
    const ref = request.ref !== undefined && request.ref.trim().length > 0 ? normalizeGitRef(request.ref, 'ref') : 'HEAD'
    const pathPrefix = request.path !== undefined && request.path.trim().length > 0 ? normalizeRepoPath(request.path) : undefined
    if (request.maxDepth !== undefined) {
      assertPositiveInt(request.maxDepth, 'maxDepth', 20)
    }
    const data = await this.requestJson(
      '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/git/trees/' + encodePathSegments(ref),
      { recursive: 1 },
      signal,
    )
    return mapTreeData(data, owner, repo, ref, pathPrefix, request.maxDepth)
  }

  /**
   * Fetch one file's decoded text content (returns a directory listing if the path is a directory).
   * For files between 1 MB and 5 MB where `/contents` omits base64 inline data or returns HTTP 403 `too_large`,
   * falls back once to streaming `application/vnd.github.raw+json` with a hard 5 MB guard.
   */
  async file(
    request: { readonly owner: string; readonly repo: string; readonly path: string; readonly ref?: string },
    signal?: AbortSignal,
  ): Promise<GithubContentResult> {
    const owner = assertSafeRepoSegment(request.owner, 'owner')
    const repo = assertSafeRepoSegment(request.repo, 'repo')
    const cleanedPath = normalizeRepoPath(request.path)
    const ref = request.ref !== undefined && request.ref.trim().length > 0
      ? normalizeGitRef(request.ref, 'ref')
      : undefined
    const params: Record<string, string | number> = {}
    if (ref !== undefined) params.ref = ref
    // Path segments are encoded so spaces, CJK, and even #/? inside file
    // names survive URL construction (a raw '#' would become a fragment).
    const encodedPath = cleanedPath.length === 0 ? '' : encodePathSegments(cleanedPath)
    const endpoint = '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/contents' + (encodedPath.length > 0 ? '/' + encodedPath : '')
    const refSegment = ref !== undefined ? encodeURIComponent(ref) : 'HEAD'
    const webOrigin = inferWebOriginFromBaseUrl(this.options.baseUrl ?? GITHUB_DEFAULT_BASE_URL)
    const fallbackHtmlUrl = webOrigin + '/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/blob/' + refSegment + '/' + encodePathSegments(cleanedPath)
    let data: unknown
    try {
      data = await this.requestJson(endpoint, params, signal)
    } catch (error: unknown) {
      if (cleanedPath.length > 0 && isContentsTooLargeError(error)) {
        const bytes = await this.requestRawBytes(endpoint, params, GITHUB_RAW_FILE_MAX_BYTES, signal)
        const decoded = decodeTextBytes(bytes)
        if (decoded.isBinary) {
          return { entryType: 'file', path: cleanedPath, htmlUrl: fallbackHtmlUrl, size: bytes.byteLength, content: '', isBinary: true }
        }
        return { entryType: 'file', path: cleanedPath, htmlUrl: fallbackHtmlUrl, size: bytes.byteLength, content: decoded.content }
      }
      throw error
    }
    if (!Array.isArray(data)) {
      const record = asRecord(data)
      const entryKind = nonEmptyString(record.type)
      const size = finiteNumber(record.size, 0)
      const encoding = nonEmptyString(record.encoding)
      const rawContent = record.content
      const needsRawFallback = entryKind !== 'symlink' && entryKind !== 'submodule' && size > 0 && size <= GITHUB_RAW_FILE_MAX_BYTES && (
        (encoding !== undefined && encoding !== 'base64') ||
        typeof rawContent !== 'string' ||
        rawContent.trim().length === 0
      )
      if (needsRawFallback) {
        const bytes = await this.requestRawBytes(endpoint, params, GITHUB_RAW_FILE_MAX_BYTES, signal)
        const path = nonEmptyString(record.path) ?? cleanedPath
        const resolvedFallbackUrl = webOrigin + '/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/blob/' + refSegment + '/' + encodePathSegments(path)
        const htmlUrl = nonEmptyString(record.html_url) ?? resolvedFallbackUrl
        const decoded = decodeTextBytes(bytes)
        if (decoded.isBinary) {
          return { entryType: 'file', path, htmlUrl, size: bytes.byteLength || size, content: '', isBinary: true }
        }
        return { entryType: 'file', path, htmlUrl, size: bytes.byteLength || size, content: decoded.content }
      }
    }
    return mapContentData(data, owner, repo, cleanedPath, ref)
  }

  /** Fetch one directory listing. */
  async dir(
    request: { readonly owner: string; readonly repo: string; readonly path: string; readonly ref?: string },
    signal?: AbortSignal,
  ): Promise<GithubDirResult> {
    const result = await this.file(request, signal)
    if (result.entryType === 'dir') {
      return { path: result.path, htmlUrl: result.htmlUrl, entries: result.entries }
    }
    throw new GithubError('github path "' + result.path + '" is a file, not a directory; use kind=file instead', 'GITHUB_BAD_REQUEST')
  }

  /** Fetch one page of repository releases (newest first, including pre-releases). */
  async releases(
    request: { readonly owner: string; readonly repo: string; readonly page: number; readonly perPage: number },
    signal?: AbortSignal,
  ): Promise<GithubReleasesResult> {
    const owner = assertSafeRepoSegment(request.owner, 'owner')
    const repo = assertSafeRepoSegment(request.repo, 'repo')
    const page = assertPositiveInt(request.page, 'page')
    const perPage = assertPositiveInt(request.perPage, 'perPage', GITHUB_SEARCH_MAX_PER_PAGE)
    const { body, headers } = await this.requestJsonWithHeaders(
      '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/releases',
      { page, per_page: perPage },
      signal,
    )
    return mapReleasesData(body, owner, repo, page, perPage, headers)
  }

  /** Fetch one release by tag name, or the latest non-prerelease release when tag is omitted. */
  async release(
    request: { readonly owner: string; readonly repo: string; readonly tag?: string },
    signal?: AbortSignal,
  ): Promise<GithubReleaseDetail> {
    const owner = assertSafeRepoSegment(request.owner, 'owner')
    const repo = assertSafeRepoSegment(request.repo, 'repo')
    const rawTag = request.tag?.trim()
    const hasTag = rawTag !== undefined && rawTag.length > 0
    let endpoint: string
    if (hasTag) {
      const tag = normalizeReleaseTag(rawTag)
      const encodedTag = tag.split('/').map(segment => encodeURIComponent(segment)).join('/')
      endpoint = '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/releases/tags/' + encodedTag
    } else {
      endpoint = '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/releases/latest'
    }
    let data: unknown
    try {
      data = await this.requestJson(endpoint, {}, signal)
    } catch (error) {
      if (!hasTag && error instanceof GithubError && error.code === 'GITHUB_NOT_FOUND') {
        throw new GithubError(
          error.message + '; use kind="releases" if the repo only has pre-releases',
          'GITHUB_NOT_FOUND',
          { cause: error, ...(error.statusCode === undefined ? {} : { statusCode: error.statusCode }) },
        )
      }
      throw error
    }
    return mapReleaseData(data)
  }

  /**
   * Resolve the optional Bearer token dynamically: literal `token` >
   * `tokenFile` (expands `~/`, capped at 4 KiB, re-read asynchronously on every
   * request) > `process.env[tokenEnv]` > optional `tokenResolver`.
   */
  private async resolveToken(): Promise<string | undefined> {
    if (this.options.token !== undefined) {
      const literal = assertValidTokenValue(this.options.token, 'token')
      if (literal.length > 0) return literal
    }
    const file = this.options.tokenFile?.trim()
    if (file !== undefined && file.length > 0) {
      const resolvedPath = expandTildePath(file)
      let fileSize: number | undefined
      try {
        fileSize = (await stat(resolvedPath)).size
      } catch {
        // Missing or unreadable tokenFile falls through gracefully.
      }
      if (fileSize !== undefined) {
        if (fileSize > GITHUB_TOKEN_FILE_MAX_BYTES) {
          throw new GithubError(
            'github tokenFile exceeds maximum size of ' + String(GITHUB_TOKEN_FILE_MAX_BYTES) + ' bytes',
            'GITHUB_BAD_REQUEST',
          )
        }
        let rawText: string | undefined
        try {
          rawText = await readFile(resolvedPath, 'utf8')
        } catch {
          // Unreadable tokenFile falls through gracefully.
        }
        if (rawText !== undefined) {
          const text = assertValidTokenValue(rawText, 'tokenFile')
          if (text.length > 0) return text
        }
      }
    }
    const envName = this.options.tokenEnv?.trim()
    if (envName !== undefined && envName.length > 0) {
      const rawEnv = process.env[envName]
      if (rawEnv !== undefined) {
        const value = assertValidTokenValue(rawEnv, 'environment variable ' + envName)
        if (value.length > 0) return value
      }
    }
    if (this.options.tokenResolver !== undefined) {
      let resolvedRaw: string | undefined
      try {
        resolvedRaw = await this.options.tokenResolver()
      } catch {
        // Resolver errors fall through to anonymous access.
      }
      if (resolvedRaw !== undefined) {
        const resolved = assertValidTokenValue(resolvedRaw, 'tokenResolver')
        if (resolved.length > 0) return resolved
      }
    }
    return undefined
  }

  /** Fail closed when credentials are configured for a non-loopback plain HTTP baseUrl. */
  private assertCredentialTransport(url: URL, rawToken: string | undefined): string | undefined {
    if (rawToken === undefined || rawToken.length === 0) return undefined
    if (!isCredentialSafeUrl(url)) {
      throw new GithubError(
        'github refused to send credentials over non-loopback plain HTTP (' + url.origin + '); use HTTPS for baseUrl or remove token/tokenFile/tokenEnv for anonymous requests',
        'GITHUB_BAD_REQUEST',
      )
    }
    return rawToken
  }

  private authFingerprint(token: string | undefined): string {
    if (token === undefined || token.length === 0) return 'anon'
    return createHash('sha256').update(token).digest('hex').slice(0, 16)
  }

  private etagGet(key: string): EtagCacheEntry | undefined {
    if (this.etagMaxEntries <= 0 || this.etagMaxBytes <= 0) return undefined
    const entry = this.etagCache.get(key)
    if (entry === undefined) return undefined
    this.etagCache.delete(key)
    this.etagCache.set(key, entry)
    return entry
  }

  private etagSet(key: string, entry: EtagCacheEntry): void {
    if (this.etagMaxEntries <= 0 || this.etagMaxBytes <= 0) return
    if (entry.bytes > GITHUB_ETAG_SINGLE_ENTRY_MAX_BYTES || entry.bytes > this.etagMaxBytes) return
    const existing = this.etagCache.get(key)
    if (existing !== undefined) {
      this.etagCurrentBytes -= existing.bytes
      this.etagCache.delete(key)
    }
    while (
      this.etagCache.size > 0 &&
      (this.etagCache.size >= this.etagMaxEntries || this.etagCurrentBytes + entry.bytes > this.etagMaxBytes)
    ) {
      const oldestKey = this.etagCache.keys().next().value
      if (oldestKey === undefined) break
      const oldest = this.etagCache.get(oldestKey)
      this.etagCache.delete(oldestKey)
      if (oldest !== undefined) this.etagCurrentBytes -= oldest.bytes
    }
    this.etagCache.set(key, entry)
    this.etagCurrentBytes += entry.bytes
  }

  /**
   * One GET against the API host. Refuses redirects, supports conditional
   * ETag/304 reuse on `/repos/*` endpoints, and maps HTTP status classes into
   * structured errors carrying the API's message.
   */
  private async requestJson(
    path: string,
    params: Readonly<Record<string, string | number>>,
    signal?: AbortSignal,
    extraHeaders?: Readonly<Record<string, string>>,
    useEtagCache = true,
  ): Promise<unknown> {
    const { body } = await this.requestJsonWithHeaders(path, params, signal, extraHeaders, useEtagCache)
    return body
  }

  private async requestJsonWithHeaders(
    path: string,
    params: Readonly<Record<string, string | number>>,
    signal?: AbortSignal,
    extraHeaders?: Readonly<Record<string, string>>,
    useEtagCache = true,
  ): Promise<{ body: unknown; headers: Headers }> {
    const url = buildApiUrl(this.options.baseUrl ?? GITHUB_DEFAULT_BASE_URL, path, params)
    const rawToken = await this.resolveToken()
    const effectiveToken = this.assertCredentialTransport(url, rawToken)
    const ua = this.options.userAgent?.trim()
    const headers: Record<string, string> = {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': ua !== undefined && ua.length > 0 ? ua : GITHUB_DEFAULT_USER_AGENT,
      ...extraHeaders,
    }
    if (effectiveToken !== undefined && effectiveToken.length > 0) headers.authorization = 'Bearer ' + effectiveToken
    const cacheable = useEtagCache && this.etagMaxEntries > 0 && this.etagMaxBytes > 0
    const cacheKey = cacheable ? this.authFingerprint(effectiveToken) + '|' + (headers.accept ?? '') + '|' + url.toString() : ''
    const cached = cacheable ? this.etagGet(cacheKey) : undefined
    if (cached !== undefined) {
      headers['if-none-match'] = cached.etag
    }
    const timeoutMs = this.options.requestTimeoutMs ?? GITHUB_DEFAULT_REQUEST_TIMEOUT_MS
    let response: Response | undefined
    let lastError: unknown
    for (let attempt = 0; attempt < 2; attempt++) {
      const signals: AbortSignal[] = []
      if (signal !== undefined) signals.push(signal)
      signals.push(AbortSignal.timeout(timeoutMs))
      try {
        response = await fetch(url, { signal: AbortSignal.any(signals), redirect: 'manual', headers })
        break
      } catch (cause: unknown) {
        if (signal?.aborted === true) throw cause
        lastError = cause
        const code = causeCode(cause)
        if (attempt === 0 && code !== undefined && RETRYABLE_NETWORK_CODES.has(code)) {
          await sleep(300, signal)
          continue
        }
        throw requestFailure(cause, url)
      }
    }
    if (response === undefined) throw requestFailure(lastError, url)
    if (response.status === 304 && cached !== undefined) {
      void response.body?.cancel().catch(() => undefined)
      const replayHeaders = new Headers(cached.headers as [string, string][])
      return { body: cached.body, headers: replayHeaders }
    }
    if (response.status >= 300 && response.status < 400) {
      void response.body?.cancel().catch(() => undefined)
      throw new GithubError(formatRedirectRefusedMessage(response.status, url, response.headers), 'GITHUB_REDIRECT_REFUSED', { statusCode: response.status })
    }
    const maxBodyBytes = response.status >= 200 && response.status < 300
      ? GITHUB_JSON_RESPONSE_MAX_BYTES
      : GITHUB_ERROR_BODY_MAX_BYTES
    const rawText = await readResponseTextWithLimit(response, maxBodyBytes, url, signal)
    if (response.status < 200 || response.status >= 300) {
      let errorBody: unknown = {}
      try {
        errorBody = rawText.length > 0 ? JSON.parse(rawText) : {}
      } catch {
        const snippet = safeSlice(rawText.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(), 160)
        if (snippet.length > 0) errorBody = { message: snippet }
      }
      throw httpError(response.status, errorBody, response.headers)
    }
    let body: unknown
    try {
      body = JSON.parse(rawText)
    } catch (cause: unknown) {
      throw new GithubError('github response was not JSON (HTTP ' + response.status + ')', 'GITHUB_BAD_RESPONSE', { cause, statusCode: response.status })
    }
    if (cacheable) {
      const etag = response.headers.get('etag')?.trim()
      if (etag !== undefined && etag.length > 0) {
        const preservedHeaders: [string, string][] = []
        for (const hName of ['link', 'x-github-request-id', 'x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-reset']) {
          const val = response.headers.get(hName)
          if (val !== null) preservedHeaders.push([hName, val])
        }
        this.etagSet(cacheKey, {
          etag,
          body,
          headers: preservedHeaders,
          bytes: Buffer.byteLength(rawText, 'utf8'),
        })
      }
    }
    return { body, headers: response.headers }
  }

  /**
   * Stream raw file bytes via `application/vnd.github.raw+json` while strictly
   * refusing redirects and enforcing a live byte ceiling (`maxBytes`).
   */
  private async requestRawBytes(
    path: string,
    params: Readonly<Record<string, string | number>>,
    maxBytes: number,
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    const url = buildApiUrl(this.options.baseUrl ?? GITHUB_DEFAULT_BASE_URL, path, params)
    const rawToken = await this.resolveToken()
    const effectiveToken = this.assertCredentialTransport(url, rawToken)
    const ua = this.options.userAgent?.trim()
    const headers: Record<string, string> = {
      accept: 'application/vnd.github.raw+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': ua !== undefined && ua.length > 0 ? ua : GITHUB_DEFAULT_USER_AGENT,
    }
    if (effectiveToken !== undefined && effectiveToken.length > 0) headers.authorization = 'Bearer ' + effectiveToken
    const timeoutMs = this.options.requestTimeoutMs ?? GITHUB_DEFAULT_REQUEST_TIMEOUT_MS
    let response: Response | undefined
    let lastError: unknown
    for (let attempt = 0; attempt < 2; attempt++) {
      const signals: AbortSignal[] = []
      if (signal !== undefined) signals.push(signal)
      signals.push(AbortSignal.timeout(timeoutMs))
      try {
        response = await fetch(url, { signal: AbortSignal.any(signals), redirect: 'manual', headers })
        break
      } catch (cause: unknown) {
        if (signal?.aborted === true) throw cause
        lastError = cause
        const code = causeCode(cause)
        if (attempt === 0 && code !== undefined && RETRYABLE_NETWORK_CODES.has(code)) {
          await sleep(300, signal)
          continue
        }
        throw requestFailure(cause, url)
      }
    }
    if (response === undefined) throw requestFailure(lastError, url)
    if (response.status >= 300 && response.status < 400) {
      void response.body?.cancel().catch(() => undefined)
      throw new GithubError(formatRedirectRefusedMessage(response.status, url, response.headers), 'GITHUB_REDIRECT_REFUSED', { statusCode: response.status })
    }
    if (response.status < 200 || response.status >= 300) {
      const rawText = await readResponseTextWithLimit(response, GITHUB_ERROR_BODY_MAX_BYTES, url, signal)
      let errorBody: unknown = {}
      try {
        errorBody = rawText.length > 0 ? JSON.parse(rawText) : {}
      } catch {
        const snippet = safeSlice(rawText.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(), 160)
        if (snippet.length > 0) errorBody = { message: snippet }
      }
      throw httpError(response.status, errorBody, response.headers)
    }
    const rawLen = response.headers.get('content-length')
    if (rawLen !== null && rawLen.trim().length > 0) {
      const declaredLen = Number(rawLen)
      if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
        void response.body?.cancel().catch(() => undefined)
        throw new GithubError('github file exceeds raw download ceiling (' + String(Math.round(maxBytes / 1024 / 1024)) + ' MB)', 'GITHUB_FILE_TOO_LARGE')
      }
    }
    if (response.body === null) {
      return new Uint8Array(0)
    }
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let received = 0
    let finished = false
    try {
      while (true) {
        let chunk: ReadableStreamReadResult<Uint8Array>
        try {
          chunk = await reader.read()
        } catch (cause: unknown) {
          if (signal?.aborted === true) throw cause
          throw requestFailure(cause, url)
        }
        if (chunk.done) {
          finished = true
          break
        }
        const value = chunk.value
        if (value === undefined) continue
        received += value.byteLength
        if (received > maxBytes) {
          throw new GithubError('github file exceeded raw download ceiling (' + String(Math.round(maxBytes / 1024 / 1024)) + ' MB)', 'GITHUB_FILE_TOO_LARGE')
        }
        chunks.push(value)
      }
    } finally {
      if (!finished) await reader.cancel().catch(() => undefined)
    }
    const merged = new Uint8Array(received)
    let offset = 0
    for (const part of chunks) {
      merged.set(part, offset)
      offset += part.byteLength
    }
    return merged
  }
}

/**
 * Map a search endpoint payload into one normalized result page.
 */
export function mapSearchData(data: unknown, kind: GithubSearchRequest['kind'], page: number, perPage: number): GithubSearchResult {
  const record = asRecord(data)
  const total = finiteNumber(record.total_count, 0)
  const items: GithubSearchItem[] = []
  for (const row of asRecordArray(record.items)) {
    if (kind === 'repositories') {
      const fullName = nonEmptyString(row.full_name)
      const htmlUrl = nonEmptyString(row.html_url)
      if (fullName === undefined || htmlUrl === undefined) continue
      const owner = asRecord(row.owner)
      items.push({
        kind: 'repository',
        htmlUrl,
        title: fullName,
        description: safeSlice((nonEmptyString(row.description) ?? '').replace(/\s+/g, ' ').trim(), 300),
        author: nonEmptyString(owner.login) ?? '',
        state: '',
        stars: finiteNumber(row.stargazers_count, 0),
        comments: 0,
        createdAt: nonEmptyString(row.created_at) ?? '',
      })
      continue
    }
    if (kind === 'code') {
      const filePath = nonEmptyString(row.path)
      const htmlUrl = nonEmptyString(row.html_url)
      if (filePath === undefined || htmlUrl === undefined) continue
      const repo = asRecord(row.repository)
      const owner = asRecord(repo.owner)
      const repoFullName = nonEmptyString(repo.full_name) ?? ''
      const matches = asRecordArray(row.text_matches)
        .map(m => nonEmptyString(m.fragment))
        .filter((f): f is string => f !== undefined)
      const firstMatch = matches[0]
      const snippet = firstMatch !== undefined
        ? safeSlice(firstMatch.replace(/\s+/g, ' ').trim(), 180)
        : (nonEmptyString(repo.description) ?? '')
      items.push({
        kind: 'code',
        htmlUrl,
        title: repoFullName.length > 0 ? repoFullName + ':' + filePath : filePath,
        description: snippet,
        author: nonEmptyString(owner.login) ?? '',
        state: '',
        stars: 0,
        comments: 0,
        createdAt: '',
        ...(repoFullName.length > 0 ? { repository: repoFullName } : {}),
      })
      continue
    }
    const number = numeric(row.number)
    const htmlUrl = nonEmptyString(row.html_url)
    if (number === undefined || htmlUrl === undefined) continue
    const user = asRecord(row.user)
    items.push({
      kind: 'issue',
      number,
      htmlUrl,
      title: nonEmptyString(row.title) ?? '',
      description: safeSlice((nonEmptyString(row.body) ?? '').replace(/\s+/g, ' ').trim(), 300),
      author: nonEmptyString(user.login) ?? '',
      state: issueState(row.state),
      stars: 0,
      comments: finiteNumber(row.comments, 0),
      createdAt: nonEmptyString(row.created_at) ?? '',
    })
  }
  const hasMore = items.length > 0 && page * perPage < Math.min(total, GITHUB_SEARCH_RESULT_CAP)
  return { kind, totalCount: total, page, perPage, hasMore, items }
}

/** Map a repository endpoint payload into the normalized detail. */
export function mapRepoData(data: unknown): GithubRepoDetail {
  const record = asRecord(data)
  const license = asRecord(record.license)
  return {
    fullName: nonEmptyString(record.full_name) ?? '',
    htmlUrl: nonEmptyString(record.html_url) ?? '',
    description: nonEmptyString(record.description) ?? '',
    stars: finiteNumber(record.stargazers_count, 0),
    forks: finiteNumber(record.forks_count, 0),
    openIssues: finiteNumber(record.open_issues_count, 0),
    language: nonEmptyString(record.language) ?? '',
    license: nonEmptyString(license.spdx_id) ?? nonEmptyString(license.name) ?? '',
    topics: stringArray(record.topics),
    homepage: nonEmptyString(record.homepage) ?? '',
    defaultBranch: nonEmptyString(record.default_branch) ?? '',
    archived: record.archived === true,
    createdAt: nonEmptyString(record.created_at) ?? '',
    pushedAt: nonEmptyString(record.pushed_at) ?? '',
  }
}

/** Map an issue endpoint payload into the normalized detail. */
export function mapIssueData(data: unknown): GithubIssueDetail {
  const record = asRecord(data)
  const user = asRecord(record.user)
  return {
    number: finiteNumber(record.number, 0),
    title: nonEmptyString(record.title) ?? '',
    body: nonEmptyString(record.body) ?? '',
    state: nonEmptyString(record.state) ?? '',
    author: nonEmptyString(user.login) ?? '',
    labels: stringArray(asRecordArray(record.labels).map(label => label.name)),
    comments: finiteNumber(record.comments, 0),
    htmlUrl: nonEmptyString(record.html_url) ?? '',
    createdAt: nonEmptyString(record.created_at) ?? '',
    updatedAt: nonEmptyString(record.updated_at) ?? '',
    pullRequest: record.pull_request !== undefined,
  }
}

function resolvePaginationHasMore(itemCount: number, perPage: number, headers?: Headers): boolean {
  if (headers !== undefined) {
    const link = headers.get('link')
    if (link !== null) {
      return /<[^>]+>;\s*rel=["']?next["']?/i.test(link)
    }
    if (headers.get('x-github-request-id') !== null || headers.get('x-ratelimit-limit') !== null) {
      // Real GitHub responses omit Link only when the entire dataset fits on page 1.
      return false
    }
  }
  return itemCount >= perPage
}

/** Map a pull request endpoint payload into the normalized detail. */
export function mapPrData(data: unknown): GithubPrDetail {
  const record = asRecord(data)
  const user = asRecord(record.user)
  const base = asRecord(record.base)
  const head = asRecord(record.head)
  return {
    number: finiteNumber(record.number, 0),
    title: nonEmptyString(record.title) ?? '',
    body: nonEmptyString(record.body) ?? '',
    state: nonEmptyString(record.state) ?? '',
    draft: record.draft === true,
    merged: record.merged === true || nonEmptyString(record.merged_at) !== undefined,
    mergeableState: nonEmptyString(record.mergeable_state) ?? '',
    author: nonEmptyString(user.login) ?? '',
    baseRef: nonEmptyString(base.ref) ?? '',
    baseSha: nonEmptyString(base.sha) ?? '',
    headRef: nonEmptyString(head.ref) ?? '',
    headSha: nonEmptyString(head.sha) ?? '',
    additions: finiteNumber(record.additions, 0),
    deletions: finiteNumber(record.deletions, 0),
    changedFiles: finiteNumber(record.changed_files, 0),
    commits: finiteNumber(record.commits, 0),
    comments: finiteNumber(record.comments, 0),
    reviewComments: finiteNumber(record.review_comments, 0),
    labels: stringArray(asRecordArray(record.labels).map(label => label.name)),
    htmlUrl: nonEmptyString(record.html_url) ?? '',
    createdAt: nonEmptyString(record.created_at) ?? '',
    updatedAt: nonEmptyString(record.updated_at) ?? '',
    mergedAt: nonEmptyString(record.merged_at) ?? '',
  }
}

/** Map an array of GitHub file diff entries while skipping lockfile/minified/binary patches. */
export function mapDiffFiles(data: unknown, pathPrefix?: string): GithubDiffFile[] {
  const normalizedPrefix = pathPrefix !== undefined && pathPrefix.length > 0 ? pathPrefix.replace(/^\/+|\/+$/g, '') : undefined
  const items: GithubDiffFile[] = []
  for (const row of asRecordArray(data)) {
    const filename = nonEmptyString(row.filename)
    if (filename === undefined) continue
    if (normalizedPrefix !== undefined && filename !== normalizedPrefix && !filename.startsWith(normalizedPrefix + '/')) {
      continue
    }
    const previousFilename = nonEmptyString(row.previous_filename)
    const rawPatch = nonEmptyString(row.patch)
    const skipReason = patchSkipReason(filename)
    let patch: string | undefined
    let patchOmittedReason: string | undefined
    if (skipReason !== undefined) {
      patchOmittedReason = skipReason
    } else if (rawPatch !== undefined) {
      patch = rawPatch
    } else if (finiteNumber(row.changes, 0) > 0) {
      patchOmittedReason = 'omitted_by_github'
    }
    items.push({
      filename,
      status: nonEmptyString(row.status) ?? 'modified',
      additions: finiteNumber(row.additions, 0),
      deletions: finiteNumber(row.deletions, 0),
      changes: finiteNumber(row.changes, 0),
      ...(previousFilename === undefined ? {} : { previousFilename }),
      ...(patch === undefined ? {} : { patch }),
      ...(patchOmittedReason === undefined ? {} : { patchOmittedReason }),
    })
  }
  return items
}

/** Map a PR files endpoint payload into one normalized page. */
export function mapPrFilesData(
  data: unknown,
  owner: string,
  repo: string,
  number: number,
  page: number,
  perPage: number,
  headers?: Headers,
  pathPrefix?: string,
): GithubPrFilesResult {
  const rawCount = asRecordArray(data).length
  const items = mapDiffFiles(data, pathPrefix)
  const hasMore = resolvePaginationHasMore(rawCount, perPage, headers)
  return { owner, repo, number, page, perPage, hasMore, items }
}

/** Map a PR inline review comments payload into one normalized page. */
export function mapPrReviewCommentsData(
  data: unknown,
  owner: string,
  repo: string,
  number: number,
  page: number,
  perPage: number,
  headers?: Headers,
): GithubPrReviewCommentsResult {
  const items: GithubPrReviewComment[] = []
  for (const row of asRecordArray(data)) {
    const user = asRecord(row.user)
    const reactions = asRecord(row.reactions)
    const line = numeric(row.line)
    const originalLine = numeric(row.original_line)
    const side = nonEmptyString(row.side)
    const inReplyToId = numeric(row.in_reply_to_id)
    items.push({
      id: finiteNumber(row.id, 0),
      author: nonEmptyString(user.login) ?? '',
      body: nonEmptyString(row.body) ?? '',
      path: nonEmptyString(row.path) ?? '',
      ...(line === undefined ? {} : { line }),
      ...(originalLine === undefined ? {} : { originalLine }),
      ...(side === undefined ? {} : { side }),
      commitId: nonEmptyString(row.commit_id) ?? '',
      ...(inReplyToId === undefined ? {} : { inReplyToId }),
      diffHunk: nonEmptyString(row.diff_hunk) ?? '',
      htmlUrl: nonEmptyString(row.html_url) ?? '',
      createdAt: nonEmptyString(row.created_at) ?? '',
      updatedAt: nonEmptyString(row.updated_at) ?? '',
      reactionsTotal: finiteNumber(reactions.total_count, 0),
    })
  }
  const hasMore = resolvePaginationHasMore(items.length, perPage, headers)
  return { owner, repo, number, page, perPage, hasMore, items }
}

function mapCommitSummaryRow(row: Record<string, unknown>): GithubCommitSummary | undefined {
  const sha = nonEmptyString(row.sha)
  if (sha === undefined) return undefined
  const commit = asRecord(row.commit)
  const commitAuthor = asRecord(commit.author)
  const authorObj = asRecord(row.author)
  return {
    sha,
    message: nonEmptyString(commit.message) ?? '',
    author: nonEmptyString(authorObj.login) ?? nonEmptyString(commitAuthor.name) ?? '',
    authorDate: nonEmptyString(commitAuthor.date) ?? '',
    htmlUrl: nonEmptyString(row.html_url) ?? '',
  }
}

/** Map a repository commits list payload into one normalized page. */
export function mapCommitsData(
  data: unknown,
  owner: string,
  repo: string,
  page: number,
  perPage: number,
  headers?: Headers,
  ref?: string,
  path?: string,
): GithubCommitsResult {
  const items: GithubCommitSummary[] = []
  for (const row of asRecordArray(data)) {
    const summary = mapCommitSummaryRow(row)
    if (summary !== undefined) items.push(summary)
  }
  const hasMore = resolvePaginationHasMore(items.length, perPage, headers)
  return {
    owner,
    repo,
    ...(ref === undefined ? {} : { ref }),
    ...(path === undefined ? {} : { path }),
    page,
    perPage,
    hasMore,
    items,
  }
}

/** Map a single commit endpoint payload into normalized detail + changed files. */
export function mapCommitDetailData(data: unknown): GithubCommitDetail {
  const record = asRecord(data)
  const summary = mapCommitSummaryRow(record)
  const stats = asRecord(record.stats)
  const parents = asRecordArray(record.parents)
    .map(p => nonEmptyString(p.sha))
    .filter((s): s is string => s !== undefined)
  return {
    sha: summary?.sha ?? nonEmptyString(record.sha) ?? '',
    message: summary?.message ?? '',
    author: summary?.author ?? '',
    authorDate: summary?.authorDate ?? '',
    htmlUrl: summary?.htmlUrl ?? nonEmptyString(record.html_url) ?? '',
    parents,
    additions: finiteNumber(stats.additions, 0),
    deletions: finiteNumber(stats.deletions, 0),
    total: finiteNumber(stats.total, 0),
    files: mapDiffFiles(record.files),
  }
}

/** Map a compare endpoint payload (`base...head`) into normalized summary + commits + files. */
export function mapCompareData(
  data: unknown,
  owner: string,
  repo: string,
  base: string,
  head: string,
): GithubCompareResult {
  const record = asRecord(data)
  const commits: GithubCommitSummary[] = []
  for (const row of asRecordArray(record.commits)) {
    const summary = mapCommitSummaryRow(row)
    if (summary !== undefined) commits.push(summary)
  }
  const fallbackUrl = 'https://github.com/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/compare/' + encodePathSegments(base) + '...' + encodePathSegments(head)
  return {
    owner,
    repo,
    base,
    head,
    status: nonEmptyString(record.status) ?? '',
    aheadBy: finiteNumber(record.ahead_by, 0),
    behindBy: finiteNumber(record.behind_by, 0),
    totalCommits: finiteNumber(record.total_commits, commits.length),
    htmlUrl: nonEmptyString(record.html_url) ?? fallbackUrl,
    commits,
    files: mapDiffFiles(record.files),
  }
}

/** Map a recursive Git tree payload with optional path prefix and relative maxDepth filter. */
export function mapTreeData(
  data: unknown,
  owner: string,
  repo: string,
  ref: string,
  pathPrefix?: string,
  maxDepth?: number,
): GithubTreeResult {
  const record = asRecord(data)
  const normalizedPrefix = pathPrefix !== undefined && pathPrefix.length > 0 ? pathPrefix.replace(/^\/+|\/+$/g, '') : undefined
  const entries: GithubTreeEntry[] = []
  for (const row of asRecordArray(record.tree)) {
    const entryPath = nonEmptyString(row.path)
    if (entryPath === undefined) continue
    let relPath = entryPath
    if (normalizedPrefix !== undefined) {
      if (entryPath === normalizedPrefix) continue
      if (!entryPath.startsWith(normalizedPrefix + '/')) continue
      relPath = entryPath.slice(normalizedPrefix.length + 1)
    }
    if (maxDepth !== undefined) {
      const depth = relPath.split('/').length
      if (depth > maxDepth) continue
    }
    const rawType = nonEmptyString(row.type)
    const type: GithubTreeEntry['type'] = rawType === 'tree' || rawType === 'commit' ? rawType : 'blob'
    entries.push({
      path: entryPath,
      type,
      size: finiteNumber(row.size, 0),
      sha: nonEmptyString(row.sha) ?? '',
    })
  }
  const repoPrefix = encodeURIComponent(owner) + '/' + encodeURIComponent(repo)
  const refSeg = encodePathSegments(ref)
  const htmlUrl = normalizedPrefix !== undefined
    ? 'https://github.com/' + repoPrefix + '/tree/' + refSeg + '/' + encodePathSegments(normalizedPrefix)
    : 'https://github.com/' + repoPrefix + '/tree/' + refSeg
  return {
    owner,
    repo,
    ref,
    sha: nonEmptyString(record.sha) ?? '',
    truncated: record.truncated === true,
    htmlUrl,
    entries,
  }
}

/** Map an issue comments endpoint payload into one normalized page. */
export function mapIssueCommentsData(
  data: unknown,
  owner: string,
  repo: string,
  number: number,
  page: number,
  perPage: number,
  headers?: Headers,
): GithubIssueCommentsResult {
  const items: GithubIssueComment[] = []
  for (const row of asRecordArray(data)) {
    const id = finiteNumber(row.id, 0)
    const user = asRecord(row.user)
    const reactions = asRecord(row.reactions)
    items.push({
      id,
      author: nonEmptyString(user.login) ?? '',
      body: nonEmptyString(row.body) ?? '',
      htmlUrl: nonEmptyString(row.html_url) ?? '',
      createdAt: nonEmptyString(row.created_at) ?? '',
      updatedAt: nonEmptyString(row.updated_at) ?? '',
      reactionsTotal: finiteNumber(reactions.total_count, 0),
    })
  }
  const hasMore = resolvePaginationHasMore(items.length, perPage, headers)
  return { owner, repo, number, page, perPage, hasMore, items }
}

/** Map a single release endpoint payload into the normalized detail. */
export function mapReleaseData(data: unknown): GithubReleaseDetail {
  const record = asRecord(data)
  const author = asRecord(record.author)
  const assets: GithubReleaseAsset[] = []
  for (const row of asRecordArray(record.assets)) {
    const name = nonEmptyString(row.name)
    if (name === undefined) continue
    assets.push({
      name,
      size: finiteNumber(row.size, 0),
      downloadCount: finiteNumber(row.download_count, 0),
      downloadUrl: nonEmptyString(row.browser_download_url) ?? '',
    })
  }
  return {
    id: finiteNumber(record.id, 0),
    tagName: nonEmptyString(record.tag_name) ?? '',
    name: nonEmptyString(record.name) ?? '',
    body: nonEmptyString(record.body) ?? '',
    draft: record.draft === true,
    prerelease: record.prerelease === true,
    author: nonEmptyString(author.login) ?? '',
    htmlUrl: nonEmptyString(record.html_url) ?? '',
    createdAt: nonEmptyString(record.created_at) ?? '',
    publishedAt: nonEmptyString(record.published_at) ?? '',
    assets,
  }
}

/** Map a releases list endpoint payload into one normalized page. */
export function mapReleasesData(
  data: unknown,
  owner: string,
  repo: string,
  page: number,
  perPage: number,
  headers?: Headers,
): GithubReleasesResult {
  const items: GithubReleaseDetail[] = []
  for (const row of asRecordArray(data)) {
    const detail = mapReleaseData(row)
    if (detail.tagName.length === 0 && detail.name.length === 0) continue
    items.push(detail)
  }
  const hasMore = resolvePaginationHasMore(items.length, perPage, headers)
  return { owner, repo, page, perPage, hasMore, items }
}

/**
 * Map a contents endpoint payload into either a directory listing (when the API
 * returns an array) or decoded file text.
 * @throws GithubError GITHUB_FILE_TOO_LARGE when the API omits file content.
 */
export function mapContentData(
  data: unknown,
  owner: string,
  repo: string,
  requestedPath: string,
  ref?: string,
): GithubContentResult {
  const encodeSegments = (text: string): string => text.split('/').map(segment => encodeURIComponent(segment)).join('/')
  const refSegment = ref !== undefined && ref.length > 0 ? encodeURIComponent(ref) : 'HEAD'
  const repoPrefix = encodeURIComponent(owner) + '/' + encodeURIComponent(repo)

  if (Array.isArray(data)) {
    const entries: GithubDirEntry[] = []
    const rows = asRecordArray(data)
    let origin = 'https://github.com'
    for (const row of rows) {
      const rawHtmlUrl = nonEmptyString(row.html_url)
      if (rawHtmlUrl !== undefined) {
        try {
          const parsed = new URL(rawHtmlUrl)
          if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
            origin = parsed.origin
            break
          }
        } catch {
          // Keep default github.com origin when html_url is malformed.
        }
      }
    }
    for (const row of rows) {
      const name = nonEmptyString(row.name)
      const entryPath = nonEmptyString(row.path)
      if (name === undefined || entryPath === undefined) continue
      const rawType = nonEmptyString(row.type)
      const type: GithubDirEntry['type'] = rawType === 'dir' || rawType === 'symlink' || rawType === 'submodule' ? rawType : 'file'
      const rawHtmlUrl = nonEmptyString(row.html_url)
      const fallbackUrl = origin + '/' + repoPrefix + '/' + (type === 'dir' ? 'tree' : 'blob') + '/' + refSegment + '/' + encodeSegments(entryPath)
      entries.push({
        name,
        path: entryPath,
        type,
        size: finiteNumber(row.size, 0),
        htmlUrl: rawHtmlUrl ?? fallbackUrl,
      })
    }
    const dirUrl = requestedPath.length > 0
      ? origin + '/' + repoPrefix + '/tree/' + refSegment + '/' + encodeSegments(requestedPath)
      : origin + '/' + repoPrefix + '/tree/' + refSegment
    return { entryType: 'dir', path: requestedPath, htmlUrl: dirUrl, entries }
  }

  return { entryType: 'file', ...mapFileData(data, owner, repo, ref) }
}

function hasBinaryNulByte(bytes: Uint8Array): boolean {
  const probeLen = Math.min(bytes.length, 8192)
  for (let i = 0; i < probeLen; i++) {
    if (bytes[i] === 0) return true
  }
  return false
}

/** Decode file bytes as UTF-16 (when carrying a UTF-16 LE/BE BOM) or UTF-8, omitting genuine binary payloads. */
function decodeTextBytes(bytes: Uint8Array): { readonly isBinary: boolean; readonly content: string } {
  if (bytes.length === 0) return { isBinary: false, content: '' }
  if (bytes.length >= 2 && bytes.length % 2 === 0) {
    const b0 = bytes[0]
    const b1 = bytes[1]
    const isUtf32Le = bytes.length >= 4 && b0 === 0xff && b1 === 0xfe && bytes[2] === 0x00 && bytes[3] === 0x00
    if (b0 === 0xff && b1 === 0xfe && !isUtf32Le) {
      return { isBinary: false, content: new TextDecoder('utf-16le').decode(bytes) }
    }
    if (b0 === 0xfe && b1 === 0xff) {
      return { isBinary: false, content: new TextDecoder('utf-16be').decode(bytes) }
    }
  }
  if (hasBinaryNulByte(bytes)) {
    return { isBinary: true, content: '' }
  }
  return { isBinary: false, content: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8') }
}

/**
 * Map a contents endpoint file payload into decoded text.
 * @throws GithubError GITHUB_FILE_TOO_LARGE when the API omits the content.
 */
export function mapFileData(data: unknown, owner: string, repo: string, ref?: string): GithubFileResult {
  const record = asRecord(data)
  const path = nonEmptyString(record.path) ?? ''
  const entryKind = nonEmptyString(record.type)
  const rawContent = record.content
  const size = finiteNumber(record.size, 0)
  const encodeSegments = (text: string): string => text.split('/').map(segment => encodeURIComponent(segment)).join('/')
  const refSegment = ref !== undefined && ref.length > 0 ? encodeURIComponent(ref) : 'HEAD'
  const fallbackHtmlUrl = 'https://github.com/' + owner + '/' + repo + '/blob/' + refSegment + '/' + encodeSegments(path)
  const htmlUrl = nonEmptyString(record.html_url) ?? fallbackHtmlUrl
  if (entryKind === 'symlink') {
    const target = nonEmptyString(record.target) ?? '(unknown)'
    return { path, htmlUrl, size, content: '(symlink -> ' + target + ')' }
  }
  if (entryKind === 'submodule') {
    const subUrl = nonEmptyString(record.submodule_git_url) ?? htmlUrl
    return { path, htmlUrl, size, content: '(submodule -> ' + subUrl + ')' }
  }
  const encoding = nonEmptyString(record.encoding)
  if (encoding !== undefined && encoding !== 'base64' && size > 0) {
    throw new GithubError('github did not inline this file (encoding "' + encoding + '", files over 1MB require raw fallback; files over 5MB are not decoded)', 'GITHUB_FILE_TOO_LARGE')
  }
  if (typeof rawContent !== 'string' || (rawContent.trim().length === 0 && size > 0)) {
    throw new GithubError('github did not inline this file (files over 1MB require raw fallback; files over 5MB are not decoded)', 'GITHUB_FILE_TOO_LARGE')
  }
  if (rawContent.trim().length === 0) {
    return { path, htmlUrl, size, content: '' }
  }
  const bytes = Buffer.from(rawContent, 'base64')
  const decoded = decodeTextBytes(bytes)
  if (decoded.isBinary) {
    return { path, htmlUrl, size, content: '', isBinary: true }
  }
  return {
    path,
    htmlUrl,
    size,
    content: decoded.content,
  }
}

const RETRYABLE_NETWORK_CODES: ReadonlySet<string> = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
])

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(signal.reason)
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

const TLS_INTERCEPTION_CODES: ReadonlySet<string> = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_GET_ISSUER_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'ERR_TLS_CERT_ALTNAME_INVALID',
])

function causeCode(cause: unknown): string | undefined {
  const wrapped = asRecord(cause)
  const inner = asRecord(wrapped.cause)
  const code = inner.code ?? wrapped.code
  return typeof code === 'string' && code.length > 0 ? code : undefined
}

function requestFailure(cause: unknown, url: URL): GithubError {
  const code = causeCode(cause)
  if (code !== undefined && TLS_INTERCEPTION_CODES.has(code)) {
    return new GithubError(
      'github request failed: the HTTPS connection to ' + url.host + ' was intercepted (' + code + '). ' +
      'A proxy, antivirus scanner, or a local GitHub accelerator is re-signing the connection with its own root certificate, ' +
      'and this runtime trusts only its built-in CA list, not the OS certificate store. ' +
      'Either make the runtime trust that root CA (start it with NODE_EXTRA_CA_CERTS pointing at the exported PEM, ' +
      'or NODE_OPTIONS=--use-system-ca; never put NODE_OPTIONS or NODE_EXTRA_CA_CERTS in ~/.dsh/.env), or point baseUrl at an endpoint you control.',
      'GITHUB_TLS_UNTRUSTED',
      { cause },
    )
  }
  const detail = code === undefined ? String(cause) : String(cause) + ' [' + code + ']'
  return new GithubError('github request failed: ' + detail, 'GITHUB_REQUEST_FAILED', { cause })
}

/** Stream a Response body as UTF-8 text while enforcing a hard byte limit. */
async function readResponseTextWithLimit(
  response: Response,
  maxBytes: number,
  url: URL,
  signal?: AbortSignal,
): Promise<string> {
  const rawLen = response.headers.get('content-length')
  if (rawLen !== null && rawLen.trim().length > 0) {
    const declaredLen = Number(rawLen)
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
      void response.body?.cancel().catch(() => undefined)
      throw new GithubError(
        'github response size (' + String(declaredLen) + ' bytes) exceeded maximum limit (' + String(maxBytes) + ' bytes)',
        'GITHUB_BAD_RESPONSE',
        { statusCode: response.status },
      )
    }
  }
  if (response.body === null) {
    let text: string
    try {
      text = await response.text()
    } catch (cause: unknown) {
      if (signal?.aborted === true) throw cause
      throw requestFailure(cause, url)
    }
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new GithubError(
        'github response exceeded maximum size limit (' + String(maxBytes) + ' bytes)',
        'GITHUB_BAD_RESPONSE',
        { statusCode: response.status },
      )
    }
    return text
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  let finished = false
  try {
    while (true) {
      let chunk: ReadableStreamReadResult<Uint8Array>
      try {
        chunk = await reader.read()
      } catch (cause: unknown) {
        if (signal?.aborted === true) throw cause
        throw requestFailure(cause, url)
      }
      if (chunk.done) {
        finished = true
        break
      }
      const value = chunk.value
      if (value === undefined) continue
      received += value.byteLength
      if (received > maxBytes) {
        throw new GithubError(
          'github response stream exceeded maximum size limit (' + String(maxBytes) + ' bytes)',
          'GITHUB_BAD_RESPONSE',
          { statusCode: response.status },
        )
      }
      chunks.push(value)
    }
  } finally {
    if (!finished) await reader.cancel().catch(() => undefined)
  }
  const merged = new Uint8Array(received)
  let offset = 0
  for (const part of chunks) {
    merged.set(part, offset)
    offset += part.byteLength
  }
  return Buffer.from(merged.buffer, merged.byteOffset, merged.byteLength).toString('utf8')
}

function isContentsTooLargeError(error: unknown): boolean {
  return error instanceof GithubError &&
    error.code === 'GITHUB_FORBIDDEN' &&
    error.statusCode === 403 &&
    /too[_ ]large/i.test(error.message)
}

/** Map a non-2xx status plus error body into the structured error. */
function httpError(status: number, body: unknown, headers?: Headers): GithubError {
  const record = asRecord(body)
  const message = nonEmptyString(record.message) ?? ''
  const hasTooLargeCode = asRecordArray(record.errors).some(e => e.code === 'too_large')
  const tooLargeTag = hasTooLargeCode && !/too[_ ]large/i.test(message) ? ' [too_large]' : ''
  const detail = (message.length > 0 ? ': ' + message : '') + tooLargeTag
  let rateInfo = ''
  if ((status === 403 || status === 429) && headers !== undefined) {
    const parts: string[] = []
    const retryAfter = headers.get('retry-after')
    if (retryAfter !== null && retryAfter.trim().length > 0) {
      parts.push('retry-after=' + retryAfter.trim() + 's')
    }
    const remaining = headers.get('x-ratelimit-remaining')
    const reset = headers.get('x-ratelimit-reset')
    if (remaining !== null) {
      const resetText = reset !== null && /^\d+$/.test(reset)
        ? ', resets at ' + new Date(Number(reset) * 1000).toISOString()
        : ''
      parts.push('rate-limit remaining=' + remaining + resetText)
    }
    if (parts.length > 0) rateInfo = ' [' + parts.join('; ') + ']'
  }
  const remaining = headers?.get('x-ratelimit-remaining')?.trim()
  const retryAfter = headers?.get('retry-after')?.trim()
  const isRateLimited403 = status === 403 && (
    remaining === '0' ||
    (retryAfter !== undefined && retryAfter.length > 0) ||
    /rate limit|abuse detection/i.test(message)
  )
  switch (status) {
    case 401: return new GithubError('github requires authentication for this data' + detail + '; set tokenFile / GITHUB_TOKEN_FILE or a read-only GITHUB_TOKEN in ~/.dsh/.env', 'GITHUB_UNAUTHORIZED', { statusCode: status })
    case 403:
      if (isRateLimited403) {
        return new GithubError('github rate limit exceeded (HTTP 403)' + detail + rateInfo, 'GITHUB_RATE_LIMITED', { statusCode: status })
      }
      return new GithubError('github denied the request (permissions or access restricted)' + detail + rateInfo, 'GITHUB_FORBIDDEN', { statusCode: status })
    case 404: return new GithubError('github could not find the requested resource' + detail, 'GITHUB_NOT_FOUND', { statusCode: status })
    case 422: return new GithubError('github rejected the request (HTTP 422)' + detail, 'GITHUB_API_ERROR', { statusCode: status })
    case 429: return new GithubError('github rate limit exceeded (HTTP 429)' + detail + rateInfo, 'GITHUB_RATE_LIMITED', { statusCode: status })
    default: return new GithubError('github API error ' + status + detail, 'GITHUB_API_ERROR', { statusCode: status })
  }
}

function issueState(value: unknown): GithubSearchItem['state'] {
  return value === 'open' || value === 'closed' ? value : ''
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function asRecordArray(value: unknown): readonly Record<string, unknown>[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null && !Array.isArray(item))
}

function stringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return []
  const result: string[] = []
  for (const entry of value) {
    const text = nonEmptyString(entry)
    if (text !== undefined) result.push(text)
  }
  return result
}

function finiteNumber(value: unknown, fallback: number): number {
  const parsed = numeric(value)
  return parsed === undefined ? fallback : parsed
}

function numeric(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return value
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}
