import { inflateRawSync } from 'node:zlib'

/** Larger than any real extension. It stops a package that unpacks into gigabytes. */
const MAX_BYTES = 200_000_000

/** The files of a zip archive, by path. Folders are left out. A path that could leave the folder is refused. */
export function unzip(data: Buffer): Map<string, Buffer> {
  let end = data.length - 22
  while (end >= 0 && data.readUInt32LE(end) !== 0x06054b50) end--
  if (end < 0) throw new Error('The package is damaged (no file list).')
  const count = data.readUInt16LE(end + 10)
  let at = data.readUInt32LE(end + 16)
  const files = new Map<string, Buffer>()
  let total = 0
  for (let i = 0; i < count; i++) {
    if (data.readUInt32LE(at) !== 0x02014b50) throw new Error('The package is damaged (bad file list).')
    const method = data.readUInt16LE(at + 10)
    const size = data.readUInt32LE(at + 20)
    const fullSize = data.readUInt32LE(at + 24)
    const nameLength = data.readUInt16LE(at + 28)
    const local = data.readUInt32LE(at + 42)
    const name = data.subarray(at + 46, at + 46 + nameLength).toString('utf8')
    at += 46 + nameLength + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32)
    if (name.endsWith('/')) continue
    if (name.startsWith('/') || /[\\\0:]/.test(name) || name.split('/').includes('..')) throw new Error('The package has a file path that is not allowed.')
    total += fullSize
    if (total > MAX_BYTES) throw new Error('The package is too large.')
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28)
    const body = data.subarray(start, start + size)
    if (method !== 0 && method !== 8) throw new Error('The package uses a compression the app cannot read.')
    files.set(name, method === 0 ? Buffer.from(body) : inflateRawSync(body, { maxOutputLength: Math.max(1, fullSize) }))
  }
  return files
}
