import { ipcRenderer } from 'electron'

// Marks a page with the extensions that are on for its window. Their page scripts run only when the mark is there
// (see src/main/extensions/patch.ts). A sandboxed preload cannot load other files, so the channel name is written
// here. tests/unit/preloadChannels.test.ts checks that it matches src/shared/ipc.ts.
const EXTENSION_MARKS = 'extensions:marks'

const on: unknown = ipcRenderer.sendSync(EXTENSION_MARKS)
if (typeof on === 'string' && on) {
  const mark = (): boolean => {
    if (!document.documentElement) return false
    document.documentElement.setAttribute('data-ib-ext', on)
    return true
  }
  // At the very start the page may have no element yet: mark it the moment it does, before any page script.
  if (!mark()) new MutationObserver((_list, me) => { if (mark()) me.disconnect() }).observe(document, { childList: true })
}
