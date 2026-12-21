import type { APIRoute } from 'astro'
import { renderIcon } from '../lib/og'

export const GET: APIRoute = async () => new Response(new Uint8Array(await renderIcon(64)), { headers: { 'Content-Type': 'image/png' } })
