# CoolerPact

ケニアの小売店 (duka) の冷蔵庫 (クーラー) で、競合ブランドの飲料に **棚の 20% 以上** が割り当てられていることを、写真と署名で証明し、満たした店に USDC を自動で支払う Solana アプリです。

- チャレンジャーブランド (スポンサー) が USDC をエスクローに入金します。
- 店主は「コード」を取得し、5 文字のコードを書いたカードをクーラーに置いて撮影します。
- 2 つの AI 判定 (同じ Claude モデルを、別々のプロンプトで 2 回。独立した別組織ではありません) と人間の監査人のうち **2 者以上** の ed25519 署名がそろうと、オンチェーンで合格になります。
- 異議申し立て期間 (challenge window) が過ぎると、誰でも支払い (settle) を実行できます。

背景: ケニア競争委員会は 2019 年に、貸与クーラーで競合ブランドに 20% (下段を含む) の棚を与えるよう求めました。

設計の詳細は [docs/DESIGN.md](docs/DESIGN.md)、2 分のデモ動画の台本は [docs/DEMO.md](docs/DEMO.md) を見てください。

## 構成

```
solanahack/
├── anchor/                   # Anchor 1.2.2 ワークスペース
│   ├── programs/coolerpact/  # Rust プログラム (10 命令)
│   └── tests/coolerpact.ts   # 21 テスト
├── verifier/                 # 検証サービス (express + tsx)。写真を判定して署名する
├── app/                      # Vite + React 19 + MUI 9。Brand / Duka / Auditor / Ledger の 4 タブ
├── scripts/
│   ├── sync-idl.mjs          # anchor build の IDL と型を app/ にコピー
│   ├── e2e-local.sh          # ローカル検証用バリデーターと verifier を起動して E2E を実行し、PID で停止
│   └── e2e-local.ts          # E2E 本体
├── docs/DESIGN.md, docs/DEMO.md
└── pnpm-workspace.yaml
```

プログラム ID: `6wrggccGbiCrdRV96UY1xZzkK2sYuUeVt1nN9Y6Eg37k` (`anchor keys sync` 済み。フロントは `app/src/program/idl/coolerpact.json` の `address` から読みます)。

## 必要なもの

Node 22、pnpm 10.8.1、Rust、Solana CLI 4.4.1 (Agave)、Anchor CLI 1.2.2 (avm 不要)。このマシンでは導入済みです。ツールの PATH:

```sh
source ~/.cargo/env
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"
```

```sh
pnpm install
```

ディスクの空きが少ない環境では、`anchor/target` (約 0.5GB) が容量を使います。

## クイックスタート (localnet)

ターミナルを 4 つ使います。**このリポジトリは npm ではなく pnpm を使います。**

```sh
# 0. ビルドと IDL コピー (最初の 1 回、プログラムを変えたら再実行)
pnpm anchor:build
pnpm sync-idl

# 1. ローカルバリデーターにプログラムを載せて起動
solana-test-validator --reset --ledger /tmp/coolerpact-ledger \
  --bpf-program 6wrggccGbiCrdRV96UY1xZzkK2sYuUeVt1nN9Y6Eg37k anchor/target/deploy/coolerpact.so

# 2. verifier (ANTHROPIC_API_KEY があれば claude モード、無ければ mock)
AUDITOR_DEMO=1 VERIFIER_PORT=8791 VERIFIER_MODE=mock pnpm verifier:dev     # 本物の Claude を使う場合は VERIFIER_MODE=claude

# 3. フロントエンド
VITE_SOLANA_CLUSTER=localnet VITE_VERIFIER_URL=http://localhost:8791 pnpm dev
```

`http://localhost:5173` を開き、ウォレット拡張機能 (Phantom など) のネットワークを `http://127.0.0.1:8899` のローカルネットに向けて接続します。止めるときは各プロセスを Ctrl+C で止め、`rm -rf /tmp/coolerpact-ledger` で台帳を消します。

注意: verifier の既定ポートは 8791 です (このマシンでは 8787 を別のプロジェクトが使っているため)。他のアプリが 8791 を使っている場合は、上のように `VERIFIER_PORT` と `VITE_VERIFIER_URL` を同じ空きポートにそろえてください。

## デモの流れ

