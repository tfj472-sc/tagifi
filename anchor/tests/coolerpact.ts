import * as anchor from "@anchor-lang/core";
import { Program, BN } from "@anchor-lang/core";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_SLOT_HASHES_PUBKEY,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  TransactionInstruction,
  LAMPORTS_PER_SOL,
  Transaction,
} from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  createMint,
  getOrCreateAssociatedTokenAccount,
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
  mintTo,
  getAccount,
} from "@solana/spl-token";
import nacl from "tweetnacl";
import { createHash } from "node:crypto";
import { assert } from "chai";

const ED25519_PROGRAM_ID = new PublicKey(
  "Ed25519SigVerify111111111111111111111111111",
);
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const U16_MAX = 0xffff;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function u64le(n: number | bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
}
function u32le(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
}

/** Same derivation as the program: first 4 bytes of the hash, 5 bits per char. */
function codeFromHash(hash: Uint8Array): string {
  const v = Buffer.from(hash).readUInt32BE(0);
  let s = "";
  for (let i = 0; i < 5; i++) s += ALPHABET[(v >>> (27 - 5 * i)) & 31];
  return s;
}

function buildMessage(f: {
  campaign: PublicKey;
  claim: PublicKey;
  photoHash: Uint8Array;
  code: Uint8Array | number[];
  captureSlot: number | bigint;
  rivalShareBps: number;
  pass: boolean;
  specHash: Uint8Array | number[];
}): Buffer {
  const m = Buffer.concat([
    Buffer.from("CPACT1"),
    f.campaign.toBuffer(),
    f.claim.toBuffer(),
    Buffer.from(f.photoHash),
    Buffer.from(f.code),
    u64le(f.captureSlot),
    Buffer.from([f.rivalShareBps & 0xff, f.rivalShareBps >> 8]),
    Buffer.from([f.pass ? 1 : 0]),
    Buffer.from(f.specHash),
  ]);
  assert.equal(m.length, 150);
  return m;
}

function ed25519Ix(
  kp: Keypair,
  message: Buffer,
  ixIndex = U16_MAX,
): TransactionInstruction {
  const sig = Buffer.from(nacl.sign.detached(message, kp.secretKey));
  const header = Buffer.alloc(16);
  header.writeUInt8(1, 0);
  const pkOff = 16;
  const sigOff = 48;
  const msgOff = 112;
  header.writeUInt16LE(sigOff, 2);
  header.writeUInt16LE(ixIndex, 4);
  header.writeUInt16LE(pkOff, 6);
  header.writeUInt16LE(ixIndex, 8);
  header.writeUInt16LE(msgOff, 10);
  header.writeUInt16LE(message.length, 12);
  header.writeUInt16LE(ixIndex, 14);
  return new TransactionInstruction({
    programId: ED25519_PROGRAM_ID,
    keys: [],
    data: Buffer.concat([header, kp.publicKey.toBuffer(), sig, message]),
  });
}

const sha = (s: string) => createHash("sha256").update(s).digest();

