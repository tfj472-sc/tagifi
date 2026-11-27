import express from "express";
import fs from "node:fs";
import path from "node:path";
import { PublicKey } from "@solana/web3.js";
import { z } from "zod";
import { buildAttestationMessage, bytesToHex, hexToBytes, sha256 } from "./attestation.ts";
import { ROOT, loadKeys, sign } from "./keys.ts";
import type { Role, RoleKey } from "./keys.ts";
import { claudeVerdict, modelFor } from "./vision/claude.ts";
import { mockVerdict } from "./vision/mock.ts";
import { normHex, specHashHex, specJson } from "./spec.ts";
import type { VerdictDetail, VisionRole } from "./vision/types.ts";

const MODE: "claude" | "mock" =
  process.env.VERIFIER_MODE === "mock" ? "mock" : process.env.VERIFIER_MODE === "claude" || process.env.ANTHROPIC_API_KEY ? "claude" : "mock";
const PORT = Number(process.env.VERIFIER_PORT || 8791);
const MIN_CONFIDENCE = 0.6;
const PHOTO_DIR = path.join(ROOT, "data", "photos");
const SPEC_DIR = path.join(ROOT, "data", "specs");
const VERDICT_DIR = path.join(ROOT, "data", "verdicts");
for (const d of [PHOTO_DIR, SPEC_DIR, VERDICT_DIR]) fs.mkdirSync(d, { recursive: true });
/** The auditor key is a demo shortcut: /audit/sign is off unless AUDITOR_DEMO=1. */
const AUDITOR_DEMO = process.env.AUDITOR_DEMO === "1";

const keys = loadKeys();
const modelName = (role: Role) => (role === "auditor" ? "human-auditor (demo key)" : MODE === "mock" ? `mock-${role}` : modelFor(role));

const app = express();
const origins = (process.env.CORS_ORIGINS || "http://localhost:5173,http://localhost:5199,http://127.0.0.1:5173,http://127.0.0.1:5199")
  .split(",").map((s) => s.trim());
app.use((req, res, next) => {
  const o = req.headers.origin;
  if (o && (origins.includes("*") || origins.includes(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o))) {
    res.setHeader("Access-Control-Allow-Origin", o);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return void res.sendStatus(204);
  next();
});
app.use(express.json({ limit: "25mb" }));

const pk32 = (name: string, b58: string) => {
  const b = new PublicKey(b58).toBytes();
  if (b.length !== 32) throw new Error(`${name} invalid`);
  return b;
};
const hex32 = z.string().regex(/^(0x)?[0-9a-fA-F]{64}$/, "expected 32-byte hex");
const codeSchema = z.string().regex(/^[2-9A-HJ-NP-Z]{5}$/, "invalid code");

const VerifyBody = z.object({
  campaign: z.string(),
  claim: z.string(),
  code: codeSchema,
  captureSlot: z.union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)]),
  specHash: hex32,
  spec: z.object({ minRivalShareBps: z.number().int().min(0).max(10000), incumbentBrands: z.array(z.string()) }),
  photoBase64: z.string().min(1),
  mimeType: z.string().default("image/jpeg"),
  mock: z.object({ rivalShareBps: z.number().optional(), codeRead: z.string().optional(), confidence: z.number().optional() }).optional(),
});

const AuditBody = z.object({
  campaign: z.string(),
  claim: z.string(),
  photoHash: hex32,
  code: codeSchema,
  captureSlot: z.union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)]),
  specHash: hex32,
  pass: z.boolean(),
  rivalShareBps: z.number().int().min(0).max(10000),
});

interface Common {
  campaign: string; claim: string; code: string; captureSlot: number | string; specHash: string;
}

function signedVerdict(rk: RoleKey, c: Common, photoHash: Uint8Array, pass: boolean, rivalShareBps: number, codeRead: string, detail: unknown) {
  const message = buildAttestationMessage({
    campaign: pk32("campaign", c.campaign),
    claim: pk32("claim", c.claim),
    photoHash,
    code: c.code,
    captureSlot: BigInt(c.captureSlot),
    rivalShareBps,
    pass,
    specHash: hexToBytes(c.specHash),
  });
  const signature = sign(rk, message);
  return {
    role: rk.role,
    pubkey: rk.pubkey,
    model: modelName(rk.role),
    pass,
    rivalShareBps,
    codeRead,
    detail,
    message: Buffer.from(message).toString("base64"),
    signature: Buffer.from(signature).toString("base64"),
  };
}

app.get("/health", (_req, res) => {
  res.json({
    mode: MODE,
    auditorDemo: AUDITOR_DEMO,
    verifiers: (["modelA", "modelB", "auditor"] as Role[]).map((r) => ({ role: r, pubkey: keys[r].pubkey, model: modelName(r) })),
  });
});

