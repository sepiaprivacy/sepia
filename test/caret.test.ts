// apps/app/modules/caret: on an iPhone the caret of a text field stays where the person is typing. It leans on how one
// version of React Native is written, and is proven on a simulator: apps/app/store/screenshots and storekit type at the
// speed of a machine and stop at the first letter in the wrong place. Here: it is in the build, and still fits.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'

const APP = join(import.meta.dirname, '../apps/app')
const from = createRequire(join(APP, 'package.json'))
const rn = dirname(from.resolve('react-native/package.json'))
const read = (file: string) => readFileSync(join(rn, file), 'utf8')

it('is part of the iPhone app', () => {
  const cli = createRequire(from.resolve('expo/package.json')).resolve('expo-modules-autolinking/package.json')
  const found = JSON.parse(execFileSync('node', [join(dirname(cli), 'bin/expo-modules-autolinking.js'), 'resolve', '-p', 'apple', '--json'], { cwd: APP, encoding: 'utf8' }))
  const pods = found.modules.flatMap((m: { pods?: { podName: string; podspecDir: string }[] }) => m.pods ?? [])
  const caret = pods.find((p: { podName: string }) => p.podName === 'Caret')
  expect(caret, 'Expo does not link modules/caret').toBeTruthy()
  expect(existsSync(join(caret.podspecDir, 'Caret.m'))).toBe(true)
})

// When this fails: read the native file named below, try without the module (docs in Caret.m), then keep it or delete it.
it('fits the React Native that is installed', () => {
  expect(JSON.parse(read('package.json')).version).toMatch(/^0\.88\./)
  // The field has no setAttributedText: of its own. If it gets one, ours would replace it.
  expect(read('Libraries/Text/TextInput/Singleline/RCTUITextField.mm')).not.toMatch(/-\s*\(void\)setAttributedText:/)
  // And the fault is still there: the field's own text is compared with its attributes, and written over itself.
  const field = read('React/Fabric/Mounting/ComponentViews/TextInput/RCTTextInputComponentView.mm')
  expect(field).toContain('[self _setAttributedString:RCTNSAttributedStringFromAttributedStringBox(data.attributedStringBox)]')
  expect(field).toContain('RCTIsAttributedStringEffectivelySame(')
})
