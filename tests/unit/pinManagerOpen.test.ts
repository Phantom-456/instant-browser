import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { generateGradient } from '../../src/shared/pins/gradient'
import { createPin } from '../../src/shared/pins/model'
import { toSyncPin } from '../../src/shared/sync/portable'

/** The pin manager with stand-ins for the screen and for what a pin draws, so leftover pins can be counted. */
const made = vi.hoisted(() => {
  process.env.INSTANT_TEST_NO_POLL = '1'
  return { surfaces: [] as { id: string; destroyed: boolean }[] }
})

vi.mock('electron', () => {
  const area = { x: 0, y: 0, width: 1500, height: 900 }
  return {
    dialog: { showMessageBox: async () => ({ response: 0 }) },
    screen: { getPrimaryDisplay: () => ({ workArea: area }), getDisplayNearestPoint: () => ({ workArea: area }), getCursorScreenPoint: () => ({ x: 0, y: 0 }) }
  }
})
vi.mock('../../src/main/pins/pinShell', () => ({ refreshAllShells: () => {}, shellWatch: () => ({}) }))
vi.mock('../../src/main/pins/pinAutomation', () => ({ PinAutomation: class { start() {} stop() {} forget() {} } }))
vi.mock('../../src/main/pins/pinSurface', () => ({
  PinSurface: class {
    destroyed = false
    id: string
    constructor(record: { id: string }, private centre: { x: number; y: number }) { this.id = record.id; made.surfaces.push(this) }
    get centrePoint() { return this.centre }
    show() {}
    update() {}
    moveTo() {}
    setCountdown() {}
    destroy() { this.destroyed = true }
  }
}))

afterAll(() => { delete process.env.INSTANT_TEST_NO_POLL })
beforeEach(() => { made.surfaces.length = 0 })

const onScreen = () => made.surfaces.filter((s) => !s.destroyed).length

async function setup() {
  const { PinManager } = await import('../../src/main/pins/pinManager')
  const { PinStore } = await import('../../src/main/pins/pinStore')
  const store = new PinStore(mkdtempSync(join(tmpdir(), 'pins-opened-')))
  const loads: { onLoaded: () => void; onCancel: () => void }[] = []
  const window = {}
  const minis = {
    collapseButtonCentre: async () => ({ x: 100, y: 100 }),
    faviconData: async () => null,
    collapseInto: async () => {},
    reveal: async () => {},
    isAlive: () => true,
    discard: () => {},
    openFromPin: (opts: { onLoaded: () => void; onCancel: () => void }) => { loads.push(opts); return window }
  }
  const manager = new PinManager({ settings: { get: () => ({ pinSize: 34, maxPins: 12 }) }, minis, store } as never)
  const opened: string[] = []
  manager.onOpened = (id) => opened.push(id)
  const info = { url: 'https://example.com/', title: 'Example', bounds: { x: 0, y: 0, width: 480, height: 640 }, following: false }
  const collapse = () => manager.collapse(window as never, info)
  /** A saved pin after a restart: its page is released. */
  const releasedPin = () => {
    store.put(createPin({ url: info.url, title: info.title, window: info.bounds, pin: { x: 100, y: 100 }, following: false, gradient: generateGradient([], 1) }, 'pin-00000001', 1_000))
    manager.start()
    return 'pin-00000001'
  }
  return { manager, store, opened, loads, collapse, releasedPin }
}

describe('opening a pin', () => {
  it('tells sync when the live page is shown again', async () => {
    const { manager, store, opened, collapse } = await setup()
    await collapse()
    const id = store.all()[0]!.id
    await manager.act(id, 'restore')
    expect(opened).toEqual([id])
  })

  it('tells sync about a released pin only when its page has loaded', async () => {
    const { manager, store, opened, loads, releasedPin } = await setup()
    const id = releasedPin()
    await manager.act(id, 'restore')
    expect(opened).toEqual([])
    loads[0]!.onLoaded()
    expect(opened).toEqual([id])
    expect(store.all()).toEqual([])
  })

  it('a window made into a pin again replaces a pin that sync had added, leaving nothing behind', async () => {
    const { manager, store, collapse } = await setup()
    await collapse()
    const sent = toSyncPin(store.all()[0]!)
    await manager.act(sent.id, 'restore')
    manager.applySync({ add: [sent], update: [], remove: [] } as never)
    expect(onScreen()).toBe(1)
    await collapse()
    expect(onScreen()).toBe(1)
  })

  it('a window made into a pin again while its page still loads keeps its pin', async () => {
    const { manager, store, opened, loads, collapse, releasedPin } = await setup()
    const id = releasedPin()
    await manager.act(id, 'restore')
    await collapse()
    loads[0]!.onLoaded() // the load that was started before the Collapse finishes now
    expect(store.all().map((p) => p.id)).toEqual([id])
    expect(opened).toEqual([])
    expect(onScreen()).toBe(1)
  })
})
