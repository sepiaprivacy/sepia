import { View } from 'react-native'
import Svg, { Circle, G, Path } from 'react-native-svg'
import { brand, logoLockup, logoMark } from '@sepia/brand'
import { useTheme } from '../theme/ThemeProvider'

/**
 * The official logo (packages/brand/docs/LOGO.md): the line-drawn cuttlefish mark, alone or with the outlined
 * "Sepia Privacy" wordmark. Two colours only: ink on paper, paper on ink. Defaults to the current palette's text colour.
 */
function MarkShapes({ color }: { color: string }) {
  return (
    <>
      <G fill="none" stroke={color} strokeWidth={logoMark.strokeWidth} strokeLinecap="round" strokeLinejoin="round">
        {logoMark.paths.map((d) => (
          <Path key={d} d={d} />
        ))}
      </G>
      <G fill={color}>
        {logoMark.eyes.map((e) => (
          <Circle key={e.cx} cx={e.cx} cy={e.cy} r={e.r} />
        ))}
      </G>
    </>
  )
}

export function LogoMark({ size = 32, color }: { size?: number; color?: string }) {
  const { c } = useTheme()
  return (
    <View accessibilityLabel={brand.name} role="img">
      <Svg width={size} height={size} viewBox={logoMark.viewBox} aria-hidden>
        <MarkShapes color={color ?? c.ink} />
      </Svg>
    </View>
  )
}

/** The horizontal lockup. `height` is the mark's height; the lockup is 24 px tall or more (LOGO.md). */
export function LogoLockup({ height = 28, color }: { height?: number; color?: string }) {
  const { c } = useTheme()
  const fill = color ?? c.ink
  const { width: w, height: h, mark, word, wordPaths } = logoLockup
  return (
    <View accessibilityLabel={brand.name} role="img">
      <Svg width={(height * w) / h} height={height} viewBox={`0 0 ${w} ${h}`} aria-hidden>
        <G transform={`translate(${mark.x} ${mark.y}) scale(${mark.scale})`}>
          <MarkShapes color={fill} />
        </G>
        <G transform={`translate(${word.x} ${word.y})`} fill={fill}>
          {wordPaths.map((d, i) => (
            <Path key={i} d={d} />
          ))}
        </G>
      </Svg>
    </View>
  )
}
