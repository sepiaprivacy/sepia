import { useState } from 'react'
import { View } from 'react-native'
import { router } from 'expo-router'
import { disclosureLine, type PersonalFieldId } from '@sepia/core'
import { useAuditOnly, useSearchEngines } from '../api'
import { disclosureFor } from '../privacy/fields'
import { NATIVE } from '../lib/platform'
import { space } from '../theme/tokens'
import { Text } from './Text'
import { Facts } from './ui'

/**
 * Under a personal-information field or group: what it is used for and who receives it, from the field registry,
 * with a "Why?" that opens the full explanation (and the sites, where it depends on the catalog). Never written per
 * screen: pass the field ids. Who receives it is always on screen: in the line while closed, in the table once open.
 * `everything`: also the uses an audit-only install leaves off.
 */
export function Disclosure({ field, open: initiallyOpen = false, everything = false }: { field: PersonalFieldId | readonly PersonalFieldId[]; open?: boolean; everything?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen)
  const auditOnly = useAuditOnly(false)
  const d = disclosureFor(field, auditOnly && !everything, useSearchEngines())
  const line = disclosureLine(d)
  const toggle = () => setOpen((o) => !o)
  return (
    <View style={{ gap: space.sm }}>
      {/* On a phone the whole paragraph opens it: "Why?" alone is too small to hit. */}
      <Text variant="caption" tone="muted" onPress={NATIVE ? toggle : undefined} suppressHighlighting>
        {line.usedFor}.{open ? '' : ` ${line.sentTo}.`}{' '}
        <Text
          variant="caption"
          tone="ink"
          role="button"
          aria-expanded={open}
          accessibilityLabel={open ? `Hide why Sepia asks for ${d.label.toLowerCase()}` : `Why Sepia asks for ${d.label.toLowerCase()}`}
          onPress={toggle}
          style={{ textDecorationLine: 'underline' }}
          suppressHighlighting
        >
          {open ? 'Hide' : 'Why?'}
        </Text>
      </Text>
      {open ? (
        <View style={{ gap: space.xs }}>
          <Text variant="caption" tone="muted">
            {d.why}
          </Text>
          <Facts
            quiet
            items={[
              { k: 'Sent to', v: d.sentTo.length ? d.sentTo.join('. ') + '.' : 'No data broker or people-search site.' },
              { k: 'Without it', v: d.withoutIt },
              { k: 'Kept', v: d.storage },
            ]}
          />
        </View>
      ) : null}
    </View>
  )
}

/** One field by name, as the "What we do with your information" screen lists them: the short line, the rest on request. */
export function DisclosureEntry({ field }: { field: PersonalFieldId }) {
  const d = disclosureFor(field)
  return (
    <View style={{ gap: space.xs }}>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: space.lg }}>
        <Text variant="bodyStrong" style={{ flexShrink: 1 }}>
          {d.label}
        </Text>
        <Text variant="micro" tone="muted">
          {d.required ? 'Needed' : 'Optional'}
        </Text>
      </View>
      <Disclosure field={field} everything />
    </View>
  )
}

/** A quiet link to the full "What we do with your information" screen. */
export function InformationLink({ label = 'What we do with your information' }: { label?: string }) {
  return (
    <Text variant="caption" role="link" onPress={() => router.push('/your-information')} style={{ textDecorationLine: 'underline', alignSelf: 'flex-start', paddingVertical: 12 }}>
      {label}
    </Text>
  )
}
