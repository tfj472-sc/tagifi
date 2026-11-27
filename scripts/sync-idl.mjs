#!/usr/bin/env node
// anchor build が生成した IDL / 型定義を app/ にコピーする。
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pairs = [
  ["anchor/target/idl/coolerpact.json", "app/src/program/idl/coolerpact.json"],
  ["anchor/target/types/coolerpact.ts", "app/src/program/types/coolerpact.ts"],
];

const missing = pairs.filter(([src]) => !existsSync(resolve(root, src)));
if (missing.length > 0) {
  console.error("sync-idl: ビルド成果物が見つかりません:");
  for (const [src] of missing) console.error(`  - ${src}`);
  console.error("先に `pnpm anchor:build` を実行してください (Rust と Anchor CLI が必要です。README 参照)。");
  process.exit(1);
}

for (const [src, dest] of pairs) {
  mkdirSync(dirname(resolve(root, dest)), { recursive: true });
  copyFileSync(resolve(root, src), resolve(root, dest));
  console.log(`copied ${src} -> ${dest}`);
}
