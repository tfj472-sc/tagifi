/**
 * A minimal binary glTF 2.0 (GLB) writer and reader for coloured point clouds: one mesh, one primitive in POINTS mode
 * (mode 0) with POSITION (float VEC3, with min / max as the spec requires) and COLOR_0 (normalized unsigned byte
 * VEC4), the same layout trimesh writes for the Modal service's point clouds. No dependencies.
 */

const GLB_MAGIC = 0x46546c67 // 'glTF'
const CHUNK_JSON = 0x4e4f534a // 'JSON'
const CHUNK_BIN = 0x004e4942 // 'BIN\0'
const FLOAT = 5126
const UNSIGNED_BYTE = 5121
const ARRAY_BUFFER = 34962

const pad4 = (n: number) => (n + 3) & ~3

/** GLB of `positions` (x, y, z per point; y up) and `rgba` (4 bytes per point). */
export function pointCloudGlb(positions: ArrayLike<number>, rgba: ArrayLike<number>, generator = 'TagiFi'): Buffer {
  const n = Math.floor(positions.length / 3)
  if (n < 1 || positions.length !== n * 3 || rgba.length !== n * 4) throw new Error('pointCloudGlb: need 3 floats and 4 bytes per point')
  const posBytes = n * 12
  const colBytes = n * 4
  const bin = Buffer.alloc(pad4(posBytes + colBytes))
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < n * 3; i++) {
    const v = Math.fround(positions[i])
    if (!Number.isFinite(v)) throw new Error('pointCloudGlb: positions must be finite')
    bin.writeFloatLE(v, i * 4)
    const a = i % 3
    if (v < min[a]) min[a] = v
    if (v > max[a]) max[a] = v
  }
  for (let i = 0; i < n * 4; i++) bin[posBytes + i] = rgba[i] & 0xff
  const gltf = {
    asset: { version: '2.0', generator },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'scan' }],
    meshes: [{ name: 'points', primitives: [{ attributes: { POSITION: 0, COLOR_0: 1 }, mode: 0 }] }],
    accessors: [
      { bufferView: 0, componentType: FLOAT, count: n, type: 'VEC3', min, max },
      { bufferView: 1, componentType: UNSIGNED_BYTE, normalized: true, count: n, type: 'VEC4' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes, target: ARRAY_BUFFER },
      { buffer: 0, byteOffset: posBytes, byteLength: colBytes, target: ARRAY_BUFFER },
    ],
    buffers: [{ byteLength: posBytes + colBytes }],
  }
  const jsonRaw = Buffer.from(JSON.stringify(gltf), 'utf8')
  const json = Buffer.alloc(pad4(jsonRaw.length), 0x20) // JSON chunk padding is spaces
  jsonRaw.copy(json)
  const total = 12 + 8 + json.length + 8 + bin.length
  const out = Buffer.alloc(total)
  out.writeUInt32LE(GLB_MAGIC, 0)
  out.writeUInt32LE(2, 4)
  out.writeUInt32LE(total, 8)
  out.writeUInt32LE(json.length, 12)
  out.writeUInt32LE(CHUNK_JSON, 16)
  json.copy(out, 20)
  const binAt = 20 + json.length
  out.writeUInt32LE(bin.length, binAt)
  out.writeUInt32LE(CHUNK_BIN, binAt + 4)
  bin.copy(out, binAt + 8)
  return out
}

/** Whether `b` starts like a GLB 2.0 file whose declared length is exactly its size (cheap; no JSON parsing). */
export function isGlb(b: Uint8Array): boolean {
  if (b.length < 20) return false
  const v = Buffer.from(b.buffer, b.byteOffset, b.byteLength)
  return v.readUInt32LE(0) === GLB_MAGIC && v.readUInt32LE(4) === 2 && v.readUInt32LE(8) === b.length && v.readUInt32LE(16) === CHUNK_JSON
}

/** The JSON and BIN chunks of a GLB. Throws on anything malformed. */
export function readGlb(b: Uint8Array): { json: Record<string, unknown>; bin: Buffer | null } {
  if (!isGlb(b)) throw new Error('not a GLB 2.0 file')
  const v = Buffer.from(b.buffer, b.byteOffset, b.byteLength)
  const jsonLen = v.readUInt32LE(12)
  if (jsonLen % 4 || 20 + jsonLen > v.length) throw new Error('bad JSON chunk')
  const json = JSON.parse(v.subarray(20, 20 + jsonLen).toString('utf8')) as Record<string, unknown>
  const at = 20 + jsonLen
  if (at === v.length) return { json, bin: null }
  if (at + 8 > v.length) throw new Error('truncated chunk header')
  const binLen = v.readUInt32LE(at)
  if (v.readUInt32LE(at + 4) !== CHUNK_BIN || at + 8 + binLen > v.length) throw new Error('bad BIN chunk')
  return { json, bin: v.subarray(at + 8, at + 8 + binLen) }
}
