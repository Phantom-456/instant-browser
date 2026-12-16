import { protocol } from 'electron'
import { isLocalInput } from '../shared/localInput'

protocol.registerSchemesAsPrivileged([{ scheme: 'instant-local', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }])
import { installQuietWindows } from './testQuiet'
import { app, dialog, ipcMain, Menu, nativeImage, net, nativeTheme, Notification, powerMonitor, safeStorage, screen, shell, systemPreferences, Tray } from 'electron'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { registerHotkey, unregisterHotkey } from './hotkey'
import { SearchBar } from './searchBar'
import { SettingsFile } from './settingsFile'
import { PermissionFile } from './permissionFile'
import { getWebSession, initWebSession } from './webSession'
import { downloadLog } from './downloadLog'
import { Updater } from './updater'
import { canSkip, updateLabel, type UpdateState } from '../shared/updateLabel'
import { fetchSuggestions } from './suggestions'
import { HistoryIndex } from './historyIndex'
import { BrowserLibrary } from './browserLibrary'
import { matchMergedMarks } from '../shared/browserBookmarks'
import { perf, watchMainThread } from './perf'
import { warmNetwork } from './warmup'
import { OwnHistory } from './ownHistory'
import { isDefaultBrowser, isTestMode, readModifierMask } from './heldKeys'
import { listDiaProfiles, openInDiaProfile } from './dia'
import { DIA_ID } from '../shared/dia'
import { LINK_KEY_PRESETS, decideRoute } from '../shared/linkRouter'
import { resolveInput } from '../shared/resolveInput'
import { MiniWindowManager } from './miniWindow'
import { ExtensionRuntime } from './extensions/runtime'
import { ExtensionSettings } from './extensions/pages'
import { ExtensionStore, downloadUrl } from './extensions/store'
import { EXTENSION_MARKS } from '../shared/ipc'
import { PinManager } from './pins/pinManager'
import { PinStore } from './pins/pinStore'
import { labelOf } from '../shared/pins/model'
import { SettingsWindow } from './settingsWindow'
import { ManagerWindow } from './managerWindow'
import { SearchBubbles } from './searchBubbles'
import { DriveAuth, type TokenStore } from './sync/driveAuth'
import { BookmarkStore } from './bookmarkStore'
import { DriveStorage } from './sync/driveStorage'
import { EncryptedStorage, type KeyStore } from './sync/encryption'
import { SecretFile, SecretKeyStore, isStableSignature, type SecretMode } from './sync/secretFile'
import { spawnSync } from 'node:child_process'
import { SyncManager } from './sync/syncManager'
import { GOOGLE_ENDPOINTS } from '../shared/sync/oauth'
import { installLinkHandler } from './linkHandler'
import { detectBrowsers, openInBrowser } from './browsers'
import { pickMainBrowser, type BrowserInfo } from '../shared/browserCommands'
import { createMcpHandler } from '../shared/mcp/protocol'
import { capabilityOf } from '../shared/mcp/settingsPolicy'
import { mcpUrl } from '../shared/mcp/setup'
import { AgentKeys } from './mcp/agentKeys'
import { ActivityLog } from './mcp/activityLog'
import { McpServer } from './mcp/mcpServer'
import { browserTools } from './mcp/tools'
import { agentBookmarkTools } from './mcp/agentTools'
import { windowTools } from './mcp/windowTools'
import { WindowOwners } from './mcp/windowOwners'
import { pinTools } from './mcp/pinTools'
import { pageTools } from './mcp/pageTools'
import { actTools } from './mcp/actTools'
import { SiteApprovalStore } from './mcp/siteApprovalStore'
import { settingsTools } from './mcp/settingsTools'
import { AgentBookmarkStore } from './agentBookmarkStore'

let tray: Tray | null = null
let trayMenuRefresh: (() => void) | null = null
let updater: Updater | null = null
let miniWindows: MiniWindowManager | null = null
let extensionStore: ExtensionStore | null = null
let extensionRuntime: ExtensionRuntime | null = null

