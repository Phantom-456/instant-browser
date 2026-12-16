import type { Session, WebContents } from 'electron'

const PRELOAD_ID = 'ib-extensions'

/**
 * Which extensions each page has on, and which are loaded. Electron loads an extension for a whole session, and all
 * windows share one session (so that sign-ins work). So: an extension is loaded while at least one live page has it
 * on, and a small preload marks only the pages that have it on. The extension's page scripts look for that mark.
 */
export class ExtensionRuntime {
  private readonly wanted = new Map<WebContents, string[]>()
  private readonly watched = new WeakSet<WebContents>()
  private readonly menus = new WeakMap<WebContents, number>()
  private readonly loaded = new Set<string>()
  private marking = false
  private queue: Promise<void> = Promise.resolve()

  constructor(private readonly deps: { session: () => Session; folder: (id: string) => string; preload: string }) {}

  /** The extensions this page has on. */
  of(page: WebContents): string[] { return this.wanted.get(page) ?? [] }

  /** This page is the menu of an extension, opened for the page with this tab number. */
  menuFor(menu: WebContents, tab: number): void { this.menus.set(menu, tab) }

  /** What the preload writes on the page. */
  marks(page: WebContents): string {
    const tab = this.menus.get(page)
    return tab ? `tab:${tab}` : this.of(page).join(' ')
  }

  /** Turns exactly these on for this page. Wait for it before the page is loaded. */
  set(page: WebContents, ids: string[]): Promise<void> {
    if (ids.length === 0) {
      if (!this.wanted.delete(page)) return this.queue
    } else {
      this.wanted.set(page, [...ids])
      if (!this.watched.has(page)) {
        this.watched.add(page)
        page.once('destroyed', () => void this.set(page, []))
      }
    }
    return this.apply()
  }

  /** The extension was removed by the person: off everywhere. */
  drop(id: string): Promise<void> {
    for (const [page, ids] of this.wanted) {
      const rest = ids.filter((x) => x !== id)
      if (rest.length === 0) this.wanted.delete(page)
      else this.wanted.set(page, rest)
    }
    return this.apply()
  }

  /** The files changed (the extension was added again): pages that have it on get the new ones at their next load. */
  reload(id: string): Promise<void> {
    if (!this.loaded.has(id)) return this.queue
    return this.apply(id)
  }

  private apply(again?: string): Promise<void> {
    return (this.queue = this.queue.then(async () => {
      const want = new Set([...this.wanted.values()].flat())
      if (want.size === 0 && this.loaded.size === 0) return
      const session = this.deps.session()
      for (const id of [...this.loaded]) {
        if (want.has(id) && id !== again) continue
        session.extensions.removeExtension(id)
        this.loaded.delete(id)
      }
      for (const id of want) {
        if (this.loaded.has(id)) continue
        try {
          await session.extensions.loadExtension(this.deps.folder(id))
          this.loaded.add(id)
        } catch (error) {
          console.warn(`[extensions] could not load ${id}:`, error)
        }
      }
      if (this.loaded.size > 0 && !this.marking) {
        session.registerPreloadScript({ type: 'frame', id: PRELOAD_ID, filePath: this.deps.preload })
        this.marking = true
      } else if (this.loaded.size === 0 && this.marking) {
        session.unregisterPreloadScript(PRELOAD_ID)
        this.marking = false
      }
    }))
  }
}
