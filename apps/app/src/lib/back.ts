import { useCallback } from 'react'
import { BackHandler, Platform } from 'react-native'
import { useFocusEffect } from 'expo-router'

/**
 * What Android's back button and back gesture do on this page, when it is not simply "the page before". Only while the
 * page is the one on screen: a page stays alive under the one opened from it, and Android asks the newest listener first,
 * so without that the hidden page would answer. Undefined: back does what it always does.
 */
export function useBack(handler: (() => void) | undefined) {
  useFocusEffect(
    useCallback(() => {
      if (!handler || Platform.OS !== 'android') return
      const sub = BackHandler.addEventListener('hardwareBackPress', () => (handler(), true))
      return () => sub.remove()
    }, [handler]),
  )
}
