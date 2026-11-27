import { z } from "zod";

export const DeckSchema = z.object({
  index: z.number().int().describe("Deck number counted from the top, starting at 0"),
  incumbent: z.number().int().describe("Facings of incumbent brands on this deck"),
  rival: z.number().int().describe("Facings of non-incumbent (rival) brands on this deck"),
  unknown: z.number().int().describe("Facings that cannot be classified"),
});

export const VerdictSchema = z.object({
  codeRead: z.string().describe("The 5-character handwritten code read from the card, uppercase, or empty string if none visible"),
  totalFacings: z.number().int(),
  rivalFacings: z.number().int(),
  decks: z.array(DeckSchema),
  confidence: z.number().describe("0 to 1 overall confidence in this assessment"),
  notes: z.string(),
});
export type RawVerdict = z.infer<typeof VerdictSchema>;

export interface Spec {
  minRivalShareBps: number;
  incumbentBrands: string[];
}

export interface VerdictDetail {
  codeRead: string;
  codeMatches: boolean;
  totalFacings: number;
  rivalFacings: number;
  rivalShareBps: number;
  decks: { index: number; incumbent: number; rival: number; unknown: number }[];
  confidence: number;
  notes: string;
}

export interface VisionInput {
  photo: Buffer;
  mimeType: string;
  spec: Spec;
  code: string; // used only by the server for comparison, never sent to a model
}

export interface MockHint {
  rivalShareBps?: number;
  codeRead?: string;
  confidence?: number;
}

export type VisionRole = "modelA" | "modelB";

export function finalizeVerdict(raw: RawVerdict, expectedCode: string): VerdictDetail {
  const total = Math.max(0, raw.totalFacings);
  const rival = Math.min(Math.max(0, raw.rivalFacings), total);
  const rivalShareBps = total > 0 ? Math.round((rival * 10000) / total) : 0;
  const codeRead = raw.codeRead.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  return {
    codeRead,
    codeMatches: codeRead === expectedCode,
    totalFacings: total,
    rivalFacings: rival,
    rivalShareBps,
    decks: raw.decks,
    confidence: Math.min(1, Math.max(0, raw.confidence)),
    notes: raw.notes,
  };
}