1. **Brand タブ**: 「デモ用セットアップ」でテスト USDC (6 桁のミント) を作り 1,000 枚を自分に発行します。キャンペーン作成 (名前、既存ブランド一覧、最低シェア 20%、報酬、期間、異議申し立て秒数、コード有効スロット数)。verifier の公開鍵は `/health` から自動入力されます。入金し、店のウォレットとクーラー ID を登録します。
2. **Duka タブ**: キャンペーンと店を選び、「Start capture」を押すと 5 文字のコードが大きく出ます。紙に書いてクーラーの下段に置き、撮影します。「検証」で 2 つの AI の判定が出ます。必要なら「監査人の署名を依頼」(デモ用の監査人鍵。verifier を `AUDITOR_DEMO=1` で起動したときだけ有効)。署名のうち合格が閾値に満たないまま提出すると、オンチェーンで Failed になり写真も使用済みになるので、画面の警告を確認してください。仕様 JSON はキャンペーン作成時に verifier へ登録され、別の端末の Duka も自動で取得します (ハッシュはチェーンの値と照合)。「Submit attestations」で Ed25519 命令と `submit_attestations` を 1 つのトランザクションで送ります。異議申し立て期間が終わったら Settle。
3. **Auditor タブ**: 人の確認が必要な申請 (期間内の Passed と Disputed) を見ます。AI の判定は verifier に保存されたものを表示します。オンチェーンで効く操作は、スポンサーが期間内に Dispute を押したあとの `resolve_dispute` (Uphold / Reject) です。提出前の審査署名は「Review before submission」で行います。
4. **Ledger タブ**: ウォレット不要の公開ビュー。店ごとの状況、期間・状態別の申請、遵守率、支払い総額、Explorer へのリンク。

エラーは名前で表示されます (QuorumNotMet、DuplicateVerifier、写真の再利用など)。

## 環境変数

| 変数 | 場所 | 内容 |
| --- | --- | --- |
| `VITE_SOLANA_CLUSTER` | app | `devnet` (既定) または `localnet` (`http://127.0.0.1:8899`) |
| `VITE_RPC_URL` | app | 任意の RPC。指定するとクラスターの既定を上書き |
| `VITE_VERIFIER_URL` | app | verifier の URL (既定 `http://localhost:8791`) |
| `VERIFIER_MODE` | verifier | `claude` (ANTHROPIC_API_KEY があれば既定) または `mock` |
| `VERIFIER_PORT` | verifier | 既定 8791 |
| `MODEL_A`, `MODEL_B` | verifier | 既定 `claude-opus-5-5` |
| `AUDITOR_DEMO` | verifier | `1` で `/audit/sign` (デモ用監査人鍵) を有効化。既定は無効 (403) |
| `CORS_ORIGINS` | verifier | カンマ区切り。既定は localhost:5173 と 5199。localhost / 127.0.0.1 の任意ポートも許可 |
| `ANTHROPIC_API_KEY` | verifier | 環境変数から読みます。ファイルに書かない・コミットしない |

`app/.env.example` と `verifier/.env.example` を `.env.local` / `.env` にコピーして使えます。verifier の鍵 (`verifier/keys/`) は初回起動時に生成され、gitignore 対象です。

## スクリプトとテスト

| コマンド | 内容 |
| --- | --- |
| `pnpm dev` | フロントエンドの開発サーバー |
| `pnpm verifier:dev` | verifier を watch 起動 (`pnpm --filter verifier start` で通常起動) |
| `pnpm build` | フロントエンドの本番ビルド |
| `pnpm typecheck` / `pnpm lint` | app、verifier、anchor |
| `pnpm anchor:build` | プログラムのビルド |
| `pnpm sync-idl` | IDL と型を `app/src/program/` にコピー |
| `pnpm verifier:test` | verifier の単体テスト (node:test。メッセージ 150 バイトとコード導出) |
| `pnpm e2e:local` | E2E。一時バリデーター (台帳は一時ディレクトリ) と mock verifier を起動し、終了時に PID で停止して台帳を削除します。事前に `pnpm anchor:build` が必要です |
| `anchor:test` | 下記 |

Anchor のテスト (21 件)。`Anchor.toml` の既定ウォレット `~/.config/solana/id.json` が無い場合は、使い捨てのキーペアを指定します。

```sh
solana-keygen new --no-bip39-passphrase --silent --force -o /tmp/localnet-wallet.json
cd anchor && anchor test --skip-build --validator legacy --provider.wallet /tmp/localnet-wallet.json
rm -rf .anchor/test-ledger test-ledger
```

(`--validator legacy` は surfpool を入れていないため。チャレンジ窓の待ち時間があり約 1 分かかります。)

`pnpm e2e:local` は次を順に確認して、読みやすいログを出します: ミント作成、キャンペーン作成、入金、店の登録、`start_capture` (コード取得)、`/verify` (mock)、2 署名での提出、異議申し立て期間後の settle と受け取り確認。失敗経路は、署名 1 つ (QuorumNotMet)、同じ写真の再利用、期間内の settle (ChallengeWindowOpen)、二重 settle (InvalidState)。

## devnet に載せる手順 (ご自身のウォレットが必要)

次の手順は、あなた自身のウォレットで実行してください。デプロイにはキーペアと SOL が要ります。

