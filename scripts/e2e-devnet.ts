/**
 * Halisi end-to-end check of the DEPLOYED system: the devnet program and the production API (simulator on: virtual
 * chips; Upstash store). Two payment modes, as the API's /api/health reports them:
 *   - mode.mpesa 'off' (the default, wallet to wallet in USDC only): step 8 is the in-person two-tap sale as far as it
 *     goes without USDC: the seller's Sell tap + list_for_sale (in-person window, open to anyone), the listing as the
 *     program, the API (/api/tap) and the app's readers see it, the buyer's Buy tap, buy_with_usdc by a buyer who
 *     holds no USDC (refused before signing without a token account; with an empty one the program accepts every
 *     check and the token transfer fails for lack of USDC), /api/mpesa answering 503 MPESA_DISABLED, then
 *     cancel_sale. Ownership stays with the seller.
 *   - mode.mpesa 'mock' (PAYMENTS_MPESA=1): step 8 sells B -> C through mock M-Pesa (STK push, status,
 *     complete_mpesa_sale).
 *
 *   pnpm e2e:devnet            (= cd app && pnpm exec tsx ../scripts/e2e-devnet.ts)
 *   pnpm e2e:devnet sweep      (only return the test wallets' SOL to the admin key, closing what a run left open)
 *
 * Env: RPC_URL (default https://api.devnet.solana.com), API_URL (default https://halisi-five.vercel.app),
 *      ADMIN_KEYPAIR (default ~/.config/solana/id.json: the config admin; it approves the issuer and funds the wallets),
 *      E2E_WALLET_DIR (test wallet secret keys + run state, outside the repo; default <os tmpdir>/halisi-e2e-devnet-wallets),
 *      E2E_FRESH=1 (after a completed run: register another demo item), E2E_SKIP_NEGATIVE=1 (skip the refusal checks),
 *      API_BUDGET (max production API calls per run state, default 43; a wallet-only run makes about 25).
 *
 * Like e2e-local.ts, every transaction is built with the app's own instruction builders (app/src/lib/ixs.ts), taps
 * are parsed with app/src/lib/chip.ts, program errors are named with app/src/lib/errors.ts and listings are read with
 * the app's own readers (app/src/lib/chain/queries.ts, model.ts, selectors.ts). Records created here are permanent
 * and public (the app's ledger shows them), so the names are demo names and an interrupted run resumes from its state
 * file instead of creating duplicates. The test wallets are funded only by capped transfers from the admin key and
 * swept back to it at the end. No airdrops and no USDC is minted or sent: no buy_with_usdc can succeed (the config
 * uses Circle's devnet USDC and the test wallets hold none). The buyer's empty USDC token account, created only to
 * reach the program's token transfer, is closed again (its rent goes back before the sweep).
 */
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const req = createRequire(path.join(root, "app", "package.json"));
const anchor = req("@anchor-lang/core");
const web3 = req("@solana/web3.js");
const spl = req("@solana/spl-token");
const { Program, AnchorProvider, Wallet } = anchor;
const { Connection, Keypair, PublicKey, Transaction, SystemProgram, LAMPORTS_PER_SOL } = web3;
const bs58 = anchor.utils.bytes.bs58;
const appLib = (f: string) => import(pathToFileURL(path.join(root, "app/src/lib", f)).href);
// app modules, loaded in main()
let ixs: any, detectErrorName: any, friendlyError: any, chipQuery: any, receiptHashOf: any, saleSecondsLeft: any, SALE_WINDOW_SECS: number;
let configPda: any, issuerPda: any, itemPda: any, xferPda: any, salePda: any, receiptPda: any, programDataPda: any;
let fetchItemBundle: any, toSale: any, listedItems: any, saleOpen: any, buyerAllowed: any;
/** Set in step 1 from /api/health: true = mock M-Pesa sale in step 8, false = wallet-only (USDC) two-tap sale. */
let MPESA = false;

const RPC_URL = process.env.RPC_URL ?? "https://api.devnet.solana.com";
const API_URL = (process.env.API_URL ?? "https://halisi-five.vercel.app").replace(/\/+$/, "");
const DEVNET_USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const WALLET_DIR = path.resolve(process.env.E2E_WALLET_DIR ?? path.join(os.tmpdir(), "halisi-e2e-devnet-wallets"));
const STATE_FILE = path.join(WALLET_DIR, "state.json");
const RESULT_FILE = path.join(WALLET_DIR, "result.json");
const API_BUDGET = Number(process.env.API_BUDGET ?? 43); // +4 for the seller's Sell tap (sim/tap + tap) of the two-tap sale
const NEGATIVE = process.env.E2E_SKIP_NEGATIVE !== "1";

// Permanent public devnet records: demo names only.
const ISSUER_NAME = "Halisi Demo Issuer";
const ITEM = { label: "Demo: TVS HLX 125 motorbike", name: "Demo: TVS HLX 125 motorbike", category: "motorbike", serial: "DEMO-ENG-0001" };
const POLICE_REF = "OB/DEMO/2026"; // stored on-chain only as its SHA-256
const PRICE_KES = 145_000n; // mock M-Pesa sale
const PRICE_USDC = 1_120_000_000n; // 1,120 USDC (6 decimals): the wallet-only listing, never paid
const PHONE = "0712345678"; // mock M-Pesa: no prompt is sent anywhere (wallet-only: the API refuses before reading it)
/** 8 discriminator + item 32 + seller 32 + price_usdc 8 + price_kes 8 + created_ts 8 + bump 1 + window_secs 8 + reserved_buyer 32. */
const SALE_ACCOUNT_LEN = 137;

// Funding: SystemProgram transfers from the admin key only, capped.
const SOL = LAMPORTS_PER_SOL;
const MAX_PER_WALLET = 0.06 * SOL;
const MAX_TOTAL = 0.25 * SOL;
const TX_FEE = 5000;
type WName = "issuer" | "A" | "B" | "C";
const WALLETS: WName[] = ["issuer", "A", "B", "C"];
/** Balance a wallet is topped up to, and the least it needs for the steps it still signs (rent + fees + 0.00089 reserve). */
const TARGET: Record<WName, number> = { issuer: 0.01 * SOL, A: 0.005 * SOL, B: 0.005 * SOL, C: 0.007 * SOL };
const NEED: Record<WName, number> = { issuer: 0.0075 * SOL, A: 0.003 * SOL, B: 0.003 * SOL, C: 0.0045 * SOL };
/**
 * Wallet-only, C first pays the rent of its own empty USDC account (0.00204 SOL, returned when it is closed) and must
 * still cover the refused purchase's simulation (seller's USDC account + TransferRecord rent, 0.00392 SOL).
 */
const needOf = (n: WName) => NEED[n] + (n === "C" && !MPESA ? 0.0016 * SOL : 0);
/** The last step each wallet signs in. */
const LAST_STEP: Record<WName, number> = { issuer: 4, A: 6, B: 8, C: 8 };

const idl = JSON.parse(fs.readFileSync(path.join(root, "app/src/program/idl/halisi.json"), "utf8"));
const conn = new Connection(RPC_URL, "confirmed");
const keyPath = process.env.ADMIN_KEYPAIR ?? path.join(os.homedir(), ".config/solana/id.json");
const admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(keyPath, "utf8"))));
const program: any = new Program(idl, new AnchorProvider(conn, new Wallet(admin), { commitment: "confirmed" }));

const sha = (s: string) => createHash("sha256").update(s).digest();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sol = (l: number) => `${(l / SOL).toFixed(6)} SOL`;
const short = (k: any) => `${k.toBase58().slice(0, 8)}..`;
const tx = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
function assert(c: unknown, m: string): asserts c {
  if (!c) throw new Error("ASSERT: " + m);
}

