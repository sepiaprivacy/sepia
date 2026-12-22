import { Linking, Platform, Pressable, View } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useTheme } from '../theme/ThemeProvider'
import { radius, space } from '../theme/tokens'
import { useConfirm } from './Confirm'
import { Text } from './Text'
import type { TypeVariant } from '../theme/tokens'

const URL = /(https:\/\/[^\s<>"'`)\]]+)/g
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
export function Linked({ text, variant = 'callout', tone, caution }: { text: string; variant?: TypeVariant; tone?: 'ink' | 'muted' | 'faint'; caution?: boolean }) {
  const { c } = useTheme()
  const open = useOpenLink()
  const parts = text.split(URL)
  return (
    <Text variant={variant} tone={tone} selectable style={{ lineHeight: variant === 'callout' ? 22 : undefined }}>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <Text key={i} variant={variant} color={c.brand} role="link" accessibilityLabel={`Link to ${hostOf(part)}`} onPress={() => void open(part.replace(/[.,;:!?]+$/, ''), { caution })} style={{ textDecorationLine: 'underline' }}>
            {part}
          </Text>
        ) : (
          part
        ),
      )}
    </Text>
  )
}

/** A button-like row that opens a page outside Sepia (a broker's form, a site's opt-out page, a regulator). */
export function LinkRow({ label, url, caution }: { label: string; url: string; caution?: boolean }) {
  const { c } = useTheme()
  const open = useOpenLink()
  return (
    <Pressable
      role="link"
      accessibilityLabel={`${label}. Opens ${hostOf(url)}`}
      onPress={() => void open(url, { caution })}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({ flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: c.line, backgroundColor: pressed || hovered ? c.sunken : c.surface })}
    >
      <Ionicons name="open-outline" size={18} color={c.brand} />
      <View style={{ flex: 1 }}>
        <Text variant="bodyStrong">{label}</Text>
        <Text variant="caption" tone="faint" numberOfLines={1}>
          {hostOf(url)}
        </Text>
      </View>
    </Pressable>
  )
}
