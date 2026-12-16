/** Builds small signed extension packages (CRX3) and zip files for tests. */
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { deflateRawSync } from 'node:zlib'

export function makeZip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const nameBytes = Buffer.from(name)
    const raw = Buffer.from(text)
    const data = deflateRawSync(raw)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(8, 10)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(raw.length, 24)
    entry.writeUInt16LE(nameBytes.length, 28)
    entry.writeUInt32LE(offset, 42)
    locals.push(local, nameBytes, data)
    central.push(entry, nameBytes)
    offset += local.length + nameBytes.length + data.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

const varint = (n: number): number[] => { const out: number[] = []; for (; n > 0x7f; n = Math.floor(n / 128)) out.push((n % 128) | 0x80); out.push(n); return out }
const field = (number: number, data: Buffer): Buffer => Buffer.concat([Buffer.from([...varint(number * 8 + 2), ...varint(data.length)]), data])

/** A signed package for `files`, and the extension id its key gives. */
export function makeCrx(files: Record<string, string>): { crx: Buffer; id: string } {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const spki = publicKey.export({ type: 'spki', format: 'der' })
  const crxId = createHash('sha256').update(spki).digest().subarray(0, 16)
  const id = [...crxId.toString('hex')].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('')
  const zip = makeZip(files)
  const signed = field(1, crxId)
  const length = Buffer.alloc(4)
  length.writeUInt32LE(signed.length)
  const signature = sign('sha256', Buffer.concat([Buffer.from('CRX3 SignedData\0'), length, signed, zip]), privateKey)
  const header = Buffer.concat([field(2, Buffer.concat([field(1, spki), field(2, signature)])), field(10000, signed)])
  const start = Buffer.alloc(12)
  start.write('Cr24')
  start.writeUInt32LE(3, 4)
  start.writeUInt32LE(header.length, 8)
  return { crx: Buffer.concat([start, header, zip]), id }
}

/** A small Manifest V3 extension: paints the page and has a menu. */
export const SAMPLE: Record<string, string> = {
  'manifest.json': JSON.stringify({
    manifest_version: 3, name: '__MSG_name__', version: '1.2.0', description: 'Paints pages green.', default_locale: 'en',
    background: { service_worker: 'bg.js' },
    content_scripts: [{ matches: ['<all_urls>'], js: ['lib.js', 'paint.js'], css: ['paint.css'], run_at: 'document_end', all_frames: true }],
    action: { default_popup: 'menu.html', default_icon: { 32: 'icon.png' } }
  }),
  '_locales/en/messages.json': JSON.stringify({ name: { message: 'Green Paint' } }),
  'bg.js': 'chrome.runtime.onMessage.addListener(() => {})',
  'lib.js': "const colour = 'rgb(0, 128, 0)'",
  'paint.js': 'document.body.style.backgroundColor = colour',
  'paint.css': 'p { font-style: italic; }',
  'menu.html': '<!doctype html><html><head><title>menu</title></head><body style="margin:0;width:220px;height:120px">Green Paint menu</body></html>',
  'icon.png': 'not really a picture'
}
