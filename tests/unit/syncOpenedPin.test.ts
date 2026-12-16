import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SyncManager, type SyncManagerDeps } from '../../src/main/sync/syncManager'
import { SettingsFile } from '../../src/main/settingsFile'
import { generateGradient } from '../../src/shared/pins/gradient'
import { createPin, type PinRecord } from '../../src/shared/pins/model'
import type { ApplyPlan } from '../../src/shared/sync/apply'
import { MemoryStorage } from '../../src/shared/sync/engine'
import { fromSyncPin } from '../../src/shared/sync/portable'

const ID = 'pin-00000001'
const pinRecord = (): PinRecord =>
  createPin({ url: 'https://example.com/', title: 'Example', window: { x: 0, y: 0, width: 480, height: 640 }, pin: { x: 50, y: 50 }, following: false, gradient: generateGradient([], 1) }, ID, 1_000)

/** One computer with its own list of pins, the shared "Drive" file, and nothing else. */
function computer(drive: MemoryStorage, name: string, clock: { t: number }, dir = mkdtempSync(join(tmpdir(), `sync-opened-${name}-`))) {
  const pins: PinRecord[] = []
  const settings = new SettingsFile(join(dir, 'settings.json'))
  const crypt = Object.assign(drive, { status: async () => 'ready' as const, hasRecovery: () => false })
  const applySync = (plan: ApplyPlan) => {
    for (const sp of plan.add) pins.push(fromSyncPin(sp, { x: 900, y: 90 }, clock.t))
    for (const sp of plan.update) Object.assign(pins.find((p) => p.id === sp.id)!, { url: sp.url, title: sp.title, label: sp.label })
  }
  const deps = {
    stateFile: join(dir, 'sync.json'),
    settings,
    pins: () => ({ records: () => [...pins], applySync }),
    auth: { isConnected: () => true, isAvailable: () => true },
    crypt,
    bookmarks: { list: () => [], take: () => {}, drop: () => {} },
    ownHistory: { items: () => [], mergeIn: () => {} },
    openPages: () => [],
    defaultDeviceName: name,
    now: () => clock.t
  } as unknown as SyncManagerDeps
  return { dir, pins, sync: new SyncManager(deps) }
}

/** The Mac has a pin, it is synced, and the other computer has it too. Then it is opened on the Mac. */
async function openedOnTheMac() {
  const drive = new MemoryStorage()
  const clock = { t: 1_000 }
  const mac = computer(drive, 'mac', clock)
  const pc = computer(drive, 'pc', clock)
  mac.pins.push(pinRecord())
  await mac.sync.syncNow()
  clock.t += 1_000
  await pc.sync.syncNow()
  mac.pins.length = 0 // opened: the pin becomes a window
  mac.sync.noteOpened(ID)
  clock.t += 1_000
  return { drive, clock, mac, pc }
}

describe('a pin that was opened here', () => {
  it('is not added again by the next sync', async () => {
    const { mac, clock } = await openedOnTheMac()
    await mac.sync.syncNow()
    clock.t += 1_000
    await mac.sync.syncNow()
    expect(mac.pins).toEqual([])
  })

  it('stays on the other computer', async () => {
    const { mac, pc, clock } = await openedOnTheMac()
    await mac.sync.syncNow()
    clock.t += 1_000
    await pc.sync.syncNow()
    expect(pc.pins.map((p) => p.id)).toEqual([ID])
  })

  it('is still not added after the app starts again', async () => {
    const { drive, mac, clock } = await openedOnTheMac()
    const restarted = computer(drive, 'mac', clock, mac.dir)
    await restarted.sync.syncNow()
    expect(restarted.pins).toEqual([])
  })

  it('comes back when another computer changes it', async () => {
    const { mac, pc, clock } = await openedOnTheMac()
    pc.pins[0]!.label = 'Renamed on the PC'
    await pc.sync.syncNow()
    clock.t += 1_000
    await mac.sync.syncNow()
    expect(mac.pins.map((p) => p.label)).toEqual(['Renamed on the PC'])
  })

  it('a pin that is missing for another reason (a lost pins file) still comes back', async () => {
    const drive = new MemoryStorage()
    const clock = { t: 1_000 }
    const mac = computer(drive, 'mac', clock)
    mac.pins.push(pinRecord())
    await mac.sync.syncNow()
    mac.pins.length = 0
    clock.t += 1_000
    await mac.sync.syncNow()
    expect(mac.pins.map((p) => p.id)).toEqual([ID])
  })
})
