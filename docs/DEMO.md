# TagiFi: 2-minute demo plan

Target length 2:00. English narration. Say on camera which parts are real and which are simulated. The story is the core use: two people meet, the seller taps the chip, the buyer scans it and pays from their wallet, and ownership moves on Solana. The marketplace is a side note at the end.

## Honest labels to say out loud

- The chip in the demo is a **virtual chip** unless you have an NTAG 424 DNA sticker. The QR code on the seller's screen is that virtual chip's tap URL, refreshed every 20 seconds and after each scan. A real chip is the same code path, with a real counter, and the buyer taps it instead of scanning a code.
- Payment is **USDC on Solana devnet**: Circle's test USDC from https://faucet.circle.com (choose Solana Devnet). No real money moves. M-Pesa is switched off (`PAYMENTS_MPESA` unset): M-Pesa Send Money has no API a server could verify a payment with.
- Network: devnet (or localnet for a rehearsal).
- A plain NTAG213 sticker works for the demo but is clonable; TagiFi marks it "low security".
- The 3D model is a preview from a few photos, not a measurement. The promo video's captions are only facts read from the chain.

## Pre-flight

1. Deployed demo: the app and the devnet program must be the same version (upgrade the program before or with the app deploy, see README), with `HALISI_ENABLE_SIM=1` (virtual chips and their QR codes are simulator features; the simulator is off on deployments by default) and `PAYMENTS_MPESA` unset. Check `/api/health`: `problems` empty, `mode.mpesa` `off`, `sim` true. Local rehearsal: `pnpm anchor:build && pnpm sync-idl`, start the validator with `--upgradeable-program` and your admin wallet's public key as upgrade authority, and the API (see README), then `VITE_SOLANA_CLUSTER=localnet pnpm dev`; or use `scripts/sandbox-local.sh`, which also creates a test USDC mint.
2. Two screens: the seller's (a laptop or phone) and the buyer's (an iPhone with Safari is the main target). The QR code appears only in the browser that minted the virtual chip, so mint it on the seller's screen.
3. Wallets: admin/issuer, Alice (seller), Bob (buyer). With `VITE_PRIVY_APP_ID` set (the deployed app, or `app/.env.local` in a local rehearsal, the sandbox included), every screen except the buyer's check page (`#/t`) and the courier's link starts at the sign-up screen: on the admin's and Alice's screens either log in with Privy (Google, email, or the wallet itself through "Log in"; then the account menu's "Use a wallet directly" if that wallet must sign directly) or press "Use a Solana wallet directly" on that screen. Bob's check page needs no login until he pays. To rehearse without accounts, remove or blank the line in `app/.env.local` and restart Vite. Each needs a little SOL for fees (the API's sponsor sends 0.02 devnet SOL once to a new signed-in wallet with a saved profile when `HALISI_SPONSOR_SECRET` is set, by itself before that wallet's first transaction, whichever it is; on localnet the app airdrops; otherwise a devnet faucet). Give Bob test USDC before filming: on devnet from faucet.circle.com (Solana Devnet, paste Bob's address); on localnet mint it from the sandbox's test mint. Alice needs no USDC account; Bob's purchase creates it.
4. As the upgrade authority: `#/issuer` -> init config (tap verifier and oracle keys are filled from `/api/health`; this wallet becomes admin), register an issuer, approve it. On the deployed devnet the config already exists; `pnpm admin approve <issuer wallet>` approves from the CLI.
5. On the seller's screen, mint a virtual chip in `#/sim` and register it as "Galaxy A15 (phone)" to Alice, and a second one as "Honda CB125 (motorbike)". Add a photo and run a 3D scan of the phone before filming (the scan service runs on CPU by default and takes a few minutes).
6. Optional, for the WhatsApp shot: Alice and Bob sign up with Privy (not a wallet used directly) and fill in `#/account` (a Kenyan phone number), Alice turns on "Let people I trade with message me on WhatsApp" and lists the motorbike (the button shows only on a listed item, to a signed-in viewer who is not the seller).
7. Optional: with an Android phone and an NTAG213 sticker, write a static URL from `#/sim` to show real NFC.

## Shot list

| Time | Screen | Narration |
| --- | --- | --- |
| 0:00-0:12 | Street footage or a phone on a table | "Stolen phones, bikes and laptops get resold because a buyer cannot tell. TagiFi puts a secure NFC chip in the item and an ownership record on Solana." |
| 0:12-0:30 | Seller's screen: `#/sell` -> the Galaxy A15, "Sell to someone here", 12.5 USDC -> "Scan the chip to start" -> "Ready - ask the buyer to scan the code", the 10-minute countdown -> "Show QR for the buyer" -> Full screen | "The seller taps the chip. That proves they are holding it, and it opens a ten-minute sale for this one item. This is a virtual chip, so it shows its tap as a code that changes every twenty seconds." |
| 0:30-0:55 | Buyer's iPhone: the camera scans the code -> check page: green GENUINE, issuer, owner, history, 12.5 USDC, "Chip verified" -> Pay -> wallet confirm -> "The item is yours"; the seller's screen turns to Sold | "The buyer scans. Genuine, issued by this shop, owned by the seller, never reported stolen. Pay: USDC goes from the buyer's wallet straight to the seller's, and ownership moves in the same transaction." |
| 0:55-1:10 | Bob, now the owner, reports the phone stolen (`#/items`, optional police OB number) -> scan its chip again -> red STOLEN; no sale can be armed, transfers rejected | "If it is stolen, the owner reports it. Anyone who scans now sees red, and it cannot be sold or transferred." |
| 1:10-1:20 | Mark recovered -> scan -> green again; the timeline: Register, then SaleUsdc | "Recovered, back to green. Every ownership change is a record on chain." |
| 1:20-1:35 | `#/item` of the motorbike, signed in as Bob -> "Message the seller on WhatsApp" -> WhatsApp opens with a prefilled message | "Buyers and sellers talk on WhatsApp, only if the seller turned it on. TagiFi never shows the number." |
| 1:35-1:50 | `#/item` of the phone -> "Make a promo video" -> the 15-second video plays: photo, the 3D model turning, captions, end card | "For a genuine item, the seller gets a short video made in the browser: the photo, the 3D model and only facts from the chain." |
| 1:50-2:00 | `#/shop`, then an item's page | "There is also a marketplace with delivery, paid at the door. Every item carries its own on-chain history. TagiFi: genuine, or it says so." |

## Backup plan

- No second phone, or the camera will not focus on a screen: open the QR code's link in another tab, or use the virtual chip picker on `#/scan`; say so.
- Pay asks for a new scan: the check scan's hand-off lasts 2 minutes. Scan the current code again (the seller's panel already shows a fresh one).
- The buyer shows 0 USDC: the key button becomes "Get devnet USDC" (faucet.circle.com, choose Solana Devnet, paste the address from "Copy my address"). Pre-fund Bob to avoid this on camera.
- Without Web NFC (iPhone, desktop) a real chip still works: hold the phone to it and open the notification; on desktop use the virtual chip picker.
- The promo video does not record on a phone: record it in desktop Chrome and show the file.
- `pnpm e2e:local` runs the whole flow headlessly (two-tap sale, the QR scan, USDC purchase, a delivery order, stolen and recovered) and prints a step log; show it as proof if the live demo fails.
