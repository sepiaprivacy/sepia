import { View } from 'react-native'
import { Stack } from 'expo-router'
import { PERSONAL_FIELD_IDS, type PersonalFieldId } from '@sepia/core'
import { useAuditOnly, usePeopleSearch } from '../src/api'
import { DisclosureEntry } from '../src/components/Disclosure'
import { LinkRow } from '../src/components/Linked'
import { config } from '../src/lib/config'
import { PRIVACY_URL } from '../src/lib/links'
import { Screen } from '../src/components/Screen'
import { Text } from '../src/components/Text'
import { Dashes, Notice, Row, Rows, Section } from '../src/components/ui'
import { useTheme } from '../src/theme/ThemeProvider'
import { space } from '../src/theme/tokens'
import { useWaitlistClosed } from '../src/waitlist'

/** The groups the screen shows, in order. Every field in the registry appears exactly once. */
const GROUPS: { title: string; note: string; ids: PersonalFieldId[] }[] = [
  { title: 'What letters use', note: 'Sent to the data brokers Sepia writes to in your name.', ids: ['legalName', 'emails', 'place', 'jurisdiction'] },
  { title: 'What helps find your listings', note: 'Typed into people-search sites’ own search, like your name and city, to find listings under an old name or address.', ids: ['otherNames', 'pastCities'] },
  { title: 'What helps recognize your listings', note: 'Compared with people-search listings on our side. Not sent to a data broker or a people-search site.', ids: ['phones', 'relatives', 'sameNameRelative'] },
  { title: 'Birth details', note: 'Optional. Sent only to a site that won’t remove you without them, and to the AI model that fills its form.', ids: ['birthYear', 'birthDate'] },
  { title: 'People you add', note: 'Only when you invite someone to your household.', ids: ['inviteEmail'] },
  { title: 'Email from Sepia', note: 'Optional, and off unless you turn it on.', ids: ['productUpdates'] },
  { title: 'Waitlist', note: 'Only if you join the waitlist before Sepia opens.', ids: ['waitlistEmail'] },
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
  // The lines name the search engines where some may be asked.
  usePeopleSearch()
  // Sign-ups are open: nobody can join a waitlist any more. The privacy policy covers who did before.
  const waitlist = useWaitlistClosed() === true
  return (
    <>
      <Stack.Screen options={{ title: 'Your information' }} />
      <Screen width="column" topInset={false} title="What we do with your information" subtitle="Everything Sepia may ask you for, what it is used for, and who receives it. The companies that run the service for us (hosting, email delivery, AI) are listed in the privacy policy. “Why?” opens the rest: what happens without it and how it is kept.">
        {auditOnly ? (
          <Notice>
            This page covers everything Sepia can do. Right now it is an audit only: your name, your place, and the other names and past cities you add are typed into the sites that are searched. Nothing else leaves this computer.
          </Notice>
        ) : null}
        {GROUPS.filter((g) => waitlist || !g.ids.includes('waitlistEmail')).map((g) => (
          <Section key={g.title} title={g.title} note={g.note}>
            {g.ids.map((id, i) => (
              <View key={id} style={i > 0 ? { borderTopWidth: 1, borderTopColor: c.line, paddingTop: space.md } : undefined}>
                <DisclosureEntry field={id} />
              </View>
            ))}
          </Section>
        ))}

        <Section title="What Sepia records without asking" note="Not typed by you, but kept about you.">
          <Rows>
            {RECORDED.map((r, i) => (
              <Row key={r.what} label={r.what} detail={r.detail} last={i === RECORDED.length - 1} />
            ))}
          </Rows>
        </Section>

        {config.mode === 'self' ? null : (
          <Section title="Companies that work for Sepia">
            <Text variant="callout" tone="muted">
              Besides the brokers and sites named above, a few companies process your details so that Sepia can work: the email provider that delivers your letters, the hosting provider, and the AI providers your agent uses to read a broker’s reply, to fill in a web form and to read a search page.
            </Text>
            <Text variant="callout" tone="muted">
              They receive what that step needs (for a form: your name, place, your Sepia mailbox, the emails in your letters, and a birth detail only for a site that requires it). The privacy policy names them.
            </Text>
            <LinkRow label="Privacy policy" url={PRIVACY_URL} last />
          </Section>
        )}

        <Section title="Never">
          <Text variant="callout">Sepia never asks for these, never stores them, and never hands a site’s demand for them to you. When a broker or site asks, Sepia refuses in writing.</Text>
          <Dashes items={NEVER} />
        </Section>

        <Text variant="caption" tone="muted" style={{ maxWidth: 680 }}>
          “Why?” under each detail says how it is stored. All of it is included when you download your data and deleted from Sepia with your account. Requests already sent cannot be recalled. Sites named here come from the catalog your agent uses, so this page changes when a site’s form does.
        </Text>
      </Screen>
    </>
  )
}

// Keeps the screen honest: a new registry field must be placed in a group.
const shown = new Set(GROUPS.flatMap((g) => g.ids))
if (PERSONAL_FIELD_IDS.some((id) => !shown.has(id)) && __DEV__) console.warn('your-information: a personal field is missing from GROUPS')
