import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { openCrx } from '../../src/main/extensions/crx'
import { patchFiles, readInfo } from '../../src/main/extensions/patch'
import { parseStoreLink } from '../../src/main/extensions/storeLink'
import { unzip } from '../../src/main/extensions/zip'
import { SAMPLE, makeCrx, makeZip } from './helpers/crx'

const ID = 'eimadpbcbfnmbkopoojfekhnkhdbieeh'

describe('a Chrome Web Store link', () => {
  it('gives the extension id', () => {
    expect(parseStoreLink(`https://chromewebstore.google.com/detail/dark-reader/${ID}`)).toBe(ID)
    expect(parseStoreLink(` https://chrome.google.com/webstore/detail/dark-reader/${ID}?hl=en `)).toBe(ID)
    expect(parseStoreLink(ID)).toBe(ID)
  })
  it('is refused when it is not from the store', () => {
    expect(parseStoreLink(`https://evil.example/detail/x/${ID}`)).toBeNull()
    expect(parseStoreLink('https://chromewebstore.google.com/detail/dark-reader')).toBeNull()
    expect(parseStoreLink('dark reader')).toBeNull()
  })
})

describe('the package', () => {
  it('opens when the signature and the id are right', () => {
    const { crx, id } = makeCrx(SAMPLE)
    const opened = openCrx(crx, id)
    expect([...unzip(opened.zip).keys()].sort()).toEqual(Object.keys(SAMPLE).sort())
    expect(opened.publicKey.length).toBeGreaterThan(100)
  })
  it('is refused for another id, or when one byte was changed', () => {
    const { crx, id } = makeCrx(SAMPLE)
    expect(() => openCrx(crx, ID)).toThrow(/signature/)
    const changed = Buffer.from(crx)
    changed[changed.length - 40]! ^= 1
    expect(() => openCrx(changed, id)).toThrow(/signature/)
    expect(() => openCrx(Buffer.from('<html>not found</html>'), id)).toThrow(/package/)
  })
  it('cannot write outside its folder', () => {
    expect(() => unzip(makeZip({ '../escape.js': 'x' }))).toThrow(/path/)
    expect(() => unzip(makeZip({ '/etc/x': 'x' }))).toThrow(/path/)
  })
})

describe('the changed copy', () => {
  const { id } = makeCrx(SAMPLE)
  const files = unzip(makeZip(SAMPLE))
  const patched = patchFiles(files, id, 'KEY')
  const text = (name: string) => patched.get(name)!.toString()
  const manifest = JSON.parse(text('manifest.json')) as { key: string; permissions: string[]; content_scripts: Array<{ js: string[]; css?: string[] }> }

  it('reads the name in the extension language', () => {
    expect(readInfo(files, id)).toMatchObject({ id, name: 'Green Paint', version: '1.2.0', popup: 'menu.html', icon: 'icon.png' })
  })
  it('keeps the store id and replaces the page scripts and styles with one guarded file', () => {
    expect(manifest.key).toBe('KEY')
    expect(manifest.permissions).toContain('storage')
    expect(manifest.content_scripts[0]!.css).toBeUndefined()
    expect(manifest.content_scripts[0]!.js).toHaveLength(1)
  })

  /** Runs the guarded script in a pretend page that has `marked` extensions on. */
  const runIn = (marked: string, protocol = 'https:') => {
    const added: string[] = []
    const body = { style: { backgroundColor: '' } }
    const document = {
      body,
      documentElement: { getAttribute: () => marked, append: (el: { textContent: string }) => added.push(el.textContent) },
      createElement: () => ({ textContent: '' })
    }
    runInNewContext(text(manifest.content_scripts[0]!.js[0]!), { document, location: { protocol } })
    return { colour: body.style.backgroundColor, styles: added }
  }
  it('runs only in a window that has the extension on', () => {
    expect(runIn(id)).toEqual({ colour: 'rgb(0, 128, 0)', styles: ['p { font-style: italic; }'] })
    expect(runIn('')).toEqual({ colour: '', styles: [] })
    expect(runIn(ID)).toEqual({ colour: '', styles: [] })
  })
  it('adds the stand-ins to the background and the menu', () => {
    expect(text('bg.js')).toContain('isAllowedFileSchemeAccess')
    expect(text('bg.js')).toContain('chrome.runtime.onMessage.addListener')
    expect(text('menu.html')).toContain('<head><script src="/ib-menu.js"></script>')
    expect(patched.has('ib-menu.js')).toBe(true)
  })
  it('refuses an old kind of extension with a plain reason', () => {
    const old = unzip(makeZip({ 'manifest.json': JSON.stringify({ manifest_version: 2, name: 'Old', version: '1' }) }))
    expect(() => readInfo(old, id)).toThrow(/too old/)
  })
})
