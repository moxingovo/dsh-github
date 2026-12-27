/** dsh-github plugin tests against the published @deepseek-ai peer deps. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition, ToolRegistry } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GithubApiProvider, GITHUB_ERROR_BODY_MAX_BYTES, GITHUB_JSON_RESPONSE_MAX_BYTES, GITHUB_RAW_FILE_MAX_BYTES, GITHUB_TOKEN_FILE_MAX_BYTES, buildApiUrl, expandTildePath, inferWebOriginFromBaseUrl, isCredentialSafeUrl, mapCommitDetailData, mapCommitsData, mapCompareData, mapContentData, mapFileData, mapIssueCommentsData, mapIssueData, mapPrData, mapPrFilesData, mapPrReviewCommentsData, mapReleaseData, mapReleasesData, mapRepoData, mapSearchData, mapTreeData, normalizeGitRef, normalizeReleaseTag, normalizeRepoPath, parseGithubUrl } from '../src/provider.ts'
import { GITHUB_ERROR_CODES, GithubError } from '../src/types.ts'
import { formatCommitDetailOutput, formatCommitsOutput, formatCompareOutput, formatDirOutput, formatFileOutput, formatIssueCommentsOutput, formatIssueOutput, formatPrFilesOutput, formatPrOutput, formatPrReviewCommentsOutput, formatReleaseOutput, formatReleasesOutput, formatRepoOutput, formatSearchOutput, formatTreeOutput, githubFileOutput, parseGetArgs, parseSearchArgs, safeSlice } from '../src/tools.ts'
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

/** Minimal execution-host registry that binds every wrapped tool to a remote SSH target. */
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

  it('maps repo, issue, and file details with defaults', () => {
    expect(mapRepoData({ full_name: 'a/b', license: { spdx_id: 'MIT' }, topics: ['x', 5] })).toMatchObject({ fullName: 'a/b', license: 'MIT', topics: ['x'], archived: false })
    expect(mapIssueData({ number: 1, pull_request: { url: 'x' } })).toMatchObject({ number: 1, pullRequest: true, labels: [] })
    expect(mapFileData({ path: 'x.md', size: 2, content: Buffer.from('hi').toString('base64') }, 'a', 'b').content).toBe('hi')
    expect(mapFileData({ path: 'x.md', size: 2, content: Buffer.from('hi').toString('base64') }, 'a', 'b').htmlUrl).toBe('https://github.com/a/b/blob/HEAD/x.md')
    expect(mapFileData({ path: 'src/页 面.ts', size: 2, content: Buffer.from('hi').toString('base64') }, 'a', 'b', 'feature/测试 ^x').htmlUrl).toBe('https://github.com/a/b/blob/feature%2F%E6%B5%8B%E8%AF%95%20%5Ex/src/%E9%A1%B5%20%E9%9D%A2.ts')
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

describe('argument parsing and formatting', () => {
  it('validates and defaults search arguments', () => {
    expect(parseSearchArgs({ query: ' q ' }, 30)).toEqual({ query: 'q', kind: 'repositories', page: 1, perPage: 10 })
    expect(() => parseSearchArgs({ query: '' }, 30)).toThrow()
    expect(() => parseSearchArgs({ query: 'q', perPage: 31 }, 30)).toThrow()
  })

  it('validates get arguments per kind', () => {
    expect(parseGetArgs({ kind: 'repo', owner: 'a', repo: 'b' })).toEqual({ kind: 'repo', owner: 'a', repo: 'b' })
    expect(() => parseGetArgs({ kind: 'issue', owner: 'a', repo: 'b' })).toThrow()
    expect(() => parseGetArgs({ kind: 'file', owner: 'a', repo: 'b' })).toThrow()
    expect(() => parseGetArgs({ kind: 'gist', owner: 'a', repo: 'b' })).toThrow()
    expect(() => parseGetArgs({ kind: 'repo', owner: 'a b', repo: 'c' })).toThrow()
    expect(parseGetArgs({ kind: 'dir', owner: 'a', repo: 'b' })).toEqual({ kind: 'dir', owner: 'a', repo: 'b', path: '' })
    expect(parseGetArgs({ kind: 'issue_comments', owner: 'a', repo: 'b', number: 5 })).toEqual({ kind: 'issue_comments', owner: 'a', repo: 'b', number: 5, page: 1, perPage: 20 })
    expect(parseSearchArgs({ query: 'foo', kind: 'code' }, 30)).toEqual({ query: 'foo', kind: 'code', page: 1, perPage: 10 })
  })

  it('formats search, repo, issue, and file outputs', () => {
    const search = formatSearchOutput({ kind: 'repositories', totalCount: 1, page: 1, perPage: 10, hasMore: false, items: [{ kind: 'repository', htmlUrl: 'https://github.com/a/b', title: 'a/b', description: 'd', author: 'a', state: '', stars: 3, comments: 0, createdAt: '' }] })
    expect(search).toContain('[a/b](https://github.com/a/b)')
    expect(search).toContain('stars: 3')
    expect(formatSearchOutput({ kind: 'issues', totalCount: 0, page: 1, perPage: 10, hasMore: false, items: [] })).toBe('No issues found for this query on GitHub.')
    expect(formatRepoOutput(mapRepoData({ full_name: 'a/b' }))).toContain('Repository: a/b')
    expect(formatIssueOutput(mapIssueData({ number: 1, title: 't' }))).toContain('#1: t')
    const file = githubFileOutput({ path: 'x', htmlUrl: 'u', size: 5, content: '0123456789' }, 4)
    expect(file.truncated).toBe(true)
    expect(formatFileOutput(file)).toContain('(Content truncated')
  })
})

describe('provider request handling', () => {
  it('sends headers and maps status classes', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ total_count: 0, items: [] }))
    const provider = new GithubApiProvider({ token: 'tok' })
    await provider.search({ query: 'q', kind: 'repositories', page: 1, perPage: 10 })
    const headers = spy.mock.calls[0]?.[1]?.headers as Record<string, string>
    expect(headers.authorization).toBe('Bearer tok')
    expect(headers['user-agent']).toBe('dsh-github')
    vi.restoreAllMocks()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ message: 'no' }, { status: 404 }))
    await expect(new GithubApiProvider().repo({ owner: 'a', repo: 'b' })).rejects.toMatchObject({ code: 'GITHUB_NOT_FOUND' })
    vi.restoreAllMocks()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('moved', { status: 301 }))
    await expect(new GithubApiProvider().repo({ owner: 'a', repo: 'b' })).rejects.toMatchObject({ code: 'GITHUB_REDIRECT_REFUSED' })
  })

  it('names TLS interception instead of hiding it behind "fetch failed"', async () => {
    const intercepted = Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('unable to verify the first certificate'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }),
    })
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(intercepted)
    await expect(new GithubApiProvider().repo({ owner: 'a', repo: 'b' })).rejects.toMatchObject({ code: 'GITHUB_TLS_UNTRUSTED' })
    vi.restoreAllMocks()
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
    }))
    await expect(new GithubApiProvider().repo({ owner: 'a', repo: 'b' })).rejects.toMatchObject({ code: 'GITHUB_REQUEST_FAILED' })
    vi.restoreAllMocks()
  })

  it('preserves baseUrl path prefixes and surfaces 403 rate-limit headers', async () => {
    expect(buildApiUrl('https://gh-proxy.com/https://api.github.com/', '/repos/a/b', { ref: 'main' }).toString())
      .toBe('https://gh-proxy.com/https://api.github.com/repos/a/b?ref=main')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
      status: 403,
      headers: {
        'content-type': 'application/json',
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': '1700000000',
      },
    }))
    await expect(new GithubApiProvider().repo({ owner: 'a', repo: 'b' })).rejects.toThrow(/rate-limit remaining=0/)
  })
})

describe('plugin composition', () => {
  it('registers both tools as host-independent and executes end to end', async () => {
    const ctx = await createTestContext()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ total_count: 1, items: [{ full_name: 'a/b', html_url: 'https://github.com/a/b', owner: { login: 'a' }, stargazers_count: 1 }] }))
    await (ctx.plugin(plugin, {})).await()
    const registered = ctx.tools.getAll()
    expect(registered.map(t => t.name)).toEqual(['github_search', 'github_get'])
    expect(registered.every(t => t.host === 'independent')).toBe(true)
    const batch = await ctx.tools.execute({
      signal: new AbortController().signal,
      calls: [{ type: 'tool-call', id: 'c1' as never, name: 'github_search', arguments: JSON.stringify({ query: 'q' }) }],
    })
    expect(batch.results[0]?.result.isError).toBe(false)
  })

  it('renders tool:github system prompt with interpolate=false and emits retirement notice on plugin unload', async () => {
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
    expect(section?.text).toContain('github_search')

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

  it('executes host-independent tools through a remote execution host registry without HOST_UNSUPPORTED', async () => {
    const ctx = await createTestContext()
    ctx.tools.setHosts(createRemoteHostRegistry('ssh:remote-box'))
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ total_count: 1, items: [{ full_name: 'a/b', html_url: 'https://github.com/a/b', owner: { login: 'a' }, stargazers_count: 1 }] }))
    await (ctx.plugin(plugin, {})).await()
    ctx.tools.register(defineTool({
      name: 'local_only_probe',
      description: 'control tool without host mode',
      parameters: {},
      output: { schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } }, render: () => [{ type: 'text', text: 'ok' }] },
      async execute() { return { ok: true } },
    }))

    const batch = await ctx.tools.execute({
      signal: new AbortController().signal,
      calls: [
        { type: 'tool-call', id: 'c-remote-ok' as never, name: 'github_search', arguments: JSON.stringify({ query: 'q' }) },
        { type: 'tool-call', id: 'c-remote-deny' as never, name: 'local_only_probe', arguments: '{}' },
      ],
    })
    expect(batch.results[0]?.result.isError).toBe(false)
    expect(batch.results[1]?.result.isError).toBe(true)
    expect(batch.results[1]?.result.isError && batch.results[1].result.error.info?.code).toBe('HOST_UNSUPPORTED')
  })
})


