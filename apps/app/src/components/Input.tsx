import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState, type ComponentRef } from 'react'
import { Platform, TextInput, type TextInputProps } from 'react-native'
import { createEchoes } from '../lib/typed'

type Handle = ComponentRef<typeof TextInput>

/**
 * Every text field of the app. Used like React Native's own, with `value` and `onChangeText`. The difference is on phones:
 * there the field keeps its own text while somebody types, and is written to only when the app changes the value.
 * Written back after every key, it put letters in the wrong place for a fast typist ("Robn Nativei", React Native 0.88
 * on iOS), and a legal name goes into letters as it stands here.
 */
export const Input = forwardRef<Handle, TextInputProps>(function Input(props, ref) {
  return Platform.OS === 'web' ? <TextInput ref={ref} {...props} /> : <OwnText ref={ref} {...props} />
})

const OwnText = forwardRef<Handle, TextInputProps>(function OwnText({ value = '', onChangeText, ...rest }, ref) {
  const field = useRef<Handle>(null)
  useImperativeHandle(ref, () => field.current!, [])
  const [first] = useState(value)
  const [echoes] = useState(() => createEchoes(value))
  useLayoutEffect(() => {
    if (echoes.mustWrite(value)) field.current?.setNativeProps({ text: value })
  }, [value, echoes])
  return (
    <TextInput
      ref={field}
      {...rest}
      defaultValue={first}
      onChangeText={(text) => {
        echoes.typed(text)
        onChangeText?.(text)
      }}
    />
  )
})
