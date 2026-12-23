import { Linking } from 'react-native'
import { router, Stack } from 'expo-router'
import { Screen } from '../src/components/Screen'
import { LinkRow } from '../src/components/Linked'
import { Text } from '../src/components/Text'
import { Button, Row, Rows, Section } from '../src/components/ui'
import { config } from '../src/lib/config'
import { PRIVACY_URL, REPO_URL, SECURITY_URL, SUPPORT_EMAIL, TERMS_URL } from '../src/lib/links'

const ANSWERS: { q: string; a: string }[] = [
  { q: 'What does “No record found” mean?', a: 'The broker answered that it found no record of you with the details in the letter. That closes the request, but nothing was deleted and it does not prove the broker holds nothing, so it is counted apart from removals.' },
  { q: 'Why does a request say “With Sepia”?', a: 'Your agent has the next step: a web form to fill in or a confirmation link to open. You do not need to do anything. If it cannot finish, the request page says why, and what still happens.' },
  { q: 'A broker wrote to my own inbox. What now?', a: 'Do not send an ID. You can leave it unanswered: the request runs through your Sepia mailbox. If the broker says it deleted your data, or that it found no record of you, open that request and record its answer there.' },
  { q: 'How do I stop everything?', a: 'Settings has three levels: pause your agent, withdraw the authorization (stops all new work and is recorded), or delete your account and everything in it.' },
]

/** Help: the common questions, a person to write to, and where the terms and the code are. */
export default function Help() {
  const self = config.mode === 'self'
  return (
    <>
      <Stack.Screen options={{ title: 'Help' }} />
      <Screen width="column" topInset={false} title="Help" subtitle={self ? 'You run Sepia yourself. Here is where to look when something is off.' : 'Answers, and a person to write to.'}>
        <Section title="Common questions">
          <Rows>
            {ANSWERS.map((x, i) => (
              <Row
                key={x.q}
                label={x.q}
                detail={
                  <Text variant="callout" tone="muted">
                    {x.a}
                  </Text>
                }
                last={i === ANSWERS.length - 1}
              />
            ))}
          </Rows>
        </Section>

        {self ? (
          <Section title="Your own installation">
            <Text tone="muted">Nobody at Sepia Privacy can see your installation or your data. The self-hosting guide and the issue tracker are with the code.</Text>
            <LinkRow label="Code, guide and issues" url={REPO_URL} last />
          </Section>
        ) : (
          <Section title="Write to us">
            <Text variant="bodyStrong" selectable>
              {SUPPORT_EMAIL}
            </Text>
            <Text variant="callout" tone="muted">
              A person reads it. Write from the address you sign in with, and never send an ID or a password: we will not ask for one.
            </Text>
            <Button label="Write an email" variant="secondary" size="sm" onPress={() => void Linking.openURL(`mailto:${SUPPORT_EMAIL}`)} style={{ alignSelf: 'flex-start' }} />
          </Section>
        )}

        <Section title="The fine print">
          <Rows>
            <Row label="What we do with your information" onPress={() => router.push('/your-information')} last={self} />
            {self ? null : (
              <>
                <LinkRow label="Terms" url={TERMS_URL} />
                <LinkRow label="Privacy policy" url={PRIVACY_URL} />
                <LinkRow label="Security" url={SECURITY_URL} />
                <LinkRow label="The source code (MIT)" url={REPO_URL} last />
              </>
            )}
          </Rows>
        </Section>
      </Screen>
    </>
  )
}
