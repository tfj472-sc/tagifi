import idl from '../program/idl/coolerpact.json'

const BY_CODE = new Map<number, string>((idl.errors as { code: number; name: string }[]).map((e) => [e.code, e.name]))

export const ERROR_TEXT: Record<string, string> = {
  InvalidThreshold: 'The approval threshold must be between 1 and 3.',
  DuplicateVerifierConfig: 'The three verifier keys must all be different.',
  InvalidParams: 'Some campaign settings are invalid (check name length, period, number of periods).',
  WrongPeriod: 'That is not the current period. Refresh and try again.',
  CampaignNotStarted: 'This campaign has not started yet.',
  CampaignEnded: 'This campaign has already ended.',
  CampaignActive: 'The campaign is still running. Leftover funds can be withdrawn only after it ends.',
  InvalidState: 'This claim is not in the right state for that action.',
  CaptureExpired: 'The code expired before the photo was submitted. Start a new capture and take a fresh photo.',
  BadEd25519Instruction: 'A signature instruction was malformed (it must carry its own data in the same instruction).',
  BadAttestation: 'A signature does not match this claim, code, photo or spec. Re-run verification for the current code.',
  UnknownVerifier: 'A signature came from a key that is not one of this campaign\'s verifiers.',
  DuplicateVerifier: 'The same verifier signed twice. Each verifier can sign only once.',
  QuorumNotMet: 'Not enough different verifiers signed. Add another signature (for example the auditor) and submit again.',
  ChallengeWindowOpen: 'The challenge window is still open. The sponsor can still dispute; try again after the countdown.',
  ChallengeWindowClosed: 'The challenge window has closed, so this claim can no longer be disputed.',
  Unauthorized: 'This wallet is not allowed to do that.',
  InsufficientFunds: 'The campaign vault does not have enough funds for this payout. The sponsor needs to top it up.',
  SlotHashesUnavailable: 'The cluster could not provide a fresh code right now. Try again in a moment.',
  PhotoReused: 'This exact photo was already used for another claim. Take a new photo.',
}

export class TxError extends Error {
  logs: string[]
  codeName?: string
  constructor(message: string, logs: string[] = [], codeName?: string) {
    super(message)
    this.name = 'TxError'
    this.logs = logs
    this.codeName = codeName
  }
}

/** Find a program error name in a simulation err object / logs / message text. */
export function detectErrorName(err: unknown, logs: string[] = [], message = ''): string | undefined {
  const text = [message, ...logs].join('\n')
  const named = /Error Code: (\w+)/.exec(text)
  if (named && ERROR_TEXT[named[1]]) return named[1]
  const hex = /custom program error: 0x([0-9a-fA-F]+)/.exec(text)
  if (hex) {
    const n = BY_CODE.get(parseInt(hex[1], 16))
    if (n) return n
  }
  const json = JSON.stringify(err ?? '')
  const custom = /"Custom":(\d+)/.exec(json)
  if (custom) {
    const n = BY_CODE.get(Number(custom[1]))
    if (n) return n
  }
  for (const name of BY_CODE.values()) if (new RegExp(`\\b${name}\\b`).test(text)) return name
  if (/already in use/i.test(text)) return 'PhotoReused'
  return undefined
}

export function friendlyError(e: unknown): string {
  if (e instanceof TxError && e.codeName) return `${e.codeName}: ${ERROR_TEXT[e.codeName]}`
  const msg = e instanceof Error ? e.message : String(e)
  const logs = e instanceof TxError ? e.logs : (e as { logs?: string[] })?.logs ?? []
  if (/reject|denied|declined|cancel/i.test(msg) && /user|request|transaction|sign/i.test(msg)) return 'Signature request was declined in the wallet.'
  const name = detectErrorName(undefined, logs, msg)
  if (name) return `${name}: ${ERROR_TEXT[name]}`
  if (/Failed to fetch|NetworkError|ECONNREFUSED/i.test(msg)) return 'Could not reach the server. Is it running?'
  if (/0x1\b|insufficient (lamports|funds)/i.test(msg)) return 'Not enough balance for this transaction (SOL for fees or USDC for the amount).'
  return msg.length > 300 ? `${msg.slice(0, 300)}…` : msg
}
