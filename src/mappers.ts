/**
 * Pure GitHub REST JSON payload mappers converting API responses into normalized
 * domain objects with consistent GHE origin fallback and segment-level URL encoding.
 */

import { decodeTextBytes, safeSlice } from './http.ts'
import type {
  GithubCommitDetail,
  GithubCommitSummary,
  GithubCommitsResult,
  GithubCompareResult,
  GithubContentResult,
  GithubDiffFile,
  GithubDirEntry,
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
import { encodePathSegments, patchSkipReason } from './url.ts'

/** The search endpoints' hard ceiling on page size (the API maximum). */
export const GITHUB_SEARCH_MAX_PER_PAGE = 100

/** GitHub Search API returns at most the first 1000 results for any query. */
export const GITHUB_SEARCH_RESULT_CAP = 1000

const DEFAULT_WEB_ORIGIN = 'https://github.com'

function normalizeWebOrigin(webOrigin?: string): string {
  if (webOrigin === undefined || webOrigin.trim().length === 0) return DEFAULT_WEB_ORIGIN
  return webOrigin.trim().replace(/\/+$/, '')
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
    pullRequest: record.pull_request !== undefined && record.pull_request !== null,
  }
}

function resolvePaginationHasMore(itemCount: number, perPage: number, headers?: Headers): boolean {
  if (headers !== undefined) {
    const link = headers.get('link')
    if (link !== null) {
      return /<[^>]+>(?:;\s*[^,;]+)*;\s*rel=(?:"(?:[^"]*\s)?next(?:\s[^"]*)?"|'(?:[^']*\s)?next(?:\s[^']*)?'|next(?=[;\s,]|$))/i.test(link)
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
  const strippedPrefix = pathPrefix !== undefined ? pathPrefix.replace(/^\/+|\/+$/g, '') : ''
  const normalizedPrefix = strippedPrefix.length > 0 ? strippedPrefix : undefined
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
  const rawRows = asRecordArray(data)
  const items: GithubPrReviewComment[] = []
  for (const row of rawRows) {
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
  const hasMore = resolvePaginationHasMore(rawRows.length, perPage, headers)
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
  const rawRows = asRecordArray(data)
  const items: GithubCommitSummary[] = []
  for (const row of rawRows) {
    const summary = mapCommitSummaryRow(row)
    if (summary !== undefined) items.push(summary)
  }
  const hasMore = resolvePaginationHasMore(rawRows.length, perPage, headers)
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
  webOrigin?: string,
): GithubCompareResult {
  const record = asRecord(data)
  const commits: GithubCommitSummary[] = []
  for (const row of asRecordArray(record.commits)) {
    const summary = mapCommitSummaryRow(row)
    if (summary !== undefined) commits.push(summary)
  }
  const origin = normalizeWebOrigin(webOrigin)
  const fallbackUrl = origin + '/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/compare/' + encodePathSegments(base) + '...' + encodePathSegments(head)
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
  webOrigin?: string,
): GithubTreeResult {
  const record = asRecord(data)
  const strippedPrefix = pathPrefix !== undefined ? pathPrefix.replace(/^\/+|\/+$/g, '') : ''
  const normalizedPrefix = strippedPrefix.length > 0 ? strippedPrefix : undefined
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
  const origin = normalizeWebOrigin(webOrigin)
  const repoPrefix = encodeURIComponent(owner) + '/' + encodeURIComponent(repo)
  const refSeg = encodePathSegments(ref)
  const htmlUrl = normalizedPrefix !== undefined
    ? origin + '/' + repoPrefix + '/tree/' + refSeg + '/' + encodePathSegments(normalizedPrefix)
    : origin + '/' + repoPrefix + '/tree/' + refSeg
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
  const rawRows = asRecordArray(data)
  const items: GithubIssueComment[] = []
  for (const row of rawRows) {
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
  const hasMore = resolvePaginationHasMore(rawRows.length, perPage, headers)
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
  const rawRows = asRecordArray(data)
  const items: GithubReleaseDetail[] = []
  for (const row of rawRows) {
    const detail = mapReleaseData(row)
    if (detail.tagName.length === 0 && detail.name.length === 0) continue
    items.push(detail)
  }
  const hasMore = resolvePaginationHasMore(rawRows.length, perPage, headers)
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
  webOrigin?: string,
): GithubContentResult {
  const refSegment = ref !== undefined && ref.length > 0 ? encodePathSegments(ref) : 'HEAD'
  const repoPrefix = encodeURIComponent(owner) + '/' + encodeURIComponent(repo)

  if (Array.isArray(data)) {
    const entries: GithubDirEntry[] = []
    const rows = asRecordArray(data)
    let origin = normalizeWebOrigin(webOrigin)
    for (const row of rows) {
      if (nonEmptyString(row.type) === 'submodule') continue
      const rawHtmlUrl = nonEmptyString(row.html_url)
      if (rawHtmlUrl !== undefined) {
        try {
          const parsed = new URL(rawHtmlUrl)
          if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
            origin = parsed.origin
            break
          }
        } catch {
          // Keep resolved origin when html_url is malformed.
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
      const fallbackUrl = origin + '/' + repoPrefix + '/' + (type === 'dir' ? 'tree' : 'blob') + '/' + refSegment + '/' + encodePathSegments(entryPath)
      entries.push({
        name,
        path: entryPath,
        type,
        size: finiteNumber(row.size, 0),
        htmlUrl: rawHtmlUrl ?? fallbackUrl,
      })
    }
    const dirUrl = requestedPath.length > 0
      ? origin + '/' + repoPrefix + '/tree/' + refSegment + '/' + encodePathSegments(requestedPath)
      : origin + '/' + repoPrefix + '/tree/' + refSegment
    return { entryType: 'dir', path: requestedPath, htmlUrl: dirUrl, entries }
  }

  return { entryType: 'file', ...mapFileData(data, owner, repo, ref, webOrigin) }
}

/**
 * Map a contents endpoint file payload into decoded text.
 * @throws GithubError GITHUB_FILE_TOO_LARGE when the API omits the content.
 */
export function mapFileData(
  data: unknown,
  owner: string,
  repo: string,
  ref?: string,
  webOrigin?: string,
): GithubFileResult {
  const record = asRecord(data)
  const path = nonEmptyString(record.path) ?? ''
  const entryKind = nonEmptyString(record.type)
  const rawContent = record.content
  const size = finiteNumber(record.size, 0)
  const origin = normalizeWebOrigin(webOrigin)
  const refSegment = ref !== undefined && ref.length > 0 ? encodePathSegments(ref) : 'HEAD'
  const fallbackHtmlUrl = origin + '/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/blob/' + refSegment + '/' + encodePathSegments(path)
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
