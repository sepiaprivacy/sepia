import { getCollection } from 'astro:content'

/** Newest first. Drafts are only included on the dev server. */
export async function posts() {
  const all = await getCollection('blog', (p) => import.meta.env.DEV || !p.data.draft)
  return all.sort((a, b) => b.data.date.getTime() - a.data.date.getTime())
}

/** Front matter dates are plain days, parsed as UTC midnight; format them in UTC so the day never shifts. */
export const postDate = (d: Date) => d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' })
export const isoDay = (d: Date) => d.toISOString().slice(0, 10)
