import type { APIRoute, GetStaticPaths } from 'astro'
import { CARDS, renderCard, type Card } from '../../lib/og'
import { posts } from '../../lib/blog'

export const getStaticPaths: GetStaticPaths = async () => {
  const pages = Object.entries(CARDS).map(([slug, card]) => ({ params: { slug }, props: { card } }))
  const blog = (await posts()).map((p) => ({ params: { slug: `blog-${p.id}` }, props: { card: { title: p.data.title, kicker: 'Blog' } } }))
  return [...pages, ...blog]
}

export const GET: APIRoute<{ card: Card }> = async ({ props }) => {
  const png = await renderCard(props.card)
  return new Response(new Uint8Array(png), { headers: { 'Content-Type': 'image/png' } })
}
