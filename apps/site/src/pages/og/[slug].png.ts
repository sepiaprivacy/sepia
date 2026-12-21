import type { APIRoute, GetStaticPaths } from 'astro'
import { CARDS, renderCard } from '../../lib/og'

export const getStaticPaths: GetStaticPaths = () => Object.keys(CARDS).map((slug) => ({ params: { slug } }))

export const GET: APIRoute = async ({ params }) => {
  const png = await renderCard(CARDS[params.slug as string]!)
  return new Response(new Uint8Array(png), { headers: { 'Content-Type': 'image/png' } })
}
