import { describe, expect, it } from 'vitest'
import { ARM_MS, GRACE_MS, IDLE, armProgress, isOpen, nextTickAt, stepArming, takesClicks, type ArmState } from '../../src/shared/pins/arming'
import { armedLayout, chooseSide, contains, freeSpot, onCircle, restingBounds, SHADOW_MARGIN } from '../../src/shared/pins/geometry'
import type { Rect } from '../../src/shared/pins/model'

const screen: Rect = { x: 0, y: 25, width: 1440, height: 800 }
// (one pixel of slack: the layout works in whole pixels)
const inside = (inner: Rect, outer: Rect) =>
  inner.x >= outer.x - 1 && inner.y >= outer.y - 1 && inner.x + inner.width <= outer.x + outer.width + 1 && inner.y + inner.height <= outer.y + outer.height + 1

describe('pin layout', () => {
  it('wraps the circle in a capsule that grows to the left; Follow right, Offload below, Remove above', () => {
    const l = armedLayout({ x: 700, y: 400 }, 30, screen)
    expect(l.descriptionSide).toBe('left')
    const pill = l.description
    // the capsule encloses the circle, on the circle's side (the right end)
    expect(inside(l.circle, pill)).toBe(true)
    expect(pill.x + pill.width - (l.circle.x + l.circle.width)).toBeLessThan(10)
    expect(pill.x).toBeLessThan(l.circle.x - 100) // and the room for the name is on the other side
    expect(l.follow.x).toBeGreaterThanOrEqual(pill.x + pill.width)
    expect(l.offload.y).toBeGreaterThanOrEqual(pill.y + pill.height)
    expect(l.remove.y + l.remove.height).toBeLessThanOrEqual(pill.y)
  })

  it('keeps the circle where it was when there is room', () => {
    const l = armedLayout({ x: 700, y: 400 }, 48, screen)
    expect(l.circleCentre).toEqual({ x: 700, y: 400 })
  })

  it('mirrors at the left edge: the capsule grows to the right and Follow moves to the free end', () => {
    const c = { x: 40, y: 400 }
    expect(chooseSide(c, 48, screen)).toBe('right')
    const l = armedLayout(c, 48, screen)
    expect(l.descriptionSide).toBe('right')
    expect(l.follow.x).toBeGreaterThanOrEqual(l.description.x + l.description.width) // past the free end of the capsule
    expect(Math.abs(l.circleCentre.x - c.x) + Math.abs(l.circleCentre.y - c.y)).toBeLessThanOrEqual(1) // the circle did not move
  })

  it('stays inside the work area at every edge and corner, for several sizes', () => {
    for (const d of [24, 30, 48, 72]) {
      for (const x of [0, 30, 720, 1410, 1440]) {
        for (const y of [25, 60, 400, 790, 825]) {
          const l = armedLayout({ x, y }, d, screen)
          const seen = [l.circle, l.description, l.follow, l.offload, l.remove].map((r) => ({ x: r.x + l.bounds.x, y: r.y + l.bounds.y, width: r.width, height: r.height }))
          for (const r of seen) expect(inside(r, screen)).toBe(true) // what you see is on the screen (the shadow margin may reach past the edge)
          for (const part of [l.circle, l.description, l.follow, l.offload, l.remove]) {
            expect(inside({ x: part.x + l.bounds.x, y: part.y + l.bounds.y, width: part.width, height: part.height }, l.bounds)).toBe(true)
          }
        }
      }
    }
  })

  it('keeps the bubbles off the capsule and off each other', () => {
    const l = armedLayout({ x: 700, y: 400 }, 30, screen)
    const hit = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
    for (const bubble of [l.follow, l.offload, l.remove]) expect(hit(l.description, bubble)).toBe(false)
    expect(hit(l.follow, l.offload)).toBe(false)
    expect(hit(l.offload, l.remove)).toBe(false)
  })

  it('keeps the bubbles big enough to hit on a small pin, and grows with a big pin', () => {
    const small = armedLayout({ x: 700, y: 400 }, 30, screen)
    const big = armedLayout({ x: 700, y: 400 }, 72, screen)
    expect(small.follow.width).toBeGreaterThanOrEqual(26)
    expect(big.follow.width).toBeGreaterThan(small.follow.width)
    expect(big.description.width).toBeGreaterThan(small.description.width)
  })

  it('rests as just the circle and its shadow room', () => {
    const b = restingBounds({ x: 100, y: 100 }, 48)
    expect(b.width).toBe(48 + SHADOW_MARGIN * 2)
    expect(b.x + b.width / 2).toBe(100)
  })

  it('tests the pointer against the circle, not the corner of the window', () => {
    const circle = { x: 10, y: 10, width: 48, height: 48 }
    expect(onCircle(circle, { x: 34, y: 34 })).toBe(true)
    expect(onCircle(circle, { x: 11, y: 11 })).toBe(false) // the square corner, outside the round shape
    expect(contains(circle, { x: 11, y: 11 })).toBe(true)
  })
})

