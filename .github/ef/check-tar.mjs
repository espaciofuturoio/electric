#!/usr/bin/env node
// Fails when pnpm-lock.yaml resolves the `tar` that e2b pulls into the agents-server image below 8.0.0.
// No dependencies: it reads the lockfile text, so it runs before any install (first job of ef-fork-images.yml).
//
// Why 8.0.0: the 18 node-tar advisories of 2026-12-02 (GHSA-25mm-r35j-6hgm … GHSA-wpwg-r92p-fjjh, fleet:TAR-ELECTRIC) have no
// 7.x fix; the first patched version is 8.0.0. The path is agents-server → agents-runtime → e2b (an optional peer pnpm
// auto-installs) → tar. e2b only calls tar's `create`, so the override is scoped (`e2b>tar` in package.json): other
// workspace tools (node-gyp, @expo/cli, electron-builder) keep tar 7, and tar 8 needs Node >= 22 like the image.
//
// Usage: node .github/ef/check-tar.mjs [path/to/pnpm-lock.yaml]
import { readFileSync } from 'node:fs'

const lockPath = process.argv[2] ?? `pnpm-lock.yaml`
const full = readFileSync(lockPath, `utf8`)
// Only the `snapshots:` section lists dependencies (`packages:` has the same keys with resolution and engines only).
const at = full.indexOf(`\nsnapshots:\n`)
if (at < 0) {
  console.error(
    `::error::no snapshots section in ${lockPath}: the lockfile format changed, fix this check`
  )
  process.exit(2)
}
const text = full.slice(at)

// The snapshot of every e2b version: `  e2b@<v>:` followed by its indented block, which names `tar: <v>`.
const blocks = [
  ...text.matchAll(
    /^ {2}'?e2b@\d+\.\d+\.\d+[^\n]*:\n((?: {4}[^\n]*\n| {6}[^\n]*\n)+)/gm
  ),
]
if (blocks.length === 0) {
  console.error(
    `::error::no e2b snapshot found in ${lockPath}: the lockfile format changed, fix this check`
  )
  process.exit(2)
}
const bad = []
for (const [, body] of blocks) {
  const m = body.match(/^ {6}tar: (\d+)\.(\d+)\.(\d+)/m)
  if (!m) {
    console.error(
      `::error::an e2b snapshot in ${lockPath} names no tar: fix this check`
    )
    process.exit(2)
  }
  if (Number(m[1]) < 8)
    bad.push(`e2b → tar ${m[1]}.${m[2]}.${m[3]} (need >= 8.0.0)`)
}
if (bad.length > 0) {
  console.error(
    `::error::${lockPath} resolves tar below the advisory floor: ${bad.join(`; `)}. ` +
      `Keep the "e2b>tar" override in package.json and run pnpm install --lockfile-only.`
  )
  process.exit(1)
}
console.log(`tar ok: e2b resolves tar >= 8.0.0`)
