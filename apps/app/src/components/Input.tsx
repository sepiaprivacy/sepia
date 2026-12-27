import { forwardRef, useLayoutEffect, useState, type ComponentRef } from 'react'
import { Platform, TextInput, type TextInputProps } from 'react-native'
import { createEchoes } from '../lib/typed'
import { useTheme } from '../theme/ThemeProvider'
import { maxTextScale } from '../theme/tokens'
import { useReveal } from './KeyboardSafe'

type Handle = ComponentRef<typeof TextInput>

/**
 * Every text field of the app. Used like React Native's own, with `value` and `onChangeText`. The difference is on phones:
 * there the field keeps its own text while somebody types, and is written to only when the app changes the value.
 * Written back after every key, it put letters in the wrong place for a fast typist ("Robn Nativei", React Native 0.88
 * on iOS), and a legal name goes into letters as it stands here. The other half of that fault is native: modules/caret.
 */
export const Input = forwardRef<Handle, TextInputProps>(function Input(props, ref) {
  return Platform.OS === 'web' ? <TextInput ref={ref} {...props} /> : <OwnText ref={ref} {...props} />
})

const OwnText = forwardRef<Handle, TextInputProps>(function OwnText({ value = '', onChangeText, onFocus, ...rest }, ref) {
  const reveal = useReveal()
  const { c } = useTheme()
  const [echoes] = useState(() => createEchoes(value))
  // The last text the app itself put in, and whether it is being put in now. Only then is the field a controlled one:
  // React Native writes `value` when it differs from what the field shows. With the next key the field is its own again.
  // `defaultValue` keeps the same text, or that change would write too.
  const [own, setOwn] = useState({ text: value, writing: false })
  useLayoutEffect(() => {
    if (echoes.mustWrite(value)) setOwn({ text: value, writing: true })
  }, [value, echoes])
  return (
    <TextInput
      ref={ref}
      maxFontSizeMultiplier={maxTextScale}
      selectionColor={c.brand}
      cursorColor={c.brand}
      // The keyboard belongs to the page it writes on, also where a page keeps to paper whatever the phone asks.
      keyboardAppearance={c.scheme}
      {...rest}
      onFocus={(e) => {
        onFocus?.(e)
        // The keyboard is up already when somebody goes from one field to the next, and says nothing then.
        setTimeout(() => reveal?.(), 100)
      }}
      {...(own.writing ? { value: own.text } : null)}
      defaultValue={own.text}
      onChangeText={(text) => {
        echoes.typed(text)
        setOwn((o) => (o.writing ? { text: o.text, writing: false } : o))
        onChangeText?.(text)
      }}
    />
  )
})
