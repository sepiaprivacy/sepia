import { View } from 'react-native'
import { useLocalSearchParams } from 'expo-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError } from '../src/api'
import { AuthShell } from '../src/auth/AuthShell'
import { useConfirm } from '../src/components/Confirm'
import { LogoLockup } from '../src/components/Logo'
import { Screen } from '../src/components/Screen'
import { DocumentText, Sheet } from '../src/components/Sheet'
import { Text } from '../src/components/Text'
import { Button, Loading, SectionTitle } from '../src/components/ui'
import { longDate, shortDate, signedDate } from '../src/lib/format'
import { SUPPORT_EMAIL } from '../src/lib/links'
import { useTheme } from '../src/theme/ThemeProvider'
import { space } from '../src/theme/tokens'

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
  if (!token) return <AuthShell shape="ring" title="This link is incomplete." lead="This page opens from the private link in the email you were sent. The link is missing here." />
  if (q.isPending) return <Loading label="Loading" />
  const d = q.data
  if (!d) {
    const gone = q.error instanceof ApiError && q.error.status === 404
    return (
      <AuthShell shape="ring" title={gone ? 'This link does not work.' : "This page didn't load."} lead={q.error instanceof Error ? q.error.message : 'Something went wrong.'}>
        {gone ? null : <Button label="Try again" size="lg" onPress={() => void q.refetch()} style={{ alignSelf: 'flex-start' }} />}
      </AuthShell>
    )
  }
  const failed = d.stoppedAt ? start.error : stop.error
  const manager = d.managedBy ?? 'the person who manages this'
  const askStop = async () => {
    const ok = await confirm({
      title: 'Stop everything?',
      message: `Sepia stops at once. The authorization signed for you is withdrawn, and nothing more is sent or submitted in your name. ${d.managedBy ?? 'The person who manages this'} is told that you asked, and cannot start it again. Only you can, from this page. Letters already sent cannot be unsent.`,
      confirmLabel: 'Stop everything',
      destructive: true,
    })
    if (ok) stop.mutate()
  }
  return (
    <Screen
      width="column"
      top={
        <View style={{ paddingBottom: space.xxl }}>
          <LogoLockup height={26} />
        </View>
      }
      title={d.name ? `For ${d.name}` : 'What is done in your name'}
      subtitle="What Sepia Privacy does in your name."
    >
      <View style={{ gap: space.md }}>
        <Text style={{ fontSize: 17, lineHeight: 26 }}>
          {d.managedBy ?? 'Someone who looks after your affairs'} uses Sepia Privacy to ask data brokers to delete your personal data, and says you agreed to that. Sepia writes the requests and reads the answers. It never sends anyone an identity document.
        </Text>
        <Text variant="callout" tone="muted">
          Only someone with this link sees this page. It works until {longDate(d.expiresAt)}.
        </Text>
      </View>

      <View style={{ gap: space.md, paddingVertical: space.xl, borderTopWidth: 1, borderBottomWidth: 1, borderColor: c.line, alignItems: 'flex-start' }}>
        {d.stoppedAt ? (
          <>
            <Text variant="headline">You stopped everything on {longDate(d.stoppedAt)}.</Text>
            <Text tone="muted">
              The authorization signed for you was withdrawn. Nothing more is sent in your name, and {manager} cannot start it again. If you want your data deleted from Sepia too, write to {SUPPORT_EMAIL}.
            </Text>
            <Text tone="muted">Changed your mind? You can allow it again. Nothing is sent until {manager} signs for you again.</Text>
            <Button label="Allow it again" variant="secondary" loading={start.isPending} onPress={() => start.mutate()} style={{ marginTop: space.xs }} />
          </>
        ) : (
          <>
            <Text variant="headline">{d.status === 'paused' ? 'It is paused right now.' : 'It is running.'}</Text>
            <Text tone="muted">If you did not agree to this, or you have changed your mind, you can stop it here. You do not have to give a reason.</Text>
            <Button label="Stop everything" variant="danger" loading={stop.isPending} onPress={() => void askStop()} style={{ marginTop: space.xs }} />
          </>
        )}
        {failed ? (
          <Text variant="callout" tone="danger" role="alert">
            {failed instanceof Error ? failed.message : 'That did not work. Try again.'}
          </Text>
        ) : null}
      </View>

      <View>
        <SectionTitle title="So far" />
        <Rows
          rows={[
            ['Requests sent', d.totals.contacted],
            ['Confirmed deleted', d.totals.confirmedDeleted],
            ['Said they found no record', d.totals.noRecord],
            ['Opted out', d.totals.optedOut],
            ['Waiting for an answer', d.totals.waiting],
          ].map(([label, n]) => ({ key: String(label), left: String(label), right: String(n), number: true }))}
        />
      </View>

      {d.authorization ? (
        <View>
          <SectionTitle title="The authorization signed for you" note={`Signed by ${d.authorization.signedBy} on ${signedDate(d.authorization.signedAt)}.`} />
          <Sheet style={{ padding: space.xl }}>
            <DocumentText text={d.authorization.text ?? 'The text of this authorization was not stored when it was signed.'} />
          </Sheet>
        </View>
      ) : null}

      <View>
        <SectionTitle title="Every company written to" note={d.requests.length ? undefined : 'None yet.'} />
        {d.requests.length ? <Rows rows={d.requests.map((r, i) => ({ key: `${r.broker}-${i}`, left: r.broker, note: r.sentAt ? `Sent ${shortDate(r.sentAt)}` : undefined, right: r.label }))} /> : null}
      </View>
    </Screen>
  )
}

/** A ruled list: a name on the left, what it comes to on the right. */
function Rows({ rows }: { rows: { key: string; left: string; note?: string; right: string; number?: boolean }[] }) {
  const { c } = useTheme()
  return (
    <View style={{ borderBottomWidth: 1, borderBottomColor: c.line }}>
      {rows.map((r) => (
        <View key={r.key} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.lg, minHeight: 48, paddingVertical: space.sm, borderTopWidth: 1, borderTopColor: c.line }}>
          <View style={{ flex: 1 }}>
            <Text style={r.number ? undefined : { fontWeight: '500' }}>{r.left}</Text>
            {r.note ? (
              <Text variant="caption" tone="faint">
                {r.note}
              </Text>
            ) : null}
          </View>
          {r.number ? (
            <Text variant="headline" role={undefined} style={{ fontVariant: ['tabular-nums'] }}>
              {r.right}
            </Text>
          ) : (
            <Text variant="micro" tone="muted" style={{ textAlign: 'right', flexShrink: 1 }}>
              {r.right}
            </Text>
          )}
        </View>
      ))}
    </View>
  )
}
