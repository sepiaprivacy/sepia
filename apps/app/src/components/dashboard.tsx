import { memo, useState } from 'react'
import { Pressable, View } from 'react-native'
import { router } from 'expo-router'
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useStanding } from '../billing/useStanding'
import { api, queryKeys, type ActivityItem, type Dashboard, type RequestRow, type Task } from '../api'
import { haptics } from '../lib/haptics'
import { brandName, relative, shortDate, time } from '../lib/format'
import { useMotion } from '../lib/motion'
import { NATIVE } from '../lib/platform'
import { spoken } from '../lib/speak'
import { outbox, Undone, useOutbox } from '../lib/undo'
import { agentLine, optionLabel } from '../lib/words'
import { useDependentName } from '../profile/ProfileProvider'
import { useLayout, useTheme } from '../theme/ThemeProvider'
import { space } from '../theme/tokens'
import { Text } from './Text'
import { Linked } from './Linked'
import { Actions, ArrowLink, Button, Pill, PulseDot, Row, standing } from './ui'

/** "Agent working…" with a breathing dot, "Next check in 3h", or "Agent paused". */
export function AgentStatus({ agent }: { agent: Dashboard['agent'] }) {
  const { c } = useTheme()
  const working = agent.status === 'working'
  const label = agentLine(agent, useStanding())
  const { scale } = useLayout()
  return (
    <View style={{ flexDirection: 'row', alignItems: scale > 1.2 ? 'flex-start' : 'center', gap: 8, minHeight: 24, alignSelf: 'flex-start', maxWidth: '100%' }} accessible={NATIVE || undefined} accessibilityLabel={NATIVE ? spoken(label) : label} accessibilityLiveRegion="polite" aria-live="polite">
      <View style={scale > 1.2 ? { height: 16 * scale, justifyContent: 'center' } : undefined}>
        <PulseDot on={working} color={agent.status === 'paused' || working ? c.brand : c.faint} />
      </View>
      <Text variant="micro" tone="muted" style={{ flexShrink: 1 }}>
        {label}
      </Text>
    </View>
  )
}

/** Longer card texts open with their first lines; the rest is one tap away, in place. */
const LONG = 220

/**
 * One thing that needs the person: the question, then a way to deal with it without leaving the app. A card about a
 * message, or with more than two choices, opens its own page (the message in full, every choice with what follows). A
 * simple yes/no is answered right here.
 */
