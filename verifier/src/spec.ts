import { bytesToHex, sha256 } from "./attestation.ts";
import type { Spec } from "./vision/types.ts";

/** Canonical spec JSON. Its sha256 is the on-chain spec_hash (must match app/src/lib/verifier.ts specJson). */
export function specJson(spec: Spec): string {
  return JSON.stringify({ v: 1, incumbentBrands: spec.incumbentBrands, minRivalShareBps: spec.minRivalShareBps });
}

export function specHashHex(spec: Spec): string {
  return bytesToHex(sha256(new TextEncoder().encode(specJson(spec))));
}

export const normHex = (h: string) => h.replace(/^0x/, "").toLowerCase();
