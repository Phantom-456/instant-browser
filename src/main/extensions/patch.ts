import { BACKGROUND_STANDINS, PAGE_STANDINS } from './standins'

/** Bump when the changes below change: saved extensions are then made again from their package. */
export const PATCH_VERSION = 1

export interface ExtensionInfo {
  id: string
  name: string
  version: string
  description: string
  /** The page its button opens, or null. */
  popup: string | null
  /** Its settings page, or null. */
  options: string | null
  /** The path of its picture inside the package, or null. */
  icon: string | null
  /** What it asks for, as written in its manifest. */
  permissions: string[]
  hosts: string[]
}

interface Manifest {
  manifest_version?: number
  name?: string
  version?: string
  description?: string
  default_locale?: string
  key?: string
  theme?: unknown
  permissions?: string[]
  host_permissions?: string[]
  icons?: Record<string, string>
  action?: { default_popup?: string; default_icon?: string | Record<string, string> }
  options_page?: string
  options_ui?: { page?: string }
  background?: { service_worker?: string }
  content_scripts?: Array<{ matches?: string[]; js?: string[]; css?: string[] }>
  update_url?: string
}

const json = <T>(data: Buffer): T => JSON.parse(data.toString('utf8').replace(/^﻿/, '')) as T
const inPackage = (path: unknown): string | null => (typeof path === 'string' && path ? path.replace(/^\/+/, '').replace(/[?#].*$/, '') : null)

function manifestOf(files: Map<string, Buffer>): Manifest {
  const raw = files.get('manifest.json')
  if (!raw) throw new Error('The package has no manifest.')
  const manifest = json<Manifest>(raw)
  if (manifest.theme) throw new Error('This is a theme. Talaria cannot use themes.')
  if (manifest.manifest_version !== 3) throw new Error('This extension is too old (Manifest V2). It cannot be added.')
  return manifest
}

export function readInfo(files: Map<string, Buffer>, id: string): ExtensionInfo {
  const m = manifestOf(files)
  const locale = m.default_locale ? files.get(`_locales/${m.default_locale}/messages.json`) : undefined
  const messages = locale ? json<Record<string, { message?: string }>>(locale) : {}
  const lower = new Map(Object.entries(messages).map(([k, v]) => [k.toLowerCase(), v.message ?? '']))
  const text = (value: unknown) => String(value ?? '').replace(/^__MSG_(\w+)__$/, (_all, key: string) => lower.get(key.toLowerCase()) ?? key)
  const icons = typeof m.action?.default_icon === 'string' ? { 32: m.action.default_icon } : (m.icons ?? m.action?.default_icon ?? {})
  // The smallest picture of 32 points or more, else the largest there is.
  const sizes = Object.keys(icons).map(Number).sort((a, b) => a - b)
  const size = sizes.find((s) => s >= 32) ?? sizes[sizes.length - 1]
  return {
    id,
    name: text(m.name).slice(0, 120) || id,
    version: String(m.version ?? '').slice(0, 40),
    description: text(m.description).slice(0, 300),
    popup: inPackage(m.action?.default_popup),
    options: inPackage(m.options_ui?.page ?? m.options_page),
    icon: size === undefined ? null : inPackage((icons as Record<string, string>)[String(size)]),
    permissions: (m.permissions ?? []).filter((p) => typeof p === 'string'),
    hosts: [...new Set([...(m.host_permissions ?? []), ...(m.content_scripts ?? []).flatMap((c) => c.matches ?? [])])]
  }
}

/**
 * The check around every page script. A page script runs only when the window's preload marked the page with the
 * extension's id. The background and the extension's own pages have no mark and always run.
 */
const guarded = (id: string, code: string): string =>
  `${/^\s*(['"])use strict\1/.test(code) ? "'use strict';\n" : ''}if (typeof document === 'undefined' || location.protocol === 'chrome-extension:' || ((document.documentElement && document.documentElement.getAttribute('data-ib-ext')) || '').split(' ').includes('${id}')) {\n${code}\n}\n`

/** Page styles become a script that adds them, so that the same check covers them. */
const styleScript = (css: string): string =>
  `;(() => { const style = document.createElement('style'); style.textContent = ${JSON.stringify(css)}; document.documentElement.append(style) })();`

/** The app's own copy of an extension: page scripts and styles guarded, stand-ins added, the store id kept. */
export function patchFiles(files: Map<string, Buffer>, id: string, publicKey: string): Map<string, Buffer> {
  const manifest = manifestOf(files)
  const info = readInfo(files, id)
  const out = new Map(files)
  const read = (path: string): string => files.get(inPackage(path) ?? '')?.toString('utf8') ?? ''
  const write = (path: string, text: string) => { out.set(path, Buffer.from(text)) }

  const scripts = new Set<string>()
  manifest.content_scripts?.forEach((entry, i) => {
    const js = entry.js ?? []
    const css = entry.css ?? []
    if (js.length === 0 && css.length === 0) return
    // One file for the whole entry, so its scripts still see each other's names.
    const code = [...css.map((path) => styleScript(read(path))), ...js.map(read)].join('\n;\n')
    write(`ib-page-${i}.js`, guarded(id, code))
    entry.js = [`ib-page-${i}.js`]
    delete entry.css
    for (const path of js) { const p = inPackage(path); if (p) scripts.add(p) }
  })
  // The extension can also put these files into a page itself, so each one has the check too.
  for (const path of scripts) if (files.has(path)) write(path, guarded(id, read(path)))

  const worker = inPackage(manifest.background?.service_worker)
  if (worker && files.has(worker)) write(worker, BACKGROUND_STANDINS + out.get(worker)!.toString('utf8'))

  write('ib-menu.js', PAGE_STANDINS)
  for (const page of new Set([info.popup, info.options])) {
    if (!page || !files.has(page)) continue
    const html = read(page)
    const tag = '<script src="/ib-menu.js"></script>'
    write(page, /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (head) => head + tag) : tag + html)
  }

  manifest.key = publicKey
  manifest.permissions = [...new Set([...(manifest.permissions ?? []), 'storage'])]
  delete manifest.update_url
  write('manifest.json', JSON.stringify(manifest, null, 2))
  return out
}