export function TaskCard({ task, last }: { task: Task; last?: boolean }) {
  const { c } = useTheme()
  const { wide } = useLayout()
  const qc = useQueryClient()
  const [picked, setPicked] = useState<string | null>(null)
  const long = task.body.length > LONG
  const [open, setOpen] = useState(!long)
  const resolve = useMutation({
    mutationFn: (answer: string | undefined) => outbox.hold(task.id, answer ?? '', () => api.resolveTask(task.id, answer)),
    onMutate: (answer) => setPicked(answer ?? 'ok'),
    onSuccess: () => {
      haptics.success()
      qc.setQueryData<Dashboard>(queryKeys.dashboard, (d) => (d ? { ...d, tasks: d.tasks.filter((t) => t.id !== task.id) } : d))
      void qc.invalidateQueries({ queryKey: queryKeys.dashboard })
      // The household's own lines count the same questions.
      void qc.invalidateQueries({ queryKey: queryKeys.household })
      void qc.invalidateQueries({ queryKey: queryKeys.progress })
      void qc.invalidateQueries({ queryKey: queryKeys.peopleSearch })
      if (task.ref) void qc.invalidateQueries({ queryKey: queryKeys.request(task.ref) })
    },
    onError: () => setPicked(null),
  })
  const motion = useMotion()
  // The complaint card: the packet is a file to read and file with the regulator. Sepia never files it.
  const packet = useMutation({ mutationFn: () => api.complaintPacket(task.id) })
  const dependent = useDependentName()
  // "MyLife won't remove you without your birth year. Add it?": the answer is the detail itself, in the details form.
  const addDetail = task.kind === 'add_detail' ? (/date of birth/.test(task.title) ? 'birthDate' : 'birthYear') : null
  const openPage = () => router.push(`/task/${task.id}`)
  const needsPage = !!task.messageId || !!task.handover || task.options.length > 2
  const picks = task.options.length ? task.options : [undefined]
  const error = (resolve.error instanceof Undone ? null : resolve.error) ?? packet.error
  const held = useOutbox().answers.get(task.id)
  if (NATIVE && held !== undefined) return <Answered id={task.id} answer={held} title={task.title} last={last} />
  return (
    <Animated.View exiting={motion(FadeOut.duration(200))}>
      <View style={{ flexDirection: wide ? 'row' : 'column', columnGap: space.xxxl, rowGap: space.sm, paddingTop: space.lg, paddingBottom: last ? 0 : space.lg, borderBottomWidth: last ? 0 : 1, borderBottomColor: c.line }}>
        {/* The same two columns as a <Section>, so every text on the page starts on one line. */}
        <View style={{ width: wide ? 240 : undefined, gap: space.xs }}>
          <Text variant="bodyStrong">{task.title}</Text>
          <Text variant="micro" tone="muted">
            {relative(task.createdAt)}
          </Text>
        </View>
        <View style={{ flex: wide ? 1 : undefined, minWidth: 0, gap: space.md }}>
          <View style={{ gap: space.xs }}>
            {/* A card about mail that failed the sender check quotes its sender and subject: links in it get the warning. */}
            <Linked text={task.body} tone="muted" caution={task.kind === 'unclear_reply' && !task.ref} numberOfLines={open ? undefined : 3} />
            {long ? (
              <Text
                variant="caption"
                role="button"
                aria-expanded={open}
                accessibilityLabel={open ? 'Show less' : `Read all of it: ${task.title}`}
                onPress={() => {
                  setOpen(!open)
                }}
                style={{ textDecorationLine: 'underline', alignSelf: 'flex-start', paddingVertical: 13, marginVertical: -space.sm }}
                suppressHighlighting
              >
                {open ? 'Show less' : 'Read all of it'}
              </Text>
            ) : null}
          </View>
          <Actions>
            {addDetail ? <Button size="sm" label="Add it" onPress={() => router.push({ pathname: '/people-search', params: { add: addDetail } })} /> : null}
            {task.kind === 'complaint' ? <Button size="sm" label="Open the packet" loading={packet.isPending} onPress={() => packet.mutate()} /> : null}
            {needsPage ? (
              <Button size="sm" label={task.messageId ? 'Read it and answer' : task.handover ? 'Open it' : 'See the choices'} onPress={openPage} />
            ) : (
              picks.map((opt, i) => (
                <Button
                  key={opt ?? 'ack'}
                  size="sm"
                  variant={i === 0 && !addDetail && task.kind !== 'complaint' ? 'primary' : 'secondary'}
                  label={opt ? optionLabel(opt, dependent) : 'Got it'}
                  loading={resolve.isPending && picked === (opt ?? 'ok')}
                  disabled={resolve.isPending}
                  onPress={() => resolve.mutate(opt)}
                />
              ))
            )}
            {needsPage ? null : <ArrowLink label="What happens next" onPress={openPage} />}
          </Actions>
          {error ? (
            <Text variant="caption" tone="danger" role="alert">
              {error instanceof Error ? error.message : 'That did not work. Try again.'}
            </Text>
          ) : null}
        </View>
      </View>
    </Animated.View>
  )
}

/** A question just answered on the phone, and for a few seconds the way to take it back (lib/undo.ts). */
export function Answered({ id, answer, title, last = true }: { id: string; answer: string; /** What was asked, where that is no longer in sight. */ title?: string; last?: boolean }) {
  const { c } = useTheme()
  const motion = useMotion()
  const dependent = useDependentName()
  const canUndo = useOutbox().undoable.has(id)
  return (
    <Animated.View entering={motion(FadeIn.duration(150))} style={{ paddingVertical: space.lg, gap: space.xs, borderBottomWidth: last ? 0 : 1, borderBottomColor: c.line }}>
      {title ? (
        <Text variant="caption" tone="muted">
          {title}
        </Text>
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.lg, minHeight: 44 }}>
        <Text variant="bodyStrong" style={{ flex: 1 }} accessibilityLiveRegion="polite">
          {answer ? `You answered: ${optionLabel(answer, dependent)}.` : 'Done.'}
        </Text>
        {canUndo ? <Button label="Undo" size="sm" variant="secondary" hint="Your answer is sent in a few seconds" onPress={() => outbox.undo(id)} /> : null}
      </View>
    </Animated.View>
  )
}

/**
 * An open question as one line, on a phone's Home: what it is and since when. Its page has the message, every choice and
 * what follows from it. Four questions then fit under the figure, where four cards were two screens down.
 */
export function TaskRow({ task, last }: { task: Task; last?: boolean }) {
  const failed = useOutbox().failed.has(task.id)
  return <Row label={task.title} detail={failed ? 'Your answer was not sent. Open it to try again.' : relative(task.createdAt)} onPress={() => router.push(`/task/${task.id}`)} last={last} />
}

