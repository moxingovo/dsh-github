/**
 * GitHub URL, repository segment, path, Git ref, release tag, and host allowlist
 * validation helpers shared by both DSH and Antigravity plugins.
 */

import { GithubError } from './types.ts'

/** Default allowed hostnames for `parseGithubUrl`. */
export const GITHUB_DEFAULT_ALLOWED_URL_HOSTS: readonly string[] = ['github.com', 'www.github.com']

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

/** Validate a positive integer parameter with an optional ceiling. */
export function assertPositiveInt(value: number, label: string, max?: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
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

/** Percent-encode each slash-separated path or ref segment while preserving `/` separators. */
export function encodePathSegments(value: string): string {
  return value.split('/').map(segment => encodeURIComponent(segment)).join('/')
}

/** Normalize a hostname string (lowercase, strip IPv6 brackets and trailing dots). */
export function normalizeHostname(hostname: string): string {
  let host = hostname.trim().toLowerCase()
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  while (host.endsWith('.')) host = host.slice(0, -1)
  return host
}

/**
 * Validate a configured `allowedUrlHosts` entry and return its normalized hostname.
 * Rejects full URLs (schemes), paths, ports, whitespace, or userinfo so GHE misconfigurations fail fast.
 */
export function assertValidAllowedUrlHost(rawHost: string): string {
  const trimmed = rawHost.trim()
  if (trimmed.length === 0) {
    throw new GithubError('github allowedUrlHosts entries must be non-empty hostnames', 'GITHUB_BAD_REQUEST')
  }
  if (/[\x00-\x1f\x7f\s/?#@\\]/.test(trimmed) || trimmed.includes('://')) {
    throw new GithubError(
      'github allowedUrlHosts entry "' + trimmed + '" must be a bare hostname (no scheme, path, userinfo, or whitespace; e.g. "ghe.example.com")',
      'GITHUB_BAD_REQUEST',
    )
  }
  // Reject host:port while still permitting bracketed or raw IPv6 literals.
  const isBracketedIpv6 = trimmed.startsWith('[') && trimmed.endsWith(']')
  const firstColon = trimmed.indexOf(':')
  if (!isBracketedIpv6 && firstColon !== -1 && firstColon === trimmed.lastIndexOf(':')) {
    throw new GithubError(
      'github allowedUrlHosts entry "' + trimmed + '" must be a bare hostname without a port (e.g. "ghe.example.com")',
      'GITHUB_BAD_REQUEST',
    )
  }
  let parsed: URL
  try {
    const candidate = trimmed.includes(':') && !isBracketedIpv6 ? '[' + trimmed + ']' : trimmed
    parsed = new URL('https://' + candidate)
  } catch (cause: unknown) {
    throw new GithubError('github allowedUrlHosts entry "' + trimmed + '" is not a valid hostname', 'GITHUB_BAD_REQUEST', { cause })
  }
  const normalized = normalizeHostname(parsed.hostname)
  if (normalized.length === 0 || parsed.port.length > 0) {
    throw new GithubError('github allowedUrlHosts entry "' + trimmed + '" is not a valid bare hostname', 'GITHUB_BAD_REQUEST')
  }
  return normalized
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

/**
 * Validate an API `baseUrl` ensuring it uses http(s) and contains no query string,
 * fragment, or embedded credentials (`user:pass@`), which would corrupt path joins or fail in Fetch.
 */
export function assertValidBaseUrl(rawBaseUrl: string): URL {
  const trimmed = rawBaseUrl.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch (cause: unknown) {
    throw new GithubError('github baseUrl must be a valid http(s) URL', 'GITHUB_BAD_REQUEST', { cause })
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new GithubError('github baseUrl must use http or https', 'GITHUB_BAD_REQUEST')
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new GithubError('github baseUrl must not include embedded credentials (user:pass@)', 'GITHUB_BAD_REQUEST')
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0 || trimmed.includes('?') || trimmed.includes('#')) {
    throw new GithubError('github baseUrl must not include a query string or fragment', 'GITHUB_BAD_REQUEST')
  }
  return parsed
}

/**
 * Join baseUrl and an API path without stripping any path prefix in baseUrl
 * (e.g. `https://proxy.example/https://api.github.com` stays intact).
 */
export function buildApiUrl(baseUrl: string, path: string, params: Readonly<Record<string, string | number>>): URL {
  assertValidBaseUrl(baseUrl)
  const normalizedBase = baseUrl.trim().replace(/\/+$/, '')
  const normalizedPath = path.startsWith('/') ? path : '/' + path
  const url = new URL(normalizedBase + normalizedPath)
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value))
  return url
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
    if (host.startsWith('api.') && host.slice(4).includes('.')) {
      const portPart = parsed.port.length > 0 ? ':' + parsed.port : ''
      return parsed.protocol + '//' + host.slice(4) + portPart
    }
    return parsed.origin
  } catch {
    return 'https://github.com'
  }
}

