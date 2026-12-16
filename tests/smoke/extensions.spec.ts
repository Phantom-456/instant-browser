import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SAMPLE, makeCrx } from '../unit/helpers/crx'

// The whole life of an extension in the real app: add it in Manage, turn it on for one pin, open the pin, use its menu
// in the window, and remove it. The sample extension paints pages green.

const GREEN = 'rgb(0, 128, 0)'
let server: Server
let base: string
let app: ElectronApplication
const { crx, id } = makeCrx(SAMPLE)

test.beforeAll(async () => {
  server = createServer((req, res) => {
    res.setHeader('content-type', 'text/html')
    res.end(req.url?.startsWith('/frame') ? '<body>inner</body>' : '<title>Paint me</title><body><p>hello</p><iframe src="/frame"></iframe></body>')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
test.afterAll(async () => {
  await app?.close()
  server.close()
})

type Box = { x: number; y: number; width: number; height: number }
type Pin = { id: string; state: string; extensions: string[] }
type Pins = { __pins: { pins(): Pin[]; act(id: string, a: string): Promise<void>; windowOf(id: string): { debug(): { phase: string }; view(): { circle: Box; parts: Record<string, Box | undefined> | null; extensions: { open: boolean; items: Array<{ on: boolean }> } | null } } } }
const pins = () => app.evaluate(() => (globalThis as unknown as Pins).__pins.pins().map((p) => ({ id: p.id, state: p.state, extensions: p.extensions })))
const pinView = (pin: string) => app.evaluate((_e, p) => (globalThis as unknown as Pins).__pins.windowOf(p).view(), pin)
const phase = (pin: string) => app.evaluate((_e, p) => (globalThis as unknown as Pins).__pins.windowOf(p).debug().phase, pin)
const loaded = () => app.evaluate(({ session }) => session.fromPartition('persist:instant').extensions.getAllExtensions().map((e) => e.id))
const inManager = <T>(script: string) =>
  app.evaluate(async ({ webContents }, s) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().includes('/manager/'))
    return (await wc?.executeJavaScript(s)) as unknown
  }, script) as Promise<T>
/** Run a script in the toolbar or the page of the visible window that shows this path. */
const inWindow = <T>(part: 'toolbar' | 'page', script: string, path = '/') =>
  app.evaluate(async ({ BaseWindow, BrowserWindow }, a) => {
    for (const win of BaseWindow.getAllWindows()) {
      if (!win.isVisible() || win instanceof BrowserWindow) continue
      const views = win.contentView.children as unknown as Array<{ webContents: Electron.WebContents }>
      const page = views.find((v) => v.webContents.getURL().startsWith('http://127.0.0.1'))
      if (!page || new URL(page.webContents.getURL()).pathname !== a.path) continue
      const view = a.part === 'page' ? page : views.find((v) => v.webContents.getURL().includes('/toolbar/'))
      return view ? ((await view.webContents.executeJavaScript(a.script)) as unknown) : null
    }
    return null
  }, { part, script, path }) as Promise<T>
/** The tab number of the page in the first window. */
const pageId = () => app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((w) => w.getURL() === url)!.id, `${base}/`)
const colours = (path = '/') => inWindow<string[] | null>('page', "document.querySelector('iframe')?.contentDocument?.body ? [document.body.style.backgroundColor, document.querySelector('iframe').contentDocument.body.style.backgroundColor] : null", path)
const popup = () =>
  app.evaluate(async ({ webContents }) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().includes('/menu.html'))
    if (!wc || wc.isDestroyed() || wc.isLoading()) return null
    try {
      return {
        url: wc.getURL(), text: (await wc.executeJavaScript('document.body.textContent')) as string,
        front: (await wc.executeJavaScript('new Promise((done) => chrome.tabs.query({ active: true }, (tabs) => done(tabs.map((t) => t.id))))')) as number[]
      }
    } catch { return null } // it closed while we asked
  })
const pinPointer = (type: 'mouseMove' | 'click', x: number, y: number) =>
  app.evaluate(({ webContents }, p) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().includes('/pin/'))
    wc?.sendInputEvent({ type: 'mouseMove', x: p.x, y: p.y })
    if (p.type === 'click') {
      wc?.sendInputEvent({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount: 1 })
      wc?.sendInputEvent({ type: 'mouseUp', x: p.x, y: p.y, button: 'left', clickCount: 1 })
    }
  }, { type, x, y })
const mid = (b: Box) => [Math.round(b.x + b.width / 2), Math.round(b.y + b.height / 2)] as const
const arm = async (pin: string) => {
  await expect.poll(async () => {
    const c = (await pinView(pin)).circle
    await pinPointer('mouseMove', ...mid(c))
    return phase(pin)
  }, { timeout: 10_000, intervals: [200] }).toBe('armed')
}

