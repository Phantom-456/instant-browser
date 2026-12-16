import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import { openCrx } from './crx'
import { PATCH_VERSION, patchFiles, readInfo, type ExtensionInfo } from './patch'
import { parseStoreLink } from './storeLink'
import { unzip } from './zip'

/** Where the Chrome Web Store sends a package from. */
export const downloadUrl = (id: string, chromeVersion: string): string =>
  `https://clients2.google.com/service/update2/crx?response=redirect&prodversion=${chromeVersion}&acceptformat=crx3&x=id%3D${id}%26uc`

export interface InstalledExtension extends ExtensionInfo {
  /** Its picture as a data address, or null. */
  iconData: string | null
}

/**
 * The extensions the person added, each in its own folder: the package as the store sent it, the app's own changed
 * copy that is loaded, and what we know about it.
 */
export class ExtensionStore {
  private cache: InstalledExtension[] | null = null

  constructor(private readonly dir: string, private readonly download: (id: string) => Promise<Buffer>) {}

  list(): InstalledExtension[] {
    if (this.cache) return this.cache
    const ids = existsSync(this.dir) ? readdirSync(this.dir).filter((name) => /^[a-p]{32}$/.test(name)) : []
    const out: InstalledExtension[] = []
    for (const id of ids) {
      try {
        const { info } = JSON.parse(readFileSync(join(this.dir, id, 'meta.json'), 'utf8')) as { info: ExtensionInfo }
        out.push({ ...info, id, iconData: this.iconData(id, info.icon) })
      } catch { /* a half-written folder: it is not listed, and adding it again replaces it */ }
    }
    return (this.cache = out.sort((a, b) => a.name.localeCompare(b.name)))
  }

  get(id: string): InstalledExtension | undefined { return this.list().find((e) => e.id === id) }

  /** Downloads, checks and keeps the extension in a store link. Throws with a reason a person can read. */
  async add(link: string): Promise<InstalledExtension> {
    const id = parseStoreLink(link)
    if (!id) throw new Error('That is not a Chrome Web Store link. It looks like https://chromewebstore.google.com/detail/name/ and then 32 letters.')
    this.make(id, await this.download(id))
    return this.get(id)!
  }

  remove(id: string): void {
    if (!/^[a-p]{32}$/.test(id)) return
    rmSync(join(this.dir, id), { recursive: true, force: true })
    this.cache = null
  }

  /** The folder to load. It is made again from the package when the app changes extensions in a new way. */
  folder(id: string): string {
    const home = join(this.dir, id)
    const meta = JSON.parse(readFileSync(join(home, 'meta.json'), 'utf8')) as { patch: number }
    if (meta.patch !== PATCH_VERSION) this.make(id, readFileSync(join(home, 'package.crx')))
    return join(home, 'run')
  }

  private make(id: string, crx: Buffer): void {
    const { zip, publicKey } = openCrx(crx, id)
    const files = unzip(zip)
    const info = readInfo(files, id)
    const patched = patchFiles(files, id, publicKey)
    const next = join(this.dir, `${id}.new`)
    rmSync(next, { recursive: true, force: true })
    for (const [name, data] of patched) {
      const file = join(next, 'run', name)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, data)
    }
    writeFileSync(join(next, 'package.crx'), crx)
    writeFileSync(join(next, 'meta.json'), JSON.stringify({ patch: PATCH_VERSION, info }))
    rmSync(join(this.dir, id), { recursive: true, force: true })
    renameSync(next, join(this.dir, id))
    this.cache = null
  }

  private iconData(id: string, icon: string | null): string | null {
    if (!icon) return null
    try {
      const type = extname(icon).toLowerCase() === '.svg' ? 'image/svg+xml' : 'image/png'
      return `data:${type};base64,${readFileSync(join(this.dir, id, 'run', icon)).toString('base64')}`
    } catch {
      return null
    }
  }
}
