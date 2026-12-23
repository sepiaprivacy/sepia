import { Linking, View } from 'react-native'
import { router, Stack } from 'expo-router'
import Ionicons from '@expo/vector-icons/Ionicons'
import { Screen } from '../src/components/Screen'
import { LinkRow } from '../src/components/Linked'
import { Text } from '../src/components/Text'
import { Button, Card, SectionTitle } from '../src/components/ui'
import { config } from '../src/lib/config'
import { PRIVACY_URL, REPO_URL, SECURITY_URL, SUPPORT_EMAIL, TERMS_URL } from '../src/lib/links'
import { useTheme } from '../src/theme/ThemeProvider'
import { space } from '../src/theme/tokens'

const ANSWERS: { q: string; a: string }[] = [
  { q: 'What does "No record found" mean?', a: 'The broker answered that it found no record of you with the details in the letter. That closes the request, but nothing was deleted and it does not prove the broker holds nothing, so it is counted apart from removals.' },
  { q: 'Why does a request say "With Sepia"?', a: 'Your agent has the next step: a web form to fill in or a confirmation link to open. You do not need to do anything. If it cannot finish, the request page says why, and what still happens.' },
  { q: 'A broker wrote to my own inbox. What now?', a: 'Do not send an ID. You can leave it unanswered: the request runs through your Sepia mailbox. If the broker says it deleted your data, or that it found no record of you, open that request and record its answer there.' },
  { q: 'How do I stop everything?', a: 'Settings has three levels: pause your agent, withdraw the authorization (stops all new work and is recorded), or delete your account and everything in it.' },
]

/** Help: the common questions, a person to write to, and where the terms and the code are. */
export default function Help() {
  const { c } = useTheme()
  const self = config.mode === 'self'
  return (
    <>
      <Stack.Screen options={{ title: 'Help' }} />
      <Screen width="column" topInset={false} title="Help" subtitle={self ? 'You run Sepia yourself. Here is where to look when something is off.' : 'Answers, and a person to write to.'}>
        <View>
          <SectionTitle title="Common questions" />
          <Card style={{ gap: space.lg }}>
            {ANSWERS.map((x) => (
              <View key={x.q} style={{ gap: 4 }}>
                <Text variant="bodyStrong">{x.q}</Text>
                <Text variant="callout" tone="muted">
                  {x.a}
                </Text>
              </View>
            ))}
          </Card>
        </View>

        {self ? (
          <View>
            <SectionTitle title="Your own installation" />
            <Card style={{ gap: space.md }}>
              <Text variant="callout" tone="muted">
                Nobody at Sepia Privacy can see your installation or your data. The self-hosting guide and the issue tracker are with the code.
              </Text>
              <LinkRow label="Code, guide and issues" url={REPO_URL} />
            </Card>
          </View>
        ) : (
          <View>
            <SectionTitle title="Write to us" />
            <Card style={{ gap: space.md }}>
              <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'center' }}>
                <Ionicons name="mail-outline" size={22} color={c.muted} />
                <Text variant="bodyStrong" selectable style={{ flex: 1 }}>
                  {SUPPORT_EMAIL}
                </Text>
              </View>
              <Text variant="callout" tone="muted">
                A person reads it. Write from the address you sign in with, and never send an ID or a password: we will not ask for one.
              </Text>
              <Button label="Write an email" icon="create-outline" variant="secondary" size="sm" onPress={() => void Linking.openURL(`mailto:${SUPPORT_EMAIL}`)} style={{ alignSelf: 'flex-start' }} />
            </Card>
          </View>
        )}

        <View>
          <SectionTitle title="The fine print" />
          <View style={{ gap: space.sm }}>
            <Button label="What we do with your information" variant="secondary" icon="document-text-outline" onPress={() => router.push('/your-information')} style={{ alignSelf: 'flex-start' }} />
            {self ? null : (
              <>
                <LinkRow label="Terms" url={TERMS_URL} />
                <LinkRow label="Privacy policy" url={PRIVACY_URL} />
                <LinkRow label="Security" url={SECURITY_URL} />
              </>
            )}
            {self ? null : <LinkRow label="The source code (MIT)" url={REPO_URL} />}
          </View>
        </View>
      </Screen>
    </>
  )
}
