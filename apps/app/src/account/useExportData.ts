import { useMutation } from '@tanstack/react-query'
import { api } from '../api'
import { haptics } from '../lib/haptics'

/** "Download my data" for the active profile, with a one-line outcome for the screen to show. */
export function useExportData() {
  const m = useMutation({
    mutationFn: () => api.exportData(),
    onSuccess: () => haptics.success(),
  })
  const note = m.error
    ? { tone: 'danger' as const, text: m.error instanceof Error ? m.error.message : 'The export failed. Try again.' }
    : m.data
      ? {
          tone: 'brand' as const,
          text:
            m.data.via === 'download'
              ? `Downloaded ${m.data.filename}.${m.data.filename.endsWith('.zip') ? ' Start with README.txt inside it.' : ''}`
              : m.data.via === 'share'
                ? `${m.data.filename} is ready. Save it somewhere only you can open.`
                : `Saved ${m.data.filename} on this device.`,
        }
      : null
  return { run: () => m.mutate(), pending: m.isPending, note }
}
