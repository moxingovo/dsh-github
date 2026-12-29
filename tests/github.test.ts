/** dsh-github v0.4.1 plugin tests against the published @deepseek-ai peer deps. */
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import ToolRuntime, { ToolArgsError, defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition, ToolRegistry } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  GithubApiProvider,
  GITHUB_ERROR_BODY_MAX_BYTES,
  GITHUB_JSON_RESPONSE_MAX_BYTES,
  GITHUB_MAX_TIMEOUT_MS,
  GITHUB_RAW_FILE_MAX_BYTES,
  GITHUB_TOKEN_FILE_MAX_BYTES,
  assertValidAllowedUrlHost,
  assertValidBaseUrl,
  buildApiUrl,
  causeCode,
  clampTimeoutMs,
  decodeTextBytes,
  expandTildePath,
  inferWebOriginFromBaseUrl,
  isCredentialSafeUrl,
  mapCommitDetailData,
  mapCommitsData,
  mapCompareData,
  mapContentData,
  mapDiffFiles,
  mapFileData,
  mapIssueCommentsData,
  mapIssueData,
  mapPrData,
  mapPrFilesData,
  mapPrReviewCommentsData,
  mapReleaseData,
  mapReleasesData,
  mapRepoData,
  mapSearchData,
  mapTreeData,
  normalizeGitRef,
  normalizeReleaseTag,
  normalizeRepoPath,
  parseGithubUrl,
} from '../src/provider.ts'
import { GITHUB_ERROR_CODES, GithubError } from '../src/types.ts'
import {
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
  parseGitArgs,
  parseIssuePrArgs,
  parseRepoArgs,
  parseSearchArgs,
  rethrowGithubToolError,
  safeSlice,
  sanitizeUntrustedText,
  toolNameForKind,
  wrapFencedCode,
} from '../src/tools.ts'
import * as plugin from '../src/index.ts'

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' }, ...init })
}

type AdmittedPromptState = {
  sections: { name: string; order: number; text: string }[]
  complete: boolean
  needsRebuild: boolean
}

async function createTestContext(admitted?: WeakMap<object, AdmittedPromptState>): Promise<Context> {
  const ctx = new Context()
  ctx.provide('sessionProjections' as never)
  ctx.set('sessionProjections' as never, {
    register: async () => ({
      stateOf: (session: object) => admitted?.get(session) ?? { sections: [], complete: false, needsRebuild: false },
    }),
  } as never)
  await (ctx.plugin(SystemPrompt, {})).await()
  await (ctx.plugin(ToolRuntime, {})).await()
  ctx.tools.setRoot(new NativeToolRegistry())
  return ctx
}

function createRemoteHostRegistry(hostId: string): ToolRegistry {
  const sources = new Set<Pick<ToolRegistry, 'get' | 'getAll'>>()
  const wrapped = new WeakMap<ToolDefinition, ToolDefinition>()
  const wrap = (tool: ToolDefinition): ToolDefinition => {
    let entry = wrapped.get(tool)
    if (entry === undefined) {
      entry = {
        ...tool,
        origin: tool,
        resolveHost: () => ({ id: hostId as never }),
      }
      wrapped.set(tool, entry)
    }
    return entry
  }
  return {
    register: () => () => {},
    include(source) {
      sources.add(source)
      return () => { sources.delete(source) }
    },
    get(name, scope) {
      for (const source of sources) {
        const found = source.get(name, scope)
        if (found !== undefined) return wrap(found)
      }
      return undefined
    },
    getAll(scope) {
      const out: ToolDefinition[] = []
      for (const source of sources) {
        for (const def of source.getAll(scope)) out.push(wrap(def))
      }
      return out
    },
  }
}

afterEach(() => { vi.restoreAllMocks() })

describe('mappers', () => {
  it('maps repository and issue search rows', () => {
    const result = mapSearchData({
      total_count: 10,
      items: [
        { full_name: 'a/b', html_url: 'https://github.com/a/b', description: 'd', owner: { login: 'a' }, stargazers_count: 5, created_at: 'c' },
        { number: 1, title: 't', html_url: 'https://github.com/a/b/issues/1', state: 'open', user: { login: 'u' }, body: 'b', comments: 2, created_at: 'c' },
        { bad: true },
      ],
    }, 'repositories', 1, 10)
    expect(result.totalCount).toBe(10)
    expect(result.items).toHaveLength(1)
    expect(result.items[0]?.title).toBe('a/b')
  })

  it('maps repo, issue, and file details with segment-encoded slash refs and GHE origins', () => {
    expect(mapRepoData({ full_name: 'a/b', license: { spdx_id: 'MIT' }, topics: ['x', 5] })).toMatchObject({ fullName: 'a/b', license: 'MIT', topics: ['x'], archived: false })
    expect(mapIssueData({ number: 1, pull_request: { url: 'x' } })).toMatchObject({ number: 1, pullRequest: true, labels: [] })
    expect(mapFileData({ path: 'x.md', size: 2, content: Buffer.from('hi').toString('base64') }, 'a', 'b').content).toBe('hi')
    expect(mapFileData({ path: 'x.md', size: 2, content: Buffer.from('hi').toString('base64') }, 'a', 'b').htmlUrl).toBe('https://github.com/a/b/blob/HEAD/x.md')
    expect(mapFileData({ path: 'src/页 面.ts', size: 2, content: Buffer.from('hi').toString('base64') }, 'a', 'b', 'feature/测试 ^x').htmlUrl)
      .toBe('https://github.com/a/b/blob/feature/%E6%B5%8B%E8%AF%95%20%5Ex/src/%E9%A1%B5%20%E9%9D%A2.ts')
    expect(mapFileData({ path: 'a.ts', size: 2, content: Buffer.from('hi').toString('base64') }, 'o', 'r', 'feat/x', 'https://ghe.corp.example').htmlUrl)
      .toBe('https://ghe.corp.example/o/r/blob/feat/x/a.ts')
    expect(mapTreeData({ sha: 's', tree: [] }, 'o', 'r', 'feat/x', 'src', undefined, 'https://ghe.corp.example').htmlUrl)
      .toBe('https://ghe.corp.example/o/r/tree/feat/x/src')
    expect(mapCompareData({ status: 'ahead', commits: [], files: [] }, 'o', 'r', 'release/1.0', 'feat/x', 'https://ghe.corp.example').htmlUrl)
      .toBe('https://ghe.corp.example/o/r/compare/release/1.0...feat/x')
    const emptyGheDir = mapContentData([], 'o', 'r', 'empty', 'feat/x', 'https://ghe.corp.example')
    expect(emptyGheDir.entryType).toBe('dir')
    if (emptyGheDir.entryType === 'dir') {
      expect(emptyGheDir.htmlUrl).toBe('https://ghe.corp.example/o/r/tree/feat/x/empty')
    }
    expect(() => mapFileData({ path: 'big.bin', size: 2000000 }, 'a', 'b')).toThrow(GithubError)
  })

  it('maps code search, directory listings, and issue comments', () => {
    const code = mapSearchData({
      total_count: 1,
      items: [{
        path: 'src/index.ts',
        html_url: 'https://github.com/a/b/blob/main/src/index.ts',
        repository: { full_name: 'a/b', owner: { login: 'a' }, description: 'repo desc' },
        text_matches: [{ fragment: 'export const ok = true' }],
      }],
    }, 'code', 1, 10)
    expect(code.items[0]).toMatchObject({ kind: 'code', title: 'a/b:src/index.ts', author: 'a' })
    expect(code.items[0]?.description).toContain('export const ok = true')

    const dir = mapContentData([
      { name: 'src', path: 'src', type: 'dir', size: 0, html_url: 'https://github.com/a/b/tree/main/src' },
      { name: 'README.md', path: 'README.md', type: 'file', size: 12, html_url: 'https://github.com/a/b/blob/main/README.md' },
    ], 'a', 'b', '', 'main')
    expect(dir.entryType).toBe('dir')
    if (dir.entryType === 'dir') {
      expect(dir.entries).toHaveLength(2)
      expect(formatDirOutput(dir)).toContain('[dir] src')
    }

    const comments = mapIssueCommentsData([
      { id: 1, user: { login: 'alice' }, body: 'LGTM', html_url: 'https://github.com/a/b/issues/1#issuecomment-1', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', reactions: { total_count: 3 } },
    ], 'a', 'b', 1, 1, 20)
    expect(comments.items).toHaveLength(1)
    expect(formatIssueCommentsOutput(comments)).toContain('alice')
    expect(formatIssueCommentsOutput(comments)).toContain('LGTM')
  })
})

describe('argument parsing and 4-tool routing', () => {
  it('validates and defaults search arguments', () => {
    expect(parseSearchArgs({ query: ' q ' }, 30)).toEqual({ query: 'q', kind: 'repositories', page: 1, perPage: 10 })
    expect(parseSearchArgs({ query: 'foo', kind: 'code', sort: 'updated', order: 'asc' }, 30)).toEqual({
      query: 'foo', kind: 'code', page: 1, perPage: 10, sort: 'updated', order: 'asc',
    })
    expect(() => parseSearchArgs({ query: '' }, 30)).toThrow()
    expect(() => parseSearchArgs({ query: 'q', perPage: 31 }, 30)).toThrow()
  })

  it('validates repo, issue_pr, and git arguments and guides cross-tool URL mismatches', () => {
    expect(toolNameForKind('file')).toBe('github_repo')
    expect(toolNameForKind('pr_files')).toBe('github_issue_pr')
    expect(toolNameForKind('compare')).toBe('github_git')

    expect(parseRepoArgs({ kind: 'repo', owner: 'a', repo: 'b' })).toEqual({ kind: 'repo', owner: 'a', repo: 'b' })
    expect(parseRepoArgs({ kind: 'dir', owner: 'a', repo: 'b' })).toEqual({ kind: 'dir', owner: 'a', repo: 'b', path: '' })
    expect(parseRepoArgs({ kind: 'releases', owner: 'a', repo: 'b' })).toEqual({ kind: 'releases', owner: 'a', repo: 'b', page: 1, perPage: 10 })
    expect(parseRepoArgs({ kind: 'release', owner: 'a', repo: 'b', tag: '  ' })).toEqual({ kind: 'release', owner: 'a', repo: 'b' })
    expect(() => parseRepoArgs({ kind: 'file', owner: 'a', repo: 'b' })).toThrow(GithubError)
    expect(() => parseRepoArgs({ kind: 'gist', owner: 'a', repo: 'b' })).toThrow(GithubError)
    expect(() => parseRepoArgs({ kind: 'repo', owner: 'a b', repo: 'c' })).toThrow(GithubError)
    expect(() => parseRepoArgs({ url: 'https://github.com/o/r/pull/42' })).toThrow(/use github_issue_pr/)
    expect(() => parseRepoArgs({ url: 'https://github.com/o/r/commit/abc1234' })).toThrow(/use github_git/)

    expect(parseIssuePrArgs({ kind: 'issue_comments', owner: 'a', repo: 'b', number: 5 })).toEqual({
      kind: 'issue_comments', owner: 'a', repo: 'b', number: 5, page: 1, perPage: 20,
    })
    expect(() => parseIssuePrArgs({ kind: 'issue', owner: 'a', repo: 'b' })).toThrow(GithubError)
    expect(() => parseIssuePrArgs({ url: 'https://github.com/o/r/blob/main/a.ts' })).toThrow(/use github_repo/)
    expect(() => parseIssuePrArgs({ url: 'https://github.com/o/r/compare/a...b' })).toThrow(/use github_git/)

    expect(parseGitArgs({ url: 'https://github.com/o/r/compare/v1.0...main' })).toEqual({
      kind: 'compare', owner: 'o', repo: 'r', base: 'v1.0', head: 'main',
    })
    expect(parseGitArgs({ url: 'https://github.com/o/r/commits/main/src/index.ts' })).toEqual({
      kind: 'commits', owner: 'o', repo: 'r', ref: 'main', path: 'src/index.ts', page: 1, perPage: 20,
    })
    expect(() => parseGitArgs({ url: 'https://github.com/o/r/pull/42' })).toThrow(/use github_issue_pr/)
    expect(() => parseGitArgs({ url: 'https://github.com/o/r/blob/main/a.ts' })).toThrow(/use github_repo/)
  })

  it('handles symmetric startLine/endLine overrides, trailing newline counts, and Markdown escaping', () => {
    expect(parseRepoArgs({ url: 'https://github.com/o/r/blob/main/src/a.ts#L10C1-L25C15' })).toEqual({
      kind: 'file', owner: 'o', repo: 'r', ref: 'main', path: 'src/a.ts', startLine: 10, endLine: 25,
    })
    expect(parseRepoArgs({ url: 'https://github.com/o/r/blob/main/src/a.ts#L10-L25', startLine: 30 })).toEqual({
      kind: 'file', owner: 'o', repo: 'r', ref: 'main', path: 'src/a.ts', startLine: 30,
    })
    expect(parseRepoArgs({ url: 'https://github.com/o/r/blob/main/src/a.ts#L10-L25', endLine: 5 })).toEqual({
      kind: 'file', owner: 'o', repo: 'r', ref: 'main', path: 'src/a.ts', endLine: 5,
    })

    const trailingNl = githubFileOutput({ path: 'a.ts', htmlUrl: 'u', size: 12, content: 'line1\nline2\n' }, 10_000, 1)
    expect(trailingNl.totalLines).toBe(2)
    expect(trailingNl.endLine).toBe(2)
    expect(trailingNl.content).toBe('L1: line1\nL2: line2')

    const singleNl = githubFileOutput({ path: 'nl.txt', htmlUrl: 'u', size: 1, content: '\n' }, 10_000, 1)
    expect(singleNl.totalLines).toBe(1)
    expect(singleNl.content).toBe('L1: ')

    const longLine = githubFileOutput({ path: 'min.js', htmlUrl: 'u', size: 5000, content: 'x'.repeat(5000) }, 100, 1, 1)
    expect(longLine.truncated).toBe(true)
    const longLineText = formatFileOutput(longLine)
    expect(longLineText).toContain('lines in this range exceed the per-call budget')
    expect(longLineText).not.toContain('Use startLine/endLine')

    const search = formatSearchOutput({
      kind: 'issues',
      totalCount: 1,
      page: 1,
      perPage: 10,
      hasMore: false,
      items: [{
        kind: 'issue',
        number: 42,
        htmlUrl: 'https://github.com/a/b/issues/42',
        title: '[Bug] crash\nnow',
        description: 'desc',
        author: 'alice',
        state: 'open',
        stars: 0,
        comments: 1,
        createdAt: '2026-12-01T00:00:00Z',
      }],
    })
    expect(search).toContain('[#42 \\[Bug\\] crash now](https://github.com/a/b/issues/42)')
  })
})

describe('provider request handling, retries, and AggregateError unwrapping', () => {
  it('sends headers, maps status classes, and drops phantom GITHUB_TOKEN_FILE from 401 message', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ total_count: 0, items: [] }))
    const provider = new GithubApiProvider({ token: 'tok' })
    await provider.search({ query: 'q', kind: 'repositories', page: 1, perPage: 10 })
    const headers = spy.mock.calls[0]?.[1]?.headers as Record<string, string>
    expect(headers.authorization).toBe('Bearer tok')
    expect(headers['user-agent']).toBe('dsh-github')

    vi.restoreAllMocks()
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => jsonResponse({ message: 'Bad credentials' }, { status: 401 }))
    const err401 = await new GithubApiProvider().search({ query: 'foo', kind: 'code', page: 1, perPage: 10 }).catch((e: unknown) => e)
    expect(err401).toBeInstanceOf(GithubError)
    if (err401 instanceof GithubError) {
      expect(err401.code).toBe('GITHUB_UNAUTHORIZED')
      expect(err401.message).toContain('GITHUB_TOKEN in ~/.dsh/.env')
      expect(err401.message).not.toContain('GITHUB_TOKEN_FILE')
    }

    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => jsonResponse({ message: 'no' }, { status: 404 }))
    await expect(new GithubApiProvider().repo({ owner: 'a', repo: 'b' })).rejects.toMatchObject({ code: 'GITHUB_NOT_FOUND' })
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => new Response('moved', { status: 301 }))
    await expect(new GithubApiProvider().repo({ owner: 'a', repo: 'b' })).rejects.toMatchObject({ code: 'GITHUB_REDIRECT_REFUSED' })
  })

  it('unwraps Node 24 dual-stack AggregateError and deep TLS causes, and retries socket resets but not ETIMEDOUT', async () => {
    const aggRefused = new TypeError('fetch failed', {
      cause: new AggregateError([
        Object.assign(new Error('connect ECONNREFUSED ::1'), { code: 'ECONNREFUSED' }),
        Object.assign(new Error('connect ECONNREFUSED 127.0.0.1'), { code: 'ECONNREFUSED' }),
      ]),
    })
    expect(causeCode(aggRefused)).toBe('ECONNREFUSED')

    const aggTls = new TypeError('fetch failed', {
      cause: new AggregateError([
        Object.assign(new Error('connect ECONNREFUSED ::1'), { code: 'ECONNREFUSED' }),
        Object.assign(new Error('tls intercepted'), {
          cause: Object.assign(new Error('leaf'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }),
        }),
      ]),
    })
    expect(causeCode(aggTls)).toBe('UNABLE_TO_VERIFY_LEAF_SIGNATURE')
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(aggTls)
    await expect(new GithubApiProvider().repo({ owner: 'a', repo: 'b' })).rejects.toMatchObject({
      code: 'GITHUB_TLS_UNTRUSTED',
      message: expect.stringContaining('never put NODE_OPTIONS or NODE_EXTRA_CA_CERTS in ~/.dsh/.env'),
    })

    let resetCalls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      resetCalls++
      if (resetCalls === 1) {
        throw new TypeError('fetch failed', { cause: new AggregateError([Object.assign(new Error('reset'), { code: 'ECONNRESET' })]) })
      }
      return jsonResponse({ full_name: 'a/b', html_url: 'https://github.com/a/b' })
    })
    const repo = await new GithubApiProvider().repo({ owner: 'a', repo: 'b' })
    expect(resetCalls).toBe(2)
    expect(repo.fullName).toBe('a/b')

    vi.restoreAllMocks()
    let timeoutCalls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      timeoutCalls++
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }) })
    })
    await expect(new GithubApiProvider().repo({ owner: 'a', repo: 'b' })).rejects.toMatchObject({
      code: 'GITHUB_REQUEST_FAILED',
      message: expect.stringContaining('[ETIMEDOUT]'),
    })
    expect(timeoutCalls).toBe(1)
  })

  it('rejects query/hash/userinfo baseUrl and preserves reverse-proxy path prefixes', () => {
    expect(buildApiUrl('https://gh-proxy.com/https://api.github.com/', '/repos/a/b', { ref: 'main' }).toString())
      .toBe('https://gh-proxy.com/https://api.github.com/repos/a/b?ref=main')
    expect(() => assertValidBaseUrl('https://proxy.example/gh?token=x')).toThrow(GithubError)
    expect(() => assertValidBaseUrl('https://proxy.example/gh#frag')).toThrow(GithubError)
    expect(() => assertValidBaseUrl('https://user:pass@ghe.example/api/v3')).toThrow(GithubError)
    expect(() => buildApiUrl('https://proxy.example/gh?a=1', '/repos/a/b', {})).toThrow(GithubError)
    expect(clampTimeoutMs(-5)).toBe(1)
    expect(clampTimeoutMs(Number.MAX_SAFE_INTEGER)).toBe(GITHUB_MAX_TIMEOUT_MS)
  })
})

