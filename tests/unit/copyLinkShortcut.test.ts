import { describe, expect, it, vi } from 'vitest'
import { MiniWindowManager } from '../../src/main/miniWindow'

const copied = vi.hoisted(() => [] as string[])
vi.mock('electron', () => ({ clipboard: { writeText: (text: string) => copied.push(text) } }))

/** Press a key in a mini window that shows `url`. Says what was copied, and whether the page lost the key. */
function press(url: string, key: string, mods: { shift?: boolean } = {}) {
  copied.length = 0
  const mini = { page: { webContents: { getURL: () => url } }, pendingUrl: '' }
  let prevented = false
  const input = { type: 'keyDown', key, meta: true, control: true, shift: mods.shift ?? false }
  const handle = (MiniWindowManager.prototype as unknown as { handleShortcut: (...args: unknown[]) => void }).handleShortcut
  handle.call({}, mini, { preventDefault: () => { prevented = true } }, input)
  return { copied: [...copied], prevented }
}

describe('Cmd+Shift+C in a mini window', () => {
  it('copies the address of the page', () => {
    expect(press('https://example.com/story?page=2', 'C', { shift: true })).toEqual({ copied: ['https://example.com/story?page=2'], prevented: true })
  })

  it('leaves Cmd+C to the page, so copying selected text still works', () => {
    expect(press('https://example.com/', 'c')).toEqual({ copied: [], prevented: false })
  })
})
