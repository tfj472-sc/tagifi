# TagiFi

TagiFi (旧名 Halisi。「Halisi」はスワヒリ語で「本物」) は、スマホ、PC、バイク、工具、ブランド品など、**あらゆる物**に安全な NFC チップ (NXP NTAG 424 DNA) を付け、スマホでタップするだけで「そのチップは本物か」「タップした人は今その物の目の前にいるか」を確かめて、その場で売り買いできる Solana アプリです。主な対象は iPhone の Safari で開くウェブアプリです (Android の Chrome でも動きます)。

- **中心は対面の 1 対 1 の売買 (2 タップ)** です。売り手がその物のチップをタップすると売り出しが始まり、10 分間だけ支払いを受け付けます。目の前の買い手がチップをタップ (またはスキャン) してその場で払うと、所有権が Solana devnet 上で買い手に移ります。10 分を過ぎたら、売り手がもう一度チップをタップして売り出し直します。
- **支払いはウォレットからウォレットへの USDC だけ**です (Circle の devnet USDC。https://faucet.circle.com で Solana Devnet を選んで受け取ります)。代金は所有権の移転と同じトランザクションで売り手のウォレットに入ります。M-Pesa のコードは残してありますが、`PAYMENTS_MPESA` で止めてあり、既定はオフです (理由は「正直な制限」)。
- マーケット (ショップ画面 `#/shop` と商品ページ `#/item`、配送して受け渡しのときに払う注文、24 時間の支払いウィンドウ) は二次的な機能です。
- チップごとに、発行者、所有者、状態 (Active / Stolen)、所有履歴をオンチェーンで持ちます。盗難届が出た物は、誰がタップしても赤く表示され、譲渡も販売もできません。盗品はスマホに限りません。NFC チップを付けられる物なら何でも対象で、カテゴリは自由入力です。カード型の物には、カード形状の NFC タグ (NTAG 424 DNA の IC カード) を使えます。なお、磁気ストライプはスマホで読めないため、磁気カードそのものでの識別はできません。
- 買い手と売り手は WhatsApp で直接話せます (wa.me のリンクで開くチャット)。本人がプロフィールでオンにしたときだけで、電話番号は TagiFi の画面には出ません。
- ハードウェアなしのデモ用に、売り手の画面にバーチャルチップの QR コードを出せます。20 秒ごとと読み取られるたびに新しいコードになり、買い手はスマホのカメラで読むだけです。
- 本物と確認できた物は、`#/short` で 15 秒の縦型プロモ動画を作れます (商品写真、AI で作った 3D モデルの回転、オンチェーンの事実だけのキャプション。録画はブラウザーの中で行います)。
- ログインは、ウォレット接続に加えて Privy (Google、メール、ウォレット、2 段階認証) にも対応します。Privy が有効なら、ログイン前は最初に登録 / ログインの画面を出し、ログインする (またはウォレットを直接つなぐ) と通常の画面になります (チップをタップしたときの確認画面と配達員のリンクは、ログインなしで開けます)。右上はウォレット (アドレス、USDC と SOL の残高、devnet の USDC / SOL の受け取り) とアカウントの設定のメニューです。画面は lu.ma のイベントページ風 (ぼかした商品写真の背景、すりガラスのカード、ピル型のボタン、書体は EB Garamond) で、ライト / ダークを切り替えられます。

設計の詳細は [docs/DESIGN.md](docs/DESIGN.md)、2 分のデモ台本は [docs/DEMO.md](docs/DEMO.md)、コード構成の整理と今後のリファクタリングは [docs/REFACTORING.md](docs/REFACTORING.md) を見てください。

## 名前について (TagiFi と halisi)

利用者に見える名前 (画面、ページのタイトル、PWA の名前、メッセージの文面、Privy のウォレット名「TagiFi account」) は TagiFi です。内部の識別子は halisi のままにしています: プログラム名と `anchor/programs/halisi`、IDL `halisi.json`、環境変数 `HALISI_*`、署名メッセージの接頭辞 `HLS1TAP` / `HLS1PAY`、chip_hash と鍵分散の文字列 `HALISI-CHIP` / `HALISI-CHIP-STATIC` / `HALISI-SDMFILE`、localStorage のキー `halisi:*`、CSS 変数 `--halisi-*`、Vercel プロジェクト `halisi` とその URL です。

画面と文面の言葉は英語だけで書き、スワヒリ語は使いません。以前の標語「ni halisi」(「本物だ」) は、ヘッダー、登録画面、スキャン画面、チェック画面、商品ページ、ビジネスの案内、Privy のログイン画面、注文のメッセージから外し、自然な英語にしました (ヘッダーは「know it’s genuine」。GENUINE の帯は見出しと同じ言葉を繰り返さず、注文完了のメッセージは所有権が移ったことだけを伝えます)。`app/test/english-copy.test.ts` は、`app/src`、`app/api`、`index.html`、PWA のマニフェストに「ni halisi」や、よく使うスワヒリ語の単語 (karibu、asante、sawa、habari など) が戻ると失敗します。識別子から作られて利用者に見える文字列だけは、識別子を変えられないので旧名のままです: 写真の署名メッセージの接頭辞 `Halisi photo v1` (ウォレットの署名画面に出ます)、devnet のデモ発行者名「Halisi Demo Issuer」(チェーン上の記録)、本番の URL `halisi-five.vercel.app` (Vercel プロジェクト名)。

理由: chip_hash と各チップの鍵は `HALISI-...` の文字列から作るので、変えると登録済みのすべての物の PDA と、書き込み済みのすべてのチップの鍵が変わります。署名メッセージの接頭辞はデプロイ済みのプログラムが検証します。環境変数の名前は Vercel に設定済みで、localStorage のキーを変えると利用者の設定 (テーマなど) が消えます。新しく足すもの (Postgres のテーブル `tagifi_*`、3D の `TAGIFI_3D_*` など) には tagifi を使います。

## 正直な制限 (先に読んでください)

- **バーチャルチップ**: ハードウェアなしで試せるよう、サーバーが「仮想チップ」を発行し、本物と同じ暗号 (SUN) の URL を作ります。画面では virtual と表示します。実物の保証にはなりません。シミュレーター (バーチャルチップとその QR コード、静的ステッカー、`PAYMENTS_MPESA=1` のときのモック M-Pesa) はローカルでは既定でオン、デプロイ環境 (Vercel または `NODE_ENV=production`) では既定でオフです。公開デモで見せるときだけ `HALISI_ENABLE_SIM=1` にします。
- **M-Pesa は止めてあります** (`PAYMENTS_MPESA` 未設定 = オフ)。M-Pesa の Send Money (個人間の送金) には、サーバーが支払いを確かめられる API がありません。サーバーで確かめられるのは Daraja の STK プッシュ (事業者のショートコードへの支払い) だけで、その場合は代金がプラットフォームに入り、売り手への支払いと返金をオフチェーンで行うことになります (エスクローなし)。そのため既定ではウォレット間の USDC だけにしています。オフの間は `/api/mpesa` のすべての操作が 503 `MPESA_DISABLED` を返し、画面にも M-Pesa と KES の価格を出しません。`PAYMENTS_MPESA=1` で元の動き (モック、または鍵があれば Daraja サンドボックス。実際のお金は動きません) に戻せます。モックは約 8 秒後に「支払い済み」になり、Daraja を設定するとモックは受け付けません。
- **USDC は devnet のテスト用**です。買い手のウォレットには USDC (faucet.circle.com、Solana Devnet) と手数料の SOL が要ります。SOL は、API に `HALISI_SPONSOR_SECRET` があれば新しいウォレットに 1 回だけ 0.02 SOL を送ります (devnet だけ)。なければ devnet の faucet で入手します。この補充は購入だけでなく、利用者が署名するすべてのトランザクション (発行者の登録、チップの登録、売り出しと取り消し、譲渡、盗難届など) の前に `useSendTx` が自動で行います。トランザクションの命令から、手数料、作るアカウントの家賃 (rent)、ウォレット自身の rent 免除の額を計算し (`app/src/lib/feeGuard.ts`。rent の単価はクラスターから 1 回読みます。devnet は 1 バイト 5,080 lamports で、ローカルとメインネットの 6,960 より安いため)、足りないときだけ、ローカルではエアドロップ、devnet では sponsor を 1 回だけ使います (同じウォレットのトランザクションは 1 つずつ確認するので、二重には送りません)。タップが要る操作 (チップの登録、売り出し、売り出し直し、譲渡、購入) は、タップを使う前に SOL を確かめるので、補充できなくてもタップは無駄になりません。無料の補充は、使ったあと (または API が `SPONSOR_USED` と答えたあと) はそのページでもう API に頼みません。サーバー側の 1 時間 3 回の制限 (ネットワークごと) は、実際に送った補充だけを数えます。補充中は画面の上に進み具合を出します。補充できないとき (プロフィールがない、プロフィールを読めなかった、無料の補充を使い切った、補充が混み合っている、プロフィールと別のウォレット、ログアウト中、サーバーに sponsor がない) は、何をすればよいか (`#/account` でプロフィールを保存、faucet.solana.com やウォレットメニューの「Get devnet SOL」) を伝えます。シミュレーションの `AccountNotFound` (手数料を払うウォレットがまだチェーンにない) も、そのままではなく「Your wallet has no SOL for network fees yet...」と表示します。USDC 価格のない売り出しは、M-Pesa がオフの間は誰も払えないので、画面がそう伝えます (注文の作成は 409 `NO_USDC_PRICE`)。
- **NTAG213/215 は安全ではありません**。署名つき静的 URL を書くだけなので、コピーやクローンができます。UI にも「low security / clonable」と出します。安全なのは NTAG 424 DNA (SUN) だけです。静的ステッカーは別の chip_hash 空間 (`sha256("HALISI-CHIP-STATIC" || UID)`) に置くので、本物のチップの UID で静的 URL を作っても、そのチップの物の証明には使えません。
- チップの鍵は 2 種類です。`HALISI_K_META_HEX` (SDMMetaReadKey) は全チップ共通で、`HALISI_K_FILE_HEX` はサーバーだけが持つ親鍵です。各チップには、親鍵と UID から NXP AN10922 の方式で作ったそのチップ専用の SDMFileReadKey を書き込みます (`pnpm chip-keys`)。1 枚のチップから鍵を抜かれても、偽造できるのはそのチップだけです。ただし親鍵が漏れると全チップを偽造でき、`update_config` では差し替えられません (全チップの書き直しが必要)。共通の K_meta が漏れると、各チップの UID と読み取り回数は読めます (タップの追跡) が、タップの偽造はできません。
- 開発用の既定キー (全ゼロ) は公開されているので、誰でも偽のタップを作れます。工場出荷のままのチップや NXP のサンプル URL は、チップ専用の鍵が違うのでローカルでも BAD_CMAC になります (仕様どおり)。デプロイ環境では、`HALISI_K_META_HEX` / `HALISI_K_FILE_HEX` が未設定、全ゼロ、または同じ値だと API はタップの検証を拒否します。`HALISI_STATIC_HMAC_SECRET`、2 つの署名鍵、Upstash、`SOLANA_RPC_URL` も同じで、足りないと該当リクエストを拒否し、`/api/health` の `problems` に名前を出します。
- 信頼の根は 2 つの鍵 (タップ検証鍵とペイメントオラクル鍵。オラクル鍵は M-Pesa がオンのときだけ使います) です。漏れたときは管理者が `update_config` で差し替えられます。シール剥がしでチップを別の物に貼り替える攻撃は防げません。
- Upstash Redis はローカルでは任意 (メモリ) ですが、デプロイ環境では必須です。リプレイ防止 (タップのカウンター消費) は Redis の Lua で原子的に行います。長く残す記録 (プロフィール、注文、ビジネス申請) は `POSTGRES_URL` があれば Supabase Postgres に置きます (「データの保存先」)。
- 承認済みの発行者なら、まだ登録されていないチップを手元でタップして登録できます (チップは発行者に紐づいていません)。シリアル (`serial_hash`) の一意性も強制しません。
- **支払いを受け付けるのは売り出しから 10 分間 (対面) か 24 時間 (配送) だけ**です。判定はチェーンの時刻で行い、過ぎると `buy_with_usdc` はエラー `SaleExpired` になります。M-Pesa がオンのときだけ、ウィンドウ内に始めた M-Pesa の支払いを 5 分の猶予内に完了できます。猶予内に完了しなかった M-Pesa の支払いは、同じ KES 価格で売り出し直されない限り、オフチェーンでの返金が必要です (エスクローなし)。
- 商品写真と 3D スキャンはチェーンではなく API のストア (デプロイ環境では Upstash Redis) に置きます。本物かどうかの判定には使いません。
- WhatsApp: 電話番号は TagiFi の画面にも API の応答の項目にも出ませんが、wa.me のリンクの中には入っています。相手がチャットを開けば、WhatsApp の中では番号が見えます。だからオプトイン (既定オフ) で、渡すのは売買の相手だけです。
- バーチャルチップの QR コードは、チップの URL と同じく、次のタップが使われるまで有効です。写真に撮られたコードは、新しいコードに替わったあとでも 1 回は使えます (サーバー側で古いコードを失効させる機能はまだありません)。
- Privy の SMS ログインは使いません。利用者はケニアにいて、国際 SMS には Privy の有料プランが必要なためです。
- 未検証: 実機の NFC (Android の Web NFC) と本物の NTAG 424 DNA (チップ専用の鍵での書き込みを含む)、Daraja サンドボックス、本物の Supabase Postgres (テストは pg-mem で行っています)、Privy の実際のログインを通した画面、iPhone の Safari と Android の Chrome でのプロモ動画の録画と共有シート。devnet のプログラムと Vercel の本番 API の組み合わせは `pnpm e2e:devnet` で確認済みですが (2026-11-28、バーチャルチップとモック M-Pesa を使用。USDC 購入は devnet USDC を持たないため省略)、それは改名とウォレットのみの支払いより前の古いビルドです。今のコードはまだデプロイしていません (「現在のデプロイ」)。

## 構成

```
solanahack/
├── anchor/
│   ├── programs/halisi/      # Anchor 1.2.2 プログラム (8 命令 + 管理系)
│   └── tests/halisi.ts       # 25 テスト
├── app/
│   ├── api/                  # Vercel Serverless Functions 8 個 (各領域 1 つ、?op= で振り分け)。_lib に共通コード
│   │                         #   (chips/、db/、mpesa/、integrations/、contact.ts、sale-window.ts、routes.ts など)
│   ├── db/migrations/        # Postgres のスキーマ (001_init.sql。api/_lib/db/schema.ts に同じ文面を埋め込み)
│   ├── shared/               # フロントと API の契約 (リクエスト / レスポンスの型とエラーコード。型だけ)
│   ├── server/dev.ts         # 同じハンドラーをローカル (8792) で動かす
│   ├── test/                 # API とフロントの純粋なモジュールの単体テスト (node:test、31 ファイル)
│   └── src/                  # Vite + React 19 + MUI 9 + wallet-adapter (+ Privy)。components/design がデザインシステム
├── scripts/
│   ├── sync-idl.mjs          # anchor build の IDL と型を app/ にコピーし、API 用の program-id.ts と program-constants.ts を生成
│   ├── e2e-local.sh          # 検証用バリデーターと API を起動して E2E を実行し、PID で停止
│   ├── e2e-local.ts          # E2E 本体
│   ├── e2e-devnet.ts         # デプロイ済みの devnet プログラムと本番 API に対する E2E
│   ├── sandbox-local.sh      # セキュリティテスト用に、ローカルのバリデーター、API、フロントを常駐させる
│   ├── sandbox-setup.ts      # サンドボックスの初期設定 (sandbox-local.sh が実行)
│   ├── chip-keys.ts          # 本物の NTAG 424 DNA に書き込むチップ専用の鍵 (pnpm chip-keys)
│   ├── devnet-admin.ts       # admin の操作 (pnpm admin)
│   ├── gen-deploy-secrets.ts # 本番の秘密の値を作る
│   └── migrate-kv-to-postgres.ts # Redis の長く残す記録を Postgres へ写す (1 回だけ。既定は確認だけ)
├── modal/vggt_service.py     # 3D スキャンのサービス (Modal 上の VGGT)
├── rpc-proxy/                # ブラウザー用の Solana RPC プロキシ (Cloudflare Worker。Helius の API キーを隠す)
└── docs/DESIGN.md, docs/DEMO.md, docs/REFACTORING.md
```

プログラム ID: `BVyxdfudxxTNo5CWQPpDuoWPfcN2Zwu1Y4WFuPWjXCUq` (`app/src/program/idl/halisi.json` の `address` から読みます)。

## 必要なもの

Node 22、pnpm 10.8.1 (**npm は使いません**)、Rust、Solana CLI 4.4.1、Anchor CLI 1.2.2。

```sh
source ~/.cargo/env
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"
pnpm install
```

ディスクの空きが少ないときは `anchor/target` (約 0.2〜0.9GB) が容量を使います。`anchor/target/debug` は消しても、再度 `anchor test` をビルド付きで走らせるまで問題ありません。

## ローカルで動かす (localnet)

ターミナルを 3 つ使います。

```sh
# 0. ビルドと IDL コピー (最初の 1 回、プログラムを変えたら再実行)
pnpm anchor:build
pnpm sync-idl

# 1. ローカルバリデーターにプログラムを載せて起動。最後の引数はアップグレード権限者 (Init config できる唯一のウォレット)。
#    ブラウザのウォレットの公開鍵を入れます
solana-test-validator --reset --ledger /tmp/halisi-ledger \
  --upgradeable-program BVyxdfudxxTNo5CWQPpDuoWPfcN2Zwu1Y4WFuPWjXCUq anchor/target/deploy/halisi.so <あなたのウォレットの公開鍵>

# 2. API (ポート 8792)。鍵は app/.keys/ に自動生成されます (gitignore 対象)。
#    支払いは USDC だけ。M-Pesa (モック) も試すなら PAYMENTS_MPESA=1 を付けます
SOLANA_RPC_URL=http://127.0.0.1:8899 pnpm dev:api

# 3. フロントエンド (ポート 5199。/api は 8792 に転送されます)
VITE_SOLANA_CLUSTER=localnet pnpm dev
```

`http://localhost:5199` を開き、ウォレット拡張機能のネットワークを `http://127.0.0.1:8899` に向けて接続します。止めるときは各プロセスを Ctrl+C で止め、`rm -rf /tmp/halisi-ledger` で台帳を消します。ローカルでは `POSTGRES_URL` も Upstash も要りません (記録はメモリのストアに置きます)。ローカルの Postgres で試すときは `POSTGRES_URL=postgres://...?sslmode=disable` を API に渡します。

画面の順番 (詳しくは DEMO.md):

1. `#/issuer`: アップグレード権限者のウォレットで「Init config」(このウォレットが管理者になります。タップ検証鍵とオラクル鍵は `/api/health` から自動入力。USDC ミントはテスト用を作って入れる)。発行者として登録し、管理者が承認します。API の鍵を差し替えたときは、同じ画面の「Use the API's keys」でオンチェーンの設定を更新します (`update_config`)。Privy でログインした会社は `#/biz` から申請し、管理者が `#/admin` で審査することもできます (オンチェーンの `approve_issuer` の代わりにはなりません)。
2. `#/issuer`: 新しいチップをタップ (または `#/sim` でバーチャルチップを発行) して名前、カテゴリ、シリアルを入れ、登録します。
3. `#/sell` (売り手): 物を選び、USDC の価格を入れて「Scan the chip to start」でチップをタップすると、10 分の売り出しが始まります (Sell タップ + `list_for_sale`)。売り出し中の画面には残り時間、取り消しと条件の変更、チップがこのブラウザーで発行したバーチャルチップなら「Show QR for the buyer」が出ます。10 分を過ぎたら「Reopen for 10 min (scan the chip)」で売り出し直します。
4. `#/scan` (最初に開く画面、買い手): チップをタップ (iPhone はチップにかざすと通知から開く、バーチャルチップは QR コードをカメラで読む) すると、チェック画面 `#/t` に本物 / 不明 / 盗難 / 発行者未承認と、売り出し中なら支払いボックスが出ます。そのタップがそのまま支払い用のタップになり、USDC で払います。支払いボックスは USDC の残高と手数料の SOL を表示し、足りなければ「Get devnet USDC」(faucet.circle.com) と「Copy my address」を出します。
5. `#/items` (My items): 写真の設定、3D スキャン、売り出し画面へのリンク、譲渡 (新しい持ち主のアドレスと**新しいタップ**が必要)、盗難届、回復。
6. `#/shop` (Marketplace) と商品ページ `#/item?a=<物のアドレス>`: 売り出し中の物を写真、本物バッジ、価格、残り時間つきで表示します。ログインした買い手は「Order with delivery」で配送の注文を出せます (`#/orders`、`#/order?id=`、配達員用のリンク `#/courier?t=`)。売り手はその注文向けに、その買い手だけが払える 24 時間の売り出しを始めます。
7. `#/account`: プロフィール (表示名、ケニアの電話番号) と WhatsApp のオン / オフ。
8. `#/short?a=<物のアドレス>`: プロモ動画 (商品ページの「Make a promo video」から。本物の物だけ)。
9. `#/ledger`: 全アイテムと最近の移転の一覧。admin のウォレット（Config.admin）だけに表示（タブも admin だけ）。ほかの人は各アイテムのページで履歴を見る。

`#/buy?item=` は古いリンク用です。

### 対面の売買と支払いウィンドウ (2 タップ、10 分)

- 1 回目のタップは売り手です。API は Sell タップを、その物のチェーン上の持ち主にだけ出します (ほかは 403 `NOT_OWNER`。不明な物と盗難の物には出しません)。`list_for_sale` は同じトランザクションの中の Sell タップの署名を確かめてカウンターを消費し、チェーンの時刻を `Sale.created_ts` に記録します。だから物を手に持っている人しか売り出せません。
- 2 回目のタップは買い手です。USDC の購入 (`buy_with_usdc`) は Buy タップの署名と、買い手が見た価格 (`expected_price_usdc`) が売り出しと一致することを求め、USDC の移動と所有権の移転を 1 つのトランザクションで行います。
- ウィンドウは売り出しごとに `Sale.window_secs` で決まります: 対面は `SALE_WINDOW_SECS` = 600 秒 (10 分)、配送は `DELIVERY_WINDOW_SECS` = 86400 秒 (24 時間、`reserved_buyer` の買い手だけが払える)。過ぎるとエラー `SaleExpired` (6014)、決まった値以外のウィンドウは `InvalidWindow` (6015)、指定の買い手以外は `NotReservedBuyer` (6016) です (末尾に追加したので既存のコードは変わりません)。M-Pesa がオンのときだけ、`complete_mpesa_sale` はさらに `MPESA_GRACE_SECS` = 300 秒後まで受け付けます。
- API も同じ判定で早めに断ります。購入用のタップ (`POST /api/tap`、action が Buy) は、売り出していなければ `NO_SALE` (404)、指定の買い手以外は `NOT_RESERVED_BUYER` (403)、ウィンドウを過ぎていれば `SALE_EXPIRED` (409) です。断ったタップは消費しません。
- 過ぎた売り出しは、持ち主が新しい Sell タップで売り出し直します (relist: Sell タップ + `cancel_sale` + `list_for_sale` を 1 つのトランザクションで送り、新しい `created_ts` で始まります)。価格の変更も同じ組み合わせなので、ウィンドウがやり直しになります。払われなかった物はチェーン上は売り手のままです。
- 3 つの秒数はプログラムの `#[constant]` で、IDL に入ります。フロントは IDL から読み (`app/src/lib/sale.ts`)、API は `pnpm sync-idl` が IDL から生成する `app/api/_lib/program-constants.ts` を読みます。画面の文言 (「10 min」など) も定数から作ります。値を変えるときは、プログラムの定数を変えて `pnpm anchor:build` と `pnpm sync-idl` を実行し、anchor テストの数値を直します。

### バーチャルチップの QR コード

- 売り手の売り出し中の画面 (`#/sell`) に「Show QR for the buyer」が出るのは、対面の売り出しが開いていて、チップがバーチャルチップで、このブラウザーがそのチップの UID を知っている (ここで発行した) ときだけです。本物のチップと配送の売り出しには出ません。`#/sim` でもチップごとに QR を出せます (売り出しなしの「Check」用)。
- QR コードの中身は本物のチップと同じ形の URL (`<app>/t?picc=..&cmac=..`、毎回新しいカウンター) で、買い手はスマホのカメラで読むだけです。開いたチェック画面は普通のチップのタップと同じに動きます。
- API: `POST /api/sim?op=qr` (`{ uid, item? }`。URL、カウンター、`refreshMs` 20000、`statusPollMs` 2500 を返す) と `GET /api/sim?op=qr-status&uid=&counter=` (`consumed`: このコードか、それより後のタップが使われた)。画面は 2.5 秒ごとに状態を聞き、読まれたらすぐに、読まれなくても 20 秒ごとに新しいコードを出します。レート制限は IP ごとに QR 30 回 / 分、状態 120 回 / 分です。シミュレーターがオフなら `SIM_DISABLED` です。
- 全画面表示 (白地、iPhone の Safari は全画面 API がないので画面いっぱいの表示だけ) と、表示中の画面のスリープ防止 (Wake Lock) があります。タブが裏に回ると止まり、戻ると再開します。コードは `app/src/components/qr/`。

### WhatsApp で連絡 (クリックで開くチャット)

- `#/account` のスイッチでオン / オフします (既定オフ)。番号はプロフィールの電話番号 (ケニアの +254…) で、別の入力欄はありません。
- ボタンは、商品ページ (ログインしていて売り手ではない人、売り出し中の物: `GET /api/account?op=contact&item=`)、注文ページ (買い手と売り手が互いに: `GET /api/orders?op=contact&id=`)、配達員のページ (`X-Courier-Token` で、買い手か売り手: `GET /api/orders?op=contact&with=buyer|seller`) にあります。リンクはボタンを押したときにだけ API に聞き、wa.me を新しいタブで開きます。
- 応答は `{ available, url?, text?, name?, with? }` です。プロフィールがない、オフにしている、電話番号がない、はどれも同じ `{ available: false }` なので、あるウォレットに TagiFi のプロフィールがあるかは分かりません。番号はリンクの中だけで、項目としては返さず、ログにも書きません。IP ごとと利用者ごとに 60 回 / 10 分の制限があります。
- 通知 (`MESSAGING_PROVIDER`: WhatsApp Cloud API、Africa's Talking、モック) はこれとは別で、任意です。

### 商品写真

- 商品ページと My items の「Add photo」から設定します。ブラウザーで長辺 800 px に縮小し、150 KB 以下の JPEG (入らなければ WebP) に変換します。位置情報などの EXIF も消えます。
- アップロード (`POST /api/photo`) はウォレットで署名します (署名した時刻は 5 分前から 1 分先まで有効)。API はアップロードのたびにチェーンを読んで権限を確かめます。設定できるのは、今の持ち主 (いつでも) と、管理者が今も承認している発行者 (物が最初に持ち主を変えるまで) だけです。持ち主は発行者より優先し、古い署名つきアップロードで新しい写真を元に戻すことはできません。
- 写真は `GET /api/photo?item=<物のアドレス>` で誰でも見られます (CDN で 60 秒、「写真なし」は 30 秒キャッシュ)。写真のない物はカテゴリのアイコンを表示し、背景はブランドの色になります。

### 3D スキャン

- 持ち主 (と最初の譲渡までは承認済みの発行者) は、商品ページの「3D scan」カード (My items とビジネスダッシュボードの Inventory / Chips からもリンク) で、物の周りを歩きながら 6 枚 (正面、背面、左右、上、斜め) を撮ります。スマホではカメラが開きます (最大 8 枚)。写真はブラウザーで長辺 1280 px、500 KB 以下の JPEG にし (7〜8 枚のときは 4 MB に収まるようさらに小さく)、ウォレットで署名して `POST /api/photo?op=3d-start` に送ります。進み具合 (Queued → Building、経過時間) はページを再読み込みしても続きから表示します。
- 3D モデル (色付きの点群 GLB) がある物は、商品ページで Photo / 3D を切り替えて誰でも回して見られ、マーケットの商品カードに「3D」バッジが付きます。スキャン日、モデルの指紋 (sha256 の短縮) と「Preview from a few photos - not a measurement」を表示します。本物かどうかの判定には使いません。
- ビューアーは three.js で、モデルを表示するときだけ読み込みます (最初の画面の JS は増えません)。点は、モデルそのものから測った点の間隔より少し大きい丸で描くので、2 万〜20 万点のモデルも隙間の少ない面に見えます (最初の表示で最低 1.5 px、スマホは 2 px。拡大すると点も大きくなります)。
- 本番のサービスは Modal 上の VGGT (`modal/vggt_service.py`、`modal deploy modal/vggt_service.py`) です。既定は CPU で動かし、Modal の毎月の無料クレジットの範囲に収めます (カード登録なし)。支払い方法を登録したあとなら `TAGIFI_3D_GPU=T4` (または L4) でデプロイすると約 10 倍速くなります。API は `TAGIFI_3D_URL` と `TAGIFI_3D_SECRET` でだけこのサービスを呼び、URL はブラウザーにもログにも出しません (URL には Modal のワークスペース名が入るので、ドキュメントにも書きません)。ローカルはシミュレーターのモック (約 5 秒で見本の形、「Simulated」と表示) です。
- 点群に残すのは物だけです。VGGT は元の写真のまま動かし (背景の模様はカメラの位置を決める手がかりになるため)、そのあと VGGT が実際に使った 518 px の画像ごとに、背景除去モデル (rembg の u2net。重みはイメージのビルド時に取り込み、ジョブ中にはダウンロードしません) で物の部分を切り出します。縦と横の写真が混ざると VGGT が付ける白い余白は切り落としてからマスクを作るので、同じ写真はいつも同じマスクになります。u2net が何も見つけなかった写真 (確率がどこも 0.5 に届かない) は、引き伸ばした背景の塊ではなく空のマスクとして扱います。マスクは深度と画素単位で重なるので、輪郭を 3 px 削ったマスク (細い部分は 1 px だけ削る) の上の点を残し、さらに各点を VGGT のカメラでほかの写真に投影して、見えている写真の半分以上でマスクの上に落ちる点だけを残します (1 枚だけマスクを間違えた隣の物やテーブルの点が消えます)。そのあと浮いた点 (近くの点から外れた点と、本体から離れた小さな塊) を取り除き、物が置かれた面 (テーブルや床。見つからなければカメラの平均の上向き) に合わせて物をまっすぐ立て、物の中心に合わせます。マスクがほとんど空かほとんど全面の写真が多いとき、写真どうしでマスクが合わないとき (1 つの物を撮っていない)、または物の点が少なすぎるときは、これまでどおり背景ごとの点群にします。どちらになったかはジョブの結果に `foreground: "masked" | "skipped"` として残ります (API はこの項目を読みません)。純粋な関数のテストは `python3 -I -B modal/test_foreground.py`、実物の写真での確認は `modal run modal/vggt_service.py::smoke --out-dir <フォルダー> --cases kitchen8,app4,mixed6` (デプロイ済みのアプリ、シークレット、ジョブには触れない一時的なアプリ) です。

### プロモ動画 (`#/short`)

- 商品ページの「Make a promo video」から開きます。ボタンは判定が GENUINE の物にだけ出し、それ以外の物でページを開くと、作れない理由を表示します。
- 15 秒、720×1280、30 fps の縦型動画です: 0〜5 秒は商品写真 (ぼかした背景の上でゆっくり動く)、5〜11 秒は 3D モデルの回転 (three.js。モデルがなければ写真が続く)、11〜15 秒は締めのカード。写真のない物はブランドの色とカテゴリのアイコンです。
- キャプションはオンチェーンの事実だけです: 名前、「Genuine · verified on Solana」、発行者、「Owner #N」(transfer_count)、「No theft report」(一度も盗難届が出ていないときだけ)、誰でも払える売り出し中なら USDC の価格と「Scan the chip to buy · pay in person」、そうでなければ「Verify it: scan the TagiFi chip」。記録にない事実は推測せずに省きます (文章を生成する AI は使いません。AI は 3D モデルを作る VGGT だけです)。
- 録画はブラウザーの中だけで行い、どこにもアップロードしません (`canvas.captureStream(30)` + MediaRecorder、約 5 Mbit/s)。形式は MP4 が録れればまず MP4 (Safari は MP4 だけ。最近の Chrome も MP4 を録れます)、録れなければ WebM (Chrome、Firefox) です。できた動画はダウンロードでき、ファイルを共有できる端末では共有シート (`navigator.share`)、できなければ「Share link on WhatsApp」を出します。録画中にタブを裏に回すと止まります。

### ログイン (Privy) とデザイン

- `VITE_PRIVY_APP_ID` を設定すると、ログインしていない人には最初に登録 / ログインの画面 (`components/AuthGate.tsx`: TagiFi のマーク、対面でタップして払う売買の一言、「Sign up」と「Log in」、支払いはウォレットからウォレットへ (devnet なら devnet USDC、ローカルならテスト用 USDC) という一行) を出し、タブも各画面も出しません。Privy で Google、メール、Solana ウォレットのいずれかでログインすると、開こうとしていた画面 (`#/item?a=...`、`#/buy`、`#/sell` などのリンクもそのまま) が出ます。共有された商品のリンクなどから来た人には、カードの上に「Sign up or log in to see <商品名>.」のように何のためのログインかを出します。プロフィールのない新しい人は、これまでどおり `#/account` でプロフィールを作ってから戻ります。Google でのログインはページを離れて戻ってくるので、この「プロフィールへ案内する」希望は sessionStorage (`halisi:onboard`、15 分で無効) に置き、戻ったときの最初のログインもログインとして扱います。ログアウトすると登録 / ログインの画面に戻ります。
  - ウォレットを直接つなぐ (Privy のアカウントなしで Phantom などを使う) のも、これまでどおりログインとして扱います。登録画面の「Use a Solana wallet directly」、チェック画面の「Use a wallet instead」、メニューの「Use a wallet directly」のどれでつないでも普通の画面になり、メニューの「Disconnect」で登録画面に戻ります。
  - 例外 (ログインなしで開ける画面) は `app/src/auth/gate.ts` の `PUBLIC_ROUTES` にまとめています: チップをタップしたときの確認画面 `#/t` (`/t?picc=..&cmac=..` から来る。誰がタップしても本物か盗品かがすぐ分かるように。払う前にはその画面がログインを求めます) と、配達員のリンク `#/courier?t=..` (配達員はアカウントを持たず、トークンで開くため) です。ログインしていない人の `#/t` にはタブを出しません (どれも登録画面に行くだけなので)。`#/courier` のヘッダーにはログインのボタンを出さず、ロゴもリンクにしません。そのページを開いただけでは Privy のコードも読み込みません (トークンが Google ログインの戻り先の URL や、プロフィール作成後に戻る先 `next=` に入らないように。`next=` には `#/t` と `#/courier` を入れません)。
  - ログインしているかもしれない人 (前回ログインしていた印 `halisi:signed-in`、Privy 自身のトークン、Google からの戻り、自動で接続するウォレットのいずれかがある人) には、Privy (とそのウォレット) の答えが出るまで中立の読み込み画面を出すので、ログイン済みの人に登録画面が一瞬見えることはありません。その間に開こうとしている画面のコードも読み込みます。どれもない人には、Privy のコードを待たずにすぐ登録画面を出します。Privy の準備ができる前に「Sign up」や「Log in」を押すと、ボタンが読み込み中の表示になり、準備ができたところで Privy の画面が開きます。
  - Privy のコードを読み込めない、または落ちたときは、これまでどおり普通の画面とウォレット接続ボタンにします。10 秒たっても Privy の準備ができないとき (遅い回線、Privy に届かない) も、登録画面で止めずに普通の画面を開き、ヘッダーには Privy が答えるまでウォレット接続ボタンを出します (読み込み画面は 4 秒たつと「Still connecting to sign-in…」と出します。待っている間に押したログインは取り消し、あとから急に開くことはありません)。次にログアウトしたときから登録画面に戻ります。
  - Privy はヘッダーの中で読み込み、ヘッダーは登録画面のときも出したままにしています (ロゴ、インストール、テーマの切り替えが使えます)。こうすると Privy とウォレットの橋渡しがページの間ずっと生きていて、登録画面からログインしたときもログインとして扱われます。登録画面と普通の画面が入れ替わったとき (ログイン、ログアウト) は、フォーカスを新しい画面の本文 (`main`) に移します。
  - ログイン後の右上は、アカウント (頭文字のアイコンと名前) とウォレット (短いアドレス) を並べたボタンです。押すと「Wallet」(アドレスのコピー、USDC と SOL の残高はメニューを開いたときに読む、Circle の faucet で devnet USDC、faucet.solana.com で devnet SOL (ローカルではローカルのバリデーターからテスト用の SOL)、埋め込みウォレットの秘密鍵のエクスポート (Privy の画面で行い、鍵はこのページに来ません)、TagiFi アカウントと直接使うウォレットの切り替え) と「Account」(プロフィール (名前、電話、WhatsApp の設定)、注文、ビジネス、管理者の審査 (管理者のウォレットのみ)、2 段階認証、ログアウト) のメニューが開きます。2 つのグループは読み上げソフトにもグループ (`role="group"`) として伝わります。
  - ウォレットのない人には Privy の埋め込み Solana ウォレットを作ります。2 段階認証 (パスキーまたは認証アプリ) はこのメニューから登録でき、埋め込みウォレットで署名するときに Privy が 2 つ目の要素を求めます。SMS ログインは使いません (国際 SMS には Privy の有料プランが必要なため)。チェーンのコードは変わらず、ログインしたアカウントは「TagiFi account」という普通の wallet-adapter のウォレットとして署名します。
  - ログインすると (Google でページを離れて戻ってきた場合も) TagiFi account を使うウォレットに選び、つなぎます。新しい人の埋め込みウォレットは Privy がログインのあとに作るので、それができた時点で選んでつなぎ、再読み込みは要りません (以前は wallet-adapter が新しく選んだウォレットの接続の知らせを聞く前に知らせが出てしまい、「Preparing your wallet…」のまま止まっていました)。前回のセッションが戻ったときは、別のウォレットを選んでいればそのままです。ログイン中にウォレットが 1 つも選ばれていない状態 (覚えていたウォレットがつながらなかった、ウォレット側で切断された、直接つなごうとしたウォレットで断った) になったら、TagiFi account に戻します。判定は `app/src/auth/accountWallet.ts` にあります。メニューの「Log out」は、Privy からログアウトしてから直接つないだウォレットを切断します。
  - 登録画面が出るかは `VITE_PRIVY_APP_ID` があるかどうかだけで決まります。ローカルのサンドボックス (`scripts/sandbox-local.sh`) も `app/` で Vite を起動するので、`app/.env.local` にこの値があれば登録画面が出ます。アカウントなしで試すときは、`app/.env.local` のその行を消すか空にして Vite を起動し直します。未設定なら登録画面は出さず、従来どおりヘッダーのウォレット接続ボタンだけです (`pnpm e2e:local` などの E2E は画面を使いません)。
- 画面は lu.ma のイベントページ風です: 商品ページなどでは商品写真をぼかして画面全体の背景にし (写真がなければブランドの色)、その上にすりガラスのカード、ピル型のボタン、影はほぼなし、書体は EB Garamond です。盗難の物は赤、注意が要る状態は黄色の色味を背景に足します。登録 / ログインの画面だけは、その背景の上に、点と線がゆっくり動くネットワークのアニメーション (Vanta.js の NET 風。`vanta` パッケージは今の three.js では線が正しく描けないため、アプリの three.js で描いています) を薄く重ねます。その前のスプラッシュには出しません (スプラッシュを見るのはほとんどがログイン済みの人で、遅い回線では three.js (gzip で約 140 kB) が Privy のコードと取り合いになるため)。three.js はこの画面で初めて読み込み、動きを減らす設定では止まった 1 枚の絵、タブが隠れている間は描かず、1 秒に最大 60 枚 (スマホは 30 枚)、WebGL が使えなければ今までの背景だけになります。線や点が重なっても濃くならない (いちばん濃いものだけが見える) ので、上の文字のコントラストが重なりで下がりません。ログインして画面が消えると、すぐに描くのをやめて 0.2 秒で消え、その後 WebGL を解放します。部品は `app/src/components/design` (`BackdropProvider` / `useItemBackdrop`、`NetBackground`、`GlassCard`、`MetaRow` / `MetaList`、`PillButton`、`SectionHeader`、`ItemHero`) にあり、各画面の主な操作は 1 つ (`PillButton emphasis="key"`) です。
- テーマはヘッダーのボタンで System → Light → Dark を切り替え、選択はブラウザーに保存します (System は OS の設定に従います)。

## データの保存先

- **Supabase Postgres** (長く残す記録): プロフィール、ビジネス申請、注文とそのリンク。テーブルは `tagifi_schema_version`、`tagifi_profiles`、`tagifi_biz_applications`、`tagifi_orders`、`tagifi_order_links` で、どれも記録の JSON と検索用の列、元の Redis の TTL と同じ `expires_at` を持ちます。API は `POSTGRES_URL` (Supavisor のプール URL) で、プールの postgres ロールとして接続します (1 インスタンスあたり 3 接続まで)。
  - スキーマは起動時 (コールドスタート) に自動で作成・更新します (トランザクション + `pg_advisory_xact_lock`、`tagifi_schema_version` に版を記録)。DDL は `app/db/migrations/001_init.sql` と `app/api/_lib/db/schema.ts` に同じ文面で入っています (テストが一致を確かめます)。次の変更は両方に新しい版を足し、新しいテーブルには同じ RLS と REVOKE を付けます。
  - すべてのテーブルで行レベルセキュリティを有効にし、ポリシーは 1 つも作りません。さらに Supabase の `anon` と `authenticated` ロールから全権限を REVOKE します。だから Supabase の公開キー (anon / publishable) ではどのデータにも届きません。
  - `POSTGRES_CA_PEM` を設定するとサーバー証明書を検証します。未設定でも通信は暗号化されますが、証明書は確かめません (盗聴は防げますが、経路上の能動的な中間者は防げません)。
  - `/api/health` の `db` (`kind`、`ok`、`latencyMs`、`schemaVersion`、`code`) で状態が分かります。使えないときは `problems` に名前が出て、リクエスト中の障害は 503 `DB_UNAVAILABLE` (設定の誤りは `MISCONFIGURED`) です。
  - **`POSTGRES_URL` が未設定なら**、これらの記録は以前と同じキーと TTL で Redis のストアに置きます (ローカル、テスト、サンドボックス、E2E はこれです)。デプロイ環境で未設定だと `/api/health` が警告します。
  - Redis から写すとき: `cd app && pnpm exec tsx ../scripts/migrate-kv-to-postgres.ts` (確認だけ。Redis は読むだけ) のあと `--apply` (スキーマを作ってから写します)。シェルに `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` (または `KV_REST_API_*`) と `POSTGRES_URL` を入れて実行します。何度実行しても同じで、Postgres の方が新しい記録は上書きしません。件数だけを表示し (失敗は SQLSTATE ごとに数え、終了コード 1)、ID や名前、電話番号は出しません。
- **Upstash Redis** (一時的なデータ): レート制限、タップのリプレイ防止のカウンター、署名の使い捨て (nonce)、バーチャルチップと QR の状態、sponsor の 1 回の記録、Webhook の重複防止、キャッシュ、メッセージの送信箱と通知、注文の同期の間隔と予約の排他、M-Pesa の状態 (オフの間は使わない)、モックの配送の状態。長く残す記録のうち、商品写真 (`photo:*`)、3D スキャン (`scan3d:*`)、売り手への支払い (`payout:*`、M-Pesa 用で今は使わない)、手動の配送の記録 (`dlv-manual:*`) は、まだ Redis にあります。
- **Upstash QStash**: Vercel のプロジェクトに接続してありますが、コードはまだ使っていません。
- **Sentry**: まだ接続していません。エラーは Vercel の関数のログでだけ見られます。

## Solana の RPC (Helius と Cloudflare Worker)

- **ブラウザー**: `VITE_RPC_URL` に Cloudflare Worker (`rpc-proxy/`、Worker 名 `tagifi-rpc`) の URL を入れます。Helius の API キーは Worker のシークレット `HELIUS_API_KEY` にだけあり、バンドルにも開発者ツールにも出ません。Worker は `CORS_ALLOW_ORIGINS` に書いたオリジン (アプリの URL) からのブラウザー要求だけを受け、Origin のない要求は断ります (`ALLOW_NO_ORIGIN = "0"`)。JSON-RPC の POST (1〜20 件のバッチ、256 KB まで) で、アプリと web3.js / Anchor が使うメソッド (読み取り、`sendTransaction`、`simulateTransaction`) だけを通し、エアドロップや重い履歴の検索は断ります。WebSocket はそのまま Helius に渡します。デプロイは `cd rpc-proxy && pnpm dlx wrangler deploy`、キーは `wrangler secret put HELIUS_API_KEY` (または Cloudflare のダッシュボード) で入れます。
- **サーバー (API)**: `SOLANA_RPC_URL` に Helius の devnet の URL を直接入れます (API キーを含むのでサーバー専用の秘密の値です)。Worker はブラウザー以外を断るので、ここに Worker の URL を入れないでください。値の前後の空白と、値全体を囲む引用符 (`"..."` / `'...'`) は取り除いて使います。ローカルで `SOLANA_RPC_URL` が未設定なら API は `VITE_RPC_URL`、それもなければ `http://127.0.0.1:8899` を使います。デプロイ環境では `SOLANA_RPC_URL` が必須で、ほかへは切り替えません: 未設定、http(s) の URL でない値、localhost を指す値だと、チェーンを読むリクエスト (すべてのタップを含む) は 503 `MISCONFIGURED` になり、`/api/health` の `problems` に変数の名前と理由が出ます (値は出しません)。
- `/api/health` の `rpc` は、この RPC に `getSlot` が 2.5 秒以内に届くかを示します (`ok`、`latencyMs`、届かないときは `code` (`RPC_UNAVAILABLE` / `RPC_ERROR` / `MISCONFIGURED`) と短い `detail` (`ECONNREFUSED`、`ENOTFOUND`、`TIMEOUT`、`HTTP_403` など))。インスタンスごとに 30 秒 (失敗のあとは 5 秒) キャッシュします。届かないと `problems` に `Solana RPC (SOLANA_RPC_URL) is not usable (...)` が出ます。URL、ホスト名、サーバーのメッセージは出しません。
- フロントのチェーンの読み込みは 10 秒ごとに 1 回だけです (前回が終わってから次を予約、失敗中は最大 60 秒まで間隔を広げ、タブが非表示のときは止める)。
- 制限: Worker の URL はバンドルに入るので誰でも見られます。オリジンの確認で他のサイトのブラウザーからの利用は止まりますが、Origin ヘッダーを自分で付けるスクリプトは止まりません。メソッドの制限と Helius のプランの上限が、使われすぎを抑えます。

## 自動テストと E2E

| コマンド | 内容 |
| --- | --- |
| `pnpm test:api` | 単体テスト 291 件 (`app/test/` の 31 ファイル。2026-11-29 に全件成功)。`api.test.ts`: タップ、リプレイの原子性と 2 分の受け渡し期限、仮想チップと静的ステッカー、モック M-Pesa と Daraja、タップ決済ウィンドウ、デプロイ環境での fail closed、Content-Type / Origin / レート制限と入力の上限、IDL とアカウントのデコード、フロントと API の定数・PDA・チップの URL パラメーターの一致。`crypto.test.ts`: AES-CMAC の RFC 4493 ベクター、NXP の SUN サンプル、AN10922 の鍵分散ベクター、116/119 バイトの形式。`two-tap.test.ts`: Sell タップは持ち主だけ、指定の買い手と配送のウィンドウ。`sim-qr.test.ts`: QR コードの発行と状態、レート制限。`account.test.ts` / `contact.test.ts`: Privy のトークン、プロフィール、sponsor (ネットワークごとの制限は送った補充だけを数えること)、WhatsApp のオプトインと連絡先 (プロフィールの有無が分からないこと、ログに個人情報を書かないこと)。`orders.test.ts` / `wallet-orders.test.ts`: 注文の状態遷移、M-Pesa オフで 503、チェーンの購入記録でだけ支払い済み、`NO_USDC_PRICE`。`integrations.test.ts`: 配送・メッセージ・KYB・支払いの各プロバイダー、Webhook の署名、関数の数 (12 以下) と `vercel.json` の書き換えの一致。`db-schema` / `db-flows` / `db-hardening` / `db-copy`: pg-mem の上の Postgres リポジトリ、SQL ファイルとの一致、RLS、障害時のコード、コピーのスクリプト。`photo.test.ts` / `scan3d.test.ts` / `scan3d-ui.test.ts`: 写真と 3D スキャン。`security.test.ts`: セキュリティ指摘ごとの回帰テスト (CSP を含む)。`rpc-health.test.ts`: サーバーの RPC の設定 (貼り付けた値の空白と引用符、デプロイ環境では `SOLANA_RPC_URL` 必須)、失敗の短いコード (URL は出さない)、`/api/health` の `rpc` と `problems`、RPC の障害中のタップは消費されないこと。`client.test.ts` / `consumer-ui.test.ts` / `sale-ui-fixes.test.ts`: 画面のロジック (状態遷移、データの結合、`memcmp` のオフセット、ウォレットのみの価格表示、QR の読み取りの数え方、USDC 残高、障害時のチェック画面の「COULD NOT CHECK」、デモのチップ選択の既定、ページの説明文とマニフェストの文言)。`short-captions.test.ts` / `short-layout.test.ts`: プロモ動画のキャプションと配置。`privy-bridge.test.ts`: Privy と wallet-adapter の橋渡し (接続の知らせが遅れて届くこと)。`account-wallet.test.ts`: TagiFi account を選んでつなぐ判定と、本物の wallet-adapter の `WalletProvider` の中で Privy の状態をまねて動かすテスト (StrictMode あり / なし。新しい人の初回ログインで埋め込みウォレットがあとからできる場合、Google からの戻り、前回のセッション、覚えていたウォレットがない / つながらない場合、ログイン中に直接つないだウォレット、ログアウト)。`fee-guard.test.ts`: 利用者が署名するトランザクションの SOL (アカウントの大きさと rent を IDL と `lib.rs` に照らす、クラスターの rent の単価 (devnet の値)、実際の命令から必要額を出す (発行者とチップの登録、売り出し、売り出し直し、譲渡、購入、手数料だけのもの)、タップ前の確認額がそれと一致すること、補充の判断 (エアドロップ、sponsor、断る理由)、読めなかったプロフィールを「プロフィールなし」と見なさないこと、足りているときは何もしない、sponsor は 1 回だけで同時の 2 件でも 1 回、ページの中で 2 度頼まないこと、届く途中の補充を待つこと、制限や障害のときの言葉、`SPONSOR_USED` などの言葉、`AccountNotFound` と `InsufficientFundsForFee` の表示、すべての送信が `useSendTx` を通ること、タップの画面がタップを使う前に確かめること、短いプロフィール画面が既存のプロフィールを上書きしないこと)。`english-copy.test.ts`: 画面と文面が英語だけであること (`app/src`、`app/api`、`index.html`、マニフェストに「ni halisi」やよく使うスワヒリ語がないこと。メッセージ、プロモ動画のキャプション、Privy のログイン画面、ヘッダーの言葉)。`net-background.test.ts`: 登録画面の背景のネットワーク (スマホは点が少なく 30 fps、ほかは最大 60 fps、動きを減らす設定で止まった絵、灰色だけ、縦長の画面の向き、上の文字のコントラスト、three.js は遅延読み込みの塊だけでスプラッシュでは読まないこと、消えるときのフェードと後片付け)。`auth-gate.test.ts`: ログイン前の登録画面を出すかの判定 (Privy なしでは出さない、`#/t` と `#/courier` は出さない、ウォレットを直接つないだ人には出さない、ログインしているかもしれない人だけ読み込み画面、失敗や時間切れでは普通の画面、ログアウトで戻る)、Google ログインでページが読み込み直されてもプロフィールへ案内すること、`next=` にチップのリンクと配達員のトークンを入れないこと、右上のウォレットとアカウントのメニュー |
| `pnpm anchor:build` → `pnpm anchor:test` | プログラムの 25 テスト (`anchor test --validator legacy`。`--provider.wallet` に使い捨てウォレットを渡す。Anchor.toml の `[test] upgradeable = true` で、そのウォレットがアップグレード権限者になります) |
| `pnpm typecheck` / `pnpm lint` / `pnpm build` | app と anchor |
| `pnpm e2e:local` | 一時バリデーター (使い捨ての管理者鍵をアップグレード権限者にする) と API (バーチャルチップ、ウォレットのみの支払い、モックの配送とメッセージ、Privy の代わりの使い捨て ES256 鍵) を起動し、Init config (権限のないウォレットは拒否)、登録、チェック、QR コードを読んだチェック、受け渡しのタップでの譲渡、リプレイ拒否、Sell タップの拒否 (持ち主以外、別の種類のタップ、ウィンドウの値)、Sell タップでの売り出しと売り出し直し、価格違いの購入拒否、USDC 購入、ログインした買い手の配送注文 (指定の買い手、24 時間のウィンドウ、モックの配達員、WhatsApp の連絡先、M-Pesa は 503、チェーンの購入で支払い済み、PIN での受け渡し)、盗難、回復までを順に実行して、ステップごとのログを出します。`E2E_PAYMENTS_MPESA=1` ならモック M-Pesa の購入を通します。終了時に PID で停止し、台帳と鍵を削除します。事前に `pnpm anchor:build` と `pnpm sync-idl` が必要です。検証用バリデーターは gossip 8410 と動的ポート 8420-8520 を使います (既定の 8000 は、サンドボックスなどほかのテスト用バリデーターが動いていると使用中で起動できないため。`pnpm anchor:test` も Anchor.toml の `[test.validator]` で同じポートです)。ポートは `E2E_RPC_PORT`、`E2E_API_PORT`、`E2E_GOSSIP_PORT`、`E2E_DYNAMIC_PORT_RANGE` で変えられます (RPC 8899 と API 8792 が使用中なら変えてください) |
| `SANDBOX_DIR=<空のディレクトリ> bash scripts/sandbox-local.sh` | セキュリティテスト用のローカル環境を常駐させます。テスト用バリデーター (RPC 8999 など既定と違うポート)、API (8792、シミュレーターオン、支払いは USDC だけ)、フロント (5199、そのバリデーターを使う) を起動し、`scripts/sandbox-setup.ts` が使い捨ての管理者鍵 (そのバリデーターでのアップグレード権限者) への送金、テスト用 USDC ミント (管理者がミント権限者) の作成、API の鍵での `init_config` を行って `$SANDBOX_DIR/sandbox.json` に書きます。ローカル以外の RPC は拒否します。止めるときは `kill $(cat "$SANDBOX_DIR/pids")` |
| `pnpm chip-keys <UID> --prod` | 本物の NTAG 424 DNA に書き込む鍵を表示します (秘密の値なので自分の端末だけで実行し、貼り付けないでください)。手順はスクリプトの先頭にあります。ローカル用は `HALISI_K_META_HEX=<0 を 32 個> HALISI_K_FILE_HEX=<0 を 32 個> pnpm chip-keys <UID>` |
| `pnpm e2e:devnet` | デプロイ済みの devnet プログラムと本番 API (https://halisi-five.vercel.app) に対して、発行者の登録と承認、バーチャルチップでの登録、チェック、譲渡、盗難と回復、Sell タップでの売り出しとモック M-Pesa での売買までを実行します。記録は devnet に永久に残るのでデモ用の名前を使い、中断しても状態ファイルから再開します。テスト用ウォレットには admin 鍵から上限つきで送金し、最後に回収します (`pnpm e2e:devnet sweep` で回収だけ)。**注意**: このスクリプトは本番が `mode.mpesa === "mock"` でシミュレーターがオンであることを前提にしているので、ウォレットのみの設定 (`PAYMENTS_MPESA` 未設定) でデプロイすると最初のステップで止まります。USDC 購入は devnet USDC を持たないため省略します |

## 環境変数

名前だけを [app/.env.example](app/.env.example) に載せています (値は書きません)。

| 変数 | 内容 |
| --- | --- |
| `VITE_SOLANA_CLUSTER`, `VITE_RPC_URL` | フロントのクラスター (`devnet` / `localnet`) と RPC。本番の `VITE_RPC_URL` は Cloudflare Worker の URL (ビルド時に埋め込まれる公開値) |
| `VITE_PRIVY_APP_ID` | Privy の App ID (公開値、秘密ではない)。設定すると、ログインしていない人には最初に登録 / ログインの画面 (「Sign up」/「Log in」。Google / メール / ウォレット、ウォレットのない人には埋め込み Solana ウォレット、2 段階認証。SMS は使わない。ウォレットを直接つないでも通れます) を出し、ログイン後は右上がウォレットとアカウントの設定のメニューになります (`#/t` と `#/courier` はログインなしで開けます)。ローカルのサンドボックスでも `app/.env.local` にあれば有効です。Privy のダッシュボードでページのオリジン (`http://localhost:5199`、本番 URL) を許可しておく必要があります。2 段階認証はダッシュボードで MFA (パスキー / 認証アプリ) を有効にしたときだけ使えます。未設定なら従来のウォレット接続ボタンだけです。ローカルは `app/.env.local` に書きます |
| `SOLANA_RPC_URL`, `HALISI_APP_URL`, `HALISI_PROGRAM_ID` | API が使う RPC (本番は Helius の URL を直接。秘密。デプロイ環境では必須)、チップ URL と WhatsApp の文面のリンクの基底、プログラム ID の上書き |
| `HALISI_TAP_VERIFIER_SECRET`, `HALISI_PAYMENT_ORACLE_SECRET` | base58 の 64 バイト秘密鍵。ローカルでは `app/.keys/` に自動生成、デプロイ環境では必須 (自動生成しません) |
| `HALISI_K_META_HEX`, `HALISI_K_FILE_HEX` | NTAG 424 DNA の鍵 (16 バイトの hex)。K_META は全チップ共通の SDMMetaReadKey。K_FILE はサーバー専用の親鍵で、チップには書きません (各チップの鍵は `pnpm chip-keys` で作る)。2 つは別の値にします。ローカルで未設定なら全ゼロ。デプロイ環境では必須 (全ゼロ、同じ値は拒否) |
| `HALISI_STATIC_HMAC_SECRET` | NTAG213 の署名つき URL 用。デプロイ環境では必須 |
| `HALISI_ENABLE_SIM` | シミュレーター (バーチャルチップとその QR コード、静的ステッカー、M-Pesa がオンのときのモック M-Pesa)。ローカルは `0` 以外でオン、デプロイ環境は `1` のときだけオン |
| `PAYMENTS_MPESA` | `1` (または true / on / yes) で M-Pesa をオン。未設定 = オフ (ウォレット間の USDC だけ、`/api/mpesa` は 503 `MPESA_DISABLED`) |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` (または `KV_REST_API_URL`, `KV_REST_API_TOKEN`) | 共有ストア (リプレイ防止、レート制限、仮想チップ、キャッシュなど。`POSTGRES_URL` がなければプロフィールと注文も)。ローカルは任意、デプロイ環境では必須 |
| `POSTGRES_URL`, `POSTGRES_CA_PEM` | Supabase Postgres のプール URL (未設定なら長く残す記録も Redis に置く) と、任意の CA 証明書 (設定すると証明書を検証)。Supabase の連携が入れるほかの `POSTGRES_*` / `SUPABASE_*` は使いません (フロントでも使わないでください) |
| `PRIVY_APP_ID`, `PRIVY_VERIFICATION_KEY` | API が Privy のアクセストークンを確かめるときの App ID (未設定なら `VITE_PRIVY_APP_ID`) と、任意の検証鍵 (未設定なら Privy の JWKS) |
| `HALISI_ADMIN_WALLETS`, `HALISI_SPONSOR_SECRET` | 任意。ビジネス申請の審査などをする admin のウォレット (Config.admin のほかに)、新しいウォレットに 0.02 SOL を 1 回送る devnet 用の鍵 |
| `DELIVERY_PROVIDER`, `MESSAGING_PROVIDER`, `KYB_PROVIDER`, `PAYOUT_PROVIDER`, `SCAN3D_PROVIDER` | 各連携の選択。未設定なら鍵があれば本物、シミュレーターがオンならモック、どちらでもなければオフ (`PAYOUT_PROVIDER` は自動では選ばれません) |
| `UBER_DIRECT_*`, `WHATSAPP_*`, `AT_*`, `SMILE_*`, `DOJAH_*`, `MPESA_B2C_SHORTCODE`, `MPESA_INITIATOR_NAME`, `MPESA_SECURITY_CREDENTIAL`, `MPESA_B2C_RESULT_URL`, `MPESA_B2C_TIMEOUT_URL` | 配送 (Uber Direct)、通知 (WhatsApp Cloud API、Africa's Talking)、KYB (Smile ID、Dojah)、売り手への支払い (Daraja B2C) の鍵。名前の一覧は `.env.example` |
| `MOCK_DELIVERY_STEP_SECS`, `ORDER_SYNC_SECS` | モックの配送の 1 段階の秒数 (既定 30)、注文が配送・M-Pesa・チェーンを読み直す最短の間隔 (既定 3 秒) |
| `TAGIFI_3D_URL`, `TAGIFI_3D_SECRET` | Modal の 3D サービスの URL (サーバー専用。ワークスペース名を含むので、ブラウザー、ログ、ドキュメントに出さない) と共有トークン |
| `MPESA_CONSUMER_KEY`, `MPESA_CONSUMER_SECRET`, `MPESA_PASSKEY`, `MPESA_SHORTCODE`, `MPESA_ENV`, `MPESA_CALLBACK_URL`, `MPESA_CALLBACK_SECRET` | Daraja サンドボックス (`PAYMENTS_MPESA=1` のときだけ)。すべて未設定ならモック。Daraja を使うときは `MPESA_CALLBACK_SECRET` も必須 |
| `HALISI_OFFLINE` | `1` で RPC を使わない (ローカルの単体確認のみ。デプロイ環境では無視) |

アプリの外の設定: Worker (`rpc-proxy/wrangler.toml`) の `HELIUS_NETWORK`、`CORS_ALLOW_ORIGINS`、`ALLOW_NO_ORIGIN` とシークレット `HELIUS_API_KEY`。Modal のシークレット `tagifi-3d` (`TAGIFI_3D_SECRET`、`HF_TOKEN`、任意の `VGGT_MODEL`) と、デプロイ時の任意の `TAGIFI_3D_GPU`。E2E の `E2E_PAYMENTS_MPESA`、`E2E_RPC_PORT`、`E2E_API_PORT`、`E2E_GOSSIP_PORT`、`E2E_DYNAMIC_PORT_RANGE`。

## 現在のデプロイ

2026-11-28 時点。本番で動いているのは、このリポジトリの今のコードより前のビルドです (`/api/health` とページで確認)。今のコード (TagiFi の名前、ウォレットのみの支払い、Postgres、QR コード、WhatsApp、プロモ動画) はまだデプロイしていません。

| 項目 | 値 | 状態 |
| --- | --- | --- |
| アプリ (Vercel) | https://halisi-five.vercel.app (Vercel プロジェクト `halisi`、Root Directory `app`) | 古いビルドが動作中 (画面の名前は Halisi、シミュレーターオン、M-Pesa はモック、`/api/health` に `db` なし)。次のデプロイで今のコードに替わります |
| プログラム (devnet) | `BVyxdfudxxTNo5CWQPpDuoWPfcN2Zwu1Y4WFuPWjXCUq` | 古いビルド (Sale の形が変わる前。devnet のプログラムは 417,240 バイト、今のビルドは 423,880 バイト)。アプリより先か同時にアップグレードが必要 (「devnet へのデプロイ」) |
| アップグレード権限者 = config の admin | devnet 専用のデプロイ鍵 `3BGp4Fo7egB3VJD2c8Tqm9cRdLpC9Pav4Bi8UfYPC4jW` (`~/.config/solana/id.json`) | 提出前にあなたのウォレットへ移す予定 |
| tap_verifier / payment_oracle | `Ht1ZDct9ddzxjvpjijMQ7skQ2ubmMAPf3hQfFqG8KDux` / `DeLeRGMx8uDDjTH8fQgdk9hSxTT7fJe79ZFwSMzch6PG` | `/api/health` と一致 |
| USDC ミント | Circle の devnet USDC `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` | faucet.circle.com (Solana Devnet) で入手 |
| Redis | Upstash Redis (Vercel の連携。`KV_REST_API_*`) | 接続済み、使用中 (`mode.store` = `upstash`) |
| Postgres | Supabase (Vercel の連携が `POSTGRES_URL` などを入れる) | 接続済み。今のコードのデプロイから使います。本物の Supabase に対してはまだ動かしていません |
| QStash | Upstash QStash (Vercel の連携) | 接続済み、未使用 |
| Sentry | - | 未接続 |
| RPC | Helius (devnet)。ブラウザーは Cloudflare Worker `tagifi-rpc` (`rpc-proxy/`) 経由、サーバーは Helius に直接 | 動作中の古いビルドは公開の devnet RPC を使っています。`VITE_RPC_URL` (Worker) と `SOLANA_RPC_URL` (Helius) を設定してビルドし直すと切り替わります |
| 3D スキャン | Modal 上の VGGT (CPU、無料クレジットの範囲) | API からだけ `TAGIFI_3D_URL` で呼びます |
| ログインとアカウント | Privy (`VITE_PRIVY_APP_ID`、API 側は `PRIVY_APP_ID`) | 動作中の古いビルドの `/api/health` には、連携 (アカウント、配送、メッセージ、KYB) の項目がまだありません |

本番の秘密の値は `app/.keys/vercel-production.env` (gitignore 対象、このマシンだけ) にあります。チップの鍵 (共通の K_meta と親鍵 K_file) もここにあり、各チップの鍵は `pnpm chip-keys <UID> --prod` で作ります。このファイルを失うと、書き込み済みのチップを検証できなくなるので、必ずバックアップしてください。プログラムの鍵ペア `anchor/target/deploy/halisi-keypair.json` も同様です。

admin の操作 (発行者の承認など) は、デプロイ鍵で CLI から行います:

```sh
pnpm admin status                 # config の中身
pnpm admin issuers                # 発行者の一覧 (承認待ちを含む)
pnpm admin approve <発行者のウォレット>   # 承認 (false を付けると取り消し)
```

## devnet へのデプロイ (プログラムのアップグレード)

今のコードは、Sale アカウントの形が変わったプログラムを前提にしています (`window_secs` と `reserved_buyer` を末尾に追加して 137 バイト。`list_for_sale` は引数が増え、同じトランザクションの Sell タップを求める)。新しいアプリは古いプログラムでは売り出せず、古いアプリは新しいプログラムでは売り出せないので、**アプリのデプロイの前か同時に devnet のプログラムをアップグレードします**。

```sh
solana config set --url devnet
solana balance                      # 約 3 SOL 以上 (アップグレード時も一時的に約 3 SOL 必要)
pnpm anchor:build && pnpm sync-idl
pnpm anchor:deploy:devnet           # anchor deploy --provider.cluster devnet (IDL も書き込みます)
pnpm admin status                   # config がそのまま残っていることを確認
```

- アップグレードの前に、devnet で開いている売り出しをすべて取り消してください。古い形 (97 バイト) の Sale は、新しいプログラムでは取り消しも購入もできず (盗難届だけが閉じられます)、新しいアプリの一覧の読み込みも妨げます。
- 新しい `.so` は今の devnet のプログラムより大きいので、プログラムの領域が足りないとアップグレードが失敗します。そのときは `solana program extend <プログラム ID> <足りないバイト数>` で広げてからやり直します。
- 新しく作る環境では、続けて `pnpm admin init <tapVerifier> <paymentOracle>` (公開鍵は `/api/health` のもの。USDC は devnet USDC が既定) を実行します。アップグレードでは config はそのまま残るので不要です。

IDL の `address` はそのままです (`anchor keys sync` 済み)。Init config に署名できるのは、プログラムのアップグレード権限者だけです (`#/issuer` からブラウザのウォレットで行うこともできます)。

## Vercel へのデプロイ

1 つの Vercel プロジェクトでフロント (`app/dist`) と API (`app/api`) を配信します。設定は [app/vercel.json](app/vercel.json) にあります (framework は vite、ビルドは `pnpm build`、出力は `dist`、古い API のパスと `/t` を書き換え)。Vercel Hobby は関数 12 個までなので、関数は `app/api/*.ts` の 8 個だけにし、新しい操作は `?op=` で増やします (`app/api/_lib/routes.ts`。テストが数と書き換えを確かめます)。API はプログラム ID とプログラムの定数 (支払いウィンドウの秒数) を、`pnpm sync-idl` が IDL から生成する `app/api/_lib/program-id.ts` と `app/api/_lib/program-constants.ts` から読むので、実行時にファイルを読みません。`app/shared/` (フロントと API の契約) は型だけなので、関数には何も入りません。

リポジトリのルートで Vercel CLI を使います (pnpm のワークスペースとロックファイルがルートにあるため、ルートからアップロードし、プロジェクトの Root Directory を `app` にします。アップロード対象は [.vercelignore](.vercelignore) で絞り、秘密鍵と env ファイルは送りません)。

1. **`pnpm dlx vercel login` はあなた自身が行ってください** (ブラウザ認証が必要です)。
2. 新しく作るとき: `vercel project create halisi`、`vercel project update halisi --root-directory app --framework vite --node-version 24.x`、`vercel link --yes --project halisi`。
3. 秘密の値を作ります: `cd app && pnpm exec tsx ../scripts/gen-deploy-secrets.ts .keys/vercel-production.env`。ファイル (権限 600) に書き、表示するのは `init_config` に使う 2 つの公開鍵だけです。各行を `vercel env add <名前> --environment production --sensitive` に標準入力で渡します。ほかに `HALISI_ENABLE_SIM=1` (デモのときだけ。QR コードのデモにも必要)、`SOLANA_RPC_URL` (Helius)、`VITE_SOLANA_CLUSTER=devnet`、`VITE_RPC_URL` (Worker)、`HALISI_APP_URL` (本番 URL)、`VITE_PRIVY_APP_ID`、必要なら `HALISI_SPONSOR_SECRET`、`TAGIFI_3D_URL` / `TAGIFI_3D_SECRET` を設定します。`PAYMENTS_MPESA` は設定しません (ウォレットのみ)。M-Pesa を戻すときだけ `PAYMENTS_MPESA=1` と、Daraja を使うなら `MPESA_*` と `MPESA_CALLBACK_SECRET` を設定します。
4. ストアを接続します (利用規約への同意はあなたが行います): Upstash for Redis (無料プラン。Vercel ダッシュボードの Storage、または `vercel integration add upstash/upstash-kv`。作っただけで未接続なら `vercel integration resource connect <リソース名> halisi -e production`。注入される `KV_REST_API_URL` / `KV_REST_API_TOKEN` をそのまま使います) と Supabase (注入される `POSTGRES_URL` を使います。証明書を検証するなら `POSTGRES_CA_PEM` も)。
5. Worker の `CORS_ALLOW_ORIGINS` に本番のオリジンが入っていることを確かめ、`cd rpc-proxy && pnpm dlx wrangler deploy` します (キーは `wrangler secret put HELIUS_API_KEY`)。
6. devnet のプログラムをアップグレードします (前の節。アプリのデプロイの直前)。
7. `pnpm dlx vercel deploy --prod --yes`。環境変数を変えたら再デプロイが必要です (`VITE_*` はビルド時に埋め込まれます)。
8. `/api/health` で、`problems` が空、`rpc.ok` が `true` (API が自分の RPC でチェーンを読めること。読めないとタップがすべて 503 になります)、`mode.mpesa` が `off`、`store` が `upstash`、`db` が `{ kind: "postgres", ok: true, schemaVersion: 1 }`、2 つの公開鍵が on-chain の config と一致することを確認します。足りない設定があると、API は該当リクエストを 503 で拒否します。
9. Redis に以前の記録 (プロフィール、注文、ビジネス申請) があれば、デプロイの直後に `migrate-kv-to-postgres.ts` を確認だけで実行し、続けて `--apply` で写します (「データの保存先」)。
10. 動作確認: スマホで商品のチップ (またはバーチャルチップの QR コード) を使い、売り手が売り出し、買い手が USDC で払えることを確かめます。

注意: Vercel の関数ランタイムは CommonJS から ESM の `require()` を読めません。`@solana/web3.js` が使う `rpc-websockets` は ESM 専用の `uuid@14` を `require()` するため、ルートの `package.json` の `pnpm.overrides` で `rpc-websockets>uuid` を CommonJS を含む `11.1.0` に固定しています (使われるのはサーバー側の `v1()` だけで、クライアントでは呼ばれません)。

API の変更点 (外部のスクリプト向け): ビジネス申請の審査 `POST /api/biz?op=review` は `updatedAt` が必須になり、admin の署名の対象は `<id>:<decision>:<updatedAt>` です (見た版と違えば 409 `BIZ_CHANGED`)。

API は同一オリジンからのブラウザ要求だけを受け付け (Origin が自分のホストか `HALISI_APP_URL`)、POST は `Content-Type: application/json` 必須です。IP ごとのレート制限 (タップ 60 回/分、QR コード 30 回/分、WhatsApp の連絡先 60 回/10 分、M-Pesa がオンのとき STK プッシュ 5 回/10 分など) があります。

すべての応答に付くヘッダー (`app/vercel.json`): `Referrer-Policy: no-referrer`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY` と CSP `script-src 'self' https://challenges.cloudflare.com https://hcaptcha.com https://*.hcaptcha.com; object-src 'none'; base-uri 'none'; form-action 'self'; worker-src 'self' blob:; frame-ancestors 'none'` です。スクリプトはこのオリジンのバンドルだけ (Privy のログインがキャプチャを使うときの Turnstile と hCaptcha を除く) で、インラインのスクリプトと eval は動きません。`connect-src` と `default-src` は付けていません: ウォレット (Android の Mobile Wallet Adapter のローカル接続、WalletConnect)、Privy、RPC の Worker の接続先を列挙すると、確かめられない端末で対面の売買が止まるおそれがあるためです。

## Daraja (M-Pesa) サンドボックス設定 (`PAYMENTS_MPESA=1` のときだけ)

今は使っていません (既定はオフ)。戻すときの手順です。あなたが Safaricom の開発者ポータル (developer.safaricom.co.ke) でアカウントを作り、サンドボックスのアプリを作成して、Consumer Key / Consumer Secret を取得します。Lipa Na M-Pesa Online のサンドボックス用 Passkey とショートコード (既定 174379) もポータルにあります。これらを Vercel の環境変数 (`MPESA_*`) に設定し、`MPESA_CALLBACK_URL` に `https://<あなたのドメイン>/api/mpesa?op=callback` (Daraja の URL の規則で「mpesa」を含められないときは、同じ処理の別名 `/api/pay/stk-result`) を入れ、`MPESA_CALLBACK_SECRET` にランダムな文字列を入れます (必須。コールバック URL に `?s=` で付き、定数時間で比較します)。Daraja のコールバックには署名がないので、コールバックはヒントとしてだけ使い、Daraja の STK クエリで支払いを確認してからオラクルが署名します。電話番号ごとの STK プッシュの制限 (3 回/10 分) もあります。キー類をチャットやコミットに貼らないでください。サンドボックスでは Daraja が用意するテスト用の電話番号を使います。

## スマホにアプリとして入れる (PWA)

TagiFi はインストールできるウェブアプリです ([app/public/manifest.webmanifest](app/public/manifest.webmanifest)、アイコンは `app/public/icons/`)。ストアは使いません。

- **iPhone (Safari)**: 主な対象です。共有ボタン →「ホーム画面に追加」。iPhone は Web NFC に対応していないので、チップは通常どおりかざして通知から開きます。バーチャルチップの QR コードはカメラで読みます。
- **Android (Chrome)**: 本番の URL を開くと、ヘッダーに「Install app」が出ます (Chrome のメニューの「アプリをインストール」でも可)。ホーム画面のアイコンから、アドレスバーなしの全画面で開きます。Web NFC と Phantom (Mobile Wallet Adapter) はブラウザと同じように使えます。チップをかざしたときにインストール済みのアプリで開くかは、実機では未確認です。
- サービスワーカー (オフラインキャッシュ) は入れていません。開発中に古い画面が残るのを避けるためで、オンラインでの利用が前提です。

## 実機の NFC について

- **NTAG 424 DNA**: NXP の SUN (Secure Unique NFC) メッセージングを有効にし、NDEF に `https://<app>/t?picc=<PICC>&cmac=<CMAC>` のミラーリングを設定して書き込みます (NXP AN12196)。鍵は、SDMMetaReadKey にサーバーの `HALISI_K_META_HEX` (全チップ共通)、SDMFileReadKey にそのチップ専用の鍵 (`pnpm chip-keys <UID> --prod` が表示) を、別々の鍵スロットに入れます。`HALISI_K_FILE_HEX` そのものは絶対にチップに書かないでください。SDMMACInputOffset は SDMMACOffset と同じ (MAC の入力は空) にします。詳しい手順は [scripts/chip-keys.ts](scripts/chip-keys.ts) の先頭にあります。書き込み操作をするツール (NTAG 424 DNA の設定ができる NFC ライター) はこのリポジトリには含みません。
- **NTAG213/215**: `#/sim` から署名つき URL を作り、Android Chrome の Web NFC で書き込みます。安全ではありません。
- **iPhone**: Web NFC は使えません。チップにスマホをかざすと URL が開きます。開いたチェック画面のタップは、同じブラウザの別タブで「チップをタップ」ダイアログ (譲渡、購入、登録、売り出し) が開いていれば渡されます。譲渡と購入はその物のチップしか受け付けないので自動で使いますが、登録はどのチップでも受け付けるため、渡されたチップ (chip_hash の先頭とタップ回数) を表示して確認を求めます (このブラウザで開いたチップのリンクは、他人から送られたものでも渡されるため)。チェック画面は検証が済むとアドレスバーからチップのパラメーターを消します。ウォレットアプリ内ブラウザで操作中なら、チェック画面の「Copy link」でコピーして貼り付けます (1 回のタップは「チェック 1 回 + 操作 1 回」まで、操作はチェックから 2 分以内)。
- **Android**: Chrome の Web NFC で `#/scan` から読めます。実機では未検証です。
