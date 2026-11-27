# CoolerPact: Design

## 1. Problem

In Kenyan duka (small shop) retail, the branded cooler is the most valuable shelf in the shop, and it is usually lent by the incumbent beverage company. Kenya's Competition Authority required in 2019 that company-lent coolers give rival brands at least 20% of the space (including lower-deck space). Enforcing that today means a field agent visiting thousands of shops, and the shop owner has little reason to comply when the incumbent controls the cooler and the relationship.

CoolerPact lets a **challenger brand** pay a shop, in USDC, for each period in which its brand-lent cooler is verified to give rival drinks at least 20% of the facings. Verification must be cheap (a phone photo), hard to fake (freshness and uniqueness), and neutral (neither the brand nor the shop alone decides).

## 2. Actors

| Actor | Role |
| --- | --- |
| Sponsor (challenger brand) | Creates and funds the campaign escrow, enrolls outlets, may dispute a pass inside the challenge window, may withdraw leftovers after the campaign ends. |
| Duka owner (outlet) | Starts a capture, writes the 5-character code on a card, photographs the cooler, gathers signatures, submits, and gets paid. |
| Verifier A / B (AI) | Two independent Claude vision prompts. Each reads the code card, counts facings per deck, and signs a verdict with its own ed25519 key. |
| Auditor (human) | Third signer. Settles disputes and can sign as the tie-breaker. |
| Regulator / public | Reads the public Ledger view. Nothing there needs a wallet. |

## 3. Why on-chain

- **Neutral escrow.** Rewards sit in a program-owned vault (authority is the campaign PDA). The sponsor cannot quietly stop paying; the duka cannot be paid without the quorum.
- **Quorum.** A claim passes only with `threshold` (default 2) valid ed25519 signatures from distinct roles out of three configured verifier keys. No single party, including the brand, can pass or fail a claim alone.
- **Freshness.** The 5-character code derives from the most recent `SlotHashes` entry at capture time. It cannot be known before the capture transaction lands, so a photo containing the code was taken after that moment. A TTL in slots bounds how long the code is valid.
- **Dedup.** A `PhotoSeen` PDA keyed by the photo hash is created on submit. Re-using any previously submitted photo, for any campaign, fails because the account already exists.
- **Dispute window.** Between a pass and payout, the sponsor can dispute; the auditor resolves. After the window anyone can call `settle`.
- **Public record.** Every claim, verdict bitmask, payout and failure count is readable by anyone.

## 4. Accounts

All PDA seeds are raw bytes.

| Account | Seeds | Key fields |
| --- | --- | --- |
| Campaign | `["campaign", sponsor, campaign_id u64 LE]` | mint, vault, spec_hash, `verifiers[3]` (0 = model A, 1 = model B, 2 = auditor), threshold, reward_per_claim, min_rival_share_bps, start_ts, period_secs, num_periods, challenge_secs, capture_ttl_slots, counters, `pending_claims` (claims in Passed or Disputed: rewards owed from the vault) |
| Vault (token account) | `["vault", campaign]` | authority = campaign PDA |
| Outlet | `["outlet", campaign, owner]` | cooler_id, paid_count, failed_count |
| Claim | `["claim", outlet, period u32 LE]` | state, code, capture_slot, capture_ts, photo_hash, rival_share_bps, approvals, rejections (verifier-index bitmasks), attested_ts |
| PhotoSeen | `["photo", photo_hash]` | claim (global across campaigns) |

## 5. Instructions

| Instruction | Signer | Effect |
| --- | --- | --- |
| `create_campaign` | sponsor | Validates parameters, creates Campaign and Vault. |
| `fund` | sponsor | `transfer_checked` into the vault. |
| `enroll_outlet` | sponsor | Creates Outlet for an owner who does not sign. |
| `start_capture(period)` | owner | Period must be the current one. Creates or resets the Claim (allowed from new, Captured, Failed). Stores code and capture slot from `SlotHashes`. |
| `submit_attestations(photo_hash)` | owner | Rejected after the campaign end (CampaignEnded), so no new liability appears once the sponsor may withdraw. Reads the preceding Ed25519 instructions from the instructions sysvar, checks quorum, creates PhotoSeen, sets Passed or Failed. |
| `dispute` | sponsor | Passed to Disputed, only inside the window. |
| `resolve_dispute(uphold)` | auditor | Disputed to Passed (immediately settleable) or Failed. |
| `expire_dispute` | anyone | A Disputed claim the auditor left unresolved for 7 days (`DISPUTE_TIMEOUT_SECS`, counted from the dispute; `attested_ts` is reused to hold the dispute time) becomes Passed and settleable, so a silent auditor cannot hold funds hostage. Before that: DisputeNotExpired. |
| `settle` | anyone | After the window, pays `reward_per_claim` from the vault to the owner's token account. |
| `withdraw_remaining` | sponsor | After the campaign ends, returns leftover funds, but never the `pending_claims * reward_per_claim` reserved for Passed and Disputed claims (InsufficientFunds). |

