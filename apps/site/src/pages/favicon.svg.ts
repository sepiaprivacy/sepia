import type { APIRoute } from 'astro'
import { logo } from '../lib/og'

// The logo tile as the browser favicon; /favicon.png is the fallback for browsers without SVG icons.
export const GET: APIRoute = () => new Response(logo('logo-tile'), { headers: { 'Content-Type': 'image/svg+xml' } })