describe('arming with a different wait', () => {
  it('waits as long as the setting says, in milliseconds', () => {
    let s = stepArming(IDLE, 'enter', 0, 1250)
    expect(s.phase).toBe('arming')
    expect(stepArming(s, 'tick', 1249, 1250).phase).toBe('arming')
    s = stepArming(s, 'tick', 1250, 1250)
    expect(s.phase).toBe('armed')
    expect(nextTickAt(stepArming(IDLE, 'enter', 100, 300), 300)).toBe(400)
  })

  it('0 means the pin takes clicks at once, with no arming phase', () => {
    const s = stepArming(IDLE, 'enter', 0, 0)
    expect(s.phase).toBe('armed')
    expect(takesClicks(s)).toBe(true)
    expect(armProgress(s, 0, 0)).toBe(1)
  })
})

describe('arming', () => {
  const run = (...steps: Array<[Parameters<typeof stepArming>[1], number]>): ArmState => steps.reduce<ArmState>((s, [e, t]) => stepArming(s, e, t), IDLE)

  it('arms only after 2 seconds, and ignores clicks until then', () => {
    let s = run(['enter', 0])
    expect(s.phase).toBe('arming')
    expect(takesClicks(s)).toBe(false)
    s = stepArming(s, 'tick', ARM_MS - 1)
    expect(s.phase).toBe('arming')
    s = stepArming(s, 'tick', ARM_MS)
    expect(s.phase).toBe('armed')
    expect(takesClicks(s)).toBe(true)
  })

  it('goes back to idle when the pointer leaves early', () => {
    expect(run(['enter', 0], ['leave', 1500]).phase).toBe('idle')
  })

  it('waits 200 ms before closing, and stays open if the pointer returns', () => {
    const armed = run(['enter', 0], ['tick', ARM_MS])
    let s = stepArming(armed, 'leave', 3000)
    expect(s.phase).toBe('grace')
    expect(takesClicks(s)).toBe(true)
    s = stepArming(s, 'enter', 3100)
    expect(s.phase).toBe('armed')
    s = stepArming(stepArming(s, 'leave', 4000), 'tick', 4000 + GRACE_MS)
    expect(s.phase).toBe('idle')
    expect(isOpen(s)).toBe(false)
  })

  it('reports progress and the next time to check', () => {
    const s = run(['enter', 1000])
    expect(armProgress(s, 2000)).toBeCloseTo(0.5)
    expect(armProgress(s, 9000)).toBe(1)
    expect(nextTickAt(s)).toBe(1000 + ARM_MS)
    expect(nextTickAt(IDLE)).toBeNull()
    expect(nextTickAt({ phase: 'armed' })).toBeNull()
  })
})

describe('free spot for a new pin', () => {
  it('uses the wanted place when it is free', () => {
    expect(freeSpot({ x: 500, y: 400 }, [{ x: 900, y: 400 }], 48, screen)).toEqual({ x: 500, y: 400 })
  })

  it('moves a new pin off another pin', () => {
    const p = freeSpot({ x: 500, y: 400 }, [{ x: 500, y: 400 }], 48, screen)
    expect(Math.hypot(p.x - 500, p.y - 400)).toBeGreaterThanOrEqual(48 * 1.4)
  })

  it('keeps 12 pins from the same wish apart and on screen', () => {
    const pins: Array<{ x: number; y: number }> = []
    for (let i = 0; i < 12; i++) pins.push(freeSpot({ x: 700, y: 400 }, pins, 48, screen))
    for (let a = 0; a < pins.length; a++) {
      expect(pins[a]!.x).toBeGreaterThanOrEqual(screen.x)
      expect(pins[a]!.y).toBeGreaterThanOrEqual(screen.y)
      for (let b = a + 1; b < pins.length; b++) expect(Math.hypot(pins[a]!.x - pins[b]!.x, pins[a]!.y - pins[b]!.y)).toBeGreaterThanOrEqual(48 * 1.4 - 1)
    }
  })

  it('pulls a wish outside the screen back inside', () => {
    const p = freeSpot({ x: -500, y: 9000 }, [], 48, screen)
    expect(p.x).toBeGreaterThanOrEqual(screen.x)
    expect(p.y).toBeLessThanOrEqual(screen.y + screen.height)
  })
})