// ---------------------------------------------------------------- run state (resumable; never holds secrets)
interface StepRec {
  name: string;
  ok: boolean;
  detail: string;
}
interface State {
  version: 1;
  startedAt: string;
  completed: boolean;
  adminBeforeLamports?: number;
  adminAfterLamports?: number;
  apiCalls: number;
  funded: Partial<Record<WName, number>>;
  chip?: { uid: string; chipHash: string; label: string };
  steps: Record<string, StepRec>;
  signatures: { step: number; label: string; sig: string }[];
  records: Record<string, string>;
  notes: string[];
}
const newState = (): State => ({
  version: 1, startedAt: new Date().toISOString(), completed: false, apiCalls: 0, funded: {}, steps: {}, signatures: [], records: {}, notes: [],
});
let state: State = newState();
const saveState = () => fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });

let curStep = 0;
let sub = 0;
const log = (m: string) => console.log(`  [${curStep}.${++sub}] ${m}`);
const done = (n: number) => !!state.steps[n]?.ok;

async function step(n: number, name: string, fn: () => Promise<string>, opts: { always?: boolean } = {}) {
  curStep = n;
  sub = 0;
  console.log(`\n== Step ${n}: ${name}`);
  if (!opts.always && done(n)) {
    console.log(`  (already done in an earlier run) ${state.steps[n].detail}`);
    return;
  }
  try {
    const detail = await fn();
    state.steps[n] = { name, ok: true, detail };
    saveState();
    console.log(`  OK: ${detail}`);
  } catch (e: any) {
    state.steps[n] = { name, ok: false, detail: String(e?.message ?? e).slice(0, 600) };
    saveState();
    throw e;
  }
}

// ---------------------------------------------------------------- wallets
function loadOrCreate(name: WName): any {
  const f = path.join(WALLET_DIR, `${name}.json`);
  if (fs.existsSync(f)) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(f, "utf8"))));
  const kp = Keypair.generate();
  fs.writeFileSync(f, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 }); // secret key: file only, never printed
  return kp;
}

// ---------------------------------------------------------------- RPC with bounded retries
const PROGRAM_ERR = /custom program error|Error processing Instruction|AnchorError|insufficient (funds|lamports)|InstructionError/i;
const TRANSIENT = /\b(429|502|503|504)\b|too many requests|blockhash not found|block height exceeded|fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|timed? ?out|network/i;

async function rpc(what: string, fn: () => Promise<any>, tries = 5): Promise<any> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e: any) {
      const m = String(e?.message ?? e);
      if (i >= tries || PROGRAM_ERR.test(m) || !TRANSIENT.test(m)) throw e;
      const wait = 1000 * 2 ** (i - 1);
      console.log(`     (rpc ${what}: ${m.slice(0, 90)}; retry ${i}/${tries - 1} in ${wait / 1000}s)`);
      await sleep(wait);
    }
  }
}

const balance = (pk: any): Promise<number> => rpc("getBalance", () => conn.getBalance(pk, "confirmed"));
const fetchItem = (item: any) => rpc("fetch item", () => program.account.item.fetch(item));
const fetchNullable = (acct: string, key: any) => rpc(`fetch ${acct}`, () => program.account[acct].fetchNullable(key));
const statusOf = (it: any) => Object.keys(it.status)[0];

/** `owner`'s associated token account for the config's USDC (Circle devnet USDC), under whichever program owns the mint. */
async function usdcAccountOf(owner: any): Promise<{ ata: any; tokenProgram: any; exists: boolean; amount: bigint }> {
  const mint = new PublicKey(DEVNET_USDC);
  const mi = await rpc("usdc mint", () => conn.getAccountInfo(mint));
  assert(mi, "the USDC mint does not exist on this cluster");
  const tokenProgram = mi.owner.equals(spl.TOKEN_2022_PROGRAM_ID) ? spl.TOKEN_2022_PROGRAM_ID : spl.TOKEN_PROGRAM_ID;
  const ata = spl.getAssociatedTokenAddressSync(mint, owner, true, tokenProgram);
  const info = await rpc("usdc account", () => conn.getAccountInfo(ata));
  return { ata, tokenProgram, exists: !!info, amount: info ? BigInt(spl.unpackAccount(ata, info, tokenProgram).amount) : 0n };
}

/** Close `kp`'s USDC account if it exists and is empty (its rent goes back to `kp`). */
async function closeEmptyUsdc(kp: any): Promise<string | null> {
  const u = await usdcAccountOf(kp.publicKey);
  if (!u.exists) return null;
  if (u.amount !== 0n) return `USDC account ${u.ata.toBase58()} holds ${u.amount} base units: left open`;
  const before = await balance(kp.publicKey);
  if (before < TX_FEE) return `USDC account ${u.ata.toBase58()} left open (no SOL for the fee)`;
  await send("close the empty USDC account (rent back)", [spl.createCloseAccountInstruction(u.ata, kp.publicKey, kp.publicKey, [], u.tokenProgram)], [kp]);
  const t0 = Date.now();
  while ((await rpc("usdc account", () => conn.getAccountInfo(u.ata))) !== null) {
    assert(Date.now() - t0 < 20_000, "the USDC account should be closed (still there after 20 s)");
    await sleep(2000);
  }
  return `empty USDC account ${short(u.ata)} closed (+${sol((await balance(kp.publicKey)) - before)} rent back)`;
}

/** Re-read the item until `pred` holds (a load-balanced RPC node can lag a few slots behind the one that confirmed). */
async function itemUntil(item: any, pred: (it: any) => boolean, what: string): Promise<any> {
  const t0 = Date.now();
  for (;;) {
    const it = await fetchNullable("item", item);
    if (it && pred(it)) return it;
    if (Date.now() - t0 > 20_000) throw new Error(`ASSERT: ${what} (still false after 20 s)`);
    await sleep(2000);
  }
}

async function errLogs(e: any): Promise<string[]> {
  if (Array.isArray(e?.logs)) return e.logs;
  if (Array.isArray(e?.transactionLogs)) return e.transactionLogs;
  if (typeof e?.getLogs === "function") return (await e.getLogs(conn).catch(() => [])) ?? [];
  return [];
}

function txFailure(label: string, msg: string, logs: string[], sig?: string): Error {
  const name = detectErrorName(undefined, logs, msg);
  const err: any = new Error(`${label} failed${name ? ` (${name})` : ""}${sig ? ` [${sig}]` : ""}: ${msg.slice(0, 400)}`);
  err.logs = logs;
  return err;
}

/** Poll (no websocket) until the signature is confirmed, or its blockhash has expired without it landing. */
async function waitConfirmed(sig: string, lastValid: number): Promise<"expired" | { err: unknown }> {
  const t0 = Date.now();
  while (Date.now() - t0 < 150_000) {
    await sleep(1500);
    const v = (await rpc("getSignatureStatuses", () => conn.getSignatureStatuses([sig])).catch(() => null))?.value?.[0];
    if (v && (v.confirmationStatus === "confirmed" || v.confirmationStatus === "finalized")) return { err: v.err };
    if (Date.now() - t0 > 40_000) {
      const h = await rpc("getBlockHeight", () => conn.getBlockHeight("confirmed")).catch(() => 0);
      if (h > lastValid) {
        const w = (await conn.getSignatureStatuses([sig], { searchTransactionHistory: true }).catch(() => null))?.value?.[0];
        if (w?.confirmationStatus) return { err: w.err };
        return "expired";
      }
    }
  }
  throw new Error(`${sig}: not confirmed after 150 s and the blockhash has not expired yet; check it on the explorer before rerunning`);
}