describe('bugfix regressions', () => {
  it('handles empty files, binary files, and prefers record.html_url', () => {
    const empty = mapFileData({
      path: '.gitkeep',
      size: 0,
      content: '',
      html_url: 'https://ghe.example.com/a/b/blob/main/.gitkeep',
    }, 'a', 'b', 'main')
    expect(empty.content).toBe('')
    expect(empty.htmlUrl).toBe('https://ghe.example.com/a/b/blob/main/.gitkeep')

    const binary = mapFileData({
      path: 'logo.png',
      size: 4,
      content: Buffer.from([0x89, 0x50, 0x4e, 0x00]).toString('base64'),
    }, 'a', 'b', 'main')
    expect(binary.isBinary).toBe(true)
    expect(formatFileOutput(githubFileOutput(binary, 1000))).toContain('binary file — content omitted')

    expect(() => mapFileData({ path: 'huge.json', size: 2_000_000, content: '' }, 'a', 'b', 'main')).toThrow('over 1MB')
  })

  it('preserves and renders issue numbers in search results', () => {
    const result = mapSearchData({
      total_count: 1,
      items: [{
        number: 42,
        title: 'Fix empty file bug',
        html_url: 'https://github.com/a/b/issues/42',
        user: { login: 'alice' },
        state: 'open',
        comments: 3,
        created_at: '2026-12-01T00:00:00Z',
      }],
    }, 'issues', 1, 10)
    expect(result.items[0]?.number).toBe(42)
    expect(formatSearchOutput(result)).toContain('[#42 Fix empty file bug](https://github.com/a/b/issues/42)')
  })

  it('retries once on transient ECONNRESET', async () => {
    let calls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      calls++
      if (calls === 1) {
        const inner = Object.assign(new Error('socket reset'), { code: 'ECONNRESET' })
        throw new TypeError('fetch failed', { cause: inner })
      }
      return jsonResponse({ full_name: 'a/b', html_url: 'https://github.com/a/b' })
    })
    const repo = await new GithubApiProvider().repo({ owner: 'a', repo: 'b' })
    expect(calls).toBe(2)
    expect(repo.fullName).toBe('a/b')
  })
})


describe('v0.2.2 audit regressions', () => {
  it('blocks .. and . path traversal with structured GITHUB_BAD_REQUEST in parseGetArgs and GithubApiProvider (P0-4)', async () => {
    const expectBadRequest = (fn: () => unknown): void => {
      let caught: unknown
      try {
        fn()
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(GithubError)
      expect((caught as GithubError).code).toBe('GITHUB_BAD_REQUEST')
    }
    expectBadRequest(() => parseGetArgs({ kind: 'repo', owner: '..', repo: 'a' }))
    expectBadRequest(() => parseGetArgs({ kind: 'repo', owner: 'a', repo: '.' }))
    expectBadRequest(() => parseGetArgs({ kind: 'repo', owner: 'a b', repo: 'c' }))
    expectBadRequest(() => parseGetArgs({ kind: 'file', owner: 'a', repo: 'b', path: '../../../etc/passwd' }))
    expectBadRequest(() => parseGetArgs({ kind: 'dir', owner: 'a', repo: 'b', path: 'src/../lib' }))
    expectBadRequest(() => parseGetArgs({ kind: 'file', owner: 'a', repo: 'b', path: 'a//b' }))
    expectBadRequest(() => normalizeRepoPath('a/./b'))
    const provider = new GithubApiProvider()
    await expect(provider.repo({ owner: '..', repo: '..' })).rejects.toMatchObject({ code: 'GITHUB_BAD_REQUEST' })
    await expect(provider.file({ owner: 'octocat', repo: 'Hello-World', path: '../../../torvalds/linux/contents' })).rejects.toMatchObject({ code: 'GITHUB_BAD_REQUEST' })
  })

  it('rejects path traversal at the github_get tool entry without issuing any HTTP request', async () => {
    const ctx = await createTestContext()
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    await (ctx.plugin(plugin, {})).await()
    const batch = await ctx.tools.execute({
      signal: new AbortController().signal,
      calls: [{
        type: 'tool-call',
        id: 'c-bad-path' as never,
        name: 'github_get',
        arguments: JSON.stringify({ kind: 'file', owner: 'octocat', repo: 'Hello-World', path: '../secret' }),
      }],
    })
    expect(batch.results[0]?.result.isError).toBe(true)
    if (batch.results[0]?.result.isError) {
      expect(batch.results[0].result.error.info).toEqual({ name: 'GithubError', code: 'GITHUB_BAD_REQUEST' })
      expect(batch.results[0].result.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('[GITHUB_BAD_REQUEST]') })
    }
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('maps HTTP 429 secondary rate limit with retry-after and preserves HTML 404/502 status semantics (G-1, G-2)', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ message: 'You have exceeded a secondary rate limit' }), {
      status: 429,
      headers: { 'content-type': 'application/json', 'retry-after': '60' },
    }))
    await expect(new GithubApiProvider().repo({ owner: 'a', repo: 'b' })).rejects.toMatchObject({
      code: 'GITHUB_RATE_LIMITED',
      statusCode: 429,
      message: expect.stringContaining('retry-after=60s'),
    })
    vi.restoreAllMocks()

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('<html><body>404 Not Found</body></html>', { status: 404 }))
    await expect(new GithubApiProvider().repo({ owner: 'a', repo: 'b' })).rejects.toMatchObject({
      code: 'GITHUB_NOT_FOUND',
      statusCode: 404,
    })
    vi.restoreAllMocks()

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('<html>502 Bad Gateway</html>', { status: 502 }))
    await expect(new GithubApiProvider().repo({ owner: 'a', repo: 'b' })).rejects.toMatchObject({
      code: 'GITHUB_API_ERROR',
      statusCode: 502,
      message: expect.stringContaining('502 Bad Gateway'),
    })
  })

  it('caps search hasMore at 1000 results and collapses multiline issue descriptions (G-3, G-4)', () => {
    const capped = mapSearchData({
      total_count: 50_000,
      items: [{ full_name: 'a/b', html_url: 'https://github.com/a/b', owner: { login: 'a' } }],
    }, 'repositories', 34, 30)
    expect(capped.hasMore).toBe(false)

    const issueRes = mapSearchData({
      total_count: 1,
      items: [{
        number: 1,
        title: 'Bug',
        html_url: 'https://github.com/a/b/issues/1',
        user: { login: 'u' },
        state: 'open',
        body: 'line1\n\n## Heading\n- bullet',
      }],
    }, 'issues', 1, 10)
    expect(issueRes.items[0]?.description).toBe('line1 ## Heading - bullet')
    expect(formatSearchOutput(issueRes)).not.toContain('\n## Heading')
  })

  it('handles symlinks, submodules, Link pagination headers, and UTF-16 surrogate pairs (G-5, O-7, O-8)', () => {
    const sym = mapContentData({ type: 'symlink', path: 'link', size: 12, target: 'docs/README.md', html_url: 'https://github.com/a/b/blob/main/link' }, 'a', 'b', 'link')
    expect(sym.entryType === 'file' && sym.content).toContain('symlink -> docs/README.md')

    const sub = mapContentData({ type: 'submodule', path: 'vendor/x', size: 0, submodule_git_url: 'https://github.com/x/y.git', html_url: 'https://github.com/a/b/tree/main/vendor/x' }, 'a', 'b', 'vendor/x')
    expect(sub.entryType === 'file' && sub.content).toContain('submodule -> https://github.com/x/y.git')

    const twenty = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, user: { login: 'u' }, body: 'hi' }))
    const noNext = mapIssueCommentsData(twenty, 'a', 'b', 1, 1, 20, new Headers({ 'x-github-request-id': 'req-1' }))
    expect(noNext.hasMore).toBe(false)
    const withNext = mapIssueCommentsData(twenty, 'a', 'b', 1, 1, 20, new Headers({ link: '<https://api.github.com/x?page=2>; rel="next"' }))
    expect(withNext.hasMore).toBe(true)

    expect(safeSlice('ab😀cd', 3)).toBe('ab')
    expect(safeSlice('ab😀cd', 4)).toBe('ab😀')
  })

  it('keeps package.json, package-lock.json, CHANGELOG.md, SKILL.md, README, and RELEASE docs aligned', () => {
    const root = join(import.meta.dirname, '..')
    const pkgBytes = readFileSync(join(root, 'package.json'))
    expect(pkgBytes[0] === 0xef && pkgBytes[1] === 0xbb && pkgBytes[2] === 0xbf).toBe(false)
    const pkg = JSON.parse(pkgBytes.toString('utf8')) as {
      version: string
      description: string
      files: string[]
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
    const ciYml = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8')
    const releaseYml = readFileSync(join(root, '.github', 'workflows', 'release.yml'), 'utf8')
    const firstSection = /^##\s+([^\s]+)/m.exec(changelog)?.[1]
    expect(firstSection).toBe(pkg.version)
    expect(lock.version).toBe(pkg.version)
    expect(lock.packages?.['']?.version).toBe(pkg.version)
    expect(pkg.description.length).toBeLessThanOrEqual(220)
    expect(pkg.engines?.dsh).toBe('>=0.1.6-0 <0.5.0-0')
    expect(lock.packages?.['']?.engines?.dsh).toBe(pkg.engines?.dsh)
    expect(pkg.engines?.node).toBeDefined()
    for (const dep of ['@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-system-prompt']) {
      expect(pkg.peerDependencies?.[dep]).toContain('<0.5.0-0')
      expect(pkg.peerDependencies?.[dep]).toContain('>=0.4.0-0')
      expect(lock.packages?.['']?.peerDependencies?.[dep]).toBe(pkg.peerDependencies?.[dep])
    }
    expect(pkg.peerDependencies?.['@deepseek-ai/cordis']).toContain('>=4.2.2-alpha.0')
    expect(pkg.peerDependencies?.['@deepseek-ai/schemastery']).toContain('>=3.20.2-alpha.0')
    expect(lock.packages?.['']?.peerDependencies?.['@deepseek-ai/cordis']).toBe(pkg.peerDependencies?.['@deepseek-ai/cordis'])
    expect(lock.packages?.['']?.peerDependencies?.['@deepseek-ai/schemastery']).toBe(pkg.peerDependencies?.['@deepseek-ai/schemastery'])
    expect(readmeEn).toContain('0.4.0-rc.1')
    expect(readmeZh).toContain('0.4.0-rc.1')
    expect(readmeEn).toContain('Chat mode')
    expect(readmeZh).toContain('聊天模式')
    expect(readmeEn).toContain(pkg.version)
    expect(readmeZh).toContain(pkg.version)
    for (const code of GITHUB_ERROR_CODES) {
      expect(readmeEn).toContain(code)
      expect(readmeZh).toContain(code)
    }
    expect(readmeEn).not.toContain('](RELEASE.md)')
    expect(readmeEn).not.toContain('](LICENSE)')
    expect(readmeEn).not.toContain('TLS caveat under Skills')
    expect(readmeZh).not.toContain('见技能里的 TLS 说明')
    expect(readmeEn).toContain('tokenFile')
    expect(readmeZh).toContain('tokenFile')
    expect(readmeEn).toContain('allowedUrlHosts')
    expect(readmeZh).toContain('allowedUrlHosts')
    expect(readmeEn).toContain('ctx.skills')
    expect(readmeZh).toContain('ctx.skills')
    expect(readmeEn).toContain('ctx.credentials')
    expect(readmeZh).toContain('ctx.credentials')
    expect(readmeEn).not.toContain('cp -r node_modules/dsh-plugin-github/')
    expect(readmeZh).not.toContain('cp -r node_modules/dsh-plugin-github/')
    expect(skill).toContain('pr_files')
    expect(skill).toContain('tree')
    expect(releaseDoc).not.toContain('C:\\Users\\')
    expect(releaseDoc).not.toMatch(/^\s*git add \.\s*$/m)
    expect(pkg.files).toContain('README.md')
    expect(pkg.files).not.toContain('README.zh.md')
    expect(readmeEn).not.toContain('plugin-web-github')
    expect(readmeZh).not.toContain('plugin-web-github')
    expect(readmeEn).toContain('releases')
    expect(readmeZh).toContain('releases')
    expect(skill).toContain('releases')
    expect(skill).toContain('api.github.com')
    expect(Buffer.byteLength(skill, 'utf8')).toBeLessThan(1500)
    expect(releaseDoc).toContain('v' + pkg.version)
    expect(ciYml).toContain('node-version: 24')
    expect(ciYml).toContain('git diff --exit-code lib/')
    expect(releaseYml).toContain('node-version: 24')
  })
})

