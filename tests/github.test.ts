/** dsh-github plugin tests against the published @deepseek-ai peer deps. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition, ToolRegistry } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GithubApiProvider, buildApiUrl, mapContentData, mapFileData, mapIssueCommentsData, mapIssueData, mapRepoData, mapSearchData, normalizeRepoPath } from '../src/provider.ts'
import { GithubError } from '../src/types.ts'
import { formatDirOutput, formatFileOutput, formatIssueCommentsOutput, formatIssueOutput, formatRepoOutput, formatSearchOutput, githubFileOutput, parseGetArgs, parseSearchArgs, safeSlice } from '../src/tools.ts'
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
      files: string[]
      engines?: { dsh?: string; node?: string }
    }
    const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as {
      version?: string
      packages?: Record<string, { version?: string }>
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
    expect(pkg.engines?.dsh).toContain('<0.4.0-0')
    expect(pkg.engines?.node).toBeDefined()
    expect(skill).toContain(pkg.version)
    expect(readmeEn).toContain(pkg.version)
    expect(readmeZh).toContain(pkg.version)
    expect(readmeEn).not.toContain('](RELEASE.md)')
    expect(readmeEn).not.toContain('](LICENSE)')
    expect(releaseDoc).not.toContain('C:\\Users\\')
    expect(releaseDoc).not.toMatch(/^\s*git add \.\s*$/m)
    expect(pkg.files).toContain('README.md')
    expect(pkg.files).not.toContain('README.zh.md')
    expect(readmeEn).not.toContain('plugin-web-github')
    expect(readmeZh).not.toContain('plugin-web-github')
    expect(readmeEn).toContain('GITHUB_RATE_LIMITED')
    expect(readmeEn).toContain('GITHUB_BAD_REQUEST')
    expect(readmeZh).toContain('GITHUB_RATE_LIMITED')
    expect(readmeZh).toContain('GITHUB_BAD_REQUEST')
    expect(ciYml).toContain('node-version: 24')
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
      body: { cancel: () => Promise.reject(new Error('cancel failed')) },
      text: () => Promise.reject(Object.assign(new Error('stream dropped'), { code: 'ECONNRESET' })),
    }) as unknown as Response)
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
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ({
      status: 200,
      headers: new Headers(),
      text: () => {
        ac.abort(new DOMException('aborted mid-body', 'AbortError'))
        return Promise.reject(ac.signal.reason)
      },
    }) as unknown as Response)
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
