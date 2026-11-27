import { useEffect, useState } from 'react'
import { bytesToHex } from '../lib/attestation'
import { lsGetJson, verifyStoreKey } from '../lib/store'
import { fetchVerdicts } from '../lib/verifier'
import type { VerifyResponse } from '../lib/verifier'
import type { ClaimView } from '../lib/model'

/** Signed verdicts for the claim's photo: this browser's copy if any, else the verifier's per-photo store. */
export function useStoredVerdicts(claim: ClaimView): VerifyResponse | null {
  const hex = bytesToHex(claim.photoHash)
  const local = lsGetJson<VerifyResponse>(verifyStoreKey(claim.address.toBase58()))
  const [remote, setRemote] = useState<VerifyResponse | null>(null)
  useEffect(() => {
    let live = true
    if (claim.hasPhoto) void fetchVerdicts(hex).then((r) => live && setRemote(r))
    return () => {
      live = false
    }
  }, [hex, claim.hasPhoto])
  if (local?.photoHash === hex) return local
  return remote?.photoHash === hex ? remote : null
}
