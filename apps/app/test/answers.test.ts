// Answers given on a phone: they wait a few seconds, can be taken back, and are never lost or sent for somebody else.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: { addEventListener: () => ({ remove() {} }) } }))
const { createOutbox, HOLD_MS, Undone } = await import('../src/lib/undo')

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('an answer on a phone', () => {
  it('is sent only when the time to take it back is over', async () => {
    const box = createOutbox(HOLD_MS)
    const send = vi.fn(async () => 'sent')
    const done = box.hold('t1', 'Yes', send)
    expect(box.state().answers.get('t1')).toBe('Yes')
    expect(box.state().undoable.has('t1')).toBe(true)
    await vi.advanceTimersByTimeAsync(HOLD_MS - 1)
    expect(send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(send).toHaveBeenCalledTimes(1)
    await expect(done).resolves.toBe('sent')
    await vi.advanceTimersByTimeAsync(1)
    expect(box.state().answers.size).toBe(0)
  })

  it('taken back is never sent, and the question is open again', async () => {
    const box = createOutbox(HOLD_MS)
    const send = vi.fn(async () => 'sent')
    const done = box.hold('t1', 'Yes', send)
    box.undo('t1')
    await expect(done).rejects.toBeInstanceOf(Undone)
    await vi.advanceTimersByTimeAsync(HOLD_MS * 2)
    expect(send).not.toHaveBeenCalled()
    expect(box.state().answers.size).toBe(0)
    expect(box.state().failed.size).toBe(0)
  })

  it('goes out at once when the person leaves, and whoever flushes waits until it is out', async () => {
    const box = createOutbox(HOLD_MS)
    const order: string[] = []
    void box.hold('t1', 'Yes', async () => {
      await new Promise((r) => setTimeout(r, 300))
      order.push('answer')
    })
    const flushed = box.flush().then(() => order.push('switched'))
    // On its way: hidden still, and too late to take back.
    expect(box.state().answers.has('t1')).toBe(true)
    expect(box.state().undoable.has('t1')).toBe(false)
    await vi.advanceTimersByTimeAsync(300)
    await flushed
    expect(order).toEqual(['answer', 'switched'])
  })

  it('does not keep anybody signed in for a connection that hangs', async () => {
    const box = createOutbox(HOLD_MS)
    void box.hold('t1', 'Yes', () => new Promise(() => {}))
    const flushed = vi.fn()
    void box.flush(4_000).then(flushed)
    await vi.advanceTimersByTimeAsync(3_999)
    expect(flushed).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(flushed).toHaveBeenCalled()
  })

  it('that could not be sent opens the question again and is remembered as not sent, until the next try', async () => {
    const box = createOutbox(HOLD_MS)
    const done = box.hold('t1', 'Yes', async () => {
      throw new Error("Can't reach Sepia.")
    })
    const failed = expect(done).rejects.toThrow("Can't reach Sepia.")
    await vi.advanceTimersByTimeAsync(HOLD_MS + 1)
    await failed
    expect(box.state().answers.has('t1')).toBe(false)
    expect(box.state().failed.has('t1')).toBe(true)
    void box.hold('t1', 'No', async () => 'sent')
    expect(box.state().failed.has('t1')).toBe(false)
  })
})

it('on the web an answer is sent at once, as before', async () => {
  const box = createOutbox(0)
  const send = vi.fn(async () => 'sent')
  const done = box.hold('t1', 'Yes', send)
  // The card stays where it is while it is sent, with its own sign of progress and room for an error.
  expect(box.state().answers.size).toBe(0)
  await expect(done).resolves.toBe('sent')
  expect(send).toHaveBeenCalledTimes(1)
})
