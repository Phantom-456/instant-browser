import { createHash, verify } from 'node:crypto'

/**
 * Opens a Chrome Web Store package (CRX3). The package is accepted only when it is signed with the key that the
 * extension's id is made from, so a changed or swapped download is refused.
 */

/** The length-delimited fields of one protobuf message. Other kinds of field are skipped. */
function fields(data: Buffer): Array<{ number: number; value: Buffer }> {
  const out: Array<{ number: number; value: Buffer }> = []
  let at = 0
  const varint = (): number => {
    let result = 0
    for (let shift = 1; ; shift *= 128) {
      const byte = data[at++]
      if (byte === undefined) throw new Error('The package is damaged (header).')
      result += (byte & 0x7f) * shift
      if (byte < 0x80) return result
    }
  }
  while (at < data.length) {
    const tag = varint()
    const wire = tag % 8
    if (wire === 0) { varint(); continue }
    if (wire !== 2) throw new Error('The package is damaged (header).')
    const length = varint()
    out.push({ number: Math.floor(tag / 8), value: data.subarray(at, at + length) })
    at += length
  }
  return out
}

/** An id is the 16 key bytes written with the letters a to p instead of 0 to f. */
const idOf = (bytes: Buffer): string => [...bytes.toString('hex')].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('')

export function openCrx(data: Buffer, id: string): { zip: Buffer; publicKey: string } {
  if (data.length < 12 || data.subarray(0, 4).toString() !== 'Cr24' || data.readUInt32LE(4) !== 3) throw new Error('This is not an extension package. The store may not have this id.')
  const headerLength = data.readUInt32LE(8)
  const header = fields(data.subarray(12, 12 + headerLength))
  const zip = data.subarray(12 + headerLength)
  const signed = header.find((f) => f.number === 10000)?.value
  const crxId = signed && fields(signed).find((f) => f.number === 1)?.value
  if (signed && crxId && idOf(crxId) === id) {
    const length = Buffer.alloc(4)
    length.writeUInt32LE(signed.length)
    const message = Buffer.concat([Buffer.from('CRX3 SignedData\0'), length, signed, zip])
    for (const proof of header.filter((f) => f.number === 2 || f.number === 3)) {
      const parts = fields(proof.value)
      const key = parts.find((f) => f.number === 1)?.value
      const signature = parts.find((f) => f.number === 2)?.value
      if (!key || !signature || !createHash('sha256').update(key).digest().subarray(0, 16).equals(crxId)) continue
      if (verify('sha256', message, { key, format: 'der', type: 'spki' }, signature)) return { zip, publicKey: key.toString('base64') }
    }
  }
  throw new Error('The package signature is not valid for this extension, so it was not added.')
}
