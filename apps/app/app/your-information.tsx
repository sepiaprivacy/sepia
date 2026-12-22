import { View } from 'react-native'
import { Stack } from 'expo-router'
import Ionicons from '@expo/vector-icons/Ionicons'
import { disclosureLine, PERSONAL_FIELD_IDS, type PersonalFieldId } from '@sepia/core'
import { DisclosureDetail } from '../src/components/Disclosure'
import { Screen } from '../src/components/Screen'
import { Text } from '../src/components/Text'
import { Card, Divider } from '../src/components/ui'
import { FIELDS } from '../src/privacy/fields'
import { useTheme } from '../src/theme/ThemeProvider'
import { space } from '../src/theme/tokens'

/** The groups the screen shows, in order. Every field in the registry appears exactly once. */
const GROUPS: { title: string; note: string; ids: PersonalFieldId[] }[] = [
  { title: 'What letters use', note: 'Sent to the data brokers Sepia writes to in your name.', ids: ['legalName', 'emails', 'place', 'jurisdiction'] },
  { title: 'What helps recognise your listings', note: 'Compared with people-search listings on our side. Never sent to a broker or a site.', ids: ['phones', 'otherNames', 'pastCities', 'relatives'] },
  { title: 'Birth details', note: 'Optional. Sent only to a site that won’t remove you without them, and to the AI model that fills its form.', ids: ['birthYear', 'birthDate'] },
  { title: 'Family', note: 'Only when you invite someone to your household.', ids: ['inviteEmail'] },
  { title: 'Email from Sepia', note: 'Optional, and off unless you turn it on.', ids: ['productUpdates'] },
  { title: 'Waitlist', note: 'Only if you joined the waitlist before Sepia opened.', ids: ['waitlistEmail'] },
]

const NEVER = ['ID numbers or Social Security numbers', 'Driver’s licenses or passports', 'Photos or selfies', 'Any identity document']

/** "What we do with your information": each field in the registry, generated from it. */
export default function YourInformation() {
  const { c } = useTheme()
  return (
    <>
      <Stack.Screen options={{ title: 'Your information' }} />
      <Screen width="column" topInset={false} title="What we do with your information" subtitle="Everything Sepia may ask you for, what it is used for, and who receives it. The companies that run the service for us (hosting, email delivery, AI) are listed in the privacy policy.">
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
                  <DisclosureDetail field={id} heading />
                  <Text variant="caption" tone="faint">
                    {disclosureLine(FIELDS[id]).usedFor}.
                  </Text>
                </View>
              ))}
            </Card>
          </View>
        ))}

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
