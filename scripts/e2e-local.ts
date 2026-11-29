/**
 * Halisi end-to-end test against a local validator + the local API dev server (virtual chips; payments wallet to
 * wallet in USDC by default, or mock M-Pesa with E2E_PAYMENTS_MPESA=1). Started and torn down by
 * scripts/e2e-local.sh (pnpm e2e:local).
 *
 *   RPC_URL=http://127.0.0.1:8899 API_URL=http://127.0.0.1:8792 tsx scripts/e2e-local.ts
 *
 * Every on-chain action is built with the app's own instruction builders (app/src/lib/ixs.ts, the code
 * behind the React hooks), so this checks the frontend's accounts, PDAs and Ed25519 instructions against
 * the deployed program. Program errors are named with the app's error mapping (app/src/lib/errors.ts).
 */
import { createRequire } from "node:module";
import { createHash, createPrivateKey, sign as cryptoSign } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const req = createRequire(path.join(root, "app", "package.json"));
const anchor = req("@anchor-lang/core");
const web3 = req("@solana/web3.js");
const spl = req("@solana/spl-token");
const nacl = req("tweetnacl");
const { Program, AnchorProvider, Wallet } = anchor;
const { Connection, Keypair, PublicKey, Transaction, LAMPORTS_PER_SOL, sendAndConfirmTransaction } = web3;
const appLib = (f: string) => import(pathToFileURL(path.join(root, "app/src/lib", f)).href);
// app modules, loaded in main(): the instruction builders, PDAs and error mapping the frontend uses
let ixs: any, detectErrorName: any, salePda: any, xferPda: any, itemPda: any, issuerPda: any, chipQuery: any;
let SALE_WINDOW_SECS: number, DELIVERY_WINDOW_SECS: number;

const RPC_URL = process.env.RPC_URL ?? "http://127.0.0.1:8899";
const API_URL = process.env.API_URL ?? "http://127.0.0.1:8792";
const PRICE_USDC = 5_000_000n; // 5 USDC
const PRICE_KES = 650n;

const idl = JSON.parse(fs.readFileSync(path.join(root, "app/src/program/idl/halisi.json"), "utf8"));
const conn = new Connection(RPC_URL, "confirmed");
// The program's upgrade authority (created by e2e-local.sh): only it may call init_config.
const admin = process.env.ADMIN_KEYPAIR
  ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(process.env.ADMIN_KEYPAIR, "utf8"))))
  : Keypair.generate();
const provider = new AnchorProvider(conn, new Wallet(admin), { commitment: "confirmed" });
const program: any = new Program(idl, provider);