/** Parsed fields extracted from a canonical GitHub web URL (e.g. PR, issue, blob, tree, commit, compare, release). */
export interface ParsedGithubUrl {
  readonly kind: 'repo' | 'issue' | 'issue_comments' | 'pr' | 'pr_files' | 'pr_review_comments' | 'commit' | 'commits' | 'compare' | 'file' | 'dir' | 'releases' | 'release'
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

/** Options for `parseGithubUrl`. */
export interface ParseGithubUrlOptions {
  /** Additional allowed GitHub Enterprise hostnames (exact host match, case-insensitive). */
  readonly allowedHosts?: readonly string[]
}

/** Parse a GitHub repository/resource web URL into normalized tool parameters. */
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
      if (h.trim().length === 0) continue
      allowedHosts.add(assertValidAllowedUrlHost(h))
    }
  }
  if (!allowedHosts.has(host)) {
    const listedHosts = [...allowedHosts].filter(h => h !== 'www.github.com')
    throw new GithubError(
      'github url host "' + parsed.hostname + '" is not allowed (allowed: ' + listedHosts.join(', ') + '; configure allowedUrlHosts for GitHub Enterprise)',
      'GITHUB_BAD_REQUEST',
    )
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
  if (section === 'issues' && segments.length === 4 && segments[3] !== undefined && /^\d+$/.test(segments[3])) {
    const number = assertPositiveInt(Number(segments[3]), 'number')
    if (/^#issuecomment-\d+$/i.test(parsed.hash)) {
      return { kind: 'issue_comments', owner, repo, number }
    }
    return { kind: 'issue', owner, repo, number }
  }
  if (section === 'pull' && segments[3] !== undefined && /^\d+$/.test(segments[3])) {
    const number = assertPositiveInt(Number(segments[3]), 'number')
    if (segments.length === 4) {
      if (/^#discussion_r\d+$/i.test(parsed.hash)) {
        return { kind: 'pr_review_comments', owner, repo, number }
      }
      if (/^#issuecomment-\d+$/i.test(parsed.hash)) {
        return { kind: 'issue_comments', owner, repo, number }
      }
      return { kind: 'pr', owner, repo, number }
    }
    if (segments.length === 5 && segments[4] === 'files') {
      return { kind: 'pr_files', owner, repo, number }
    }
    throw new GithubError(
      'unsupported pull request URL subpath "' + parsed.pathname + '"; use /pull/<n> or /pull/<n>/files (or query PR commits via github_git)',
      'GITHUB_BAD_REQUEST',
    )
  }
  if (section === 'commit' && segments.length === 4 && segments[3] !== undefined) {
    return { kind: 'commit', owner, repo, ref: normalizeGitRef(segments[3], 'ref') }
  }
  if (section === 'commits') {
    if (segments.length === 3) {
      return { kind: 'commits', owner, repo }
    }
    const ref = normalizeGitRef(segments[3]!, 'ref')
    const path = segments.length > 4 ? normalizeRepoPath(segments.slice(4).join('/')) : undefined
    return {
      kind: 'commits',
      owner,
      repo,
      ref,
      ...(path === undefined || path.length === 0 ? {} : { path }),
    }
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
      const lineMatch = /^#L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?$/i.exec(parsed.hash)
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
    if (segments.length === 3) {
      return { kind: 'releases', owner, repo }
    }
    if (segments[3] === 'tag' && segments.length >= 5) {
      return { kind: 'release', owner, repo, tag: normalizeReleaseTag(segments.slice(4).join('/')) }
    }
    if (segments[3] === 'latest' && segments.length === 4) {
      return { kind: 'release', owner, repo }
    }
    throw new GithubError('unsupported GitHub releases URL path: ' + parsed.pathname, 'GITHUB_BAD_REQUEST')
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
