// Quill, the Broker Hub guide: a small hedgehog postie. Spines because hedgehogs protect themselves; a quill because
// Quill writes your letters; a green satchel because the letters go out from your own mailbox. See docs/QUILL.md.

import { useEffect } from 'react'
import { View, type StyleProp, type ViewStyle } from 'react-native'
import Svg, { Circle, Ellipse, G, Path, Rect } from 'react-native-svg'
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withRepeat, withSequence, withSpring, withTiming } from 'react-native-reanimated'

export type QuillPose = 'neutral' | 'waving' | 'thinking' | 'shocked' | 'proud' | 'celebrating'

const C = {
  outline: '#3A2A20',
  spine: '#6E4A33',
  spineLight: '#93694B',
  face: '#F6E7D2',
  belly: '#FCF4E8',
  limb: '#E9D0AE',
  ear: '#F2A9A0',
  eye: '#1E1915',
  blush: '#F2998F',
  foot: '#7A5238',
  bag: '#0F7A5A',
  bagDark: '#0A5A42',
  paper: '#FFFFFF',
  gold: '#F5B83D',
}

/** The spiky hood: alternate outer and inner points over the top of the head. */
function spinePath(cx: number, cy: number, outer: number, inner: number, spikes: number, from = -28, to = 208) {
  const pts: string[] = []
  const steps = spikes * 2
  for (let i = 0; i <= steps; i++) {
    const deg = from + ((to - from) * i) / steps
    const r = i % 2 === 0 ? inner : outer
    const a = (deg * Math.PI) / 180
    pts.push(`${(cx + r * Math.cos(a)).toFixed(1)} ${(cy - r * Math.sin(a)).toFixed(1)}`)
  }
  return `M${pts.join(' L')} Z`
}

const SPINES = spinePath(100, 118, 88, 66, 12)
const SPINES_BRISTLE = spinePath(100, 118, 98, 66, 12)
const SPINES_INNER = spinePath(100, 116, 74, 60, 11, -10, 190)

function Arm({ d }: { d: string }) {
  return (
    <G>
      <Path d={d} stroke={C.outline} strokeWidth={17} strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <Path d={d} stroke={C.limb} strokeWidth={11} strokeLinecap="round" strokeLinejoin="round" fill="none" />
    </G>
  )
}

function Eyes({ pose }: { pose: QuillPose }) {
  if (pose === 'proud' || pose === 'celebrating') {
    // Happy closed eyes.
    return (
      <G stroke={C.eye} strokeWidth={4} strokeLinecap="round" fill="none">
        <Path d="M72 114 Q80 104 88 114" />
        <Path d="M112 114 Q120 104 128 114" />
      </G>
    )
  }
  if (pose === 'shocked') {
    return (
      <G>
        <Circle cx={80} cy={112} r={11} fill={C.paper} stroke={C.outline} strokeWidth={2.5} />
        <Circle cx={120} cy={112} r={11} fill={C.paper} stroke={C.outline} strokeWidth={2.5} />
        <Circle cx={80} cy={113} r={4.5} fill={C.eye} />
        <Circle cx={120} cy={113} r={4.5} fill={C.eye} />
      </G>
    )
  }
  const dx = pose === 'thinking' ? 3 : 0
  const dy = pose === 'thinking' ? -3 : 0
  return (
    <G>
      <Ellipse cx={80 + dx} cy={112 + dy} rx={7} ry={9} fill={C.eye} />
      <Ellipse cx={120 + dx} cy={112 + dy} rx={7} ry={9} fill={C.eye} />
      <Circle cx={82.5 + dx} cy={108.5 + dy} r={2.6} fill={C.paper} />
      <Circle cx={122.5 + dx} cy={108.5 + dy} r={2.6} fill={C.paper} />
    </G>
  )
}

function Brows({ pose }: { pose: QuillPose }) {
  const p = { stroke: C.outline, strokeWidth: 3.5, strokeLinecap: 'round' as const, fill: 'none' }
  switch (pose) {
    case 'shocked':
      return (
        <G {...p}>
          <Path d="M70 92 Q79 86 88 90" />
          <Path d="M112 90 Q121 86 130 92" />
        </G>
      )
    case 'thinking':
      return (
        <G {...p}>
          <Path d="M73 99 L88 98" />
          <Path d="M113 95 Q121 90 129 95" />
        </G>
      )
    case 'proud':
      return (
        <G {...p}>
          <Path d="M72 99 Q80 95 88 99" />
          <Path d="M112 99 Q120 95 128 99" />
        </G>
      )
    default:
      return (
        <G {...p}>
          <Path d="M73 98 Q80 94 87 97" />
          <Path d="M113 97 Q120 94 127 98" />
        </G>
      )
  }
}

