import { BrowserWindow, type Session, type WebContents } from 'electron'
import type { ExtensionRuntime } from './runtime'

/** Exactly the address Chrome would use: some extensions answer only their own page addresses, to the letter. */
export const extensionUrl = (id: string, page: string): string => `chrome-extension://${id}/${encodeURI(page)}`

/** An extension's own page stays on that extension. Web links open as normal windows. */
export function guardExtensionPage(page: WebContents, id: string, openUrl: (url: string) => void): void {
  const outside = (url: string) => { if (/^https?:\/\//i.test(url)) openUrl(url) }
  page.setWindowOpenHandler(({ url }) => { outside(url); return { action: 'deny' } })
  page.on('will-navigate', (event) => {
    if (event.url.startsWith(`chrome-extension://${id}/`)) return
    event.preventDefault()
    outside(event.url)
  })
}

/** The settings window of each extension, opened from Manage. The extension is loaded while it is open. */
export class ExtensionSettings {
  private readonly windows = new Map<string, BrowserWindow>()

  constructor(private readonly deps: { session: () => Session; runtime: ExtensionRuntime; openUrl: (url: string) => void }) {}

  async open(id: string, name: string, page: string): Promise<void> {
    const open = this.windows.get(id)
    if (open && !open.isDestroyed()) { open.show(); open.focus(); return }
    const win = new BrowserWindow({
      width: 520, height: 680, title: `${name} settings`,
      webPreferences: { session: this.deps.session(), sandbox: true, contextIsolation: true, nodeIntegration: false }
    })
    this.windows.set(id, win)
    win.setMenuBarVisibility(false)
    win.setAlwaysOnTop(true, 'floating') // with the manager, above mini windows
    win.on('closed', () => this.windows.delete(id))
    guardExtensionPage(win.webContents, id, this.deps.openUrl)
    await this.deps.runtime.set(win.webContents, [id])
    if (!win.isDestroyed()) await win.loadURL(extensionUrl(id, page)).catch(() => {})
  }

  close(id: string): void {
    const win = this.windows.get(id)
    if (win && !win.isDestroyed()) win.destroy()
  }
}