/** A package from the Chrome Web Store. No cookies are sent. The tests read it from a folder instead. */
async function downloadExtension(id: string): Promise<Buffer> {
  const fake = isTestMode() ? process.env.INSTANT_TEST_CRX_DIR : undefined
  if (fake) return readFile(join(fake, `${id}.crx`))
  const response = await net.fetch(downloadUrl(id, process.versions.chrome), { credentials: 'omit' })
  if (!response.ok) throw new Error(`The store did not send the extension (${response.status}).`)
  return Buffer.from(await response.arrayBuffer())
}
let settingsWindow: SettingsWindow | null = null
let appSettings: SettingsFile | null = null
let ownHistory: OwnHistory | null = null
let historyIndex: HistoryIndex | null = null
let browserLibrary: BrowserLibrary | null = null
let pinManager: PinManager | null = null
let managerWindow: ManagerWindow | null = null
let syncManager: SyncManager | null = null
let bookmarkStore: BookmarkStore | null = null
let agentStore: AgentBookmarkStore | null = null
let searchBarInstance: SearchBar | null = null
let bubblesInstance: SearchBubbles | null = null
let mcpServer: McpServer | null = null
let agentKeys: AgentKeys | null = null
let activityLog: ActivityLog | null = null
let siteApprovals: SiteApprovalStore | null = null
let mcpState: 'off' | 'on' | 'in-use' | 'error' = 'off'

/** Start, stop or move the agent server so it matches the settings. */
async function applyMcp(): Promise<void> {
  const s = appSettings?.get()
  if (!mcpServer || !s) return
  const wanted = s.mcpEnabled ? s.mcpPort : 0
  if (mcpServer.running() && mcpServer.port() !== wanted) await mcpServer.stop()
  if (!wanted) { mcpState = 'off'; return }
  if (mcpServer.running()) { mcpState = 'on'; return }
  const result = await mcpServer.start(wanted)
  mcpState = result === 'ok' ? 'on' : result
}

function openFromText(text: string, settings: SettingsFile): void {
  if (isLocalInput(text)) { void miniWindows?.openLocal(text); return }
  const url = resolveInput(text, settings.get().searchTemplate)
  if (!url) return
  ownHistory?.record(url) // so the bar can suggest it again
  historyIndex?.noteOwnVisit(url)
  miniWindows?.open(url)
}

async function sendTo(browser: BrowserInfo | null, url: string, profile: string | null = null): Promise<void> {
  try {
    if (!browser) throw new Error('No browser was found on this computer')
    const dia = browser.id === DIA_ID ? profile : null // a Dia profile chosen by the user
    if (isTestMode()) {
      console.log('[instant] sent', browser.id, url, dia ?? '') // tests must not open real browsers
      return
    }
    if (dia && (await openInDiaProfile(url, dia))) return
    await openInBrowser(browser, url) // no profile chosen, or Dia could not do it: open it normally
  } catch (error) {
    dialog.showErrorBox('Talaria', `Could not send the page. ${String(error)}`)
  }
}

/**
 * A link arrived from another app. It opens in a mini window. While Talaria is the default browser (and the
 * router is on), holding the chosen keys sends it to the main browser instead.
 */
async function routeLink(url: string): Promise<void> {
  const settings = appSettings
  if (!settings || !miniWindows) return
  const s = settings.get()
  if (!s.linkRouter || !isDefaultBrowser()) { miniWindows.open(url); return } // router off: always a mini window
  const [mask, browsers] = await Promise.all([readModifierMask(), detectBrowsers()])
  const main = pickMainBrowser(browsers, s.mainBrowserId)
  const required = LINK_KEY_PRESETS.find((p) => p.id === s.linkRouterKeys)?.keys ?? []
  const route = decideRoute({ enabled: true, isDefault: true, required, mask, hasMainBrowser: main !== null })
  if (route === 'mini') miniWindows.open(url)
  else await sendTo(main, url, s.diaProfile)
}

/** Touch ID can be asked here (a Mac with Touch ID). Tests never ask. */
function touchIdAvailable(): boolean {
  try { return process.platform === 'darwin' && !process.env.INSTANT_TEST_GOOGLE_BASE && systemPreferences.canPromptTouchID() } catch { return false }
}

/** Sync now. If Google Drive is not connected (or needs the passphrase), open the Sync settings instead. */
function syncNowOrSettings(): void {
  const state = syncManager?.status().state
  if (!syncManager || state === 'off' || state === 'error' || state === 'needs-passphrase' || state === 'locked') settingsWindow?.open('Sync')
  else void syncManager.syncNow()
}

