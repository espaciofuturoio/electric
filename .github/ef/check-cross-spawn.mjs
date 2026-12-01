#!/usr/bin/env node
// Fails when pnpm-lock.yaml resolves a cross-spawn below its fixed floor. No dependencies: it reads the lockfile text,
// so it runs before any install (the first job of ef-fork-images.yml, before an image is built).
//
// Floors (fleet:SEC-CROSS-SPAWN, 2026-12-01):
//   7.x >= 7.1.1  GHSA-ghv9-86vm-4v8m (batch-file command injection, fixed 7.1.0) and GHSA-w3gc-668g-rf8f (7.1.0 still
//                 missed a batch file whose command was quoted or had a space, fixed 7.1.1); GHSA-m6qr-m48x-3xhh (7.0.4+, 7.1.0).
//   6.x >= 6.0.8  same two, backported.
//   >= 8 is fine; anything older than 6 has no fix and fails.
// All of them affect Windows only, and the images are Linux: the floor keeps the radar green and the lockfile honest.
//
// Usage: node .github/ef/check-cross-spawn.mjs [path/to/pnpm-lock.yaml]
import { readFileSync } from 'node:fs'

const floors = new Map([
  [6, [6, 0, 8]],
  [7, [7, 1, 1]],
])

const lockPath = process.argv[2] ?? `pnpm-lock.yaml`
const text = readFileSync(lockPath, `utf8`)

// A package entry is a two-space-indented key `  cross-spawn@<version>:` (the same key appears once under `packages:`
// and once under `snapshots:`). A `cross-spawn@<range>: <range>` line under `overrides:` has a value, so it is skipped.
const found = new Set()
for (const m of text.matchAll(
  /^ {2}'?cross-spawn@(\d+\.\d+\.\d+)(?:\([^)]*\))?'?:$/gm
))
  found.add(m[1])

const lt = (a, b) => {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i]
  return false
}

const bad = []
for (const version of found) {
  const parts = version.split(`.`).map(Number)
  const floor = floors.get(parts[0])
  if (parts[0] >= 8) continue
  if (!floor || lt(parts, floor)) bad.push(version)
}

if (found.size === 0) {
  console.error(
    `::error::no cross-spawn entry found in ${lockPath}: the lockfile format changed, fix this check`
  )
  process.exit(2)
}
if (bad.length > 0) {
  console.error(
    `::error::${lockPath} resolves cross-spawn ${bad.join(`, `)} (floors: 6.x >= 6.0.8, 7.x >= 7.1.1). ` +
      `Raise the cross-spawn override in package.json and run pnpm install --lockfile-only.`
  )
  process.exit(1)
}
console.log(
  `cross-spawn ${[...found].sort().join(`, `)}: at or above the floors`
)
