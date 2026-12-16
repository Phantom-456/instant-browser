import { WebContentsView, type BaseWindow, type Session, type WebContents } from 'electron'
import { extensionUrl, guardExtensionPage } from './pages'

/** A second click on the same icon first gives the focus to the toolbar (which closes the menu): it must not open again. */
const REOPEN_MS = 400
const START = { width: 360, height: 600 }
/** How often the open menu is measured: menus grow and shrink (Electron's size event does not fire for this view). */
const MEASURE_MS = 200
/** The size of the menu's content: its body with the margins around it. */
const SIZE = `(() => { const b = document.body; if (!b) return null; const s = getComputedStyle(b); return [b.offsetWidth + parseFloat(s.marginLeft) + parseFloat(s.marginRight), b.scrollHeight + parseFloat(s.marginTop) + parseFloat(s.marginBottom)] })()`

export interface PopupPlace {
  win: BaseWindow
  /** The page of the window, and our toolbar: a click in either one closes the menu. */
  page: WebContents
  toolbar: WebContents
  top: number
  edge: number
}

/** The menu of one extension, in a small view under the toolbar of one window. One at a time. */
export class ExtensionPopup {
  private view: WebContentsView | null = null
  private id: string | null = null
  private size = START
  private measure: ReturnType<typeof setInterval> | null = null
  private closed: { id: string; at: number } | null = null

  constructor(private readonly place: PopupPlace, private readonly deps: {
    session: () => Session
    openUrl: (url: string) => void
    /** Tells the menu page which tab it was opened for. */
    menuFor: (menu: WebContents, tab: number) => void
    changed: () => void
  }) {
    const close = () => this.close()
    const escape = (event: { preventDefault: () => void }, input: { type: string; key: string }) => {
      if (this.view && input.type === 'keyDown' && input.key === 'Escape') { event.preventDefault(); this.close() }
    }
    place.page.on('focus', close)
    place.toolbar.on('focus', close)
    place.page.on('before-input-event', escape)
    place.toolbar.on('before-input-event', escape)
    place.page.on('did-start-navigation', (event) => { if (event.isMainFrame && !event.isSameDocument) this.close() })
  }

  /** The extension whose menu is open, or null. */
  get open(): string | null { return this.id }
  /** For tests. */
  get contents(): WebContents | null { return this.view?.webContents ?? null }

  toggle(id: string, page: string): void {
    if (this.id === id) return this.close()
    if (this.closed?.id === id && Date.now() - this.closed.at < REOPEN_MS) { this.closed = null; return }
    this.close()
    const view = new WebContentsView({
      webPreferences: { session: this.deps.session(), sandbox: true, contextIsolation: true, nodeIntegration: false }
    })
    view.setBackgroundColor('#ffffff')
    view.setBorderRadius(12)
    this.view = view
    this.id = id
    this.size = START
    this.place.win.contentView.addChildView(view) // last added: on top of the page
    this.layout()
    const wc = view.webContents
    this.deps.menuFor(wc, this.place.page.id)
    guardExtensionPage(wc, id, (url) => { this.close(); this.deps.openUrl(url) })
    this.measure = setInterval(() => void this.fit(wc), MEASURE_MS)
    wc.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') { event.preventDefault(); this.close() }
    })
    wc.once('destroyed', () => { if (this.view === view) this.close() }) // the menu closed itself (window.close())
    void wc.loadURL(extensionUrl(id, page)).then(() => { if (this.view === view) wc.focus() }).catch(() => {})
    this.deps.changed()
  }

  private async fit(wc: WebContents): Promise<void> {
    if (wc.isDestroyed() || wc.isLoading()) return
    const size = (await wc.executeJavaScript(SIZE).catch(() => null)) as [number, number] | null
    if (!size || this.view?.webContents !== wc) return
    const [width, height] = [Math.ceil(size[0]), Math.ceil(size[1])]
    if (width === this.size.width && height === this.size.height) return
    this.size = { width, height }
    this.layout()
  }

  /** Right-aligned under the toolbar, as large as the menu asks, inside the window. */
  layout(): void {
    if (!this.view || this.place.win.isDestroyed()) return
    const { width, height } = this.place.win.getContentBounds()
    const { top, edge } = this.place
    const w = Math.min(Math.max(this.size.width, 120), Math.max(0, width - edge * 2))
    const h = Math.min(Math.max(this.size.height, 60), Math.max(0, height - top - edge))
    this.view.setBounds({ x: width - edge - w, y: top, width: w, height: h })
  }

  close(): void {
    const view = this.view
    if (!view) return
    this.closed = { id: this.id!, at: Date.now() }
    this.view = null
    this.id = null
    if (this.measure) clearInterval(this.measure)
    this.measure = null
    if (!this.place.win.isDestroyed()) this.place.win.contentView.removeChildView(view)
    if (view.webContents && !view.webContents.isDestroyed()) view.webContents.close()
    this.deps.changed()
  }
}