describe("coolerpact", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const conn = provider.connection;
  const program: any = anchor.workspace.coolerpact as Program<any>;
  const sponsor = (provider.wallet as anchor.Wallet).payer;

  const modelA = Keypair.generate();
  const modelB = Keypair.generate();
  const auditor = Keypair.generate();
  const verifiers = [modelA.publicKey, modelB.publicKey, auditor.publicKey];
  const specHash = Array.from(sha("spec-v1"));

  let mint: PublicKey;
  let sponsorAta: PublicKey;
  let campaign: PublicKey;
  let vault: PublicKey;
  const CHALLENGE = 6;
  const REWARD = 5_000_000; // 5 USDC
  const campaignId = new BN(Date.now());

  const outlets: Record<string, Keypair> = {};

  const pda = (seeds: Buffer[]) =>
    PublicKey.findProgramAddressSync(seeds, program.programId)[0];
  const campaignPda = (id: BN, s = sponsor.publicKey) =>
    pda([
      Buffer.from("campaign"),
      s.toBuffer(),
      id.toArrayLike(Buffer, "le", 8),
    ]);
  const vaultPda = (c: PublicKey) => pda([Buffer.from("vault"), c.toBuffer()]);
  const outletPda = (c: PublicKey, o: PublicKey) =>
    pda([Buffer.from("outlet"), c.toBuffer(), o.toBuffer()]);
  const claimPda = (outlet: PublicKey, period: number) =>
    pda([Buffer.from("claim"), outlet.toBuffer(), u32le(period)]);
  const photoPda = (h: Buffer) => pda([Buffer.from("photo"), h]);

  async function clockTs(): Promise<number> {
    const a = await conn.getAccountInfo(SYSVAR_CLOCK_PUBKEY);
    return Number(a!.data.readBigInt64LE(32));
  }

  async function airdrop(pk: PublicKey, sol = 1) {
    const sig = await conn.requestAirdrop(pk, sol * LAMPORTS_PER_SOL);
    await conn.confirmTransaction(sig, "confirmed");
  }

  async function newOutlet(name: string, camp = campaign): Promise<Keypair> {
    const kp = Keypair.generate();
    await airdrop(kp.publicKey);
    await program.methods
      .enrollOutlet(Array.from(sha(`cooler-${name}`)))
      .accountsPartial({
        sponsor: sponsor.publicKey,
        campaign: camp,
        owner: kp.publicKey,
        outlet: outletPda(camp, kp.publicKey),
      })
      .rpc();
    outlets[name] = kp;
    return kp;
  }

  async function startCapture(owner: Keypair, camp = campaign, period = 0) {
    const outlet = outletPda(camp, owner.publicKey);
    const claim = claimPda(outlet, period);
    const sig = await program.methods
      .startCapture(period)
      .accountsPartial({
        owner: owner.publicKey,
        campaign: camp,
        outlet,
        claim,
        slotHashes: SYSVAR_SLOT_HASHES_PUBKEY,
      })
      .signers([owner])
      .rpc();
    return { outlet, claim, sig };
  }

  type Verdict = { kp: Keypair; pass: boolean; share?: number };

  async function submit(
    owner: Keypair,
    photo: Buffer,
    verdicts: Verdict[],
    opts: {
      camp?: PublicKey;
      period?: number;
      claimInMsg?: PublicKey;
      ixIndex?: number;
    } = {},
  ) {
    const camp = opts.camp ?? campaign;
    const outlet = outletPda(camp, owner.publicKey);
    const claim = claimPda(outlet, opts.period ?? 0);
    const c = await program.account.claim.fetch(claim);
    const sh = (await program.account.campaign.fetch(camp)).specHash;
    const ixs = verdicts.map((v) =>
      ed25519Ix(
        v.kp,
        buildMessage({
          campaign: camp,
          claim: opts.claimInMsg ?? claim,
          photoHash: photo,
          code: c.code,
          captureSlot: BigInt(c.captureSlot.toString()),
          rivalShareBps: v.share ?? 2500,
          pass: v.pass,
          specHash: sh,
        }),
        opts.ixIndex,
      ),
    );
    return program.methods
      .submitAttestations(Array.from(photo))
      .accountsPartial({
        owner: owner.publicKey,
        campaign: camp,
        outlet,
        claim,
        photoSeen: photoPda(photo),
        instructions: SYSVAR_INSTRUCTIONS_PUBKEY,
      })
      .preInstructions(ixs)
      .signers([owner])
      .rpc();
  }

  async function settle(owner: Keypair, camp = campaign, period = 0) {
    const outlet = outletPda(camp, owner.publicKey);
    const claim = claimPda(outlet, period);
    const ata = getAssociatedTokenAddressSync(mint, owner.publicKey);
    return program.methods
      .settle()
      .accountsPartial({
        signer: sponsor.publicKey, // permissionless: anyone can settle
        campaign: camp,
        outlet,
        claim,
        mint,
        vault: vaultPda(camp),
        ownerToken: ata,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .preInstructions([
        createAssociatedTokenAccountIdempotentInstruction(
          sponsor.publicKey,
          ata,
          owner.publicKey,
          mint,
        ),
      ])
      .rpc();
  }

  async function expectFail(p: Promise<any>, needle: string) {
    try {
      await p;
    } catch (e: any) {
      const text = [
        e?.error?.errorCode?.code,
        e?.message,
        ...(e?.logs ?? []),
        ...(e?.transactionLogs ?? []),
        String(e),
      ].join("\n");
      assert.include(
        text,
        needle,
        `expected failure containing "${needle}", got: ${text.slice(0, 600)}`,
      );
      return;
    }
    assert.fail(`expected failure containing "${needle}" but succeeded`);
  }

  const claimOf = (o: Keypair, camp = campaign, period = 0) =>
    program.account.claim.fetch(claimPda(outletPda(camp, o.publicKey), period));
  const stateOf = (c: any) => Object.keys(c.state)[0];

  const photo = (s: string) => sha(`photo-${s}-${Math.random()}`);

  async function createCampaign(
    id: BN,
    o: {
      start: number;
      period: number;
      periods: number;
      challenge: number;
      ttl: number;
      threshold?: number;
    },
  ) {
    const camp = campaignPda(id);
    await program.methods
      .createCampaign(
        id,
        "Pepsi push",
        specHash,
        verifiers,
        o.threshold ?? 2,
        new BN(REWARD),
        2000,
        new BN(o.start),
        new BN(o.period),
        o.periods,
        new BN(o.challenge),
        new BN(o.ttl),
      )
      .accountsPartial({
        sponsor: sponsor.publicKey,
        mint,
        campaign: camp,
        vault: vaultPda(camp),
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .rpc();
    return camp;
  }

  before(async () => {
    await airdrop(sponsor.publicKey, 10).catch(() => {});
    for (const kp of [auditor, modelA, modelB]) await airdrop(kp.publicKey, 1);
    mint = await createMint(conn, sponsor, sponsor.publicKey, null, 6);
    sponsorAta = (
      await getOrCreateAssociatedTokenAccount(
        conn,
        sponsor,
        mint,
        sponsor.publicKey,
      )
    ).address;
    await mintTo(conn, sponsor, mint, sponsorAta, sponsor, 1_000_000_000);
  });

  it("creates, funds a campaign and enrolls an outlet", async () => {
    const now = await clockTs();
    campaign = await createCampaign(campaignId, {
      start: now - 10,
      period: 3600,
      periods: 24,
      challenge: CHALLENGE,
      ttl: 400,
    });
    vault = vaultPda(campaign);
    await program.methods
      .fund(new BN(100_000_000))
      .accountsPartial({
        sponsor: sponsor.publicKey,
        campaign,
        mint,
        sponsorToken: sponsorAta,
        vault,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .rpc();
    assert.equal(Number((await getAccount(conn, vault)).amount), 100_000_000);
    await newOutlet("o1");
    const c = await program.account.campaign.fetch(campaign);
    assert.equal(c.outlets, 1);
    assert.equal(c.threshold, 2);
    assert.equal(c.minRivalShareBps, 2000);
  });

  it("rejects invalid campaign params", async () => {
    const now = await clockTs();
    await expectFail(
      createCampaign(new BN(Date.now() + 1), {
        start: now,
        period: 10,
        periods: 1,
        challenge: 1,
        ttl: 10,
        threshold: 4,
      }),
      "InvalidThreshold",
    );
    await expectFail(
      createCampaign(new BN(Date.now() + 2), {
        start: now,
        period: 0,
        periods: 1,
        challenge: 1,
        ttl: 10,
      }),
      "InvalidParams",
    );
  });

  it("rejects capture_ttl_slots = 0", async () => {
    const now = await clockTs();
    await expectFail(
      createCampaign(new BN(Date.now() + 3), {
        start: now,
        period: 10,
        periods: 1,
        challenge: 1,
        ttl: 0,
      }),
      "InvalidParams",
    );
  });

  it("start_capture returns a 5-char code matching the SlotHashes derivation", async () => {
    const { claim } = await startCapture(outlets.o1);
    const c = await program.account.claim.fetch(claim);
    assert.equal(stateOf(c), "captured");
    const code = Buffer.from(c.code).toString("ascii");
    assert.match(code, /^[2-9A-HJ-NP-Z]{5}$/);

    const info = await conn.getAccountInfo(SYSVAR_SLOT_HASHES_PUBKEY);
    const d = info!.data;
    const n = Number(d.readBigUInt64LE(0));
    let found: Uint8Array | null = null;
    for (let i = 0; i < n; i++) {
      const o = 8 + i * 40;
      if (d.readBigUInt64LE(o) === BigInt(c.captureSlot.toString())) {
        found = d.subarray(o + 8, o + 40);
        break;
      }
    }
    assert.isNotNull(found, "capture slot present in SlotHashes");
    assert.equal(codeFromHash(found!), code);
  });

  it("rejects the wrong period", async () => {
    await expectFail(startCapture(outlets.o1, campaign, 3), "WrongPeriod");
  });

  it("2-of-3 passing verdicts -> Passed; settle before window -> ChallengeWindowOpen; after -> Paid", async () => {
    const owner = outlets.o1;
    await submit(owner, photo("o1"), [
      { kp: modelA, pass: true, share: 2600 },
      { kp: modelB, pass: true, share: 2400 },
    ]);
    const c = await claimOf(owner);
    assert.equal(stateOf(c), "passed");
    assert.equal(c.approvals, 0b011);
    assert.equal(c.rivalShareBps, 2400); // min of passing verdicts

    await expectFail(settle(owner), "ChallengeWindowOpen");
    await sleep((CHALLENGE + 2) * 1000);

    const ata = getAssociatedTokenAddressSync(mint, owner.publicKey);
    const vaultBefore = Number((await getAccount(conn, vault)).amount);
    await settle(owner);
    assert.equal(Number((await getAccount(conn, ata)).amount), REWARD);
    assert.equal(
      Number((await getAccount(conn, vault)).amount),
      vaultBefore - REWARD,
    );
    const c2 = await claimOf(owner);
    assert.equal(stateOf(c2), "paid");
    const camp = await program.account.campaign.fetch(campaign);
    assert.equal(camp.claimsPaid, 1);
    assert.equal(camp.totalPaid.toNumber(), REWARD);
    const out = await program.account.outlet.fetch(
      outletPda(campaign, owner.publicKey),
    );
    assert.equal(out.paidCount, 1);
    // cannot settle twice
    await expectFail(settle(owner), "InvalidState");
  });

  describe("attestation validation", () => {
    let o: Keypair;
    before(async () => {
      o = await newOutlet("o2");
      await startCapture(o);
    });

    it("1 signature -> QuorumNotMet", async () => {
      await expectFail(
        submit(o, photo("q"), [{ kp: modelA, pass: true }]),
        "QuorumNotMet",
      );
    });

    it("same verifier twice -> DuplicateVerifier", async () => {
      await expectFail(
        submit(o, photo("d"), [
          { kp: modelA, pass: true },
          { kp: modelA, pass: true },
        ]),
        "DuplicateVerifier",
      );
    });

    it("unknown signer -> UnknownVerifier", async () => {
      await expectFail(
        submit(o, photo("u"), [
          { kp: modelA, pass: true },
          { kp: Keypair.generate(), pass: true },
        ]),
        "UnknownVerifier",
      );
    });

    it("wrong claim inside the message -> BadAttestation", async () => {
      const otherClaim = claimPda(outletPda(campaign, outlets.o1.publicKey), 0);
      await expectFail(
        submit(
          o,
          photo("b"),
          [
            { kp: modelA, pass: true },
            { kp: modelB, pass: true },
          ],
          { claimInMsg: otherClaim },
        ),
        "BadAttestation",
      );
    });

    it("ed25519 ix with instruction_index != u16::MAX -> BadEd25519Instruction", async () => {
      await expectFail(
        submit(
          o,
          photo("i"),
          [
            { kp: modelA, pass: true },
            { kp: modelB, pass: true },
          ],
          { ixIndex: 0 },
        ),
        "BadEd25519Instruction",
      );
    });

    it("submit without any ed25519 ix -> QuorumNotMet", async () => {
      await expectFail(submit(o, photo("n"), []), "QuorumNotMet");
    });
  });

  it("a reused photo hash on another claim fails (PhotoSeen exists)", async () => {
    const a = await newOutlet("o3");
    const b = await newOutlet("o4");
    await startCapture(a);
    await startCapture(b);
    const p = photo("dup");
    const both: Verdict[] = [
      { kp: modelA, pass: true },
      { kp: modelB, pass: true },
    ];
    await submit(a, p, both);
    await expectFail(submit(b, p, both), "already in use");
    assert.equal(stateOf(await claimOf(b)), "captured");
  });

  it("2 failing verdicts -> Failed, then re-capture is allowed", async () => {
    const o = await newOutlet("o5");
    await startCapture(o);
    const first = Buffer.from((await claimOf(o)).code).toString();
    await submit(o, photo("f"), [
      { kp: modelA, pass: false, share: 500 },
      { kp: modelB, pass: false, share: 700 },
    ]);
    const c = await claimOf(o);
    assert.equal(stateOf(c), "failed");
    assert.equal(c.rejections, 0b011);
    const out = await program.account.outlet.fetch(
      outletPda(campaign, o.publicKey),
    );
    assert.equal(out.failedCount, 1);

    await sleep(1200); // make sure a newer slot hash is on top
    await startCapture(o);
    const c2 = await claimOf(o);
    assert.equal(stateOf(c2), "captured");
    assert.equal(c2.approvals, 0);
    assert.equal(c2.rejections, 0);
    assert.isAbove(
      Number(c2.captureSlot.toString()),
      Number(c.captureSlot.toString()),
    );
    void first;
    // passes after re-capture
    await submit(o, photo("f2"), [
      { kp: modelA, pass: true },
      { kp: auditor, pass: true },
    ]);
    assert.equal(stateOf(await claimOf(o)), "passed");
  });

  it("passing verdicts below the campaign minimum share count as Failed", async () => {
    const o = await newOutlet("o5b");
    await startCapture(o);
    await submit(o, photo("low"), [
      { kp: modelA, pass: true, share: 1500 },
      { kp: modelB, pass: true, share: 3000 },
    ]);
    assert.equal(stateOf(await claimOf(o)), "failed");
  });

  it("dispute + resolve_dispute(uphold=false) -> Failed", async () => {
    const o = await newOutlet("o6");
    await startCapture(o);
    await submit(o, photo("x"), [
      { kp: modelA, pass: true },
      { kp: modelB, pass: true },
    ]);
    const outlet = outletPda(campaign, o.publicKey);
    const claim = claimPda(outlet, 0);
    await program.methods
      .dispute()
      .accountsPartial({ sponsor: sponsor.publicKey, campaign, claim })
      .rpc();
    assert.equal(stateOf(await claimOf(o)), "disputed");
    // only the auditor may resolve
    await expectFail(
      program.methods
        .resolveDispute(false)
        .accountsPartial({
          auditor: sponsor.publicKey,
          campaign,
          claim,
          outlet,
        })
        .rpc(),
      "Unauthorized",
    );
    await program.methods
      .resolveDispute(false)
      .accountsPartial({ auditor: auditor.publicKey, campaign, claim, outlet })
      .signers([auditor])
      .rpc();
    assert.equal(stateOf(await claimOf(o)), "failed");
    const out = await program.account.outlet.fetch(outlet);
    assert.equal(out.failedCount, 1);
  });

  it("dispute + resolve_dispute(uphold=true) -> settleable immediately; late dispute -> ChallengeWindowClosed", async () => {
    const o = await newOutlet("o7");
    await startCapture(o);
    await submit(o, photo("y"), [
      { kp: modelA, pass: true },
      { kp: modelB, pass: true },
    ]);
    const outlet = outletPda(campaign, o.publicKey);
    const claim = claimPda(outlet, 0);
    await program.methods
      .dispute()
      .accountsPartial({ sponsor: sponsor.publicKey, campaign, claim })
      .rpc();
    await program.methods
      .resolveDispute(true)
      .accountsPartial({ auditor: auditor.publicKey, campaign, claim, outlet })
      .signers([auditor])
      .rpc();
    assert.equal(stateOf(await claimOf(o)), "passed");
    await settle(o);
    assert.equal(stateOf(await claimOf(o)), "paid");
    const ata = getAssociatedTokenAddressSync(mint, o.publicKey);
    assert.equal(Number((await getAccount(conn, ata)).amount), REWARD);

    // late dispute on o1's (already paid) claim -> wrong state; on a fresh passed claim after window -> closed
    const o8 = await newOutlet("o8");
    await startCapture(o8);
    await submit(o8, photo("z"), [
      { kp: modelA, pass: true },
      { kp: modelB, pass: true },
    ]);
    await sleep((CHALLENGE + 2) * 1000);
    await expectFail(
      program.methods
        .dispute()
        .accountsPartial({
          sponsor: sponsor.publicKey,
          campaign,
          claim: claimPda(outletPda(campaign, o8.publicKey), 0),
        })
        .rpc(),
      "ChallengeWindowClosed",
    );
  });

  it("withdraw_remaining is blocked while the campaign is active", async () => {
    await expectFail(
      program.methods
        .withdrawRemaining(new BN(1))
        .accountsPartial({
          sponsor: sponsor.publicKey,
          campaign,
          mint,
          vault,
          sponsorToken: sponsorAta,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .rpc(),
      "CampaignActive",
    );
  });

  it("withdraw_remaining works after the campaign ends", async () => {
    const now = await clockTs();
    const id = new BN(Date.now() + 77);
    const camp = await createCampaign(id, {
      start: now - 20,
      period: 5,
      periods: 1,
      challenge: 1,
      ttl: 10,
    });
    const v = vaultPda(camp);
    await program.methods
      .fund(new BN(3_000_000))
      .accountsPartial({
        sponsor: sponsor.publicKey,
        campaign: camp,
        mint,
        sponsorToken: sponsorAta,
        vault: v,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .rpc();
    const before = Number((await getAccount(conn, sponsorAta)).amount);
    await program.methods
      .withdrawRemaining(new BN(3_000_000))
      .accountsPartial({
        sponsor: sponsor.publicKey,
        campaign: camp,
        mint,
        vault: v,
        sponsorToken: sponsorAta,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .rpc();
    assert.equal(
      Number((await getAccount(conn, sponsorAta)).amount),
      before + 3_000_000,
    );
    // and the ended campaign refuses new captures
    const o = Keypair.generate();
    await airdrop(o.publicKey);
    await program.methods
      .enrollOutlet(Array.from(sha("late")))
      .accountsPartial({
        sponsor: sponsor.publicKey,
        campaign: camp,
        owner: o.publicKey,
        outlet: outletPda(camp, o.publicKey),
      })
      .rpc();
    await expectFail(startCapture(o, camp, 0), "CampaignEnded");
  });

  it("capture TTL expiry -> CaptureExpired", async () => {
    const now = await clockTs();
    const id = new BN(Date.now() + 99);
    const camp = await createCampaign(id, {
      start: now - 10,
      period: 3600,
      periods: 2,
      challenge: 1,
      ttl: 1,
    });
    const o = await newOutlet("ttl", camp);
    await startCapture(o, camp);
    await sleep(3000); // several slots
    await expectFail(
      submit(
        o,
        photo("ttl"),
        [
          { kp: modelA, pass: true },
          { kp: modelB, pass: true },
        ],
        { camp },
      ),
      "CaptureExpired",
    );
  });

  it("pending liabilities: withdraw keeps funds for Passed claims; no submissions after end; expire_dispute not early", async () => {
    const now = await clockTs();
    const id = new BN(Date.now() + 123);
    const camp = await createCampaign(id, {
      start: now - 2,
      period: 14,
      periods: 1,
      challenge: 1,
      ttl: 400,
    });
    const v = vaultPda(camp);
    await program.methods
      .fund(new BN(REWARD + 1_000_000))
      .accountsPartial({
        sponsor: sponsor.publicKey,
        campaign: camp,
        mint,
        sponsorToken: sponsorAta,
        vault: v,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .rpc();
    const a = await newOutlet("pa", camp);
    const b = await newOutlet("pb", camp);
    await startCapture(a, camp);
    await startCapture(b, camp);
    await submit(
      a,
      photo("pa"),
      [
        { kp: modelA, pass: true },
        { kp: modelB, pass: true },
      ],
      { camp },
    );
    assert.equal((await program.account.campaign.fetch(camp)).pendingClaims, 1);
    const claimA = claimPda(outletPda(camp, a.publicKey), 0);
    await expectFail(
      program.methods
        .expireDispute()
        .accountsPartial({
          signer: sponsor.publicKey,
          campaign: camp,
          claim: claimA,
        })
        .rpc(),
      "InvalidState",
    );
    await sleep(15_000); // campaign over
    const wd = (n: number) =>
      program.methods
        .withdrawRemaining(new BN(n))
        .accountsPartial({
          sponsor: sponsor.publicKey,
          campaign: camp,
          mint,
          vault: v,
          sponsorToken: sponsorAta,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .rpc();
    await expectFail(wd(REWARD + 1_000_000), "InsufficientFunds");
    await wd(1_000_000); // only the unreserved part
    await expectFail(
      submit(
        b,
        photo("pb"),
        [
          { kp: modelA, pass: true },
          { kp: modelB, pass: true },
        ],
        { camp },
      ),
      "CampaignEnded",
    );
    await settle(a, camp);
    const c = await program.account.campaign.fetch(camp);
    assert.equal(c.pendingClaims, 0);
    assert.equal(Number((await getAccount(conn, v)).amount), 0);
  });
});
