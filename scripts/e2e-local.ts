/**
 * CoolerPact end-to-end test against a local validator + verifier (mock mode).
 *
 *   RPC_URL=http://127.0.0.1:8899 VERIFIER_URL=http://127.0.0.1:8791 tsx scripts/e2e-local.ts
 *
 * Normally started through scripts/e2e-local.sh (pnpm e2e:local), which boots and tears down
 * the validator and the verifier.
 */
import { createRequire } from "node:module";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildAttestationMessage, codeFromSlotHash, bytesToHex } from "../verifier/src/attestation.ts";

// Resolve Solana deps from the anchor workspace (the scripts/ dir has no node_modules of its own).
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const req = createRequire(path.join(root, "anchor", "package.json"));
const anchor = req("@anchor-lang/core");
const web3 = req("@solana/web3.js");
const spl = req("@solana/spl-token");
const { BN, Program, AnchorProvider, Wallet } = anchor;
const {
  Connection, Keypair, PublicKey, Transaction, Ed25519Program, LAMPORTS_PER_SOL,
  SYSVAR_CLOCK_PUBKEY, SYSVAR_SLOT_HASHES_PUBKEY, SYSVAR_INSTRUCTIONS_PUBKEY,
} = web3;

const RPC_URL = process.env.RPC_URL ?? "http://127.0.0.1:8899";
const VERIFIER_URL = process.env.VERIFIER_URL ?? "http://127.0.0.1:8791";
const CHALLENGE_SECS = 4;
const REWARD = 5_000_000; // 5 USDC (6 decimals)
const SPEC = { minRivalShareBps: 2000, incumbentBrands: ["Coca-Cola", "Fanta", "Sprite"] };

const idl = JSON.parse(fs.readFileSync(path.join(root, "app/src/program/idl/coolerpact.json"), "utf8"));
const conn = new Connection(RPC_URL, "confirmed");
const sponsor = Keypair.generate();
const provider = new AnchorProvider(conn, new Wallet(sponsor), { commitment: "confirmed" });
const program = new Program(idl, provider);

let step = 0;
const log = (msg: string) => console.log(`[${String(++step).padStart(2, "0")}] ${msg}`);
const sub = (msg: string) => console.log(`     ${msg}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha = (s: string) => createHash("sha256").update(s).digest();
const le = (n: number | bigint, bytes: number) => {
  const b = Buffer.alloc(bytes);
  if (bytes === 8) b.writeBigUInt64LE(BigInt(n)); else b.writeUInt32LE(Number(n));
  return b;
};
const pda = (seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, program.programId)[0];

async function airdrop(pk: any, sol: number) {
  const sig = await conn.requestAirdrop(pk, sol * LAMPORTS_PER_SOL);
  await conn.confirmTransaction(sig, "confirmed");
}
async function chainTime(): Promise<number> {
  const a = await conn.getAccountInfo(SYSVAR_CLOCK_PUBKEY);
  return Number(a!.data.readBigInt64LE(32));
}
async function expectFail(label: string, p: Promise<unknown>, needle: string) {
  try {
    await p;
  } catch (e: any) {
    const text = [e?.error?.errorCode?.code, e?.message, ...(e?.logs ?? []), ...(e?.transactionLogs ?? []), String(e)].join("\n");
    if (!text.includes(needle)) throw new Error(`${label}: expected "${needle}" but got: ${text.slice(0, 500)}`);
    sub(`expected failure confirmed: ${label} -> ${needle}`);
    return;
  }
  throw new Error(`${label}: expected failure "${needle}" but the transaction succeeded`);
}
async function post(pathname: string, body: unknown) {
  const r = await fetch(VERIFIER_URL + pathname, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${pathname} -> HTTP ${r.status}: ${await r.text()}`);
  return r.json() as Promise<any>;
}
function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

// A tiny valid PNG plus random trailing bytes so every run hashes differently.
const PNG_1x1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const makePhoto = () => Buffer.concat([PNG_1x1, randomBytes(24)]);