/** Send instructions built by the app; the first signer pays. Retries only transient RPC failures, never twice-lands. */
async function send(label: string, ixList: Promise<any[]> | any[], signers: any[]): Promise<string> {
  const list = await ixList;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const { blockhash, lastValidBlockHeight } = await rpc("getLatestBlockhash", () => conn.getLatestBlockhash("confirmed"));
    const t = new Transaction({ feePayer: signers[0].publicKey, blockhash, lastValidBlockHeight }).add(...list);
    t.sign(...signers);
    const sig: string = bs58.encode(t.signature);
    try {
      await conn.sendRawTransaction(t.serialize(), { preflightCommitment: "confirmed", maxRetries: 5 });
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      const logs = await errLogs(e);
      if (attempt < 4 && !PROGRAM_ERR.test(msg) && TRANSIENT.test(msg)) {
        console.log(`     (${label}: ${msg.slice(0, 90)}; resend ${attempt}/3)`);
        await sleep(1500 * attempt);
        continue;
      }
      throw txFailure(label, msg, logs);
    }
    const r = await waitConfirmed(sig, lastValidBlockHeight);
    if (r === "expired") {
      console.log(`     (${label}: blockhash expired before it landed; resend ${attempt}/3)`);
      continue;
    }
    if (r.err) {
      const got = await rpc("getTransaction", () => conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 })).catch(() => null);
      throw txFailure(label, JSON.stringify(r.err), got?.meta?.logMessages ?? [], sig);
    }
    state.signatures.push({ step: curStep, label, sig });
    saveState();
    log(`${label}: ${tx(sig)}`);
    return sig;
  }
  throw new Error(`${label}: not confirmed after 4 attempts`);
}

/** Wait until the tx is finalized, so the API's RPC (possibly another provider) surely sees it at "confirmed". */
async function waitFinalized(sig: string) {
  const t0 = Date.now();
  while (Date.now() - t0 < 90_000) {
    const v = (await rpc("getSignatureStatuses", () => conn.getSignatureStatuses([sig])).catch(() => null))?.value?.[0];
    if (v?.confirmationStatus === "finalized") return;
    await sleep(2500);
  }
  throw new Error(`${sig}: not finalized after 90 s`);
}