test('an extension is added, turned on for one pin, used in the window and removed', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'ib-ext-app-'))
  const packages = mkdtempSync(join(tmpdir(), 'ib-ext-crx-'))
  writeFileSync(join(packages, `${id}.crx`), crx)
  app = await electron.launch({
    args: ['.', `--user-data-dir=${userData}`, '--use-mock-keychain', `${base}/`],
    env: { ...process.env, INSTANT_TEST: '1', INSTANT_TEST_PINS: '1', INSTANT_TEST_CRX_DIR: packages }
  })
  await expect.poll(() => colours(), { timeout: 15_000 }).toEqual(['', ''])

  // Add it in Manage. The window that is already open does not get it.
  await app.evaluate(() => (globalThis as unknown as { __manager: { open(): void } }).__manager.open())
  await expect.poll(() => inManager('typeof window.instantManager')).toBe('object')
  await inManager(`window.instantManager.action({ type: 'extension-add', link: '${id}' })`)
  await expect.poll(async () => (await inManager<{ extensions: Array<{ name: string }> }>('window.instantManager.get()')).extensions.map((e) => e.name)).toEqual(['Green Paint'])
  expect(await loaded()).toEqual([]) // added is not loaded

  // Collapse, then turn it on from the pin.
  await inWindow('toolbar', "window.instantToolbar.action({ type: 'collapse' })")
  await expect.poll(async () => (await pins()).length, { timeout: 8000 }).toBe(1)
  const pin = (await pins())[0]!.id
  await arm(pin)
  await pinPointer('click', ...mid((await pinView(pin)).parts!.extensions!))
  await expect.poll(async () => (await pinView(pin)).extensions?.open).toBe(true)
  await pinPointer('click', ...mid((await pinView(pin)).parts!.list!))
  await expect.poll(pins).toEqual([{ id: pin, state: 'offloaded', extensions: [id] }]) // the page is released
  expect((await pinView(pin)).extensions!.items.map((i) => i.on)).toEqual([true])
  expect(await loaded()).toEqual([]) // nothing is in memory that wants it

  // Open the pin: the page and its frame are painted.
  await app.evaluate((_e, p) => (globalThis as unknown as Pins).__pins.act(p, 'restore'), pin)
  await expect.poll(() => colours(), { timeout: 15_000 }).toEqual([GREEN, GREEN])
  expect(await loaded()).toEqual([id])

  // In the window: the button, the pill, the menu.
  await expect.poll(() => inWindow('toolbar', "document.getElementById('extensions').hidden")).toBe(false)
  await inWindow('toolbar', "document.getElementById('extensions').click()")
  expect(await inWindow('toolbar', "[...document.querySelectorAll('#pill button')].map((b) => b.title)")).toEqual(['Green Paint'])
  expect(await inWindow('toolbar', "getComputedStyle(document.getElementById('send')).display")).toBe('none')
  await inWindow('toolbar', "document.querySelector('#pill button').click()")
  // The menu has its real address, and knows which tab it was opened for.
  await expect.poll(popup, { timeout: 10_000 }).toEqual({ url: `chrome-extension://${id}/menu.html`, text: 'Green Paint menu', front: [await pageId()] })
  // The view takes the size of the menu (220 by 120 in the sample).
  await expect.poll(() => app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().flatMap((w) => w.contentView.children).filter((v) => (v as unknown as { webContents?: Electron.WebContents }).webContents?.getURL().includes('/menu.html')).map((v) => [v.getBounds().width, v.getBounds().height]))).toEqual([[220, 120]])
  await inWindow('toolbar', "window.instantToolbar.action({ type: 'extension', id: '" + id + "' })") // the same icon again closes it
  await expect.poll(popup).toBeNull()

  // A second window has no extension, although the extension is loaded.
  await inManager(`window.instantManager.action({ type: 'open-url', url: '${base}/other' })`)
  await expect.poll(() => colours('/other'), { timeout: 15_000 }).toEqual(['', ''])
  expect(await inWindow('toolbar', "document.getElementById('extensions').hidden", '/other')).toBe(true)
  expect(await colours()).toEqual([GREEN, GREEN])

  // Remove it.
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }) })
  await inManager(`window.instantManager.action({ type: 'extension-remove', id: '${id}' })`)
  await expect.poll(async () => (await inManager<{ extensions: unknown[] }>('window.instantManager.get()')).extensions).toEqual([])
  expect(await loaded()).toEqual([])
})