async function main() {
  log(`RPC ${RPC_URL}, verifier ${VERIFIER_URL}`);
  const health = await (await fetch(VERIFIER_URL + "/health")).json() as any;
  assert(health.mode === "mock", `verifier must run in mock mode, got ${health.mode}`);
  const vkeys: Record<string, string> = Object.fromEntries(health.verifiers.map((v: any) => [v.role, v.pubkey]));
  sub(`verifier mode=${health.mode} modelA=${vkeys.modelA} modelB=${vkeys.modelB} auditor=${vkeys.auditor}`);
  assert((await conn.getAccountInfo(program.programId))?.executable, `program ${program.programId} not deployed on ${RPC_URL}`);

  const owner = Keypair.generate();
  const owner2 = Keypair.generate();
  await airdrop(sponsor.publicKey, 5);
  await airdrop(owner.publicKey, 1);
  await airdrop(owner2.publicKey, 1);

  // ---- mint + campaign
  const mint = await spl.createMint(conn, sponsor, sponsor.publicKey, null, 6);
  const sponsorAta = (await spl.getOrCreateAssociatedTokenAccount(conn, sponsor, mint, sponsor.publicKey)).address;
  await spl.mintTo(conn, sponsor, mint, sponsorAta, sponsor, 1_000_000_000);
  log(`test USDC mint ${mint.toBase58()} created, 1,000 minted to sponsor`);

  const specHashBytes = sha(JSON.stringify({ v: 1, incumbentBrands: SPEC.incumbentBrands, minRivalShareBps: SPEC.minRivalShareBps }));
  const specHashHex = bytesToHex(specHashBytes);
  const campaignId = new BN(Date.now());
  const campaign = pda([Buffer.from("campaign"), sponsor.publicKey.toBuffer(), campaignId.toArrayLike(Buffer, "le", 8)]);
  const vault = pda([Buffer.from("vault"), campaign.toBuffer()]);
  const now = await chainTime();
  await program.methods
    .createCampaign(
      campaignId, "E2E cooler campaign", Array.from(specHashBytes),
      [new PublicKey(vkeys.modelA), new PublicKey(vkeys.modelB), new PublicKey(vkeys.auditor)],
      2, new BN(REWARD), SPEC.minRivalShareBps, new BN(now - 10), new BN(3600), 24, new BN(CHALLENGE_SECS), new BN(300),
    )
    .accountsPartial({ sponsor: sponsor.publicKey, mint, campaign, vault, tokenProgram: spl.TOKEN_PROGRAM_ID })
    .rpc();
  log(`campaign ${campaign.toBase58()} created (threshold 2-of-3, reward 5 USDC, challenge ${CHALLENGE_SECS}s)`);

  await program.methods.fund(new BN(100_000_000))
    .accountsPartial({ sponsor: sponsor.publicKey, campaign, mint, sponsorToken: sponsorAta, vault, tokenProgram: spl.TOKEN_PROGRAM_ID })
    .rpc();
  log(`vault funded with 100 USDC (vault balance ${(await spl.getAccount(conn, vault)).amount})`);

  const outletPda = (o: any) => pda([Buffer.from("outlet"), campaign.toBuffer(), o.publicKey.toBuffer()]);
  const claimPda = (o: any) => pda([Buffer.from("claim"), outletPda(o).toBuffer(), le(0, 4)]);
  for (const [o, name] of [[owner, "duka-1"], [owner2, "duka-2"]] as const) {
    await program.methods.enrollOutlet(Array.from(sha(`cooler:${name}`)))
      .accountsPartial({ sponsor: sponsor.publicKey, campaign, owner: o.publicKey, outlet: outletPda(o) })
      .rpc();
  }
  log(`enrolled outlets ${owner.publicKey.toBase58().slice(0, 8)}.. and ${owner2.publicKey.toBase58().slice(0, 8)}..`);

  // ---- capture helpers
  async function startCapture(o: any) {
    const claim = claimPda(o);
    await program.methods.startCapture(0)
      .accountsPartial({ owner: o.publicKey, campaign, outlet: outletPda(o), claim, slotHashes: SYSVAR_SLOT_HASHES_PUBKEY })
      .signers([o]).rpc();
    const c = await program.account.claim.fetch(claim);
    return { claim, code: Buffer.from(c.code).toString("ascii"), captureSlot: BigInt(c.captureSlot.toString()) };
  }
  /** Cross-check that the on-chain code equals the shared client derivation from the SlotHashes entry. */
  async function crossCheckCode(code: string, captureSlot: bigint) {
    const info = await conn.getAccountInfo(SYSVAR_SLOT_HASHES_PUBKEY);
    const d = info!.data;
    const n = Number(d.readBigUInt64LE(0));
    for (let i = 0; i < n; i++) {
      const o = 8 + i * 40;
      if (d.readBigUInt64LE(o) === captureSlot) {
        const derived = codeFromSlotHash(d.subarray(o + 8, o + 40));
        assert(derived === code, `client-derived code ${derived} != on-chain code ${code}`);
        return;
      }
    }
    sub("capture slot no longer in SlotHashes window; skipped client code cross-check");
  }
  async function verify(claim: any, code: string, captureSlot: bigint, photo: Buffer) {
    return post("/verify", {
      campaign: campaign.toBase58(), claim: claim.toBase58(), code, captureSlot: captureSlot.toString(),
      specHash: specHashHex, spec: SPEC, photoBase64: photo.toString("base64"), mimeType: "image/png",
    });
  }
  /** Same construction as the frontend: one Ed25519 ix per signature (all instruction indexes = u16::MAX), then submit_attestations. */
  async function submit(o: any, claim: any, photoHash: Buffer, verdicts: any[]) {
    const edIxs = verdicts.map((v) =>
      Ed25519Program.createInstructionWithPublicKey({
        publicKey: new PublicKey(v.pubkey).toBytes(),
        message: Buffer.from(v.message, "base64"),
        signature: Buffer.from(v.signature, "base64"),
      }),
    );
    const photoSeen = pda([Buffer.from("photo"), photoHash]);
    const ix = await program.methods.submitAttestations(Array.from(photoHash))
      .accountsPartial({ owner: o.publicKey, campaign, outlet: outletPda(o), claim, photoSeen, instructions: SYSVAR_INSTRUCTIONS_PUBKEY })
      .instruction();
    const tx = new Transaction().add(...edIxs, ix);
    return provider.sendAndConfirm(tx, [o]);
  }
  const stateOf = async (claim: any) => Object.keys((await program.account.claim.fetch(claim)).state)[0];

  // ---- happy path
  const c1 = await startCapture(owner);
  log(`start_capture: code card "${c1.code}" (slot ${c1.captureSlot}); owner writes it on a card and places it in the cooler`);
  await crossCheckCode(c1.code, c1.captureSlot);
  sub("client-side code derivation matches the on-chain code");

  const photo1 = makePhoto();
  const photoHash1 = createHash("sha256").update(photo1).digest();
  // negative 0: a spoofed spec (empty incumbent list) must not hash to the on-chain spec_hash -> verifier refuses to sign
  const spoof = await fetch(`${VERIFIER_URL}/verify`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ campaign: campaign.toBase58(), claim: c1.claim.toBase58(), code: c1.code, captureSlot: c1.captureSlot.toString(),
      specHash: specHashHex, spec: { ...SPEC, incumbentBrands: [] }, photoBase64: makePhoto().toString("base64"), mimeType: "image/png" }),
  });
  assert(spoof.status === 400, `spoofed spec should be rejected with 400, got ${spoof.status}`);
  sub("verifier refuses a spec whose sha256 differs from specHash (spoofed incumbent list)");

  const r1 = await verify(c1.claim, c1.code, c1.captureSlot, photo1);
  assert(r1.photoHash === photoHash1.toString("hex"), "verifier photo hash differs from local sha256");
  sub(`/verify (mock): ${r1.verdicts.map((v: any) => `${v.role}:${v.pass ? "PASS" : "FAIL"}@${v.rivalShareBps}bps`).join(", ")}`);
  // The message the verifier signed must be byte-identical to what the shared encoder produces.
  for (const v of r1.verdicts) {
    const local = buildAttestationMessage({
      campaign: campaign.toBytes(), claim: c1.claim.toBytes(), photoHash: photoHash1, code: c1.code,
      captureSlot: c1.captureSlot, rivalShareBps: v.rivalShareBps, pass: v.pass,
      specHash: specHashBytes,
    });
    assert(Buffer.from(local).equals(Buffer.from(v.message, "base64")), `${v.role} message differs from local encoder`);
  }
  sub("both 150-byte messages match the local encoder byte for byte");

  // negative 1: a single signature is below the 2-of-3 threshold
  await expectFail("single signature", submit(owner, c1.claim, photoHash1, [r1.verdicts[0]]), "QuorumNotMet");
  assert((await stateOf(c1.claim)) === "captured", "claim should still be Captured after the failed submit");
  log("negative path: submit with ONE signature rejected (QuorumNotMet), claim still Captured");

  const sigSubmit = await submit(owner, c1.claim, photoHash1, r1.verdicts);
  const claim1 = await program.account.claim.fetch(c1.claim);
  assert(Object.keys(claim1.state)[0] === "passed", `expected Passed, got ${Object.keys(claim1.state)[0]}`);
  assert(claim1.approvals === 0b011, `approvals bitmask should be 0b011, got ${claim1.approvals}`);
  log(`submit_attestations (2 Ed25519 sigs + 1 ix): claim Passed, approvals=0b011, rival share ${claim1.rivalShareBps} bps  tx ${sigSubmit.slice(0, 12)}..`);

  // negative 2: same photo for another outlet's claim is blocked globally
  const c2 = await startCapture(owner2);
  log(`second outlet start_capture: code "${c2.code}"`);
  const r2 = await verify(c2.claim, c2.code, c2.captureSlot, photo1); // same bytes => same photo hash
  const audit2 = await post("/audit/sign", {
    campaign: campaign.toBase58(), claim: c2.claim.toBase58(), photoHash: r2.photoHash, code: c2.code,
    captureSlot: c2.captureSlot.toString(), specHash: specHashHex, pass: true, rivalShareBps: 2500,
  });
  await expectFail("reused photo", submit(owner2, c2.claim, photoHash1, [r2.verdicts[0], audit2]), "already in use");
  log("negative path: the same photo submitted for a different claim is rejected (PhotoSeen PDA already in use)");
  assert((await stateOf(c2.claim)) === "captured", "owner2 claim should still be Captured");

  // ---- settle
  const ownerAta = spl.getAssociatedTokenAddressSync(mint, owner.publicKey);
  const settleTx = () =>
    program.methods.settle()
      .accountsPartial({ signer: sponsor.publicKey, campaign, outlet: outletPda(owner), claim: c1.claim, mint, vault, ownerToken: ownerAta, tokenProgram: spl.TOKEN_PROGRAM_ID })
      .preInstructions([spl.createAssociatedTokenAccountIdempotentInstruction(sponsor.publicKey, ownerAta, owner.publicKey, mint)])
      .rpc();
  await expectFail("settle inside challenge window", settleTx(), "ChallengeWindowOpen");
  log(`negative path: settle before the ${CHALLENGE_SECS}s challenge window ends -> ChallengeWindowOpen`);
  const attestedTs = Number(claim1.attestedTs.toString());
  while ((await chainTime()) < attestedTs + CHALLENGE_SECS) await sleep(500);
  sub("challenge window elapsed on chain clock");
  const settleSig = await settleTx();
  const bal = (await spl.getAccount(conn, ownerAta)).amount;
  assert(bal === BigInt(REWARD), `owner balance ${bal} != ${REWARD}`);
  assert((await stateOf(c1.claim)) === "paid", "claim should be Paid");
  const camp = await program.account.campaign.fetch(campaign);
  assert(camp.claimsPaid === 1 && camp.totalPaid.toString() === String(REWARD), "campaign counters wrong");
  const vaultBal = (await spl.getAccount(conn, vault)).amount;
  log(`settle: owner received ${Number(bal) / 1e6} USDC, claim Paid, vault ${Number(vaultBal) / 1e6} USDC, claims_paid=${camp.claimsPaid}  tx ${settleSig.slice(0, 12)}..`);
  await expectFail("settle twice", settleTx(), "InvalidState");
  log("negative path: settling a Paid claim again -> InvalidState");

  console.log("\nE2E PASSED: capture -> 2-of-3 Ed25519 quorum -> challenge window -> payout, plus QuorumNotMet / reused-photo / early-settle rejections.");
}

main().catch((e) => {
  console.error("\nE2E FAILED:", e?.message ?? e);
  if (e?.logs) console.error(e.logs.join("\n"));
  process.exit(1);
});