describe('v0.2.5 audit regressions', () => {
  it('surfaces HarnessError info and [CODE] prefix through ctx.tools.execute while preserving cancellation (C-02)', async () => {
    const ctx = await createTestContext()
    await (ctx.plugin(plugin, {})).await()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ message: 'Not Found' }, { status: 404 }))
    const failBatch = await ctx.tools.execute({
      signal: new AbortController().signal,
      calls: [
        { type: 'tool-call', id: 'c-search-bad' as never, name: 'github_search', arguments: JSON.stringify({ query: '   ' }) },
        { type: 'tool-call', id: 'c-get-404' as never, name: 'github_get', arguments: JSON.stringify({ kind: 'repo', owner: 'octocat', repo: 'missing' }) },
      ],
    })
    expect(failBatch.results[0]?.result.isError).toBe(true)
    if (failBatch.results[0]?.result.isError) {
      expect(failBatch.results[0].result.error.info).toEqual({ name: 'GithubError', code: 'GITHUB_BAD_REQUEST' })
      expect(failBatch.results[0].result.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('[GITHUB_BAD_REQUEST]') })
    }
    expect(failBatch.results[1]?.result.isError).toBe(true)
    if (failBatch.results[1]?.result.isError) {
      expect(failBatch.results[1].result.error.info).toEqual({ name: 'GithubError', code: 'GITHUB_NOT_FOUND' })
      expect(failBatch.results[1].result.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('[GITHUB_NOT_FOUND]') })
    }

    vi.restoreAllMocks()
    const controller = new AbortController()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      controller.abort(new DOMException('cancelled by test', 'AbortError'))
      throw init?.signal?.reason ?? new DOMException('cancelled by test', 'AbortError')
    })
    const abortBatch = await ctx.tools.execute({
      signal: controller.signal,
      calls: [{ type: 'tool-call', id: 'c-abort' as never, name: 'github_get', arguments: JSON.stringify({ kind: 'repo', owner: 'octocat', repo: 'Hello-World' }) }],
    })
    expect(abortBatch.results[0]?.result.isError).toBe(true)
    if (abortBatch.results[0]?.result.isError) {
      expect(abortBatch.results[0].result.error.info?.name).not.toBe('GithubError')
    }
  })

  it('clamps default search perPage when searchMaxPerPage < 10 and caps Config.searchMaxPerPage at 100 (G-01)', () => {
    expect(parseSearchArgs({ query: 'dsh' }, 5)).toEqual({ query: 'dsh', kind: 'repositories', page: 1, perPage: 5 })
    expect(() => parseSearchArgs({ query: 'dsh', perPage: 6 }, 5)).toThrow(GithubError)
    expect(() => plugin.Config({ searchMaxPerPage: 101 })).toThrow()
    expect(plugin.Config({ searchMaxPerPage: 100 }).searchMaxPerPage).toBe(100)
  })

  it('wraps response.text() read failures into GITHUB_REQUEST_FAILED and guards body.cancel() rejections (G-02)', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ({
      status: 200,
      headers: new Headers(),
      body: null,
      text: () => Promise.reject(Object.assign(new Error('stream dropped'), { code: 'ECONNRESET' })),
    }) as unknown as Response)
    await expect(new GithubApiProvider().repo({ owner: 'a', repo: 'b' })).rejects.toMatchObject({
      code: 'GITHUB_REQUEST_FAILED',
      message: expect.stringContaining('[ECONNRESET]'),
    })

    vi.restoreAllMocks()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      const broken = new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.error(Object.assign(new Error('stream dropped'), { code: 'ECONNRESET' }))
        },
      })
      return new Response(broken, { status: 200 })
    })
    await expect(new GithubApiProvider().repo({ owner: 'a', repo: 'b' })).rejects.toMatchObject({
      code: 'GITHUB_REQUEST_FAILED',
      message: expect.stringContaining('[ECONNRESET]'),
    })

    vi.restoreAllMocks()
    const cancelSpy = vi.fn(() => Promise.reject(new Error('already closed')))
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ({
      status: 302,
      headers: new Headers({ location: 'https://evil.example/' }),
      body: { cancel: cancelSpy },
    }) as unknown as Response)
    await expect(new GithubApiProvider().repo({ owner: 'a', repo: 'b' })).rejects.toMatchObject({ code: 'GITHUB_REDIRECT_REFUSED' })
    expect(cancelSpy).toHaveBeenCalledTimes(1)

    vi.restoreAllMocks()
    const ac = new AbortController()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          ac.abort(new DOMException('aborted mid-body', 'AbortError'))
          controller.error(ac.signal.reason)
        },
      })
      return new Response(stream, { status: 200 })
    })
    await expect(new GithubApiProvider().repo({ owner: 'a', repo: 'b' }, ac.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('rejects non-base64 encoding or whitespace-only base64 payloads for non-empty files (G-03)', () => {
    expect(() => mapFileData({ path: 'large.bin', size: 2048, encoding: 'none', content: '' }, 'a', 'b')).toThrow(GithubError)
    expect(() => mapFileData({ path: 'large.bin', size: 2048, encoding: 'none', content: '' }, 'a', 'b')).toThrow(/encoding "none"/)
    expect(() => mapFileData({ path: 'blank.txt', size: 128, encoding: 'base64', content: ' \n\t ' }, 'a', 'b')).toThrow(GithubError)
    expect(mapFileData({ path: 'empty.txt', size: 0, encoding: 'none', content: '' }, 'a', 'b').content).toBe('')
  })

  it('validates numeric inputs in issue()/issueComments() and throws GITHUB_BAD_REQUEST when dir() hits a file (G-04)', async () => {
    const provider = new GithubApiProvider()
    await expect(provider.issue({ owner: 'a', repo: 'b', number: 0 })).rejects.toMatchObject({ code: 'GITHUB_BAD_REQUEST' })
    await expect(provider.issue({ owner: 'a', repo: 'b', number: 1.5 })).rejects.toMatchObject({ code: 'GITHUB_BAD_REQUEST' })
    await expect(provider.issueComments({ owner: 'a', repo: 'b', number: 1, page: 0, perPage: 20 })).rejects.toMatchObject({ code: 'GITHUB_BAD_REQUEST' })
    await expect(provider.issueComments({ owner: 'a', repo: 'b', number: 1, page: 1, perPage: 101 })).rejects.toMatchObject({ code: 'GITHUB_BAD_REQUEST' })

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      type: 'file',
      path: 'README.md',
      size: 2,
      encoding: 'base64',
      content: Buffer.from('hi').toString('base64'),
    }))
    await expect(provider.dir({ owner: 'a', repo: 'b', path: 'README.md' })).rejects.toMatchObject({ code: 'GITHUB_BAD_REQUEST' })
  })

  it('preserves GHE origin in mapContentData, uses generic 422 messaging, trims env tokens, and marks github_get presentCall as read (G-05, G-06)', async () => {
    const dir = mapContentData([
      { name: 'no-url.ts', path: 'src/no-url.ts', type: 'file', size: 10 },
      { name: 'a.ts', path: 'src/a.ts', type: 'file', size: 12, html_url: 'https://ghe.corp.example/o/r/blob/main/src/a.ts' },
    ], 'o', 'r', 'src', 'main')
    expect(dir.entryType).toBe('dir')
    if (dir.entryType === 'dir') {
      expect(dir.htmlUrl).toBe('https://ghe.corp.example/o/r/tree/main/src')
      expect(dir.entries[0]?.htmlUrl).toBe('https://ghe.corp.example/o/r/blob/main/src/no-url.ts')
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ message: 'Validation Failed' }, { status: 422 }))
    await expect(new GithubApiProvider().repo({ owner: 'a', repo: 'b' })).rejects.toMatchObject({
      code: 'GITHUB_API_ERROR',
      message: 'github rejected the request (HTTP 422): Validation Failed',
    })

    vi.restoreAllMocks()
    const envKey = 'DSH_GITHUB_TEST_TRIM_TOKEN'
    process.env[envKey] = '  ghp_trimmed_secret  '
    try {
      const ctx = await createTestContext()
      const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ total_count: 0, items: [] }))
      await (ctx.plugin(plugin, { tokenEnv: envKey })).await()
      const getTool = ctx.tools.getAll().find(t => t.name === 'github_get')
      expect(getTool?.presentCall?.({ kind: 'file', owner: 'a', repo: 'b' })).toMatchObject({ kind: 'read' })
      await ctx.tools.execute({
        signal: new AbortController().signal,
        calls: [{ type: 'tool-call', id: 'c-trim' as never, name: 'github_search', arguments: JSON.stringify({ query: 'q' }) }],
      })
      const headers = spy.mock.calls[0]?.[1]?.headers as Record<string, string>
      expect(headers.authorization).toBe('Bearer ghp_trimmed_secret')
    } finally {
      delete process.env[envKey]
    }
  })
})

