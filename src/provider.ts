/**
 * The GitHub REST API provider: repository/issue/code search, repository,
 * issue, and release details, issue comments, directory listings, and base64
 * file content decoding. Anonymous by default; an optional token unlocks code
 * search and raises the rate limit. Every request refuses redirects, and the
 * token is only ever sent to the configured API host.
 */

import type {
  GithubContentResult,
  GithubDirEntry,
  GithubDirResult,
  GithubFileResult,
  GithubIssueComment,
  GithubIssueCommentsResult,
  GithubIssueDetail,
  GithubReleaseAsset,
  GithubReleaseDetail,
  GithubReleasesResult,
  GithubRepoDetail,
  GithubSearchItem,
  GithubSearchRequest,
  GithubSearchResult,
} from './types.ts'
import { GithubError } from './types.ts'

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

const REPO_SEGMENT_PATTERN = /^[A-Za-z0-9_.-]+$/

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

/** Normalize a repository-relative path and reject any "." or ".." traversal segments. */
export function normalizeRepoPath(rawPath: string): string {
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

/** Validate a release tag name and reject blank values or empty/"."/".." path segments. */
export function normalizeReleaseTag(rawTag: string): string {
  const trimmed = rawTag.trim()
  if (trimmed.length === 0) {
    throw new GithubError('github tag must be a non-empty string', 'GITHUB_BAD_REQUEST')
  }
  for (const seg of trimmed.split('/')) {
    if (seg.length === 0 || seg === '.' || seg === '..') {
      throw new GithubError('github tag must not contain empty, ".", or ".." segments', 'GITHUB_BAD_REQUEST')
    }
  }
  return trimmed
}

/** Options for one provider instance. */
export interface GithubApiProviderOptions {
  /** API base URL; defaults to GITHUB_DEFAULT_BASE_URL. Supports reverse proxies with path prefixes. */
  baseUrl?: string
  /** Optional Bearer token; resolved by the plugin from the environment. */
  token?: string
  /** User-Agent header; defaults to GITHUB_DEFAULT_USER_AGENT. */
  userAgent?: string
  /** Per-request timeout (ms); defaults to GITHUB_DEFAULT_REQUEST_TIMEOUT_MS. */
  requestTimeoutMs?: number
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

/** The REST provider. Stateless beyond its options. */
export class GithubApiProvider {
  readonly id = GITHUB_PROVIDER_ID

  private readonly options: GithubApiProviderOptions

  constructor(options: GithubApiProviderOptions = {}) {
    this.options = options
  }

  /** Always usable: anonymous access needs no credentials. */
  available(): boolean {
    return true
  }

  /** Search repositories, issues, or code. */
  async search(request: GithubSearchRequest, signal?: AbortSignal): Promise<GithubSearchResult> {
    const scope = request.kind === 'repositories' ? 'repositories' : request.kind === 'code' ? 'code' : 'issues'
    const extraHeaders = request.kind === 'code'
      ? { accept: 'application/vnd.github.text-match+json' }
      : undefined
    const data = await this.requestJson('/search/' + scope, {
      q: request.query,
      page: request.page,
      per_page: request.perPage,
    }, signal, extraHeaders)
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

  /** Fetch one file's decoded text content (returns a directory listing if the path is a directory). */
  async file(
    request: { readonly owner: string; readonly repo: string; readonly path: string; readonly ref?: string },
    signal?: AbortSignal,
  ): Promise<GithubContentResult> {
    const owner = assertSafeRepoSegment(request.owner, 'owner')
    const repo = assertSafeRepoSegment(request.repo, 'repo')
    const cleanedPath = normalizeRepoPath(request.path)
    const params: Record<string, string | number> = {}
    if (request.ref !== undefined && request.ref.length > 0) params.ref = request.ref
    // Path segments are encoded so spaces, CJK, and even #/? inside file
    // names survive URL construction (a raw '#' would become a fragment).
    const encodedPath = cleanedPath.length === 0
      ? ''
      : cleanedPath.split('/').map(segment => encodeURIComponent(segment)).join('/')
    const endpoint = '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/contents' + (encodedPath.length > 0 ? '/' + encodedPath : '')
    const data = await this.requestJson(endpoint, params, signal)
    return mapContentData(data, owner, repo, cleanedPath, request.ref)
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
   * One GET against the API host. Refuses any redirect and maps HTTP
   * status classes into structured errors carrying the API's message.
   */
  private async requestJson(
    path: string,
    params: Readonly<Record<string, string | number>>,
    signal?: AbortSignal,
    extraHeaders?: Readonly<Record<string, string>>,
  ): Promise<unknown> {
    const { body } = await this.requestJsonWithHeaders(path, params, signal, extraHeaders)
    return body
  }

  private async requestJsonWithHeaders(
    path: string,
    params: Readonly<Record<string, string | number>>,
    signal?: AbortSignal,
    extraHeaders?: Readonly<Record<string, string>>,
  ): Promise<{ body: unknown; headers: Headers }> {
    const url = buildApiUrl(this.options.baseUrl ?? GITHUB_DEFAULT_BASE_URL, path, params)
    const token = this.options.token
    const headers: Record<string, string> = {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': this.options.userAgent ?? GITHUB_DEFAULT_USER_AGENT,
      ...extraHeaders,
    }
    if (token !== undefined && token.length > 0) headers.authorization = 'Bearer ' + token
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
      throw new GithubError('github refused a redirect (HTTP ' + response.status + ') from ' + url.host, 'GITHUB_REDIRECT_REFUSED', { statusCode: response.status })
    }
    let rawText: string
    try {
      rawText = await response.text()
    } catch (cause: unknown) {
      if (signal?.aborted === true) throw cause
      throw requestFailure(cause, url)
    }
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
    return { body, headers: response.headers }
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
    throw new GithubError('github did not inline this file (encoding "' + encoding + '", files over 1MB are not decoded)', 'GITHUB_FILE_TOO_LARGE')
  }
  if (typeof rawContent !== 'string' || (rawContent.trim().length === 0 && size > 0)) {
    throw new GithubError('github did not inline this file (files over 1MB are not decoded)', 'GITHUB_FILE_TOO_LARGE')
  }
  if (rawContent.trim().length === 0) {
    return { path, htmlUrl, size, content: '' }
  }
  const bytes = Buffer.from(rawContent, 'base64')
  const probeLen = Math.min(bytes.length, 8192)
  let isBinary = false
  for (let i = 0; i < probeLen; i++) {
    if (bytes[i] === 0) {
      isBinary = true
      break
    }
  }
  if (isBinary) {
    return { path, htmlUrl, size, content: '', isBinary: true }
  }
  return {
    path,
    htmlUrl,
    size,
    content: bytes.toString('utf8'),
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

/** Map a non-2xx status plus error body into the structured error. */
function httpError(status: number, body: unknown, headers?: Headers): GithubError {
  const message = nonEmptyString(asRecord(body).message) ?? ''
  const detail = message.length > 0 ? ': ' + message : ''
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
  switch (status) {
    case 401: return new GithubError('github requires authentication for this data' + detail + '; set a read-only GITHUB_TOKEN in ~/.dsh/.env', 'GITHUB_UNAUTHORIZED', { statusCode: status })
    case 403: return new GithubError('github denied the request (rate limit or permissions)' + detail + rateInfo, 'GITHUB_FORBIDDEN', { statusCode: status })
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