function buildTray(searchBar: SearchBar, openSettings: () => void, updater: () => Updater | null, pins: () => PinManager | null, openManager: () => void): void {
  const icon = nativeImage.createFromPath(join(app.getAppPath(), 'resources/trayTemplate.png'))
  icon.setTemplateImage(true)
  tray = new Tray(icon)
  tray.setToolTip('Talaria')
  const menu = () => {
    const state = updater()?.get()
    const ready = state?.status === 'ready'
    return Menu.buildFromTemplate([
      { label: 'New Search', click: () => searchBar.show() },
      { label: 'Settings', accelerator: 'CommandOrControl+,', click: openSettings },
      { label: 'Sync now', click: () => syncNowOrSettings() },
      pinsMenu(pins()),
      { label: 'Manage', click: openManager },
      { type: 'separator' },
      ready
        ? { label: `Restart to Update to ${state?.version}`, click: () => updater()?.installNow() }
        : { label: 'Check for Updates', enabled: !!state && state.status !== 'disabled', click: () => updater()?.checkNow() },
      ...(state && canSkip(state) ? [{ label: `Skip Version ${state.version}`, click: () => updater()?.skip() }] : []),
      { label: `Version ${app.getVersion()}`, enabled: false },
      { type: 'separator' },
      { label: 'Quit Talaria', role: 'quit' }
    ])
  }
  tray.setContextMenu(menu())
  // The menu is built again when the update state changes.
  trayMenuRefresh = () => tray?.setContextMenu(menu())
}

/** The Pins list in the menu bar menu: every pin that is not archived, with the same actions as the pin itself. */
function pinsMenu(manager: PinManager | null): Electron.MenuItemConstructorOptions {
  const pins = manager?.pins() ?? []
  const archived = manager?.archived().length ?? 0
  if (!manager || pins.length === 0) return { label: archived ? `Pins (none, ${archived} archived)` : 'Pins (none)', enabled: false }
  return {
    label: `Pins (${pins.length})`,
    submenu: [
      ...pins.map((p) => {
        const resident = p.state === 'resident'
        return {
          label: `${labelOf(p)}${resident ? '' : '  (released)'}`,
          submenu: [
            { label: 'Open', click: () => void manager.act(p.id, 'restore') },
            { label: 'Offload (release the page)', enabled: resident, click: () => void manager.act(p.id, 'offload') },
            { label: 'Remove', click: () => void manager.act(p.id, 'remove') }
          ]
        }
      }),
      { type: 'separator' as const },
      { label: `Archived pins: ${archived}`, enabled: false }
    ]
  }
}

if (process.env.INSTANT_TEST_QUIET === '1') installQuietWindows() // tests only: no flashing windows, no stolen mouse or focus