// ---------------------------------------------------------------- production API (counted; no blind retries)
async function api(method: string, p: string, body?: unknown): Promise<{ status: number; json: any }> {
  if (state.apiCalls >= API_BUDGET) throw new Error(`production API budget reached (${API_BUDGET} calls); not calling ${method} ${p}`);
  state.apiCalls++;
  saveState();
  let r: Response;
  try {
    r = await fetch(API_URL + p, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e: any) {
    throw new Error(`${method} ${p.split("?")[0]}: network error ${e?.message ?? e}`);
  }
  return { status: r.status, json: await r.json().catch(() => ({})) };
}
const apiErr = (r: { status: number; json: any }) => `${r.status} ${r.json?.code ?? ""} ${r.json?.error ?? ""}`.trim();

const simTap = async (uid: string): Promise<string> => {
  const t = await api("POST", "/api/sim/tap", { uid });
  assert(t.status === 200 && typeof t.json.url === "string", `sim/tap: ${apiErr(t)}`);
  return t.json.url;
};
/** Verify a tap the way the app does: it sends the chip query string (chipQuery), not the full URL. */
async function tapUrl(url: string, action: string, actor?: string, item?: string) {
  const q = chipQuery(url);
  assert(q, `chipQuery could not parse the chip URL`);
  const r = await api("POST", "/api/tap", { url: q, action, actor, item });
  assert(r.status === 200, `tap ${action}: ${apiErr(r)}`);
  return { url, ...r.json };
}
const tap = async (uid: string, action: string, actor?: string, item?: string) => tapUrl(await simTap(uid), action, actor, item);

// ---------------------------------------------------------------- main
async function main() {
  ixs = (await appLib("ixs.ts")).halisiIxs(program);
  ({ detectErrorName, friendlyError } = await appLib("errors.ts"));
  ({ chipQuery } = await appLib("chip.ts"));
  ({ receiptHashOf } = await appLib("attest.ts"));
  ({ saleSecondsLeft, saleOpen, buyerAllowed, SALE_WINDOW_SECS } = await appLib("sale.ts"));
  ({ configPda, issuerPda, itemPda, xferPda, salePda, receiptPda, programDataPda } = await appLib("pdas.ts"));
  // the readers behind the app's pages: the tap result / item page (fetchItemBundle) and the shared poll (sale.all)
  ({ fetchItemBundle } = await appLib("chain/queries.ts"));
  ({ toSale } = await appLib("model.ts"));
  ({ listedItems } = await appLib("selectors.ts"));

  fs.mkdirSync(WALLET_DIR, { recursive: true, mode: 0o700 });
  if (fs.existsSync(STATE_FILE)) state = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
  const sweepOnly = process.argv[2] === "sweep";
  if (!sweepOnly && state.completed) {
    if (process.env.E2E_FRESH !== "1") {
      console.log(`A completed run is recorded in ${STATE_FILE}.\nSet E2E_FRESH=1 to register another demo item (new permanent devnet records), or run "sweep".`);
      return "nothing to do";
    }
    fs.renameSync(STATE_FILE, path.join(WALLET_DIR, `state-${Date.now()}.json`));
    state = newState();
  }
  saveState();

  console.log(`Halisi devnet e2e | rpc ${RPC_URL} | api ${API_URL} | program ${program.programId.toBase58()}`);
  console.log(`admin ${admin.publicKey.toBase58()} | wallets ${WALLET_DIR} | api calls so far ${state.apiCalls}/${API_BUDGET}`);
  const W = Object.fromEntries(WALLETS.map((n) => [n, loadOrCreate(n)])) as Record<WName, any>;
  const adminNow = await balance(admin.publicKey);
  state.adminBeforeLamports ??= adminNow;
  saveState();
  console.log(`admin balance now ${sol(adminNow)} (at the start of this run state: ${sol(state.adminBeforeLamports!)})`);

  if (sweepOnly) {
    console.log(await sweep(W));
    return "sweep done";
  }

  // 1. -------------------------------------------------------------------------------------------
  let tapVerifier: any, oracle: any;
  await step(1, "API health and on-chain config", async () => {
    const h = await api("GET", "/api/health");
    assert(h.status === 200 && h.json.ok === true, `health: ${apiErr(h)}`);
    const j = h.json;
    log(`health: mpesa=${j.mode?.mpesa} store=${j.mode?.store} db=${j.db?.kind}/${j.db?.ok ? "ok" : `not ok ${j.db?.code ?? ""}`} sim=${j.sim} deployed=${j.deployed} problems=${JSON.stringify(j.problems)}`);
    if (j.warnings?.length) log(`warnings: ${j.warnings.join(" | ")}`);
    assert(Array.isArray(j.problems) && j.problems.length === 0, `API config problems: ${JSON.stringify(j.problems)}`);
    assert(j.mode?.store === "upstash", `store must be upstash, got ${j.mode?.store}`);
    assert(j.db?.ok === true, `database not usable: ${JSON.stringify(j.db)}`);
    assert(j.program === program.programId.toBase58(), `API program id ${j.program} != IDL ${program.programId.toBase58()}`);
    assert(j.sim === true, "this check needs the simulator on (virtual chips)");
    // wallet to wallet only (the default: step 8 = the two-tap USDC listing), or mock M-Pesa (step 8 = an M-Pesa sale)
    MPESA = j.mode?.mpesa === "mock";
    assert(MPESA || j.mode?.mpesa === "off", `the API must run wallet-only (mpesa off) or with mock M-Pesa, got mpesa=${j.mode?.mpesa}`);
    assert(j.deployed === true, "API should report deployed=true");
    tapVerifier = new PublicKey(j.tapVerifier);
    oracle = new PublicKey(j.paymentOracle);

    const progInfo = await rpc("program account", () => conn.getAccountInfo(program.programId));
    assert(progInfo?.executable, "program account is not executable on this cluster");
    const pd = await rpc("programdata", () => conn.getAccountInfo(programDataPda()));
    const upgradeAuth = pd && pd.data[12] === 1 ? new PublicKey(pd.data.subarray(13, 45)) : null;
    // ProgramData: tag u32 | last deploy slot u64 | Option<authority> (1 + 32) | ELF, zero-padded to the allocation
    let bytesNote = "";
    const soPath = path.join(root, "anchor/target/deploy/halisi.so");
    if (pd && fs.existsSync(soPath)) {
      const so = fs.readFileSync(soPath);
      const elf = pd.data.subarray(45);
      const same = elf.length >= so.length && elf.subarray(0, so.length).equals(so) && elf.subarray(so.length).every((b: number) => b === 0);
      assert(same, `the deployed program is not anchor/target/deploy/halisi.so (sha256 ${createHash("sha256").update(so).digest("hex").slice(0, 16)}..)`);
      bytesNote = `; deployed bytes == anchor/target/deploy/halisi.so (${so.length} bytes, sha256 ${createHash("sha256").update(so).digest("hex").slice(0, 16)}..), last deployed at slot ${pd.data.readBigUInt64LE(4)}`;
      log(`program${bytesNote.slice(1)}`);
    }
    const c = await fetchNullable("config", configPda());
    assert(c, "config is not initialised");
    assert(c.tapVerifier.equals(tapVerifier), `config.tapVerifier ${c.tapVerifier.toBase58()} != health ${tapVerifier.toBase58()}`);
    assert(c.paymentOracle.equals(oracle), `config.paymentOracle ${c.paymentOracle.toBase58()} != health ${oracle.toBase58()}`);
    assert(c.admin.equals(admin.publicKey), `config.admin ${c.admin.toBase58()} is not the admin key`);
    assert(c.usdcMint.toBase58() === DEVNET_USDC, `config.usdcMint ${c.usdcMint.toBase58()} is not Circle devnet USDC`);
    log(`config: admin=${short(c.admin)} tapVerifier=${short(c.tapVerifier)} oracle=${short(c.paymentOracle)} usdc=${short(c.usdcMint)} maxAge=${c.maxAttestationAgeSlots} slots; upgrade authority=${upgradeAuth ? short(upgradeAuth) : "none"}`);
    return `problems=[], store=upstash, db=${j.db.kind} ok, mpesa=${j.mode.mpesa}, sim on, program ${j.program} matches the IDL${bytesNote}; on-chain tapVerifier ${c.tapVerifier.toBase58()} and paymentOracle ${c.paymentOracle.toBase58()} equal the API's keys; admin = config admin${upgradeAuth?.equals(admin.publicKey) ? " = upgrade authority" : ""}; maxAge ${c.maxAttestationAgeSlots}`;
  }, { always: true });

  // 2. -------------------------------------------------------------------------------------------
  await step(2, "test wallets (saved outside the repo) funded by the admin key", async () => {
    const ixList: any[] = [];
    const plan: Partial<Record<WName, number>> = {};
    let total = Object.values(state.funded).reduce((a, b) => a + (b ?? 0), 0);
    for (const n of WALLETS) {
      const bal = await balance(W[n].publicKey);
      const needed = done(LAST_STEP[n]) ? 0 : needOf(n);
      log(`${n.padEnd(6)} ${W[n].publicKey.toBase58()} balance ${sol(bal)} (needs ${sol(needed)})`);
      if (bal >= needed) continue;
      const amt = TARGET[n] - bal;
      assert(amt > 0 && (state.funded[n] ?? 0) + amt <= MAX_PER_WALLET, `funding ${n} would exceed ${sol(MAX_PER_WALLET)} per wallet`);
      assert(total + amt <= MAX_TOTAL, `funding would exceed ${sol(MAX_TOTAL)} in total`);
      total += amt;
      plan[n] = amt;
      ixList.push(SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: W[n].publicKey, lamports: amt }));
    }
    if (ixList.length) {
      await send(`fund ${Object.entries(plan).map(([n, a]) => `${n} ${sol(a!)}`).join(", ")}`, ixList, [admin]);
      for (const [n, a] of Object.entries(plan)) state.funded[n as WName] = (state.funded[n as WName] ?? 0) + a!;
      saveState();
    }
    const funded = Object.entries(state.funded).map(([n, a]) => `${n} ${sol(a!)}`).join(", ");
    return `wallets issuer=${W.issuer.publicKey.toBase58()} A=${W.A.publicKey.toBase58()} B=${W.B.publicKey.toBase58()} C=${W.C.publicKey.toBase58()}; funded by admin transfers (cumulative): ${funded || "none needed"}; total ${sol(total)}`;
  }, { always: true });
  const [A, B, C, issuerKp] = [W.A, W.B, W.C, W.issuer];
  state.records.issuer = issuerPda(issuerKp.publicKey).toBase58();

  // 3. -------------------------------------------------------------------------------------------
  await step(3, `register_issuer "${ISSUER_NAME}" + approve_issuer by the admin`, async () => {
    const issuer = issuerPda(issuerKp.publicKey);
    let iss = await fetchNullable("issuer", issuer);
    if (!iss) {
      await send("register_issuer", ixs.registerIssuer(issuerKp.publicKey, ISSUER_NAME), [issuerKp]);
      iss = await fetchNullable("issuer", issuer);
    } else log(`issuer account already exists (${iss.approved ? "approved" : "pending"}): reused`);
    assert(iss && iss.name === ISSUER_NAME && iss.authority.equals(issuerKp.publicKey), "issuer account fields");
    if (!iss.approved) {
      await expectFail(send("approve_issuer by the issuer itself", ixs.approveIssuer(issuerKp.publicKey, issuerKp.publicKey, true), [issuerKp]), "approve by a non-admin", "Unauthorized");
      await send("approve_issuer", ixs.approveIssuer(admin.publicKey, issuerKp.publicKey, true), [admin]);
    }
    iss = await fetchNullable("issuer", issuer);
    assert(iss?.approved === true, "issuer should be approved");
    return `issuer PDA ${issuer.toBase58()} (authority ${issuerKp.publicKey.toBase58()}) "${iss.name}" approved=${iss.approved}${NEGATIVE ? "; self-approval refused (Unauthorized)" : ""}`;
  });

  // 4. -------------------------------------------------------------------------------------------
  let item: any;
  await step(4, "virtual chip -> Register tap -> register_item (owner A)", async () => {
    if (!state.chip) {
      const m = await api("POST", "/api/sim/chips", { label: ITEM.label });
      assert(m.status === 200 && m.json.uid && m.json.virtual === true, `sim/chips: ${apiErr(m)}`);
      state.chip = { uid: m.json.uid, chipHash: m.json.chipHash, label: m.json.label };
      saveState();
      log(`virtual chip minted: uid ${m.json.uid}, label "${m.json.label}"`);
    } else log(`virtual chip from the run state reused: uid ${state.chip.uid}`);
    item = itemPda(Buffer.from(state.chip.chipHash, "hex"));
    state.records.item = item.toBase58();
    saveState();
    let it = await fetchNullable("item", item);
    if (!it) {
      const reg = await tap(state.chip.uid, "Register", A.publicKey.toBase58());
      assert(reg.virtual === true && reg.secure === true && reg.exists === false, `register tap flags ${JSON.stringify({ v: reg.virtual, s: reg.secure, e: reg.exists })}`);
      assert(reg.item === item.toBase58() && reg.chipHash === state.chip.chipHash, "API item PDA / chip hash == app's");
      assert(reg.attestation.pubkey === tapVerifier.toBase58(), "tap attestation signed by the configured tap verifier");
      log(`Register tap verified by the API (counter ${reg.counter}, virtual, secure)`);
      await send(
        "register_item",
        ixs.registerItem(issuerKp.publicKey, { tap: reg, name: ITEM.name, category: ITEM.category, serial: ITEM.serial, owner: A.publicKey }),
        [issuerKp],
      );
      it = await itemUntil(item, () => true, "item exists");
      assert(it.lastCounter === reg.counter, "item.last_counter == the Register tap counter");
    } else log("item already registered on-chain: reused");
    assert(it.name === ITEM.name && it.category === ITEM.category, "item name/category");
    assert(Buffer.from(it.serialHash).equals(sha(ITEM.serial)), "app SHA-256 of the serial == node:crypto");
    assert(it.issuer.equals(issuerKp.publicKey), "item.issuer == issuer authority");
    assert(it.transferCount >= 1, "register wrote TransferRecord #0");
    const r0 = await fetchNullable("transferRecord", xferPda(item, 0));
    assert(r0 && Object.keys(r0.kind)[0] === "register" && r0.to.equals(A.publicKey), "TransferRecord #0 = register -> A");
    state.records.xfer0 = xferPda(item, 0).toBase58();
    return `item PDA ${item.toBase58()} "${it.name}" (${it.category}, serial hash of ${ITEM.serial}) registered by the issuer, first owner A; record #0 ${state.records.xfer0}`;
  });
  item ??= itemPda(Buffer.from(state.chip!.chipHash, "hex"));
  const uid = state.chip!.uid;
  const lastSig = () => state.signatures[state.signatures.length - 1]?.sig;

  // 5. -------------------------------------------------------------------------------------------
  await step(5, "fresh Check tap: genuine, owner A", async () => {
    if (lastSig()) await waitFinalized(lastSig()!); // the API must see the new item
    const chk = await tap(uid, "Check");
    assert(chk.exists === true && chk.item === item.toBase58(), `Check: exists=${chk.exists}`);
    const it = await fetchItem(item);
    const iss = await fetchNullable("issuer", issuerPda(it.issuer));
    assert(statusOf(it) === "active" && iss?.approved, "Check should show genuine (active, approved issuer)");
    assert(it.owner.equals(A.publicKey), `owner should be A, is ${it.owner.toBase58()}`);
    assert(chk.onChainLastCounter === it.lastCounter && chk.counter > it.lastCounter, "Check counter above the on-chain last_counter");
    return `GENUINE: "${it.name}" by "${iss.name}", status active, owner A, Check counter ${chk.counter} > on-chain ${it.lastCounter}, ${it.transferCount} history record(s)`;
  });

  // 6. -------------------------------------------------------------------------------------------
  await step(6, "transfer_item A -> B (hand-off tap: Check then Transfer with the same URL)", async () => {
    let it = await fetchItem(item);
    let replayNote = "";
    if (it.owner.equals(A.publicKey)) {
      const handoff = await simTap(uid);
      await tapUrl(handoff, "Check");
      const t = await tapUrl(handoff, "Transfer", B.publicKey.toBase58(), item.toBase58());
      log(`Transfer tap (counter ${t.counter}) issued for the URL that was first shown on the check page`);
      await send("transfer_item A -> B", ixs.transferItem(A.publicKey, item, B.publicKey, t), [A]);
      it = await itemUntil(item, (x) => x.owner.equals(B.publicKey), "owner should be B");
      if (NEGATIVE) {
        const replay = await api("POST", "/api/tap", { url: handoff, action: "Transfer", actor: A.publicKey.toBase58() });
        assert(replay.status === 409 && replay.json.code === "REPLAY", `replayed tap must be rejected, got ${apiErr(replay)}`);
        replayNote = "; replaying the spent tap URL -> 409 REPLAY (Upstash)";
        log("replayed tap URL rejected by the API (409 REPLAY)");
      }
    } else log(`owner is already ${short(it.owner)}: transfer landed in an earlier run`);
    assert(!it.owner.equals(A.publicKey), "owner moved away from A");
    const r1 = await fetchNullable("transferRecord", xferPda(item, 1));
    assert(r1 && Object.keys(r1.kind)[0] === "gift" && r1.from.equals(A.publicKey) && r1.to.equals(B.publicKey), "TransferRecord #1 = gift A -> B");
    state.records.xfer1 = xferPda(item, 1).toBase58();
    return `owner B; TransferRecord #1 ${state.records.xfer1} kind gift A -> B${replayNote}`;
  });

  // 7. -------------------------------------------------------------------------------------------
  await step(7, "report_stolen by B -> Check shows STOLEN -> mark_recovered", async () => {
    let it = await fetchItem(item);
    const notes: string[] = [];
    if (it.owner.equals(B.publicKey) && statusOf(it) === "active" && !(await fetchNullable("sale", salePda(item)))) {
      const sig = await send("report_stolen", ixs.reportStolen(B.publicKey, item, POLICE_REF), [B]);
      it = await itemUntil(item, (x) => statusOf(x) === "stolen", "status should be stolen");
      await waitFinalized(sig);
    }
    if (statusOf(it) === "stolen") {
      assert(Buffer.from(it.stolenReportHash).equals(sha(POLICE_REF)), "stolen_report_hash == sha256(police ref)");
      const chk = await tap(uid, "Check");
      assert(chk.exists === true, "Check still verifies the chip");
      notes.push(`Check tap verified (counter ${chk.counter}) and on-chain status = stolen`);
      log("Check tap verified; on-chain status STOLEN (the app shows red)");
      if (NEGATIVE) {
        const buy = await api("POST", "/api/tap", { url: chipQuery(await simTap(uid)), action: "Buy", actor: C.publicKey.toBase58() });
        assert(buy.status === 409 && buy.json.code === "ITEM_STOLEN", `API must refuse Buy taps for a stolen item, got ${apiErr(buy)}`);
        notes.push("Buy tap refused (409 ITEM_STOLEN)");
        log("API refuses a Buy tap for the stolen item (409 ITEM_STOLEN)");
      }
      const sig = await send("mark_recovered", ixs.markRecovered(B.publicKey, item), [B]);
      it = await itemUntil(item, (x) => statusOf(x) === "active", "status should be active again");
      await waitFinalized(sig);
    } else log("item already recovered in an earlier run");
    const chk2 = await tap(uid, "Check");
    assert(chk2.exists === true && statusOf(await fetchItem(item)) === "active", "Check after recovery: genuine");
    return `stolen with report hash = sha256("${POLICE_REF}"); ${notes.join("; ")}; mark_recovered -> active, Check genuine again`;
  });

  // 8. -------------------------------------------------------------------------------------------
  const who = (k: any) => (k.equals(issuerKp.publicKey) ? "issuer" : k.equals(A.publicKey) ? "A" : k.equals(B.publicKey) ? "B" : k.equals(C.publicKey) ? "C" : short(k));
  /** The item's on-chain history must be exactly `expected`; then a final Check tap must show it genuine, owned by `owner`. */
  const historyAndFinalCheck = async (it: any, expected: string, owner: any) => {
    const kinds: string[] = [];
    const hist: string[] = [];
    for (let i = 0; i < it.transferCount; i++) {
      const r = await fetchNullable("transferRecord", xferPda(item, i));
      const kind = Object.keys(r.kind)[0];
      kinds.push(kind);
      hist.push(`#${i} ${kind} ${who(r.from)}->${who(r.to)}${kind === "saleMpesa" ? ` ${r.priceKes.toString()} KES` : ""}`);
    }
    assert(kinds.join(",") === expected, `history ${kinds} (expected ${expected})`);
    const fin = await tap(uid, "Check");
    assert(fin.exists === true && statusOf(it) === "active" && it.owner.equals(owner), `final Check: genuine, owner ${who(owner)}`);
    return `history ${hist.join(", ")}; final Check genuine, owner ${who(owner)} (counter ${fin.counter})`;
  };

  /**
   * Wallet-only (M-Pesa off): the in-person two-tap sale as far as it goes without USDC. Resumable: a listing left by
   * an interrupted run is reused while its window has time left, else reopened with a fresh Sell tap (relist).
   */
  const walletOnlySale = async (): Promise<string> => {
    let it = await fetchItem(item);
    const sale = salePda(item);
    const notes: string[] = [];
    assert(it.owner.equals(B.publicKey) && statusOf(it) === "active", `owner should be B (active) before the sale, is ${it.owner.toBase58()} (${statusOf(it)})`);

    // -- the seller's Sell tap arms the sale: list_for_sale, in-person window, open to anyone
    const sellTerms = async () => {
      const sell = await tap(uid, "Sell", B.publicKey.toBase58(), item.toBase58());
      log(`Sell tap by B verified by the API (counter ${sell.counter})`);
      return { sell, terms: { tap: sell, priceUsdc: PRICE_USDC, priceKes: 0n, windowSecs: SALE_WINDOW_SECS } };
    };
    let s = await fetchNullable("sale", sale);
    let sellCounter: number | null = null;
    if (!s) {
      const { sell, terms } = await sellTerms();
      const sig = await send(`list_for_sale ${PRICE_USDC / 1_000_000n} USDC, ${SALE_WINDOW_SECS} s window`, ixs.listForSale(B.publicKey, item, terms), [B]);
      sellCounter = sell.counter;
      await waitFinalized(sig); // the API reads the listing before it issues a Buy tap
    } else if (saleSecondsLeft({ createdTs: s.createdTs.toNumber(), windowSecs: s.windowSecs.toNumber() }) < 240) {
      const { sell, terms } = await sellTerms();
      const sig = await send(`relist ${PRICE_USDC / 1_000_000n} USDC (the earlier run's window closed)`, ixs.relist(B.publicKey, item, terms), [B]);
      sellCounter = sell.counter;
      await waitFinalized(sig);
    } else log("listing from an earlier run reused (its window is still open)");

    // -- the Sale as the upgraded program wrote it: 137 bytes, window_secs and reserved_buyer appended
    const raw = await rpc("sale account", () => conn.getAccountInfo(sale));
    assert(raw && raw.owner.equals(program.programId), "the Sale account exists and belongs to the program");
    assert(raw.data.length === SALE_ACCOUNT_LEN, `Sale account is ${raw.data.length} bytes, expected ${SALE_ACCOUNT_LEN} (new layout)`);
    s = await fetchNullable("sale", sale);
    assert(s, "Sale decodes with the app's IDL");
    assert(s.item.equals(item) && s.seller.equals(B.publicKey), "sale.item / sale.seller");
    assert(s.priceUsdc.toString() === PRICE_USDC.toString() && s.priceKes.toString() === "0", `sale prices ${s.priceUsdc} USDC base units / ${s.priceKes} KES`);
    assert(s.windowSecs.toNumber() === SALE_WINDOW_SECS, `sale.window_secs ${s.windowSecs} != SALE_WINDOW_SECS ${SALE_WINDOW_SECS}`);
    assert(s.reservedBuyer.equals(PublicKey.default), `sale.reserved_buyer ${s.reservedBuyer.toBase58()} != Pubkey::default()`);
    it = await itemUntil(item, (x) => sellCounter === null || x.lastCounter === sellCounter, "item.last_counter == the Sell tap counter");
    const secsLeft = saleSecondsLeft({ createdTs: s.createdTs.toNumber(), windowSecs: s.windowSecs.toNumber() });
    assert(secsLeft > 0 && secsLeft <= SALE_WINDOW_SECS + 120, `window seconds left ${secsLeft} (created_ts ${s.createdTs})`);
    notes.push(`Sale ${sale.toBase58()}: ${raw.data.length} bytes, window_secs ${s.windowSecs} (in person), reserved_buyer = default (anyone), ${PRICE_USDC / 1_000_000n} USDC / 0 KES, ${secsLeft} s left${sellCounter !== null ? `, item.last_counter = Sell counter ${sellCounter}` : ""}`);
    log(notes[notes.length - 1]);

    // -- the app's readers: the item page / tap result (fetchItemBundle) and the shared 10-second poll (sale.all)
    const bundle = await rpc("fetchItemBundle", () => fetchItemBundle(program, item));
    const v = bundle.sale;
    assert(v && v.address.equals(sale) && v.seller.equals(B.publicKey), "fetchItemBundle shows the listing");
    assert(v.windowSecs === SALE_WINDOW_SECS && v.reservedBuyer === null && v.priceUsdc === PRICE_USDC && v.priceKes === 0n, `SaleView ${JSON.stringify({ w: v.windowSecs, r: v.reservedBuyer, u: String(v.priceUsdc), k: String(v.priceKes) })}`);
    assert(saleOpen(v) && buyerAllowed(v, C.publicKey), "the app sees the window open and C allowed to pay");
    const polled = (await rpc("sale.all", () => program.account.sale.all())).map((x: any) => toSale(x.publicKey, x.account));
    const shop = listedItems(polled, [bundle.item]);
    assert(shop.length === 1 && shop[0].sale.address.equals(sale), "the shop's poll (sale.all + listedItems) lists the item");
    notes.push(`app readers: fetchItemBundle + sale.all (${polled.length} listing(s) on devnet, all decoded) show it open, anyone may pay`);
    log(notes[notes.length - 1]);

    // -- M-Pesa is off: every /api/mpesa operation answers 503 MPESA_DISABLED
    const off = await api("POST", "/api/mpesa/stk", { sale: sale.toBase58(), buyer: C.publicKey.toBase58(), phone: PHONE, amountKes: 1 });
    assert(off.status === 503 && off.json.code === "MPESA_DISABLED", `M-Pesa must be off, got ${apiErr(off)}`);
    notes.push("/api/mpesa/stk -> 503 MPESA_DISABLED");
    log(notes[notes.length - 1]);

    // -- the buyer's Buy tap: the API decodes the listing (window, reserved buyer) before issuing it
    const buy = await tap(uid, "Buy", C.publicKey.toBase58(), item.toBase58());
    assert(buy.exists === true && buy.item === item.toBase58() && buy.attestation?.pubkey === tapVerifier.toBase58(), "Buy tap attestation");
    notes.push(`/api/tap issued C's Buy tap (counter ${buy.counter}) for the listing`);
    log(notes[notes.length - 1]);

    // -- buy_with_usdc by C, who holds no USDC
    const mint = new PublicKey(DEVNET_USDC);
    let usdcC = await usdcAccountOf(C.publicKey);
    if (!usdcC.exists) {
      // no token account: the app's builder refuses before anything is signed (the UI points to Circle's faucet)
      let refused: any = null;
      await ixs.buyWithUsdc(C.publicKey, item, buy, mint, PRICE_USDC).catch((e: any) => (refused = e));
      assert(refused && /holds no USDC/.test(String(refused.message)), `the app should refuse a buyer without a USDC account, got ${refused?.message ?? "no error"}`);
      assert(/no USDC yet.*faucet\.circle\.com/.test(friendlyError(refused)), `friendlyError: ${friendlyError(refused)}`);
      notes.push(`no USDC account: the app refuses before signing ("${friendlyError(refused)}")`);
      log(notes[notes.length - 1]);
      await send("create C's empty USDC account (nothing is minted or sent to it)", [spl.createAssociatedTokenAccountIdempotentInstruction(C.publicKey, usdcC.ata, C.publicKey, mint, usdcC.tokenProgram)], [C]);
      usdcC = await usdcAccountOf(C.publicKey);
      state.records.buyerUsdcAccount = `${usdcC.ata.toBase58()} (empty; closed again)`;
      saveState();
    } else log(`C's empty USDC account from an earlier run reused (${usdcC.amount} base units)`);
    assert(usdcC.exists && usdcC.amount === 0n, `C must hold 0 USDC, holds ${usdcC.amount}`);
    if (NEGATIVE) {
      await expectFail(send("buy_with_usdc at a price other than the listing", ixs.buyWithUsdc(C.publicKey, item, buy, mint, PRICE_USDC + 1n), [C]), "buy_with_usdc signed for another price", "PriceMismatch");
      notes.push("buy_with_usdc at another price -> PriceMismatch");
    }
    // At the listed price every check of the program passes (accounts incl. the new Sale layout, window, reserved
    // buyer, price, Buy tap attestation, counter) and the USDC transfer_checked CPI fails: C holds 0 USDC.
    let noFunds: any = null;
    await send("buy_with_usdc by C holding 0 USDC (expected to fail in the token transfer)", ixs.buyWithUsdc(C.publicKey, item, buy, mint, PRICE_USDC), [C]).catch((e: any) => (noFunds = e));
    assert(noFunds, "buy_with_usdc by a buyer with 0 USDC should have failed");
    const failText = [String(noFunds.message), ...(noFunds.logs ?? [])].join("\n");
    assert(!/AccountDidNotDeserialize|Failed to deserialize|AccountDiscriminatorMismatch|AccountNotInitialized|InstructionDidNotDeserialize|0xbbb\b|0xbba\b|0xbc4\b/i.test(failText), `layout / deserialization error: ${failText.slice(0, 600)}`);
    const named = detectErrorName(undefined, noFunds.logs ?? [], String(noFunds.message));
    assert(named === undefined, `expected no TagiFi program error (the token transfer fails), got ${named}`);
    assert(/Error processing Instruction 2: custom program error: 0x1\b/.test(failText), `the failing instruction should be buy_with_usdc (index 2) with 0x1: ${String(noFunds.message).slice(0, 300)}`);
    // The RPC may return the preflight logs cut short (the ATA creation comes first), so the log lines are reported, not
    // required: instruction 2 failing with the token program's 0x1 (insufficient funds) is asserted above.
    const tail = (noFunds.logs ?? []).slice(-6).join(" | ");
    if (!(/Instruction: BuyWithUsdc/.test(failText) && /insufficient funds/i.test(failText))) log(`(logs incomplete from the RPC; last lines: ${tail.slice(-400)})`);
    const friendly = friendlyError(noFunds);
    assert(/^Not enough balance/.test(friendly), `friendlyError: ${friendly}`);
    notes.push(`buy_with_usdc at the listed price with 0 USDC -> instruction 2 (buy_with_usdc) passed its checks and its transfer_checked CPI failed: token program "insufficient funds" (0x1); no TagiFi error, no deserialization error; the app shows "${friendly}"`);
    log(notes[notes.length - 1]);

    // -- the seller cancels: the Sale account is closed, its rent back to B
    const bBefore = await balance(B.publicKey);
    const cancelSig = await send("cancel_sale", ixs.cancelSale(B.publicKey, item), [B]);
    const t0 = Date.now();
    while ((await rpc("sale info", () => conn.getAccountInfo(sale))) !== null) {
      assert(Date.now() - t0 < 20_000, "the Sale account should be closed after cancel_sale (still there after 20 s)");
      await sleep(2000);
    }
    const bAfter = await balance(B.publicKey);
    notes.push(`cancel_sale: Sale account closed, rent back to B (+${sol(bAfter - bBefore)})`);
    log(notes[notes.length - 1]);
    const closed = await closeEmptyUsdc(C);
    if (closed) notes.push(closed);
    if (NEGATIVE) {
      await waitFinalized(cancelSig); // the API must see the closed listing
      const late = await api("POST", "/api/tap", { url: chipQuery(await simTap(uid)), action: "Buy", actor: C.publicKey.toBase58(), item: item.toBase58() });
      assert(late.status === 404 && late.json.code === "NO_SALE", `a Buy tap after cancel_sale must be refused with NO_SALE, got ${apiErr(late)}`);
      notes.push("Buy tap after cancel_sale -> 404 NO_SALE");
      log(notes[notes.length - 1]);
    }
    state.records.sale = `${sale.toBase58()} (closed by cancel_sale)`;
    saveState();
    it = await fetchItem(item);
    assert(it.owner.equals(B.publicKey), "the unpaid item stays with the seller B");
    return `${notes.join("; ")}; ${await historyAndFinalCheck(it, "register,gift", B.publicKey)}`;
  };

  if (!MPESA) await step(8, `in-person two-tap sale by B, wallet-only: Sell tap + list_for_sale, Buy tap, buy_with_usdc without USDC, cancel_sale`, walletOnlySale);
  else await step(8,`M-Pesa (mock) sale B -> C at ${PRICE_KES} KES: list_for_sale, STK, status, complete_mpesa_sale`, async () => {
    let it = await fetchItem(item);
    const sale = salePda(item);
    state.records.sale = `${sale.toBase58()} (closed by the sale)`;
    const notes: string[] = [];
    if (!it.owner.equals(C.publicKey)) {
      assert(it.owner.equals(B.publicKey), `owner should be B before the sale, is ${it.owner.toBase58()}`);
      let s = await fetchNullable("sale", sale);
      // The seller arms the sale with a Sell tap of the chip (actor = the owner B); list_for_sale consumes it.
      const sellTerms = async () => {
        const sell = await tap(uid, "Sell", B.publicKey.toBase58(), item.toBase58());
        log(`Sell tap by B (counter ${sell.counter})`);
        return { tap: sell, priceUsdc: 0n, priceKes: PRICE_KES, windowSecs: SALE_WINDOW_SECS };
      };
      if (!s) {
        const sig = await send(`list_for_sale ${PRICE_KES} KES`, ixs.listForSale(B.publicKey, item, await sellTerms()), [B]);
        await waitFinalized(sig); // the API reads the sale before an STK push
        s = await fetchNullable("sale", sale);
      } else if (saleSecondsLeft({ createdTs: s.createdTs.toNumber(), windowSecs: s.windowSecs?.toNumber() }) < 240) {
        // A listing can be paid only within its window of list_for_sale: reopen the earlier run's listing with the
        // app's relist (a fresh Sell tap + cancel_sale + list_for_sale in one transaction, new created_ts), leaving
        // room for STK retries.
        const sig = await send(`relist ${PRICE_KES} KES (payment window of the earlier listing closed)`, ixs.relist(B.publicKey, item, await sellTerms()), [B]);
        await waitFinalized(sig);
        s = await fetchNullable("sale", sale);
      } else log("listing from an earlier run reused");
      assert(s && s.seller.equals(B.publicKey) && s.priceKes.toString() === PRICE_KES.toString() && s.priceUsdc.toString() === "0", "sale account fields");
      const stkReq = { sale: sale.toBase58(), buyer: C.publicKey.toBase58(), phone: PHONE, amountKes: Number(PRICE_KES) };
      // The buyer taps first; the same Buy tap gates the STK push and later completes the sale. The STK limit is per
      // IP (5 per 10 min) and can be shared with other clients behind the same IP, so the real push goes first and a
      // 429 is retried a few times while the Buy tap is still fresh (900 slots).
      const buy = await tap(uid, "Buy", C.publicKey.toBase58(), item.toBase58());
      const buyAt = Date.now();
      log(`Buy tap by C (counter ${buy.counter})`);
      let stk = await api("POST", "/api/mpesa/stk", { ...stkReq, tap: buy.attestation });
      for (let i = 1; stk.status === 429 && i <= 3 && Date.now() - buyAt < 200_000; i++) {
        log(`STK push rate-limited (${apiErr(stk)}); retry ${i}/3 in 60 s`);
        await sleep(60_000);
        stk = await api("POST", "/api/mpesa/stk", { ...stkReq, tap: buy.attestation });
      }
      assert(stk.status === 200 && stk.json.mock === true && stk.json.checkoutRequestId, `stk: ${apiErr(stk)}`);
      const t0 = Date.now();
      log("M-Pesa STK push (mock) accepted with the Buy tap");
      if (NEGATIVE) {
        // refusal checks while the sale is still open; a 429 here only means the shared per-IP bucket is full
        const noTap = await api("POST", "/api/mpesa/stk", stkReq);
        if (noTap.status === 429) notes.push("STK-without-tap check not run (429, shared per-IP limit)");
        else {
          assert(noTap.status === 400 && noTap.json.code === "NEED_TAP", `an STK push without a tap must be refused, got ${apiErr(noTap)}`);
          notes.push("STK without a tap -> 400 NEED_TAP");
        }
        const bad = await api("POST", "/api/mpesa/stk", { ...stkReq, amountKes: 1, tap: buy.attestation });
        if (bad.status === 429) notes.push("wrong-amount check not run (429, shared per-IP limit)");
        else {
          assert(bad.status === 400 && bad.json.code === "PRICE_MISMATCH", `wrong amount must be refused, got ${apiErr(bad)}`);
          notes.push("wrong amount -> 400 PRICE_MISMATCH");
        }
        log(notes.join("; "));
      }
      await sleep(Math.max(0, 8_500 - (Date.now() - t0))); // mock payments turn "paid" after 8 s
      let st: any = { status: "pending" };
      while (st.status === "pending" && Date.now() - t0 < 30_000) {
        const r = await api("GET", `/api/mpesa/status?id=${encodeURIComponent(stk.json.checkoutRequestId)}`);
        assert(r.status === 200, `mpesa/status: ${apiErr(r)}`);
        st = r.json;
        if (st.status === "pending") await sleep(2500);
      }
      assert(st.status === "paid" && st.attestation && st.receipt, `M-Pesa not paid: ${st.status} ${st.reason ?? ""}`);
      assert(st.attestation.pubkey === oracle.toBase58(), "payment attestation signed by the configured oracle");
      assert(st.sale === sale.toBase58() && st.buyer === C.publicKey.toBase58() && st.amountKes === Number(PRICE_KES), "status echoes sale/buyer/amount");
      log(`M-Pesa paid after ${((Date.now() - t0) / 1000).toFixed(1)} s, receipt ${st.receipt}`);
      const receipt = receiptPda(receiptHashOf(st.attestation));
      state.records.receipt = receipt.toBase58();
      saveState();
      await send("complete_mpesa_sale", ixs.completeMpesaSale(C.publicKey, item, buy, st.attestation), [C]);
      it = await itemUntil(item, (x) => x.owner.equals(C.publicKey), "owner should be C");
      const ru = await fetchNullable("receiptUsed", receipt);
      assert(ru && ru.buyer.equals(C.publicKey) && ru.saleItem.equals(item), "ReceiptUsed account created for the receipt");
      notes.push(`receipt ${st.receipt} -> ReceiptUsed ${receipt.toBase58()}`);
    } else log("owner is already C: the sale completed in an earlier run");
    assert((await rpc("sale info", () => conn.getAccountInfo(sale))) === null, "sale closed after the purchase");
    state.records.xfer2 = xferPda(item, 2).toBase58();
    return `owner C; sale closed; ${notes.join("; ")}; ${await historyAndFinalCheck(it, "register,gift,saleMpesa", C.publicKey)}`;
  });

  // 9. -------------------------------------------------------------------------------------------
  await step(9, "buy_with_usdc (successful purchase)", async () => {
    const msg = MPESA
      ? "skipped on purpose: the config's USDC mint is Circle devnet USDC and the test wallets hold none (no USDC mint is created)"
      : "skipped on purpose: no USDC is minted or sent (the config's mint is Circle devnet USDC); step 8 showed buy_with_usdc passing every program check up to the USDC transfer";
    log(msg);
    return msg;
  });

  // 10. ------------------------------------------------------------------------------------------
  await step(10, "sweep the test wallets back to the admin key", () => sweep(W), { always: true });
  state.completed = true;
  saveState();
  return "pass";
}

