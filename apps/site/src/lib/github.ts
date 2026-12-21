// The public repository, and its star count fetched once at build time. If GitHub can't be reached (offline builds,
// rate limits, Docker without network), the count is simply left out; the build never fails because of it.
import { REPO_URL } from './site'

let cached: Promise<number | null> | undefined

export function repoStars(): Promise<number | null> {
  return (cached ??= (async () => {
    try {
      const api = REPO_URL.replace('https://github.com/', 'https://api.github.com/repos/')
      const res = await fetch(api, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'sepiaprivacy-site-build' }, signal: AbortSignal.timeout(4000) })
      if (!res.ok) return null
      const n = (await res.json()).stargazers_count
      return typeof n === 'number' ? n : null
    } catch {
      return null
    }
  })())
}

/** 950 -> "950", 1234 -> "1.2k", 12345 -> "12k". */
export const compact = (n: number) => (n < 1000 ? String(n) : n < 10000 ? `${(Math.floor(n / 100) / 10).toString()}k` : `${Math.floor(n / 1000)}k`)