describe('pins at the corners and edges of the screen', () => {
  const hit = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
  const abs = (l: ReturnType<typeof armedLayout>, r: Rect): Rect => ({ x: r.x + l.bounds.x, y: r.y + l.bounds.y, width: r.width, height: r.height })

  for (const d of [19, 28, 37, 48]) {
    const m = d / 2 + 7 // the nearest a pin can be dragged to an edge
    const corners = [
      { name: 'top left', x: screen.x + m, y: screen.y + m }, { name: 'top right', x: screen.x + screen.width - m, y: screen.y + m },
      { name: 'bottom left', x: screen.x + m, y: screen.y + screen.height - m }, { name: 'bottom right', x: screen.x + screen.width - m, y: screen.y + screen.height - m },
      { name: 'top middle', x: 700, y: screen.y + m }, { name: 'bottom middle', x: 700, y: screen.y + screen.height - m }
    ]
    for (const c of corners) {
      it(`${c.name}, size ${d}: the circle stays under the pointer, nothing overlaps, everything is on the screen`, () => {
        const l = armedLayout({ x: c.x, y: c.y }, d, screen)
        expect(Math.abs(l.circleCentre.x - c.x)).toBeLessThanOrEqual(1) // the pin did not move away from the pointer
        expect(Math.abs(l.circleCentre.y - c.y)).toBeLessThanOrEqual(1)
        const all = { circle: abs(l, l.circle), description: abs(l, l.description), follow: abs(l, l.follow), offload: abs(l, l.offload), remove: abs(l, l.remove) }
        for (const [name, r] of Object.entries(all)) expect(inside(r, screen), `${name} is on the screen`).toBe(true)
        // Remove must never sit where the circle is: clicking the pin must not click Remove.
        for (const bubble of [all.follow, all.offload, all.remove]) {
          expect(hit(bubble, all.circle)).toBe(false)
          expect(hit(bubble, all.description)).toBe(false)
        }
        expect(hit(all.follow, all.offload) || hit(all.follow, all.remove) || hit(all.offload, all.remove)).toBe(false)
      })
    }
  }
})

describe('the extensions button and its list', () => {
  const hit = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
  const abs = (l: ReturnType<typeof armedLayout>, r: Rect): Rect => ({ x: r.x + l.bounds.x, y: r.y + l.bounds.y, width: r.width, height: r.height })

  it('is not there when no extension was added', () => {
    const l = armedLayout({ x: 700, y: 400 }, 30, screen)
    expect(l.extensions).toBeUndefined()
    expect(l.list).toBeUndefined()
  })
  it('sits next to Follow, with the list under it', () => {
    const l = armedLayout({ x: 700, y: 400 }, 30, screen, 'left', { list: 2 })
    expect(l.extensions!.x).toBeGreaterThan(l.follow.x + l.follow.width)
    expect(l.extensions!.y).toBe(l.follow.y)
    expect(l.list!.y).toBeGreaterThan(l.extensions!.y + l.extensions!.height)
  })
  for (const d of [19, 28, 48]) {
    for (const items of [1, 6]) {
      const m = d / 2 + 7
      for (const c of [{ x: screen.x + m, y: screen.y + m }, { x: screen.x + screen.width - m, y: screen.y + screen.height - m }, { x: 700, y: 400 }, { x: screen.x + screen.width - m, y: screen.y + m }]) {
        it(`size ${d}, ${items} items at ${Math.round(c.x)},${Math.round(c.y)}: on the screen and on nothing else`, () => {
          const l = armedLayout(c, d, screen, undefined, { list: items })
          const others = [l.circle, l.description, l.follow, l.offload, l.remove].map((r) => abs(l, r))
          for (const part of [abs(l, l.extensions!), abs(l, l.list!)]) {
            expect(inside(part, screen)).toBe(true)
            for (const other of others) expect(hit(part, other)).toBe(false)
          }
          expect(hit(abs(l, l.extensions!), abs(l, l.list!))).toBe(false)
          expect(Math.abs(l.circleCentre.x - c.x)).toBeLessThanOrEqual(1)
        })
      }
    }
  }
})