/** Return every test wallet's SOL to the admin key (a system account may be drained to exactly 0). */
async function sweep(W: Record<WName, any>): Promise<string> {
  const back: string[] = [];
  // First close what an interrupted run may have left holding rent: B's open listing and C's empty USDC account.
  if (state.chip) {
    const item = itemPda(Buffer.from(state.chip.chipHash, "hex"));
    const s = await fetchNullable("sale", salePda(item));
    if (s && s.seller.equals(W.B.publicKey) && (await balance(W.B.publicKey)) >= TX_FEE) {
      await send("cancel_sale (listing left open by an interrupted run)", ixs.cancelSale(W.B.publicKey, item), [W.B]);
      back.push("B's open listing cancelled (rent back to B)");
    }
  }
  const closed = await closeEmptyUsdc(W.C);
  if (closed) back.push(closed);
  if (back.length) await sleep(3000); // let the balances settle before reading them below
  for (const n of WALLETS) {
    const bal = await balance(W[n].publicKey);
    if (bal <= TX_FEE) {
      if (bal > 0) back.push(`${n}: ${bal} lamports left (below one fee)`);
      continue;
    }
    await send(`sweep ${n} ${sol(bal - TX_FEE)}`, [SystemProgram.transfer({ fromPubkey: W[n].publicKey, toPubkey: admin.publicKey, lamports: bal - TX_FEE })], [W[n]]);
    const left = await balance(W[n].publicKey);
    back.push(`${n} ${sol(bal - TX_FEE)} (left ${left})`);
  }
  await sleep(1500);
  const after = await balance(admin.publicKey);
  state.adminAfterLamports = after;
  saveState();
  const spent = (state.adminBeforeLamports ?? after) - after;
  return `swept: ${back.join(", ") || "nothing to sweep"}; admin balance before ${sol(state.adminBeforeLamports ?? after)}, after ${sol(after)}, spent ${sol(spent)}`;
}