function Mouth({ pose }: { pose: QuillPose }) {
  switch (pose) {
    case 'shocked':
      return <Ellipse cx={100} cy={144} rx={5.5} ry={7} fill={C.outline} />
    case 'celebrating':
      return (
        <G>
          <Path d="M89 138 Q100 156 111 138 Z" fill={C.outline} />
          <Path d="M94 146 Q100 151 106 146 Q100 143 94 146 Z" fill={C.blush} />
        </G>
      )
    case 'thinking':
      return <Path d="M95 143 Q101 140 107 142" stroke={C.outline} strokeWidth={3} strokeLinecap="round" fill="none" />
    default:
      return <Path d="M91 139 Q100 148 109 139" stroke={C.outline} strokeWidth={3} strokeLinecap="round" fill="none" />
  }
}

function Arms({ pose }: { pose: QuillPose }) {
  switch (pose) {
    case 'waving':
      return (
        <G>
          <Arm d="M62 156 Q54 168 56 178" />
          <Arm d="M138 150 Q156 136 166 108" />
          <G stroke={C.outline} strokeWidth={3} strokeLinecap="round" fill="none" opacity={0.55}>
            <Path d="M178 96 Q186 104 182 116" />
            <Path d="M186 88 Q198 102 192 120" />
          </G>
        </G>
      )
    case 'thinking':
      return (
        <G>
          <Arm d="M62 156 Q54 168 56 178" />
          <Arm d="M140 158 Q128 166 114 156" />
          <G fill={C.paper} stroke={C.outline} strokeWidth={2.5}>
            <Circle cx={158} cy={62} r={5} />
            <Circle cx={170} cy={46} r={7} />
            <Circle cx={186} cy={26} r={10} />
          </G>
        </G>
      )
    case 'shocked':
      return (
        <G>
          <Arm d="M60 150 Q44 136 40 112" />
          <Arm d="M140 150 Q156 136 160 112" />
          <Path d="M146 82 Q152 92 146 96 Q140 92 146 82 Z" fill="#8FD3F5" stroke={C.outline} strokeWidth={2} />
        </G>
      )
    case 'proud':
      return (
        <G>
          <Arm d="M62 150 Q44 160 58 176" />
          <Arm d="M138 150 Q156 160 142 176" />
          <Path d="M164 58 L167 67 L176 70 L167 73 L164 82 L161 73 L152 70 L161 67 Z" fill={C.gold} stroke={C.outline} strokeWidth={2} strokeLinejoin="round" />
        </G>
      )
    case 'celebrating':
      return (
        <G>
          <Arm d="M60 148 Q44 124 44 96" />
          <Arm d="M140 148 Q156 124 156 96" />
          <G>
            <Rect x={24} y={60} width={8} height={12} rx={2} fill={C.gold} transform="rotate(-20 28 66)" />
            <Rect x={168} y={52} width={8} height={12} rx={2} fill="#74A8FF" transform="rotate(25 172 58)" />
            <Rect x={150} y={20} width={7} height={11} rx={2} fill={C.blush} transform="rotate(-35 153 25)" />
            <Rect x={40} y={28} width={7} height={11} rx={2} fill="#3DD9A0" transform="rotate(30 43 33)" />
            <Circle cx={184} cy={92} r={4} fill={C.gold} />
            <Circle cx={16} cy={100} r={4} fill="#74A8FF" />
          </G>
        </G>
      )
    default:
      return (
        <G>
          <Arm d="M62 156 Q54 168 56 178" />
          <Arm d="M138 156 Q146 168 144 178" />
        </G>
      )
  }
}