describe('v0.2.6 releases support', () => {
  it('maps release detail and paginated releases with Link headers', () => {
    const detail = mapReleaseData({
      id: 101,
      tag_name: 'dsh-v0.3.0-rc.1',
      name: 'v0.3.0-rc.1',
      body: '## Highlights\nFirst release candidate.',
      draft: false,
      prerelease: true,
      author: { login: 'imccyu' },
      html_url: 'https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.1',
      created_at: '2026-12-12T11:59:11Z',
      published_at: '2026-12-12T12:06:00Z',
      assets: [
        { name: 'dsh.tgz', size: 4096, download_count: 12, browser_download_url: 'https://github.com/deepseek-ai/deepseek-harness/releases/download/dsh-v0.3.0-rc.1/dsh.tgz' },
        { size: 10 },
      ],
    })
    expect(detail).toMatchObject({
      id: 101,
      tagName: 'dsh-v0.3.0-rc.1',
      name: 'v0.3.0-rc.1',
      prerelease: true,
      draft: false,
      author: 'imccyu',
    })
    expect(detail.assets).toHaveLength(1)
    expect(detail.assets[0]?.name).toBe('dsh.tgz')

    const rows = Array.from({ length: 10 }, (_, i) => ({
      id: i + 1,
      tag_name: 'v0.1.' + String(i),
      name: 'v0.1.' + String(i),
      published_at: '2026-12-12T12:00:00Z',
    }))
    const singlePage = mapReleasesData([...rows, { bad: true }], 'o', 'r', 1, 10, new Headers({ 'x-github-request-id': 'req-1' }))
    expect(singlePage.items).toHaveLength(10)
    expect(singlePage.hasMore).toBe(false)
    const paged = mapReleasesData(rows, 'o', 'r', 1, 10, new Headers({ link: '<https://api.github.com/repos/o/r/releases?page=2>; rel="next"' }))
    expect(paged.hasMore).toBe(true)
  })

  it('validates releases/release arguments and blocks tag traversal segments', () => {
    expect(parseGetArgs({ kind: 'releases', owner: 'a', repo: 'b' })).toEqual({ kind: 'releases', owner: 'a', repo: 'b', page: 1, perPage: 10 })
    expect(parseGetArgs({ kind: 'releases', owner: 'a', repo: 'b', page: 2, perPage: 5 })).toEqual({ kind: 'releases', owner: 'a', repo: 'b', page: 2, perPage: 5 })
    expect(parseGetArgs({ kind: 'release', owner: 'a', repo: 'b' })).toEqual({ kind: 'release', owner: 'a', repo: 'b' })
    expect(parseGetArgs({ kind: 'release', owner: 'a', repo: 'b', tag: '  ' })).toEqual({ kind: 'release', owner: 'a', repo: 'b' })
    expect(parseGetArgs({ kind: 'release', owner: 'a', repo: 'b', tag: 'pkg/v0.3.0-rc.1' })).toEqual({ kind: 'release', owner: 'a', repo: 'b', tag: 'pkg/v0.3.0-rc.1' })

    const expectBad = (fn: () => unknown): void => {
      try {
        fn()
        expect.unreachable('expected GITHUB_BAD_REQUEST')
      } catch (err) {
        expect(err).toBeInstanceOf(GithubError)
        expect((err as GithubError).code).toBe('GITHUB_BAD_REQUEST')
      }
    }
    expectBad(() => parseGetArgs({ kind: 'releases', owner: 'a', repo: 'b', page: 0 }))
    expectBad(() => parseGetArgs({ kind: 'releases', owner: 'a', repo: 'b', perPage: 51 }))
    expectBad(() => parseGetArgs({ kind: 'release', owner: 'a', repo: 'b', tag: '../secret' }))
    expectBad(() => parseGetArgs({ kind: 'release', owner: 'a', repo: 'b', tag: '/v1.0.0' }))
    expectBad(() => parseGetArgs({ kind: 'release', owner: 'a', repo: 'b', tag: 'v1.0.0/' }))
    expectBad(() => parseGetArgs({ kind: 'release', owner: 'a', repo: 'b', tag: 'a//b' }))
    expectBad(() => normalizeReleaseTag('.'))
    expectBad(() => normalizeReleaseTag(''))
  })

  it('routes provider.releases() and provider.release() to the expected endpoints with validation', async () => {
    const provider = new GithubApiProvider()
    await expect(provider.releases({ owner: 'a', repo: 'b', page: 0, perPage: 10 })).rejects.toMatchObject({ code: 'GITHUB_BAD_REQUEST' })
    await expect(provider.releases({ owner: 'a', repo: 'b', page: 1, perPage: 101 })).rejects.toMatchObject({ code: 'GITHUB_BAD_REQUEST' })
    await expect(provider.release({ owner: 'a', repo: 'b', tag: '../evil' })).rejects.toMatchObject({ code: 'GITHUB_BAD_REQUEST' })

    const urls: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      urls.push(url)
      if (url.includes('/releases?')) {
        return jsonResponse([{ id: 1, tag_name: 'v1.0.0', name: 'v1.0.0', published_at: '2026-12-12T12:00:00Z' }])
      }
      return jsonResponse({ id: 2, tag_name: 'pkg/v1.0.0#rc', name: 'Release', published_at: '2026-12-12T12:00:00Z' })
    })

    const list = await provider.releases({ owner: 'o', repo: 'r', page: 2, perPage: 5 })
    expect(list.items).toHaveLength(1)
    await provider.release({ owner: 'o', repo: 'r' })
    await provider.release({ owner: 'o', repo: 'r', tag: 'pkg/v1.0.0#rc' })

    expect(urls[0]).toBe('https://api.github.com/repos/o/r/releases?page=2&per_page=5')
    expect(urls[1]).toBe('https://api.github.com/repos/o/r/releases/latest')
    expect(urls[2]).toBe('https://api.github.com/repos/o/r/releases/tags/pkg/v1.0.0%23rc')
  })

  it('formats releases list and single release with UTC timestamps and character budget notices', () => {
    expect(formatReleasesOutput({ owner: 'a', repo: 'b', page: 1, perPage: 10, hasMore: false, items: [] }))
      .toBe('No releases found for a/b (page 1).')

    const makeItem = (i: number) => mapReleaseData({
      id: i,
      tag_name: 'v0.3.0-rc.' + String(i),
      name: 'Release ' + String(i),
      prerelease: true,
      author: { login: 'dev' },
      html_url: 'https://github.com/a/b/releases/tag/v0.3.0-rc.' + String(i),
      created_at: '2026-12-12T11:59:11Z',
      published_at: '2026-12-12T12:06:00Z',
      body: 'Summary ' + 'x'.repeat(220),
      assets: [{ name: 'pkg.tgz', size: 1024, download_count: 5, browser_download_url: 'https://example.com/pkg.tgz' }],
    })

    const listText = formatReleasesOutput({
      owner: 'a',
      repo: 'b',
      page: 1,
      perPage: 10,
      hasMore: true,
      items: [makeItem(1), makeItem(2), makeItem(3), makeItem(4)],
    }, 512)
    expect(listText).toContain('Releases for a/b (page 1, 1 of 4 shown)')
    expect(listText).toContain('2026-12-12 12:06 UTC')
    expect(listText).toContain('pre-release')
    expect(listText).toContain('3 release(s) on this page omitted due to character limit.')
    expect(listText).toContain('pass page: 2')

    const draftNoTag = mapReleaseData({
      id: 77,
      tag_name: '',
      name: 'Draft 1',
      draft: true,
      prerelease: false,
      author: { login: 'dev' },
      html_url: 'https://github.com/a/b/releases/tag/untagged',
      created_at: '2026-12-12T10:00:00Z',
      published_at: null,
      body: '',
      assets: [],
    })
    const draftListText = formatReleasesOutput({ owner: 'a', repo: 'b', page: 1, perPage: 10, hasMore: false, items: [draftNoTag] })
    expect(draftListText).toContain('- Draft 1 (draft, created: 2026-12-12 10:00 UTC')
    expect(draftListText).not.toContain('Draft 1 — Draft 1')
    const draftSingleText = formatReleaseOutput(draftNoTag)
    expect(draftSingleText).toContain('Release Draft 1\n')
    expect(draftSingleText).not.toContain('Release Draft 1: Draft 1')
    expect(draftSingleText).toContain('Created: 2026-12-12 10:00 UTC | Published: unknown')

    const untitledInvalidDate = mapReleaseData({
      id: 78,
      tag_name: '',
      name: '',
      created_at: 'not-a-date',
      published_at: '',
      assets: Array.from({ length: 32 }, (_, idx) => ({
        name: 'asset-' + String(idx) + '.bin',
        size: 10,
        download_count: idx,
        browser_download_url: 'https://example.com/' + String(idx),
      })),
    })
    const untitledText = formatReleaseOutput(untitledInvalidDate)
    expect(untitledText).toContain('Release (untitled)\n')
    expect(untitledText).toContain('Created: not-a-date | Published: unknown')
    expect(untitledText).toContain('Assets (32):')
    expect(untitledText).toContain('... and 2 more asset(s).')

    const singleText = formatReleaseOutput(makeItem(1))
    expect(singleText).toContain('Release v0.3.0-rc.1: Release 1')
    expect(singleText).toContain('Created: 2026-12-12 11:59 UTC | Published: 2026-12-12 12:06 UTC')
    expect(singleText).toContain('Assets (1):')
    expect(singleText).toContain('pkg.tgz (1024B, downloads: 5)')

    const truncatedSingle = formatReleaseOutput({ ...makeItem(1), body: 'y'.repeat(1200) }, 512)
    expect(truncatedSingle).toContain('(Release notes truncated at character limit.)')
  })

  it('executes github_get releases and release end to end (including omitted tag / 404 latest) and rejects bad tags before fetch', async () => {
    const ctx = await createTestContext()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/repos/deepseek-ai/only-prerelease/releases/latest')) {
        return jsonResponse({ message: 'Not Found' }, { status: 404 })
      }
      if (url.endsWith('/releases/latest')) {
        return jsonResponse({
          id: 10,
          tag_name: 'v1.0.0',
          name: 'v1.0.0',
          prerelease: false,
          author: { login: 'bot' },
          html_url: 'https://github.com/deepseek-ai/deepseek-harness/releases/tag/v1.0.0',
          created_at: '2026-12-10T08:00:00Z',
          published_at: '2026-12-10T08:15:00Z',
          body: 'Latest stable release.',
          assets: [],
        })
      }
      if (url.includes('/releases/tags/')) {
        return jsonResponse({
          id: 9,
          tag_name: 'dsh-v0.3.0-rc.1',
          name: 'v0.3.0-rc.1',
          prerelease: true,
          author: { login: 'imccyu' },
          html_url: 'https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.1',
          created_at: '2026-12-12T11:59:11Z',
          published_at: '2026-12-12T12:06:00Z',
          body: 'Full release notes here.',
          assets: [],
        })
      }
      return jsonResponse([{
        id: 9,
        tag_name: 'dsh-v0.3.0-rc.1',
        name: 'v0.3.0-rc.1',
        prerelease: true,
        author: { login: 'imccyu' },
        html_url: 'https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.1',
        created_at: '2026-12-12T11:59:11Z',
        published_at: '2026-12-12T12:06:00Z',
        body: 'Summary line.',
        assets: [],
      }], { headers: { 'x-github-request-id': 'req-2' } })
    })
    await (ctx.plugin(plugin, {})).await()

    const batch = await ctx.tools.execute({
      signal: new AbortController().signal,
      calls: [
        { type: 'tool-call', id: 'c-releases' as never, name: 'github_get', arguments: JSON.stringify({ kind: 'releases', owner: 'deepseek-ai', repo: 'deepseek-harness' }) },
        { type: 'tool-call', id: 'c-release' as never, name: 'github_get', arguments: JSON.stringify({ kind: 'release', owner: 'deepseek-ai', repo: 'deepseek-harness', tag: 'dsh-v0.3.0-rc.1' }) },
        { type: 'tool-call', id: 'c-latest' as never, name: 'github_get', arguments: JSON.stringify({ kind: 'release', owner: 'deepseek-ai', repo: 'deepseek-harness' }) },
        { type: 'tool-call', id: 'c-latest-404' as never, name: 'github_get', arguments: JSON.stringify({ kind: 'release', owner: 'deepseek-ai', repo: 'only-prerelease' }) },
        { type: 'tool-call', id: 'c-bad-tag' as never, name: 'github_get', arguments: JSON.stringify({ kind: 'release', owner: 'deepseek-ai', repo: 'deepseek-harness', tag: '../bad' }) },
      ],
    })
    const [r0, r1, r2, r3, r4] = batch.results
    expect(r0?.result.isError).toBe(false)
    if (r0 !== undefined && !r0.result.isError) {
      expect(r0.result.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('dsh-v0.3.0-rc.1') })
    }
    expect(r1?.result.isError).toBe(false)
    if (r1 !== undefined && !r1.result.isError) {
      expect(r1.result.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('Full release notes here.') })
    }
    expect(r2?.result.isError).toBe(false)
    if (r2 !== undefined && !r2.result.isError) {
      expect(r2.result.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('Latest stable release.') })
    }
    expect(r3?.result.isError).toBe(true)
    if (r3 !== undefined && r3.result.isError) {
      expect(r3.result.error.info).toEqual({ name: 'GithubError', code: 'GITHUB_NOT_FOUND' })
      expect(r3.result.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('[GITHUB_NOT_FOUND]') })
    }
    expect(r4?.result.isError).toBe(true)
    if (r4 !== undefined && r4.result.isError) {
      expect(r4.result.error.info).toEqual({ name: 'GithubError', code: 'GITHUB_BAD_REQUEST' })
      expect(r4.result.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('[GITHUB_BAD_REQUEST]') })
    }
    expect(fetchSpy).toHaveBeenCalledTimes(4)
  })

  it('exports strongly-typed GITHUB_ERROR_CODES and self-explanatory runtime hints for TLS, auth, and latest-release 404', async () => {
    expect(plugin.GITHUB_ERROR_CODES).toEqual(GITHUB_ERROR_CODES)
    expect(GITHUB_ERROR_CODES).toHaveLength(11)

    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => {
      const tlsErr = new Error('unable to verify leaf signature') as Error & { code?: string }
      tlsErr.code = 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'
      throw new TypeError('fetch failed', { cause: tlsErr })
    })
    await expect(new GithubApiProvider().repo({ owner: 'a', repo: 'b' })).rejects.toMatchObject({
      code: 'GITHUB_TLS_UNTRUSTED',
      message: expect.stringContaining('never put NODE_OPTIONS or NODE_EXTRA_CA_CERTS in ~/.dsh/.env'),
    })

    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => jsonResponse({ message: 'Bad credentials' }, { status: 401 }))
    await expect(new GithubApiProvider().search({ query: 'foo', kind: 'code', page: 1, perPage: 10 })).rejects.toMatchObject({
      code: 'GITHUB_UNAUTHORIZED',
      message: expect.stringContaining('GITHUB_TOKEN in ~/.dsh/.env'),
    })

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ message: 'Not Found' }, { status: 404 }))
    await expect(new GithubApiProvider().release({ owner: 'o', repo: 'r' })).rejects.toMatchObject({
      code: 'GITHUB_NOT_FOUND',
      message: expect.stringContaining('kind="releases"'),
    })
    const taggedErr: unknown = await new GithubApiProvider().release({ owner: 'o', repo: 'r', tag: 'v9.9.9' }).catch((err: unknown) => err)
    expect(taggedErr).toBeInstanceOf(GithubError)
    if (taggedErr instanceof GithubError) {
      expect(taggedErr.code).toBe('GITHUB_NOT_FOUND')
      expect(taggedErr.message).not.toContain('kind="releases"')
    }
  })
})

