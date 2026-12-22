// How a signed-in device is described to its owner: on the devices list, in a new sign-in notice, in the export.

/** "Safari on iPhone", from a user agent. Never the raw string: it goes to the screen, not to a log. */
export function describeDevice(userAgent: string | null): string {
  const ua = userAgent ?? ''
  if (!ua) return 'Unknown device'
  // Already a description (what is stored for a session, auth.ts): a browser's own string always has a slash in it.
  if (!ua.includes('/')) return ua
  if (/okhttp|Expo|CFNetwork|Darwin\//i.test(ua) && !/Mozilla/i.test(ua)) return /Darwin|CFNetwork/i.test(ua) ? 'Sepia app on iPhone' : 'Sepia app on Android'
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'A browser'
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : null
  return os ? `${browser} on ${os}` : browser
}

/** "203.0.113.x": enough to recognise your own network, not a full address on screen. */
export function ipHint(ip: string | null): string | null {
  if (!ip) return null
  // Already a hint (what is stored for a session).
  if (ip.endsWith('.x') || ip.endsWith(':…')) return ip
  if (ip.includes(':')) return ip.split(':').slice(0, 3).join(':') + ':…'
  const parts = ip.split('.')
  return parts.length === 4 ? `${parts.slice(0, 3).join('.')}.x` : null
}