const sha = (s: string) => createHash("sha256").update(s).digest();
let n = 0;
const log = (m: string) => console.log(`[${String(++n).padStart(2, "0")}] ${m}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function assert(c: unknown, m: string): asserts c {
  if (!c) throw new Error("ASSERT: " + m);
}

async function api(method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: any }> {
  const r = await fetch(API_URL + p, {
    method,
    headers: { ...(body ? { "content-type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, json: await r.json().catch(() => ({})) };
}

// --- accounts (TagiFi profiles) with a throwaway ES256 key in place of Privy (e2e-local.sh gives the API its public half) ---
const PRIVY_KEY = process.env.E2E_PRIVY_KEY ? createPrivateKey(fs.readFileSync(process.env.E2E_PRIVY_KEY)) : null;
const PRIVY_APP = process.env.E2E_PRIVY_APP_ID ?? "";
const b64u = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
function accessToken(sub: string): string {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "ES256", typ: "JWT" });
  const p = b64u({ iss: "privy.io", aud: PRIVY_APP, sub, sid: "e2e", iat: now, exp: now + 3600 });
  return `${h}.${p}.${cryptoSign("sha256", Buffer.from(`${h}.${p}`), { key: PRIVY_KEY!, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}
/** A signed-in user: their bearer header and a profile whose wallet `kp` proves with a signMessage. */
async function signUp(kp: any, name: string, phone: string) {
  const sub = `did:privy:e2e-${name.toLowerCase()}-${kp.publicKey.toBase58().slice(0, 6)}`;
  const auth = { authorization: `Bearer ${accessToken(sub)}` };
  const ts = Date.now();
  const msg = `TagiFi wallet link\nuser:${sub}\nwallet:${kp.publicKey.toBase58()}\nts:${ts}`;
  const signature = Buffer.from(nacl.sign.detached(Buffer.from(msg, "utf8"), kp.secretKey)).toString("base64");
  const r = await api("POST", "/api/account?op=register", { displayName: name, phone, roles: ["buyer", "seller"], wallet: kp.publicKey.toBase58(), walletProof: { ts, signature }, consent: true }, auth);
  assert(r.status === 200 && r.json.account?.wallet === kp.publicKey.toBase58(), `register ${name}: ${JSON.stringify(r.json)}`);
  return auth;
}
const orderOp = async (op: string, auth: Record<string, string>, body?: unknown, query = "") => {
  const r = await api(body === undefined ? "GET" : "POST", `/api/orders?op=${op}${query}`, body, auth);
  assert(r.status === 200, `orders ${op}: ${JSON.stringify(r.json)}`);
  return r.json;
};

/** Send instructions built by the app; the first signer pays. */
async function send(ixList: Promise<any[]> | any[], signers: any[]): Promise<string> {
  const tx = new Transaction().add(...(await ixList));
  return sendAndConfirmTransaction(conn, tx, signers, { commitment: "confirmed" });
}

/** Expect a failure whose program error the app maps to exactly `name` (or whose message matches). */
async function expectFail(p: Promise<unknown>, what: string, name: string | RegExp) {
  try {
    await p;
  } catch (e: any) {
    const logs: string[] = e?.logs ?? e?.transactionLogs ?? [];
    const msg = String(e?.message ?? e);
    const got = typeof name === "string" ? detectErrorName(undefined, logs, msg) : undefined;
    assert(typeof name === "string" ? got === name : name.test(msg), `${what}: expected ${name}, got ${got ?? msg.slice(0, 200)}`);
    return;
  }
  throw new Error(`ASSERT: ${what} should have failed`);
}

async function airdrop(pk: any, sol: number) {
  await conn.confirmTransaction(await conn.requestAirdrop(pk, sol * LAMPORTS_PER_SOL), "confirmed");
}

const simTap = async (chip: { uid: string }) => {
  const t = await api("POST", "/api/sim/tap", { uid: chip.uid });
  assert(t.status === 200, `sim/tap ${JSON.stringify(t.json)}`);
  return t.json.url as string;
};
/** Verify a tap the way the app does: it sends the chip query string (chipQuery), not the full URL. */
async function tapUrl(url: string, action: string, actor?: string, item?: string) {
  const q = chipQuery(url);
  assert(q, `chipQuery could not parse ${url}`);
  const r = await api("POST", "/api/tap", { url: q, action, actor, item });
  assert(r.status === 200, `tap ${action}: ${JSON.stringify(r.json)}`);
  return { url, ...r.json };
}
const tap = async (chip: { uid: string }, action: string, actor?: string, item?: string) =>
  tapUrl(await simTap(chip), action, actor, item);
const status = async (item: any) => Object.keys((await program.account.item.fetch(item)).status)[0];

async function main() {
  ixs = (await appLib("ixs.ts")).halisiIxs(program);
  ({ detectErrorName } = await appLib("errors.ts"));
  ({ salePda, xferPda, itemPda, issuerPda } = await appLib("pdas.ts"));
  ({ chipQuery } = await appLib("chip.ts"));
  ({ SALE_WINDOW_SECS, DELIVERY_WINDOW_SECS } = await appLib("sale.ts"));
  console.log(`Halisi e2e | rpc ${RPC_URL} | api ${API_URL} | program ${program.programId.toBase58()}`);
  // A fresh validator finalizes nothing until about slot 32, and web3.js refreshes its cached blockhash (every 30 s)
  // from the finalized commitment. On a loaded machine whose validator is slow to reach that slot, sends after the
  // first 30 s would fail with "Unable to obtain a new blockhash", so wait for the first finalized slot.
  for (const t0 = Date.now(); (await conn.getSlot("finalized")) < 1; await sleep(1000))
    assert(Date.now() - t0 < 900_000, "the validator finalized no slot in 15 minutes");
  const health = await api("GET", "/api/health");
  // wallet-to-wallet payments only (the default), or with mock M-Pesa when the API runs with PAYMENTS_MPESA=1
  const MPESA = health.json.mode.mpesa === "mock";
  assert(health.status === 200 && (MPESA || health.json.mode.mpesa === "off"), `API must run wallet-only or with mock M-Pesa, got ${health.json.mode?.mpesa}`);
  assert(health.json.program === program.programId.toBase58(), `API program id ${health.json.program} != IDL`);
  assert(Array.isArray(health.json.problems) && health.json.problems.length === 0, `API config problems: ${health.json.problems}`);
  const tapVerifier = new PublicKey(health.json.tapVerifier);
  const oracle = new PublicKey(health.json.paymentOracle);
  log(`API up: mpesa=${health.json.mode.mpesa} store=${health.json.mode.store} tapVerifier=${tapVerifier.toBase58().slice(0, 8)}.. oracle=${oracle.toBase58().slice(0, 8)}..`);

  const issuerKp = Keypair.generate();
  const [A, B, C, D] = [0, 1, 2, 3].map(() => Keypair.generate());
  for (const k of [admin, issuerKp, A, B, C, D]) await airdrop(k.publicKey, 5);
  const usdc = await spl.createMint(conn, admin, admin.publicKey, null, 6);
  await spl.createAssociatedTokenAccountIdempotent(conn, admin, usdc, C.publicKey);
  await spl.mintTo(conn, admin, usdc, spl.getAssociatedTokenAddressSync(usdc, C.publicKey), admin, 100_000_000);
  log("wallets funded, test USDC mint created (C holds 100 USDC; B has no USDC account yet, D holds no USDC)");

  await expectFail(
    send(ixs.initConfig(A.publicKey, { tapVerifier: A.publicKey, paymentOracle: A.publicKey, usdcMint: usdc, maxAge: 900 }), [A]),
    "init_config by a wallet that is not the upgrade authority",
    "Unauthorized",
  );
  await send(ixs.initConfig(admin.publicKey, { tapVerifier, paymentOracle: oracle, usdcMint: usdc, maxAge: 900 }), [admin]);
  log("init_config by the upgrade authority with the API's tap_verifier and payment_oracle (a front-running wallet was refused)");

  await send(ixs.registerIssuer(issuerKp.publicKey, "Nairobi Bikes & Tools"), [issuerKp]);
  await send(ixs.approveIssuer(admin.publicKey, issuerKp.publicKey, true), [admin]);
  log("issuer registered and approved by admin");

  const chip = (await api("POST", "/api/sim/chips", { label: "e2e motorbike" })).json;
  assert(chip.uid, "chip mint failed");
  log(`virtual chip minted (uid ${chip.uid})`);

  // --- Register ---
  const reg = await tap(chip, "Register", A.publicKey.toBase58());
  assert(reg.virtual === true && reg.secure === true && reg.exists === false, "register tap flags");
  const item = new PublicKey(reg.item);
  assert(item.equals(itemPda(Buffer.from(reg.chipHash, "hex"))), "API item PDA == app item PDA");
  await send(
    ixs.registerItem(issuerKp.publicKey, { tap: reg, name: "Boda boda", category: "motorbike", serial: "ENG-E2E-001", owner: A.publicKey }),
    [issuerKp],
  );
  let it = await program.account.item.fetch(item);
  assert(Buffer.from(it.serialHash).equals(sha("ENG-E2E-001")), "app SHA-256 of the serial == node:crypto");
  log(`register_item: owner A ${A.publicKey.toBase58().slice(0, 8)}.. (tap counter ${reg.counter})`);

  // --- public Check shows genuine ---
  let chk = await tap(chip, "Check");
  const iss = await program.account.issuer.fetch(issuerPda(it.issuer));
  assert(chk.exists && (await status(item)) === "active" && iss.approved, "Check should show genuine");
  log(`Check: GENUINE - "${it.name}" (${it.category}) by ${iss.name}, owner A, ${it.transferCount} history record(s)`);

  // --- the virtual chip as a QR code on the seller's screen: the camera opens the same chip URL ---
  const qr = await api("POST", "/api/sim?op=qr", { uid: chip.uid, item: item.toBase58() });
  assert(qr.status === 200 && qr.json.refreshMs === 20_000 && qr.json.statusPollMs > 0, `sim qr ${JSON.stringify(qr.json)}`);
  const qrStatus = async (c: number) => (await api("GET", `/api/sim?op=qr-status&uid=${chip.uid}&counter=${c}`)).json;
  assert((await qrStatus(qr.json.counter)).consumed === false, "a fresh QR is not consumed");
  const scanned = await tapUrl(qr.json.url, "Check");
  assert(scanned.counter === qr.json.counter && scanned.item === item.toBase58() && scanned.exists, `QR scan ${JSON.stringify(scanned)}`);
  assert((await qrStatus(qr.json.counter)).consumed === true, "the QR is consumed once scanned");
  log(`virtual chip QR (counter ${qr.json.counter}) scanned like a chip tap: Check verified, qr-status consumed`);

  // --- transfer A -> B with the iPhone flow: the chip URL opens the check page first, then the same tap is handed over ---
  const handoff = await simTap(chip);
  await tapUrl(handoff, "Check");
  const tx = await tapUrl(handoff, "Transfer", B.publicKey.toBase58(), item.toBase58());
  await send(ixs.transferItem(A.publicKey, item, B.publicKey, tx), [A]);
  it = await program.account.item.fetch(item);
  assert(it.owner.equals(B.publicKey), "owner should be B");
  log("transfer_item A -> B using a tap that was first shown on the check page (hand-off)");

  const replay = await api("POST", "/api/tap", { url: handoff, action: "Transfer", actor: A.publicKey.toBase58() });
  assert(replay.status === 409 && replay.json.code === "REPLAY", `replayed tap must be rejected, got ${replay.status}`);
  log("replayed tap URL rejected by the API (409 REPLAY)");
  await expectFail(send(ixs.transferItem(B.publicKey, item, A.publicKey, tx), [B]), "reusing an attestation for another wallet", "BadAttestation");
  const oldA = await tap(chip, "Transfer", A.publicKey.toBase58()); // valid, but superseded by the next tap
  const newer = await tap(chip, "Transfer", A.publicKey.toBase58());
  await send(ixs.transferItem(B.publicKey, item, A.publicKey, newer), [B]);
  await send(ixs.transferItem(A.publicKey, item, B.publicKey, await tap(chip, "Transfer", B.publicKey.toBase58())), [A]);
  await expectFail(send(ixs.transferItem(B.publicKey, item, A.publicKey, oldA), [B]), "an older counter on-chain", "StaleCounter");
  log("B -> A -> B with fresh taps; superseded and foreign attestations rejected on-chain (StaleCounter / BadAttestation)");

  // --- two-tap sale: the seller's Sell tap arms the listing ---
  const notOwner = await api("POST", "/api/tap", { url: chipQuery(await simTap(chip)), action: "Sell", actor: A.publicKey.toBase58(), item: item.toBase58() });
  assert(notOwner.status === 403 && notOwner.json.code === "NOT_OWNER", `a Sell tap for a non-owner must be refused, got ${JSON.stringify(notOwner.json)}`);
  const xferAsSell = await tap(chip, "Transfer", B.publicKey.toBase58(), item.toBase58());
  const inPerson = (t: any, priceUsdc: bigint, priceKes: bigint, o: any = {}) => ({ tap: t, priceUsdc, priceKes, windowSecs: SALE_WINDOW_SECS, ...o });
  await expectFail(send(ixs.listForSale(B.publicKey, item, inPerson(xferAsSell, PRICE_USDC, PRICE_KES)), [B]), "a Transfer tap used to arm a sale", "BadAttestation");
  const oldSell = await tap(chip, "Sell", B.publicKey.toBase58(), item.toBase58()); // valid, but superseded by the next tap
  const sellB = await tap(chip, "Sell", B.publicKey.toBase58(), item.toBase58());
  await expectFail(
    send(ixs.listForSale(B.publicKey, item, { ...inPerson(sellB, PRICE_USDC, PRICE_KES), windowSecs: SALE_WINDOW_SECS + 1 }), [B]),
    "a window other than the two the program knows",
    "InvalidWindow",
  );
  log("Sell tap: API refuses a non-owner (403 NOT_OWNER); a Transfer tap cannot arm a sale (BadAttestation); odd window (InvalidWindow)");

  // --- list; gifts blocked while listed; USDC purchase by C ---
  await send(ixs.listForSale(B.publicKey, item, inPerson(sellB, PRICE_USDC, PRICE_KES)), [B]);
  it = await program.account.item.fetch(item);
  let sale = await program.account.sale.fetch(salePda(item));
  assert(it.lastCounter === sellB.counter, "list_for_sale consumes the Sell tap's counter");
  assert(sale.windowSecs.toNumber() === SALE_WINDOW_SECS && sale.reservedBuyer.equals(PublicKey.default), "in-person listing, open to anyone");
  log(`list_for_sale by B with B's Sell tap (counter ${sellB.counter}): ${Number(PRICE_USDC) / 1e6} USDC / ${PRICE_KES} KES, ${SALE_WINDOW_SECS} s window`);
  await expectFail(
    send(ixs.relist(B.publicKey, item, inPerson(oldSell, PRICE_USDC, PRICE_KES)), [B]),
    "relist with a Sell tap older than the one the listing consumed",
    "StaleCounter",
  );
  await send(ixs.relist(B.publicKey, item, inPerson(await tap(chip, "Sell", B.publicKey.toBase58(), item.toBase58()), PRICE_USDC, PRICE_KES)), [B]);
  log("relist (Sell tap + cancel_sale + list_for_sale in one tx) needs a fresh Sell tap: a stale one is refused (StaleCounter)");
  await expectFail(send(ixs.transferItem(B.publicKey, item, A.publicKey, await tap(chip, "Transfer", A.publicKey.toBase58())), [B]), "gift while listed", "SaleActive");
  log("transfer_item while listed rejected (SaleActive)");
  await expectFail(ixs.buyWithUsdc(D.publicKey, item, await tap(chip, "Buy", D.publicKey.toBase58()), usdc, PRICE_USDC), "buyer without USDC", /holds no USDC/);
  log("buyer without a USDC account gets the app's clear error before signing");
  await expectFail(
    send(ixs.buyWithUsdc(C.publicKey, item, await tap(chip, "Buy", C.publicKey.toBase58()), usdc, PRICE_USDC + 1n), [C]),
    "purchase signed for a different price than the listing",
    "PriceMismatch",
  );
  log("buy_with_usdc with a price other than the listing rejected (PriceMismatch: no relist front-running)");
  const buy = await tap(chip, "Buy", C.publicKey.toBase58(), item.toBase58());
  await send(ixs.buyWithUsdc(C.publicKey, item, buy, usdc, PRICE_USDC), [C]);
  const sellerBal = (await spl.getAccount(conn, spl.getAssociatedTokenAddressSync(usdc, B.publicKey))).amount;
  it = await program.account.item.fetch(item);
  assert(it.owner.equals(C.publicKey) && sellerBal === PRICE_USDC, "USDC sale settlement");
  assert((await conn.getAccountInfo(salePda(item))) === null, "sale closed after purchase");
  log(`buy_with_usdc by C (fresh tap): owner C, seller B received ${Number(sellerBal) / 1e6} USDC (B's token account created in the same tx)`);

  // --- marketplace order paid on handover: C lists in person (KES only), D orders it with delivery ---
  const orders = PRIVY_KEY && health.json.mode.accounts === "privy" && health.json.mode.delivery === "mock";
  let order: any = null;
  let courierToken = "";
  let authC: Record<string, string> = {};
  let authD: Record<string, string> = {};
  if (orders) {
    await send(ixs.listForSale(C.publicKey, item, inPerson(await tap(chip, "Sell", C.publicKey.toBase58(), item.toBase58()), MPESA ? 0n : PRICE_USDC, MPESA ? PRICE_KES : 0n)), [C]);
    authC = await signUp(C, "Seller", "0711000001");
    authD = await signUp(D, "Buyer", "0722000002");
    const noLogin = await api("POST", "/api/orders?op=create", { item: item.toBase58(), dropoff: { address: "Yaya Centre, Kilimani" } });
    assert(noLogin.status === 401 && noLogin.json.code === "AUTH_REQUIRED", `an order needs a login, got ${JSON.stringify(noLogin.json)}`);
    order = (await orderOp("create", authD, { item: item.toBase58(), dropoff: { address: "Yaya Centre, Kilimani", lat: -1.2925, lng: 36.7871 } })).order;
    const priceOk = MPESA ? order.priceKes === Number(PRICE_KES) : order.priceUsdc === PRICE_USDC.toString();
    assert(order.state === "created" && order.buyer === D.publicKey.toBase58() && order.seller === C.publicKey.toBase58() && priceOk, `order ${JSON.stringify(order)}`);
    const early = await api("POST", "/api/orders?op=arm", { id: order.id }, authC);
    assert(early.status === 409 && early.json.code === "NOT_ARMED", `arm needs the delivery listing on chain, got ${JSON.stringify(early.json)}`);
    log(`order ${order.id.slice(0, 12)}.. by D (signed in, wallet proven by signature) for C's listing; arm refused before the delivery listing (409 NOT_ARMED)`);
  }

  // --- list again, for delivery and reserved for D (a marketplace order paid on handover): USDC (wallet to wallet), or KES only for the M-Pesa mock sale ---
  const deliveryListing = inPerson(await tap(chip, "Sell", C.publicKey.toBase58(), item.toBase58()), MPESA ? 0n : PRICE_USDC, MPESA ? PRICE_KES : 0n, { windowSecs: DELIVERY_WINDOW_SECS, reservedBuyer: D.publicKey });
  await send(orders ? ixs.relist(C.publicKey, item, deliveryListing) : ixs.listForSale(C.publicKey, item, deliveryListing), [C]);
  sale = await program.account.sale.fetch(salePda(item));
  assert(sale.windowSecs.toNumber() === DELIVERY_WINDOW_SECS && sale.reservedBuyer.equals(D.publicKey), "delivery listing reserved for D");
  const notReserved = await api("POST", "/api/tap", { url: chipQuery(await simTap(chip)), action: "Buy", actor: A.publicKey.toBase58(), item: item.toBase58() });
  assert(notReserved.status === 403 && notReserved.json.code === "NOT_RESERVED_BUYER", `a Buy tap by another wallet must be refused, got ${JSON.stringify(notReserved.json)}`);
  log(`list_for_sale by C: ${MPESA ? `${PRICE_KES} KES` : `${Number(PRICE_USDC) / 1e6} USDC`}, delivery window ${DELIVERY_WINDOW_SECS} s, reserved for D; A's Buy tap refused (403 NOT_RESERVED_BUYER)`);
  if (orders) {
    order = (await orderOp("arm", authC, { id: order.id })).order;
    assert(order.state === "armed" && order.armed?.windowSecs === DELIVERY_WINDOW_SECS, `armed ${JSON.stringify(order)}`);
    order = (await orderOp("book", authC, { id: order.id, pickup: { address: "Sarit Centre, Westlands" } })).order;
    assert(order.state === "courier_booked" && order.delivery?.provider === "mock" && order.courierUrl, `booked ${JSON.stringify(order)}`);
    courierToken = new URL(order.courierUrl.replace("/#/", "/")).searchParams.get("t")!;
    const view = (await api("GET", "/api/orders?op=courier", undefined, { "x-courier-token": courierToken })).json;
    assert(view.label === "Waiting for payment" && view.pin === undefined, `courier view before payment ${JSON.stringify(view)}`);
    const early = await api("POST", "/api/orders?op=handover", { pin: "0000" }, { "x-courier-token": courierToken });
    assert(early.status === 409 && early.json.code === "NOT_PAID", `no hand-over before payment, got ${JSON.stringify(early.json)}`);
    for (let i = 0; i < 6 && order.state !== "at_door"; i++) order = (await orderOp("advance", authC, { id: order.id })).order;
    assert(order.state === "at_door", `the simulated courier should be at the door, got ${order.state}`);
    log("order armed from chain (delivery listing reserved for D), simulated courier booked and at the door; courier sees 'Waiting for payment', no PIN, hand-over refused (409 NOT_PAID)");

    // WhatsApp click-to-chat: nothing until the seller opts in; then a wa.me link with the item and the TagiFi link
    const before = (await api("GET", `/api/account?op=contact&item=${item.toBase58()}`, undefined, authD)).json;
    assert(before.ok && before.available === false && !before.url, `no contact before the opt-in ${JSON.stringify(before)}`);
    const optIn = await api("POST", "/api/account?op=update", { whatsappOptIn: true }, authC);
    assert(optIn.status === 200 && optIn.json.account.whatsappOptIn === true, `opt-in ${JSON.stringify(optIn.json)}`);
    const itemChat = (await api("GET", `/api/account?op=contact&item=${item.toBase58()}`, undefined, authD)).json;
    assert(itemChat.available && itemChat.url.startsWith("https://wa.me/254711000001?text=") && itemChat.text.includes("Boda boda") && itemChat.text.includes(`#/item?a=${item.toBase58()}`), `item contact ${JSON.stringify(itemChat)}`);
    const orderChat = (await api("GET", `/api/orders?op=contact&id=${encodeURIComponent(order.id)}`, undefined, authD)).json;
    assert(orderChat.available && orderChat.with === "seller" && orderChat.url.startsWith("https://wa.me/254711000001?"), `order contact ${JSON.stringify(orderChat)}`);
    const sellerChat = (await api("GET", `/api/orders?op=contact&id=${encodeURIComponent(order.id)}`, undefined, authC)).json;
    assert(sellerChat.ok && sellerChat.available === false, `the buyer did not opt in ${JSON.stringify(sellerChat)}`);
    log("WhatsApp chat: no link before the seller opted in; then a wa.me link for the buyer (item page and order); none to the buyer, who did not opt in");
  }
  let pin = "";
  if (!MPESA) {
    // --- wallet to wallet (the default): M-Pesa is off; D pays with USDC from the wallet, verified on chain ---
    const off = await api("POST", "/api/mpesa/stk", { sale: salePda(item).toBase58(), buyer: D.publicKey.toBase58(), phone: "0712345678", amountKes: 1 });
    assert(off.status === 503 && off.json.code === "MPESA_DISABLED", `M-Pesa must be off, got ${JSON.stringify(off.json)}`);
    await spl.createAssociatedTokenAccountIdempotent(conn, admin, usdc, D.publicKey);
    await spl.mintTo(conn, admin, usdc, spl.getAssociatedTokenAddressSync(usdc, D.publicKey), admin, 10_000_000);
    if (orders) {
      const claim = await api("POST", "/api/orders?op=paid", { id: order.id }, authD);
      assert(claim.status === 409 && claim.json.code === "NOT_PAID", `"I paid" without a purchase on chain must be refused, got ${JSON.stringify(claim.json)}`);
    }
    log("M-Pesa off (503 MPESA_DISABLED); D got 10 test USDC; the buyer's word alone does not mark the order paid (409 NOT_PAID)");
    const buyD = await tap(chip, "Buy", D.publicKey.toBase58(), item.toBase58());
    await send(ixs.buyWithUsdc(D.publicKey, item, buyD, usdc, PRICE_USDC), [D]);
    it = await program.account.item.fetch(item);
    assert(it.owner.equals(D.publicKey), "owner should be D");
    log(`buy_with_usdc by D at the door (reserved buyer, delivery window): owner D`);
    if (orders) {
      order = (await orderOp("get", authD, undefined, `&id=${encodeURIComponent(order.id)}`)).order;
      const record = xferPda(item, it.transferCount - 1).toBase58();
      assert(order.state === "completed" && order.payment?.method === "usdc" && order.payment?.record === record && /^\d{4}$/.test(order.pin ?? ""), `order after buy_with_usdc ${JSON.stringify(order)}`);
      pin = order.pin;
      const view = (await api("GET", "/api/orders?op=courier", undefined, { "x-courier-token": courierToken })).json;
      assert(view.label === "PAID - hand over" && view.pin === pin, `courier view after payment ${JSON.stringify(view)}`);
      log(`order PAID and completed from chain (the TransferRecord ${record.slice(0, 8)}.. is D's buy_with_usdc); the courier sees 'PAID - hand over' and the PIN`);
    }
  } else {
    const stkReq = { sale: salePda(item).toBase58(), buyer: D.publicKey.toBase58(), phone: "0712345678", amountKes: Number(PRICE_KES) };
    const noTap = await api("POST", "/api/mpesa/stk", stkReq);
    assert(noTap.status === 400 && noTap.json.code === "NEED_TAP", `an STK push without a tap must be refused, got ${JSON.stringify(noTap.json)}`);
    // the buyer taps first; the same Buy tap gates the STK push and later completes the sale
    const buy2 = await tap(chip, "Buy", D.publicKey.toBase58(), item.toBase58());
    const bad = await api("POST", "/api/mpesa/stk", { ...stkReq, amountKes: 1, tap: buy2.attestation });
    assert(bad.status === 400 && bad.json.code === "PRICE_MISMATCH", `wrong amount must be refused, got ${JSON.stringify(bad.json)}`);
    const stk = await api("POST", "/api/mpesa/stk", { ...stkReq, tap: buy2.attestation });
    assert(stk.status === 200 && stk.json.mock === true, `stk ${JSON.stringify(stk.json)}`);
    log(`M-Pesa STK push (mock) with the buyer's Buy tap -> ${stk.json.checkoutRequestId.slice(0, 16)}..., polling (no tap / wrong amount refused)`);
    let st: any = { status: "pending" };
    const t0 = Date.now();
    while (st.status === "pending" && Date.now() - t0 < 30_000) {
      await sleep(1500);
      st = (await api("GET", `/api/mpesa/status?id=${encodeURIComponent(stk.json.checkoutRequestId)}`)).json;
    }
    assert(st.status === "paid" && st.attestation && st.receipt, `M-Pesa not paid: ${JSON.stringify(st)}`);
    log(`M-Pesa paid after ${((Date.now() - t0) / 1000).toFixed(1)}s, receipt ${st.receipt}`);
    if (orders) {
      // the STK push was attached to the order: it turns PAID without the buyer reporting it
      order = (await orderOp("get", authD, undefined, `&id=${encodeURIComponent(order.id)}`)).order;
      assert(order.state === "paid" && order.payment?.receipt === st.receipt && /^\d{4}$/.test(order.pin ?? ""), `order after M-Pesa ${JSON.stringify(order)}`);
      pin = order.pin;
      const view = (await api("GET", "/api/orders?op=courier", undefined, { "x-courier-token": courierToken })).json;
      assert(view.label === "PAID - hand over" && view.pin === pin, `courier view after payment ${JSON.stringify(view)}`);
      const notYet = await api("POST", "/api/orders?op=complete", { id: order.id }, authD);
      assert(notYet.status === 409 && notYet.json.code === "NOT_TRANSFERRED", `complete needs the on-chain transfer, got ${JSON.stringify(notYet.json)}`);
      log("order PAID from the M-Pesa status; the courier now sees 'PAID - hand over' and the dropoff PIN; complete refused before the transfer (409 NOT_TRANSFERRED)");
    }
    await send(ixs.completeMpesaSale(D.publicKey, item, buy2, st.attestation), [D]);
    it = await program.account.item.fetch(item);
    assert(it.owner.equals(D.publicKey), "owner should be D");
    log("complete_mpesa_sale by D (tap attestation + payment attestation): owner D");
  }
  if (orders) {
    order = (await orderOp("complete", authD, { id: order.id })).order;
    assert(order.state === "completed", `completed ${JSON.stringify(order)}`);
    const handed = (await api("POST", "/api/orders?op=handover", { pin }, { "x-courier-token": courierToken })).json;
    assert(handed.label === "Delivered" && handed.state === "delivered", `hand-over ${JSON.stringify(handed)}`);
    const sellerView = (await orderOp("get", authC, undefined, `&id=${encodeURIComponent(order.id)}`)).order;
    // an M-Pesa sale is paid out to the seller (mock B2C); a wallet sale already paid the seller's wallet on chain
    assert(sellerView.state === "delivered" && (MPESA ? sellerView.payout?.status === "simulated" : sellerView.payout === undefined), `seller view ${JSON.stringify(sellerView)}`);
    const msgs = (await api("GET", "/api/account?op=inbox", undefined, authC)).json.messages as Array<{ event: string }>;
    for (const ev of ["order_created", "at_door", "paid", "completed", "delivered"]) assert(msgs.some((m) => m.event === ev), `seller notified: ${ev}`);
    log(`order completed from chain (owner D), handed over with the PIN: delivered; payout ${sellerView.payout?.status ?? "none (USDC went to the seller's wallet)"}; seller notified (${msgs.length} messages)`);
  } else log("order steps skipped (the API has no accounts or no simulated courier)");

  // --- history ---
  const kinds: string[] = [];
  for (let i = 0; i < it.transferCount; i++) kinds.push(Object.keys((await program.account.transferRecord.fetch(xferPda(item, i))).kind)[0]);
  assert(kinds.join(",") === `register,gift,gift,gift,saleUsdc,${MPESA ? "saleMpesa" : "saleUsdc"}`, `history ${kinds}`);
  log(`ownership history: ${kinds.join(" -> ")}`);

  // --- stolen: closes the open sale, blocks everything ---
  await send(ixs.listForSale(D.publicKey, item, inPerson(await tap(chip, "Sell", D.publicKey.toBase58(), item.toBase58()), PRICE_USDC, 0n)), [D]);
  const sellBeforeTheft = await tap(chip, "Sell", D.publicKey.toBase58(), item.toBase58()); // fresh and unused
  await send(ixs.reportStolen(D.publicKey, item, "OB/12/2026"), [D]);
  it = await program.account.item.fetch(item);
  assert((await status(item)) === "stolen" && Buffer.from(it.stolenReportHash).equals(sha("OB/12/2026")), "stolen + OB hash");
  assert((await conn.getAccountInfo(salePda(item))) === null, "report_stolen must close the open sale");
  chk = await tap(chip, "Check");
  assert(chk.exists, "Check still verifies the chip");
  log("report_stolen by D -> open sale closed, Check shows STOLEN (red)");
  const stolenTap = await api("POST", "/api/tap", { url: await simTap(chip), action: "Buy", actor: C.publicKey.toBase58() });
  assert(stolenTap.status === 409 && stolenTap.json.code === "ITEM_STOLEN", `API must refuse Buy taps for stolen items: ${JSON.stringify(stolenTap.json)}`);
  const stolenSell = await api("POST", "/api/tap", { url: await simTap(chip), action: "Sell", actor: D.publicKey.toBase58() });
  assert(stolenSell.status === 409 && stolenSell.json.code === "ITEM_STOLEN", `API must refuse Sell taps for stolen items: ${JSON.stringify(stolenSell.json)}`);
  await expectFail(send(ixs.relist(D.publicKey, item, inPerson(sellBeforeTheft, PRICE_USDC, 0n)), [D]), "relisting a stolen item (sale closed)", /AccountNotInitialized|not initialized|0xbc4/i);
  await expectFail(send(ixs.listForSale(D.publicKey, item, inPerson(sellBeforeTheft, PRICE_USDC, 0n)), [D]), "listing a stolen item", "ItemStolen");
  await expectFail(send(ixs.transferItem(D.publicKey, item, A.publicKey, chk), [D]), "transferring a stolen item", "ItemStolen");
  log("stolen item: API refuses Buy/Sell taps; list_for_sale (even with a Sell tap from before the theft) and transfer_item rejected (ItemStolen)");

  // --- recover ---
  await send(ixs.markRecovered(D.publicKey, item), [D]);
  assert((await status(item)) === "active", "recovered");
  await tap(chip, "Check");
  log("mark_recovered by D -> Check shows GENUINE again");

  console.log("\nE2E PASS: all steps succeeded");
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error("\nE2E FAIL:", e?.message ?? e);
    if (e?.logs) console.error(e.logs.join("\n"));
    process.exit(1);
  },
);
