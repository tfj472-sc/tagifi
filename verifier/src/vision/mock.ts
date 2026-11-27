import type { MockHint, VerdictDetail, VisionInput } from "./types.ts";

export function mockVerdict(input: VisionInput, hint?: MockHint): VerdictDetail {
  const bps = Math.min(10000, Math.max(0, hint?.rivalShareBps ?? 2500));
  const codeRead = (hint?.codeRead ?? input.code).toUpperCase();
  const total = 40;
  const rival = Math.round((total * bps) / 10000);
  const rivalShareBps = Math.round((rival * 10000) / total);
  const lower = Math.floor(rival / 2);
  return {
    codeRead,
    codeMatches: codeRead === input.code,
    totalFacings: total,
    rivalFacings: rival,
    rivalShareBps,
    decks: [
      { index: 0, incumbent: 12, rival: rival - lower, unknown: 0 },
      { index: 1, incumbent: total - rival - 12, rival: lower, unknown: 0 },
    ],
    confidence: hint?.confidence ?? 0.9,
    notes: "mock verdict",
  };
}