/** One line of the request list: the company, where it stands, and the date that matters. */
export const RequestRowItem = memo(function RequestRowItem({ row }: { row: RequestRow }) {
  const { c } = useTheme()
  const { wide, large } = useLayout()
  const deadline = row.group === 'waiting' && row.dueAt ? (row.overdue ? `${relative(row.dueAt).replace(' ago', '')} late` : `due ${relative(row.dueAt)}`) : row.sentAt ? `sent ${shortDate(row.sentAt)}` : 'not sent yet'
  const site = `${row.site || row.ref}${row.channel === 'form' ? ' · web form' : ''}`
  const date = (
    <Text variant="micro" color={row.overdue ? c.danger : c.muted} style={{ lineHeight: 24 }}>
      {deadline} →
    </Text>
  )
  return (
    <Pressable role="link" accessibilityLabel={NATIVE ? spoken(`${row.broker}, ${standing(row.group, row.label)}, ${deadline}`) : `${row.broker}, ${standing(row.group, row.label)}, ${deadline}`} onPress={() => router.push(`/request/${row.ref}`)}>
      {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => {
        const name = (
          <Text variant="bodyStrong" numberOfLines={1} style={{ flexShrink: 0, maxWidth: '100%', textDecorationLine: pressed || hovered ? 'underline' : 'none' }}>
            {brandName(row.broker)}
          </Text>
        )
        const domain = (
          <Text variant="caption" tone="muted" numberOfLines={1} style={{ flexShrink: 1 }}>
            {site}
          </Text>
        )
        return wide ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.lg, minHeight: 52, borderBottomWidth: 1, borderBottomColor: c.line }}>
            <View style={{ flex: 5, flexDirection: 'row', alignItems: 'baseline', gap: space.md, minWidth: 0 }}>
              {name}
              {domain}
            </View>
            <View style={{ flex: 3, minWidth: 0 }}>
              <Pill group={row.group} label={row.label} />
            </View>
            <View style={{ width: 148, alignItems: 'flex-end' }}>{date}</View>
          </View>
        ) : large ? (
          <View style={{ paddingVertical: space.md, gap: space.xs, borderBottomWidth: 1, borderBottomColor: c.line }}>
            <Text variant="bodyStrong">{brandName(row.broker)}</Text>
            <Pill group={row.group} label={row.label} />
            {date}
          </View>
        ) : (
          <View style={{ paddingVertical: space.md, gap: space.xs, borderBottomWidth: 1, borderBottomColor: c.line }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space.md }}>
              <View style={{ flex: 1, flexDirection: 'row', alignItems: 'baseline', gap: space.sm, minWidth: 0, overflow: 'hidden' }}>
                {name}
                {domain}
              </View>
              {date}
            </View>
            <Pill group={row.group} label={row.label} />
          </View>
        )
      }}
    </Pressable>
  )
})

const ACTOR: Record<ActivityItem['actor'], string> = { agent: 'Your agent', broker: 'Broker', user: 'You', system: 'Sepia' }

/** One line of the agent's feed, as the site draws it: the time, what happened, whose move it was. */
export function ActivityRow({ item, last, when }: { item: ActivityItem; last?: boolean; /** In a feed that is not grouped by day, the day instead of the hour. */ when?: string }) {
  const { c } = useTheme()
  const { large } = useLayout()
  const body = (hot: boolean) => (
    <View style={{ flexDirection: large ? 'column' : 'row', gap: large ? space.xs : space.md, paddingVertical: space.md, borderBottomWidth: last ? 0 : 1, borderBottomColor: c.line }}>
      <Text variant="micro" tone="muted" style={large ? undefined : { width: 68, lineHeight: 22 }}>
        {when ?? time(item.at)}
      </Text>
      <View style={{ flex: large ? undefined : 1, gap: 2 }}>
        <Text variant="callout" style={{ textDecorationLine: hot ? 'underline' : 'none' }}>
          {item.summary}
        </Text>
        <Text variant="caption" tone="muted">
          {ACTOR[item.actor] ?? 'Sepia'}
        </Text>
      </View>
      {item.ref && !large ? (
        <Text variant="micro" tone="muted" style={{ lineHeight: 22 }} aria-hidden>
          →
        </Text>
      ) : null}
    </View>
  )
  if (!item.ref) return body(false)
  return (
    <Pressable role="link" accessibilityLabel={NATIVE ? spoken(`${item.summary}. ${ACTOR[item.actor] ?? 'Sepia'}, ${when ?? time(item.at)}`) : item.summary} onPress={() => router.push(`/request/${item.ref}`)}>
      {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => body(pressed || !!hovered)}
    </Pressable>
  )
}
