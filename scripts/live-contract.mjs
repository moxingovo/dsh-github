#!/usr/bin/env node
/**
 * Optional live GitHub REST API contract smoke test against real public repos.
 * Opt-in only: run with `LIVE_GITHUB_TEST=1 node scripts/live-contract.mjs` or `npm run test:live`.
 * Never executes during offline `npm test`.
 */

import assert from 'node:assert/strict'
import { GithubApiProvider, GithubError } from '../lib/index.js'

const enabled = process.env.LIVE_GITHUB_TEST === '1' || process.argv.includes('--live')
if (!enabled) {
  console.log('Skipping live GitHub contract smoke test (pass --live or set LIVE_GITHUB_TEST=1 to run).')
  process.exit(0)
}

const provider = new GithubApiProvider({
  tokenEnv: 'GITHUB_TOKEN',
  userAgent: 'dsh-github-live-contract',
})

async function run() {
  const observations = []
  const origFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const hdrs = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
    const ifNoneMatch = hdrs.get('if-none-match')
    const url = input instanceof Request ? input.url : String(input)
    const res = await origFetch(input, init)
    observations.push({ url, ifNoneMatch, status: res.status })
    return res
  }

  try {
    console.log('1/6 repo metadata (deepseek-ai/deepseek-harness)...')
    const repo = await provider.repo({ owner: 'deepseek-ai', repo: 'deepseek-harness' })
    assert.equal(repo.fullName, 'deepseek-ai/deepseek-harness')
    assert.ok(repo.defaultBranch.length > 0)

    console.log('2/6 conditional ETag/304 repeat read...')
    const repoAgain = await provider.repo({ owner: 'deepseek-ai', repo: 'deepseek-harness' })
    assert.equal(repoAgain.fullName, repo.fullName)
    const secondObs = observations.at(-1)
    assert.ok(secondObs && typeof secondObs.ifNoneMatch === 'string' && secondObs.ifNoneMatch.length > 0, 'expected If-None-Match header on repeat read')
    assert.equal(secondObs.status, 304, `expected HTTP 304 on repeat read, got ${secondObs.status}`)

    console.log('3/6 recursive tree (maxDepth=1)...')
    const tree = await provider.tree({ owner: 'deepseek-ai', repo: 'deepseek-harness', ref: repo.defaultBranch, maxDepth: 1 })
    assert.ok(tree.entries.length > 0)

    console.log('4/6 file read (package.json)...')
    const file = await provider.file({ owner: 'deepseek-ai', repo: 'deepseek-harness', path: 'package.json', ref: repo.defaultBranch })
    assert.equal(file.entryType, 'file')
    if (file.entryType === 'file') {
      assert.ok(file.content.includes('deepseek'))
    }

    console.log('5/6 releases listing...')
    const releases = await provider.releases({ owner: 'deepseek-ai', repo: 'deepseek-harness', page: 1, perPage: 3 })
    assert.ok(releases.items.length > 0)

    console.log('6/6 404 structured error mapping...')
    await assert.rejects(
      () => provider.repo({ owner: 'deepseek-ai', repo: 'definitely-nonexistent-repo-contract-check-404' }),
      (err) => err instanceof GithubError && err.code === 'GITHUB_NOT_FOUND',
    )

    console.log('All 6 live GitHub API contract checks passed (verified real HTTP 304 ETag hit).')
  } finally {
    globalThis.fetch = origFetch
  }
}

run().catch((err) => {
  console.error('Live contract test failed:', err)
  process.exit(1)
})
