import { useEffect, useState } from 'react'
import { Image, Platform, View, type ImageSourcePropType, type ImageStyle, type StyleProp } from 'react-native'
import { resourceHeaders } from '../api/http'
import { config } from '../lib/config'
import { dataAddress } from '../lib/files'
import { fetchWithin, WRITE_MS } from '../lib/timeout'
import { useTheme } from '../theme/ThemeProvider'
import { Text } from './Text'
import { PulseDot } from './ui'

/**
 * An image served by the API behind the session (and X-Sepia-Profile for a dependent), e.g. a form-run screenshot.
 * A plain <img src> can't send the profile header, so it is fetched and shown as an object URL on the web. On iOS and
 * Android it is fetched too, and shown from memory: given an address, the system would keep the picture in a file of its
 * own, where signing out does not reach it.
 */
export function ApiImage({ path, fallback, style, accessibilityLabel, onLoaded }: { path: string; fallback?: ImageSourcePropType; style?: StyleProp<ImageStyle>; accessibilityLabel: string; /** The picture as it was fetched, to show it again without asking the API twice. It holds while this one is on screen. */ onLoaded?: (source: ImageSourcePropType) => void }) {
  const { c } = useTheme()
  const [source, setSource] = useState<ImageSourcePropType | null>(fallback ?? null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (fallback) return
    let revoke: string | null = null
    let alive = true
    const url = path.startsWith('http') ? path : `${config.apiUrl}${path}`
    void (async () => {
      const headers = await resourceHeaders()
      if (Platform.OS !== 'web') {
        try {
          const res = await fetchWithin(WRITE_MS, url, { headers, credentials: 'omit' })
          if (!res.ok) throw new Error(String(res.status))
          const uri = dataAddress(res.headers.get('content-type') ?? 'image/png', new Uint8Array(await res.arrayBuffer()))
          if (alive) setSource({ uri })
        } catch {
          if (alive) setFailed(true)
        }
        return
      }
      try {
        const res = await fetch(url, { headers, credentials: 'include' })
        if (!res.ok) throw new Error(String(res.status))
        revoke = URL.createObjectURL(await res.blob())
        if (alive) setSource({ uri: revoke })
      } catch {
        if (alive) setFailed(true)
      }
    })()
    return () => {
      alive = false
      if (revoke) URL.revokeObjectURL(revoke)
    }
  }, [path, fallback])
  useEffect(() => {
    if (source) onLoaded?.(source)
  }, [source])
  if (failed) {
    return (
      <View style={[{ alignItems: 'center', justifyContent: 'center', backgroundColor: c.sunken }, style as object]}>
        <Text variant="caption" tone="muted">
          Screenshot unavailable
        </Text>
      </View>
    )
  }
  if (!source) {
    return (
      <View style={[{ alignItems: 'center', justifyContent: 'center', backgroundColor: c.sunken }, style as object]}>
        <PulseDot />
      </View>
    )
  }
  // Height comes from the caller's aspect ratio: on web a bundled image would bring its own.
  return <Image source={source} style={[{ height: 'auto' }, style]} resizeMode="contain" accessibilityLabel={accessibilityLabel} {...(Platform.OS === 'web' ? null : { accessible: true, role: 'img' as const, onError: () => setFailed(true) })} />
}