// The product is called Talaria now, but your settings, pins and sign-ins stay in the folder they were always in.
if (!app.commandLine.hasSwitch('user-data-dir')) app.setPath('userData', join(app.getPath('appData'), 'instant-browser')) // tests and dev runs pass their own folder

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  const startLinks = installLinkHandler((url) => void routeLink(url))
  app.whenReady().then(() => {
    watchMainThread()
    perf('app ready')
    if (process.platform === 'darwin') app.dock?.hide()
    if (process.platform === 'win32') app.setAppUserModelId('io.github.phantom-456.instantbrowser') // names the app in Windows notifications and the taskbar
    nativeTheme.themeSource = 'system' // light and dark follow the system, for our pages, the glass and web pages
    const settings = new SettingsFile(join(app.getPath('userData'), 'settings.json'))
    appSettings = settings
    const permissions = new PermissionFile(join(app.getPath('userData'), 'permissions.json'))
    initWebSession({ settings, permissions })
    ownHistory = new OwnHistory(join(app.getPath('userData'), 'history.json'))
    bookmarkStore = new BookmarkStore(join(app.getPath('userData'), 'bookmarks.json'))
    extensionStore = new ExtensionStore(join(app.getPath('userData'), 'extensions'), downloadExtension)
    extensionRuntime = new ExtensionRuntime({
      session: getWebSession,
      folder: (id) => extensionStore!.folder(id),
      preload: join(__dirname, '../preload/extensions.js')
    })
    ipcMain.on(EXTENSION_MARKS, (event) => { event.returnValue = extensionRuntime?.marks(event.sender) ?? '' })
    miniWindows = new MiniWindowManager({
      settings,
      extensions: { runtime: extensionRuntime, installed: () => extensionStore!.list().length > 0, get: (id) => extensionStore?.get(id) },
      onBookmark: (url, title) => { bookmarkStore?.toggle(url, title) },
      onWindowsChanged: () => { if (appSettings?.get().syncOpenPages) syncManager?.changed() },
      isBookmarked: (url) => bookmarkStore?.has(url) ?? false,
      onOpenSettings: () => settingsWindow?.open(),
      onCollapse: (handle, info) => void pinManager?.collapse(handle, info),
      onSend: (url) => {
        void detectBrowsers().then((all) => sendTo(pickMainBrowser(all, settings.get().mainBrowserId), url, settings.get().diaProfile))
      },
      onPickBrowser: (url, done) => {
        void Promise.all([detectBrowsers(), listDiaProfiles()]).then(([all, liveProfiles]) => {
          const main = pickMainBrowser(all, settings.get().mainBrowserId)
          const profiles = liveProfiles ?? settings.get().diaProfiles
          if (liveProfiles && liveProfiles.join('\n') !== settings.get().diaProfiles.join('\n')) settings.update({ diaProfiles: liveProfiles })
          Menu.buildFromTemplate([
            ...all.map((browser) => {
              const label = browser.id === main?.id ? `${browser.name} (main)` : browser.name
              // Dia: choose the profile (a space of tabs) the page opens in.
              if (browser.id === DIA_ID && profiles.length > 0) {
                const chosen = settings.get().diaProfile
                return {
                  label,
                  submenu: [
                    { label: chosen ? `Chosen profile: ${chosen}` : "Dia's current profile", click: () => { void sendTo(browser, url, chosen).then(done) } },
                    { type: 'separator' as const },
                    ...profiles.map((name) => ({ label: name, click: () => { void sendTo(browser, url, name).then(done) } }))
                  ]
                }
              }
              return { label, click: () => { void sendTo(browser, url).then(done) } }
            }),
            { type: 'separator' as const },
            {
              label: 'Set main browser',
              submenu: all.map((browser) => ({
                label: browser.name,
                type: 'radio' as const,
                checked: browser.id === main?.id,
                click: () => { settings.update({ mainBrowserId: browser.id }) }
              }))
            }
          ]).popup()
        })
      }
    })
    // The agent (MCP) server. Off unless the person turned it on in Settings > Agents.
    agentStore = new AgentBookmarkStore(join(app.getPath('userData'), 'agent-bookmarks.json'))
    agentKeys = new AgentKeys(app.getPath('userData'))
    { const legacy = agentKeys.legacyAgent(); agentStore.adoptLegacy(legacy ? { id: legacy.id, name: legacy.name } : null) }
    activityLog = new ActivityLog(join(app.getPath('userData'), 'agent-activity.jsonl'))
    siteApprovals = new SiteApprovalStore(join(app.getPath('userData'), 'agent-site-approvals.json'))
    const windowOwners = new WindowOwners()
    mcpServer = new McpServer({
      auth: (key) => { const a = agentKeys!.byKey(key); return a ? { id: a.id, name: a.name } : null },
      handler: createMcpHandler({
        name: 'talaria',
        version: app.getVersion(),
        allowed: (t) => capabilityOf(t.group, settings.get()),
        onChange: (e) => activityLog?.add(e),
        tools: () => [...browserTools({
          bookmarks: () => bookmarkStore?.list() ?? [],
          browserMarks: () => browserLibrary?.allMarks() ?? [],
          history: (filter) => historyIndex?.pageQuery(filter) ?? { total: 0, pages: [], nextOffset: null },
          pins: () => pinManager?.pins() ?? [],
          archivedPins: () => pinManager?.archived() ?? [],
          windows: () => miniWindows?.listOpen() ?? [],
          owners: windowOwners,
          tabs: () => ({ on: settings.get().liveTabs, tabs: browserLibrary?.liveTabs() ?? [] }),
          sitePermissions: () => permissions.list(),
          downloads: (limit) => downloadLog.recent(limit)
        }), ...(agentStore ? agentBookmarkTools(agentStore) : []), ...windowTools({
          owners: windowOwners,
          open: (url, opts) => miniWindows?.open(url, opts) ?? null,
          close: (id) => miniWindows?.closeWindow(id) ?? false,
          windows: () => miniWindows?.listOpen() ?? [],
          show: (id) => miniWindows?.showWindow(id) ?? false,
          navigate: (id, url) => miniWindows?.navigateWindow(id, url) ?? false,
          step: (id, dir) => miniWindows?.stepWindow(id, dir) ?? null,
          reload: (id) => miniWindows?.reloadWindow(id) ?? false,
          pins: () => pinManager?.pins() ?? [],
          pinAct: async (id, action) => { await pinManager?.act(id, action) }
        }), ...pinTools({
          pins: () => pinManager?.pins() ?? [],
          archivedPins: () => pinManager?.archived() ?? [],
          maxPins: () => settings.get().maxPins,
          collapse: (id) => miniWindows?.collapseWindow(id) ?? false,
          rename: async (id, text) => { await pinManager?.managerAction({ type: 'rename', id, text }) },
          archive: async (id) => { await pinManager?.managerAction({ type: 'archive', id }) },
          unarchive: async (id) => { await pinManager?.managerAction({ type: 'put-back', id }) }
        }), ...pageTools({
          windowPage: (id) => miniWindows?.pageOf(id) ?? null,
          pinPage: (id) => pinManager?.pageOf(id) ?? null
        }), ...actTools({
          windowPage: (id) => miniWindows?.pageOf(id) ?? null,
          pinPage: (id) => pinManager?.pageOf(id) ?? null,
          approve: async (agent, origin, page) => siteApprovals?.ask(agent, origin, page) ?? false
        }), ...settingsTools({
          get: () => settings.get(),
          update: (patch) => {
            const before = settings.get()
            const after = settings.update(patch)
            settingsWindow?.applyChange(before, after) // same side effects as the Settings window
          }
        })]
      })
    })
    void applyMcp()
    const pinStore = new PinStore(join(app.getPath('userData'), 'pins'))
    const extensionSettings = new ExtensionSettings({ session: getWebSession, runtime: extensionRuntime, openUrl: (url) => miniWindows?.open(url) })
    managerWindow = new ManagerWindow(() => pinManager, {
      extensions: () => (extensionStore?.list() ?? []).map((e) => ({ id: e.id, name: e.name, version: e.version, description: e.description, icon: e.iconData, pins: pinManager?.countWithExtension(e.id) ?? 0, hasSettings: !!(e.options ?? e.popup) })),
      addExtension: async (link) => {
        const first = extensionStore!.list().length === 0
        const added = await extensionStore!.add(link)
        if (first) miniWindows?.releaseSpare() // the ready window was made without what extensions need
        await extensionRuntime!.reload(added.id) // added again: the new files are used
        managerWindow?.refresh()
      },
      removeExtension: async (id) => {
        extensionSettings.close(id)
        await extensionRuntime!.drop(id)
        pinManager?.dropExtension(id)
        extensionStore!.remove(id)
        managerWindow?.refresh()
      },
      openExtensionSettings: async (id) => {
        const item = extensionStore?.get(id)
        const page = item?.options ?? item?.popup
        if (item && page) await extensionSettings.open(id, item.name, page)
      },
      bookmarks: () => (bookmarkStore?.list() ?? []).map((b) => ({ id: b.id, title: b.title, url: b.url, createdAt: b.createdAt, syncOff: b.syncOff === true })),
      devices: () => syncManager?.otherDevices() ?? [],
      openUrl: (url) => miniWindows?.open(url),
      removeBookmark: (id) => bookmarkStore?.remove(id),
      agentFolders: () => (agentStore?.folders() ?? []).map((f) => ({ id: f.id, name: f.name, owner: f.ownerName, allowDelete: f.allowDelete, items: f.items.map((b) => ({ id: b.id, title: b.title, url: b.url })) })),
      agentRemoveItem: (folderId, itemId) => { agentStore?.userRemoveItem(folderId, itemId) },
      agentRemoveFolder: (folderId) => { agentStore?.userRemoveFolder(folderId) },
      agentSetPermission: (folderId, allowDelete) => { try { agentStore?.userSetPermission(folderId, allowDelete) } catch { /* the folder is gone */ } },
      agentMoveItem: (folderId, itemId) => {
        const item = agentStore?.folders().find((f) => f.id === folderId)?.items.find((b) => b.id === itemId)
        if (!item || !bookmarkStore) return
        // Only take it out of the agent folder when it is in my bookmarks (new, or already there).
        if (bookmarkStore.add(item.url, item.title) !== 'invalid') agentStore?.userRemoveItem(folderId, itemId)
      },
      setBookmarkLocal: (id, off) => bookmarkStore?.setSyncOff(id, off),
      history: () => (historyIndex?.pageList(200) ?? []).map((p) => ({ ...p, own: p.sources.includes('Talaria') })),
      deleteHistory: (url) => { if (ownHistory?.remove(url)) historyIndex?.rescan() },
      browserMarks: () => ({ count: browserLibrary?.allMarks().length ?? 0, tree: browserLibrary?.tree() ?? { name: '', folders: [], marks: [] } }),
      tabs: () => browserLibrary?.liveTabs() ?? [],
      editBookmark: (id, title, url) => bookmarkStore?.edit(id, title, url) ?? 'invalid'
    })
    // Google Drive sync (optional). The login key comes from the build (.env.local or the release secrets). Tests point it at a fake Google.
    const fakeGoogle = process.env.INSTANT_TEST_GOOGLE_BASE
    // Secrets (the Google login, the sync key): in the keychain only when the app has a stable signature (see secretFile.ts). Otherwise every
    // update would look like a different app to the keychain and the person would have to connect again. Windows (DPAPI) is stable.
    const secretMode: SecretMode = (() => {
      if (process.platform === 'win32') return 'keychain'
      if (process.platform !== 'darwin' || !app.isPackaged) return 'file'
      const result = spawnSync('codesign', ['-dv', app.getPath('exe')], { encoding: 'utf8' }) // it writes what it finds to stderr
      return isStableSignature(`${result.stdout}${result.stderr}`) ? 'keychain' : 'file'
    })()
    const endpoints = fakeGoogle
      ? { auth: `${fakeGoogle}/auth`, token: `${fakeGoogle}/token`, revoke: `${fakeGoogle}/revoke`, drive: `${fakeGoogle}/drive/v3`, upload: `${fakeGoogle}/upload/drive/v3` }
      : GOOGLE_ENDPOINTS
    const memoryTokens: TokenStore = (() => { let text: string | null = null; return { load: () => text, save: (t) => { text = t }, clear: () => { text = null } } })()
    const driveAuth = new DriveAuth({
      clientId: process.env.INSTANT_TEST_GOOGLE_ID ?? import.meta.env.MAIN_VITE_GOOGLE_CLIENT_ID ?? '',
      clientSecret: process.env.INSTANT_TEST_GOOGLE_SECRET ?? import.meta.env.MAIN_VITE_GOOGLE_CLIENT_SECRET ?? '',
      endpoints,
      fetch: (input, init) => fetch(input, init),
      // The sign-in opens in the normal browser, never inside the app. (A test "browser" just follows the address.)
      openExternal: fakeGoogle ? async (url) => { void fetch(url).catch(() => {}) } : (url) => shell.openExternal(url),
      store: fakeGoogle ? memoryTokens : new SecretFile(join(app.getPath('userData'), 'sync-token.bin'), safeStorage, secretMode)
    })
    // The synced file is locked with a passphrase that only the person knows (end-to-end encryption). Google sees scrambled data.
    const memoryKey: KeyStore = (() => { let v: { key: string; salt: string } | null = null; return { load: () => v, save: (x) => { v = x }, clear: () => { v = null } } })()
    const crypt = new EncryptedStorage(
      new DriveStorage(() => driveAuth.accessToken(), endpoints, (input, init) => fetch(input, init)),
      fakeGoogle ? memoryKey : new SecretKeyStore(new SecretFile(join(app.getPath('userData'), 'sync-key.bin'), safeStorage, secretMode))
    )
    syncManager = new SyncManager({
      keyStorage: secretMode === 'keychain' ? 'keychain' : 'private-file',
      stateFile: join(app.getPath('userData'), 'sync-state.json'),
      settings,
      pins: () => pinManager,
      auth: driveAuth,
      crypt,
      bookmarks: bookmarkStore!,
      ownHistory: ownHistory!,
      openPages: () => [
        ...(miniWindows?.listOpen() ?? []).filter((w) => /^https?:/i.test(w.url)).map((w) => ({ url: w.url, title: w.title, kind: 'window' as const })),
        ...(pinManager?.pins() ?? []).filter((p) => /^https?:/i.test(p.url)).map((p) => ({ url: p.url, title: p.title, kind: 'pin' as const }))
      ].slice(0, 100),
      defaultDeviceName: process.platform === 'darwin' ? 'Mac' : process.platform === 'win32' ? 'Windows PC' : 'Computer',
      onData: () => { managerWindow?.refresh(); miniWindows?.refreshBookmarks() },
      verifyUser: touchIdAvailable() ? async () => { try { await systemPreferences.promptTouchID('unlock your synced data'); return true } catch { return false } } : undefined
    })
    if (agentStore) agentStore.onChange = () => { managerWindow?.refresh() }
    bookmarkStore!.onRemoved = (id) => { if (settings.get().syncBookmarks) syncManager?.noteDeleted(id) }
    bookmarkStore!.onChange = () => { miniWindows?.refreshBookmarks(); managerWindow?.refresh(); syncManager?.changed() }
    ownHistory!.onClear = (time) => { if (settings.get().syncHistory) syncManager?.noteHistoryCleared(time) }
    ownHistory!.onRemove = (url, time) => { if (settings.get().syncHistory) syncManager?.noteHistoryRemoved(url, time) }
    ownHistory!.onRecord = () => { if (settings.get().syncHistory) syncManager?.changed() }
    settings.onChange = () => syncManager?.changed()
    pinStore.onChange = () => { trayMenuRefresh?.(); managerWindow?.refresh(); syncManager?.changed() }
    pinManager = new PinManager({
      settings, minis: miniWindows, store: pinStore,
      extensions: () => (extensionStore?.list() ?? []).map((e) => ({ id: e.id, name: e.name, icon: e.iconData }))
    })
    pinManager.start() // saved pins come back, as border-only pins
    pinManager.onDeletedForever = (id) => syncManager?.noteDeleted(id)
    pinManager.onOpened = (id) => syncManager?.noteOpened(id)
    syncManager.start() // only does anything when Google Drive is connected
    // Sleep and wake: send the latest changes before the computer sleeps (it may give only a moment), and sync again soon after it wakes.
    powerMonitor.on('suspend', () => void syncManager?.flush(3000))
    powerMonitor.on('resume', () => syncManager?.changed())
    powerMonitor.on('unlock-screen', () => syncManager?.changed())
    const clampPins = () => pinManager?.clampAll() // a display was added, removed or changed
    screen.on('display-added', clampPins)
    screen.on('display-removed', clampPins)
    screen.on('display-metrics-changed', clampPins)
    if (process.env.INSTANT_TEST_PINS === '1') {
      // tests only
      ;(globalThis as Record<string, unknown>).__pins = pinManager
      ;(globalThis as Record<string, unknown>).__manager = managerWindow
      ;(globalThis as Record<string, unknown>).__sync = syncManager
      ;(globalThis as Record<string, unknown>).__bookmarks = bookmarkStore
      ;(globalThis as Record<string, unknown>).__ownHistory = ownHistory
      ;(globalThis as Record<string, unknown>).__agentFolders = agentStore
    }
    startLinks() // links clicked before the app was ready open now
    const history = new HistoryIndex(
      () => settings.get(),
      ownHistory,
      join(app.getPath('userData'), 'history-cache.json'),
      () => searchBarInstance?.historyChanged()
    )
    historyIndex = history
    // The bookmarks, history files and open tabs of the other browsers: read, watched, and (open tabs) only when switched on.
    browserLibrary = new BrowserLibrary(
      () => settings.get(),
      join(app.getPath('userData'), 'browsers'),
      () => { managerWindow?.refresh(); searchBarInstance?.historyChanged() },
      () => history.refreshNow()
    )
    setTimeout(() => browserLibrary?.start(), 1800)
    setTimeout(() => history.start(), 1200) // old data from the cache at once, then only the files that changed, in another process
    const searchBar = new SearchBar({
      onSubmit: (text) => { perf('enter pressed'); openFromText(text, settings) },
      suggest: (text) => fetchSuggestions(settings, text),
      query: (text) => {
        const limit = text.trim() ? 4 : 5
        const own = (bookmarkStore?.search(text, limit) ?? []).map((b) => ({ title: b.title, url: b.url }))
        const have = new Set(own.map((b) => b.url))
        const others = matchMergedMarks(browserLibrary?.allMarks() ?? [], text, limit).filter((m) => !have.has(m.url)).map((m) => ({ title: m.title || m.url, url: m.url }))
        return { ...history.query(text), bookmarks: [...own, ...others].slice(0, limit) }
      },
      onOpenSettings: (section) => settingsWindow?.open(section),
      onOpenManager: () => managerWindow?.open(),
      onSyncNow: () => syncNowOrSettings(),
      onShow: () => {
        perf('search bar opens')
        history.refreshIfChanged() // looks at the files only; reads them in another process if they changed
        miniWindows?.noteActivity() // a window is probably needed soon: make sure one is ready
        warmNetwork(settings)
      }
    })
    searchBarInstance = searchBar
    const bubbles = new SearchBubbles(searchBar.window, { openSettings: (section) => settingsWindow?.open(section), openManager: () => managerWindow?.open(), closeBar: () => searchBar.hide(), syncNow: () => syncNowOrSettings() })
    bubblesInstance = bubbles
    searchBar.setWindowChangeListener((newWin) => bubbles.attachBar(newWin))
    searchBar.onOpened(() => bubbles.showWithBar()) // the bar's 'show' event may not come on the Mac (screen locked)
    if (process.env.INSTANT_TEST_PINS === '1' || process.env.INSTANT_TEST === '1') { (globalThis as Record<string, unknown>).__bubbles = bubbles; (globalThis as Record<string, unknown>).__searchBar = searchBar } // tests only
    const hotkey = settings.get().hotkey
    const hotkeyOk = registerHotkey(hotkey, () => searchBar.toggle(), settings.get().hotkeyShare)
    settingsWindow = new SettingsWindow(
      {
        settings,
        permissions,
        applyHotkey: (accelerator) => registerHotkey(accelerator, () => searchBar.toggle(), settings.get().hotkeyShare),
        pauseHotkey: () => unregisterHotkey(),
        ownHistory,
        refreshHistory: () => history.rescan(),
        refreshBrowsers: () => browserLibrary?.settingsChanged(),
        browserInfo: () => ({ bookmarkSources: browserLibrary?.bookmarkSources() ?? [], tabBrowsers: browserLibrary?.tabBrowsers() ?? [] }),
        refreshWarm: () => miniWindows?.syncWarm(),
        updater: { get: () => updater?.get() ?? ({ status: 'disabled', current: app.getVersion() } as UpdateState), checkNow: () => updater?.checkNow(), installNow: () => updater?.installNow(), skip: () => updater?.skip(), unskipAll: () => updater?.unskipAll() },
        clearHistoryCache: () => history.clearCache(),
        touchIdAvailable: () => touchIdAvailable(),
        applyMcp: () => void applyMcp(),
        mcp: { state: () => mcpState, url: () => mcpUrl(settings.get().mcpPort), agents: () => agentKeys?.list().map((a) => ({ id: a.id, name: a.name, createdAt: a.createdAt })) ?? [], key: (id) => agentKeys?.get(id)?.key ?? '', addAgent: (name) => { agentKeys?.add(name) }, removeAgent: (id) => agentKeys?.remove(id) ?? false, rotateAgent: (id) => { agentKeys?.rotate(id) }, folders: () => agentStore?.folders().map((f) => ({ id: f.id, name: f.name, owner: f.ownerName, allowDelete: f.allowDelete, count: f.items.length })) ?? [], removeFolder: (id) => agentStore?.userRemoveFolder(id) ?? false, setFolderPermission: (id, allowDelete) => { try { agentStore?.userSetPermission(id, allowDelete) } catch { /* the folder is gone */ } }, approvals: () => siteApprovals?.approvals() ?? [], removeApproval: (agentId, origin) => siteApprovals?.remove(agentId, origin), activity: () => activityLog?.recent(20) ?? [], clearActivity: () => activityLog?.clear(), dropUndo: (time, tool) => activityLog?.dropUndo(time, tool) },
        sync: {
          status: () => syncManager!.status(),
          connect: () => syncManager!.connect(),
          syncNow: () => syncManager!.syncNow(),
          disconnect: (deleteRemote) => syncManager!.disconnect(deleteRemote),
          setPassphrase: (p) => syncManager!.setPassphrase(p),
          unlock: (p) => syncManager!.unlock(p),
          changePassphrase: (c, n) => syncManager!.changePassphrase(c, n),
          forgetKey: () => syncManager!.forgetKeyHere(),
          makeRecoveryKey: () => syncManager!.makeRecoveryKey(),
          unlockWithRecovery: (k) => syncManager!.unlockWithRecovery(k)
        }
      },
      hotkeyOk
    )
    updater = new Updater(() => settings.get(), () => trayMenuRefresh?.(), (patch) => settings.update(patch))
    buildTray(searchBar, () => settingsWindow?.open(), () => updater, () => pinManager, () => managerWindow?.open())
    if (!hotkeyOk) {
      new Notification({
        title: 'Talaria',
        body: `The hotkey ${hotkey} is used by another app. Open Settings from the tray menu to choose another key.`
      }).show()
    }
    // Get ready for the first search, a moment after start-up so it does not slow the start.
    setTimeout(() => {
      warmNetwork(settings)
      miniWindows?.warm()
    }, 900)
    updater.start()
    if (process.env.INSTANT_TEST_PIN === '1') void import('./pins/pinTest').then((m) => m.installTestPin(() => settings.get().pinSize))
  })
  let quitReady = false
  app.on('before-quit', (event) => {
    // Pins are saved first: a picture of each live page (at most 2 seconds), then the app quits for real.
    if (!quitReady && pinManager) {
      event.preventDefault()
      quitReady = true
      // Pins are saved first, then the last changes are sent to Drive (at most 4 seconds), then the app quits for real.
      // setImmediate is needed. When macOS starts the quit and there is nothing to save, this line is reached while that
      // first quit is still going on. A quit started inside it is forgotten, and the app stays running with no windows.
      void pinManager.prepareQuit().then(() => syncManager?.flush(4000)).catch(() => {}).finally(() => setImmediate(() => app.quit()))
      return
    }
    // Stop background work first, so nothing answers into windows that are closing.
    searchBarInstance?.prepareQuit()
    bubblesInstance?.prepareQuit()
    historyIndex?.stop()
    browserLibrary?.stop()
    updater?.stop()
    miniWindows?.dispose()
    pinManager?.dispose()
    syncManager?.stop()
    void mcpServer?.stop()
  })
  app.on('will-quit', () => unregisterHotkey())
  app.on('window-all-closed', () => {})
}
