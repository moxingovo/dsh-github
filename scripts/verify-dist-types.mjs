#!/usr/bin/env node
/**
 * Verify that the emitted `lib/index.d.ts` and its relative `.js` declaration
 * specifiers resolve cleanly for an external TypeScript consumer using real
 * `package.json` resolution under `module: "NodeNext"`, `moduleResolution: "NodeNext"`,
 * and `skipLibCheck: false` (so broken `.d.ts` imports or invalid types fail fast).
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const repoRoot = resolve(import.meta.dirname, '..')
const tscBin = join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc')
const workDir = mkdtempSync(join(tmpdir(), 'dsh-github-nodenext-'))
const linkDir = join(workDir, 'node_modules', 'dsh-plugin-github')

try {
  mkdirSync(join(workDir, 'node_modules'), { recursive: true })
  symlinkSync(repoRoot, linkDir, process.platform === 'win32' ? 'junction' : 'dir')

  writeFileSync(join(workDir, 'package.json'), JSON.stringify({ name: 'dsh-github-dts-check', type: 'module' }, null, 2))
  writeFileSync(
    join(workDir, 'tsconfig.json'),
    JSON.stringify(
      {
        compilerOptions: {
          target: 'es2024',
          module: 'nodenext',
          moduleResolution: 'nodenext',
          strict: true,
          noEmit: true,
          skipLibCheck: false,
        },
        include: ['consumer.ts'],
      },
      null,
      2,
    ),
  )
  writeFileSync(
    join(workDir, 'consumer.ts'),
    [
      'import {',
      '  apply,',
      '  Config,',
      '  DEFAULT_GITHUB_TOOL_TIMEOUT_MS,',
      '  GITHUB_ERROR_CODES,',
      '  GithubApiProvider,',
      '  GithubError,',
      '  formatCommitsOutput,',
      '  formatIssueCommentsOutput,',
      '  formatPrReviewCommentsOutput,',
      '  parseGithubUrl,',
      '  type Config as PluginConfig,',
      '  type GithubApiProviderOptions,',
      '  type GithubErrorCode,',
      '  type GithubFileOutput,',
      '  type ParsedGithubUrl,',
      "} from 'dsh-plugin-github'",
      '',
      'type AssertNotAny<T> = 0 extends (1 & T) ? never : T',
      'const _apply: AssertNotAny<typeof apply> = apply',
      'const _configCtor: AssertNotAny<typeof Config> = Config',
      'const _providerCtor: AssertNotAny<typeof GithubApiProvider> = GithubApiProvider',
      'const _errorCtor: AssertNotAny<typeof GithubError> = GithubError',
      'const options: AssertNotAny<GithubApiProviderOptions> = {',
      '  requestTimeoutMs: 5_000,',
      '  tokenResolver: async () => ({ token: "ghp_test", source: "env" }),',
      '}',
      'const provider = new _providerCtor(options)',
      'const parsed: AssertNotAny<ParsedGithubUrl> = parseGithubUrl("https://github.com/o/r")',
      'const code: AssertNotAny<GithubErrorCode> = GITHUB_ERROR_CODES[0]',
      'const error = new _errorCtor("boom", code)',
      'const config: AssertNotAny<PluginConfig> = _configCtor({ timeoutMs: DEFAULT_GITHUB_TOOL_TIMEOUT_MS })',
      'const sizeOf = (file: AssertNotAny<GithubFileOutput>): number => file.size',
      'void _apply',
      'void provider',
      'void parsed',
      'void error',
      'void config',
      'void sizeOf',
      'void formatCommitsOutput',
      'void formatIssueCommentsOutput',
      'void formatPrReviewCommentsOutput',
      '',
    ].join('\n'),
  )

  const res = spawnSync(process.execPath, [tscBin, '-p', join(workDir, 'tsconfig.json')], {
    encoding: 'utf8',
    stdio: 'pipe',
  })
  if (res.status !== 0) {
    if (res.stdout) process.stderr.write(res.stdout)
    if (res.stderr) process.stderr.write(res.stderr)
    process.exit(res.status ?? 1)
  }
  console.log('verify-dist-types: strict NodeNext consumer typecheck (skipLibCheck=false) of package dsh-plugin-github passed.')
} finally {
  if (existsSync(linkDir)) {
    rmSync(linkDir, { recursive: false, force: true })
  }
  rmSync(workDir, { recursive: true, force: true })
}