describe('plugin composition and DSH native integrations', () => {
  it('registers all four orthogonal host-independent tools and handles direct apply(ctx, {}) safely', async () => {
    const ctx = await createTestContext()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ total_count: 1, items: [{ full_name: 'a/b', html_url: 'https://github.com/a/b', owner: { login: 'a' }, stargazers_count: 1 }] }))
    plugin.apply(ctx, {})
    const registered = ctx.tools.getAll()
    expect(registered.map(t => t.name)).toEqual(['github_search', 'github_repo', 'github_issue_pr', 'github_git'])
    expect(registered.every(t => t.host === 'independent')).toBe(true)

    const batch = await ctx.tools.execute({
      signal: new AbortController().signal,
      calls: [{ type: 'tool-call', id: 'c1' as never, name: 'github_search', arguments: JSON.stringify({ query: 'q' }) }],
    })
    expect(batch.results[0]?.result.isError).toBe(false)
  })

  it('validates baseUrl, allowedUrlHosts, and timeoutMs bounds at plugin startup', async () => {
    const ctx = await createTestContext()
    expect(() => plugin.apply(ctx, { baseUrl: 'https://proxy.example/api?k=1' })).toThrow(/query string/)
    expect(() => plugin.apply(ctx, { baseUrl: 'https://user:pass@ghe.example/api/v3' })).toThrow(/embedded credentials/)
    expect(() => plugin.apply(ctx, { allowedUrlHosts: ['https://ghe.example.com'] })).toThrow(/bare hostname/)
    expect(() => plugin.apply(ctx, { allowedUrlHosts: ['ghe.example.com:8443'] })).toThrow(/without a port/)
    expect(() => assertValidAllowedUrlHost('ghe.example.com/path')).toThrow(GithubError)
    expect(assertValidAllowedUrlHost('GHE.Example.Com.')).toBe('ghe.example.com')
    expect(() => plugin.Config({ requestTimeoutMs: 1.5 })).toThrow()
    expect(() => plugin.Config({ requestTimeoutMs: GITHUB_MAX_TIMEOUT_MS + 1 })).toThrow()
    expect(() => plugin.Config({ timeoutMs: GITHUB_MAX_TIMEOUT_MS + 1 })).toThrow()
    expect(() => plugin.Config({ searchMaxPerPage: 101 })).toThrow()
    expect(plugin.Config({ searchMaxPerPage: 100 }).searchMaxPerPage).toBe(100)
  })

  it('renders tool:github system prompt with untrusted-data warning, interpolate=false, and retirement notice', async () => {
    const admitted = new WeakMap<object, AdmittedPromptState>()
    const ctx = await createTestContext(admitted)
    const session = {} as never
    const fork = ctx.plugin(plugin, {})
    await fork.await()

    const before = await ctx.systemPrompt.assemble({ session })
    const section = before.sections.find(s => s.name === 'tool:github')
    expect(section).toBeDefined()
    expect(section?.order).toBe(2160)
    expect(section?.interpolate).toBe(false)
    expect(section?.text).toContain('github_repo')
    expect(section?.text).toContain('github_issue_pr')
    expect(section?.text).toContain('github_git')
    expect(section?.text).toContain('untrusted external data')

    admitted.set(session, {
      sections: [{ name: section!.name, order: section!.order, text: section!.text }],
      complete: false,
      needsRebuild: false,
    })

    await fork.dispose()
    const after = await ctx.systemPrompt.assemble({ session })
    const retired = after.sections.find(s => s.name === 'tool:github')
    expect(retired?.retire).toBe(true)
    expect(retired?.text).toBe('The GitHub tools are no longer available. Their guidance no longer applies.')
  })

  it('executes host-independent tools through a remote host registry and preserves HarnessError info & AbortError', async () => {
    const ctx = await createTestContext()
    ctx.tools.setHosts(createRemoteHostRegistry('ssh:remote-box'))
    await (ctx.plugin(plugin, {})).await()
    ctx.tools.register(defineTool({
      name: 'local_only_probe',
      description: 'control tool without host mode',
      parameters: {},
      output: { schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } }, render: () => [{ type: 'text', text: 'ok' }] },
      async execute() { return { ok: true } },
    }))
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('/missing')) return jsonResponse({ message: 'Not Found' }, { status: 404 })
      return jsonResponse({ total_count: 1, items: [{ full_name: 'a/b', html_url: 'https://github.com/a/b', owner: { login: 'a' }, stargazers_count: 1 }] })
    })

    const batch = await ctx.tools.execute({
      signal: new AbortController().signal,
      calls: [
        { type: 'tool-call', id: 'c-remote-ok' as never, name: 'github_search', arguments: JSON.stringify({ query: 'q' }) },
        { type: 'tool-call', id: 'c-remote-deny' as never, name: 'local_only_probe', arguments: '{}' },
        { type: 'tool-call', id: 'c-bad-path' as never, name: 'github_repo', arguments: JSON.stringify({ kind: 'file', owner: 'octocat', repo: 'Hello-World', path: '../secret' }) },
        { type: 'tool-call', id: 'c-404' as never, name: 'github_repo', arguments: JSON.stringify({ kind: 'repo', owner: 'octocat', repo: 'missing' }) },
      ],
    })
    expect(batch.results[0]?.result.isError).toBe(false)
    expect(batch.results[1]?.result.isError && batch.results[1].result.error.info?.code).toBe('HOST_UNSUPPORTED')
    expect(batch.results[2]?.result.isError && batch.results[2].result.error.info).toEqual({ name: 'GithubError', code: 'GITHUB_BAD_REQUEST' })
    expect(batch.results[3]?.result.isError && batch.results[3].result.error.info).toEqual({ name: 'GithubError', code: 'GITHUB_NOT_FOUND' })

    vi.restoreAllMocks()
    const controller = new AbortController()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      controller.abort(new DOMException('cancelled by test', 'AbortError'))
      throw init?.signal?.reason ?? new DOMException('cancelled by test', 'AbortError')
    })
    const abortBatch = await ctx.tools.execute({
      signal: controller.signal,
      calls: [{ type: 'tool-call', id: 'c-abort' as never, name: 'github_repo', arguments: JSON.stringify({ kind: 'repo', owner: 'octocat', repo: 'Hello-World' }) }],
    })
    expect(abortBatch.results[0]?.result.isError).toBe(true)
    if (abortBatch.results[0]?.result.isError) {
      expect(abortBatch.results[0].result.error.info?.name).not.toBe('GithubError')
    }
  })

  it('registers bundled skill safely (ignores spoofed locator, tolerates BOM & multiline YAML description)', async () => {
    expect(plugin.parseBundledSkillMarkdown('\uFEFF---\nname: x\ndescription: >-\n  First line\n  second line\n---\n\nBody text')).toEqual({
      description: 'First line second line',
      content: 'Body text',
    })

    const ctx = await createTestContext()
    const fork = ctx.plugin(plugin, {})
    await fork.await()
    let registeredProvider: {
      name: string
      list: (opts?: { signal?: AbortSignal }) => Promise<{ candidates: Array<Record<string, unknown>>; complete: boolean }>
      get: (candidate: Record<string, unknown>, opts?: { signal?: AbortSignal }) => Promise<Record<string, unknown> | undefined>
    } | undefined
    let disposed = false

    ctx.provide('skills' as never)
    ctx.set('skills' as never, {
      registerProvider: (factory: (control: { invalidate: () => void }) => typeof registeredProvider) => {
        registeredProvider = factory({ invalidate: () => {} })
        return () => { disposed = true }
      },
    } as never)

    await new Promise(resolve => setTimeout(resolve, 20))
    expect(registeredProvider).toBeDefined()
    const listed = await registeredProvider!.list()
    expect(listed.complete).toBe(true)
    expect(listed.candidates).toHaveLength(1)
    expect(listed.candidates[0]).toMatchObject({ name: 'plugin-tool-github', source: 'bundled', rank: 600 })

    // Spoofed locator must be ignored and unknown candidate name rejected.
    expect(await registeredProvider!.get({ name: 'other-skill', locator: '/etc/passwd' })).toBeUndefined()
    const loaded = await registeredProvider!.get({ ...listed.candidates[0]!, locator: '/nonexistent/secret.env' })
    expect(loaded).toBeDefined()
    expect(String(loaded?.content)).toContain('github_repo')
    expect(String(loaded?.content)).toContain('github_issue_pr')

    await fork.dispose()
    expect(disposed).toBe(true)
  })

  it('resolves ctx.credentials ahead of process.env and clears ETag cache on dispose', async () => {
    const envKey = 'DSH_GITHUB_TEST_CREDS_PRIORITY'
    process.env[envKey] = 'ghp_from_env_old'
    try {
      const ctx = await createTestContext()
      let storedValue: string | undefined = 'ghp_from_credentials_store'
      ctx.provide('credentials' as never)
      ctx.set('credentials' as never, {
        resolve: async (ref: string) => (ref === envKey && storedValue !== undefined ? { value: storedValue, source: 'file' } : undefined),
      } as never)

      const seenAuths: Array<string | undefined> = []
      const seenIfNoneMatch: Array<string | undefined> = []
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
        const headers = init?.headers as Record<string, string>
        seenAuths.push(headers.authorization)
        seenIfNoneMatch.push(headers['if-none-match'])
        return jsonResponse({ full_name: 'o/r', html_url: 'https://github.com/o/r' }, { headers: { etag: '"e-dispose"' } })
      })

      const clearSpy = vi.spyOn(GithubApiProvider.prototype, 'clearCache')
      const fork = ctx.plugin(plugin, { tokenEnv: envKey })
      await fork.await()

      await ctx.tools.execute({
        signal: new AbortController().signal,
        calls: [{ type: 'tool-call', id: 'c1' as never, name: 'github_repo', arguments: JSON.stringify({ kind: 'repo', owner: 'o', repo: 'r' }) }],
      })
      storedValue = undefined
      await ctx.tools.execute({
        signal: new AbortController().signal,
        calls: [{ type: 'tool-call', id: 'c2' as never, name: 'github_repo', arguments: JSON.stringify({ kind: 'repo', owner: 'o', repo: 'r' }) }],
      })
      expect(seenAuths).toEqual(['Bearer ghp_from_credentials_store', 'Bearer ghp_from_env_old'])
      expect(seenIfNoneMatch).toEqual([undefined, undefined])
      expect(clearSpy).toHaveBeenCalledTimes(0)

      await fork.dispose()
      expect(clearSpy).toHaveBeenCalledTimes(1)
      const fork2 = ctx.plugin(plugin, { tokenEnv: envKey })
      await fork2.await()
      await ctx.tools.execute({
        signal: new AbortController().signal,
        calls: [{ type: 'tool-call', id: 'c3' as never, name: 'github_repo', arguments: JSON.stringify({ kind: 'repo', owner: 'o', repo: 'r' }) }],
      })
      expect(seenIfNoneMatch[2]).toBeUndefined()
      await fork2.dispose()
      expect(clearSpy).toHaveBeenCalledTimes(2)
    } finally {
      delete process.env[envKey]
    }
  })
})

