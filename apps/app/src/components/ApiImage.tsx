import { useEffect, useState } from 'react'
import { Image, Platform, View, type ImageSourcePropType, type ImageStyle, type StyleProp } from 'react-native'
import { resourceHeaders } from '../api/http'
import { config } from '../lib/config'
import { useTheme } from '../theme/ThemeProvider'
import { Text } from './Text'
import { PulseDot } from './ui'

/**
 * An image served by the API behind the session (and X-Sepia-Profile for a dependent), e.g. a form-run screenshot.
 * A plain <img src> can't send the profile header, so on web it is fetched and shown as an object URL; on iOS and
 * Android the headers go on the image request itself.
 */
export function ApiImage({ path, fallback, style, accessibilityLabel }: { path: string; fallback?: ImageSourcePropType; style?: StyleProp<ImageStyle>; accessibilityLabel: string }) {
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
        if (alive) setSource({ uri: url, headers })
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
