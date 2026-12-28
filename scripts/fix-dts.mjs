#!/usr/bin/env node
/**
 * Rewrite relative `.ts` import/export extensions inside emitted `lib/*.d.ts` files
 * to `.js` so published TypeScript declarations resolve cleanly under Node16/NodeNext
 * without breaking direct `.ts` execution in sibling Node 24 test harnesses.
 */

import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const libDir = join(import.meta.dirname, '..', 'lib')
const RELATIVE_TS_SPECIFIER = /((?:from|import)\s*\(?\s*['"])(\.\.?\/[^'"]+?)(?<!\.d)\.ts(['"])/g
const LINGERING_TS_SPECIFIER = /(?:from|import)\s*\(?\s*['"]\.\.?\/[^'"]+?(?<!\.d)\.ts['"]/

let rewrittenFiles = 0
for (const entry of readdirSync(libDir, { recursive: true })) {
  if (typeof entry !== 'string' || !entry.endsWith('.d.ts')) continue
  const filePath = join(libDir, entry)
  const before = readFileSync(filePath, 'utf8')
  const after = before.replace(RELATIVE_TS_SPECIFIER, '$1$2.js$3')
  if (LINGERING_TS_SPECIFIER.test(after)) {
    throw new Error(`fix-dts: lingering .ts declaration specifier in ${entry}`)
  }
  if (after !== before) {
    writeFileSync(filePath, after, 'utf8')
    rewrittenFiles++
  }
}

console.log(`fix-dts: verified lib/*.d.ts (${rewrittenFiles} file(s) rewritten).`)
