import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { buildPrompt } from "./prompts.ts";
import { VerdictSchema, finalizeVerdict } from "./types.ts";
import type { VerdictDetail, VisionInput, VisionRole } from "./types.ts";

let client: Anthropic | null = null;
function getClient() {
  return (client ??= new Anthropic()); // reads ANTHROPIC_API_KEY from env
}

type ImageMime = "image/jpeg" | "image/png" | "image/gif" | "image/webp";
const MIMES: ImageMime[] = ["image/jpeg", "image/png", "image/gif", "image/webp"];

export function modelFor(role: VisionRole): string {
  return (role === "modelA" ? process.env.MODEL_A : process.env.MODEL_B) || "claude-opus-5-5";
}

const unverifiable = (notes: string): VerdictDetail => ({
  codeRead: "",
  codeMatches: false,
  totalFacings: 0,
  rivalFacings: 0,
  rivalShareBps: 0,
  decks: [],
  confidence: 0,
  notes,
});

export async function claudeVerdict(role: VisionRole, input: VisionInput): Promise<VerdictDetail> {
  const mt = (MIMES as string[]).includes(input.mimeType) ? (input.mimeType as ImageMime) : "image/jpeg";
  const model = modelFor(role);
  const params = {
    model,
    max_tokens: 16000,
    output_config: { effort: "medium" as const, format: zodOutputFormat(VerdictSchema) },
    messages: [
      {
        role: "user" as const,
        content: [
          { type: "image" as const, source: { type: "base64" as const, media_type: mt, data: input.photo.toString("base64") } },
          { type: "text" as const, text: buildPrompt(role, input.spec) },
        ],
      },
    ],
  };

  // Prefer the beta server-side fallback; if the API rejects the beta, use the plain call.
  let response: { stop_reason: string | null; parsed_output: unknown };
  try {
    response = await getClient().beta.messages.parse({
      ...params,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
  } catch (e) {
    if (e instanceof Anthropic.APIError && e.status === 400) {
      console.warn(`[${role}] beta fallback request rejected (400: ${e.message}); retrying with plain messages.parse`);
      response = await getClient().messages.parse(params);
    } else {
      throw e;
    }
  }

  if (response.stop_reason === "refusal") return unverifiable("model refused to assess this image");
  const parsed = VerdictSchema.safeParse(response.parsed_output);
  if (!parsed.success) return unverifiable("model returned no parseable output");
  return finalizeVerdict(parsed.data, input.code);
}
