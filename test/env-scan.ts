// Finds every environment variable the code reads, for test/env-example.test.ts.

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

export const ROOT = join(import.meta.dirname, '..')

/** Source folders that run in the product. Tests, fixtures and one-off tooling scripts are not scanned. */
const CODE_DIRS = ['apps/api/src', 'apps/app/src', 'apps/app/app', 'apps/site/src', 'packages/agent/src', 'packages/core/src', 'packages/db/src', 'packages/mail/src', 'packages/broker-data/src', 'packages/contracts/src', 'services/browser/app']
const CODE_FILES = ['docker-compose.yml', 'scripts/dev.sh', 'apps/app/app.config.js', 'apps/app/store/store.config.js', 'apps/site/astro.config.mjs', 'packages/db/drizzle.config.ts']
const SKIP_DIR = /(^|\/)(node_modules|dist|testing|__pycache__|\.expo|\.astro)(\/|$)/

const NAME = '[A-Z][A-Z0-9_]{2,}'
const PATTERNS: Record<string, RegExp[]> = {
  ts: [
    new RegExp(`\\b(?:process\\.env|import\\.meta\\.env|env\\.raw|deps\\.env\\.raw|rawEnv|raw|env|e)\\.(${NAME})\\b`, 'g'),
    new RegExp(`\\b(?:process\\.env|env|raw)\\[['"](${NAME})['"]\\]`, 'g'),
    // helpers that take the name as a string: need('X'), required(env, 'X'), envApiKeyAuth(..., ['X'])
    new RegExp(`\\b(?:need|required)\\((?:env, )?['"](${NAME})['"]`, 'g'),
    // n('RATE_LIMIT_X', fallback) in apps/api/src/limits.ts
    new RegExp(`\\bn\\(['"](RATE_LIMIT_[A-Z0-9_]+)['"]`, 'g'),
  ],
  py: [new RegExp(`\\bos\\.getenv\\(\\s*['"](${NAME})['"]`, 'g'), new RegExp(`\\bos\\.environ\\.get\\(\\s*['"](${NAME})['"]`, 'g'), new RegExp(`\\b_(?:bool|int|float)\\(\\s*['"](${NAME})['"]`, 'g')],
  yml: [new RegExp(`\\$\\{(${NAME})[:?}-]`, 'g')],
  sh: [new RegExp(`\\b(?:get_env|from_env) (${NAME})\\b`, 'g'), new RegExp(`\\$\\{(${NAME}):-`, 'g'), new RegExp(`\\bfor key in ((?:${NAME} ?)+);`, 'g')],
}

function walk(dir: string, out: string[] = []): string[] {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return out
  }
  for (const name of entries) {
    const path = join(dir, name)
    if (SKIP_DIR.test(relative(ROOT, path))) continue
    if (statSync(path).isDirectory()) walk(path, out)
    else out.push(path)
  }
  return out
}

function kindOf(path: string): keyof typeof PATTERNS | null {
  if (/\.(ts|tsx|js|mjs|astro)$/.test(path)) return 'ts'
  if (path.endsWith('.py')) return 'py'
  if (/\.ya?ml$/.test(path)) return 'yml'
  if (path.endsWith('.sh')) return 'sh'
  return null
}

/** Variable name -> the files that read it (repo-relative). */
export function envReads(): Map<string, string[]> {
  const files = [...CODE_DIRS.flatMap((d) => walk(join(ROOT, d))), ...CODE_FILES.map((f) => join(ROOT, f))]
  const found = new Map<string, string[]>()
  for (const file of files) {
    const kind = kindOf(file)
    if (!kind) continue
    let text: string
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    for (const pattern of PATTERNS[kind]!) {
      for (const m of text.matchAll(pattern)) {
        for (const name of m[1]!.trim().split(/\s+/)) {
          const list = found.get(name) ?? []
          const rel = relative(ROOT, file)
          if (!list.includes(rel)) list.push(rel)
          found.set(name, list)
        }
      }
    }
  }
  return found
}

/** Variables .env.example documents: name -> has an explanation (a comment in the lines right above it). */
export function envExample(path = join(ROOT, '.env.example')): Map<string, boolean> {
  const lines = readFileSync(path, 'utf8').split('\n')
  const out = new Map<string, boolean>()
  lines.forEach((line, i) => {
    const m = line.match(new RegExp(`^#? ?(${NAME})=`))
    if (!m) return
    // Walk up through the variables of the same group to the comment that explains them. A blank line ends the group.
    let j = i - 1
    while (j >= 0 && new RegExp(`^#? ?${NAME}=`).test(lines[j]!)) j--
    const explained = j >= 0 && /^# \S/.test(lines[j]!) && !/^# ──/.test(lines[j]!)
    out.set(m[1]!, explained)
  })
  return out
}
