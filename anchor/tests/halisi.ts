import * as anchor from "@anchor-lang/core";
import { Program, BN } from "@anchor-lang/core";
import {
  Keypair,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  Transaction,
  TransactionInstruction,
  LAMPORTS_PER_SOL,
} from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  createMint,
  createAssociatedTokenAccountIdempotent,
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
const U16_MAX = 0xffff;
const ACTION = { Register: 0, Transfer: 1, Buy: 2, Check: 3, Sell: 4 };
const MAX_AGE = 40; // ~16s: small so that the stale-slot tests are meaningful
const SALE_WINDOW_SECS = 600; // program constant: an in-person listing can be paid this long after list_for_sale
const DELIVERY_WINDOW_SECS = 86_400; // program constant: a delivery listing's window
const MPESA_GRACE_SECS = 300; // program constant: extra time for complete_mpesa_sale

const u64le = (n: number | bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
const u32le = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const sha = (s: string | Buffer) => createHash("sha256").update(s).digest();
const chipHashOf = (uid: Buffer) =>
  createHash("sha256").update("HALISI-CHIP").update(uid).digest();

function tapMsg(f: {
  action: number;
  item: PublicKey;
  chipHash: Buffer;
  counter: number;
  actor: PublicKey;
  slot: number | bigint;
}): Buffer {
  const m = Buffer.concat([
    Buffer.from("HLS1TAP"),
    Buffer.from([f.action]),
    f.item.toBuffer(),
    f.chipHash,
    u32le(f.counter),
    f.actor.toBuffer(),
    u64le(f.slot),
  ]);
  assert.equal(m.length, 116);
  return m;
}

function payMsg(f: {
  sale: PublicKey;
  amountKes: number | bigint;
  receiptHash: Buffer;
  buyer: PublicKey;
  slot: number | bigint;
}): Buffer {
  const m = Buffer.concat([
    Buffer.from("HLS1PAY"),
    f.sale.toBuffer(),
    u64le(f.amountKes),
    f.receiptHash,
    f.buyer.toBuffer(),
    u64le(f.slot),
  ]);
  assert.equal(m.length, 119);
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
  header.writeUInt16LE(48, 2); // sig offset
  header.writeUInt16LE(ixIndex, 4);
  header.writeUInt16LE(16, 6); // pubkey offset
  header.writeUInt16LE(ixIndex, 8);
  header.writeUInt16LE(112, 10); // message offset
  header.writeUInt16LE(message.length, 12);
  header.writeUInt16LE(ixIndex, 14);
  return new TransactionInstruction({
    programId: ED25519_PROGRAM_ID,
    keys: [],
    data: Buffer.concat([header, kp.publicKey.toBuffer(), sig, message]),
  });
}

describe("halisi", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const conn = provider.connection;
  const program: any = anchor.workspace.halisi as Program<any>;
  const admin = (provider.wallet as anchor.Wallet).payer;

  const tapVerifier = Keypair.generate();
  const oracle = Keypair.generate();
  const rogue = Keypair.generate();
  const issuerKp = Keypair.generate();
  const mallory = Keypair.generate();
  const alice = Keypair.generate();
  const bob = Keypair.generate();
  const carol = Keypair.generate();

  let usdc: PublicKey;
  const pda = (seeds: Buffer[]) =>
    PublicKey.findProgramAddressSync(seeds, program.programId)[0];
  const configPda = pda([Buffer.from("config")]);
  const issuerPda = (a: PublicKey) =>
    pda([Buffer.from("issuer"), a.toBuffer()]);
  const itemPda = (ch: Buffer) => pda([Buffer.from("item"), ch]);
  const xferPda = (item: PublicKey, i: number) =>
    pda([Buffer.from("xfer"), item.toBuffer(), u32le(i)]);
  const salePda = (item: PublicKey) =>
    pda([Buffer.from("sale"), item.toBuffer()]);
  const receiptPda = (h: Buffer) => pda([Buffer.from("receipt"), h]);
  const programData = PublicKey.findProgramAddressSync(
    [program.programId.toBuffer()],
    new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"),
  )[0];

  async function airdrop(pk: PublicKey, sol = 2) {
    const sig = await conn.requestAirdrop(pk, sol * LAMPORTS_PER_SOL);
    await conn.confirmTransaction(sig, "confirmed");
  }
  const slotNow = () => conn.getSlot("confirmed");

  async function fails(p: Promise<any>, code: string | RegExp) {
    try {
      await p;
    } catch (e: any) {
      const c = e?.error?.errorCode?.code;
      const msg = `${e?.message ?? e} ${JSON.stringify(e?.logs ?? e?.transactionLogs ?? "")}`;
      if (code instanceof RegExp) assert.match(msg, code);
      else assert.equal(c, code, msg);
      return;
    }
    assert.fail(`expected failure ${code}`);
  }

  // ---- item helpers ------------------------------------------------------
  type Chip = {
    uid: Buffer;
    chipHash: Buffer;
    item: PublicKey;
    counter: number;
  };
  const newChip = (): Chip => {
    const uid = Buffer.from(nacl.randomBytes(7));
    const chipHash = chipHashOf(uid);
    return { uid, chipHash, item: itemPda(chipHash), counter: 0 };
  };

  async function tapIx(
    c: Chip,
    action: number,
    actor: PublicKey,
    o: {
      counter?: number;
      slot?: number;
      signer?: Keypair;
      ixIndex?: number;
      item?: PublicKey;
    } = {},
  ) {
    const counter = o.counter ?? ++c.counter;
    if (o.counter === undefined) c.counter = counter;
    const slot = o.slot ?? (await slotNow());
    return ed25519Ix(
      o.signer ?? tapVerifier,
      tapMsg({
        action,
        item: o.item ?? c.item,
        chipHash: c.chipHash,
        counter,
        actor,
        slot,
      }),
      o.ixIndex,
    );
  }

  async function registerItem(
    c: Chip,
    owner: PublicKey,
    o: { pre?: TransactionInstruction[]; name?: string } = {},
  ) {
    const pre = o.pre ?? [await tapIx(c, ACTION.Register, owner)];
    return program.methods
      .registerItem(
        Array.from(c.chipHash),
        o.name ?? "Test item",
        "phone",
        Array.from(sha("SERIAL")),
        owner,
      )
      .accountsPartial({
        authority: issuerKp.publicKey,
        config: configPda,
        issuer: issuerPda(issuerKp.publicKey),
        item: c.item,
        record: xferPda(c.item, 0),
        instructions: SYSVAR_INSTRUCTIONS_PUBKEY,
      })
      .preInstructions(pre)
      .signers([issuerKp])
      .rpc();
  }

  async function transferItem(
    c: Chip,
    owner: Keypair,
    newOwner: PublicKey,
    pre: TransactionInstruction[],
  ) {
    const it = await program.account.item.fetch(c.item);
    return program.methods
      .transferItem(newOwner)
      .accountsPartial({
        owner: owner.publicKey,
        config: configPda,
        item: c.item,
        sale: salePda(c.item),
        record: xferPda(c.item, it.transferCount),
        instructions: SYSVAR_INSTRUCTIONS_PUBKEY,
      })
      .preInstructions(pre)
      .signers([owner])
      .rpc();
  }

  const reportStolen = (c: Chip, owner: Keypair, h = sha("OB/123/2026")) =>
    program.methods
      .reportStolen(Array.from(h))
      .accountsPartial({
        owner: owner.publicKey,
        item: c.item,
        sale: salePda(c.item),
      })
      .signers([owner])
      .rpc();

  type ListOpts = {
    window?: number;
    reserved?: PublicKey;
    /** instructions before list_for_sale; default: a fresh Sell tap by the owner */
    pre?: TransactionInstruction[];
  };
  /** The seller arms a sale: a fresh Sell tap (actor = owner) + list_for_sale. */
  const list = async (
    c: Chip,
    owner: Keypair,
    usd: number,
    kes: number,
    o: ListOpts = {},
  ) =>
    program.methods
      .listForSale(
        new BN(usd),
        new BN(kes),
        new BN(o.window ?? SALE_WINDOW_SECS),
        o.reserved ?? PublicKey.default,
      )
      .accountsPartial({
        owner: owner.publicKey,
        config: configPda,
        item: c.item,
        sale: salePda(c.item),
        instructions: SYSVAR_INSTRUCTIONS_PUBKEY,
      })
      .preInstructions(o.pre ?? [await tapIx(c, ACTION.Sell, owner.publicKey)])
      .signers([owner])
      .rpc();

  const cancelIx = (c: Chip, seller: Keypair) =>
    program.methods
      .cancelSale()
      .accountsPartial({ seller: seller.publicKey, sale: salePda(c.item) })
      .instruction();
  const listIx = (
    c: Chip,
    owner: Keypair,
    usd: number,
    kes: number,
    window = SALE_WINDOW_SECS,
  ) =>
    program.methods
      .listForSale(new BN(usd), new BN(kes), new BN(window), PublicKey.default)
      .accountsPartial({
        owner: owner.publicKey,
        config: configPda,
        item: c.item,
        sale: salePda(c.item),
        instructions: SYSVAR_INSTRUCTIONS_PUBKEY,
      })
      .instruction();
  /**
   * Reopen a listing: a fresh Sell tap + cancel_sale + list_for_sale in ONE transaction (what the app's relist
   * sends). `tap: null` leaves the Sell tap out.
   */
  const relist = async (
    c: Chip,
    owner: Keypair,
    usd: number,
    kes: number,
    tap?: TransactionInstruction | null,
  ) => {
    const sell =
      tap === undefined ? await tapIx(c, ACTION.Sell, owner.publicKey) : tap;
    return provider.sendAndConfirm(
      new Transaction().add(
        ...(sell ? [sell] : []),
        await cancelIx(c, owner),
        await listIx(c, owner, usd, kes),
      ),
      [owner],
    );
  };
  /**
   * Chain clock (Clock sysvar unix_timestamp), the time the program compares created_ts with. Read at "processed",
   * the commitment the test transactions are confirmed at, so it is never older than a listing just made.
   */
  const chainTime = async () => {
    const info = await conn.getAccountInfo(SYSVAR_CLOCK_PUBKEY, "processed");
    return Number(info!.data.readBigInt64LE(32));
  };

  async function buyUsdc(
    c: Chip,
    buyer: Keypair,
    pre: TransactionInstruction[],
    expected?: number,
  ) {
    const it = await program.account.item.fetch(c.item);
    const sale = await program.account.sale.fetchNullable(salePda(c.item));
    const price =
      expected === undefined
        ? (sale?.priceUsdc ?? new BN(0))
        : new BN(expected);
    return program.methods
      .buyWithUsdc(price)
      .accountsPartial({
        buyer: buyer.publicKey,
        config: configPda,
        item: c.item,
        sale: salePda(c.item),
        seller: it.owner,
        usdcMint: usdc,
        buyerUsdc: getAssociatedTokenAddressSync(usdc, buyer.publicKey),
        sellerUsdc: getAssociatedTokenAddressSync(usdc, it.owner),
        record: xferPda(c.item, it.transferCount),
        instructions: SYSVAR_INSTRUCTIONS_PUBKEY,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .preInstructions(pre)
      .signers([buyer])
      .rpc();
  }

  async function mpesa(
    c: Chip,
    buyer: Keypair,
    receipt: Buffer,
    pre: TransactionInstruction[],
  ) {
    const it = await program.account.item.fetch(c.item);
    return program.methods
      .completeMpesaSale(Array.from(receipt))
      .accountsPartial({
        buyer: buyer.publicKey,
        config: configPda,
        item: c.item,
        sale: salePda(c.item),
        seller: it.owner,
        receipt: receiptPda(receipt),
        record: xferPda(c.item, it.transferCount),
        instructions: SYSVAR_INSTRUCTIONS_PUBKEY,
      })
      .preInstructions(pre)
      .signers([buyer])
      .rpc();
  }

  const bal = async (owner: PublicKey) =>
    Number(
      (await getAccount(conn, getAssociatedTokenAddressSync(usdc, owner)))
        .amount,
    );

  // ---- setup -------------------------------------------------------------
  before(async () => {
    await airdrop(admin.publicKey, 10).catch(() => {});
    for (const k of [issuerKp, mallory, alice, bob, carol])
      await airdrop(k.publicKey, 5);
    // stale-slot tests need the chain to be older than MAX_AGE slots
    while ((await slotNow()) < MAX_AGE * 3)
      await new Promise((r) => setTimeout(r, 500));
    usdc = await createMint(conn, admin, admin.publicKey, null, 6);
    for (const k of [alice, bob, carol]) {
      await createAssociatedTokenAccountIdempotent(
        conn,
        admin,
        usdc,
        k.publicKey,
      );
    }
    await mintTo(
      conn,
      admin,
      usdc,
      getAssociatedTokenAddressSync(usdc, bob.publicKey),
      admin,
      1_000_000_000,
    );
  });

  // ---- config / issuer ---------------------------------------------------
  const initConfig = (signer: Keypair, verifier = tapVerifier.publicKey) =>
    program.methods
      .initConfig(verifier, oracle.publicKey, usdc, new BN(MAX_AGE))
      .accountsPartial({
        admin: signer.publicKey,
        config: configPda,
        programData,
      })
      .signers(signer === admin ? [] : [signer])
      .rpc();

  it("init_config: only the upgrade authority can initialise (no front-running)", async () => {
    await fails(initConfig(mallory, rogue.publicKey), "Unauthorized");
    assert.isNull(await conn.getAccountInfo(configPda));
  });

  it("init_config stores keys and rejects a second init", async () => {
    await initConfig(admin);
    const c = await program.account.config.fetch(configPda);
    assert.equal(c.admin.toBase58(), admin.publicKey.toBase58());
    assert.equal(c.tapVerifier.toBase58(), tapVerifier.publicKey.toBase58());
    assert.equal(c.paymentOracle.toBase58(), oracle.publicKey.toBase58());
    assert.equal(c.usdcMint.toBase58(), usdc.toBase58());
    assert.equal(c.maxAttestationAgeSlots.toNumber(), MAX_AGE);
    await fails(initConfig(admin), /already in use|custom program error: 0x0/);
  });

  const updateConfig = (
    signer: Keypair,
    newAdmin: Keypair,
    o: { verifier?: PublicKey; maxAge?: number; cosign?: boolean } = {},
  ) =>
    program.methods
      .updateConfig(
        o.verifier ?? tapVerifier.publicKey,
        oracle.publicKey,
        usdc,
        new BN(o.maxAge ?? MAX_AGE),
      )
      .accountsPartial({
        admin: signer.publicKey,
        newAdmin: newAdmin.publicKey,
        config: configPda,
      })
      .signers(
        [signer, ...(o.cosign === false ? [] : [newAdmin])].filter(
          (k, i, a) => k !== admin && a.indexOf(k) === i,
        ),
      )
      .rpc();

  it("update_config: admin-only key rotation; a new admin must co-sign", async () => {
    await fails(updateConfig(mallory, mallory), "Unauthorized");
    await fails(updateConfig(admin, admin, { maxAge: 0 }), "InvalidParams");
    await fails(updateConfig(admin, carol, { cosign: false }), /signature/i);
    // rotate the tap verifier (e.g. after a key leak), keeping the admin
    const next = Keypair.generate();
    await updateConfig(admin, admin, { verifier: next.publicKey });
    let c = await program.account.config.fetch(configPda);
    assert.equal(c.tapVerifier.toBase58(), next.publicKey.toBase58());
    assert.equal(c.admin.toBase58(), admin.publicKey.toBase58());
    await updateConfig(admin, admin); // back to the test verifier
    // hand the admin role over and back (both sides sign)
    await updateConfig(admin, carol);
    c = await program.account.config.fetch(configPda);
    assert.equal(c.admin.toBase58(), carol.publicKey.toBase58());
    await fails(updateConfig(admin, admin), "Unauthorized");
    await updateConfig(carol, admin);
    c = await program.account.config.fetch(configPda);
    assert.equal(c.admin.toBase58(), admin.publicKey.toBase58());
    assert.equal(c.tapVerifier.toBase58(), tapVerifier.publicKey.toBase58());
  });

  it("issuer registers, is unapproved until the admin approves", async () => {
    await program.methods
      .registerIssuer("Nairobi Phones Ltd")
      .accountsPartial({
        authority: issuerKp.publicKey,
        issuer: issuerPda(issuerKp.publicKey),
      })
      .signers([issuerKp])
      .rpc();
    let i = await program.account.issuer.fetch(issuerPda(issuerKp.publicKey));
    assert.equal(i.approved, false);
    assert.equal(i.name, "Nairobi Phones Ltd");

    // unapproved issuer cannot register an item
    const c = newChip();
    await fails(registerItem(c, alice.publicKey), "IssuerNotApproved");

    // non-admin cannot approve
    await fails(
      program.methods
        .approveIssuer(true)
        .accountsPartial({
          admin: mallory.publicKey,
          config: configPda,
          issuer: issuerPda(issuerKp.publicKey),
        })
        .signers([mallory])
        .rpc(),
      "Unauthorized",
    );

    await program.methods
      .approveIssuer(true)
      .accountsPartial({
        admin: admin.publicKey,
        config: configPda,
        issuer: issuerPda(issuerKp.publicKey),
      })
      .rpc();
    i = await program.account.issuer.fetch(issuerPda(issuerKp.publicKey));
    assert.equal(i.approved, true);
  });

  // ---- register ----------------------------------------------------------
  const A = newChip(); // gifted around
  const B = newChip(); // stolen / USDC sale
  const C = newChip(); // M-Pesa sale
  const D = newChip(); // receipt reuse / price checks

  it("register_item with a tap attestation creates Item and TransferRecord #0", async () => {
    await registerItem(A, alice.publicKey, { name: "Galaxy A15" });
    const it = await program.account.item.fetch(A.item);
    assert.equal(it.owner.toBase58(), alice.publicKey.toBase58());
    assert.equal(it.issuer.toBase58(), issuerKp.publicKey.toBase58());
    assert.deepEqual(Object.keys(it.status)[0], "active");
    assert.equal(it.name, "Galaxy A15");
    assert.equal(it.lastCounter, 1);
    assert.equal(it.transferCount, 1);
    assert.deepEqual(Buffer.from(it.chipHash), A.chipHash);
    const r = await program.account.transferRecord.fetch(xferPda(A.item, 0));
    assert.equal(r.to.toBase58(), alice.publicKey.toBase58());
    assert.equal(r.from.toBase58(), issuerKp.publicKey.toBase58());
    assert.deepEqual(Object.keys(r.kind)[0], "register");
    const iss = await program.account.issuer.fetch(
      issuerPda(issuerKp.publicKey),
    );
    assert.equal(iss.items, 1);
  });

  it("register_item rejects missing, wrong-signer, wrong-actor and wrong-action attestations", async () => {
    const c = newChip();
    await fails(
      registerItem(c, alice.publicKey, { pre: [] }),
      "MissingAttestation",
    );
    await fails(
      registerItem(c, alice.publicKey, {
        pre: [
          await tapIx(c, ACTION.Register, alice.publicKey, { signer: rogue }),
        ],
      }),
      "UnknownVerifier",
    );
    await fails(
      registerItem(c, alice.publicKey, {
        pre: [await tapIx(c, ACTION.Register, bob.publicKey)],
      }),
      "BadAttestation",
    );
    await fails(
      registerItem(c, alice.publicKey, {
        pre: [await tapIx(c, ACTION.Transfer, alice.publicKey)],
      }),
      "BadAttestation",
    );
    // attestation for another chip's item
    await fails(
      registerItem(c, alice.publicKey, {
        pre: [
          await tapIx(c, ACTION.Register, alice.publicKey, { item: A.item }),
        ],
      }),
      "BadAttestation",
    );
  });

  it("register_item rejects an old attestation slot (StaleAttestation)", async () => {
    const c = newChip();
    const old = (await slotNow()) - (MAX_AGE + 20);
    await fails(
      registerItem(c, alice.publicKey, {
        pre: [await tapIx(c, ACTION.Register, alice.publicKey, { slot: old })],
      }),
      "StaleAttestation",
    );
    const future = (await slotNow()) + 10_000;
    await fails(
      registerItem(c, alice.publicKey, {
        pre: [
          await tapIx(c, ACTION.Register, alice.publicKey, { slot: future }),
        ],
      }),
      "StaleAttestation",
    );
  });

  it("register_item rejects Ed25519 instructions whose instruction_index is not u16::MAX", async () => {
    const c = newChip();
    await fails(
      registerItem(c, alice.publicKey, {
        pre: [await tapIx(c, ACTION.Register, alice.publicKey, { ixIndex: 0 })],
      }),
      "BadEd25519Instruction",
    );
  });

  // ---- transfer ----------------------------------------------------------
  it("transfer_item with a fresh counter moves ownership and writes a Gift record", async () => {
    await transferItem(A, alice, bob.publicKey, [
      await tapIx(A, ACTION.Transfer, bob.publicKey),
    ]);
    const it = await program.account.item.fetch(A.item);
    assert.equal(it.owner.toBase58(), bob.publicKey.toBase58());
    assert.equal(it.lastCounter, 2);
    assert.equal(it.transferCount, 2);
    const r = await program.account.transferRecord.fetch(xferPda(A.item, 1));
    assert.equal(r.from.toBase58(), alice.publicKey.toBase58());
    assert.equal(r.to.toBase58(), bob.publicKey.toBase58());
    assert.deepEqual(Object.keys(r.kind)[0], "gift");
    assert.equal(r.index, 1);
  });

  it("transfer_item rejects stale counter, wrong actor, bad ix index, old slot, non-owner", async () => {
    // counter equal to last_counter (2) and older than it
    for (const counter of [2, 1]) {
      await fails(
        transferItem(A, bob, carol.publicKey, [
          await tapIx(A, ACTION.Transfer, carol.publicKey, { counter }),
        ]),
        "StaleCounter",
      );
    }
    // attestation names bob, but the new owner is carol
    await fails(
      transferItem(A, bob, carol.publicKey, [
        await tapIx(A, ACTION.Transfer, bob.publicKey, { counter: 10 }),
      ]),
      "BadAttestation",
    );
    await fails(
      transferItem(A, bob, carol.publicKey, [
        await tapIx(A, ACTION.Transfer, carol.publicKey, {
          counter: 10,
          ixIndex: 0,
        }),
      ]),
      "BadEd25519Instruction",
    );
    await fails(
      transferItem(A, bob, carol.publicKey, [
        await tapIx(A, ACTION.Transfer, carol.publicKey, {
          counter: 10,
          slot: (await slotNow()) - (MAX_AGE + 20),
        }),
      ]),
      "StaleAttestation",
    );
    // alice is no longer the owner
    await fails(
      transferItem(A, alice, carol.publicKey, [
        await tapIx(A, ACTION.Transfer, carol.publicKey, { counter: 10 }),
      ]),
      "NotOwner",
    );
    const it = await program.account.item.fetch(A.item);
    assert.equal(it.owner.toBase58(), bob.publicKey.toBase58());
    assert.equal(it.lastCounter, 2);
  });

  // ---- stolen ------------------------------------------------------------
  it("report_stolen blocks transfer, list and buy; mark_recovered restores", async () => {
    await registerItem(B, alice.publicKey, { name: "Dell XPS 13" });
    await list(B, alice, 40_000_000, 5_000);
    assert.isNotNull(await conn.getAccountInfo(salePda(B.item)));

    // outsider cannot report
    await fails(reportStolen(B, mallory), "NotOwner");

    await reportStolen(B, alice, sha("OB/77/2026"));
    let it = await program.account.item.fetch(B.item);
    assert.deepEqual(Object.keys(it.status)[0], "stolen");
    assert.isAbove(it.stolenTs.toNumber(), 0);
    assert.deepEqual(Buffer.from(it.stolenReportHash), sha("OB/77/2026"));
    // report closed the open sale
    assert.isNull(await conn.getAccountInfo(salePda(B.item)));

    await fails(
      transferItem(B, alice, carol.publicKey, [
        await tapIx(B, ACTION.Transfer, carol.publicKey),
      ]),
      "ItemStolen",
    );
    await fails(list(B, alice, 1_000_000, 100), "ItemStolen");
    await fails(
      buyUsdc(B, bob, [await tapIx(B, ACTION.Buy, bob.publicKey)]),
      /AccountNotInitialized|not initialized/i,
    );
    await fails(reportStolen(B, alice), "ItemStolen"); // already stolen

    await program.methods
      .markRecovered()
      .accountsPartial({ owner: alice.publicKey, item: B.item })
      .signers([alice])
      .rpc();
    it = await program.account.item.fetch(B.item);
    assert.deepEqual(Object.keys(it.status)[0], "active");
    await fails(
      program.methods
        .markRecovered()
        .accountsPartial({ owner: alice.publicKey, item: B.item })
        .signers([alice])
        .rpc(),
      "InvalidParams",
    );
  });

  // ---- USDC sale ---------------------------------------------------------
  it("list_for_sale blocks gifts; cancel_sale is seller-only", async () => {
    await list(B, alice, 40_000_000, 5_000);
    await fails(list(B, alice, 40_000_000, 5_000), /already in use/);
    await fails(
      transferItem(B, alice, carol.publicKey, [
        await tapIx(B, ACTION.Transfer, carol.publicKey),
      ]),
      "SaleActive",
    );
    await fails(
      program.methods
        .cancelSale()
        .accountsPartial({ seller: mallory.publicKey, sale: salePda(B.item) })
        .signers([mallory])
        .rpc(),
      "NotOwner",
    );
    await program.methods
      .cancelSale()
      .accountsPartial({ seller: alice.publicKey, sale: salePda(B.item) })
      .signers([alice])
      .rpc();
    assert.isNull(await conn.getAccountInfo(salePda(B.item)));
    await fails(list(B, alice, 0, 0), "InvalidParams");
    await list(B, alice, 40_000_000, 5_000);
    const s = await program.account.sale.fetch(salePda(B.item));
    assert.equal(s.priceUsdc.toNumber(), 40_000_000);
    assert.equal(s.priceKes.toNumber(), 5_000);
  });

  it("buy_with_usdc requires the price the buyer saw (no relist front-running)", async () => {
    await fails(
      buyUsdc(B, bob, [await tapIx(B, ACTION.Buy, bob.publicKey)], 39_999_999),
      "PriceMismatch",
    );
    // seller cancels and relists higher; a purchase signed for the old price fails instead of paying more
    await program.methods
      .cancelSale()
      .accountsPartial({ seller: alice.publicKey, sale: salePda(B.item) })
      .signers([alice])
      .rpc();
    await list(B, alice, 90_000_000, 5_000);
    await fails(
      buyUsdc(B, bob, [await tapIx(B, ACTION.Buy, bob.publicKey)], 40_000_000),
      "PriceMismatch",
    );
    await program.methods
      .cancelSale()
      .accountsPartial({ seller: alice.publicKey, sale: salePda(B.item) })
      .signers([alice])
      .rpc();
    await list(B, alice, 40_000_000, 5_000);
  });

  it("buy_with_usdc requires a fresh Buy tap by the buyer", async () => {
    const last = (await program.account.item.fetch(B.item)).lastCounter;
    await fails(
      buyUsdc(B, bob, [
        await tapIx(B, ACTION.Buy, bob.publicKey, { counter: last }),
      ]),
      "StaleCounter",
    );
    await fails(
      buyUsdc(B, bob, [await tapIx(B, ACTION.Transfer, bob.publicKey)]),
      "BadAttestation",
    );
    await fails(
      buyUsdc(B, bob, [await tapIx(B, ACTION.Buy, carol.publicKey)]),
      "BadAttestation",
    );
    await fails(buyUsdc(B, bob, []), "MissingAttestation");
  });

  it("buy_with_usdc moves USDC and ownership and writes a SaleUsdc record", async () => {
    const [b0, a0] = [await bal(bob.publicKey), await bal(alice.publicKey)];
    const before = await program.account.item.fetch(B.item);
    await buyUsdc(B, bob, [await tapIx(B, ACTION.Buy, bob.publicKey)]);
    assert.equal(b0 - (await bal(bob.publicKey)), 40_000_000);
    assert.equal((await bal(alice.publicKey)) - a0, 40_000_000);
    const it = await program.account.item.fetch(B.item);
    assert.equal(it.owner.toBase58(), bob.publicKey.toBase58());
    assert.equal(it.transferCount, before.transferCount + 1);
    assert.isAbove(it.lastCounter, before.lastCounter);
    const r = await program.account.transferRecord.fetch(
      xferPda(B.item, before.transferCount),
    );
    assert.deepEqual(Object.keys(r.kind)[0], "saleUsdc");
    assert.equal(r.priceUsdc.toNumber(), 40_000_000);
    assert.equal(r.from.toBase58(), alice.publicKey.toBase58());
    assert.equal(r.to.toBase58(), bob.publicKey.toBase58());
    assert.isNull(await conn.getAccountInfo(salePda(B.item)));
  });

  // ---- tap-to-pay window --------------------------------------------------
  it("the sale window constants and the appended errors are in the IDL (existing error codes unchanged)", async () => {
    // the TS client may camelCase IDL names: compare without case and underscores
    const norm = (n: string) => n.replace(/_/g, "").toLowerCase();
    const constant = (n: string) =>
      Number(
        program.idl.constants.find((k: any) => norm(k.name) === norm(n))?.value,
      );
    assert.equal(constant("SALE_WINDOW_SECS"), SALE_WINDOW_SECS);
    assert.equal(constant("DELIVERY_WINDOW_SECS"), DELIVERY_WINDOW_SECS);
    assert.equal(constant("MPESA_GRACE_SECS"), MPESA_GRACE_SECS);
    const errors: { name: string; code: number }[] = program.idl.errors;
    const code = (n: string) =>
      errors.find((e) => norm(e.name) === norm(n))?.code;
    assert.equal(code("Unauthorized"), 6000);
    assert.equal(code("InvalidParams"), 6013);
    assert.equal(code("SaleExpired"), 6014);
    assert.equal(code("InvalidWindow"), 6015);
    assert.equal(code("NotReservedBuyer"), 6016);
    assert.equal(
      Math.max(...errors.map((e) => e.code)),
      6016,
      "NotReservedBuyer is the last error",
    );
  });

  it("a fresh listing can be bought right away (inside the 10-minute window)", async () => {
    const E = newChip();
    await registerItem(E, alice.publicKey, { name: "Makita drill" });
    await list(E, alice, 7_000_000, 0);
    const s = await program.account.sale.fetch(salePda(E.item));
    const now = await chainTime();
    assert.isAtMost(s.createdTs.toNumber(), now);
    assert.isAbove(s.createdTs.toNumber() + SALE_WINDOW_SECS, now);
    assert.equal(s.windowSecs.toNumber(), SALE_WINDOW_SECS);
    assert.equal(s.reservedBuyer.toBase58(), PublicKey.default.toBase58());
    await buyUsdc(E, bob, [await tapIx(E, ACTION.Buy, bob.publicKey)]);
    const it = await program.account.item.fetch(E.item);
    assert.equal(it.owner.toBase58(), bob.publicKey.toBase58());
    assert.isNull(await conn.getAccountInfo(salePda(E.item)));
  });

  it("relist: cancel_sale + list_for_sale in one transaction reopens the window (new created_ts, new price)", async () => {
    const F = newChip();
    await registerItem(F, alice.publicKey, { name: "Honda generator" });
    await list(F, alice, 3_000_000, 400);
    const first = await program.account.sale.fetch(salePda(F.item));
    // wait until the chain clock has moved past the first listing's timestamp
    const t0 = first.createdTs.toNumber();
    for (let i = 0; i < 40 && (await chainTime()) <= t0; i++)
      await new Promise((r) => setTimeout(r, 500));
    assert.isAbove(await chainTime(), t0, "chain clock did not advance");

    await relist(F, alice, 3_500_000, 450);
    const second = await program.account.sale.fetch(salePda(F.item));
    assert.isAbove(
      second.createdTs.toNumber(),
      t0,
      "relist restarts the window",
    );
    assert.equal(second.priceUsdc.toNumber(), 3_500_000);
    assert.equal(second.priceKes.toNumber(), 450);
    assert.equal(second.seller.toBase58(), alice.publicKey.toBase58());
    assert.equal(second.item.toBase58(), F.item.toBase58());

    // only the seller can relist; the listing is untouched by the failed attempt
    await fails(
      (async () =>
        provider.sendAndConfirm(
          new Transaction().add(
            await tapIx(F, ACTION.Sell, mallory.publicKey),
            await cancelIx(F, mallory),
            await listIx(F, mallory, 1, 1),
          ),
          [mallory],
        ))(),
      /NotOwner|0x1773/,
    );
    const still = await program.account.sale.fetch(salePda(F.item));
    assert.equal(still.createdTs.toNumber(), second.createdTs.toNumber());

    // the reopened listing is payable at the new price
    await buyUsdc(F, bob, [await tapIx(F, ACTION.Buy, bob.publicKey)]);
    assert.equal(
      (await program.account.item.fetch(F.item)).owner.toBase58(),
      bob.publicKey.toBase58(),
    );
  });

  // ---- two-tap sale: the seller's Sell tap arms the listing -----------------
  it("list_for_sale requires a fresh Sell tap by the owner and consumes its counter", async () => {
    const G = newChip();
    await registerItem(G, alice.publicKey, { name: "Oppo A78" });
    const sale = salePda(G.item);
    // no tap
    await fails(
      list(G, alice, 1_000_000, 100, { pre: [] }),
      "MissingAttestation",
    );
    // the tap names someone other than the owner (the buyer tapped, not the seller)
    await fails(
      list(G, alice, 1_000_000, 100, {
        pre: [await tapIx(G, ACTION.Sell, bob.publicKey)],
      }),
      "BadAttestation",
    );
    // a Buy or Transfer tap is not a Sell tap
    for (const action of [ACTION.Buy, ACTION.Transfer, ACTION.Check])
      await fails(
        list(G, alice, 1_000_000, 100, {
          pre: [await tapIx(G, action, alice.publicKey)],
        }),
        "BadAttestation",
      );
    // not signed by the tap verifier
    await fails(
      list(G, alice, 1_000_000, 100, {
        pre: [await tapIx(G, ACTION.Sell, alice.publicKey, { signer: rogue })],
      }),
      "UnknownVerifier",
    );
    // another chip's tap
    await fails(
      list(G, alice, 1_000_000, 100, {
        pre: [await tapIx(A, ACTION.Sell, alice.publicKey)],
      }),
      "BadAttestation",
    );
    // stale counter: equal to last_counter (the Register tap), and older
    const last = (await program.account.item.fetch(G.item)).lastCounter;
    for (const counter of [last, last - 1])
      await fails(
        list(G, alice, 1_000_000, 100, {
          pre: [await tapIx(G, ACTION.Sell, alice.publicKey, { counter })],
        }),
        "StaleCounter",
      );
    // old attestation slot
    await fails(
      list(G, alice, 1_000_000, 100, {
        pre: [
          await tapIx(G, ACTION.Sell, alice.publicKey, {
            slot: (await slotNow()) - (MAX_AGE + 20),
          }),
        ],
      }),
      "StaleAttestation",
    );
    // only the two windows, and no sale reserved for the seller itself
    for (const window of [0, SALE_WINDOW_SECS + 1, 3600, -600])
      await fails(list(G, alice, 1_000_000, 100, { window }), "InvalidWindow");
    await fails(
      list(G, alice, 1_000_000, 100, { reserved: alice.publicKey }),
      "InvalidParams",
    );
    // someone who is not the owner cannot list, even with their own Sell tap
    await fails(
      program.methods
        .listForSale(
          new BN(1),
          new BN(1),
          new BN(SALE_WINDOW_SECS),
          PublicKey.default,
        )
        .accountsPartial({
          owner: mallory.publicKey,
          config: configPda,
          item: G.item,
          sale,
          instructions: SYSVAR_INSTRUCTIONS_PUBKEY,
        })
        .preInstructions([await tapIx(G, ACTION.Sell, mallory.publicKey)])
        .signers([mallory])
        .rpc(),
      "NotOwner",
    );
    assert.isNull(await conn.getAccountInfo(sale));

    const sell = G.counter + 1;
    await list(G, alice, 1_000_000, 100, {
      pre: [await tapIx(G, ACTION.Sell, alice.publicKey, { counter: sell })],
    });
    G.counter = sell;
    const it = await program.account.item.fetch(G.item);
    assert.equal(it.lastCounter, sell, "the Sell tap is consumed");
    assert.equal(it.owner.toBase58(), alice.publicKey.toBase58());
    const s = await program.account.sale.fetch(sale);
    assert.equal(s.windowSecs.toNumber(), SALE_WINDOW_SECS);
    assert.equal(s.reservedBuyer.toBase58(), PublicKey.default.toBase58());
    assert.equal(s.seller.toBase58(), alice.publicKey.toBase58());
    // a buyer tap taken before the seller's tap (older counter) cannot pay any more
    await fails(
      buyUsdc(G, bob, [
        await tapIx(G, ACTION.Buy, bob.publicKey, { counter: sell }),
      ]),
      "StaleCounter",
    );
    // the buyer's fresh tap pays
    await buyUsdc(G, bob, [await tapIx(G, ACTION.Buy, bob.publicKey)]);
    assert.equal(
      (await program.account.item.fetch(G.item)).owner.toBase58(),
      bob.publicKey.toBase58(),
    );
  });

  it("relist needs its own fresh Sell tap (cancel + list in one transaction)", async () => {
    const H = newChip();
    await registerItem(H, alice.publicKey, { name: "JBL speaker" });
    await list(H, alice, 2_000_000, 300);
    const first = await program.account.sale.fetch(salePda(H.item));
    const used = H.counter; // the Sell tap the listing consumed
    // without a Sell tap, or with the one already consumed: refused, the listing stays as it was
    // (provider.sendAndConfirm errors carry the logs, not a parsed AnchorError: match the error name)
    await fails(relist(H, alice, 2_500_000, 350, null), /MissingAttestation/);
    await fails(
      relist(
        H,
        alice,
        2_500_000,
        350,
        await tapIx(H, ACTION.Sell, alice.publicKey, { counter: used }),
      ),
      /StaleCounter/,
    );
    const still = await program.account.sale.fetch(salePda(H.item));
    assert.equal(still.priceUsdc.toNumber(), 2_000_000);
    assert.equal(still.createdTs.toNumber(), first.createdTs.toNumber());
    // a fresh Sell tap reopens it, here as a delivery listing
    const sell = await tapIx(H, ACTION.Sell, alice.publicKey);
    await provider.sendAndConfirm(
      new Transaction().add(
        sell,
        await cancelIx(H, alice),
        await listIx(H, alice, 2_500_000, 350, DELIVERY_WINDOW_SECS),
      ),
      [alice],
    );
    const second = await program.account.sale.fetch(salePda(H.item));
    assert.equal(second.priceUsdc.toNumber(), 2_500_000);
    assert.equal(second.windowSecs.toNumber(), DELIVERY_WINDOW_SECS);
    assert.equal(
      (await program.account.item.fetch(H.item)).lastCounter,
      H.counter,
    );
    await program.methods
      .cancelSale()
      .accountsPartial({ seller: alice.publicKey, sale: salePda(H.item) })
      .signers([alice])
      .rpc();
  });

  it("delivery window: a listing armed for delivery stores DELIVERY_WINDOW_SECS and is payable", async () => {
    const J = newChip();
    await registerItem(J, alice.publicKey, { name: "Samsung TV" });
    await list(J, alice, 9_000_000, 0, { window: DELIVERY_WINDOW_SECS });
    const s = await program.account.sale.fetch(salePda(J.item));
    assert.equal(s.windowSecs.toNumber(), DELIVERY_WINDOW_SECS);
    const now = await chainTime();
    assert.isAbove(
      s.createdTs.toNumber() + DELIVERY_WINDOW_SECS,
      now + SALE_WINDOW_SECS,
    );
    // paid on handover: the buyer scans the chip (Buy tap) and pays
    await buyUsdc(J, bob, [await tapIx(J, ACTION.Buy, bob.publicKey)]);
    assert.equal(
      (await program.account.item.fetch(J.item)).owner.toBase58(),
      bob.publicKey.toBase58(),
    );
    assert.isNull(await conn.getAccountInfo(salePda(J.item)));
  });

  it("reserved buyer: only that wallet can pay with USDC", async () => {
    const K = newChip();
    await registerItem(K, alice.publicKey, { name: "Lenovo ThinkPad" });
    await list(K, alice, 4_000_000, 0, {
      window: DELIVERY_WINDOW_SECS,
      reserved: bob.publicKey,
    });
    const s = await program.account.sale.fetch(salePda(K.item));
    assert.equal(s.reservedBuyer.toBase58(), bob.publicKey.toBase58());
    // carol holds the item and taps, but the sale is bob's
    await fails(
      buyUsdc(K, carol, [await tapIx(K, ACTION.Buy, carol.publicKey)]),
      "NotReservedBuyer",
    );
    const b0 = await bal(bob.publicKey);
    await buyUsdc(K, bob, [await tapIx(K, ACTION.Buy, bob.publicKey)]);
    assert.equal(b0 - (await bal(bob.publicKey)), 4_000_000);
    assert.equal(
      (await program.account.item.fetch(K.item)).owner.toBase58(),
      bob.publicKey.toBase58(),
    );
  });

  // ---- M-Pesa sale -------------------------------------------------------
  const KES = 6_500;
  it("complete_mpesa_sale settles with payment + tap attestations", async () => {
    await registerItem(C, alice.publicKey, { name: "Tecno Spark" });
    await list(C, alice, 0, KES);
    const receipt = sha("MPESA-QGH7XYZ123");
    const salePk = salePda(C.item);
    const pay = (
      o: {
        amount?: number;
        buyer?: PublicKey;
        signer?: Keypair;
        receipt?: Buffer;
        slot?: number;
      } = {},
    ) =>
      slotNow().then((s) =>
        ed25519Ix(
          o.signer ?? oracle,
          payMsg({
            sale: salePk,
            amountKes: o.amount ?? KES,
            receiptHash: o.receipt ?? receipt,
            buyer: o.buyer ?? carol.publicKey,
            slot: o.slot ?? s,
          }),
        ),
      );

    // USDC purchase is impossible when no USDC price is set
    await fails(
      buyUsdc(C, bob, [await tapIx(C, ACTION.Buy, bob.publicKey)]),
      "PriceMismatch",
    );
    // price mismatch
    await fails(
      mpesa(C, carol, receipt, [
        await pay({ amount: KES - 1 }),
        await tapIx(C, ACTION.Buy, carol.publicKey),
      ]),
      "PriceMismatch",
    );
    // payment made by someone else
    await fails(
      mpesa(C, carol, receipt, [
        await pay({ buyer: bob.publicKey }),
        await tapIx(C, ACTION.Buy, carol.publicKey),
      ]),
      "BadAttestation",
    );
    // receipt in attestation differs from the argument
    await fails(
      mpesa(C, carol, receipt, [
        await pay({ receipt: sha("other") }),
        await tapIx(C, ACTION.Buy, carol.publicKey),
      ]),
      "BadAttestation",
    );
    // not signed by the oracle
    await fails(
      mpesa(C, carol, receipt, [
        await pay({ signer: rogue }),
        await tapIx(C, ACTION.Buy, carol.publicKey),
      ]),
      "UnknownVerifier",
    );
    // stale payment
    await fails(
      mpesa(C, carol, receipt, [
        await pay({ slot: (await slotNow()) - (MAX_AGE + 20) }),
        await tapIx(C, ACTION.Buy, carol.publicKey),
      ]),
      "StaleAttestation",
    );
    // missing payment / missing tap
    await fails(
      mpesa(C, carol, receipt, [await tapIx(C, ACTION.Buy, carol.publicKey)]),
      "MissingAttestation",
    );
    await fails(mpesa(C, carol, receipt, [await pay()]), "MissingAttestation");
    // buyer has not tapped the item (stale counter)
    const lastC = (await program.account.item.fetch(C.item)).lastCounter;
    await fails(
      mpesa(C, carol, receipt, [
        await pay(),
        await tapIx(C, ACTION.Buy, carol.publicKey, { counter: lastC }),
      ]),
      "StaleCounter",
    );

    const before = await program.account.item.fetch(C.item);
    await mpesa(C, carol, receipt, [
      await pay(),
      await tapIx(C, ACTION.Buy, carol.publicKey),
    ]);
    const it = await program.account.item.fetch(C.item);
    assert.equal(it.owner.toBase58(), carol.publicKey.toBase58());
    const r = await program.account.transferRecord.fetch(
      xferPda(C.item, before.transferCount),
    );
    assert.deepEqual(Object.keys(r.kind)[0], "saleMpesa");
    assert.equal(r.priceKes.toNumber(), KES);
    assert.equal(r.priceUsdc.toNumber(), 0);
    assert.isNull(await conn.getAccountInfo(salePk));
    const ru = await program.account.receiptUsed.fetch(receiptPda(receipt));
    assert.equal(ru.buyer.toBase58(), carol.publicKey.toBase58());
  });

  it("an M-Pesa receipt cannot be reused", async () => {
    await registerItem(D, alice.publicKey, { name: "Bajaj Boxer" });
    await list(D, alice, 0, KES);
    const receipt = sha("MPESA-QGH7XYZ123"); // already consumed by item C's sale
    const pay = ed25519Ix(
      oracle,
      payMsg({
        sale: salePda(D.item),
        amountKes: KES,
        receiptHash: receipt,
        buyer: carol.publicKey,
        slot: await slotNow(),
      }),
    );
    await fails(
      mpesa(D, carol, receipt, [
        pay,
        await tapIx(D, ACTION.Buy, carol.publicKey),
      ]),
      /already in use/,
    );
    const it = await program.account.item.fetch(D.item);
    assert.equal(it.owner.toBase58(), alice.publicKey.toBase58());
    // a payment attestation for item C's old sale cannot be replayed on D's sale
    const replay = ed25519Ix(
      oracle,
      payMsg({
        sale: salePda(C.item),
        amountKes: KES,
        receiptHash: sha("MPESA-NEW"),
        buyer: carol.publicKey,
        slot: await slotNow(),
      }),
    );
    await fails(
      mpesa(D, carol, sha("MPESA-NEW"), [
        replay,
        await tapIx(D, ACTION.Buy, carol.publicKey),
      ]),
      "BadAttestation",
    );
  });

  it("reserved buyer: only that wallet can complete an M-Pesa sale (delivery window)", async () => {
    const M = newChip();
    await registerItem(M, alice.publicKey, { name: "Hisense fridge" });
    await list(M, alice, 0, KES, {
      window: DELIVERY_WINDOW_SECS,
      reserved: carol.publicKey,
    });
    const payFor = async (buyer: PublicKey, receipt: Buffer) =>
      ed25519Ix(
        oracle,
        payMsg({
          sale: salePda(M.item),
          amountKes: KES,
          receiptHash: receipt,
          buyer,
          slot: await slotNow(),
        }),
      );
    // bob paid and tapped, but the sale is reserved for carol
    const rb = sha("MPESA-RESERVED-BOB");
    await fails(
      mpesa(M, bob, rb, [
        await payFor(bob.publicKey, rb),
        await tapIx(M, ACTION.Buy, bob.publicKey),
      ]),
      "NotReservedBuyer",
    );
    const rc = sha("MPESA-RESERVED-CAROL");
    await mpesa(M, carol, rc, [
      await payFor(carol.publicKey, rc),
      await tapIx(M, ACTION.Buy, carol.publicKey),
    ]);
    const it = await program.account.item.fetch(M.item);
    assert.equal(it.owner.toBase58(), carol.publicKey.toBase58());
    assert.isNull(await conn.getAccountInfo(salePda(M.item)));
  });
});
