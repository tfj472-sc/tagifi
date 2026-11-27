import { VERIFIER_URL } from './explorer'

export interface VerifierInfo {
  role: 'modelA' | 'modelB' | 'auditor'
  pubkey: string
  model: string
}
export interface Health {
  mode: string
  auditorDemo?: boolean
  verifiers: VerifierInfo[]
}
export interface DeckCount {
  index: number
  incumbent: number
  rival: number
  unknown: number
}
export interface VerdictDetail {
  codeRead?: string
  codeMatches?: boolean
  totalFacings?: number
  rivalFacings?: number
  rivalShareBps?: number
  decks?: DeckCount[]
  confidence?: number
  notes?: string
}
export interface SignedVerdict {
  role: 'modelA' | 'modelB' | 'auditor'
  pubkey: string
  model: string
  pass: boolean
  rivalShareBps: number
  codeRead: string
  detail: VerdictDetail
  message: string // base64
  signature: string // base64
}
export interface VerifyResponse {
  photoHash: string
  verdicts: SignedVerdict[]
}
export interface Spec {
  minRivalShareBps: number
  incumbentBrands: string[]
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${VERIFIER_URL}${path}`, init)
  } catch {
    throw new Error(`Could not reach the verifier at ${VERIFIER_URL}. Is it running?`)
  }
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `Verifier error ${res.status}`)
  return body as T
}

const post = <T>(path: string, body: unknown) =>
  call<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

export const getHealth = () => call<Health>('/health')

export const verifyPhoto = (b: {
  campaign: string
  claim: string
  code: string
  captureSlot: number
  specHash: string
  spec: Spec
  photoBase64: string
  mimeType: string
}) => post<VerifyResponse>('/verify', b)

export const auditSign = (b: {
  campaign: string
  claim: string
  photoHash: string
  code: string
  captureSlot: number
  specHash: string
  pass: boolean
  rivalShareBps: number
}) => post<SignedVerdict>('/audit/sign', b)

/** Publish the spec JSON by hash so dukas on other devices can fetch it (they re-check sha256 against the chain). */
export const registerSpec = (spec: Spec) => post<{ specHash: string }>('/spec', { spec })
export async function fetchSpecText(hashHex: string): Promise<string | null> {
  try {
    const res = await fetch(`${VERIFIER_URL}/spec/${hashHex}`)
    return res.ok ? await res.text() : null
  } catch {
    return null
  }
}
export async function fetchVerdicts(photoHashHex: string): Promise<VerifyResponse | null> {
  try {
    const res = await fetch(`${VERIFIER_URL}/verdicts/${photoHashHex}`)
    return res.ok ? ((await res.json()) as VerifyResponse) : null
  } catch {
    return null
  }
}

export const photoUrl = (hashHex: string) => `${VERIFIER_URL}/photos/${hashHex}`

/** Canonical spec JSON: its sha256 is the on-chain spec_hash. */
export function specJson(spec: Spec): string {
  return JSON.stringify({ v: 1, incumbentBrands: spec.incumbentBrands, minRivalShareBps: spec.minRivalShareBps })
}
