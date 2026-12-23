import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react'
import { Modal, Pressable, View } from 'react-native'
import { useTheme } from '../theme/ThemeProvider'
import { radius, space } from '../theme/tokens'
import { Text } from './Text'
import { Button } from './ui'

export interface ConfirmOptions {
  title: string
  message: string
  confirmLabel: string
  cancelLabel?: string
  /** Destructive actions get the danger style. */
  destructive?: boolean
  /** Hide the cancel button (an acknowledgement). */
  alertOnly?: boolean
}

type Ask = (o: ConfirmOptions) => Promise<boolean>

const ConfirmContext = createContext<Ask>(async () => false)

/** `const confirm = useConfirm(); if (await confirm({...})) ...`: an in-app dialog on every platform. */
export function useConfirm(): Ask {
  return useContext(ConfirmContext)
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const { c } = useTheme()
  const [open, setOpen] = useState<ConfirmOptions | null>(null)
  const resolver = useRef<((v: boolean) => void) | null>(null)
  const ask = useCallback<Ask>(
    (o) =>
      new Promise<boolean>((resolve) => {
        resolver.current?.(false)
        resolver.current = resolve
        setOpen(o)
      }),
    [],
  )
  const close = (v: boolean) => {
    resolver.current?.(v)
    resolver.current = null
    setOpen(null)
  }
  return (
    <ConfirmContext.Provider value={ask}>
      {children}
      <Modal visible={!!open} transparent animationType="fade" onRequestClose={() => close(false)} statusBarTranslucent>
        <Pressable accessibilityLabel="Dismiss" onPress={() => close(false)} style={{ flex: 1, backgroundColor: c.overlay, alignItems: 'center', justifyContent: 'center', padding: space.lg }}>
          <Pressable
            role="alertdialog"
            aria-modal
            accessibilityViewIsModal
            aria-label={open?.title}
            onPress={() => {}}
            style={{ width: '100%', maxWidth: 420, backgroundColor: c.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: c.line, padding: space.xl, gap: space.md }}
          >
            <Text variant="title" style={{ fontSize: 24, lineHeight: 30 }}>
              {open?.title}
            </Text>
            <Text tone="muted" variant="callout">
              {open?.message}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: space.sm, marginTop: space.sm }}>
              {open && !open.alertOnly ? <Button label={open.cancelLabel ?? 'Cancel'} variant="secondary" onPress={() => close(false)} /> : null}
              {open ? <Button label={open.confirmLabel} variant={open.destructive ? 'danger' : 'primary'} onPress={() => close(true)} /> : null}
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </ConfirmContext.Provider>
  )
}