describe('v0.3.0 enhancements and regressions', () => {
  it('supports pr, pr_files (skipping lockfiles/binaries), pr_review_comments, commits, commit, compare, and tree end to end', async () => {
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
          html_url: 'https://github.com/o/r/pull/42',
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
            diff_hunk: '@@ -1,3 +1,5 @@\n+export const x = 1',
            html_url: 'https://github.com/o/r/pull/42#discussion_r99',
            created_at: '2026-12-21T11:00:00Z',
            updated_at: '2026-12-21T11:00:00Z',
            reactions: { total_count: 2 },
          },
        ], { headers: { 'x-github-request-id': 'req-rc' } })
      }
      if (u.includes('/commits/abc1234')) {
        return jsonResponse({
          sha: 'abc1234def',
          html_url: 'https://github.com/o/r/commit/abc1234def',
          author: { login: 'alice' },
          commit: { message: 'feat: cache', author: { name: 'Alice', date: '2026-12-20T10:00:00Z' } },
          parents: [{ sha: '0000000111' }],
          stats: { additions: 10, deletions: 2, total: 12 },
          files: [{ filename: 'src/cache.ts', status: 'modified', additions: 10, deletions: 2, changes: 12, patch: '@@ -1 +1 @@\n-a\n+b' }],
        })
      }
      if (u.includes('/commits?')) {
        return jsonResponse([
          { sha: 'abc1234def', html_url: 'https://github.com/o/r/commit/abc1234def', author: { login: 'alice' }, commit: { message: 'feat: cache\n\nbody', author: { date: '2026-12-20T10:00:00Z' } } },
        ], { headers: { 'x-github-request-id': 'req-cm' } })
      }
      if (u.includes('/compare/v0.2.7...main')) {
        return jsonResponse({
          status: 'ahead',
          ahead_by: 2,
          behind_by: 0,
          total_commits: 2,
          html_url: 'https://github.com/o/r/compare/v0.2.7...main',
          commits: [{ sha: 'abc1234def', html_url: 'https://github.com/o/r/commit/abc1234def', author: { login: 'alice' }, commit: { message: 'feat: cache', author: { date: '2026-12-20T10:00:00Z' } } }],
          files: [{ filename: 'src/cache.ts', status: 'added', additions: 50, deletions: 0, changes: 50, patch: '@@ -0,0 +1 @@\n+x' }],
        })
      }
      if (u.includes('/git/trees/main?recursive=1')) {
        return jsonResponse({
          sha: 'tree123',
          truncated: false,
          tree: [
            { path: 'src', type: 'tree', size: 0, sha: 't1' },
            { path: 'src/index.ts', type: 'blob', size: 120, sha: 'b1' },
            { path: 'src/deep/nested.ts', type: 'blob', size: 80, sha: 'b2' },
            { path: 'README.md', type: 'blob', size: 50, sha: 'b3' },
          ],
        })
      }
      throw new Error('unexpected url: ' + u)
    })

    await (ctx.plugin(plugin, {})).await()
    const batch = await ctx.tools.execute({
      signal: new AbortController().signal,
      calls: [
        { type: 'tool-call', id: 'c-pr' as never, name: 'github_get', arguments: JSON.stringify({ url: 'https://github.com/o/r/pull/42' }) },
        { type: 'tool-call', id: 'c-files' as never, name: 'github_get', arguments: JSON.stringify({ kind: 'pr_files', owner: 'o', repo: 'r', number: 42 }) },
        { type: 'tool-call', id: 'c-rc' as never, name: 'github_get', arguments: JSON.stringify({ kind: 'pr_review_comments', owner: 'o', repo: 'r', number: 42 }) },
        { type: 'tool-call', id: 'c-commits' as never, name: 'github_get', arguments: JSON.stringify({ kind: 'commits', owner: 'o', repo: 'r', ref: 'main', path: 'src' }) },
        { type: 'tool-call', id: 'c-commit' as never, name: 'github_get', arguments: JSON.stringify({ kind: 'commit', owner: 'o', repo: 'r', ref: 'abc1234' }) },
        { type: 'tool-call', id: 'c-cmp' as never, name: 'github_get', arguments: JSON.stringify({ url: 'https://github.com/o/r/compare/v0.2.7...main' }) },
        { type: 'tool-call', id: 'c-tree' as never, name: 'github_get', arguments: JSON.stringify({ kind: 'tree', owner: 'o', repo: 'r', ref: 'main', path: 'src', maxDepth: 1 }) },
      ],
    })
    for (const res of batch.results) {
      expect(res.result.isError).toBe(false)
    }
    const texts = batch.results.map(r => (!r.result.isError && r.result.content[0]?.type === 'text') ? r.result.content[0].text : '')
    expect(texts[0]).toContain('Branches: feat/cache (2222222) -> main (1111111)')
    expect(texts[1]).toContain('export const x = 1')
    expect(texts[1]).toContain('(patch omitted: lockfile)')
    expect(texts[1]).toContain('(patch omitted: binary)')
    expect(texts[2]).toContain('src/cache.ts:12')
    expect(texts[2]).toContain('Consider bounding byte size too.')
    expect(texts[3]).toContain('`abc1234` feat: cache')
    expect(texts[4]).toContain('Commit abc1234def')
    expect(texts[5]).toContain('Compare o/r: v0.2.7...main')
    expect(texts[6]).toContain('src/index.ts')
    expect(texts[6]).not.toContain('src/deep/nested.ts')
  })

  it('supports line-range file reads and raw media fallback for 1MB-5MB files while guarding >5MB', async () => {
    const lineOut = githubFileOutput({ path: 'a.ts', htmlUrl: 'https://github.com/o/r/blob/main/a.ts', size: 30, content: 'line1\nline2\nline3\nline4' }, 10_000, 2, 3)
    expect(lineOut.startLine).toBe(2)
    expect(lineOut.endLine).toBe(3)
    expect(lineOut.totalLines).toBe(4)
    expect(lineOut.content).toBe('L2: line2\nL3: line3')
    expect(formatFileOutput(lineOut)).toContain('lines 2-3 of 4')

    const seenAccepts: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const accept = ((init?.headers as Record<string, string>)?.accept) ?? ''
      seenAccepts.push(accept)
      if (accept === 'application/vnd.github.raw+json') {
        return new Response('alpha\nbeta\ngamma', { status: 200, headers: { 'content-length': '16' } })
      }
      return jsonResponse({ type: 'file', path: 'big.txt', size: 1_500_000, encoding: 'none', content: '', html_url: 'https://github.com/o/r/blob/main/big.txt' })
    })
    const res = await new GithubApiProvider().file({ owner: 'o', repo: 'r', path: 'big.txt' })
    expect(res.entryType).toBe('file')
    if (res.entryType === 'file') expect(res.content).toBe('alpha\nbeta\ngamma')
    expect(seenAccepts).toEqual(['application/vnd.github+json', 'application/vnd.github.raw+json'])

    vi.restoreAllMocks()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      jsonResponse({ type: 'file', path: 'huge.txt', size: 6 * 1024 * 1024, encoding: 'none', content: '' }),
    )
    await expect(new GithubApiProvider().file({ owner: 'o', repo: 'r', path: 'huge.txt' })).rejects.toMatchObject({ code: 'GITHUB_FILE_TOO_LARGE' })
  })

  it('reuses cached responses on HTTP 304 ETag hits and maps 403 remaining=0 to GITHUB_RATE_LIMITED', async () => {
    const seenIfNoneMatch: (string | undefined)[] = []
    let callCount = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      callCount++
      const headers = init?.headers as Record<string, string>
      seenIfNoneMatch.push(headers['if-none-match'])
      if (headers['if-none-match'] === '"etag-v1"') {
        return new Response(null, { status: 304 })
      }
      return jsonResponse(
        { full_name: 'o/r', html_url: 'https://github.com/o/r', stargazers_count: 77, default_branch: 'main' },
        { status: 200, headers: { etag: '"etag-v1"' } },
      )
    })

    const provider = new GithubApiProvider()
    const first = await provider.repo({ owner: 'o', repo: 'r' })
    const second = await provider.repo({ owner: 'o', repo: 'r' })
    expect(first.stars).toBe(77)
    expect(second.stars).toBe(77)
    expect(callCount).toBe(2)
    expect(seenIfNoneMatch).toEqual([undefined, '"etag-v1"'])

    vi.restoreAllMocks()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(
      { message: 'API rate limit exceeded for 1.2.3.4' },
      { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1700000000' } },
    ))
    await expect(new GithubApiProvider().repo({ owner: 'o', repo: 'r' })).rejects.toMatchObject({ code: 'GITHUB_RATE_LIMITED', statusCode: 403 })

    vi.restoreAllMocks()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(
      { message: 'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.' },
      { status: 403, headers: { 'x-ratelimit-remaining': '4999', 'retry-after': '60' } },
    ))
    await expect(new GithubApiProvider().repo({ owner: 'o', repo: 'r' })).rejects.toMatchObject({ code: 'GITHUB_RATE_LIMITED', statusCode: 403 })

    vi.restoreAllMocks()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(
      { message: 'Resource not accessible by integration' },
      { status: 403, headers: { 'x-ratelimit-remaining': '4999' } },
    ))
    await expect(new GithubApiProvider().repo({ owner: 'o', repo: 'r' })).rejects.toMatchObject({ code: 'GITHUB_FORBIDDEN', statusCode: 403 })
  })

  it('re-reads tokenFile dynamically on every request, forwards search sort/order, and validates parseGithubUrl/normalizeGitRef', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-gh-tok-'))
    const tokenFile = join(dir, 'token.txt')
    try {
      writeFileSync(tokenFile, 'tok-one\n')
      const seenAuths: string[] = []
      const seenUrls: string[] = []
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        seenUrls.push(String(input))
        seenAuths.push(((init?.headers as Record<string, string>).authorization) ?? '')
        return jsonResponse({ total_count: 0, items: [] }, { headers: { etag: '"e1"' } })
      })
      const provider = new GithubApiProvider({ tokenFile })
      await provider.search({ query: 'mcp', kind: 'repositories', sort: 'stars', order: 'desc', page: 1, perPage: 10 })
      writeFileSync(tokenFile, 'tok-two\n')
      await provider.repo({ owner: 'o', repo: 'r' })
      expect(seenAuths).toEqual(['Bearer tok-one', 'Bearer tok-two'])
      expect(seenUrls[0]).toContain('sort=stars')
      expect(seenUrls[0]).toContain('order=desc')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }

    expect(parseGithubUrl('https://github.com/o/r/blob/main/src/index.ts')).toEqual({
      kind: 'file', owner: 'o', repo: 'r', ref: 'main', path: 'src/index.ts',
    })
    expect(parseGithubUrl('https://github.com/o/r/releases/tag/v1.0.0')).toEqual({
      kind: 'release', owner: 'o', repo: 'r', tag: 'v1.0.0',
    })
    expect(() => normalizeGitRef('../bad', 'ref')).toThrow(GithubError)
    expect(() => parseGetArgs({ kind: 'file', owner: 'o', repo: 'r', path: 'a.ts', startLine: 10, endLine: 5 })).toThrow(GithubError)
    expect(parseSearchArgs({ query: 'ts', sort: 'updated', order: 'asc' }, 30)).toEqual({
      query: 'ts', kind: 'repositories', page: 1, perPage: 10, sort: 'updated', order: 'asc',
    })
    expect(formatPrOutput(mapPrData({ number: 1, title: 'T', state: 'open', user: { login: 'u' }, base: { ref: 'main', sha: '1111111' }, head: { ref: 'dev', sha: '2222222' } }))).toContain('Pull request #1: T')
    expect(formatPrFilesOutput(mapPrFilesData([], 'o', 'r', 1, 1, 20))).toContain('No changed files')
    expect(formatPrReviewCommentsOutput(mapPrReviewCommentsData([], 'o', 'r', 1, 1, 20))).toContain('No inline review comments')
    expect(formatCommitsOutput(mapCommitsData([], 'o', 'r', 1, 20))).toContain('No commits found')
    expect(formatCommitDetailOutput(mapCommitDetailData({ sha: 'abc1234', commit: { message: 'init' }, files: [] }))).toContain('Commit abc1234')
    expect(formatCompareOutput(mapCompareData({ status: 'identical', commits: [], files: [] }, 'o', 'r', 'a', 'b'))).toContain('Compare o/r: a...b')
    expect(formatTreeOutput(mapTreeData({ sha: 's', tree: [] }, 'o', 'r', 'main'))).toContain('(Empty tree)')
  })
})

