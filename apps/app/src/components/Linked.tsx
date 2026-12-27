import { Linking, Platform } from 'react-native'
import { isOwnPage, openOwnPage } from '../lib/links'
import { splitLinks } from '../lib/words'
import { useTheme } from '../theme/ThemeProvider'
import type { TypeVariant } from '../theme/tokens'
import { useConfirm } from './Confirm'
import { Text } from './Text'
import { Row } from './ui'

const hostOf = (url: string) => {
  try {
    return new globalThis.URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/** Open a page outside Sepia, after saying where it goes. `caution`: the link came from mail that is not verified. */
export function useOpenLink() {
  const confirm = useConfirm()
  return async (url: string, opts: { caution?: boolean } = {}) => {
    if (!/^https:\/\//i.test(url)) return
    // Our own pages open over the app, where the way back is: nothing to warn about.
    if (Platform.OS !== 'web' && !opts.caution && isOwnPage(url)) return openOwnPage(url)
    const ok = await confirm({
      title: opts.caution ? 'This link is not verified' : 'Open this page?',
      message: opts.caution
        ? `It leads to ${hostOf(url)}. The message it came from did not pass the sender check, so it may not be from a broker at all. Open it only if you are sure.`
        : `It opens ${hostOf(url)} in your browser, outside Sepia.`,
      confirmLabel: 'Open',
      destructive: !!opts.caution,
    })
    if (!ok) return
    if (Platform.OS === 'web') globalThis.open?.(url, '_blank', 'noopener,noreferrer')
    else await Linking.openURL(url)
  }
}

/**
 * Text from a letter, a reply or a card, with its web addresses made tappable. Selectable, so an address can be
 * copied too. The app never opens a link by itself.
 */
export function Linked({ text, variant = 'callout', tone, caution, numberOfLines }: { text: string; variant?: TypeVariant; tone?: 'ink' | 'muted' | 'faint'; caution?: boolean; numberOfLines?: number }) {
  const { c } = useTheme()
  const open = useOpenLink()
  const parts = splitLinks(text)
  return (
    <Text variant={variant} tone={tone} selectable numberOfLines={numberOfLines} style={{ lineHeight: variant === 'callout' ? 22 : undefined }}>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <Text key={i} variant={variant} color={c.brand} role="link" accessibilityLabel={`Link to ${hostOf(part)}`} onPress={() => void open(part, { caution })} style={{ textDecorationLine: 'underline' }}>
            {part}
          </Text>
        ) : (
          part
        ),
      )}
    </Text>
  )
}

/** A line that opens a page outside Sepia (a broker's form, a site's opt-out page, a regulator), and says which. */
export function LinkRow({ label, url, caution, last }: { label: string; url: string; caution?: boolean; last?: boolean }) {
  const open = useOpenLink()
  return <Row label={label} value={hostOf(url)} accessibilityLabel={`${label}. Opens ${hostOf(url)}`} onPress={() => void open(url, { caution })} last={last} />
}