describe('end-to-end 4-tool workflows and formatting guarantees', () => {
  it('executes github_repo, github_issue_pr, and github_git end to end including GHE origins', async () => {
    const ctx = await createTestContext()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const u = String(input)
      if (u.endsWith('/pulls/42')) {
        return jsonResponse({
          number: 42,
          title: 'Add caching',
          body: 'Implements ETag caching.',
          state: 'open',
          draft: false,
          merged: false,
          mergeable_state: 'clean',
          user: { login: 'alice' },
          base: { ref: 'main', sha: '1111111aaaa' },
          head: { ref: 'feat/cache', sha: '2222222bbbb' },
          additions: 120,
          deletions: 15,
          changed_files: 3,
          commits: 2,
          comments: 1,
          review_comments: 2,
          labels: [{ name: 'enhancement' }],
          html_url: 'https://ghe.corp.example/o/r/pull/42',
          created_at: '2026-12-20T10:00:00Z',
          updated_at: '2026-12-21T10:00:00Z',
        })
      }
      if (u.includes('/pulls/42/files')) {
        return jsonResponse([
          { filename: 'src/cache.ts', status: 'added', additions: 50, deletions: 0, changes: 50, patch: '@@ -0,0 +1,2 @@\n+export const x = 1' },
          { filename: 'package-lock.json', status: 'modified', additions: 400, deletions: 200, changes: 600, patch: 'huge lock diff' },
          { filename: 'assets/logo.png', status: 'added', additions: 0, deletions: 0, changes: 0 },
        ], { headers: { 'x-github-request-id': 'req-files' } })
      }
      if (u.includes('/pulls/42/comments')) {
        return jsonResponse([
          {
            id: 99,
            user: { login: 'bob' },
            body: 'Consider bounding byte size too.',
            path: 'src/cache.ts',
            line: 12,
            side: 'RIGHT',
            commit_id: '2222222bbbb',
            diff_hunk: '@@ -1,3 +1,5 @@\n+```ts\n+export const x = 1\n+```',
            html_url: 'https://ghe.corp.example/o/r/pull/42#discussion_r99',
            created_at: '2026-12-21T11:00:00Z',
            updated_at: '2026-12-21T11:00:00Z',
            reactions: { total_count: 2 },
          },
        ], { headers: { 'x-github-request-id': 'req-rc' } })
      }
      if (u.includes('/commits/abc1234')) {
        return jsonResponse({
          sha: 'abc1234def',
          html_url: 'https://ghe.corp.example/o/r/commit/abc1234def',
          author: { login: 'alice' },
          commit: { message: 'feat: cache', author: { name: 'Alice', date: '2026-12-20T10:00:00Z' } },
          parents: [{ sha: '0000000111' }],
          stats: { additions: 10, deletions: 2, total: 12 },
          files: [{ filename: 'src/cache.ts', status: 'modified', additions: 10, deletions: 2, changes: 12, patch: '@@ -1 +1 @@\n-a\n+b' }],
        })
      }
      if (u.includes('/commits?')) {
        return jsonResponse([
          { sha: 'abc1234def', html_url: 'https://ghe.corp.example/o/r/commit/abc1234def', author: { login: 'alice' }, commit: { message: 'feat: cache\n\nbody', author: { date: '2026-12-20T10:00:00Z' } } },
        ], { headers: { 'x-github-request-id': 'req-cm' } })
      }
      if (u.includes('/compare/v0.2.7...main')) {
        return jsonResponse({
          status: 'ahead',
          ahead_by: 2,
          behind_by: 0,
          total_commits: 2,
          commits: [{ sha: 'abc1234def', html_url: 'https://ghe.corp.example/o/r/commit/abc1234def', author: { login: 'alice' }, commit: { message: 'feat: cache', author: { date: '2026-12-20T10:00:00Z' } } }],
          files: [{ filename: 'src/cache.ts', status: 'added', additions: 50, deletions: 0, changes: 50, patch: '@@ -0,0 +1 @@\n+x' }],
        })
      }
      if (u.includes('/git/trees/feat/tree-test?recursive=1')) {
        return jsonResponse({
          sha: 'tree123',
          truncated: false,
          tree: [
            { path: 'src', type: 'tree', size: 0, sha: 't1' },
            { path: 'src/index.ts', type: 'blob', size: 120, sha: 'b1' },
            { path: 'src/deep/nested.ts', type: 'blob', size: 80, sha: 'b2' },
          ],
        })
      }
      if (u.endsWith('/issues/7')) {
        return jsonResponse({
          number: 7,
          title: 'Bug report',
          body: 'Steps to reproduce.',
          state: 'open',
          user: { login: 'carol' },
          labels: [{ name: 'bug' }],
          comments: 1,
          html_url: 'https://ghe.corp.example/o/r/issues/7',
          created_at: '2026-12-19T10:00:00Z',
          updated_at: '2026-12-20T10:00:00Z',
        })
      }
      if (u.includes('/issues/7/comments')) {
        return jsonResponse([
          {
            id: 701,
            user: { login: 'dave' },
            body: 'Confirmed on Node 24.',
            html_url: 'https://ghe.corp.example/o/r/issues/7#issuecomment-701',
            created_at: '2026-12-20T12:00:00Z',
            updated_at: '2026-12-20T12:00:00Z',
            reactions: { total_count: 3 },
          },
        ], { headers: { 'x-github-request-id': 'req-ic' } })
      }
      if (u.includes('/contents/src/sub')) {
        return jsonResponse([
          { name: 'a.ts', path: 'src/sub/a.ts', type: 'file', size: 18, html_url: 'https://ghe.corp.example/o/r/blob/main/src/sub/a.ts' },
        ])
      }
      if (u.includes('/contents/src/text.ts')) {
        return jsonResponse({
          type: 'file',
          path: 'src/text.ts',
          size: 24,
          encoding: 'base64',
          content: Buffer.from('line1\nline2\nline3\nline4\n').toString('base64'),
          html_url: 'https://ghe.corp.example/o/r/blob/main/src/text.ts',
        })
      }
      if (u.includes('/contents/assets/bin.dat')) {
        return jsonResponse({
          type: 'file',
          path: 'assets/bin.dat',
          size: 4,
          encoding: 'base64',
          content: Buffer.from([0x89, 0x50, 0x4e, 0x00]).toString('base64'),
          html_url: 'https://ghe.corp.example/o/r/blob/main/assets/bin.dat',
        })
      }
      if (u.endsWith('/releases/tags/v1.0.0')) {
        return jsonResponse({
          id: 2,
          tag_name: 'v1.0.0',
          name: 'Release 1.0.0',
          body: 'Initial stable release.',
          draft: false,
          prerelease: false,
          author: { login: 'alice' },
          html_url: 'https://ghe.corp.example/o/r/releases/tag/v1.0.0',
          created_at: '2026-12-12T10:00:00Z',
          published_at: '2026-12-12T12:00:00Z',
          assets: [{ name: 'pkg.tgz', size: 1024, download_count: 5, browser_download_url: 'https://ghe.corp.example/o/r/releases/download/v1.0.0/pkg.tgz' }],
        })
      }
      if (u.endsWith('/releases/latest')) {
        return jsonResponse({ message: 'Not Found' }, { status: 404 })
      }
      if (u.includes('/releases?')) {
        return jsonResponse([{ id: 1, tag_name: 'v1.0.0-rc.1', name: 'v1.0.0-rc.1', prerelease: true, published_at: '2026-12-12T12:00:00Z' }], {
          headers: { 'x-github-request-id': 'req-rel' },
        })
      }
      throw new Error('unexpected url: ' + u)
    })

    await (ctx.plugin(plugin, {
      baseUrl: 'https://ghe.corp.example/api/v3',
      allowedUrlHosts: ['ghe.corp.example'],
    })).await()

    const batch = await ctx.tools.execute({
      signal: new AbortController().signal,
      calls: [
        { type: 'tool-call', id: 'c-pr' as never, name: 'github_issue_pr', arguments: JSON.stringify({ url: 'https://ghe.corp.example/o/r/pull/42' }) },
        { type: 'tool-call', id: 'c-files' as never, name: 'github_issue_pr', arguments: JSON.stringify({ kind: 'pr_files', owner: 'o', repo: 'r', number: 42 }) },
        { type: 'tool-call', id: 'c-rc' as never, name: 'github_issue_pr', arguments: JSON.stringify({ url: 'https://ghe.corp.example/o/r/pull/42#discussion_r99' }) },
        { type: 'tool-call', id: 'c-commits' as never, name: 'github_git', arguments: JSON.stringify({ url: 'https://ghe.corp.example/o/r/commits/main/src' }) },
        { type: 'tool-call', id: 'c-commit' as never, name: 'github_git', arguments: JSON.stringify({ kind: 'commit', owner: 'o', repo: 'r', ref: 'abc1234' }) },
        { type: 'tool-call', id: 'c-cmp' as never, name: 'github_git', arguments: JSON.stringify({ url: 'https://ghe.corp.example/o/r/compare/v0.2.7...main' }) },
        { type: 'tool-call', id: 'c-tree' as never, name: 'github_repo', arguments: JSON.stringify({ kind: 'tree', owner: 'o', repo: 'r', ref: 'feat/tree-test', path: 'src', maxDepth: 1 }) },
        { type: 'tool-call', id: 'c-rel-list' as never, name: 'github_repo', arguments: JSON.stringify({ kind: 'releases', owner: 'o', repo: 'r' }) },
        { type: 'tool-call', id: 'c-rel-latest-404' as never, name: 'github_repo', arguments: JSON.stringify({ kind: 'release', owner: 'o', repo: 'r' }) },
        { type: 'tool-call', id: 'c-dir' as never, name: 'github_repo', arguments: JSON.stringify({ kind: 'dir', owner: 'o', repo: 'r', path: 'src/sub', ref: 'main' }) },
        { type: 'tool-call', id: 'c-file-text' as never, name: 'github_repo', arguments: JSON.stringify({ kind: 'file', owner: 'o', repo: 'r', path: 'src/text.ts', ref: 'main' }) },
        { type: 'tool-call', id: 'c-file-lines' as never, name: 'github_repo', arguments: JSON.stringify({ kind: 'file', owner: 'o', repo: 'r', path: 'src/text.ts', ref: 'main', startLine: 2, endLine: 3 }) },
        { type: 'tool-call', id: 'c-file-bin' as never, name: 'github_repo', arguments: JSON.stringify({ kind: 'file', owner: 'o', repo: 'r', path: 'assets/bin.dat', ref: 'main' }) },
        { type: 'tool-call', id: 'c-file-dir-fallback' as never, name: 'github_repo', arguments: JSON.stringify({ kind: 'file', owner: 'o', repo: 'r', path: 'src/sub', ref: 'main' }) },
        { type: 'tool-call', id: 'c-rel-ok' as never, name: 'github_repo', arguments: JSON.stringify({ kind: 'release', owner: 'o', repo: 'r', tag: 'v1.0.0' }) },
        { type: 'tool-call', id: 'c-issue' as never, name: 'github_issue_pr', arguments: JSON.stringify({ kind: 'issue', owner: 'o', repo: 'r', number: 7 }) },
        { type: 'tool-call', id: 'c-issue-comments' as never, name: 'github_issue_pr', arguments: JSON.stringify({ kind: 'issue_comments', owner: 'o', repo: 'r', number: 7 }) },
      ],
    })
    for (const idx of [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 16]) {
      expect(batch.results[idx]?.result.isError).toBe(false)
    }
    const texts = batch.results.map(r => (!r.result.isError && r.result.content[0]?.type === 'text') ? r.result.content[0].text : '')
    expect(texts[0]).toContain('Branches: feat/cache (2222222) -> main (1111111)')
    expect(texts[1]).toContain('(patch omitted: lockfile)')
    expect(texts[2]).toContain('````diff')
    expect(texts[3]).toContain('`abc1234` feat: cache')
    expect(texts[4]).toContain('Commit abc1234def')
    expect(texts[5]).toContain('URL: https://ghe.corp.example/o/r/compare/v0.2.7...main')
    expect(texts[6]).toContain('URL: https://ghe.corp.example/o/r/tree/feat/tree-test/src')
    expect(texts[6]).toContain('src/index.ts')
    expect(texts[6]).not.toContain('src/deep/nested.ts')
    expect(texts[7]).toContain('v1.0.0-rc.1')
    expect(batch.results[8]?.result.isError).toBe(true)
    if (batch.results[8]?.result.isError) {
      expect(batch.results[8].result.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('kind="releases"') })
    }
    expect(texts[9]).toContain('Directory src/sub (1 entries)')
    expect(texts[9]).toContain('src/sub/a.ts')
    expect(texts[10]).toContain('File src/text.ts (24 bytes)')
    expect(texts[10]).toContain('line1\nline2\nline3\nline4')
    expect(texts[11]).toContain('lines 2-3 of 4')
    expect(texts[11]).toContain('L2: line2\nL3: line3')
    expect(texts[12]).toContain('binary file — content omitted')
    expect(texts[13]).toContain('Directory src/sub (1 entries)')
    expect(texts[14]).toContain('Release v1.0.0: Release 1.0.0')
    expect(texts[14]).toContain('pkg.tgz (1024B, downloads: 5)')
    expect(texts[15]).toContain('Issue #7: Bug report')
    expect(texts[15]).toContain('Steps to reproduce.')
    expect(texts[16]).toContain('Confirmed on Node 24.')
  })

  it('preserves pagination hints on empty filtered pr_files pages and allocates dynamic diff budgets', () => {
    const emptyFiltered = mapPrFilesData(
      [{ filename: 'docs/a.md', status: 'modified', additions: 1, deletions: 0, changes: 1 }],
      'o', 'r', 7, 1, 20,
      new Headers({ link: '<https://api.github.com/repos/o/r/pulls/7/files?page=2>; rel="next"' }),
      'src/auth',
    )
    expect(emptyFiltered.items).toHaveLength(0)
    expect(emptyFiltered.hasMore).toBe(true)
    const emptyText = formatPrFilesOutput(emptyFiltered)
    expect(emptyText).toContain('More file pages follow: pass page: 2 to continue.')

    // 5 lockfiles + 1 real code file: real file must get the full remaining budget, not budget/6.
    const bigPatch = '+'.repeat(18_000)
    const filesPage = mapPrFilesData([
      { filename: 'package-lock.json', status: 'modified', additions: 100, deletions: 100, changes: 200, patch: 'ignored' },
      { filename: 'yarn.lock', status: 'modified', additions: 100, deletions: 100, changes: 200, patch: 'ignored' },
      { filename: 'pnpm-lock.yaml', status: 'modified', additions: 100, deletions: 100, changes: 200, patch: 'ignored' },
      { filename: 'a.png', status: 'added', additions: 0, deletions: 0, changes: 0 },
      { filename: 'b.png', status: 'added', additions: 0, deletions: 0, changes: 0 },
      { filename: 'src/core.ts', status: 'modified', additions: 50, deletions: 10, changes: 60, patch: bigPatch },
    ], 'o', 'r', 9, 1, 20, new Headers({ 'x-github-request-id': 'r1' }))
    const rendered = formatPrFilesOutput(filesPage, 30_000)
    expect(rendered).not.toContain('... (patch truncated)')
    expect(rendered).toContain(bigPatch)
  })

  it('enforces budgets on issue, dir, comments, review comments, commits, commit detail, compare, and truncated trees', () => {
    const bigIssue = formatIssueOutput(mapIssueData({ number: 1, title: 'T', body: '```ts\n' + 'a'.repeat(2000) + '\n```' }), 512)
    expect(bigIssue.length).toBeLessThanOrEqual(512)
    expect(bigIssue).toContain('(Issue body truncated at character limit.)')
    // Unclosed code fence must be closed cleanly.
    expect((bigIssue.match(/```/g) ?? []).length % 2).toBe(0)

    const manyEntries = Array.from({ length: 200 }, (_, i) => ({
      name: 'file-' + String(i).padStart(3, '0') + '.ts',
      path: 'src/very-long-directory-name/file-' + String(i).padStart(3, '0') + '.ts',
      type: 'file' as const,
      size: 100,
      htmlUrl: 'https://github.com/o/r/blob/main/x',
    }))
    const dirText = formatDirOutput({ path: 'src', htmlUrl: 'https://github.com/o/r/tree/main/src', entries: manyEntries }, 600)
    expect(dirText).toContain('entries omitted due to character limit')

    const commentsRes = mapIssueCommentsData(
      Array.from({ length: 5 }, (_, i) => ({
        id: i + 1,
        user: { login: 'u' + String(i) },
        body: 'Comment ' + String(i) + ' ' + 'x'.repeat(260),
        html_url: 'https://github.com/o/r/issues/1#issuecomment-' + String(i + 1),
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      })),
      'o', 'r', 1, 1, 20,
      new Headers({ 'x-github-request-id': 'req-c' }),
    )
    const commentsText = formatIssueCommentsOutput(commentsRes, 700)
    expect(commentsText).toContain('comment(s) on this page omitted due to character limit.')
    expect(commentsText).toContain('untrusted external content')

    const reviewRes = mapPrReviewCommentsData(
      Array.from({ length: 5 }, (_, i) => ({
        id: i + 1,
        user: { login: 'r' + String(i) },
        body: 'Review ' + String(i) + ' ' + 'y'.repeat(260),
        path: 'src/a.ts',
        line: i + 1,
        commit_id: 'abc1234',
        diff_hunk: '@@ -1 +1 @@\n+```md\n+hello\n+```',
        html_url: 'https://github.com/o/r/pull/1#discussion_r' + String(i + 1),
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      })),
      'o', 'r', 1, 1, 20,
      new Headers({ 'x-github-request-id': 'req-r' }),
    )
    const reviewText = formatPrReviewCommentsOutput(reviewRes, 900)
    expect(reviewText).toContain('review comment(s) on this page omitted due to character limit.')
    expect(reviewText).toContain('````diff')

    const longCommit = formatCommitDetailOutput(mapCommitDetailData({
      sha: 'abc1234',
      commit: { message: 'm'.repeat(3000) },
      files: [],
    }))
    expect(longCommit).toContain('... (message truncated)')

    const hugeCompare = formatCompareOutput(mapCompareData({
      status: 'ahead',
      ahead_by: 500,
      total_commits: 500,
      commits: Array.from({ length: 40 }, (_, i) => ({ sha: 'sha' + String(i).padStart(4, '0'), commit: { message: 'c' + String(i) } })),
      files: [],
    }, 'o', 'r', 'v1', 'v2'))
    expect(hugeCompare).toContain('Commits (40 returned of 500 total):')
    expect(hugeCompare).toContain('... and 470 more commit(s).')

    const truncTree = formatTreeOutput(mapTreeData({ sha: 's', truncated: true, tree: [] }, 'o', 'r', 'main', 'drivers/gpu'))
    expect(truncTree).toContain('use kind="dir"')

    // UGC sanitization strips bidi/zero-width chars without touching raw code files.
    expect(sanitizeUntrustedText('hello\u202Eworld\u200B!')).toBe('helloworld!')
    expect(wrapFencedCode('```ts\ncode\n```', 'diff')).toMatch(/^````diff\n/)
  })
})

describe('security hardening, ETag LRU, streaming limits, and URL parsing', () => {
  it('fails closed on non-loopback plain HTTP with credentials and enforces raw & JSON streaming bounds', async () => {
    expect(isCredentialSafeUrl(new URL('https://api.github.com/repos/o/r'))).toBe(true)
    expect(isCredentialSafeUrl(new URL('http://127.0.0.1:8080/repos/o/r'))).toBe(true)
    expect(isCredentialSafeUrl(new URL('http://[::1]:8080/repos/o/r'))).toBe(true)
    expect(isCredentialSafeUrl(new URL('http://proxy.example.com/repos/o/r'))).toBe(false)

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ full_name: 'o/r' }))
    await expect(new GithubApiProvider({ baseUrl: 'http://proxy.example.com', token: 'ghp_secret' }).repo({ owner: 'o', repo: 'r' })).rejects.toMatchObject({
      code: 'GITHUB_BAD_REQUEST',
    })
    expect(fetchSpy).not.toHaveBeenCalled()

    vi.restoreAllMocks()
    let jsonCancelled = false
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      let sent = 0
      const chunk = new Uint8Array(5 * 1024 * 1024)
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          sent += chunk.byteLength
          controller.enqueue(chunk)
          if (sent > GITHUB_JSON_RESPONSE_MAX_BYTES + chunk.byteLength) controller.close()
        },
        cancel() { jsonCancelled = true },
      })
      return new Response(stream, { status: 200 })
    })
    await expect(new GithubApiProvider().repo({ owner: 'o', repo: 'r' })).rejects.toMatchObject({ code: 'GITHUB_BAD_RESPONSE' })
    expect(jsonCancelled).toBe(true)
  })

  it('truncates oversized non-2xx error pages at 64 KiB, cancels the stream, and preserves HTTP status codes (429/502)', async () => {
    let cancelled429 = false
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => {
      let sent = 0
      const chunk = new Uint8Array(32 * 1024).fill(0x78)
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          sent += chunk.byteLength
          controller.enqueue(chunk)
          if (sent > GITHUB_ERROR_BODY_MAX_BYTES * 8) controller.close()
        },
        cancel() { cancelled429 = true },
      })
      return new Response(stream, { status: 429, headers: { 'retry-after': '30' } })
    })
    await expect(new GithubApiProvider().repo({ owner: 'o', repo: 'r' })).rejects.toMatchObject({
      code: 'GITHUB_RATE_LIMITED',
      statusCode: 429,
      message: expect.stringContaining('retry-after=30s'),
    })
    expect(cancelled429).toBe(true)

    let cancelled502 = false
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => {
      let sent = 0
      const chunk = Buffer.from('<html>502 Bad Gateway</html>' + ' '.repeat(32 * 1024))
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          sent += chunk.byteLength
          controller.enqueue(chunk)
          if (sent > GITHUB_ERROR_BODY_MAX_BYTES * 8) controller.close()
        },
        cancel() { cancelled502 = true },
      })
      return new Response(stream, { status: 502 })
    })
    await expect(new GithubApiProvider().repo({ owner: 'o', repo: 'r' })).rejects.toMatchObject({
      code: 'GITHUB_API_ERROR',
      statusCode: 502,
      message: expect.stringContaining('502 Bad Gateway'),
    })
    expect(cancelled502).toBe(true)
  })

  it('aborts early on large binary raw streams while decoding valid UTF-16/UTF-8 BOM text and rejecting fake UTF-16 binary', async () => {
    let chunksPulled = 0
    let binaryCancelled = false
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const accept = ((init?.headers as Record<string, string>)?.accept) ?? ''
      if (accept === 'application/vnd.github.raw+json') {
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            chunksPulled++
            const buf = new Uint8Array(64 * 1024)
            buf[0] = 0x89
            buf[1] = 0x50
            buf[2] = 0x4e
            buf[3] = 0x47
            buf[16] = 0x00
            controller.enqueue(buf)
            if (chunksPulled >= 60) controller.close()
          },
          cancel() { binaryCancelled = true },
        })
        return new Response(stream, { status: 200, headers: { 'content-length': String(3 * 1024 * 1024) } })
      }
      return jsonResponse({ message: 'too large', errors: [{ code: 'too_large' }] }, { status: 403 })
    })
    const binRes = await new GithubApiProvider().file({ owner: 'o', repo: 'r', path: 'big.png' })
    expect(binRes.entryType).toBe('file')
    if (binRes.entryType === 'file') {
      expect(binRes.isBinary).toBe(true)
      expect(binRes.size).toBe(3 * 1024 * 1024)
    }
    expect(binaryCancelled).toBe(true)
    expect(chunksPulled).toBeLessThanOrEqual(2)

    // UTF-8 BOM stripped cleanly.
    const utf8Bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('const x = 1\n', 'utf8')])
    expect(decodeTextBytes(utf8Bom)).toEqual({ isBinary: false, content: 'const x = 1\n' })

    // Valid UTF-16 LE/BE BOM decoded.
    const sample = 'Hello UTF-16 世界'
    const leWithBom = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(sample, 'utf16le')])
    expect(decodeTextBytes(leWithBom)).toEqual({ isBinary: false, content: sample })

    // Fake UTF-16 BOM with embedded NUL code unit or lone surrogate rejected as binary.
    const fakeUtf16Nul = new Uint8Array([0xff, 0xfe, 0x41, 0x00, 0x00, 0x00])
    expect(decodeTextBytes(fakeUtf16Nul).isBinary).toBe(true)
    const fakeUtf16Surrogate = new Uint8Array([0xff, 0xfe, 0x00, 0xd8, 0x41, 0x00])
    expect(decodeTextBytes(fakeUtf16Surrogate).isBinary).toBe(true)
  })

  it('hardens tokenFile: ENOENT falls through, directories/oversize/multiline fail closed, and UTF-8 BOM is stripped', async () => {
    expect(expandTildePath('~')).toBe(homedir())
    expect(expandTildePath('~/.dsh/github-token.txt')).toBe(join(homedir(), '.dsh/github-token.txt'))

    const dir = mkdtempSync(join(tmpdir(), 'dsh-gh-tok-v4-'))
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ full_name: 'o/r' }))
    try {
      // Directory must fail closed with GITHUB_BAD_REQUEST.
      await expect(new GithubApiProvider({ tokenFile: dir }).repo({ owner: 'o', repo: 'r' })).rejects.toMatchObject({
        code: 'GITHUB_BAD_REQUEST',
      })
      expect(fetchSpy).not.toHaveBeenCalled()

      // Missing file (ENOENT) falls through gracefully to anonymous.
      const missingRes = await new GithubApiProvider({ tokenFile: join(dir, 'does-not-exist.txt') }).repo({ owner: 'o', repo: 'r' })
      expect(missingRes.fullName).toBe('o/r')

      // Oversized file (>4 KiB) fails closed.
      const huge = join(dir, 'huge.txt')
      writeFileSync(huge, 'a'.repeat(GITHUB_TOKEN_FILE_MAX_BYTES + 1))
      await expect(new GithubApiProvider({ tokenFile: huge }).repo({ owner: 'o', repo: 'r' })).rejects.toMatchObject({
        code: 'GITHUB_BAD_REQUEST',
        message: expect.stringContaining('4096 bytes'),
      })

      // Valid token with UTF-8 BOM is decoded cleanly.
      const bomTok = join(dir, 'bom.txt')
      writeFileSync(bomTok, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('ghp_bom_token\n')]))
      await new GithubApiProvider({ tokenFile: bomTok }).repo({ owner: 'o', repo: 'r' })
      const lastHeaders = fetchSpy.mock.calls.at(-1)?.[1]?.headers as Record<string, string>
      expect(lastHeaders.authorization).toBe('Bearer ghp_bom_token')

      // Aborted caller signal short-circuits tokenFile reading.
      const ac = new AbortController()
      ac.abort(new DOMException('aborted', 'AbortError'))
      await expect(new GithubApiProvider({ tokenFile: bomTok }).repo({ owner: 'o', repo: 'r' }, ac.signal)).rejects.toMatchObject({
        name: 'AbortError',
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('evicts ETag LRU entries by count/bytes and invalidates stale entries when response grows >2 MiB or drops ETag', async () => {
    const seenIfNoneMatch: Array<string | undefined> = []
    let mode: 'normal' | 'huge' | 'no-etag' = 'normal'
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const headers = init?.headers as Record<string, string>
      const inm = headers['if-none-match']
      seenIfNoneMatch.push(inm)
      const u = String(input)
      if (mode === 'huge') {
        return jsonResponse({ full_name: 'o/r', description: 'x'.repeat(2_200_000) }, { headers: { etag: '"e-huge"' } })
      }
      if (mode === 'no-etag') {
        return jsonResponse({ full_name: 'o/r', description: 'fresh' })
      }
      if (inm !== undefined) {
        return new Response(null, { status: 304 })
      }
      const tag = u.slice(-2)
      return jsonResponse({ full_name: 'o/' + tag, description: 'ok' }, { headers: { etag: '"e-' + tag + '"' } })
    })

    // LRU count eviction (maxEntries = 2): r1, r2 -> touch r1 -> add r3 evicts r2, keeps r1.
    const lruProvider = new GithubApiProvider({ etagCacheMaxEntries: 2, etagCacheMaxBytes: 1024 * 1024 })
    await lruProvider.repo({ owner: 'o', repo: 'r1' })
    await lruProvider.repo({ owner: 'o', repo: 'r2' })
    await lruProvider.repo({ owner: 'o', repo: 'r1' }) // hit (r1 now MRU)
    await lruProvider.repo({ owner: 'o', repo: 'r3' }) // evicts r2
    await lruProvider.repo({ owner: 'o', repo: 'r2' }) // miss (was evicted)
    await lruProvider.repo({ owner: 'o', repo: 'r1' }) // evicted by r2 or still present? r1 was older than r3 -> evicted!
    expect(seenIfNoneMatch[2]).toBe('"e-r1"')
    expect(seenIfNoneMatch[4]).toBeUndefined()
    expect(seenIfNoneMatch[5]).toBeUndefined()

    // Stale invalidation when resource grows >2 MiB or omits ETag on 200.
    seenIfNoneMatch.length = 0
    const invProvider = new GithubApiProvider()
    await invProvider.repo({ owner: 'o', repo: 'r1' })
    mode = 'huge'
    await invProvider.repo({ owner: 'o', repo: 'r1' }) // sends old ETag, gets >2 MiB 200 -> must purge old cache entry
    mode = 'normal'
    await invProvider.repo({ owner: 'o', repo: 'r1' }) // must NOT send stale '"e-r1"'
    expect(seenIfNoneMatch).toEqual([undefined, '"e-r1"', undefined])

    seenIfNoneMatch.length = 0
    mode = 'no-etag'
    await invProvider.repo({ owner: 'o', repo: 'r1' }) // sends '"e-r1"', gets 200 without ETag -> must purge old entry
    mode = 'normal'
    await invProvider.repo({ owner: 'o', repo: 'r1' }) // must NOT send stale ETag
    expect(seenIfNoneMatch).toEqual(['"e-r1"', undefined])
  })

  it('validates parseGithubUrl for column anchors, commits file paths, review anchors, and rejects unsupported subpaths', () => {
    expect(parseGithubUrl('https://github.com/o/r/blob/main/a.ts#L10C1-L25C15')).toEqual({
      kind: 'file', owner: 'o', repo: 'r', ref: 'main', path: 'a.ts', startLine: 10, endLine: 25,
    })
    expect(parseGithubUrl('https://github.com/o/r/blob/main/a.ts#L42C5')).toEqual({
      kind: 'file', owner: 'o', repo: 'r', ref: 'main', path: 'a.ts', startLine: 42, endLine: 42,
    })
    expect(parseGithubUrl('https://github.com/o/r/commits/main/src/index.ts')).toEqual({
      kind: 'commits', owner: 'o', repo: 'r', ref: 'main', path: 'src/index.ts',
    })
    expect(parseGithubUrl('https://github.com/o/r/pull/42#discussion_r99')).toEqual({
      kind: 'pr_review_comments', owner: 'o', repo: 'r', number: 42,
    })
    expect(parseGithubUrl('https://github.com/o/r/issues/5#issuecomment-77')).toEqual({
      kind: 'issue_comments', owner: 'o', repo: 'r', number: 5,
    })
    expect(() => parseGithubUrl('https://github.com/o/r/releases/download/v1.0.0/app.tgz')).toThrow(GithubError)
    expect(() => parseGithubUrl('https://github.com/o/r/pull/42/commits')).toThrow(GithubError)
    expect(() => parseGithubUrl('https://github.com/o/r/issues/5/extra')).toThrow(GithubError)
    expect(() => parseGithubUrl('https://github.com/o/r/commit/abc1234/extra')).toThrow(GithubError)
    expect(() => parseGithubUrl('https://github.com/o/r/releases/latest/extra')).toThrow(GithubError)
    expect(() => normalizeRepoPath('src\\evil.ts')).toThrow(GithubError)
    expect(() => normalizeReleaseTag('v1.0.0\x00bad')).toThrow(GithubError)
    expect(() => normalizeGitRef('main\x07bell', 'ref')).toThrow(GithubError)
    expect(safeSlice('ab😀cd', 3)).toBe('ab')
    expect(safeSlice('ab😀cd', 4)).toBe('ab😀')
  })

  it('supports RFC 8288 Link header params, raw count pagination, and GHE origin inference', () => {
    expect(inferWebOriginFromBaseUrl('https://api.github.com')).toBe('https://github.com')
    expect(inferWebOriginFromBaseUrl('https://ghe.corp.example/api/v3')).toBe('https://ghe.corp.example')
    expect(inferWebOriginFromBaseUrl('https://api.ghe.corp.example')).toBe('https://ghe.corp.example')

    const withTitleParam = mapCommitsData(
      [{ sha: 'abc1234', commit: { message: 'init' } }],
      'o', 'r', 1, 20,
      new Headers({ link: '<https://api.github.com/repos/o/r/commits?page=2>; title="next"; rel="next"' }),
    )
    expect(withTitleParam.hasMore).toBe(true)

    // Filtered malformed item must not prematurely end fallback pagination.
    const rawTenWithBad = [
      ...Array.from({ length: 9 }, (_, i) => ({ id: i + 1, tag_name: 'v' + String(i) })),
      { bad: true },
    ]
    const relFallback = mapReleasesData(rawTenWithBad, 'o', 'r', 1, 10)
    expect(relFallback.items).toHaveLength(9)
    expect(relFallback.hasMore).toBe(true)
  })

  it('covers 403 rate-limit vs forbidden, redirect hints, symlinks/submodules, stream errors, raw 1-5MB fallback, and ETag byte eviction', async () => {
    // 403 primary/secondary rate-limit vs plain forbidden.
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => jsonResponse(
      { message: 'API rate limit exceeded' },
      { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1700000000' } },
    ))
    await expect(new GithubApiProvider().repo({ owner: 'o', repo: 'r' })).rejects.toMatchObject({ code: 'GITHUB_RATE_LIMITED', statusCode: 403 })

    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => jsonResponse(
      { message: 'Secondary rate limit' },
      { status: 403, headers: { 'x-ratelimit-remaining': '4999', 'retry-after': '60' } },
    ))
    await expect(new GithubApiProvider().repo({ owner: 'o', repo: 'r' })).rejects.toMatchObject({ code: 'GITHUB_RATE_LIMITED', statusCode: 403 })

    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => jsonResponse(
      { message: 'Resource not accessible by integration' },
      { status: 403, headers: { 'x-ratelimit-remaining': '4999' } },
    ))
    await expect(new GithubApiProvider().repo({ owner: 'o', repo: 'r' })).rejects.toMatchObject({ code: 'GITHUB_FORBIDDEN', statusCode: 403 })

    // Redirect hints: same-origin HTTPS surfaced; cross-origin & HTTP downgrade withheld.
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => new Response('moved', {
      status: 301,
      headers: { location: 'https://api.github.com/repos/new-org/new-repo?secret=1' },
    }))
    await expect(new GithubApiProvider().repo({ owner: 'o', repo: 'r' })).rejects.toMatchObject({
      code: 'GITHUB_REDIRECT_REFUSED',
      message: expect.stringContaining('same-origin target: /repos/new-org/new-repo'),
    })

    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => new Response('moved', {
      status: 302,
      headers: { location: 'https://evil.example/steal?tok=1' },
    }))
    const crossErr = await new GithubApiProvider().repo({ owner: 'o', repo: 'r' }).catch((e: unknown) => e)
    expect(crossErr).toBeInstanceOf(GithubError)
    if (crossErr instanceof GithubError) {
      expect(crossErr.message).not.toContain('evil.example')
    }

    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => new Response('moved', {
      status: 307,
      headers: { location: 'http://api.github.com/repos/downgrade/repo' },
    }))
    const downgradeErr = await new GithubApiProvider().repo({ owner: 'o', repo: 'r' }).catch((e: unknown) => e)
    expect(downgradeErr).toBeInstanceOf(GithubError)
    if (downgradeErr instanceof GithubError) {
      expect(downgradeErr.message).not.toContain('downgrade')
    }

    // Symlinks, submodules, 1000-result cap, non-base64 rejection, and dir()-on-file guard.
    const sym = mapContentData({ type: 'symlink', path: 'link', size: 12, target: 'docs/README.md' }, 'a', 'b', 'link')
    expect(sym.entryType === 'file' && sym.content).toContain('symlink -> docs/README.md')
    const sub = mapContentData({ type: 'submodule', path: 'vendor/x', size: 0, submodule_git_url: 'https://github.com/x/y.git' }, 'a', 'b', 'vendor/x')
    expect(sub.entryType === 'file' && sub.content).toContain('submodule -> https://github.com/x/y.git')
    expect(mapSearchData({ total_count: 50_000, items: [{ full_name: 'a/b', html_url: 'https://github.com/a/b', owner: { login: 'a' } }] }, 'repositories', 34, 30).hasMore).toBe(false)
    expect(() => mapFileData({ path: 'large.bin', size: 2048, encoding: 'none', content: '' }, 'a', 'b')).toThrow(GithubError)
    expect(() => mapFileData({ path: 'blank.txt', size: 128, encoding: 'base64', content: ' \n\t ' }, 'a', 'b')).toThrow(GithubError)
    expect(mapFileData({ path: 'empty.txt', size: 0, encoding: 'none', content: '' }, 'a', 'b').content).toBe('')

    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => jsonResponse({
      type: 'file', path: 'README.md', size: 2, encoding: 'base64', content: Buffer.from('hi').toString('base64'),
    }))
    await expect(new GithubApiProvider().dir({ owner: 'a', repo: 'b', path: 'README.md' })).rejects.toMatchObject({ code: 'GITHUB_BAD_REQUEST' })

    // Stream read failure and mid-body abort preservation.
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => new Response(new ReadableStream<Uint8Array>({
      pull(controller) { controller.error(Object.assign(new Error('stream dropped'), { code: 'ECONNRESET' })) },
    }), { status: 200 }))
    await expect(new GithubApiProvider().repo({ owner: 'a', repo: 'b' })).rejects.toMatchObject({
      code: 'GITHUB_REQUEST_FAILED',
      message: expect.stringContaining('[ECONNRESET]'),
    })

    const ac = new AbortController()
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => new Response(new ReadableStream<Uint8Array>({
      pull(controller) {
        ac.abort(new DOMException('aborted mid-body', 'AbortError'))
        controller.error(ac.signal.reason)
      },
    }), { status: 200 }))
    await expect(new GithubApiProvider().repo({ owner: 'a', repo: 'b' }, ac.signal)).rejects.toMatchObject({ name: 'AbortError' })

    // 1-5MB raw fallback (encoding: none) + >5MB GITHUB_FILE_TOO_LARGE + non-loopback HTTP raw guard.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const accept = ((init?.headers as Record<string, string>)?.accept) ?? ''
      if (accept === 'application/vnd.github.raw+json') {
        return new Response('alpha\nbeta', { status: 200, headers: { 'content-length': '10' } })
      }
      return jsonResponse({ type: 'file', path: 'big.txt', size: 1_500_000, encoding: 'none', content: '' })
    })
    const rawFallbackRes = await new GithubApiProvider({ baseUrl: 'https://ghe.corp.example/api/v3' }).file({ owner: 'o', repo: 'r', path: 'big.txt', ref: 'feat/raw' })
    expect(rawFallbackRes.entryType).toBe('file')
    if (rawFallbackRes.entryType === 'file') {
      expect(rawFallbackRes.content).toBe('alpha\nbeta')
      expect(rawFallbackRes.htmlUrl).toBe('https://ghe.corp.example/o/r/blob/feat/raw/big.txt')
    }
    await expect(new GithubApiProvider({ baseUrl: 'http://proxy.example.com', token: 'ghp_secret' }).file({ owner: 'o', repo: 'r', path: 'big.txt' })).rejects.toMatchObject({
      code: 'GITHUB_BAD_REQUEST',
    })

    vi.restoreAllMocks()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const accept = ((init?.headers as Record<string, string>)?.accept) ?? ''
      if (accept === 'application/vnd.github.raw+json') {
        return new Response('x', { status: 200, headers: { 'content-length': String(GITHUB_RAW_FILE_MAX_BYTES + 1) } })
      }
      return jsonResponse({ message: 'too large', errors: [{ code: 'too_large' }] }, { status: 403 })
    })
    await expect(new GithubApiProvider().file({ owner: 'o', repo: 'r', path: 'over5mb.txt' })).rejects.toMatchObject({ code: 'GITHUB_FILE_TOO_LARGE' })

    // ETag byte-budget eviction (etagCacheMaxBytes = 120).
    vi.restoreAllMocks()
    const seenInm: Array<string | undefined> = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      seenInm.push((init?.headers as Record<string, string>)['if-none-match'])
      const tag = String(input).slice(-2)
      return jsonResponse({ full_name: 'o/' + tag, description: '012345678901234567890123456789' }, { headers: { etag: '"b-' + tag + '"' } })
    })
    const byteBounded = new GithubApiProvider({ etagCacheMaxEntries: 10, etagCacheMaxBytes: 120 })
    await byteBounded.repo({ owner: 'o', repo: 'b1' })
    await byteBounded.repo({ owner: 'o', repo: 'b2' }) // evicts b1 because 2 entries > 120 bytes
    await byteBounded.repo({ owner: 'o', repo: 'b1' }) // must miss cache
    expect(seenInm).toEqual([undefined, undefined, undefined])

    // Release formatter edge cases (draft, untitled, invalid date, >30 assets).
    const draft = mapReleaseData({ id: 77, tag_name: '', name: 'Draft 1', draft: true, created_at: '2026-12-12T10:00:00Z', published_at: null })
    expect(formatReleaseOutput(draft)).toContain('Release Draft 1\n')
    expect(formatReleasesOutput({ owner: 'o', repo: 'r', page: 1, perPage: 10, hasMore: false, items: [draft] })).toContain('Draft 1 (draft')
    const manyAssets = mapReleaseData({
      id: 78, tag_name: '', name: '', created_at: 'not-a-date', published_at: '',
      assets: Array.from({ length: 32 }, (_, idx) => ({ name: 'a-' + String(idx), size: 10, download_count: 1, browser_download_url: 'https://e/' + String(idx) })),
    })
    expect(formatReleaseOutput(manyAssets)).toContain('... and 2 more asset(s).')
    expect(formatCommitsOutput(mapCommitsData([], 'o', 'r', 1, 20))).toContain('No commits found')
    expect(formatPrOutput(mapPrData({ number: 1, title: 'T', state: 'open', user: { login: 'u' }, base: { ref: 'main', sha: '1111111' }, head: { ref: 'dev', sha: '2222222' } }))).toContain('Pull request #1: T')
    expect(formatRepoOutput(mapRepoData({ full_name: 'a/b' }))).toContain('Repository: a/b')
  })

  it('covers core hardening regressions (reset overflow, tokenResolver timeout, bare IPv6, trailing ?/#, search parens, strict budgets, slash path, Link rel, search validation, pull_request null, PR branch bidi)', async () => {
    // 1) Huge x-ratelimit-reset must not throw RangeError.
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => jsonResponse(
      { message: 'API rate limit exceeded' },
      { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '99999999999999999' } },
    ))
    await expect(new GithubApiProvider().repo({ owner: 'o', repo: 'r' })).rejects.toMatchObject({
      code: 'GITHUB_RATE_LIMITED',
      statusCode: 403,
    })

    // 2) Hanging tokenResolver is aborted by requestTimeoutMs -> GITHUB_REQUEST_FAILED (and caller abort preserves AbortError).
    const hangingProvider = new GithubApiProvider({
      requestTimeoutMs: 40,
      tokenResolver: (sig) => new Promise((_resolve, reject) => {
        sig?.addEventListener('abort', () => reject(sig.reason), { once: true })
      }),
    })
    await expect(hangingProvider.repo({ owner: 'o', repo: 'r' })).rejects.toMatchObject({
      code: 'GITHUB_REQUEST_FAILED',
    })
    const silentHangingProvider = new GithubApiProvider({
      requestTimeoutMs: 40,
      tokenResolver: () => new Promise(() => {}),
    })
    await expect(silentHangingProvider.repo({ owner: 'o', repo: 'r' })).rejects.toMatchObject({
      code: 'GITHUB_REQUEST_FAILED',
    })
    const callerAc = new AbortController()
    callerAc.abort(new DOMException('caller cancelled', 'AbortError'))
    await expect(hangingProvider.repo({ owner: 'o', repo: 'r' }, callerAc.signal)).rejects.toMatchObject({
      name: 'AbortError',
    })

    // 3) Full 8-group bare IPv6 passes assertValidAllowedUrlHost while host:port and malformed colons still fail.
    expect(assertValidAllowedUrlHost('2001:0db8:85a3:0000:0000:8a2e:0370:7334')).toBe('2001:db8:85a3::8a2e:370:7334')
    expect(() => assertValidAllowedUrlHost('ghe.example.com:8443')).toThrow(GithubError)
    expect(() => assertValidAllowedUrlHost('not:valid:ipv6')).toThrow(GithubError)

    // 4) Trailing empty '?' and '#' on baseUrl are rejected.
    expect(() => assertValidBaseUrl('https://api.github.com?')).toThrow(GithubError)
    expect(() => assertValidBaseUrl('https://api.github.com#')).toThrow(GithubError)

    // 5) formatSearchOutput escapes both '(' and ')' in URLs such as Next.js route groups.
    const nextSearch = formatSearchOutput({
      kind: 'code',
      totalCount: 1,
      page: 1,
      perPage: 10,
      hasMore: false,
      items: [{
        kind: 'code',
        htmlUrl: 'https://github.com/o/r/blob/main/app/(auth)/page.tsx',
        title: 'o/r:app/(auth)/page.tsx',
        description: 'export default function Page() {}',
        author: 'o',
        state: '',
        stars: 0,
        comments: 0,
        createdAt: '',
      }],
    })
    expect(nextSearch).toContain('(https://github.com/o/r/blob/main/app/%28auth%29/page.tsx)')

    // 6) Strict <= budget across formatIssueOutput, formatPrFilesOutput, formatCommitDetailOutput, formatCompareOutput, formatTreeOutput, formatReleasesOutput.
    const strictIssue = formatIssueOutput(mapIssueData({
      number: 99,
      title: 'Long fenced code',
      body: '~~~~~~ts\n' + 'z'.repeat(1200) + '\n~~~~~~',
    }), 512)
    expect(strictIssue.length).toBeLessThanOrEqual(512)
    expect((strictIssue.match(/~~~~~~/g) ?? []).length % 2).toBe(0)

    const longTickPatch = '``````md\n' + '+line\n'.repeat(200) + '``````'
    const strictPrFiles = formatPrFilesOutput(mapPrFilesData([
      { filename: 'src/' + 'very-long-segment/'.repeat(16) + 'index.ts', status: 'modified', additions: 200, deletions: 0, changes: 200, patch: longTickPatch },
      { filename: 'src/second.ts', status: 'modified', additions: 5, deletions: 1, changes: 6, patch: '+ok' },
    ], 'o', 'r', 12, 1, 20, new Headers({ link: '<https://api.github.com/repos/o/r/pulls/12/files?page=2>; rel="next"' })), 512)
    expect(strictPrFiles.length).toBeLessThanOrEqual(512)

    const strictCommit = formatCommitDetailOutput(mapCommitDetailData({
      sha: 'abcdef1234567890',
      html_url: 'https://github.com/o/r/commit/abcdef1234567890',
      commit: { message: 'M'.repeat(400) },
      files: [{ filename: 'src/' + 'nested/'.repeat(20) + 'a.ts', status: 'modified', additions: 100, deletions: 0, changes: 100, patch: longTickPatch }],
    }), 512)
    expect(strictCommit.length).toBeLessThanOrEqual(512)

    const strictCompare = formatCompareOutput(mapCompareData({
      status: 'ahead',
      ahead_by: 3,
      total_commits: 3,
      commits: [{ sha: '1111111', commit: { message: 'c'.repeat(100) } }],
      files: [{ filename: 'src/' + 'nested/'.repeat(20) + 'b.ts', status: 'modified', additions: 100, deletions: 0, changes: 100, patch: longTickPatch }],
    }, 'o', 'r', 'v1', 'v2'), 512)
    expect(strictCompare.length).toBeLessThanOrEqual(512)

    const strictTree = formatTreeOutput(mapTreeData({
      sha: 't1',
      truncated: true,
      tree: Array.from({ length: 50 }, (_, i) => ({
        path: 'packages/module-' + String(i) + '/src/very-long-component-name-' + String(i) + '.ts',
        type: 'blob',
        size: 512,
        sha: 's' + String(i),
      })),
    }, 'o', 'r', 'main'), 512)
    expect(strictTree.length).toBeLessThanOrEqual(512)

    const strictReleases = formatReleasesOutput(mapReleasesData([
      {
        id: 1, tag_name: 'v2.0.0', name: 'Release ' + 'X'.repeat(120), body: 'Notes '.repeat(80),
        draft: false, prerelease: false, author: { login: 'alice' },
        html_url: 'https://github.com/o/r/releases/tag/v2.0.0',
        created_at: '2026-12-20T00:00:00Z', published_at: '2026-12-20T01:00:00Z', assets: [],
      },
      {
        id: 2, tag_name: 'v1.0.0', name: 'Release 1', body: 'More notes',
        draft: false, prerelease: false, author: { login: 'bob' },
        html_url: 'https://github.com/o/r/releases/tag/v1.0.0',
        created_at: '2026-11-20T00:00:00Z', published_at: '2026-11-20T01:00:00Z', assets: [],
      },
    ], 'o', 'r', 1, 10, new Headers({ link: '<https://api.github.com/repos/o/r/releases?page=2>; rel="next"' })), 512)
    expect(strictReleases.length).toBeLessThanOrEqual(512)

    // 7) Slash-only path '/' must not filter out all diff/tree items or produce empty commit path.
    const slashDiff = mapDiffFiles([{ filename: 'src/a.ts', status: 'modified', additions: 1, deletions: 0, changes: 1 }], '/')
    expect(slashDiff).toHaveLength(1)
    const slashTree = mapTreeData({ sha: 's', tree: [{ path: 'src/a.ts', type: 'blob', size: 10, sha: 'b' }] }, 'o', 'r', 'main', '/')
    expect(slashTree.entries).toHaveLength(1)
    expect(slashTree.htmlUrl).toBe('https://github.com/o/r/tree/main')

    vi.restoreAllMocks()
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => jsonResponse([
      { sha: 'abc1234', commit: { message: 'init', author: { name: 'a', date: '2026-12-20T00:00:00Z' } } },
    ], { headers: { 'x-github-request-id': 'req-slash' } }))
    const slashCommits = await new GithubApiProvider().commits({ owner: 'o', repo: 'r', path: '/', page: 1, perPage: 20 })
    expect(slashCommits.path).toBeUndefined()
    expect(formatCommitsOutput(slashCommits)).not.toContain('[path ]')

    // 8) RFC 8288 Link rel="next-page" must NOT false-positive as next.
    const fakeNext = mapCommitsData(
      [{ sha: 'abc1234', commit: { message: 'init' } }],
      'o', 'r', 1, 20,
      new Headers({ link: '<https://api.github.com/repos/o/r/commits?page=2>; rel="next-page"' }),
    )
    expect(fakeNext.hasMore).toBe(false)
    const multiRelNext = mapCommitsData(
      [{ sha: 'abc1234', commit: { message: 'init' } }],
      'o', 'r', 1, 20,
      new Headers({ link: '<https://api.github.com/repos/o/r/commits?page=2>; rel="prev next"' }),
    )
    expect(multiRelNext.hasMore).toBe(true)

    // 9) provider.search validates query/page/perPage before issuing HTTP requests.
    vi.restoreAllMocks()
    const searchFetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ total_count: 0, items: [] }))
    const p = new GithubApiProvider()
    await expect(p.search({ query: '   ', kind: 'repositories', page: 1, perPage: 10 })).rejects.toMatchObject({ code: 'GITHUB_BAD_REQUEST' })
    await expect(p.search({ query: 'ts', kind: 'repositories', page: 0, perPage: 10 })).rejects.toMatchObject({ code: 'GITHUB_BAD_REQUEST' })
    await expect(p.search({ query: 'ts', kind: 'repositories', page: 1, perPage: 0 })).rejects.toMatchObject({ code: 'GITHUB_BAD_REQUEST' })
    await expect(p.search({ query: 'ts', kind: 'repositories', page: 1, perPage: 101 })).rejects.toMatchObject({ code: 'GITHUB_BAD_REQUEST' })
    expect(searchFetchSpy).not.toHaveBeenCalled()

    // 10) mapIssueData pull_request: null -> false; formatPrOutput sanitizes headRef/baseRef Bidi/zero-width chars.
    expect(mapIssueData({ number: 2, pull_request: null }).pullRequest).toBe(false)
    const sanitizedPr = formatPrOutput(mapPrData({
      number: 5,
      title: 'Fix',
      state: 'open',
      user: { login: 'u' },
      head: { ref: 'feat/\u202Espoof\u200B', sha: '1111111' },
      base: { ref: 'main\u202E\uFEFF', sha: '2222222' },
    }))
    expect(sanitizedPr).toContain('Branches: feat/spoof (1111111) -> main (2222222)')
    expect(sanitizedPr).not.toMatch(/[\u202E\u200B\uFEFF]/)
  })

  it('derives default tool timeoutMs above requestTimeoutMs without Schemastery override race', async () => {
    // Config schema must leave timeoutMs undefined when omitted so apply() can track requestTimeoutMs.
    expect(plugin.Config({}).timeoutMs).toBeUndefined()
    expect(plugin.Config({ requestTimeoutMs: 60_000 }).timeoutMs).toBeUndefined()
    expect(plugin.Config({ timeoutMs: 45_000 }).timeoutMs).toBe(45_000)

    const ctxDefault = await createTestContext()
    await ctxDefault.plugin(plugin, {}).await()
    for (const tool of ctxDefault.tools.getAll()) {
      expect(tool.timeoutMs).toBe(plugin.DEFAULT_GITHUB_TOOL_TIMEOUT_MS)
      expect(tool.timeoutMs).toBeGreaterThan(plugin.GITHUB_DEFAULT_REQUEST_TIMEOUT_MS)
    }

    const ctxExtended = await createTestContext()
    await ctxExtended.plugin(plugin, { requestTimeoutMs: 60_000 }).await()
    for (const tool of ctxExtended.tools.getAll()) {
      expect(tool.timeoutMs).toBe(62_000)
    }

    const ctxExplicit = await createTestContext()
    await ctxExplicit.plugin(plugin, { requestTimeoutMs: 60_000, timeoutMs: 15_000 }).await()
    for (const tool of ctxExplicit.tools.getAll()) {
      expect(tool.timeoutMs).toBe(15_000)
    }

    // Internal requestTimeoutMs fires deterministically before tool timeoutMs -> structured GITHUB_REQUEST_FAILED.
    vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => new Promise((_resolve, reject) => {
      const sig = init?.signal as AbortSignal | undefined
      sig?.addEventListener('abort', () => reject(sig.reason), { once: true })
    }))
    const ctxTimeout = await createTestContext()
    await ctxTimeout.plugin(plugin, { requestTimeoutMs: 40 }).await()
    const res = await ctxTimeout.tools.execute({
      signal: new AbortController().signal,
      calls: [{ type: 'tool-call', id: 'to-1' as never, name: 'github_repo', arguments: JSON.stringify({ kind: 'repo', owner: 'o', repo: 'r' }) }],
    })
    expect(res.results[0]?.result.isError).toBe(true)
    expect(res.results[0]?.result.error?.info).toMatchObject({ code: 'GITHUB_REQUEST_FAILED' })
  })

  it('enforces strict <= 512 character budgets on comments, review comments, commits, and dir formatters', () => {
    const longOwner = 'organization-name-very-long-example'
    const longRepo = 'repository-name-with-many-segments-example'

    const issueComments = formatIssueCommentsOutput(mapIssueCommentsData([
      {
        id: 1,
        user: { login: 'alice-long-handle' },
        body: '```ts\n' + 'const line = "hello world";\n'.repeat(40) + '```',
        html_url: 'https://github.com/' + longOwner + '/' + longRepo + '/issues/42#issuecomment-1',
        created_at: '2026-12-20T00:00:00Z',
        updated_at: '2026-12-20T00:00:00Z',
      },
      {
        id: 2,
        user: { login: 'bob' },
        body: 'second comment',
        html_url: 'https://github.com/' + longOwner + '/' + longRepo + '/issues/42#issuecomment-2',
        created_at: '2026-12-21T00:00:00Z',
        updated_at: '2026-12-21T00:00:00Z',
      },
    ], longOwner, longRepo, 42, 1, 20, new Headers({ link: '<https://api.github.com/next?page=2>; rel="next"' })), 512)
    expect(issueComments.length).toBeLessThanOrEqual(512)
    expect(issueComments).toContain('pass page: 2 to continue.')
    expect((issueComments.match(/```/g) ?? []).length % 2).toBe(0)

    const prReviewComments = formatPrReviewCommentsOutput(mapPrReviewCommentsData([
      {
        id: 10,
        user: { login: 'reviewer-name' },
        body: 'Please refactor this block:\n```ts\n' + 'x = 1;\n'.repeat(50) + '```',
        path: 'packages/core/src/very/deep/nested/module/index.ts',
        line: 88,
        commit_id: 'abcdef1',
        diff_hunk: '@@ -1,5 +1,5 @@\n' + '+const a = 1;\n'.repeat(10),
        html_url: 'https://github.com/' + longOwner + '/' + longRepo + '/pull/99#discussion_r10',
        created_at: '2026-12-20T00:00:00Z',
        updated_at: '2026-12-20T00:00:00Z',
      },
      {
        id: 11,
        user: { login: 'reviewer-2' },
        body: 'follow-up',
        path: 'src/b.ts',
        line: 12,
        commit_id: 'abcdef1',
        diff_hunk: '',
        html_url: 'https://github.com/' + longOwner + '/' + longRepo + '/pull/99#discussion_r11',
        created_at: '2026-12-20T00:00:00Z',
        updated_at: '2026-12-20T00:00:00Z',
      },
    ], longOwner, longRepo, 99, 1, 20, new Headers({ link: '<https://api.github.com/next?page=2>; rel="next"' })), 512)
    expect(prReviewComments.length).toBeLessThanOrEqual(512)
    expect(prReviewComments).toContain('pass page: 2 to continue.')

    // Standard-length repo ensures truncation actually slices inside the fenced diff/body block and closes fences cleanly.
    const fencedReviewComments = formatPrReviewCommentsOutput(mapPrReviewCommentsData([
      {
        id: 12,
        user: { login: 'dev' },
        body: 'Check:\n```ts\n' + 'const v = 1;\n'.repeat(40) + '```',
        path: 'src/a.ts',
        line: 5,
        commit_id: 'abcdef1',
        diff_hunk: '@@ -1,2 +1,2 @@\n+const v = 1;',
        html_url: 'https://github.com/o/r/pull/9#discussion_r12',
        created_at: '2026-12-20T00:00:00Z',
        updated_at: '2026-12-20T00:00:00Z',
      },
    ], 'o', 'r', 9, 1, 20, new Headers({ link: '<https://api.github.com/next?page=2>; rel="next"' })), 512)
    expect(fencedReviewComments.length).toBeLessThanOrEqual(512)
    expect(fencedReviewComments).toContain('```')
    expect((fencedReviewComments.match(/```/g) ?? []).length % 2).toBe(0)

    // formatCommitDetailOutput closes unclosed Markdown code fences inside truncated commit messages so later diffs stay intact.
    const fencedCommitDetail = formatCommitDetailOutput(mapCommitDetailData({
      sha: 'abcdef1234567890',
      html_url: 'https://github.com/o/r/commit/abcdef1234567890',
      commit: { message: 'squash merge\n\n```ts\n' + 'const x = 1;\n'.repeat(30) + '```' },
      files: [{ filename: 'src/a.ts', status: 'modified', additions: 1, deletions: 0, changes: 1, patch: '@@ -1 +1 @@\n+ok' }],
    }), 512)
    expect(fencedCommitDetail.length).toBeLessThanOrEqual(512)
    expect((fencedCommitDetail.match(/```/g) ?? []).length % 2).toBe(0)

    // Empty-page branches of formatPrFilesOutput and formatReleasesOutput also respect <= 512 budget.
    const extremeOwner = 'o'.repeat(260)
    const extremeRepo = 'r'.repeat(260)
    expect(formatPrFilesOutput(mapPrFilesData([], extremeOwner, extremeRepo, 1, 1, 20), 512).length).toBeLessThanOrEqual(512)
    expect(formatReleasesOutput(mapReleasesData([], extremeOwner, extremeRepo, 1, 10), 512).length).toBeLessThanOrEqual(512)

    const commitsOut = formatCommitsOutput(mapCommitsData([
      {
        sha: 'abcdef1234567890abcdef1234567890abcdef12',
        commit: { message: 'feat: ' + 'very long commit subject '.repeat(10), author: { name: 'developer-name', date: '2026-12-20T12:00:00Z' } },
        html_url: 'https://github.com/' + longOwner + '/' + longRepo + '/commit/abcdef1234567890abcdef1234567890abcdef12',
      },
      {
        sha: '1234567890abcdef1234567890abcdef12345678',
        commit: { message: 'fix: second', author: { name: 'dev2', date: '2026-12-19T12:00:00Z' } },
        html_url: 'https://github.com/' + longOwner + '/' + longRepo + '/commit/1234567890abcdef1234567890abcdef12345678',
      },
    ], longOwner, longRepo, 1, 20, new Headers({ link: '<https://api.github.com/next?page=2>; rel="next"' }), 'feature/long-branch-name', 'packages/deeply/nested/subsystem/file.ts'), 512)
    expect(commitsOut.length).toBeLessThanOrEqual(512)
    expect(commitsOut).toContain('pass page: 2 to continue.')

    const dirOut = formatDirOutput({
      path: 'packages/deep/directory/name',
      htmlUrl: 'https://github.com/' + longOwner + '/' + longRepo + '/tree/main/packages/deep/directory/name',
      entries: Array.from({ length: 20 }, (_, i) => ({
        name: 'very-long-entry-name-segment-' + String(i) + '.ts',
        path: 'packages/deep/directory/name/very-long-entry-name-segment-' + String(i) + '.ts',
        type: 'file',
        size: 1024,
        htmlUrl: 'https://github.com/o/r/blob/main/f' + String(i),
      })),
    }, 512)
    expect(dirOut.length).toBeLessThanOrEqual(512)
    expect(dirOut).toContain('entries omitted due to character limit')
  })

  it('preserves authoritative size on raw binary fallbacks, avoids misleading 0 bytes, and scans small chunks linearly', async () => {
    // 1) 403 too_large chunked binary (no Content-Length) -> size 0, rendered without misleading "0 bytes".
    let cancelled = false
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const accept = ((init?.headers as Record<string, string>)?.accept) ?? ''
      if (accept === 'application/vnd.github.raw+json') {
        let step = 0
        const chunks = [
          new Uint8Array([0x89, 0x50]),
          new Uint8Array([0x4e, 0x47]),
          new Uint8Array([0x0d, 0x0a]),
          new Uint8Array([0x1a, 0x0a, 0x00, 0x01]),
          new Uint8Array(4096),
        ]
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (step < chunks.length) {
              controller.enqueue(chunks[step++]!)
            } else {
              controller.close()
            }
          },
          cancel() { cancelled = true },
        })
        return new Response(stream, { status: 200 })
      }
      return jsonResponse({ message: 'too large', errors: [{ code: 'too_large' }] }, { status: 403 })
    })
    const chunkedBin = await new GithubApiProvider().file({ owner: 'o', repo: 'r', path: 'big.png' })
    expect(chunkedBin.entryType).toBe('file')
    if (chunkedBin.entryType === 'file') {
      expect(chunkedBin.isBinary).toBe(true)
      expect(chunkedBin.size).toBe(0)
      const rendered = formatFileOutput(githubFileOutput(chunkedBin, 1000))
      expect(rendered).toContain('File big.png (binary file — content omitted)')
      expect(rendered).not.toContain('0 bytes')
    }
    expect(cancelled).toBe(true)

    // 2) 403 too_large with Content-Encoding: gzip must ignore compressed Content-Length as reportedSize.
    vi.restoreAllMocks()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const accept = ((init?.headers as Record<string, string>)?.accept) ?? ''
      if (accept === 'application/vnd.github.raw+json') {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01]))
            controller.close()
          },
        })
        return new Response(stream, { status: 200, headers: { 'content-encoding': 'gzip', 'content-length': '4096' } })
      }
      return jsonResponse({ message: 'too large', errors: [{ code: 'too_large' }] }, { status: 403 })
    })
    const gzipBin = await new GithubApiProvider().file({ owner: 'o', repo: 'r', path: 'archive.zip' })
    expect(gzipBin.entryType).toBe('file')
    if (gzipBin.entryType === 'file') {
      expect(gzipBin.isBinary).toBe(true)
      expect(gzipBin.size).toBe(0)
    }

    // 3) 200 without inline base64 must keep authoritative record.size rather than overwriting with Content-Length.
    vi.restoreAllMocks()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const accept = ((init?.headers as Record<string, string>)?.accept) ?? ''
      if (accept === 'application/vnd.github.raw+json') {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00]))
            controller.close()
          },
        })
        return new Response(stream, { status: 200, headers: { 'content-length': '900000' } })
      }
      return jsonResponse({ type: 'file', path: 'asset.bin', size: 2_500_000, encoding: 'none', content: '', html_url: 'https://github.com/o/r/blob/main/asset.bin' })
    })
    const metaBin = await new GithubApiProvider().file({ owner: 'o', repo: 'r', path: 'asset.bin' })
    expect(metaBin.entryType).toBe('file')
    if (metaBin.entryType === 'file') {
      expect(metaBin.isBinary).toBe(true)
      expect(metaBin.size).toBe(2_500_000)
      expect(formatFileOutput(githubFileOutput(metaBin, 1000))).toContain('(2500000 bytes, binary file — content omitted)')
    }
  })

  it('invalidates ETag cache entries on 3xx, 401, 403, 404, and 410 responses', async () => {
    for (const status of [301, 401, 403, 404, 410] as const) {
      vi.restoreAllMocks()
      const seenInm: Array<string | undefined> = []
      let step = 0
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
        seenInm.push((init?.headers as Record<string, string>)['if-none-match'])
        step++
        if (step === 1) {
          return jsonResponse({ full_name: 'o/r' }, { headers: { etag: '"e-v1"' } })
        }
        if (step === 2) {
          if (status === 301) {
            return new Response(null, { status: 301, headers: { location: 'https://api.github.com/repos/o/renamed' } })
          }
          return jsonResponse({ message: 'denied or gone' }, { status })
        }
        return jsonResponse({ full_name: 'o/r' }, { headers: { etag: '"e-v2"' } })
      })
      const provider = new GithubApiProvider()
      await provider.repo({ owner: 'o', repo: 'r' })
      await expect(provider.repo({ owner: 'o', repo: 'r' })).rejects.toBeInstanceOf(GithubError)
      await provider.repo({ owner: 'o', repo: 'r' })
      expect(seenInm).toEqual([undefined, '"e-v1"', undefined])
    }

    // 403 rate-limit (GITHUB_RATE_LIMITED) must preserve cached ETag just like 429 so recovery hits 304.
    vi.restoreAllMocks()
    const rateInm: Array<string | undefined> = []
    let rateStep = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      rateInm.push((init?.headers as Record<string, string>)['if-none-match'])
      rateStep++
      if (rateStep === 1) return jsonResponse({ full_name: 'o/r' }, { headers: { etag: '"e-rl"' } })
      if (rateStep === 2) {
        return jsonResponse(
          { message: 'API rate limit exceeded' },
          { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1900000000' } },
        )
      }
      return new Response(null, { status: 304 })
    })
    const rlProvider = new GithubApiProvider()
    await rlProvider.repo({ owner: 'o', repo: 'r' })
    await expect(rlProvider.repo({ owner: 'o', repo: 'r' })).rejects.toMatchObject({ code: 'GITHUB_RATE_LIMITED', statusCode: 403 })
    await rlProvider.repo({ owner: 'o', repo: 'r' })
    expect(rateInm).toEqual([undefined, '"e-rl"', '"e-rl"'])
  })

  it('skips submodule entries when sampling directory origin and handles URL override, safe integers, origin inference, and token sources', async () => {
    // Submodule pointing to external host must not poison GHE directory origin.
    const dir = mapContentData([
      { name: 'ext-sub', path: 'ext-sub', type: 'submodule', size: 0, html_url: 'https://github.com/external/sub/tree/abc' },
      { name: 'index.ts', path: 'index.ts', type: 'file', size: 42, html_url: 'https://ghe.example.com/o/r/blob/main/index.ts' },
      { name: 'missing-url.ts', path: 'missing-url.ts', type: 'file', size: 10 },
    ], 'o', 'r', '', 'main', 'https://ghe.example.com')
    expect(dir.entryType).toBe('dir')
    if (dir.entryType === 'dir') {
      expect(dir.htmlUrl).toBe('https://ghe.example.com/o/r/tree/main')
      expect(dir.entries[2]?.htmlUrl).toBe('https://ghe.example.com/o/r/blob/main/missing-url.ts')
    }

    // URL override cleanup for file path/ref change, slash-branch dir/tree/commits ref override, and repo switch.
    const fileOverride = parseRepoArgs({ url: 'https://github.com/o/r/blob/main/a.ts#L10-L25', path: 'b.ts' })
    expect(fileOverride).toEqual({ kind: 'file', owner: 'o', repo: 'r', ref: 'main', path: 'b.ts' })
    const fileSamePath = parseRepoArgs({ url: 'https://github.com/o/r/blob/main/a.ts#L10-L25', path: 'a.ts' })
    expect(fileSamePath).toMatchObject({ startLine: 10, endLine: 25 })
    const fileBranchSwitch = parseRepoArgs({ url: 'https://github.com/o/r/blob/main/a.ts#L10-L25', ref: 'v2' })
    expect(fileBranchSwitch).toEqual({ kind: 'file', owner: 'o', repo: 'r', ref: 'v2', path: 'a.ts' })

    const dirSlashRef = parseRepoArgs({ url: 'https://github.com/o/r/tree/feat/cache', ref: 'feat/cache' })
    expect(dirSlashRef).toEqual({ kind: 'dir', owner: 'o', repo: 'r', ref: 'feat/cache', path: '' })
    const treeSlashRef = parseRepoArgs({ url: 'https://github.com/o/r/tree/feat/cache', kind: 'tree', ref: 'feat/cache' })
    expect(treeSlashRef).toEqual({ kind: 'tree', owner: 'o', repo: 'r', ref: 'feat/cache' })
    const repoSwitch = parseRepoArgs({ url: 'https://github.com/a/b/tree/v1/src', owner: 'c', repo: 'd' })
    expect(repoSwitch).toEqual({ kind: 'dir', owner: 'c', repo: 'd', path: '' })
    const releaseRepoSwitch = parseRepoArgs({ url: 'https://github.com/a/b/releases/tag/v1.0.0', owner: 'c', repo: 'd' })
    expect(releaseRepoSwitch).toEqual({ kind: 'release', owner: 'c', repo: 'd' })

    const commitsSlashRef = parseGitArgs({ url: 'https://github.com/o/r/commits/feat/cache', ref: 'feat/cache' })
    expect(commitsSlashRef).toEqual({ kind: 'commits', owner: 'o', repo: 'r', ref: 'feat/cache', page: 1, perPage: 20 })
    const commitsExplicitPath = parseGitArgs({ url: 'https://github.com/o/r/commits/feat/cache', ref: 'feat/cache', path: 'src' })
    expect(commitsExplicitPath).toMatchObject({ ref: 'feat/cache', path: 'src' })

    // Unsafe integers (e.g. 1e25) must be rejected across all numeric inputs.
    expect(() => parseSearchArgs({ query: 'ts', page: 1e25 }, 30)).toThrow(GithubError)
    expect(() => parseRepoArgs({ kind: 'file', owner: 'o', repo: 'r', path: 'a.ts', startLine: 1e25 })).toThrow(GithubError)
    expect(() => parseIssuePrArgs({ kind: 'issue', owner: 'o', repo: 'r', number: 1e25 })).toThrow(GithubError)
    expect(() => parseGitArgs({ kind: 'commits', owner: 'o', repo: 'r', page: 1e25 })).toThrow(GithubError)
    await expect(new GithubApiProvider().issue({ owner: 'o', repo: 'r', number: 1e25 })).rejects.toMatchObject({ code: 'GITHUB_BAD_REQUEST' })

    // parseGithubUrl disallowed host message lists configured allowedUrlHosts and hints configuration.
    expect(() => parseGithubUrl('https://evil.example/o/r', { allowedHosts: ['ghe.example.com'] })).toThrow(/ghe\.example\.com.*allowedUrlHosts/)

    // inferWebOriginFromBaseUrl must not strip api. from two-label hosts like api.local.
    expect(inferWebOriginFromBaseUrl('https://api.local')).toBe('https://api.local')
    expect(inferWebOriginFromBaseUrl('https://api.ghe.example.com:8443')).toBe('https://ghe.example.com:8443')

    // Valid & invalid env / ctx.credentials tokens work without ctx.credentials mounted and surface real source names.
    const envKey = 'DSH_GITHUB_TEST_BAD_TOK'
    const prevEnv = process.env[envKey]
    try {
      const seenAuths: Array<string | undefined> = []
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
        seenAuths.push((init?.headers as Record<string, string>).authorization)
        return jsonResponse({ full_name: 'o/r', html_url: 'https://github.com/o/r' })
      })

      // Regression: process.env token must work on a Cordis Context that has NOT mounted ctx.credentials.
      process.env[envKey] = 'ghp_valid_env_without_creds'
      const ctxEnvValid = await createTestContext()
      await ctxEnvValid.plugin(plugin, { tokenEnv: envKey }).await()
      const validRes = await ctxEnvValid.tools.execute({
        signal: new AbortController().signal,
        calls: [{ type: 'tool-call', id: 'tok-env-ok' as never, name: 'github_repo', arguments: JSON.stringify({ kind: 'repo', owner: 'o', repo: 'r' }) }],
      })
      expect(validRes.results[0]?.result.isError).toBe(false)
      expect(seenAuths).toEqual(['Bearer ghp_valid_env_without_creds'])

      fetchSpy.mockClear()
      process.env[envKey] = 'ghp_invalid token'
      const ctxEnv = await createTestContext()
      await ctxEnv.plugin(plugin, { tokenEnv: envKey }).await()
      const envRes = await ctxEnv.tools.execute({
        signal: new AbortController().signal,
        calls: [{ type: 'tool-call', id: 'tok-env' as never, name: 'github_repo', arguments: JSON.stringify({ kind: 'repo', owner: 'o', repo: 'r' }) }],
      })
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(envRes.results[0]?.result.isError).toBe(true)
      expect(envRes.results[0]?.result.error?.message).toContain('environment variable ' + envKey)
      expect(envRes.results[0]?.result.error?.message).not.toContain('tokenResolver')

      const ctxCred = await createTestContext()
      ctxCred.provide('credentials' as never)
      ctxCred.set('credentials' as never, {
        resolve: async (ref: string) => (ref === envKey ? { value: 'ghp_bad\ntoken' } : undefined),
      } as never)
      await ctxCred.plugin(plugin, { tokenEnv: envKey }).await()
      const credRes = await ctxCred.tools.execute({
        signal: new AbortController().signal,
        calls: [{ type: 'tool-call', id: 'tok-cred' as never, name: 'github_repo', arguments: JSON.stringify({ kind: 'repo', owner: 'o', repo: 'r' }) }],
      })
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(credRes.results[0]?.result.isError).toBe(true)
      expect(credRes.results[0]?.result.error?.message).toContain('ctx.credentials(' + envKey + ')')
      expect(credRes.results[0]?.result.error?.message).not.toContain('tokenResolver')
    } finally {
      if (prevEnv === undefined) delete process.env[envKey]
      else process.env[envKey] = prevEnv
    }
  })

  it('covers presentCall titles, rethrowGithubToolError fallback, shared two-hop file deadline, and POSIX tokenFile guards', async () => {
    // 1) presentCall includes key locators across github_repo / github_issue_pr / github_git.
    const ctx = await createTestContext()
    await ctx.plugin(plugin, {}).await()
    const byName = new Map(ctx.tools.getAll().map(t => [t.name, t]))
    expect(byName.get('github_repo')?.presentCall?.({ kind: 'file', owner: 'o', repo: 'r', path: 'src/index.ts' } as never)?.title).toBe('file o/r:src/index.ts')
    expect(byName.get('github_repo')?.presentCall?.({ kind: 'release', owner: 'o', repo: 'r', tag: 'v0.4.0' } as never)?.title).toBe('release o/r@v0.4.0')
    expect(byName.get('github_issue_pr')?.presentCall?.({ kind: 'pr', owner: 'o', repo: 'r', number: 42 } as never)?.title).toBe('pr o/r#42')
    expect(byName.get('github_git')?.presentCall?.({ kind: 'compare', owner: 'o', repo: 'r', base: 'v1', head: 'v2' } as never)?.title).toBe('compare o/r v1...v2')
    expect(byName.get('github_git')?.presentCall?.({ kind: 'commit', owner: 'o', repo: 'r', ref: 'abc1234' } as never)?.title).toBe('commit o/r@abc1234')

    // 2) rethrowGithubToolError falls back cleanly to GithubError if host HarnessError constructor throws.
    const origProto = Object.getPrototypeOf(ToolArgsError)
    class BrokenHarnessCtor extends Error {
      constructor() {
        super('broken')
        throw new TypeError('signature drift')
      }
    }
    Object.setPrototypeOf(ToolArgsError, BrokenHarnessCtor)
    try {
      let caught: unknown
      try {
        rethrowGithubToolError(new GithubError('boom', 'GITHUB_NOT_FOUND', { statusCode: 404 }))
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(GithubError)
      expect(caught).toMatchObject({ code: 'GITHUB_NOT_FOUND', statusCode: 404, message: '[GITHUB_NOT_FOUND] boom' })
    } finally {
      Object.setPrototypeOf(ToolArgsError, origProto)
    }

    // 3) file() shares one operation deadline across /contents (403 too_large) + raw fallback hop.
    vi.restoreAllMocks()
    let hop = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
      hop++
      const sig = init?.signal as AbortSignal | undefined
      if (hop === 1) {
        return new Promise((resolve, reject) => {
          const t = setTimeout(() => resolve(jsonResponse({ message: 'too large', errors: [{ code: 'too_large' }] }, { status: 403 })), 110)
          sig?.addEventListener('abort', () => { clearTimeout(t); reject(sig.reason) }, { once: true })
        })
      }
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => resolve(new Response('late text', { status: 200 })), 170)
        sig?.addEventListener('abort', () => { clearTimeout(t); reject(sig.reason) }, { once: true })
      })
    })
    // 110ms + 170ms = 280ms > shared 220ms budget (even though each hop alone is < 220ms).
    await expect(
      new GithubApiProvider({ requestTimeoutMs: 220 }).file({ owner: 'o', repo: 'r', path: 'big.txt' }),
    ).rejects.toMatchObject({ code: 'GITHUB_REQUEST_FAILED' })
    expect(hop).toBe(2)

    // 4) POSIX-only tokenFile guards: non-regular FIFO and unreadable (EACCES) fail closed.
    if (process.platform !== 'win32') {
      const dir = mkdtempSync(join(tmpdir(), 'dsh-github-posix-'))
      try {
        const fifoPath = join(dir, 'token.fifo')
        execFileSync('mkfifo', [fifoPath])
        await expect(
          new GithubApiProvider({ tokenFile: fifoPath }).repo({ owner: 'o', repo: 'r' }),
        ).rejects.toMatchObject({ code: 'GITHUB_BAD_REQUEST' })

        if (typeof process.getuid === 'function' && process.getuid() !== 0) {
          const lockedFile = join(dir, 'locked.txt')
          writeFileSync(lockedFile, 'ghp_secret', 'utf8')
          chmodSync(lockedFile, 0o000)
          await expect(
            new GithubApiProvider({ tokenFile: lockedFile }).repo({ owner: 'o', repo: 'r' }),
          ).rejects.toMatchObject({ code: 'GITHUB_BAD_REQUEST' })
        }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })
})

