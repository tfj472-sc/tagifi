# TagiFi: Refactoring log

2026-11-28 (the app was still called Halisi then; internal identifiers keep that name, see README). The goal was code that is easy to change, without changing what it does. Rules for this pass:

- No change to the program (`anchor/programs/halisi/src/lib.rs` was untouched in this pass: same accounts, instructions, error codes, binary). The program changed later for the two-tap sale; see "Changes after this pass".
- No change to the API's request or response bodies, status codes, error codes or messages.
- No change to what the user sees: every UI text renders exactly as before (the texts are now derived from constants).
- Only refactors that the existing tests protect, each group checked with `pnpm --filter app typecheck`, `pnpm --filter app test:api` and `pnpm --filter app lint`.

## What changed

### 1. One source for the tap-to-pay window

Before, the 10-minute window and the 5-minute M-Pesa grace were copied in the program, the API, the app, both test suites and about 20 UI strings.

- The program stays the source of truth: `SALE_WINDOW_SECS` and `MPESA_GRACE_SECS` are `#[constant]`s and so are in the IDL (`idl.constants`). `DELIVERY_WINDOW_SECS` (24 hours) joined them later, the same way.
- `scripts/sync-idl.mjs` now also writes `app/api/_lib/program-constants.ts` from `idl.constants`, the same way it writes `program-id.ts`. The serverless functions still read no file at run time.
- `app/src/lib/sale.ts` reads the constants from the IDL. It adds `SALE_WINDOW` (`{ long: '10 minutes', short: '10 min', adj: '10-minute' }`, derived from the seconds by `durationLabels` in `lib/format.ts`) and `mpesaGraceSecondsLeft()`, which BuyFlow used to compute inline.
- Every "10 min" / "10 minutes" / "10-minute" UI string (My items, Shop, item page, BuyFlow) and the `SaleExpired` / `SALE_EXPIRED` texts in `lib/errors.ts` use `SALE_WINDOW`.
- New `app/src/lib/tapPolicy.ts` holds the client's tap timing: `HANDOFF_MS` (2 minutes, the API's hand-off rule), `CHECK_TAP_USABLE_MS` (BuyFlow's 15 s margin under it), `TAP_MAX_AGE_MS` (4 minutes) and their wording. `lib/handoff.ts`, BuyFlow and the `HANDOFF_EXPIRED` text use it.
- New `app/api/_lib/sale-window.ts` owns the API's window rules: `saleOpenAt`, `saleExpired`, `mpesaStartedKey`, `assertBuyTapAllowed()` (was `requirePayableSale` in `tap.ts`), `assertStkAllowed()` and `recordMpesaStart()` (were inline in `mpesa.ts`). `tap.ts` no longer imports `mpesa.ts`, and `chain.ts` only reads the chain.
- Tests: the api.test "sale window" test now checks that the generated constants, the API and the app all equal the IDL's values, and that the API's `SALE_EXPIRED` message equals the app's text. Only the anchor test still spells out the seconds. A new test checks that the app's and the API's `HANDOFF_MS` agree.

To change a window now: edit the constants (`SALE_WINDOW_SECS`, `DELIVERY_WINDOW_SECS`, `MPESA_GRACE_SECS`) in `lib.rs`, `pnpm anchor:build`, `pnpm sync-idl`, update the literals in `anchor/tests/halisi.ts`, run `pnpm anchor:test` and `pnpm test:api`, and upgrade the deployed program. No app or API source changes. The `SaleExpired` message no longer names a duration.

### 2. A typed contract between the app and the API

Before, the client cast every response (`body as T`) and kept its own copies of the response types; `MpesaStatus` had already drifted.

- New `app/shared/api-contract.ts`, types only: the request and response body of every endpoint, an `Endpoints` map keyed by `"METHOD /path"`, the `ApiErrorCode` union (every code the API sends: 65 then, 124 now) and `ApiErrorBody`. Both `tsconfig.app.json` and `tsconfig.api.json` include `shared/`, so `pnpm --filter app typecheck` checks both sides against it.
- Both sides use `import type` only, so nothing of it reaches a bundle or a serverless function (no Vercel bundling question).
- API: every handler returns `{ ok: true, ... } satisfies Ok<...>`; `ApiError` only accepts an `ApiErrorCode`; error bodies `satisfies ApiErrorBody`; `ACTIONS satisfies Record<TapAction, number>`. A new error code must be added to the union, or the typecheck fails.
- App: `lib/api.ts` has typed `get(path, query)` / `post(path, body)` helpers whose request and response types come from `Endpoints`, and builds exactly the same URLs as before. `API_TEXT` is `Partial<Record<ApiErrorCode, string>>`. The photo upload body `satisfies PhotoUploadRequest`. The unused client `ZERO_PUBKEY` is gone.
- Attestation layout: `app/api/_lib/attestation.ts` names the field offsets (`TAP_FIELDS`, `PAY_FIELDS`) and has `parseTapMessage` / `parsePayMessage`. `verifyBuyTap` uses the parser instead of raw offsets 7, 8..40, 76..108 and 108. `app/src/lib/attest.ts` names `PAY_LEN` / `PAY_RECEIPT_HASH_OFFSET`. crypto.test checks the parsers against the builders and that the client's offsets equal the server's.

### 3. BuyFlow split into hooks, a state machine and panels

Before, `components/BuyFlow.tsx` (302 lines, 11 `useState`s) did the health fetch, M-Pesa polling, window maths, wallet gating, tap acquisition and conversion, USDC, M-Pesa and rendering.

| New module | Responsibility |
| --- | --- |
| `lib/mpesaCheckout.ts` | Pure state machine `mpesaReducer` (idle / waiting / paid / failed), `mpesaActive`, `mpesaCanStart`, `freshPaymentAttestation` |
| `hooks/useMpesaCheckout.ts` | STK push and status polling (every 2 s) |
| `hooks/useBuyerTap.ts` | The held Buy tap, the Check-tap conversion on `#/t`, the tap dialog's props |
| `hooks/useHealth.ts` | `GET /api/health` once per mount (also used by the Issuer page); later one request shared by every mounted component, plus `useMpesaEnabled` |
| `lib/errors.ts` `isSpentTapError` | Which API errors mean "this tap URL is spent, ask for a new tap" |
| `components/buy/SaleTimerHeader.tsx`, `TapStep.tsx`, `MpesaPanel.tsx`, `UsdcPanel.tsx` | Rendering only |

`BuyFlow.tsx` became a 145-line composition. The logic was moved verbatim, with one tightening: a status answer only moves the M-Pesa state when it belongs to the checkout currently awaited. Before, a poll that was still in flight after the state had changed could overwrite it; this could only happen in a race, so normal use looks the same. (It has grown again since, to about 310 lines, with the wallet-only payment, the fee guard and the delivery cases; see "Changes after this pass".)

### 4. M-Pesa module split

Before, `app/api/_lib/mpesa.ts` (316 lines) mixed phone parsing, the mock, the Daraja HTTP client, callback parsing, records, Buy-tap checks, window checks, rate limits and oracle signing, and picked the provider with `if` statements in two places.

| File in `app/api/_lib/mpesa/` | Responsibility |
| --- | --- |
| `checkout.ts` | `startStk` / `checkStatus`: every M-Pesa check (inputs, `verifyBuyTap`, the listing through `sale-window.ts`), then one provider, then the grace record |
| `provider.ts` | The `PaymentProvider` interface (`start`, `status`) |
| `mock.ts` | The simulator's stateless signed mock ids |
| `daraja.ts` | Daraja token, STK push and query (one shared STK password helper), callback hint, records, per-phone limit |
| `oracle.ts` | The payment oracle's attestation |
| `phone.ts` | Kenyan phone normalisation |

`mpesa.ts` is a facade that re-exports what the handlers and tests use, so neither changed. The unused `oracleKey` export is gone. The order of every check, and so every error a request gets, is unchanged (all 9 M-Pesa tests pass unmodified). Since then the whole module sits behind `PAYMENTS_MPESA` (off by default).

### 5. Chip kinds as schemes

Before, chip kinds were two `if` branches and two booleans spread over `tap.ts`, `util.ts`, `sim.ts`, `api/tap.ts`, `src/lib/chip.ts` and the UI.

- `app/api/_lib/chips/`: `scheme.ts` (the `ChipScheme` interface: URL parameters, `verify`, `chipHash`, `security`, `simulatorOnly`), `sun424.ts` (NTAG 424 DNA SUN), `static-sticker.ts` (signed sticker URLs, `staticSig`), `virtual.ts` (the 0xFE UID rule) and `registry.ts` (`CHIP_SCHEMES`, `CHIP_URL_PARAMS`, `schemeFor`, `paramsFromUrl`, `verifyChip`).
- `processTap` asks the registry and no longer knows chip kinds. `counterKeys` moved to `store.ts`, next to the claim it keys, so `sim.ts` no longer imports `tap.ts` internals.
- The app's `lib/chip.ts` has `CHIP_PARAM_SETS`, which drives both `chipQuery` and `scrubChipParams`; api.test checks it equals the API's schemes.
- Adding a chip kind is now one scheme module plus one line in `registry.ts` on the API, and one entry in `CHIP_PARAM_SETS` on the app.

### 6. Chain data access

- `lib/selectors.ts`: `itemAt`, `saleOf`, `issuerOf`, `historyOf`, `ownedBy`, `listedItems`. They replace the 17 hand-written joins in 7 pages (some compared with `.equals()`, some with `toBase58() ===`; a selector takes either a `PublicKey` or a base58 string).
- `lib/chain/layout.ts`: `TRANSFER_RECORD_ITEM_OFFSET` (8) and `RECEIPT_SALE_ITEM_OFFSET` (40), the `memcmp` offsets the pages used as raw numbers. client.test checks them against the IDL with Anchor's `BorshAccountsCoder`.
- `lib/chain/queries.ts`: `fetchItemBundle` (the tap page's fresh read of item, sale, issuer and history) and `fetchReceiptsForItem` (the item page's M-Pesa receipts).
- `lib/pubkey.ts` (`parseKey`, `isPubkey`) replaces three local copies; `ReceiptRef` moved to `lib/model.ts`.
- `lib/format.ts`: `usdcDecimal` is the one exact base-unit-to-decimal conversion, used by `fmtUsdc`, `usdcInput` and (through `USDC_SCALE`) `parseUsdc`.

### 7. The trust verdict

Already done by the security fix before this pass: `lib/verdict.ts` is the one verdict that the tap page, the item page and the shop badge use.

## How it was checked

- `pnpm --filter app typecheck`, `pnpm --filter app test:api` and `pnpm --filter app lint` after each group. Tests went from 67 to 75; the 8 new ones cover the generated constants, hand-off timing, PDA agreement between app and API, chip parameter agreement, attestation parsers, the M-Pesa state machine, the selectors, the account offsets and the format helpers. (There are 206 tests in 23 files now; see README.)
- Updated tests, same assertions: the sale-window test compares against the IDL instead of literals; imports follow the moved functions (`saleOpenAt` from `sale-window.js`, `counterKeys` from `store.js`, `paramsFromUrl` from `chips/registry.js`); the USDC price check reads `components/buy/UsdcPanel.tsx`.
- In the browser, on a private copy of the app (its own API on port 8797 with this code, its own Vite on 5299, both against the local sandbox validator, and a test Wallet Standard wallet injected into the page):
  - item page, M-Pesa (mock): tap, STK push, waiting, paid, "Complete purchase", then My items;
  - tap page: the Check tap was turned into the Buy tap without a second tap, then a USDC purchase;
  - My items: the sell dialog and its texts, a listing, the owner's view of their listing;
  - shop, ledger, the item page's M-Pesa receipt link, and the Issuer page.
  These servers were stopped by PID afterwards.
- The local end-to-end flow (`scripts/e2e-local.ts`: init, register, check, hand-off transfer, replay refusal, price-mismatch refusal, USDC purchase, M-Pesa mock purchase with tap, stolen, recovered) passed against this code: 22 steps, `E2E PASS`. It ran through a copy of `scripts/e2e-local.sh` with every validator port set (RPC 8897, API 8798, gossip 8031, faucet 9931, dynamic 8500-8600), because the running sandbox validator held UDP port 8000, which the stock script's validator needed then (the script now uses off-default ports itself).
- Not run: `pnpm anchor:test` (the program did not change), `pnpm e2e:devnet` (no devnet transactions), live Daraja.

## Changes after this pass (same day)

Later work built on these modules; what it changed in the areas above:

- Program: the two-tap sale. `list_for_sale` takes `window_secs` and `reserved_buyer` and needs a Sell tap in the same transaction; the Sale account grew from 97 to 137 bytes; `InvalidWindow` and `NotReservedBuyer` were appended. The devnet program must be upgraded before or with the app deploy (README).
- Payments: wallet to wallet only by default. `PAYMENTS_MPESA` gates every `/api/mpesa` op (`requireMpesa` in `config.ts`, 503 `MPESA_DISABLED`); `useMpesaEnabled()` hides M-Pesa in the UI; `useMpesaCheckout` stops polling on `MPESA_DISABLED`; orders are paid only from the chain's TransferRecord (`chainPurchase` in `orders.ts`).
- Storage: a repository layer (`app/api/_lib/db/`, `repos()`) with KV repos (the same store calls as before) and Postgres repos behind `POSTGRES_URL`, plus `app/db/migrations/` and `scripts/migrate-kv-to-postgres.ts`.
- New modules: `_lib/contact.ts` (WhatsApp links), the QR ops in `_lib/sim.ts`, `components/design/` (the design system), `components/qr/`, `components/sell/`, `components/buy/WhatsAppButton.tsx`, `UsdcPanel` with live funds, `lib/short/` and `pages/ShortPage.tsx` (the promo video).
- New error codes include `NO_USDC_PRICE`, `MPESA_DISABLED`, `DB_UNAVAILABLE` and `BIZ_CHANGED`. `POST /api/biz?op=review` now requires `updatedAt`.

## Remaining refactors

These are larger or riskier, or they change a contract, so they were left for after the deadline. Done since this log was written: the page's meta description and the PWA manifest now say USDC from a wallet (no M-Pesa); taking the number out of the `SaleExpired` message (it now reads "The payment window has closed; the seller must reopen the sale"), and letting `e2e-local.sh` run beside the sandbox (it passes `--gossip-port` and `--dynamic-port-range`, defaults 8410 and 8420-8520, from `E2E_*` variables).

| # | What | Where | Why | How | Risk |
| --- | --- | --- | --- | --- | --- |
| 1 | Shared runtime module | New `app/shared/` runtime files; `app/api/_lib/attestation.ts`, `photo.ts`, `tap.ts` (`HANDOFF_MS`), `chips/registry.ts`; `app/src/lib/attest.ts`, `photo.ts`, `tapPolicy.ts`, `chip.ts`, `format.ts` (`durationLabels`) | Attestation offsets, the photo protocol (`photoMessage`, `PHOTO_MAX_BYTES`, `PHOTO_MAX_SIDE`), the hand-off time and the chip parameter sets are still two copies, kept in step by tests | Move them to `app/shared/*.ts` (Uint8Array only, no Buffer, no DOM) and import them from both sides (`../../shared/*.js` in the API) | Medium: only a deployment shows whether Vercel bundles a folder outside `api/` into the functions. Try it on a preview deployment first |
| 2 | Name the Daraja environment in `/api/health` | `app/api/health.ts`, `HealthResponse` in `app/shared/api-contract.ts`, `BuyFlow` / `MpesaPanel` (mock notice) | `mode.mpesa` says `sandbox` for any live Daraja, also with `MPESA_ENV=production`. Only matters if M-Pesa is turned back on | `'off' \| 'mock' \| 'daraja-sandbox' \| 'daraja-production'`; update the contract, the client check and the docs together | Low, but it changes a response body |
| 3 | Chip kind in the tap response | `app/api/_lib/tap.ts`, `TapResponse`, `components/StatusBits.tsx` (`ChipSecurity`) | The UI derives the chip kind from two booleans (`secure`, `virtual`) | Add `scheme` and `security` to `TapResponse`, keep `secure` / `virtual` for one release, then let `ChipSecurity` use `security` | Low, an additive response change |
| 4 | One item view hook | `pages/ItemPage.tsx`, `pages/CheckPage.tsx`, `pages/BuyPage.tsx`, `pages/ShortPage.tsx` | Each page still assembles item, sale, issuer and history itself; CheckPage keeps its own refetch key | `hooks/useItemView(address, { fresh })` over the selectors and `fetchItemBundle`, keeping CheckPage's refetch triggers (owner, stolen, transfer count, listing time, issuer approval) | Medium: no automated UI test; check `#/t`, `#/item`, `#/buy`, `#/short` by hand |
| 5 | Lookup maps in DataProvider | `providers/DataProvider.tsx`, `lib/selectors.ts` | The selectors scan arrays; fine at demo size, not with thousands of items | Build `Map`s once per poll and expose them through `useData()` | Low |
| 6 | Read less than everything every 10 s | `providers/DataProvider.tsx` | Every page polls every Item, Issuer, TransferRecord and Sale with `getProgramAccounts`, which also costs Helius credit through the RPC proxy | Per-page queries with `memcmp` filters (Item.owner is at offset 72), or an indexer; add the offsets to `lib/chain/layout.ts` with a test | Medium: changes when data appears on screen |
| 7 | UI tests | `app/test/` | Hooks and components (useBuyerTap, useMpesaCheckout, TapDialog's hand-off, the QR panel, WhatsAppButton) are only checked by hand; some tests match page source with regexes, which breaks on harmless refactors | Add vitest, @testing-library/react and jsdom (skipped today: little disk space), then replace the source regexes with behaviour tests | Low, needs about 100 MB of dependencies |
| 8 | Split the large pages | `pages/OrderPage.tsx` (about 440 lines), `pages/SellPage.tsx` (about 400), `pages/ItemPage.tsx` (about 390), `components/BuyFlow.tsx` (about 310 again) | Same reason as the first BuyFlow split: state, effects and rendering of several cases in one file | Move each case (the order's pay box and courier booking, the sell flow's form / pending / sold screens, the item page's buy and order options, BuyFlow's wallet and delivery branches) into its own component and hook | Low to medium, manual check |
| 9 | IssuerPage and LedgerPage on the design system | `pages/IssuerPage.tsx`, `pages/LedgerPage.tsx` | They still use the old Card / Button styling, not `GlassCard` / `PillButton` | Rebuild them with the `components/design` primitives, as the other pages were | Low, visual only |
| 10 | Error boundary around lazy routes | `app/src/App.tsx` | A lazy page whose chunk fails to load (after a new deploy while a tab is open) leaves a blank page under Suspense | An error boundary that offers a reload, around the routes | Low |
| 11 | Durable data still in Redis | `app/api/_lib/photo.ts` (`photo:*`), `scan3d.ts` (`scan3d:*`, `scan3djob:*`), `integrations/payments` (`payout:*`), the manual courier (`dlv-manual:*`) | Photos and 3D scans have no TTL but live in the ephemeral store | New repositories in `_lib/db/` (photo bytes perhaps in Supabase Storage), a migration 002 with RLS and revokes, and an extension of the KV copy | Medium: a contract-free change, but it moves user data |
| 12 | `e2e:devnet` for wallet-only | `scripts/e2e-devnet.ts` | It asserts `mode.mpesa === 'mock'` and sells through mock M-Pesa, so it stops at step 1 against a wallet-only deployment | Use `buy_with_usdc` with test wallets funded from the faucet (or skip the sale while M-Pesa is off), and check `mode.mpesa === 'off'` | Low, but it writes permanent devnet records |
| 13 | Leftover M-Pesa wording outside the docs | The `order_armed` fallback text in `integrations/messaging/templates.ts` (a test pins it), the header comment of `scripts/sandbox-local.sh` | The defaults are wallet-only now | Reword them, and the pinned test with the template | Low |
| 14 | Expire replaced QR codes on the server | `app/api/_lib/sim.ts`, `/api/tap` | A photographed code works until the next tap, even after the panel replaced it | Accept a QR counter only while it is the newest, or for `refreshMs` plus a grace | Medium: a product decision, and it changes `/api/tap` for the common iPhone case of opening code N after N+1 is shown |
| 15 | Keep `qrcode` out of the startup chunk | `app/src/providers/AppProviders.tsx` (wallet adapter setup) | `@solana/wallet-adapter-react` pulls in the Mobile Wallet Adapter, which imports `qrcode`; TagiFi's own QR panel is lazy | Load the Mobile Wallet Adapter lazily or configure the adapters explicitly | Medium: touches wallet connection on Android |
| 16 | Error reporting and background jobs | Vercel project (Sentry not connected; QStash connected, unused) | Errors are only in function logs; order and courier syncing happen only when someone reads an order | Connect Sentry (server and client, no personal data); use QStash for scheduled order syncs or reminders | Low to medium |
| 17 | M-Pesa for real money | `app/api/_lib/mpesa/` | Off by default: M-Pesa Send Money has no API a server could verify a payment with, and payouts to sellers, refunds and escrow are not modelled (DESIGN.md §8) | Product work: rather an M-Pesa-to-USDC on-ramp than direct M-Pesa sales; otherwise a `PaymentProvider` for production Daraja plus a payout / refund flow | High |
