import { View } from 'react-native'
import { Stack } from 'expo-router'
import Ionicons from '@expo/vector-icons/Ionicons'
import { disclosureLine, PERSONAL_FIELD_IDS, type PersonalFieldId } from '@sepia/core'
import { useAuditOnly } from '../src/api'
import { DisclosureDetail } from '../src/components/Disclosure'
import { LinkRow } from '../src/components/Linked'
import { config } from '../src/lib/config'
import { PRIVACY_URL } from '../src/lib/links'
import { Screen } from '../src/components/Screen'
import { Text } from '../src/components/Text'
import { Card, Divider, Notice } from '../src/components/ui'
import { FIELDS } from '../src/privacy/fields'
import { useTheme } from '../src/theme/ThemeProvider'
import { space } from '../src/theme/tokens'

/** The groups the screen shows, in order. Every field in the registry appears exactly once. */
const GROUPS: { title: string; note: string; ids: PersonalFieldId[] }[] = [
  { title: 'What letters use', note: 'Sent to the data brokers Sepia writes to in your name.', ids: ['legalName', 'emails', 'place', 'jurisdiction'] },
  { title: 'What helps find your listings', note: 'Typed into people-search sites’ own search, like your name and city, to find listings under an old name or address.', ids: ['otherNames', 'pastCities'] },
  { title: 'What helps recognise your listings', note: 'Compared with people-search listings on our side. Never sent to a broker or a site.', ids: ['phones', 'relatives'] },
  { title: 'Birth details', note: 'Optional. Sent only to a site that won’t remove you without them, and to the AI model that fills its form.', ids: ['birthYear', 'birthDate'] },
  { title: 'Family', note: 'Only when you invite someone to your household.', ids: ['inviteEmail'] },
  { title: 'Email from Sepia', note: 'Optional, and off unless you turn it on.', ids: ['productUpdates'] },
  { title: 'Waitlist', note: 'Only if you joined the waitlist before Sepia opened.', ids: ['waitlistEmail'] },
]

/** Kept without being asked for. Listed here so the page is complete, and in the data export. */
const RECORDED: { what: string; detail: string }[] = [
  { what: 'When you sign the authorization', detail: 'The exact text you signed, the name you typed, the time, your IP address and your browser. It is the proof that you authorized the letters sent in your name. Encrypted, in your export, deleted with your account.' },
  { what: 'When you sign in', detail: 'For each device: when it signed in, a device label such as “Chrome on Mac” and the network part of its IP address. Settings shows the list and lets you sign the others out. Every sign-in is emailed to you, unless it comes from the same browser and network as a device already signed in.' },
  { what: 'What your agent did', detail: 'Every letter, reply, form attempt and screenshot, and the activity feed. That is your proof. It is in your export and deleted with your account.' },
  { what: 'Listings that might be you', detail: 'When a people-search site lists someone with your name, Sepia keeps what the listing showed and a screenshot so you can say whether it is you.' },
]

const NEVER = ['ID numbers or Social Security numbers', 'Driver’s licenses or passports', 'Photos or selfies', 'Any identity document']

/** "What we do with your information": each field in the registry, generated from it. */
export default function YourInformation() {
  const { c } = useTheme()
  const auditOnly = useAuditOnly()
  return (
    <>
      <Stack.Screen options={{ title: 'Your information' }} />
      <Screen width="column" topInset={false} title="What we do with your information" subtitle="Everything Sepia may ask you for, what it is used for, and who receives it. The companies that run the service for us (hosting, email delivery, AI) are listed in the privacy policy.">
        {auditOnly ? (
          <Notice icon="search-outline">
            This page covers everything Sepia can do. Right now it is an audit only: your name, your place, and the other names and past cities you add are typed into the sites that are searched. Nothing else leaves this computer.
          </Notice>
        ) : null}
        {GROUPS.map((g) => (
          <View key={g.title} style={{ gap: space.sm }}>
            <View>
              <Text variant="micro" tone="faint" style={{ textTransform: 'uppercase' }} role="heading">
                {g.title}
              </Text>
              <Text variant="caption" tone="muted">
                {g.note}
              </Text>
            </View>
            <Card style={{ gap: space.lg }}>
              {g.ids.map((id, i) => (
                <View key={id} style={{ gap: space.sm }}>
                  {i > 0 ? <Divider /> : null}
                  <DisclosureDetail field={id} heading everything />
                  <Text variant="caption" tone="faint">
                    {disclosureLine(FIELDS[id]).usedFor}.
                  </Text>
                </View>
              ))}
            </Card>
          </View>
        ))}

        <View style={{ gap: space.sm }}>
          <View>
            <Text variant="micro" tone="faint" style={{ textTransform: 'uppercase' }} role="heading">
              What Sepia records without asking
            </Text>
            <Text variant="caption" tone="muted">
              Not typed by you, but kept about you.
            </Text>
          </View>
          <Card style={{ gap: space.md }}>
            {RECORDED.map((r, i) => (
              <View key={r.what} style={{ gap: 4 }}>
                {i > 0 ? <Divider /> : null}
                <Text variant="bodyStrong">{r.what}</Text>
                <Text variant="callout" tone="muted">
                  {r.detail}
                </Text>
              </View>
            ))}
          </Card>
        </View>

        {config.mode === 'self' ? null : (
          <View style={{ gap: space.sm }}>
            <Text variant="micro" tone="faint" style={{ textTransform: 'uppercase' }} role="heading">
              Companies that work for Sepia
            </Text>
            <Card style={{ gap: space.md }}>
              <Text variant="callout" tone="muted">
                Besides the brokers and sites named above, a few companies process your details so that Sepia can work: the email provider that delivers your letters, the hosting provider, and the AI
                providers your agent uses to read a broker’s reply, to fill in a web form and to read a search page. They receive what that step needs (for a form: your name, place, your Sepia mailbox, the
                emails in your letters, and a birth detail only for a site that requires it). The privacy policy names them.
              </Text>
              <LinkRow label="Privacy policy" url={PRIVACY_URL} />
            </Card>
          </View>
        )}

        <View style={{ gap: space.sm }}>
          <Text variant="micro" tone="faint" style={{ textTransform: 'uppercase' }} role="heading">
            Never
          </Text>
          <Card style={{ gap: space.md, backgroundColor: c.sunken }}>
            <Text variant="callout">Sepia never asks for these, never stores them, and never hands a site’s demand for them to you. When a broker or site asks, Sepia refuses in writing.</Text>
            {NEVER.map((n) => (
              <View key={n} style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center' }}>
                <Ionicons name="close-circle-outline" size={16} color={c.muted} />
                <Text variant="callout" tone="muted">
                  {n}
                </Text>
              </View>
            ))}
          </Card>
        </View>

        <Text variant="caption" tone="faint">
          Each detail above says how it is stored. All of it is included when you download your data and deleted from Sepia with your account. Requests already sent cannot be
          recalled. Sites named here come from the catalog your agent uses, so this page changes when a site’s form does.
        </Text>
      </Screen>
    </>
  )
}

// Keeps the screen honest: a new registry field must be placed in a group.
const shown = new Set(GROUPS.flatMap((g) => g.ids))
if (PERSONAL_FIELD_IDS.some((id) => !shown.has(id)) && __DEV__) console.warn('your-information: a personal field is missing from GROUPS')