describe('compiled lib/index.js smoke test', () => {
  it('loads built lib/index.js and registers all four tools in a Cordis Context', async () => {
    const dist = await import('../lib/index.js')
    expect(dist.name).toBe('dsh-plugin-github')
    expect(dist.DEFAULT_GITHUB_TOOL_TIMEOUT_MS).toBe(32_000)
    expect(typeof dist.apply).toBe('function')
    expect(typeof dist.GithubApiProvider).toBe('function')
    expect(typeof dist.GithubError).toBe('function')

    const ctx = await createTestContext()
    await ctx.plugin(dist, {}).await()
    expect(ctx.tools.getAll().map(t => t.name)).toEqual(['github_search', 'github_repo', 'github_issue_pr', 'github_git'])
  })
})

describe('packaging, declarations, workflows, and docs drift guards', () => {
  it('keeps package.json, lockfile, lib/*.d.ts, workflows, cordis.patch.yml, SKILL.md, README, and RELEASE aligned', () => {
    const root = join(import.meta.dirname, '..')
    const pkgBytes = readFileSync(join(root, 'package.json'))
    expect(pkgBytes[0] === 0xef && pkgBytes[1] === 0xbb && pkgBytes[2] === 0xbf).toBe(false)
    const pkg = JSON.parse(pkgBytes.toString('utf8')) as {
      version: string
      description: string
      files: string[]
      scripts: Record<string, string>
      engines?: { dsh?: string; node?: string }
      peerDependencies?: Record<string, string>
    }
    const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as {
      version?: string
      packages?: Record<string, { version?: string; engines?: { dsh?: string }; peerDependencies?: Record<string, string> }>
    }
    const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8')
    const skill = readFileSync(join(root, 'skills', 'plugin-tool-github', 'SKILL.md'), 'utf8')
    const readmeEn = readFileSync(join(root, 'README.md'), 'utf8')
    const readmeZh = readFileSync(join(root, 'docs', 'README.zh.md'), 'utf8')
    const releaseDoc = readFileSync(join(root, 'RELEASE.md'), 'utf8')
    const patchYml = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
    const ciYml = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8')
    const releaseYml = readFileSync(join(root, '.github', 'workflows', 'release.yml'), 'utf8')

    // Version, lockfile, and manifest guards.
    const firstSection = /^##\s+([^\s]+)/m.exec(changelog)?.[1]
    expect(firstSection).toBe(pkg.version)
    expect(lock.version).toBe(pkg.version)
    expect(lock.packages?.['']?.version).toBe(pkg.version)
    expect(pkg.description.length).toBeLessThanOrEqual(220)
    expect(pkg.engines?.dsh).toBe('>=0.1.6-0 <0.5.0-0')
    expect(lock.packages?.['']?.engines?.dsh).toBe(pkg.engines?.dsh)
    expect(pkg.engines?.node).toBe('>=22.0.0')
    for (const dep of ['@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-system-prompt']) {
      expect(pkg.peerDependencies?.[dep]).toContain('<0.5.0-0')
      expect(pkg.peerDependencies?.[dep]).toContain('>=0.4.0-0')
      expect(pkg.peerDependencies?.[dep]).toContain('>=0.4.1-0')
      expect(lock.packages?.['']?.peerDependencies?.[dep]).toBe(pkg.peerDependencies?.[dep])
    }
    expect(pkg.peerDependencies?.['@deepseek-ai/cordis']).toContain('>=4.3.1-0')
    expect(pkg.peerDependencies?.['@deepseek-ai/schemastery']).toContain('>=3.21.1-0')
    expect(lock.packages?.['']?.peerDependencies?.['@deepseek-ai/cordis']).toBe(pkg.peerDependencies?.['@deepseek-ai/cordis'])
    expect(lock.packages?.['']?.peerDependencies?.['@deepseek-ai/schemastery']).toBe(pkg.peerDependencies?.['@deepseek-ai/schemastery'])
    expect(readmeEn).toContain('0.4.1-alpha.1')
    expect(readmeZh).toContain('0.4.1-alpha.1')
    const prepublishOnly = pkg.scripts.prepublishOnly ?? ''
    expect(pkg.scripts.build ?? '').toContain("rmSync('lib'")
    expect(prepublishOnly).toContain('npm run typecheck')
    expect(prepublishOnly).toContain('npm run typecheck:dist')
    expect(prepublishOnly).toContain('npm test')
    expect(prepublishOnly).toContain('npm run build')
    expect(prepublishOnly.indexOf('npm run build')).toBeLessThan(prepublishOnly.indexOf('npm test'))
    expect(pkg.files).toContain('lib/**/*.js')
    expect(pkg.files).toContain('lib/**/*.d.ts')
    expect(pkg.files).not.toContain('lib/**/*')

    // Published lib/ must have zero .js.map files and zero .ts specifiers inside .d.ts files.
    const libEntries = readdirSync(join(root, 'lib'), { recursive: true }).filter((e): e is string => typeof e === 'string')
    expect(libEntries.some(f => f.endsWith('.map'))).toBe(false)
    const dtsFiles = libEntries.filter(f => f.endsWith('.d.ts'))
    expect(dtsFiles.length).toBeGreaterThanOrEqual(6)
    for (const dts of dtsFiles) {
      const content = readFileSync(join(root, 'lib', dts), 'utf8')
      expect(content).not.toMatch(/(?:from|import)\s*\(?\s*['"]\.\.?\/[^'"]+?(?<!\.d)\.ts['"]/)
    }

    // CI & Release workflows must both run build before test, verify NodeNext .d.ts, and guard lib/ drift.
    expect(ciYml).toContain('node-version: [22, 24]')
    expect(ciYml).toContain('npm run typecheck:dist')
    expect(ciYml.indexOf('npm run build')).toBeLessThan(ciYml.indexOf('npm test'))
    expect(ciYml).toContain('git diff --exit-code -- lib/')
    expect(ciYml).toContain('git status --porcelain -- lib/')
    expect(releaseYml).toContain('npm run typecheck:dist')
    expect(releaseYml.indexOf('npm run build')).toBeLessThan(releaseYml.indexOf('npm test'))
    expect(releaseYml).toContain('git diff --exit-code -- lib/')
    expect(releaseYml).toContain('git status --porcelain -- lib/')
    expect(releaseYml).toContain("require('./package.json').version")
    expect(releaseYml).not.toContain('gh release delete')
    expect(releaseYml).toMatch(/softprops\/action-gh-release@[0-9a-f]{40}/)
    expect(releaseYml).toContain('prerelease:')

    // Plugin ID consistency between cordis.patch.yml and bilingual READMEs.
    expect(patchYml).toContain('- id: github')
    expect(readmeEn).not.toContain('- id: dsh-plugin-github')
    expect(readmeZh).not.toContain('- id: dsh-plugin-github')

    // 4-tool naming & error code alignment across docs and skill.
    for (const toolName of ['github_search', 'github_repo', 'github_issue_pr', 'github_git']) {
      expect(readmeEn).toContain(toolName)
      expect(readmeZh).toContain(toolName)
      expect(skill).toContain(toolName)
    }
    for (const code of GITHUB_ERROR_CODES) {
      expect(readmeEn).toContain(code)
      expect(readmeZh).toContain(code)
    }
    expect(readmeEn).toContain(pkg.version)
    expect(readmeZh).toContain(pkg.version)
    expect(readmeEn).not.toMatch(/\]\(\.\.?\/[^)]+\)/)
    expect(readmeEn).not.toContain('GITHUB_TOKEN_FILE')
    expect(readmeZh).not.toContain('GITHUB_TOKEN_FILE')
    expect(releaseDoc).toContain('v' + pkg.version)
    expect(releaseDoc).not.toContain('C:\\Users\\')
    expect(Buffer.byteLength(skill, 'utf8')).toBeLessThan(1500)
  })
})