/** Quill as a static SVG. Use <Quill> for the animated version. */
export function QuillArt({ pose = 'neutral', size = 160 }: { pose?: QuillPose; size?: number }) {
  return (
    <Svg width={size} height={size * 1.1} viewBox="0 0 200 220">
      <Ellipse cx={100} cy={210} rx={54} ry={7} fill="#000" opacity={0.12} />
      {/* spines */}
      <Path d={pose === 'shocked' ? SPINES_BRISTLE : SPINES} fill={C.spine} stroke={C.outline} strokeWidth={4} strokeLinejoin="round" />
      <Path d={SPINES_INNER} fill={C.spineLight} opacity={0.55} />
      {/* ears */}
      <Circle cx={60} cy={78} r={13} fill={C.face} stroke={C.outline} strokeWidth={3.5} />
      <Circle cx={140} cy={78} r={13} fill={C.face} stroke={C.outline} strokeWidth={3.5} />
      <Circle cx={60} cy={79} r={6.5} fill={C.ear} />
      <Circle cx={140} cy={79} r={6.5} fill={C.ear} />
      {/* feet */}
      <Ellipse cx={78} cy={200} rx={15} ry={8} fill={C.foot} stroke={C.outline} strokeWidth={3} />
      <Ellipse cx={122} cy={200} rx={15} ry={8} fill={C.foot} stroke={C.outline} strokeWidth={3} />
      {/* face + body */}
      <Path d="M100 70 C142 70 160 104 160 140 C160 178 134 200 100 200 C66 200 40 178 40 140 C40 104 58 70 100 70 Z" fill={C.face} stroke={C.outline} strokeWidth={4} />
      <Ellipse cx={100} cy={172} rx={34} ry={24} fill={C.belly} />
      {/* satchel strap and bag */}
      <Path d="M50 150 L138 194" stroke={C.bagDark} strokeWidth={9} strokeLinecap="round" />
      <Path d="M50 150 L138 194" stroke={C.bag} strokeWidth={5} strokeLinecap="round" />
      <Rect x={122} y={168} width={40} height={30} rx={7} fill={C.bag} stroke={C.outline} strokeWidth={3} />
      <Path d="M122 176 L142 188 L162 176" stroke={C.bagDark} strokeWidth={2.5} fill="none" strokeLinejoin="round" />
      <Rect x={128} y={160} width={22} height={13} rx={1.5} fill={C.paper} stroke={C.outline} strokeWidth={2} transform="rotate(-8 139 166)" />
      <Path d="M129 161 L139 168 L149 159" stroke={C.outline} strokeWidth={1.6} fill="none" transform="rotate(-8 139 166)" />
      <Arms pose={pose} />
      <Brows pose={pose} />
      <Eyes pose={pose} />
      <Ellipse cx={68} cy={132} rx={8} ry={4.5} fill={C.blush} opacity={pose === 'shocked' ? 0.25 : 0.65} />
      <Ellipse cx={132} cy={132} rx={8} ry={4.5} fill={C.blush} opacity={pose === 'shocked' ? 0.25 : 0.65} />
      {/* nose */}
      <Ellipse cx={100} cy={128} rx={7.5} ry={5.5} fill={C.outline} />
      <Circle cx={102.5} cy={126.3} r={1.8} fill={C.paper} opacity={0.8} />
      <Mouth pose={pose} />
    </Svg>
  )
}

/**
 * Quill with life: pops in on every pose change and breathes gently. Decorative, so hidden from screen readers;
 * screens say what Quill "says" in their own text.
 */
export function Quill({ pose = 'neutral', size = 160, style }: { pose?: QuillPose; size?: number; style?: StyleProp<ViewStyle> }) {
  const reduced = useReducedMotion()
  const pop = useSharedValue(1)
  const bob = useSharedValue(0)
  const tilt = useSharedValue(0)

  useEffect(() => {
    if (reduced) return
    pop.value = 0.86
    pop.value = withSpring(1, { damping: 9, stiffness: 180 })
    tilt.value = 0
    if (pose === 'waving') tilt.value = withRepeat(withSequence(withTiming(-4, { duration: 260 }), withTiming(4, { duration: 260 })), 4, true, () => {})
    if (pose === 'shocked') tilt.value = withSequence(withTiming(-3, { duration: 60 }), withRepeat(withTiming(3, { duration: 60 }), 5, true), withTiming(0, { duration: 60 }))
    if (pose === 'celebrating') bob.value = withSequence(withTiming(-14, { duration: 180, easing: Easing.out(Easing.quad) }), withSpring(0, { damping: 6 }))
  }, [pose, reduced, pop, tilt, bob])

  useEffect(() => {
    if (reduced) return
    bob.value = withDelay(400, withRepeat(withTiming(-3, { duration: 1600, easing: Easing.inOut(Easing.sin) }), -1, true))
  }, [reduced, bob])

  const animated = useAnimatedStyle(() => ({
    transform: [{ translateY: bob.value }, { scale: pop.value }, { rotate: `${tilt.value}deg` }],
  }))

  return (
    <View style={style} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
      <Animated.View style={animated}>
        <QuillArt pose={pose} size={size} />
      </Animated.View>
    </View>
  )
}
