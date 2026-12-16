import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { ExtensionRuntime } from '../../src/main/extensions/runtime'
import { ExtensionStore } from '../../src/main/extensions/store'
import { SAMPLE, makeCrx } from './helpers/crx'

const make = () => {
  const { crx, id } = makeCrx(SAMPLE)
  const dir = mkdtempSync(join(tmpdir(), 'ib-ext-'))
  return { id, dir, store: new ExtensionStore(dir, async () => crx) }
}

describe('the extensions that were added', () => {
  it('are kept, listed after a restart, and removed with their folder', async () => {
    const { id, dir, store } = make()
    const added = await store.add(`https://chromewebstore.google.com/detail/green-paint/${id}`)
    expect(added).toMatchObject({ id, name: 'Green Paint', version: '1.2.0' })
    expect(added.iconData).toMatch(/^data:image\/png;base64,/)
    expect(new ExtensionStore(dir, async () => Buffer.alloc(0)).list().map((e) => e.name)).toEqual(['Green Paint'])
    expect(existsSync(join(store.folder(id), 'manifest.json'))).toBe(true)
    store.remove(id)
    expect(store.list()).toEqual([])
    expect(existsSync(join(dir, id))).toBe(false)
  })
  it('adds nothing when the link or the package is wrong', async () => {
    const { dir } = make()
    const store = new ExtensionStore(dir, async () => Buffer.from('nothing here'))
    await expect(store.add('https://example.com')).rejects.toThrow(/Chrome Web Store link/)
    await expect(store.add('a'.repeat(32))).rejects.toThrow(/package/)
    expect(store.list()).toEqual([])
  })
  it('makes the copy again when the way of changing it is new', async () => {
    const { id, dir, store } = make()
    await store.add(id)
    const meta = join(dir, id, 'meta.json')
    writeFileSync(meta, JSON.stringify({ ...JSON.parse(readFileSync(meta, 'utf8')), patch: 0 }))
    store.folder(id)
    expect(JSON.parse(readFileSync(meta, 'utf8')).patch).toBeGreaterThan(0)
  })
})

describe('loading only what a live page needs', () => {
  const setup = () => {
    const calls: string[] = []
    const session = {
      extensions: {
        loadExtension: async (path: string) => { calls.push(`load ${path}`) },
        removeExtension: (id: string) => { calls.push(`remove ${id}`) }
      },
      registerPreloadScript: () => { calls.push('mark on') },
      unregisterPreloadScript: () => { calls.push('mark off') }
    }
    const runtime = new ExtensionRuntime({ session: () => session as never, folder: (id) => id, preload: '/x.js' })
    const page = () => new EventEmitter() as never
    return { calls, runtime, page }
  }

  it('loads once for two pages and unloads after the last one has gone', async () => {
    const { calls, runtime, page } = setup()
    const a = page()
    const b = page()
    await runtime.set(a, ['dark'])
    await runtime.set(b, ['dark'])
    expect(calls).toEqual(['load dark', 'mark on'])
    expect([runtime.marks(a), runtime.marks(page())]).toEqual(['dark', ''])
    await runtime.set(a, [])
    expect(calls).toHaveLength(2)
    ;(b as EventEmitter).emit('destroyed')
    await runtime.set(a, [])
    expect(calls.slice(2)).toEqual(['remove dark', 'mark off'])
  })
  it('tells a menu page which tab it was opened for', () => {
    const { runtime, page } = setup()
    const menu = page()
    runtime.menuFor(menu, 7)
    expect(runtime.marks(menu)).toBe('tab:7')
  })
  it('does nothing for windows without extensions', async () => {
    const { calls, runtime, page } = setup()
    await runtime.set(page(), [])
    expect(calls).toEqual([])
  })
  it('turns a removed extension off everywhere', async () => {
    const { calls, runtime, page } = setup()
    const a = page()
    await runtime.set(a, ['dark', 'other'])
    await runtime.drop('dark')
    expect(runtime.of(a)).toEqual(['other'])
    expect(calls).toContain('remove dark')
  })
})
