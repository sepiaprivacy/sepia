import { useEffect, useState } from 'react'
import { Pressable, View } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import { router } from 'expo-router'
import Animated, { FadeOut, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, queryKeys, type ActivityItem, type Dashboard, type RequestRow, type Task } from '../api'
import { haptics } from '../lib/haptics'
import { brandName, relative, shortDate, time } from '../lib/format'
import { optionLabel } from '../lib/words'
import { useDependentName } from '../profile/ProfileProvider'
import { useTheme } from '../theme/ThemeProvider'
import { radius, space } from '../theme/tokens'
import { Text } from './Text'
import { Linked } from './Linked'
import { Button, Card, Pill, type IconName } from './ui'

/** "Working…" with a pulsing dot, "Idle · next run in 3h", or "Paused". */
export function AgentStatus({ agent }: { agent: Dashboard['agent'] }) {
  const { c } = useTheme()
  const reduced = useReducedMotion()
  const pulse = useSharedValue(1)
  const working = agent.status === 'working'
  useEffect(() => {
    pulse.value = working && !reduced ? withRepeat(withTiming(0.25, { duration: 700 }), -1, true) : 1
  }, [working, reduced, pulse])
  const dot = useAnimatedStyle(() => ({ opacity: pulse.value }))
  const color = agent.status === 'paused' ? c.warn : working ? c.group.removed : c.group.queued
  const label =
    agent.status === 'paused'
      ? 'Agent paused'
      : working
        ? 'Agent working…'
        : `Agent idle${agent.nextRunAt ? ` · next run ${relative(agent.nextRunAt)}` : ''}`
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, minHeight: 32, borderRadius: radius.sm, borderWidth: 1, borderColor: c.line, backgroundColor: c.surface, alignSelf: 'flex-start' }} accessibilityLabel={label} accessibilityLiveRegion="polite" aria-live="polite">
      <Animated.View style={[{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }, dot]} />
      <Text variant="caption" tone="muted">
        {label}
      </Text>
    </View>
  )
}

const TASK_ICON: Record<Task['kind'], IconName> = {
  approve_first_letters: 'paper-plane-outline',
  unclear_reply: 'help-circle-outline',
  form_blocked: 'browsers-outline',
  complaint: 'megaphone-outline',
  question: 'chatbubble-ellipses-outline',
  verify_email: 'mail-unread-outline',
  confirm_listing: 'person-circle-outline',
  add_detail: 'calendar-outline',
}

/**
 * A "Needs you" card: the question, then a way to deal with it without leaving the app. A card about a message, or
 * with more than two choices, opens its own page (the message in full, every choice with what follows). A simple
 * yes/no is answered right here.
 */
