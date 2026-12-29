import { View } from 'react-native'
import Animated, { FadeIn } from 'react-native-reanimated'
import { Text } from '../components/Text'
import { Link } from '../components/ui'
import { useMotion } from '../lib/motion'
import { outbox, Undone, useOutbox } from '../lib/undo'
import { optionLabel } from '../lib/words'
import { useDependentName } from '../profile/ProfileProvider'

/** A question just answered on the phone, and for a few seconds the way to take it back (lib/undo.ts). */
export function Answered({ id, answer, words }: { id: string; answer: string; /** In place of "You answered: …". */ words?: string }) {
  const motion = useMotion()
  const dependent = useDependentName()
  const canUndo = useOutbox().undoable.has(id)
  return (
    <Animated.View entering={motion(FadeIn.duration(150))} style={{ gap: 2 }}>
      <Text accessibilityLiveRegion="polite">{words ?? (answer ? `You answered: ${optionLabel(answer, dependent)}.` : 'Done.')}</Text>
      {canUndo ? <Link role="button" label="Undo" says="Undo. Your answer is sent in a few seconds" onPress={() => outbox.undo(id)} /> : <View style={{ height: 44 }} />}
    </Animated.View>
  )
}

/** What went wrong with the last press, in red. Taking an answer back is nothing wrong. */
export function Wrong({ error, otherwise = 'That did not work. Try again.' }: { error: unknown; otherwise?: string }) {
  return !error || error instanceof Undone ? null : (
    <Text variant="small" tone="danger" role="alert">
      {error instanceof Error ? error.message : otherwise}
    </Text>
  )
}
