import { useEffect, useState, type ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import { router } from 'expo-router'
import { useMutation } from '@tanstack/react-query'
import Animated, { FadeIn } from 'react-native-reanimated'
import type { HouseholdMember } from '@sepia/contracts'
import { api, useRefresh } from '../../src/api'
import { Screen } from '../../src/components/Screen'
import { Text } from '../../src/components/Text'
import { Caret, ErrorState, Link, underline } from '../../src/components/ui'
import { Question } from '../../src/asks/Question'
import { useTheme } from '../../src/theme/ThemeProvider'
import { Statement, Statements } from '../../src/frame/Statement'
import { useHomeInk } from '../../src/home/Ink'
import { Names, Roll } from '../../src/home/Names'
import { Next } from '../../src/home/Next'
import { useHome, type HomeView } from '../../src/home/useHome'
import { useConfirm } from '../../src/components/Confirm'
import { everyoneSaid } from '../../src/lib/everyone'
import { haptics } from '../../src/lib/haptics'
import { useMotion } from '../../src/lib/motion'
import { People } from '../../src/profile/People'
import { useProfile } from '../../src/profile/ProfileProvider'

/** Which of the two Home shows somebody who looks after others. It holds while the app is open. */
let everyoneOn = true

/**
 * Where am I listed, and do you need me? Always in the same order: whose page it is, the answer, the sites by name, at most one thing to
 * do, and what runs now. On the ink lies the newest proof. It never lists anything else.
 */
export default function Home() {
  const home = useHome()
  const { manageable, household, activeId, switchTo } = useProfile()
  const several = manageable.some((m) => !m.isMe)
  const ink = useHomeInk(home, several)
  const [all, setAll] = useState(everyoneOn)
  const show = (everyone: boolean) => {
    setAll((everyoneOn = everyone))
    if (everyone && activeId) void switchTo(null)
  }
  // Opened for somebody else, from an alert or another page: that is whom to show.
  useEffect(() => {
    if (activeId) setAll((everyoneOn = false))
  }, [activeId])
  const top = <People everyone={several ? { on: all && !activeId, set: show } : undefined} />
  if (several && all && !activeId && household) return <Everyone members={household.members} top={top} home={home} ink={ink} onOpen={() => show(false)} />
  if (!home.ready) return <Screen answer top={top} title={home.error ? undefined : 'One moment.'}>{home.error ? <ErrorState error={home.error} onRetry={() => void home.refetch()} /> : null}</Screen>
  const { said, facts } = home
  // What is to be done stands before the sites it is not about.
  const after = !home.shown.now.length && home.shown.behind.length > 0
  return (
    <Screen
      answer
      top={
        <>
          {top}
          {home.error ? (
            <View style={{ marginBottom: 20 }}>
              <ErrorState error={home.error} since={home.since} onRetry={() => void home.refetch()} />
            </View>
          ) : null}
        </>
      }
      title={said.said}
      lead={
        said.more || (after ? home.shown.now : home.names).length || said.state === 'searching' ? (
          <View>
            {said.more ? (
              <Text variant="lead" tone="muted">
                {said.more}
              </Text>
            ) : null}
            {said.state === 'searching' && facts.search ? <Roll report={facts.search} name={facts.name} /> : <Names groups={home.shown.now} behind={after ? [] : home.shown.behind} searchId={facts.search?.scan?.id ?? null} />}
          </View>
        ) : undefined
      }
      ink={ink}
      foot={<Now home={home} />}
      onRefresh={home.refetch}
    >
      <Next home={home} />
      {after ? <Names groups={[]} behind={home.shown.behind} searchId={facts.search?.scan?.id ?? null} /> : null}
      {said.state === 'nothing' && facts.search?.scan ? <Link label="See each site" onPress={() => router.push({ pathname: '/search/[id]', params: { id: facts.search!.scan!.id } })} style={{ marginTop: -20 }} /> : null}
    </Screen>
  )
}

/**
 * What runs at this moment, with the caret after it, and on a line of its own what is known or comes next. Nothing here is announced to a
 * screen reader: steps follow each other all day, and what matters changes the sentence at the top, which is.
 */
function Now({ home }: { home: HomeView }) {
  const { what, then, tally, noAnswer, id } = useCalm(home.now)
  const motion = useMotion()
  const { c } = useTheme()
  const scan = home.facts.search?.scan?.id
  if (!what && !then) return null
  return (
    <View style={{ gap: 6 }}>
      {what ? (
        <Animated.View key={id} entering={motion(FadeIn.duration(300))}>
          <Text variant="small">
            {what}
            <Caret />
          </Text>
        </Animated.View>
      ) : null}
      {then && tally ? (
        <Pressable role="link" accessibilityLabel={`${then} See them in Reports`} onPress={() => router.push({ pathname: '/reports', params: { show: 'companies' } })} hitSlop={{ top: 8, bottom: 8 }} style={{ alignSelf: 'flex-start' }}>
          {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => (
            <Text variant="small" tone="muted" style={underline(c, pressed || !!hovered)}>
              {then}
            </Text>
          )}
        </Pressable>
      ) : then ? (
        <Text variant="small" tone="muted">
          {then}
        </Text>
      ) : null}
      {noAnswer && scan ? <Link label={noAnswer === 1 ? 'Which one' : 'Which ones'} says="Which sites gave no answer, and what each did" onPress={() => router.push({ pathname: '/search/[id]', params: { id: scan, part: 'no-answer' } })} /> : null}
    </View>
  )
}

/** Steps can follow each other every second. The line changes at most every four, and those in between are left out. */
function useCalm(now: HomeView['now']): HomeView['now'] {
  const [shown, setShown] = useState({ now, at: Date.now() })
  useEffect(() => {
    if (now.id === shown.now.id && now.then === shown.now.then && now.what === shown.now.what) return
    const t = setTimeout(() => setShown({ now, at: Date.now() }), Math.max(0, shown.at + 4_000 - Date.now()))
    return () => clearTimeout(t)
  }, [now.id, now.what, now.then, now.noAnswer, shown])
  return shown.now
}

/** Everybody at once: one line each, which opens their page. */
// What is known of one person is not said of all of them, so the line at the foot has only what runs.
function Everyone({ members, top, home, ink, onOpen }: { members: HouseholdMember[]; top: ReactNode; home: HomeView; ink: ReactNode; onOpen: () => void }) {
  const { switchTo } = useProfile()
  const refresh = useRefresh()
  const confirm = useConfirm()
  const { said, lines } = everyoneSaid(members)
  // Of the login itself, and so of everybody here: an email that does not arrive, a payment that failed, our own side standing still.
  const account = home.asks.all.filter((a) => a.kind === 'email_bounced' || a.kind === 'payment')
  const down = home.said.state === 'trouble' ? home.said : null
  const own = members.find((m) => m.isMe)?.profileId
  const back = useMutation({
    mutationFn: (profileId: string) => api.revokeInvite(profileId),
    onSuccess: () => {
      haptics.success()
      void refresh()
    },
  })
  return (
    <Screen answer top={top} title={said} lead={down ? <Text variant="lead" tone="muted">{`${down.said} ${down.more ?? ''}`}</Text> : undefined} ink={ink} foot={home.ready && home.now.what ? <Now home={{ ...home, now: { ...home.now, then: '', tally: false, noAnswer: 0 } }} /> : null} onRefresh={async () => void (await Promise.all([home.refetch(), refresh()]))}>
      {account.map((a) => (
        <Question key={a.key} ask={a} />
      ))}
      <Statements>
        {lines.map((l) => (
          <Statement key={l.profileId} id={l.profileId} title={l.title} says={[l.title, l.said, l.waits].filter(Boolean).join('. ').replace(/([.?])\./g, '$1')} detail={<Detail said={l.said} waits={l.waits} />} onPress={l.open ? () => (onOpen(), void switchTo(l.profileId === own ? null : l.profileId)) : undefined}>
            {l.invited ? (
              <Link
                role="button"
                label="Take the invitation back"
                onPress={async () => {
                  if (await confirm({ title: 'Take the invitation back?', message: 'The link we sent stops working. You can invite them again later.', confirmLabel: 'Take it back', destructive: true })) back.mutate(l.profileId)
                }}
              />
            ) : null}
          </Statement>
        ))}
      </Statements>
    </Screen>
  )
}

const Detail = ({ said, waits }: { said: string; waits: string | null }) => (
  <View>
    <Text variant="small" tone="muted">
      {said}
    </Text>
    {waits ? <Text variant="small">{waits}</Text> : null}
  </View>
)
