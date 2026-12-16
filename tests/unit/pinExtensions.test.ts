import { expect, it } from 'vitest'
import { generateGradient } from '../../src/shared/pins/gradient'
import { createPin, parsePin } from '../../src/shared/pins/model'
import { fromSyncPin, toSyncPin } from '../../src/shared/sync/portable'

const ID = 'eimadpbcbfnmbkopoojfekhnkhdbieeh'
const input = { url: 'https://a.example/', title: 'A', window: { x: 0, y: 0, width: 400, height: 500 }, pin: { x: 10, y: 10 }, following: false, gradient: generateGradient([]) }

it('a pin keeps its extensions on this computer and never sends them', () => {
  const pin = createPin({ ...input, extensions: [ID, ID, '../x'] }, 'abcdefgh', 1)
  expect(pin.extensions).toEqual([ID])
  expect(parsePin(JSON.parse(JSON.stringify(pin)))!.extensions).toEqual([ID])
  expect(toSyncPin(pin)).not.toHaveProperty('extensions')
  expect(fromSyncPin(toSyncPin(pin), { x: 0, y: 0 }, 2).extensions).toEqual([])
})
it('a pin saved before this has none', () => {
  const { extensions: _gone, ...old } = createPin(input, 'abcdefgh', 1)
  expect(parsePin(old)!.extensions).toEqual([])
})