app.post("/verify", async (req, res) => {
  const p = VerifyBody.safeParse(req.body);
  if (!p.success) return void res.status(400).json({ error: "bad request", issues: p.error.issues });
  const b = p.data;
  // The spec the models are prompted with must be the one bound on-chain via spec_hash.
  if (specHashHex(b.spec) !== normHex(b.specHash)) {
    return void res.status(400).json({ error: "spec does not match specHash (sha256 of the canonical spec JSON)" });
  }
  try {
    const photo = Buffer.from(b.photoBase64, "base64");
    if (photo.length === 0) return void res.status(400).json({ error: "empty photo" });
    const photoHash = sha256(photo);
    const hex = bytesToHex(photoHash);
    const ext = b.mimeType === "image/png" ? "png" : b.mimeType === "image/webp" ? "webp" : b.mimeType === "image/gif" ? "gif" : "jpg";
    fs.writeFileSync(path.join(PHOTO_DIR, `${hex}.${ext}`), photo);

    // One verdict per (claim, photo): re-running /verify cannot re-roll a model that said fail.
    const cacheFile = path.join(VERDICT_DIR, `${b.claim}_${hex}.json`);
    if (MODE === "claude" && fs.existsSync(cacheFile)) {
      return void res.json({ ...JSON.parse(fs.readFileSync(cacheFile, "utf8")), cached: true });
    }

    const input = { photo, mimeType: b.mimeType, spec: b.spec, code: b.code };
    const run = async (role: VisionRole): Promise<VerdictDetail> => {
      if (MODE === "mock") return mockVerdict(input, b.mock);
      return await claudeVerdict(role, input);
    };
    let a: VerdictDetail, bb: VerdictDetail;
    try {
      [a, bb] = await Promise.all([run("modelA"), run("modelB")]);
    } catch (e) {
      // Outage / rate limit / bad key: sign nothing, so a hiccup never becomes an on-chain FAIL.
      console.error("vision call failed:", e instanceof Error ? e.message : e);
      return void res.status(502).json({ error: `Vision model unavailable: ${e instanceof Error ? e.message : "unknown error"}. Nothing was signed; try again.` });
    }
    const verdicts = ([["modelA", a], ["modelB", bb]] as [VisionRole, VerdictDetail][]).map(([role, d]) => {
      const pass = d.codeMatches && d.confidence >= MIN_CONFIDENCE && d.rivalShareBps >= b.spec.minRivalShareBps;
      return signedVerdict(keys[role], b, photoHash, pass, d.rivalShareBps, d.codeRead, d);
    });
    const out = { photoHash: hex, verdicts };
    fs.writeFileSync(cacheFile, JSON.stringify(out));
    res.json(out);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e instanceof Error ? e.message : "internal error" });
  }
});

app.post("/audit/sign", (req, res) => {
  if (!AUDITOR_DEMO) {
    return void res.status(403).json({ error: "Demo auditor signing is disabled (start the verifier with AUDITOR_DEMO=1, or sign with the auditor wallet)." });
  }
  const p = AuditBody.safeParse(req.body);
  if (!p.success) return void res.status(400).json({ error: "bad request", issues: p.error.issues });
  const b = p.data;
  try {
    const v = signedVerdict(keys.auditor, b, hexToBytes(b.photoHash), b.pass, b.rivalShareBps, b.code, { notes: "signed by demo auditor key" });
    res.json(v);
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "bad request" });
  }
});

// Spec registry: the brand publishes the spec JSON; anyone can fetch it by hash and re-check sha256.
app.post("/spec", (req, res) => {
  const p = z.object({ spec: z.object({ minRivalShareBps: z.number().int().min(0).max(10000), incumbentBrands: z.array(z.string()) }) }).safeParse(req.body);
  if (!p.success) return void res.status(400).json({ error: "bad request", issues: p.error.issues });
  const h = specHashHex(p.data.spec);
  fs.writeFileSync(path.join(SPEC_DIR, `${h}.json`), specJson(p.data.spec));
  res.json({ specHash: h });
});
app.get("/spec/:hash", (req, res) => {
  const h = String(req.params.hash);
  if (!/^[0-9a-f]{64}$/.test(h)) return void res.status(400).json({ error: "bad hash" });
  const f = path.join(SPEC_DIR, `${h}.json`);
  if (!fs.existsSync(f)) return void res.status(404).json({ error: "not found" });
  res.type("application/json").send(fs.readFileSync(f, "utf8"));
});

// Signed verdicts stored per photo, so other devices (auditor) can see them.
app.get("/verdicts/:hash", (req, res) => {
  const h = String(req.params.hash);
  if (!/^[0-9a-f]{64}$/.test(h)) return void res.status(400).json({ error: "bad hash" });
  const f = fs.readdirSync(VERDICT_DIR).find((n) => n.endsWith(`_${h}.json`));
  if (!f) return void res.status(404).json({ error: "not found" });
  res.type("application/json").send(fs.readFileSync(path.join(VERDICT_DIR, f), "utf8"));
});

app.get("/photos/:hash", (req, res) => {
  const h = String(req.params.hash).replace(/\.[a-z]+$/, "");
  if (!/^[0-9a-f]{64}$/.test(h)) return void res.status(400).json({ error: "bad hash" });
  const f = fs.readdirSync(PHOTO_DIR).find((n) => n.startsWith(h + "."));
  if (!f) return void res.status(404).json({ error: "not found" });
  res.sendFile(path.join(PHOTO_DIR, f));
});

app.listen(PORT, () => console.log(`verifier listening on :${PORT} mode=${MODE}`));
