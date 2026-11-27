import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import nacl from "tweetnacl";
import { PublicKey } from "@solana/web3.js";

export type Role = "modelA" | "modelB" | "auditor";
export interface RoleKey {
  role: Role;
  keypair: nacl.SignKeyPair;
  pubkey: string;
}

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, "..");
const KEYS_DIR = path.join(ROOT, "keys");

const FILES: Record<Role, string> = {
  modelA: "model-a.json",
  modelB: "model-b.json",
  auditor: "auditor.json",
};

function loadOrCreate(file: string): nacl.SignKeyPair {
  const p = path.join(KEYS_DIR, file);
  if (fs.existsSync(p)) {
    const arr = JSON.parse(fs.readFileSync(p, "utf8")) as number[];
    return nacl.sign.keyPair.fromSecretKey(Uint8Array.from(arr));
  }
  fs.mkdirSync(KEYS_DIR, { recursive: true });
  const kp = nacl.sign.keyPair();
  fs.writeFileSync(p, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
  return kp;
}

export function loadKeys(): Record<Role, RoleKey> {
  const out = {} as Record<Role, RoleKey>;
  for (const role of Object.keys(FILES) as Role[]) {
    const keypair = loadOrCreate(FILES[role]);
    out[role] = { role, keypair, pubkey: new PublicKey(keypair.publicKey).toBase58() };
  }
  return out;
}

export function sign(key: RoleKey, message: Uint8Array): Uint8Array {
  return nacl.sign.detached(message, key.keypair.secretKey);
}
