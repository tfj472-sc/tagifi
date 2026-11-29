/**
 * Keys to personalise one real NTAG 424 DNA chip (run it yourself: it prints secret keys; never paste the output
 * into chats, commits or screenshots).
 *
 *   pnpm chip-keys <uid-hex> --prod     keys of the production deployment (app/.keys/vercel-production.env)
 *   HALISI_K_META_HEX=… HALISI_K_FILE_HEX=… pnpm chip-keys <uid-hex>
 *                                       keys of another deployment, e.g. 32 zeros each for the local dev server
 *
 * Both keys always come from ONE source (both env vars, or the file with --prod), and the source is printed.
 *
 * Output:
 *   SDMMetaReadKey = HALISI_K_META_HEX, shared by every chip (encrypts PICCData; the server learns the UID with it)
 *   SDMFileReadKey = AN10922(HALISI_K_FILE_HEX, UID || "HALISI-SDMFILE"), this chip only (signs its taps)
 * HALISI_K_FILE_HEX itself is a server-only master: never write it to a chip.
 *
 * Personalising the chip (NXP AN12196; any NTAG 424 DNA writer that exposes these settings):
 *  1. Authenticate with the AppMasterKey (key 0) and change it from the factory value.
 *  2. ChangeKey: slot X = SDMMetaReadKey, slot Y = SDMFileReadKey, with X != Y (e.g. X = 2, Y = 1).
 *  3. Write the NDEF URL record  https://<app>/t?picc=<32 zeros>&cmac=<16 zeros>
 *  4. ChangeFileSettings on the NDEF file (file 02): free read; SDM on; UID and SDMReadCtr mirroring (ASCII);
 *     SDMMetaRead = X (encrypted PICCData, not plain 0xE); SDMFileRead = Y; PICCDataOffset = start of the picc
 *     value; SDMMACOffset = start of the cmac value; SDMMACInputOffset = SDMMACOffset (empty MAC input, which is
 *     what the server verifies).
 *  5. Tap the chip: the check page must show it as a secure (non-virtual) chip.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chipKeys } from "../app/api/_lib/sun.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const KEYS_FILE = "app/.keys/vercel-production.env";
const args = process.argv.slice(2);
const prod = args.includes("--prod");
const uidHex = (args.find((a) => !a.startsWith("--")) ?? "").replace(/[^0-9a-fA-F]/g, "").toLowerCase();
if (uidHex.length !== 14) throw new Error("usage: pnpm chip-keys <7-byte UID in hex, e.g. 04a1b2c3d4e5f6> [--prod]");
if (uidHex.startsWith("fe")) throw new Error("UIDs starting with FE are reserved for virtual chips");

function fromFile(name: string): string | undefined {
  const f = path.join(root, KEYS_FILE);
  if (!fs.existsSync(f)) throw new Error(`${KEYS_FILE} not found`);
  const line = fs.readFileSync(f, "utf8").split("\n").find((l) => l.startsWith(name + "="));
  return line?.slice(name.length + 1).trim() || undefined;
}

const envMeta = process.env.HALISI_K_META_HEX;
const envFile = process.env.HALISI_K_FILE_HEX;
let source: string;
let metaHex: string | undefined;
let fileHex: string | undefined;
if (prod) {
  if (envMeta || envFile) throw new Error("--prod reads the keys file; unset HALISI_K_META_HEX / HALISI_K_FILE_HEX first");
  source = KEYS_FILE;
  metaHex = fromFile("HALISI_K_META_HEX");
  fileHex = fromFile("HALISI_K_FILE_HEX");
} else {
  if (!envMeta || !envFile)
    throw new Error("set both HALISI_K_META_HEX and HALISI_K_FILE_HEX, or pass --prod to use the production keys file");
  source = "environment (HALISI_K_META_HEX / HALISI_K_FILE_HEX)";
  metaHex = envMeta;
  fileHex = envFile;
}
const isKey = (h?: string): h is string => !!h && /^[0-9a-fA-F]{32}$/.test(h);
if (!isKey(metaHex) || !isKey(fileHex)) throw new Error(`keys from ${source} must be 32 hex characters each`);
const zeroKeys = /^0+$/.test(metaHex) || /^0+$/.test(fileHex)
// equal keys put the master on every chip; only the public all-zero dev pair (the local server's default) is exempt
if (metaHex.toLowerCase() === fileHex.toLowerCase() && !zeroKeys)
  throw new Error("HALISI_K_META_HEX and HALISI_K_FILE_HEX are equal: the master would sit on every chip. Use two different keys.");
if (zeroKeys)
  console.warn("warning: all-zero keys are public (local development only); never use them on a real deployment");

const k = chipKeys({ meta: Buffer.from(metaHex, "hex"), file: Buffer.from(fileHex, "hex") }, Buffer.from(uidHex, "hex"));
console.log(`Keys from       ${source}`);
console.log(`UID             ${uidHex.toUpperCase()}`);
console.log(`SDMMetaReadKey  ${k.meta.toString("hex").toUpperCase()}  (shared by all chips; key slot X)`);
console.log(`SDMFileReadKey  ${k.file.toString("hex").toUpperCase()}  (this chip only; key slot Y)`);
