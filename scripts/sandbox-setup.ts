/**
 * One-time setup of the local red-team sandbox (run by scripts/sandbox-local.sh): funds the admin key, creates a
 * local test USDC mint (admin = mint authority, so testers can mint to themselves), runs init_config with the local
 * API's tap verifier / payment oracle keys, and writes the sandbox description to $SANDBOX_DIR/sandbox.json.
 * Local only: refuses any RPC that is not 127.0.0.1 / localhost.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const req = createRequire(path.join(root, "app", "package.json"));
const { Program, AnchorProvider, Wallet } = req("@anchor-lang/core");
const { Connection, Keypair, PublicKey, Transaction, LAMPORTS_PER_SOL, sendAndConfirmTransaction } = req("@solana/web3.js");
const spl = req("@solana/spl-token");
const appLib = (f: string) => import(pathToFileURL(path.join(root, "app/src/lib", f)).href);

const RPC_URL = process.env.RPC_URL!;
const API_URL = process.env.API_URL!;
const APP_URL = process.env.APP_URL!;
const DIR = process.env.SANDBOX_DIR!;
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(RPC_URL)) throw new Error(`sandbox setup is local only, got RPC ${RPC_URL}`);

const admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(process.env.ADMIN_KEYPAIR!, "utf8"))));
const idl = JSON.parse(fs.readFileSync(path.join(root, "app/src/program/idl/halisi.json"), "utf8"));
const conn = new Connection(RPC_URL, "confirmed");
const program: any = new Program(idl, new AnchorProvider(conn, new Wallet(admin), { commitment: "confirmed" }));

async function main() {
  const ixs = (await appLib("ixs.ts")).halisiIxs(program);
  await conn.confirmTransaction(await conn.requestAirdrop(admin.publicKey, 100 * LAMPORTS_PER_SOL), "confirmed");
  const usdc = await spl.createMint(conn, admin, admin.publicKey, null, 6);
  const health = await (await fetch(`${API_URL}/api/health`)).json();
  const tx = new Transaction().add(
    ...(await ixs.initConfig(admin.publicKey, {
      tapVerifier: new PublicKey(health.tapVerifier),
      paymentOracle: new PublicKey(health.paymentOracle),
      usdcMint: usdc,
      maxAge: 900,
    })),
  );
  await sendAndConfirmTransaction(conn, tx, [admin], { commitment: "confirmed" });
  const out = {
    rpc: RPC_URL,
    api: API_URL,
    app: APP_URL,
    programId: program.programId.toBase58(),
    adminKeypair: process.env.ADMIN_KEYPAIR,
    admin: admin.publicKey.toBase58(),
    usdcMint: usdc.toBase58(),
    usdcMintAuthority: "adminKeypair (mint test USDC to any wallet with @solana/spl-token mintTo)",
    tapVerifier: health.tapVerifier,
    paymentOracle: health.paymentOracle,
    notes: "Local sandbox: airdrop freely on this validator; simulator ON (virtual chips, plain stickers, mock M-Pesa); in-memory API store. IMPORTANT: the validator is reset about every 10 minutes (the machine is short on disk): admin key, USDC mint and all accounts change on each reset, and this file is rewritten. Keep every proof-of-concept self-contained (re-read this file, airdrop, create issuer/items/listings at the start). If RPC calls fail with connection refused or unknown accounts, wait 60 s, re-read this file and retry. Reset times are logged in resets.log next to this file.",
  };
  fs.writeFileSync(path.join(DIR, "sandbox.json"), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}
main().catch((e) => {
  console.error(e?.logs ? `${e.message}\n${e.logs.join("\n")}` : e);
  process.exit(1);
});
