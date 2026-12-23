import { View } from 'react-native'
import { useLocalSearchParams } from 'expo-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../src/api'
import { useConfirm } from '../src/components/Confirm'
import { Screen } from '../src/components/Screen'
import { Text } from '../src/components/Text'
import { Button, Card, ErrorState, Loading, Notice, SectionTitle } from '../src/components/ui'
import { longDate, shortDate } from '../src/lib/format'
import { SUPPORT_EMAIL } from '../src/lib/links'
import { useTheme } from '../src/theme/ThemeProvider'
import { radius, space } from '../src/theme/tokens'

/**
 * What an adult who is managed by someone else sees through their private link: who acts for them, the authorization
 * that was signed in their name, every request made for them, and one button that stops it all. No account, no
 * sign-in: the link is the key, so this page shows no letters, replies or addresses.
 */
export default function Shared() {
  const { c } = useTheme()
  const { token } = useLocalSearchParams<{ token?: string }>()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const key = ['shared', token ?? ''] as const
  const q = useQuery({ queryKey: key, queryFn: () => api.sharedView(token ?? ''), enabled: !!token, retry: false })
  const stop = useMutation({ mutationFn: () => api.sharedStop(token ?? ''), onSuccess: (v) => qc.setQueryData(key, v) })
  const start = useMutation({ mutationFn: () => api.sharedStart(token ?? ''), onSuccess: (v) => qc.setQueryData(key, v) })
  if (!token) {
    return (
      <Screen width="column" title="Sepia Privacy">
        <Notice tone="warn">This page opens from the private link in the email you were sent. The link is missing here.</Notice>
      </Screen>
    )
  }
  if (q.isPending) return <Loading label="Loading" />
  const d = q.data
  const askStop = async () => {
    const ok = await confirm({
      title: 'Stop everything?',
      message: `Sepia stops at once. The authorization signed for you is withdrawn, and nothing more is sent or submitted in your name. ${d?.managedBy ?? 'The person who manages this'} is told that you asked, and cannot start it again. Only you can, from this page. Letters already sent cannot be unsent.`,
      confirmLabel: 'Stop everything',
      destructive: true,
    })
    if (ok) stop.mutate()
  }
  return (
    <Screen width="column" title={d?.name ? `For ${d.name}` : 'Sepia Privacy'} subtitle="What Sepia Privacy does in your name.">
      {q.error ? <ErrorState error={q.error} /> : null}
      {d ? (
        <>
          <Card style={{ gap: space.md }}>
            <Text>
              {d.managedBy ?? 'Someone who looks after your affairs'} uses Sepia Privacy to ask data brokers to delete your personal data, and says you agreed to that. Sepia writes the requests and reads the answers. It never sends anyone an identity document.
            </Text>
            <Text variant="caption" tone="muted">
              Only someone with this link sees this page. It works until {longDate(d.expiresAt)}.
            </Text>
          </Card>

          {d.stoppedAt ? (
            <Card style={{ gap: space.md }}>
              <Notice tone="warn" icon="hand-left-outline">
                You asked for everything to stop on {longDate(d.stoppedAt)}. The authorization signed for you was withdrawn. Nothing more is sent in your name, and {d.managedBy ?? 'the person who manages this'} cannot start it again. If you want your data deleted from Sepia too, write to {SUPPORT_EMAIL}.
              </Notice>
              <Text variant="callout" tone="muted">
                Changed your mind? You can allow it again. Nothing is sent until {d.managedBy ?? 'the person who manages this'} signs for you again.
              </Text>
              <Button label="Allow it again" variant="secondary" loading={start.isPending} onPress={() => start.mutate()} style={{ alignSelf: 'flex-start' }} />
              {start.error ? (
                <Text variant="caption" tone="danger" role="alert">
                  {start.error instanceof Error ? start.error.message : 'That did not work. Try again.'}
                </Text>
              ) : null}
            </Card>
          ) : (
            <Card style={{ gap: space.md }}>
              <Text variant="bodyStrong">{d.status === 'paused' ? 'It is paused right now.' : 'It is running.'}</Text>
              <Text variant="callout" tone="muted">
                If you did not agree to this, or you have changed your mind, you can stop it here. You do not have to give a reason.
              </Text>
              <Button label="Stop everything" variant="danger" icon="hand-left-outline" loading={stop.isPending} onPress={() => void askStop()} style={{ alignSelf: 'flex-start' }} />
              {stop.error ? (
                <Text variant="caption" tone="danger" role="alert">
                  {stop.error instanceof Error ? stop.error.message : 'That did not work. Try again.'}
                </Text>
              ) : null}
            </Card>
          )}

          <View>
            <SectionTitle title="So far" />
            <Card style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.lg }}>
              {(
                [
                  ['Requests sent', d.totals.contacted],
                  ['Confirmed deleted', d.totals.confirmedDeleted],
                  ['Said they found no record', d.totals.noRecord],
                  ['Opted out', d.totals.optedOut],
                  ['Waiting for an answer', d.totals.waiting],
                ] as const
              ).map(([label, n]) => (
                <View key={label} style={{ flexGrow: 1, flexBasis: 120 }}>
                  <Text variant="number">{n}</Text>
                  <Text variant="caption" tone="muted">
                    {label}
                  </Text>
                </View>
              ))}
            </Card>
          </View>

          {d.authorization ? (
            <View>
              <SectionTitle title="The authorization signed for you" note={`Signed by ${d.authorization.signedBy} on ${longDate(d.authorization.signedAt)}.`} />
              <Card>
                <View style={{ borderRadius: radius.md, backgroundColor: c.sunken, padding: space.md }}>
                  <Text variant="callout" selectable style={{ lineHeight: 22 }}>
                    {d.authorization.text ?? 'The text of this authorization was not stored when it was signed.'}
                  </Text>
                </View>
              </Card>
            </View>
          ) : null}

          <View>
            <SectionTitle title="Every company written to" note={d.requests.length ? undefined : 'None yet.'} />
            {d.requests.length ? (
              <Card padded={false}>
                {d.requests.map((r, i) => (
                  <View key={`${r.broker}-${i}`} style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, paddingHorizontal: space.lg, borderBottomWidth: i === d.requests.length - 1 ? 0 : 1, borderBottomColor: c.line }}>
                    <View style={{ flex: 1 }}>
                      <Text variant="bodyStrong" numberOfLines={1}>
                        {r.broker}
                      </Text>
                      <Text variant="caption" tone="faint">
                        {r.sentAt ? `sent ${shortDate(r.sentAt)}` : ''}
                      </Text>
                    </View>
                    <Text variant="caption" tone="muted">
                      {r.label}
                    </Text>
                  </View>
                ))}
              </Card>
            ) : null}
          </View>
        </>
      ) : null}
    </Screen>
  )
}
