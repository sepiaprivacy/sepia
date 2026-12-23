import { useState } from 'react'
import { Pressable, View } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import { router } from 'expo-router'
import { disclosureLine, type PersonalFieldId } from '@sepia/core'
import { disclosureFor } from '../privacy/fields'
import { haptics } from '../lib/haptics'
import { useTheme } from '../theme/ThemeProvider'
import { space } from '../theme/tokens'
import { Text } from './Text'

/**
 * Under a personal-information field or group: what it is used for and who receives it, from the field registry,
 * with a "Why?" that opens the full explanation (and the sites, where it depends on the catalog). Never written per
 * screen: pass the field ids.
 */
export function Disclosure({ field, open: initiallyOpen = false }: { field: PersonalFieldId | readonly PersonalFieldId[]; open?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen)
  const d = disclosureFor(field)
  const line = disclosureLine(d)
  return (
    <View style={{ gap: space.md }}>
      <Text variant="caption" tone="muted">
        {line.usedFor}. {line.sentTo}.{' '}
        <Text
          variant="caption"
          tone="ink"
          role="button"
          aria-expanded={open}
          accessibilityLabel={open ? `Hide why Sepia asks for ${d.label.toLowerCase()}` : `Why Sepia asks for ${d.label.toLowerCase()}`}
          onPress={() => {
            haptics.select()
            setOpen((o) => !o)
          }}
          style={{ textDecorationLine: 'underline', fontWeight: '500' }}
          suppressHighlighting
        >
          {open ? 'Hide' : 'Why?'}
        </Text>
      </Text>
      {open ? <DisclosureDetail field={field} /> : null}
    </View>
  )
}

/** The full explanation: why, who receives it, what happens without it, how it is kept. */
export function DisclosureDetail({ field, heading }: { field: PersonalFieldId | readonly PersonalFieldId[]; heading?: boolean }) {
  const { c } = useTheme()
  const d = disclosureFor(field)
  return (
    <View style={{ gap: space.md, paddingBottom: space.md, borderBottomWidth: 1, borderBottomColor: c.line }}>
      {heading ? (
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: space.sm, flexWrap: 'wrap' }}>
          <Text variant="bodyStrong">{d.label}</Text>
          <Text variant="micro" tone="faint" style={{ textTransform: 'uppercase' }}>
            {d.required ? 'Needed' : 'Optional'}
          </Text>
        </View>
      ) : null}
      <Text variant="callout">{d.why}</Text>
      <View>
        <Fact k="Sent to" v={d.sentTo.length ? d.sentTo.join('. ') + '.' : 'No data broker or people-search site.'} />
        <Fact k="Without it" v={d.withoutIt} />
        <Fact k="Kept" v={d.storage} />
      </View>
    </View>
  )
}

function Fact({ k, v }: { k: string; v: string }) {
  const { c } = useTheme()
  return (
    <View style={{ flexDirection: 'row', gap: space.md, paddingVertical: space.sm, borderTopWidth: 1, borderTopColor: c.line }}>
      <Text variant="micro" tone="faint" style={{ width: 84, lineHeight: 19 }}>
        {k}
      </Text>
      <Text variant="caption" tone="muted" style={{ flex: 1 }}>
        {v}
      </Text>
    </View>
  )
}

/** A quiet link to the full "What we do with your information" screen. */
export function InformationLink({ label = 'What we do with your information' }: { label?: string }) {
  const { c } = useTheme()
  return (
    <Pressable
      role="link"
      accessibilityLabel={label}
      onPress={() => router.push('/your-information')}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', minHeight: 32 }}
    >
      <Ionicons name="document-text-outline" size={15} color={c.ink} />
      <Text variant="caption" tone="ink" style={{ textDecorationLine: 'underline', fontWeight: '600' }}>
        {label}
      </Text>
    </Pressable>
  )
}
