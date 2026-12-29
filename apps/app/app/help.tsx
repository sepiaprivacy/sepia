import { Linking } from 'react-native'
import { router, Stack } from 'expo-router'
import { Screen } from '../src/components/Screen'
import { LinkRow } from '../src/components/Linked'
import { Text } from '../src/components/Text'
import { Button, Row, Rows, Section } from '../src/components/ui'
import { config } from '../src/lib/config'
import { PRIVACY_URL, REPO_URL, SECURITY_URL, SUPPORT_EMAIL, TERMS_URL } from '../src/lib/links'

const ANSWERS: { q: string; a: string }[] = [
  { q: 'A company says it has nothing about me. Is that good?', a: 'It answered that it found no record of you with the details in the letter. That closes the request, but nothing was deleted and it does not prove that it holds nothing, so it is counted apart from removals.' },
  { q: 'A company “waits for our next step”. What does that mean?', a: 'We have a web form to fill in there, or a confirmation link to open. You do not need to do anything. If we cannot finish, its report says why, and what still happens.' },
  { q: 'A company wrote to my own inbox. What now?', a: 'Do not send an ID. You can leave it unanswered: the request runs through your Sepia mailbox. If it says it deleted your data, or that it found no record of you, open that request and record its answer there.' },
  { q: 'How do I stop everything?', a: 'Pause everything in Settings, for as long as you like. Take your permission back there too: all new work stops, and that is recorded. Or delete your account and everything in it, under Information.' },
]

/** Help: the common questions, a person to write to, and where the terms and the code are. */
export default function Help() {
  const self = config.mode === 'self'
  return (
    <>
      <Stack.Screen options={{ title: 'Help' }} />
      <Screen deep title={self ? 'Where to look when something is off.' : 'Look it up, or ask a person.'}>
        <Section title="Common questions">
          <Rows>
            {ANSWERS.map((x, i) => (
              <Row
                key={x.q}
                label={x.q}
                detail={
                  <Text variant="small" tone="muted">
                    {x.a}
                  </Text>
                }
              />
            ))}
          </Rows>
        </Section>

        {self ? (
          <Section title="Your own installation">
            <Text tone="muted">Nobody at Sepia Privacy can see your installation or your data. The self-hosting guide and the issue tracker are with the code.</Text>
            <LinkRow label="Code, guide and issues" url={REPO_URL} />
          </Section>
        ) : (
          <Section title="Write to us">
            <Text variant="bodyStrong" selectable>
              {SUPPORT_EMAIL}
            </Text>
            <Text variant="small" tone="muted">
              A person reads it. Write from the address you sign in with, and never send an ID or a password: we will not ask for one.
            </Text>
            <Button label="Write an email" variant="secondary" size="sm" onPress={() => void Linking.openURL(`mailto:${SUPPORT_EMAIL}`)} style={{ alignSelf: 'flex-start' }} />
          </Section>
        )}

        <Section title="To read">
          <Rows>
            <Row label="What we do with your information" onPress={() => router.push('/information')} />
            {self ? null : (
              <>
                <LinkRow label="Terms" url={TERMS_URL} />
                <LinkRow label="Privacy policy" url={PRIVACY_URL} />
                <LinkRow label="Security" url={SECURITY_URL} />
                <LinkRow label="The source code (MIT)" url={REPO_URL} />
              </>
            )}
          </Rows>
        </Section>
      </Screen>
    </>
  )
}
