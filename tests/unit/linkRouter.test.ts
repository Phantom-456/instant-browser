import { expect, test } from 'vitest'
import { LINK_KEY_PRESETS, decideRoute, heldKeysFromMask, keysAreHeld } from '../../src/shared/linkRouter'
import { mergeSettings } from '../../src/shared/settings'

// Mac modifier bits: shift 1<<17, control 1<<18, option 1<<19, command 1<<20.
const OPTION = 1 << 19
const COMMAND = 1 << 20
const SHIFT = 1 << 17

test('held keys are read from the mac mask', () => {
  expect(heldKeysFromMask(0)).toEqual([])
  expect(heldKeysFromMask(OPTION | COMMAND).sort()).toEqual(['command', 'option'])
  expect(heldKeysFromMask(SHIFT)).toEqual(['shift'])
})
test('all required keys must be held, and no others', () => {
  expect(keysAreHeld(['option', 'command'], OPTION | COMMAND)).toBe(true)
  expect(keysAreHeld(['option', 'command'], OPTION)).toBe(false)
  expect(keysAreHeld(['option', 'command'], OPTION | COMMAND | SHIFT)).toBe(false) // a different combination
  expect(keysAreHeld(['option', 'command'], 0)).toBe(false)
})
test('the route: the main browser only for the key combination, otherwise a small window', () => {
  const base = { enabled: true, isDefault: true, required: ['option', 'command'], hasMainBrowser: true }
  expect(decideRoute({ ...base, mask: OPTION | COMMAND })).toBe('main')
  expect(decideRoute({ ...base, mask: 0 })).toBe('mini')
  expect(decideRoute({ ...base, mask: OPTION })).toBe('mini') // only part of the combination
  expect(decideRoute({ ...base, mask: OPTION | COMMAND | SHIFT })).toBe('mini') // a different combination
})
test('the router is off unless Talaria is the default browser and the setting is on: the keys then do nothing', () => {
  const base = { required: ['option', 'command'], mask: OPTION | COMMAND, hasMainBrowser: true }
  expect(decideRoute({ ...base, enabled: true, isDefault: false })).toBe('mini')
  expect(decideRoute({ ...base, enabled: false, isDefault: true })).toBe('mini')
})
test('never lose a link: no way to read keys, or no main browser, opens a small window', () => {
  const on = { enabled: true, isDefault: true, required: ['option', 'command'] }
  expect(decideRoute({ ...on, mask: null, hasMainBrowser: true })).toBe('mini')
  expect(decideRoute({ ...on, mask: OPTION | COMMAND, hasMainBrowser: false })).toBe('mini')
})
test('the old terminal links switch is gone (every link opens in a small window now), so a saved value is dropped', () => {
  expect(mergeSettings({ terminalLinksSmallWindow: false })).not.toHaveProperty('terminalLinksSmallWindow')
})
test('presets have a label and at least one key', () => {
  for (const preset of LINK_KEY_PRESETS) {
    expect(preset.keys.length).toBeGreaterThan(0)
    expect(preset.label).toBe(preset.keys.map((k) => k[0]!.toUpperCase() + k.slice(1)).join('+'))
  }
})