Errors: InvalidThreshold, DuplicateVerifierConfig, InvalidParams, WrongPeriod, CampaignNotStarted, CampaignEnded, CampaignActive, InvalidState, CaptureExpired, BadEd25519Instruction, BadAttestation, UnknownVerifier, DuplicateVerifier, QuorumNotMet, ChallengeWindowOpen, ChallengeWindowClosed, Unauthorized, InsufficientFunds, DisputeNotExpired, SlotHashesUnavailable. `create_campaign` also requires `reward_per_claim > 0`, `capture_ttl_slots >= 1` and `start_ts >= 0` (InvalidParams).

## 6. Claim state machine

```mermaid
stateDiagram-v2
    [*] --> Captured: start_capture
    Captured --> Captured: start_capture (re-capture)
    Captured --> Passed: submit_attestations (approvals >= threshold)
    Captured --> Failed: submit_attestations (quorum met, not enough passes)
    Failed --> Captured: start_capture (re-capture, new code)
    Passed --> Disputed: dispute (sponsor, inside window)
    Disputed --> Passed: resolve_dispute(uphold = true)
    Disputed --> Failed: resolve_dispute(uphold = false)
    Disputed --> Passed: expire_dispute (after 7 days, anyone)
    Passed --> Paid: settle (after challenge window)
    Paid --> [*]
```

A submission with fewer distinct signers than `threshold` does not change state: the whole transaction fails with `QuorumNotMet`, so the owner can collect another signature and retry.

## 7. Attestation message (150 bytes)

Each verifier signs exactly this byte string with ed25519.

| Offset | Length | Field |
| --- | --- | --- |
| 0 | 6 | ASCII `CPACT1` |
| 6 | 32 | campaign pubkey |
| 38 | 32 | claim pubkey |
| 70 | 32 | photo_hash (sha256 of the uploaded image bytes) |
| 102 | 5 | code (ASCII) |
| 107 | 8 | capture_slot, u64 LE |
| 115 | 2 | rival_share_bps, u16 LE |
| 117 | 1 | pass (1 or 0) |
| 118 | 32 | spec_hash |

The transaction carries one native Ed25519 instruction per signature, followed by `submit_attestations`. The program scans every earlier instruction in the transaction and, for each Ed25519 one, requires exactly one signature, **all three `*_instruction_index` fields equal to `u16::MAX`** (the data must live inside that same instruction; this closes the well-known offset-pointing exploit), message size 150, and in-bounds offsets. It then checks that campaign, claim, photo hash, code, capture slot and spec hash match the on-chain claim, maps the public key to a verifier index, and rejects duplicates.

Passing verdicts below the campaign minimum share count as fails. The recorded share is the minimum over passing verifiers.

## 8. Code derivation

Take `SlotHashes` entry 0 (slot and hash), read `v = u32 big-endian of hash[0..4]`, and for `i` in 0..5 output `ALPHABET[(v >> (27 - 5*i)) & 31]`, with `ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"` (no 0, 1, I, O). 32^5 is about 33 million values. The program, the verifier (`codeFromSlotHash`) and the app use the same function, and the end-to-end script cross-checks the on-chain code against the client derivation.

The code is stored in the Claim, and the owner may re-capture while the claim is Captured or Failed to get a new one.

## 9. Verifier service

`verifier/` is an express server (TypeScript, run with tsx).

