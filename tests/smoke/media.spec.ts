import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'

// A call page asks for the camera and the microphone. The user clicks Allow and does not tick "Remember for this site".
// The page must then get the devices, and must also see that it has them (call pages list the devices by name).
// The devices are fake, so no real camera or microphone is used. The Mac signature is covered by a unit test.

let server: Server
let url = ''
let app: ElectronApplication

test.beforeAll(async () => {
  server = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html')
    res.end('<title>Call</title><p>call</p>')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  app = await electron.launch({ args: ['.', '--use-fake-device-for-media-stream', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'ib-media-'))}`, url] })
  await expect.poll(() => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().some((w) => w.getURL() === u && !w.isLoading()), url), { timeout: 15_000 }).toBe(true)
  // The permission question: answer "Allow", without "Remember for this site".
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => {
      ;(globalThis as { __asked?: number }).__asked = ((globalThis as { __asked?: number }).__asked ?? 0) + 1
      return { response: 1, checkboxChecked: false }
    }) as typeof dialog.showMessageBox
  })
})

test.afterAll(async () => {
  await app?.close()
  server.close()
})

test('after Allow, the page gets the camera and the microphone and can name them', async () => {
  const result = await app.evaluate(async ({ webContents }, u) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL() === u)!
    return wc.executeJavaScript(`(async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true })
        const devices = await navigator.mediaDevices.enumerateDevices()
        const state = async (name) => (await navigator.permissions.query({ name })).state
        return {
          tracks: stream.getTracks().map((t) => t.kind).sort(),
          named: [...new Set(devices.filter((d) => d.label).map((d) => d.kind))].sort(),
          microphone: await state('microphone'),
          camera: await state('camera')
        }
      } catch (error) {
        return { error: error.name + ': ' + error.message }
      }
    })()`, true)
  }, url)
  expect(result).toMatchObject({ tracks: ['audio', 'video'], microphone: 'granted', camera: 'granted' })
  expect((result as { named: string[] }).named).toEqual(expect.arrayContaining(['audioinput', 'videoinput']))
})

const asked = () => app.evaluate(() => (globalThis as { __asked?: number }).__asked ?? 0)
const inPage = (code: string) => app.evaluate(async ({ webContents }, [u, c]) => {
  const wc = webContents.getAllWebContents().find((w) => w.getURL() === u)!
  return wc.executeJavaScript(c, true)
}, [url, code] as const)
const microphone = "navigator.mediaDevices.getUserMedia({ audio: true }).then(() => 'ok', (e) => e.name)"

test('the same page does not ask again; after a reload it asks again', async () => {
  const before = await asked() // the first test was answered with one question
  expect(before).toBe(1)
  expect(await inPage(microphone)).toBe('ok')
  expect(await asked()).toBe(1)

  await app.evaluate(({ webContents }, u) => new Promise<void>((resolve) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL() === u)!
    wc.once('did-finish-load', () => resolve())
    wc.reload()
  }), url)
  expect(await inPage(microphone)).toBe('ok')
  expect(await asked()).toBe(2)
})