describe('security hardening and rc.1 regressions', () => {
  it('fails closed when credentials target non-loopback plain HTTP while allowing HTTPS, loopback, and anonymous HTTP', async () => {
    expect(isCredentialSafeUrl(new URL('https://api.github.com/repos/o/r'))).toBe(true)
    expect(isCredentialSafeUrl(new URL('http://127.0.0.1:8080/repos/o/r'))).toBe(true)
    expect(isCredentialSafeUrl(new URL('http://localhost:8080/repos/o/r'))).toBe(true)
    expect(isCredentialSafeUrl(new URL('http://[::1]:8080/repos/o/r'))).toBe(true)
    expect(isCredentialSafeUrl(new URL('http://0.0.0.0:8080/repos/o/r'))).toBe(false)
    expect(isCredentialSafeUrl(new URL('http://proxy.example.com/repos/o/r'))).toBe(false)

    const seenAuths: Array<string | undefined> = []
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      seenAuths.push((init?.headers as Record<string, string>)?.authorization)
      return jsonResponse({ full_name: 'o/r', html_url: 'https://github.com/o/r', default_branch: 'main' })
    })

    await expect(
      new GithubApiProvider({ baseUrl: 'http://proxy.example.com', token: 'ghp_secret' }).repo({ owner: 'o', repo: 'r' }),
    ).rejects.toMatchObject({
      code: 'GITHUB_BAD_REQUEST',
      message: expect.stringContaining('non-loopback plain HTTP'),
    })
    expect(spy).not.toHaveBeenCalled()

    await new GithubApiProvider({ baseUrl: 'http://proxy.example.com' }).repo({ owner: 'o', repo: 'r' })
    await new GithubApiProvider({ baseUrl: 'http://127.0.0.1:18080', token: 'ghp_secret' }).repo({ owner: 'o', repo: 'r' })
    await new GithubApiProvider({ baseUrl: 'http://[::1]:18080', token: 'ghp_secret' }).repo({ owner: 'o', repo: 'r' })
    expect(seenAuths).toEqual([undefined, 'Bearer ghp_secret', 'Bearer ghp_secret'])
  })

  it('enforces GITHUB_JSON_RESPONSE_MAX_BYTES streaming ceiling and cancels oversized response bodies', async () => {
    let headerOversizeCancelled = false
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(64))
        },
        cancel() {
          headerOversizeCancelled = true
        },
      })
      return new Response(stream, {
        status: 200,
        headers: { 'content-length': String(GITHUB_JSON_RESPONSE_MAX_BYTES + 1) },
      })
    })
    await expect(new GithubApiProvider().repo({ owner: 'o', repo: 'r' })).rejects.toMatchObject({ code: 'GITHUB_BAD_RESPONSE' })
    expect(headerOversizeCancelled).toBe(true)

    vi.restoreAllMocks()
    let streamOversizeCancelled = false
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      let sent = 0
      const chunk = new Uint8Array(5 * 1024 * 1024)
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          sent += chunk.byteLength
          controller.enqueue(chunk)
          if (sent > GITHUB_JSON_RESPONSE_MAX_BYTES + chunk.byteLength) controller.close()
        },
        cancel() {
          streamOversizeCancelled = true
        },
      })
      return new Response(stream, { status: 200 })
    })
    await expect(new GithubApiProvider().repo({ owner: 'o', repo: 'r' })).rejects.toMatchObject({ code: 'GITHUB_BAD_RESPONSE' })
    expect(streamOversizeCancelled).toBe(true)
  })

  it('restricts parseGithubUrl to github.com by default and supports explicit GHE allowedHosts', () => {
    expect(parseGithubUrl('https://www.github.com/o/r/pull/42')).toEqual({
      kind: 'pr', owner: 'o', repo: 'r', number: 42,
    })
    expect(() => parseGithubUrl('https://evil.example.com/o/r')).toThrow(GithubError)
    expect(() => parseGithubUrl('https://github.enterprise.local/o/r/blob/main/a.ts')).toThrow(GithubError)
    expect(parseGithubUrl('https://github.enterprise.local/o/r/blob/main/a.ts', {
      allowedHosts: ['GitHub.Enterprise.Local'],
    })).toEqual({
      kind: 'file', owner: 'o', repo: 'r', ref: 'main', path: 'a.ts',
    })
  })

  it('falls back to raw streaming on HTTP 403 too_large from /contents and rejects invalid ref in file()', async () => {
    const seenAccepts: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const accept = ((init?.headers as Record<string, string>)?.accept) ?? ''
      seenAccepts.push(accept)
      if (accept === 'application/vnd.github.raw+json') {
        return new Response('large-body-line-1\nlarge-body-line-2', { status: 200 })
      }
      return jsonResponse({
        message: 'This API returns blobs up to 1 MB in size. The requested blob is too large to fetch via the API.',
        errors: [{ resource: 'Blob', field: 'data', code: 'too_large' }],
      }, { status: 403 })
    })
    const res = await new GithubApiProvider().file({ owner: 'o', repo: 'r', path: 'docs/huge.md', ref: 'main' })
    expect(res.entryType).toBe('file')
    if (res.entryType === 'file') expect(res.content).toBe('large-body-line-1\nlarge-body-line-2')
    expect(seenAccepts).toEqual(['application/vnd.github+json', 'application/vnd.github.raw+json'])

    vi.restoreAllMocks()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const accept = ((init?.headers as Record<string, string>)?.accept) ?? ''
      if (accept === 'application/vnd.github.raw+json') {
        return new Response('x', { status: 200, headers: { 'content-length': String(GITHUB_RAW_FILE_MAX_BYTES + 1) } })
      }
      return jsonResponse({ message: 'too large', errors: [{ code: 'too_large' }] }, { status: 403 })
    })
    await expect(new GithubApiProvider().file({ owner: 'o', repo: 'r', path: 'docs/over5mb.md' })).rejects.toMatchObject({
      code: 'GITHUB_FILE_TOO_LARGE',
    })

    vi.restoreAllMocks()
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    await expect(new GithubApiProvider().file({ owner: 'o', repo: 'r', path: 'a.ts', ref: '../bad' })).rejects.toMatchObject({
      code: 'GITHUB_BAD_REQUEST',
    })
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe('v0.3.2 hardening, GHE config, and DSH native integrations', () => {
  it('enforces 1 MiB streaming ceiling on non-2xx JSON error responses and cancels oversized streams', async () => {
    let headerCancelled = false
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(new Uint8Array(64)) },
        cancel() { headerCancelled = true },
      })
      return new Response(stream, {
        status: 500,
        headers: { 'content-length': String(GITHUB_ERROR_BODY_MAX_BYTES + 1) },
      })
    })
    await expect(new GithubApiProvider().repo({ owner: 'o', repo: 'r' })).rejects.toMatchObject({
      code: 'GITHUB_BAD_RESPONSE',
      statusCode: 500,
    })
    expect(headerCancelled).toBe(true)

    vi.restoreAllMocks()
    let chunkedCancelled = false
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      let sent = 0
      const chunk = new Uint8Array(512 * 1024)
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          sent += chunk.byteLength
          controller.enqueue(chunk)
          if (sent > GITHUB_ERROR_BODY_MAX_BYTES + chunk.byteLength) controller.close()
        },
        cancel() { chunkedCancelled = true },
      })
      return new Response(stream, { status: 502 })
    })
    await expect(new GithubApiProvider().repo({ owner: 'o', repo: 'r' })).rejects.toMatchObject({
      code: 'GITHUB_BAD_RESPONSE',
      statusCode: 502,
    })
    expect(chunkedCancelled).toBe(true)
  })

  it('expands ~/ in tokenFile, caps tokenFile at 4 KiB, and rejects multiline/non-ASCII tokens', async () => {
    expect(expandTildePath('~')).toBe(homedir())
    expect(expandTildePath('~/.dsh/github-token.txt')).toBe(join(homedir(), '.dsh/github-token.txt'))
    expect(expandTildePath('~\\sub\\token.txt')).toBe(join(homedir(), 'sub\\token.txt'))
    expect(expandTildePath('/abs/token.txt')).toBe('/abs/token.txt')

    const dir = mkdtempSync(join(tmpdir(), 'dsh-gh-tok-guard-'))
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ full_name: 'o/r', html_url: 'https://github.com/o/r' }))
    try {
      const hugeFile = join(dir, 'huge.txt')
      writeFileSync(hugeFile, 'a'.repeat(GITHUB_TOKEN_FILE_MAX_BYTES + 1))
      await expect(new GithubApiProvider({ tokenFile: hugeFile }).repo({ owner: 'o', repo: 'r' })).rejects.toMatchObject({
        code: 'GITHUB_BAD_REQUEST',
        message: expect.stringContaining('4096 bytes'),
      })

      const multiLineFile = join(dir, 'multi.txt')
      writeFileSync(multiLineFile, 'ghp_line1\nghp_line2\n')
      await expect(new GithubApiProvider({ tokenFile: multiLineFile }).repo({ owner: 'o', repo: 'r' })).rejects.toMatchObject({
        code: 'GITHUB_BAD_REQUEST',
        message: expect.stringContaining('single-line printable ASCII'),
      })

      await expect(new GithubApiProvider({ token: 'ghp_bad token' }).repo({ owner: 'o', repo: 'r' })).rejects.toMatchObject({
        code: 'GITHUB_BAD_REQUEST',
      })
      await expect(new GithubApiProvider({ token: 'ghp_中文' }).repo({ owner: 'o', repo: 'r' })).rejects.toMatchObject({
        code: 'GITHUB_BAD_REQUEST',
      })
      expect(fetchSpy).not.toHaveBeenCalled()

      const blankFile = join(dir, 'blank.txt')
      writeFileSync(blankFile, '   \r\n  ')
      const repo = await new GithubApiProvider({ tokenFile: blankFile }).repo({ owner: 'o', repo: 'r' })
      expect(repo.fullName).toBe('o/r')
      expect(fetchSpy).toHaveBeenCalledTimes(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('surfaces same-origin HTTPS redirect path hints while withholding cross-origin or HTTP downgrade targets', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => new Response('moved', {
      status: 301,
      headers: { location: 'https://api.github.com/repos/new-org/new-repo?secret=1' },
    }))
    await expect(new GithubApiProvider().repo({ owner: 'old-org', repo: 'old-repo' })).rejects.toMatchObject({
      code: 'GITHUB_REDIRECT_REFUSED',
      statusCode: 301,
      message: expect.stringContaining('same-origin target: /repos/new-org/new-repo'),
    })

    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => new Response('moved', {
      status: 302,
      headers: { location: 'https://evil.example/steal?tok=1' },
    }))
    const crossErr: unknown = await new GithubApiProvider().repo({ owner: 'o', repo: 'r' }).catch((e: unknown) => e)
    expect(crossErr).toBeInstanceOf(GithubError)
    if (crossErr instanceof GithubError) {
      expect(crossErr.code).toBe('GITHUB_REDIRECT_REFUSED')
      expect(crossErr.message).not.toContain('evil.example')
      expect(crossErr.message).not.toContain('steal')
    }

    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => new Response('moved', {
      status: 307,
      headers: { location: 'http://api.github.com/repos/downgrade/repo' },
    }))
    const downgradeErr: unknown = await new GithubApiProvider().repo({ owner: 'o', repo: 'r' }).catch((e: unknown) => e)
    expect(downgradeErr).toBeInstanceOf(GithubError)
    if (downgradeErr instanceof GithubError) {
      expect(downgradeErr.code).toBe('GITHUB_REDIRECT_REFUSED')
      expect(downgradeErr.message).not.toContain('downgrade')
    }
  })

  it('decodes UTF-16 LE/BE BOM text files via base64 and raw fallback while keeping genuine binaries omitted', async () => {
    const sample = 'Hello UTF-16 世界'
    const leBody = Buffer.from(sample, 'utf16le')
    const leWithBom = Buffer.concat([Buffer.from([0xff, 0xfe]), leBody])
    const beBody = Buffer.from(leBody)
    beBody.swap16()
    const beWithBom = Buffer.concat([Buffer.from([0xfe, 0xff]), beBody])

    const decodedLe = mapFileData({ path: 'win.rc', size: leWithBom.length, content: leWithBom.toString('base64') }, 'o', 'r')
    expect(decodedLe.isBinary).toBeUndefined()
    expect(decodedLe.content).toBe(sample)

    const decodedBe = mapFileData({ path: 'be.sql', size: beWithBom.length, content: beWithBom.toString('base64') }, 'o', 'r')
    expect(decodedBe.isBinary).toBeUndefined()
    expect(decodedBe.content).toBe(sample)

    const utf32Le = Buffer.from([0xff, 0xfe, 0x00, 0x00, 0x41, 0x00, 0x00, 0x00])
    expect(mapFileData({ path: 'bin32.dat', size: utf32Le.length, content: utf32Le.toString('base64') }, 'o', 'r').isBinary).toBe(true)

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const accept = ((init?.headers as Record<string, string>)?.accept) ?? ''
      if (accept === 'application/vnd.github.raw+json') {
        return new Response(leWithBom, { status: 200 })
      }
      return jsonResponse({ message: 'too large', errors: [{ code: 'too_large' }] }, { status: 403 })
    })
    const rawRes = await new GithubApiProvider().file({ owner: 'o', repo: 'r', path: 'large.reg' })
    expect(rawRes.entryType).toBe('file')
    if (rawRes.entryType === 'file') {
      expect(rawRes.isBinary).toBeUndefined()
      expect(rawRes.content).toBe(sample)
    }
  })

  it('parses #L line anchors on blob URLs and validates ref/control chars across file, dir, tag, and path', () => {
    expect(parseGithubUrl('https://github.com/o/r/blob/main/src/a.ts#L10-L25')).toEqual({
      kind: 'file', owner: 'o', repo: 'r', ref: 'main', path: 'src/a.ts', startLine: 10, endLine: 25,
    })
    expect(parseGithubUrl('https://github.com/o/r/blob/main/src/a.ts#L42')).toEqual({
      kind: 'file', owner: 'o', repo: 'r', ref: 'main', path: 'src/a.ts', startLine: 42, endLine: 42,
    })
    expect(() => parseGithubUrl('https://github.com/o/r/blob/main/src/a.ts#L25-L10')).toThrow(GithubError)

    expect(parseGetArgs({ url: 'https://github.com/o/r/blob/main/src/a.ts#L10-L25' })).toEqual({
      kind: 'file', owner: 'o', repo: 'r', ref: 'main', path: 'src/a.ts', startLine: 10, endLine: 25,
    })
    expect(parseGetArgs({ url: 'https://github.com/o/r/blob/main/src/a.ts#L10-L25', startLine: 30 })).toEqual({
      kind: 'file', owner: 'o', repo: 'r', ref: 'main', path: 'src/a.ts', startLine: 30,
    })

    expect(() => parseGetArgs({ kind: 'file', owner: 'o', repo: 'r', path: 'a.ts', ref: '../bad' })).toThrow(GithubError)
    expect(() => parseGetArgs({ kind: 'dir', owner: 'o', repo: 'r', path: 'src', ref: 'main\x00evil' })).toThrow(GithubError)
    expect(() => normalizeRepoPath('src\\evil.ts')).toThrow(GithubError)
    expect(() => normalizeRepoPath('src/a\x00b.ts')).toThrow(GithubError)
    expect(() => normalizeReleaseTag('v1.0.0\x00bad')).toThrow(GithubError)
    expect(() => normalizeGitRef('main\x07bell', 'ref')).toThrow(GithubError)
  })

  it('threads Config.allowedUrlHosts end-to-end and preserves GHE origin on 403 too_large raw fallback', async () => {
    expect(inferWebOriginFromBaseUrl('https://api.github.com')).toBe('https://github.com')
    expect(inferWebOriginFromBaseUrl('https://gh-proxy.com/https://api.github.com')).toBe('https://github.com')
    expect(inferWebOriginFromBaseUrl('https://ghe.corp.example/api/v3')).toBe('https://ghe.corp.example')
    expect(inferWebOriginFromBaseUrl('https://api.ghe.corp.example')).toBe('https://ghe.corp.example')

    const ctx = await createTestContext()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const accept = ((init?.headers as Record<string, string>)?.accept) ?? ''
      if (accept === 'application/vnd.github.raw+json') {
        return new Response('line1\nline2\nline3\nline4', { status: 200 })
      }
      return jsonResponse({ message: 'too large', errors: [{ code: 'too_large' }] }, { status: 403 })
    })
    await (ctx.plugin(plugin, {
      baseUrl: 'https://ghe.corp.example/api/v3',
      allowedUrlHosts: ['ghe.corp.example'],
    })).await()

    const batch = await ctx.tools.execute({
      signal: new AbortController().signal,
      calls: [
        { type: 'tool-call', id: 'c-ghe-ok' as never, name: 'github_get', arguments: JSON.stringify({ url: 'https://ghe.corp.example/o/r/blob/main/big.txt#L2-L3' }) },
        { type: 'tool-call', id: 'c-ghe-deny' as never, name: 'github_get', arguments: JSON.stringify({ url: 'https://other.corp.example/o/r' }) },
      ],
    })
    expect(batch.results[0]?.result.isError).toBe(false)
    if (batch.results[0] !== undefined && !batch.results[0].result.isError && batch.results[0].result.content[0]?.type === 'text') {
      const text = batch.results[0].result.content[0].text
      expect(text).toContain('https://ghe.corp.example/o/r/blob/main/big.txt')
      expect(text).toContain('L2: line2\nL3: line3')
    }
    expect(batch.results[1]?.result.isError).toBe(true)
    if (batch.results[1] !== undefined && batch.results[1].result.isError) {
      expect(batch.results[1].result.error.info?.code).toBe('GITHUB_BAD_REQUEST')
    }
  })

  it('registers bundled plugin-tool-github skill on optional ctx.skills at rank 600 (including late mount and dispose)', async () => {
    const ctx = await createTestContext()
    const fork = ctx.plugin(plugin, {})
    await fork.await()

    let registeredProvider: {
      name: string
      list: (opts: { signal?: AbortSignal }) => Promise<{ candidates: Array<Record<string, unknown>>; complete: boolean }>
      get: (candidate: Record<string, unknown>, opts: { signal?: AbortSignal }) => Promise<Record<string, unknown> | undefined>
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
    expect(registeredProvider?.name).toBe('dsh-plugin-github')

    const listed = await registeredProvider!.list({})
    expect(listed.complete).toBe(true)
    expect(listed.candidates).toHaveLength(1)
    expect(listed.candidates[0]).toMatchObject({
      name: 'plugin-tool-github',
      provider: 'dsh-plugin-github',
      source: 'bundled',
      rank: 600,
    })

    const loaded = await registeredProvider!.get(listed.candidates[0]!, {})
    expect(loaded).toBeDefined()
    expect(String(loaded?.content)).toContain('github_search')
    expect(String(loaded?.content)).toContain('api.github.com')

    await fork.dispose()
    expect(disposed).toBe(true)
  })

  it('resolves tokens from optional ctx.credentials ahead of process.env and clears ETag cache on plugin dispose', async () => {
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

      const fork = ctx.plugin(plugin, { tokenEnv: envKey })
      await fork.await()

      await ctx.tools.execute({
        signal: new AbortController().signal,
        calls: [{ type: 'tool-call', id: 'c1' as never, name: 'github_get', arguments: JSON.stringify({ kind: 'repo', owner: 'o', repo: 'r' }) }],
      })
      storedValue = undefined
      await ctx.tools.execute({
        signal: new AbortController().signal,
        calls: [{ type: 'tool-call', id: 'c2' as never, name: 'github_get', arguments: JSON.stringify({ kind: 'repo', owner: 'o', repo: 'r' }) }],
      })
      expect(seenAuths).toEqual(['Bearer ghp_from_credentials_store', 'Bearer ghp_from_env_old'])
      expect(seenIfNoneMatch).toEqual([undefined, undefined])

      await fork.dispose()
      const fork2 = ctx.plugin(plugin, { tokenEnv: envKey })
      await fork2.await()
      await ctx.tools.execute({
        signal: new AbortController().signal,
        calls: [{ type: 'tool-call', id: 'c3' as never, name: 'github_get', arguments: JSON.stringify({ kind: 'repo', owner: 'o', repo: 'r' }) }],
      })
      expect(seenIfNoneMatch[2]).toBeUndefined()
      await fork2.dispose()
    } finally {
      delete process.env[envKey]
    }
  })

  it('rejects non-loopback plain HTTP with credentials on raw streaming fallback while allowing anonymous HTTP raw fallback', async () => {
    let calls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      calls++
      const accept = ((init?.headers as Record<string, string>)?.accept) ?? ''
      if (accept === 'application/vnd.github.raw+json') {
        return new Response('raw-ok', { status: 200 })
      }
      return jsonResponse({ type: 'file', path: 'big.txt', size: 1_500_000, encoding: 'none', content: '' })
    })

    const anonRes = await new GithubApiProvider({ baseUrl: 'http://proxy.example.com' }).file({ owner: 'o', repo: 'r', path: 'big.txt' })
    expect(anonRes.entryType).toBe('file')
    if (anonRes.entryType === 'file') expect(anonRes.content).toBe('raw-ok')
    expect(calls).toBe(2)

    await expect(
      new GithubApiProvider({ baseUrl: 'http://proxy.example.com', token: 'ghp_secret' }).file({ owner: 'o', repo: 'r', path: 'big.txt' }),
    ).rejects.toMatchObject({ code: 'GITHUB_BAD_REQUEST' })
    expect(calls).toBe(2)
  })
})