```sh
solana config set --url devnet
solana-keygen new                # ~/.config/solana/id.json。seed phrase は必ず控える
solana address
solana airdrop 2                 # 429 のときは https://faucet.solana.com
solana balance                   # デプロイには 2 SOL 以上が目安

pnpm anchor:build
pnpm anchor:deploy:devnet        # cd anchor && anchor deploy --provider.cluster devnet
```

プログラムの鍵 (`anchor/target/deploy/coolerpact-keypair.json`) は git に入りません。消えると同じアドレスに再デプロイできないため、安全な別の場所にバックアップしてください。そのうえで:

```sh
VITE_SOLANA_CLUSTER=devnet pnpm dev
```

devnet でも verifier はローカルで動かします (`VITE_VERIFIER_URL`)。ウォレット拡張機能のネットワークを devnet にします。

## スマホで試す (任意)

実機のスマホからは `localhost` も `127.0.0.1:8899` のローカルネットにも届きません。次のどちらかにします。

- **簡単**: スマホのシーンはノート PC の画面ミラーとして撮る。
- **実機**: devnet を使い (`VITE_SOLANA_CLUSTER=devnet`、プログラムは devnet にデプロイ済みであること)、`pnpm --filter app dev --host` で LAN に公開し、`VITE_VERIFIER_URL=http://<ノート PC の LAN IP>:8791` を設定し、verifier を `CORS_ORIGINS=http://<ノート PC の LAN IP>:5173` で起動します。ウォレットはその端末のウォレットアプリ内ブラウザで開きます。

## devnet の SOL (重要)

店主 (Duka) のウォレットは `Claim` と `PhotoSeen` アカウントの rent と手数料、支払い時の USDC 用トークンアカウント作成に SOL を使います。スポンサーと監査人のウォレットも手数料が要ります。撮影の前に、各デモ用ウォレットへ 0.05 SOL 程度を送るか airdrop してください。公開 devnet faucet は回数制限があるため、当日ではなく前日までに済ませてください。

## 本当のこと / モックの部分

- **オンチェーンの部分は本物です**: エスクロー、コード導出 (SlotHashes)、Ed25519 署名の検証 (2-of-3)、写真の重複防止、異議申し立て期間、支払い。ローカルバリデーターで 21 テストと E2E が通ります。
- **verifier の鍵はデモではビルダーが運用しています**: 3 つの鍵 (モデル A、モデル B、監査人) は同じマシンにあり、独立した第三者ではありません。Auditor の署名も、デモでは verifier の鍵または接続したウォレットで代用します。
- **mock モード** は固定の判定 (既定は 2500 bps で合格) を返します。画像は見ていません。自動テスト用です。
- **Claude モード** は実際の画像認識に Claude を呼びます。実際の冷蔵庫写真での精度はまだ検証していません (合成画像で配線の確認のみ)。
- **コードカードは再利用 (古い写真の流用) を防ぎますが、その場の演出 (一時的に競合品を並べる) は防げません**。
- **テスト USDC** はスポンサーのウォレットで作るミントで、本物の USDC ではありません。
- 写真そのものはオンチェーンに無く、ハッシュだけが載ります。画像は verifier が保存します (`verifier/data/photos/`、gitignore 対象)。
- 仕様 JSON (既存ブランド一覧など) はハッシュだけがオンチェーンです。JSON は作成したブラウザの localStorage と verifier の `/spec/:hash` にあり、Duka は取得したものをチェーンのハッシュと照合します。verifier も `/verify` で spec のハッシュを `specHash` と照合し、一致しなければ署名しません。
- **判定の取り直し**: claude モードでは (申請, 写真) ごとの最初の判定を保存して返すため、同じ写真で再実行しても結果は変わりません。ただし別の写真なら新しい判定になり、店主は提出する署名を選べます。閾値は 2 以上を推奨します。
- Claude API の一時的な障害 (レート制限、タイムアウトなど) は 502 を返し、何も署名しません (FAIL として記録されません)。
- 「下段」はカードを置く場所の指示で、合否は冷蔵庫全体の競合シェアで決まります (下段だけのシェアは検査していません)。
- 未払いの Passed / Disputed 申請ぶんの資金は `withdraw_remaining` で引き出せません。期間終了後は新しい提出もできません。監査人が 7 日間 Dispute を解決しない場合は誰でも `expire_dispute` で店に有利に解放できます。

## トラブルシュート

- `Buffer is not defined` など: `app/src/polyfills.ts` が `window.Buffer` を設定します。`main.tsx` の先頭で import されているか確認してください。
- エアドロップが 429: 公開 devnet RPC の制限です。時間を置くか faucet を使うか、`VITE_RPC_URL` を設定してください。
- ビルド時の `fs` / `process` の警告は `@anchor-lang/core` 由来で、ブラウザでは問題ありません。
- `Ignored build scripts: bufferutil, utf-8-validate` は任意のネイティブ高速化なので無視して構いません。
- `No space left on device`: `cd anchor && cargo clean` で容量を空けてください。
