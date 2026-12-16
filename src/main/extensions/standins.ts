/**
 * Small stand-ins for browser functions that Chrome has and Electron does not. Without them some extensions stop
 * half way (Dark Reader's menu stayed on "Loading"). They are added to the app's own copy of an extension.
 * `ibFront` is the tab the extension's menu was opened for: Electron does not say which tab is in front.
 */
const SHARED = `
  if (!chrome.extension.isAllowedFileSchemeAccess) chrome.extension.isAllowedFileSchemeAccess = (done) => done ? done(false) : Promise.resolve(false)
  if (!chrome.fontSettings) chrome.fontSettings = { getFontList: (done) => done ? done([]) : Promise.resolve([]) }
  if (!chrome.contextMenus) chrome.contextMenus = { create() {}, update() {}, remove() {}, removeAll(done) { if (done) done() }, onClicked: { addListener() {}, removeListener() {}, hasListener: () => false } }
  if (chrome.tabs && chrome.storage) {
    const query = chrome.tabs.query.bind(chrome.tabs)
    chrome.tabs.query = (info, done) => {
      if (!info || !info.active) return done ? query(info, done) : query(info)
      const front = new Promise((resolve) => chrome.storage.local.get('ibFront', (kept) => query({}, (all) => resolve(all.filter((t) => t.id === kept.ibFront)))))
      if (!done) return front
      front.then(done)
    }
  }
`

/** For the background script. */
export const BACKGROUND_STANDINS = `;(() => {${SHARED}})();\n`

/** For the menu and settings pages: also remembers the tab the menu was opened for, and opens new tabs as windows. */
export const PAGE_STANDINS = `;(() => {
  const front = Number(/^tab:(\\d+)$/.exec(document.documentElement.getAttribute('data-ib-ext') || '')?.[1])
  if (chrome.storage && front) chrome.storage.local.set({ ibFront: front })
  if (chrome.tabs && !chrome.tabs.create) chrome.tabs.create = (info, done) => { window.open(new URL(info.url, location.href).href); if (done) done() }
${SHARED}})();\n`