/** Expect a failure whose program error the app maps to exactly `name`. Skipped with E2E_SKIP_NEGATIVE=1. */
async function expectFail(p: Promise<unknown>, what: string, name: string) {
  try {
    await p;
  } catch (e: any) {
    const got = detectErrorName(undefined, e?.logs ?? [], String(e?.message ?? e));
    assert(got === name, `${what}: expected ${name}, got ${got ?? String(e?.message ?? e).slice(0, 200)}`);
    log(`${what}: refused (${name})`);
    return;
  }
  throw new Error(`ASSERT: ${what} should have failed`);
}

function writeResult(passed: boolean, error?: string) {
  const result = {
    passed,
    error,
    rpc: RPC_URL,
    api: API_URL,
    program: program.programId.toBase58(),
    apiCalls: state.apiCalls,
    adminBeforeSol: state.adminBeforeLamports !== undefined ? state.adminBeforeLamports / SOL : null,
    adminAfterSol: state.adminAfterLamports !== undefined ? state.adminAfterLamports / SOL : null,
    solSpentByAdminKey:
      state.adminBeforeLamports !== undefined && state.adminAfterLamports !== undefined ? (state.adminBeforeLamports - state.adminAfterLamports) / SOL : null,
    fundedSol: Object.fromEntries(Object.entries(state.funded).map(([n, a]) => [n, a! / SOL])),
    steps: Object.entries(state.steps).map(([n, s]) => ({ n: Number(n), ...s })),
    signatures: state.signatures,
    records: state.records,
  };
  try {
    fs.writeFileSync(RESULT_FILE, JSON.stringify(result, null, 2) + "\n");
  } catch {
    /* the wallet dir may not exist yet */
  }
  return result;
}

main().then(
  (outcome) => {
    if (outcome !== "pass") {
      console.log(`\n${outcome} (${state.apiCalls} production API calls recorded in the run state)`);
      process.exit(0);
    }
    const r = writeResult(true);
    console.log(`\nE2E DEVNET PASS (${r.apiCalls} production API calls). Result: ${RESULT_FILE}`);
    process.exit(0);
  },
  (e) => {
    console.error(`\nE2E DEVNET FAIL at step ${curStep}:`, e?.message ?? e);
    if (e?.logs?.length) console.error(e.logs.join("\n"));
    writeResult(false, String(e?.message ?? e));
    console.error(`State kept in ${STATE_FILE}: rerun to resume (records already created are reused), or run "sweep" to return the SOL.`);
    process.exit(1);
  },
);
