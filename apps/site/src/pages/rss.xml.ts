import type { APIRoute } from 'astro'
import { brand } from '@sepia/brand'
import { posts } from '../lib/blog'
import { SITE_URL } from '../lib/site'

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export const GET: APIRoute = async () => {
  const items = (await posts()).map((p) => {
    const url = `${SITE_URL}/blog/${p.id}`
    return `<item><title>${esc(p.data.title)}</title><link>${url}</link><guid>${url}</guid><pubDate>${p.data.date.toUTCString()}</pubDate><description>${esc(p.data.description)}</description></item>`
  })
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>
<title>${esc(brand.name)}</title>
<link>${SITE_URL}/blog</link>
<description>Notes on data brokers, people-search sites and keeping your personal information yours.</description>
<language>en-us</language>
<atom:link href="${SITE_URL}/rss.xml" rel="self" type="application/rss+xml"/>
${items.join('\n')}
</channel></rss>
`
  return new Response(xml, { headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' } })
}
