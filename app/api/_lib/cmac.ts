import { createCipheriv, createDecipheriv } from 'node:crypto'

/** AES-128 single-block ECB encrypt. */
export function aesEcbEncrypt(key: Uint8Array, block: Uint8Array): Buffer {
  const c = createCipheriv('aes-128-ecb', key, null)
  c.setAutoPadding(false)
  return Buffer.concat([c.update(block), c.final()])
}

/** AES-128-CBC with zero IV, no padding (PICCData). */
export function aesCbcZeroIv(mode: 'enc' | 'dec', key: Uint8Array, data: Uint8Array): Buffer {
  const iv = Buffer.alloc(16)
  const c = mode === 'enc' ? createCipheriv('aes-128-cbc', key, iv) : createDecipheriv('aes-128-cbc', key, iv)
  c.setAutoPadding(false)
  return Buffer.concat([c.update(data), c.final()])
}

function shiftLeft1(b: Uint8Array): Buffer {
  const out = Buffer.alloc(16)
  let carry = 0
  for (let i = 15; i >= 0; i--) {
    out[i] = ((b[i] << 1) | carry) & 0xff
    carry = (b[i] & 0x80) >> 7
  }
  return out
}

function subkeys(key: Uint8Array): { k1: Buffer; k2: Buffer } {
  const l = aesEcbEncrypt(key, Buffer.alloc(16))
  const k1 = shiftLeft1(l)
  if (l[0] & 0x80) k1[15] ^= 0x87
  const k2 = shiftLeft1(k1)
  if (k1[0] & 0x80) k2[15] ^= 0x87
  return { k1, k2 }
}

/** AES-CMAC (RFC 4493), 16-byte tag. */
export function aesCmac(key: Uint8Array, msg: Uint8Array): Buffer {
  const { k1, k2 } = subkeys(key)
  const n = Math.max(1, Math.ceil(msg.length / 16))
  const complete = msg.length > 0 && msg.length % 16 === 0
  const last = Buffer.alloc(16)
  const start = (n - 1) * 16
  if (complete) {
    for (let i = 0; i < 16; i++) last[i] = msg[start + i] ^ k1[i]
  } else {
    const rem = msg.length - start
    for (let i = 0; i < rem; i++) last[i] = msg[start + i]
    last[rem] = 0x80
    for (let i = 0; i < 16; i++) last[i] ^= k2[i]
  }
  let x: Buffer = Buffer.alloc(16)
  for (let b = 0; b < n - 1; b++) {
    const y = Buffer.alloc(16)
    for (let i = 0; i < 16; i++) y[i] = x[i] ^ msg[b * 16 + i]
    x = aesEcbEncrypt(key, y)
  }
  const y = Buffer.alloc(16)
  for (let i = 0; i < 16; i++) y[i] = x[i] ^ last[i]
  return aesEcbEncrypt(key, y)
}
