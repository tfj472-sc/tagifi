/**
 * Halisi admin from the command line, signed by the program's upgrade authority / config admin
 * (default ~/.config/solana/id.json). Uses the app's own instruction builders (app/src/lib/ixs.ts).
 *
 *   pnpm admin status
 *   pnpm admin init <tapVerifier> <paymentOracle> [usdcMint] [maxAgeSlots]   (keys from <app>/api/health)
 *   pnpm admin issuers
 *   pnpm admin approve <issuerAuthority> [false]
 *
 * Env: RPC_URL (default https://api.devnet.solana.com), ADMIN_KEYPAIR (default ~/.config/solana/id.json)
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const req = createRequire(path.join(root, "app", "package.json"));
const { Program, AnchorProvider, Wallet } = req("@anchor-lang/core");
const { Connection, Keypair, PublicKey, Transaction, sendAndConfirmTransaction } = req("@solana/web3.js");
const appLib = (f: string) => import(pathToFileURL(path.join(root, "app/src/lib", f)).href);

// Circle's devnet USDC (faucet.circle.com)
const DEVNET_USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const RPC_URL = process.env.RPC_URL ?? "https://api.devnet.solana.com";
const keyPath = process.env.ADMIN_KEYPAIR ?? path.join(os.homedir(), ".config/solana/id.json");
const admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(keyPath, "utf8"))));
const idl = JSON.parse(fs.readFileSync(path.join(root, "app/src/program/idl/halisi.json"), "utf8"));
const conn = new Connection(RPC_URL, "confirmed");
const program: any = new Program(idl, new AnchorProvider(conn, new Wallet(admin), { commitment: "confirmed" }));

async function send(ixList: Promise<any[]> | any[]): Promise<string> {
  return sendAndConfirmTransaction(conn, new Transaction().add(...(await ixList)), [admin], { commitment: "confirmed" });
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const ixs = (await appLib("ixs.ts")).halisiIxs(program);
  const { configPda } = await appLib("pdas.ts");
  console.log(`program ${program.programId.toBase58()} | rpc ${RPC_URL} | admin key ${admin.publicKey.toBase58()}`);

  if (cmd === "status") {
    const c = await program.account.config.fetchNullable(configPda());
    if (!c) return console.log("config: NOT initialised");
    console.log(JSON.stringify({
      admin: c.admin.toBase58(), tapVerifier: c.tapVerifier.toBase58(), paymentOracle: c.paymentOracle.toBase58(),
      usdcMint: c.usdcMint.toBase58(), maxAttestationAgeSlots: c.maxAttestationAgeSlots.toString(),
    }, null, 2));
  } else if (cmd === "init") {
    const [tap, oracle, mint = DEVNET_USDC, maxAge = "900"] = args;
    if (!tap || !oracle) throw new Error("usage: init <tapVerifier> <paymentOracle> [usdcMint] [maxAgeSlots]");
    const sig = await send(ixs.initConfig(admin.publicKey, {
      tapVerifier: new PublicKey(tap), paymentOracle: new PublicKey(oracle), usdcMint: new PublicKey(mint), maxAge: Number(maxAge),
    }));
    console.log(`init_config ok: ${sig}`);
  } else if (cmd === "issuers") {
    for (const { publicKey, account } of await program.account.issuer.all())
      console.log(`${account.approved ? "APPROVED" : "pending "}  ${account.authority.toBase58()}  ${account.name}  (${publicKey.toBase58()})`);
  } else if (cmd === "approve") {
    const [who, flag] = args;
    if (!who) throw new Error("usage: approve <issuerAuthority> [false]");
    const sig = await send(ixs.approveIssuer(admin.publicKey, new PublicKey(who), flag !== "false"));
    console.log(`approve_issuer(${flag !== "false"}) ok: ${sig}`);
  } else {
    throw new Error("commands: status | init <tapVerifier> <paymentOracle> [usdcMint] [maxAgeSlots] | issuers | approve <authority> [false]");
  }
}

main().catch((e) => {
  console.error(e?.logs ? `${e.message}\n${e.logs.join("\n")}` : e);
  process.exit(1);
});