export function TaskCard({ task }: { task: Task }) {
  const { c } = useTheme()
  const qc = useQueryClient()
  const [picked, setPicked] = useState<string | null>(null)
  const resolve = useMutation({
    mutationFn: (answer: string | undefined) => api.resolveTask(task.id, answer),
    onMutate: (answer) => setPicked(answer ?? 'ok'),
    onSuccess: () => {
      haptics.success()
      qc.setQueryData<Dashboard>(queryKeys.dashboard, (d) => (d ? { ...d, tasks: d.tasks.filter((t) => t.id !== task.id) } : d))
      void qc.invalidateQueries({ queryKey: queryKeys.dashboard })
      void qc.invalidateQueries({ queryKey: queryKeys.peopleSearch })
      if (task.ref) void qc.invalidateQueries({ queryKey: queryKeys.request(task.ref) })
    },
    onError: () => setPicked(null),
  })
  // The complaint card: the packet is a file to read and file with the regulator. Sepia never files it.
  const packet = useMutation({ mutationFn: () => api.complaintPacket(task.id) })
  const color = c.group.needs_you
  const dependent = useDependentName()
  // "MyLife won't remove you without your birth year. Add it?": the answer is the detail itself, in the details form.
  const addDetail = task.kind === 'add_detail' ? (/date of birth/.test(task.title) ? 'birthDate' : 'birthYear') : null
  const open = () => router.push(`/task/${task.id}`)
  const needsPage = !!task.messageId || task.options.length > 2
  const picks = task.options.length ? task.options : [undefined]
  return (
    <Animated.View exiting={FadeOut.duration(200)} style={{ flexGrow: 1, flexBasis: 300 }}>
      <Card style={{ gap: space.md, height: '100%' }}>
        <View style={{ flexDirection: 'row', gap: space.md }}>
          <View style={{ width: 36, height: 36, borderRadius: 10, backgroundColor: color + '22', alignItems: 'center', justifyContent: 'center' }}>
            <Ionicons name={TASK_ICON[task.kind]} size={20} color={color} />
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Text variant="bodyStrong">{task.title}</Text>
            <Text variant="caption" tone="faint">
              {relative(task.createdAt)}
            </Text>
          </View>
        </View>
        {/* A card about mail that failed the sender check quotes its sender and subject: links in it get the warning. */}
        <Linked text={task.body} tone="muted" caution={task.kind === 'unclear_reply' && !task.ref} />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
          {addDetail ? <Button size="sm" icon="add" label="Add it" onPress={() => router.push({ pathname: '/people-search', params: { add: addDetail } })} /> : null}
          {task.kind === 'complaint' ? <Button size="sm" icon="document-text-outline" label="Open the packet" loading={packet.isPending} onPress={() => packet.mutate()} /> : null}
          {needsPage ? (
            <Button size="sm" icon={task.messageId ? 'mail-open-outline' : 'arrow-forward'} label={task.messageId ? 'Read it and answer' : 'See the choices'} onPress={open} />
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
          {needsPage ? null : <Button size="sm" variant="ghost" label="What happens next" onPress={open} />}
        </View>
        {resolve.error ? (
          <Text variant="caption" tone="danger" role="alert">
            {resolve.error instanceof Error ? resolve.error.message : 'Could not send your answer.'}
          </Text>
        ) : null}
        {packet.error ? (
          <Text variant="caption" tone="danger" role="alert">
            {packet.error instanceof Error ? packet.error.message : 'Could not open the packet.'}
          </Text>
        ) : null}
      </Card>
    </Animated.View>
  )
}

/** One row of the request list. */
export function RequestRowItem({ row }: { row: RequestRow }) {
  const { c } = useTheme()
  const deadline = row.group === 'waiting' && row.dueAt ? (row.overdue ? `${relative(row.dueAt).replace(' ago', '')} late` : `due ${relative(row.dueAt)}`) : row.sentAt ? `sent ${shortDate(row.sentAt)}` : 'not sent yet'
  return (
    <Pressable
      role="link"
      accessibilityLabel={`${row.broker}, ${row.label}, ${deadline}`}
      onPress={() => router.push(`/request/${row.ref}`)}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.md,
        paddingVertical: space.md,
        paddingHorizontal: space.lg,
        backgroundColor: pressed || hovered ? c.sunken : 'transparent',
      })}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="bodyStrong" numberOfLines={1}>
          {brandName(row.broker)}
        </Text>
        <Text variant="caption" tone="faint" numberOfLines={1}>
          {row.site || row.ref}
          {row.channel === 'form' ? ' · web form' : ''}
        </Text>
      </View>
      <View style={{ alignItems: 'flex-end', gap: 4, maxWidth: '55%' }}>
        <Pill group={row.group} label={row.label} />
        <Text variant="caption" color={row.overdue ? c.danger : c.faint} style={row.overdue ? { fontWeight: '700' } : undefined}>
          {deadline}
        </Text>
      </View>
      <Ionicons name="chevron-forward" size={16} color={c.faint} />
    </Pressable>
  )
}

const ACTIVITY_ICON: Record<string, IconName> = {
  letter_sent: 'mail-outline',
  batch: 'paper-plane-outline',
  reply: 'chatbubble-outline',
  form_submitted: 'camera-outline',
  form_failed: 'alert-circle-outline',
  form_started: 'browsers-outline',
  reminder_sent: 'alarm-outline',
  approved: 'checkmark-done-outline',
  answered: 'person-outline',
}

/** One line of the agent's feed. */
export function ActivityRow({ item, showTime = true }: { item: ActivityItem; showTime?: boolean }) {
  const { c } = useTheme()
  const tone = item.actor === 'broker' ? c.group.waiting : item.actor === 'user' ? c.group.needs_you : c.brand
  const icon = ACTIVITY_ICON[item.kind] ?? (item.actor === 'broker' ? 'business-outline' : 'document-text-outline')
  const body = (
    <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'flex-start', paddingVertical: space.sm }}>
      <View style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: tone + '1F', alignItems: 'center', justifyContent: 'center' }}>
        <Ionicons name={icon} size={16} color={tone} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="callout">{item.summary}</Text>
        {showTime ? (
          <Text variant="caption" tone="faint">
            {time(item.at)} · {item.actor === 'agent' ? 'Your agent' : item.actor === 'broker' ? 'Broker' : item.actor === 'user' ? 'You' : 'Sepia'}
          </Text>
        ) : null}
      </View>
      {item.ref ? <Ionicons name="chevron-forward" size={14} color={c.faint} style={{ marginTop: 8 }} /> : null}
    </View>
  )
  if (!item.ref) return body
  return (
    <Pressable role="link" accessibilityLabel={item.summary} onPress={() => router.push(`/request/${item.ref}`)} style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}>
      {body}
    </Pressable>
  )
}
