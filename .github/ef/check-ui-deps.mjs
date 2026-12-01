#!/usr/bin/env node
// Fails when pnpm-lock.yaml resolves seroval or nanoid below the floor of the agents-server-ui advisories.
// No dependencies: it reads the lockfile text, so it runs before any install (first job of ef-fork-images.yml).
//
// Floors (fleet:SEC-BUMP-ELECTRIC, 2026-12-01):
//   seroval >= 1.6.8   GHSA-mv8w-475r-vwqw, GHSA-p6vx-979v-rg4c, GHSA-97r2-qh9m-474h, GHSA-wp97-x4hv-qvhp,
//                      GHSA-7rv5-mrxv-xcr9, GHSA-jp82-f5mq-hwhp (electric#90)
//   nanoid  3.x >= 3.3.18
//                      GHSA-xwg4-73v4-xw9w, GHSA-2v37-7h3g-55p8, GHSA-28wg-ghj8-5hjv (electric#92)
//   zod is not checked here: other workspace packages keep zod 3 that is never served; electric#91 has its own PR.
//
// Usage: node .github/ef/check-ui-deps.mjs [path/to/pnpm-lock.yaml]
import { readFileSync } from 'node:fs'

const lockPath = process.argv[2] ?? `pnpm-lock.yaml`
const text = readFileSync(lockPath, `utf8`)

// floors[name] = (parts) => true when the version is below its fix
const lt = (a, b) => {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i]
  return false
}
const rules = {
  seroval: (v) => lt(v, [1, 6, 8]),
  nanoid: (v) => v[0] === 3 && lt(v, [3, 3, 18]),
}
const labels = {
  seroval: `>= 1.6.8`,
  nanoid: `3.x >= 3.3.18`,
}

const bad = []
const seen = {}
for (const name of Object.keys(rules)) {
  seen[name] = new Set()
  const re = new RegExp(
    `^ {2}'?${name}@(\\d+\\.\\d+\\.\\d+)(?:\\([^)]*\\))?'?:$`,
    `gm`
  )
  for (const m of text.matchAll(re)) seen[name].add(m[1])
  if (seen[name].size === 0) {
    console.error(
      `::error::no ${name} entry found in ${lockPath}: the lockfile format changed, fix this check`
    )
    process.exit(2)
  }
  for (const version of seen[name])
    if (rules[name](version.split(`.`).map(Number)))
      bad.push(`${name} ${version} (need ${labels[name]})`)
}

if (bad.length > 0) {
  console.error(
    `::error::${lockPath} resolves below the advisory floors: ${bad.join(`; `)}. ` +
      `Raise the override or dependency in package.json and run pnpm install --lockfile-only.`
  )
  process.exit(1)
}
for (const name of Object.keys(rules))
  console.log(
    `${name} ${[...seen[name]].sort().join(`, `)}: at or above the floor`
  )