- `GET /health` lists the three roles with their public keys and model names.
- `POST /verify` takes the claim context and a photo. It first recomputes sha256 of the canonical spec JSON and refuses (400) unless it equals the `specHash` bound on-chain, so a caller cannot weaken the incumbent list or the minimum share. It stores the photo by hash, runs model A and model B concurrently and returns two signed verdicts. Failing assessments are signed too (`pass = 0`), so a rejection is also on record. In claude mode the first response per (claim, photo) is stored and returned again on repeat calls, so re-running cannot re-roll a fail. If a vision call errors (outage, rate limit, bad key) the server answers 502 and signs nothing.
- `POST /spec` and `GET /spec/:hash` keep the spec JSON by hash so a duka on another device can fetch it (the app re-checks sha256 against the chain). `GET /verdicts/:photoHash` returns the stored signed verdicts, which the Auditor tab and the failed-claim view use.
- `POST /audit/sign` signs a verdict with the auditor key. It is a demo shortcut and is OFF unless the verifier is started with `AUDITOR_DEMO=1` (403 otherwise; `/health` reports `auditorDemo`). With it on, anyone who can reach the verifier can obtain an auditor signature, so the human third signer is not independent in the demo. The app can instead use wallet `signMessage` when the connected wallet is the auditor.
- `GET /photos/:hash` returns the stored image for review.
- Prompt A counts every facing deck by deck and classifies incumbent, rival or unknown using the spec's incumbent list. Prompt B is deliberately different: it focuses on the lowest deck and an overall share estimate. Both read the code card. Neither prompt is told the expected code; the server compares. Output is schema-constrained (zod). A refusal becomes a signed fail with confidence 0. The prompts ask for character-by-character reading, lower confidence under glare or occlusion, and a note on which deck the card is on. The pass rule uses the overall rival share across the whole cooler; the "lower deck" is a placement instruction for the card, not something enforced.
- Pass rule: code matches AND confidence is at least 0.6 AND rival share at least the campaign minimum.
- `VERIFIER_MODE=mock` gives deterministic verdicts for tests.

## 10. Trust assumptions and known limits

- **Verifier keys are operated by the builder in this demo.** The quorum is real on-chain, but the three keys live on one machine. In production each key should be held by an independent party (different operators, or a human auditor's wallet), and the verifier set should be rotatable by governance.
- **The code card defeats replay, not staging.** A photo taken before the capture cannot contain the code, and a reused photo is rejected. A shop owner can still arrange rival bottles just for the photo and remove them afterwards. Mitigations: random timing of captures, the sponsor's dispute right, human audits sampled by the auditor, and per-outlet failure history.
- **Vision accuracy is unproven on real coolers.** Only a synthetic image was run against the real model. Facing counts depend on photo angle, lighting and similar packaging. The 0.6 confidence floor and a second independent prompt reduce but do not remove errors.
- **The code is chain-derived but public.** Anyone watching the chain sees the code once the transaction lands. This is fine for freshness (it proves "after this slot") but is not a secret.
- **Spec off-chain.** Only the spec hash (incumbent brand list, minimum share) is on-chain; the JSON is kept by the sponsor, published to the verifier registry by hash, and always re-checked against the chain hash.
- **Verdict cherry-picking.** The owner chooses which signatures go into the transaction and may omit a fail. The verifier memoizes one verdict per (claim, photo) in claude mode, but a new photo gets a new verdict, and a fail signature is never forced on-chain. Use threshold 2 or higher, and the sponsor's dispute right, as the guard.
- **Same operator.** The two vision checks are the same model with two different prompts, run by one operator, not independent parties.
- **Photo stays off-chain.** The hash is on-chain; the image is stored by the verifier service. A real deployment needs durable storage (for example content-addressed) and a retention policy.
- **Regulatory scope.** CoolerPact is evidence plumbing and payment, not a legal compliance finding.
- Test currency in the demo is a 6-decimal mint created by the sponsor wallet, not real USDC.

## 11. Roadmap

1. Real-USDC devnet pilot with a handful of outlets and a human auditor on a separate key.
2. Independent verifier operators and an on-chain verifier registry; threshold rotation.
3. Offline-first Android capture (SMS or USSD-assisted code), M-Pesa off-ramp.
4. Sampled human audits and an outlet reputation score that affects payout cadence.
5. Photo storage on a content-addressed network and EXIF/GPS and geofence checks.
6. Multi-sponsor campaigns and per-period caps, with a regulator-facing dashboard export.
