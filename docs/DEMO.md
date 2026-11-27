# CoolerPact: 2-minute demo plan (Pollar / Kenya submission)

Target length: 2:00. Language: English narration, English captions.

## Pre-flight

- Run the app against devnet or localnet with the verifier in the mode you will show. Say honestly on camera which mode it is. Mock mode must be labelled "mock verdict".
- Wallets: sponsor, TWO duka owners (the second one is for the reused-photo take), auditor. Give each about 0.05 SOL beforehand (rent for the claim and photo accounts, fees). The public devnet faucet is rate limited, so do this the day before.
- Campaign settings that make the timing work on camera: period length 120 s (the default in the form), challenge window 20 s. A new period only appears every period length, so do all takes inside one period, using the second duka for the reused-photo take.
- The spec is published to the verifier when the campaign is created, so the duka phone fetches it itself. The verifier must be reachable from the phone (see the README phone section) or film the phone shot as a screen mirror of the laptop.
- Start the verifier with `AUDITOR_DEMO=1` only if you will use the demo auditor key, and say on camera that it is a demo key.
- Pre-create the test USDC mint and a funded campaign so the video starts at the interesting part. Use a short challenge window (for example 20 seconds) so the payout lands on camera.
- Prepare a printed card or whiteboard strip and a marker. Phone in landscape for the cooler shot.

## Shot list and narration

| Time | Shot | Narration |
| --- | --- | --- |
| 0:00-0:12 | Nairobi street, duka, cooler with incumbent branding (real footage, owner's consent). | "In Kenya, the cooler in the corner shop is lent by the biggest brand. The regulator says rivals get at least 20% of the space. Nobody can check it at scale." |
| 0:12-0:25 | Brand tab: create campaign (name, incumbent list, 20% minimum, 5 USDC per period, 2-of-3 quorum). Click Fund. | "A challenger brand funds an escrow in USDC. The rules are on-chain: 20% rival share, two of three verifiers, a dispute window." |
| 0:25-0:35 | Brand tab: enroll the duka's wallet and cooler ID. | "It enrolls the shop's wallet. No contract with the incumbent is touched." |
| 0:35-0:50 | Duka tab on a phone: tap Start capture; the 5-character code appears huge. Cut to the owner writing it on the card and placing it on the lower deck. | "The shop owner taps start. The chain gives a fresh code, derived from the latest slot hash. They write it on a card and put it in the cooler. A photo taken earlier cannot contain it." |
| 0:50-1:05 | Phone takes the photo; the app uploads; two verdict cards appear: model A and model B, code read, facings per deck, rival share. | "Two Claude vision passes, with different prompts, read the card, count every facing deck by deck, and each sign a verdict with their own key." |
| 1:05-1:20 | Negative takes first, on the live claim: untick one verdict and try Submit (the simulation fails with QuorumNotMet). Then re-tick and Submit attestations (one transaction, two Ed25519 signatures plus the program call): green Passed chip. Cut to the second duka's phone submitting the SAME photo: "photo already used". | "One signature is not enough. One transaction carries both signatures; the program checks the quorum, the code, and that this photo was never used anywhere. A copied photo is rejected." |
| 1:20-1:35 | Brand tab: press Dispute inside the 20 s window (this same claim; the uphold makes it settleable immediately). Auditor tab: the claim shows as Disputed with the photo and both AI verdicts; press Uphold. | "The brand can dispute inside a short window, and a human auditor decides on-chain. That keeps the brand honest too." |
| 1:35-1:50 | Duka tab: Settle (right after the uphold, or after the countdown if you skip the dispute take); USDC balance goes up by 5. Explorer link. | "When the window closes anyone can settle. The shop is paid directly, in USDC, no middleman." |
| 1:50-2:00 | Ledger tab: compliance rate, total paid, claims by period. | "Everything is public: a transparency view for the regulator and the brand. CoolerPact: pay for shelf space that is actually shared." |

## Real-world proof to film in Nairobi

Goal: show the system works on a real cooler, not only a synthetic image.

1. **Consent first.** Get the owner's clear verbal or written consent on camera to film the cooler, the shop and the interaction. Do not film customers' faces. Agree on whether the shop name may appear. Pay the owner for their time; this is a demo payment, not a binding campaign.
2. **Before.** Photograph the cooler as it is (no code card), full front, each deck visible. Keep this as the "before" with the date visible.
3. **Rearrangement (only if the owner agrees).** Ask the owner to arrange the cooler as they normally would for a rival-friendly layout. Do not stage anything that misrepresents their normal stock; if the real share is under 20%, show that result honestly, the fail path is part of the proof.
4. **Capture.** Run Start capture on the owner's phone. Film the screen showing the code, the owner writing it on the card in large block letters, and the card placed on the lower deck, readable.
5. **After.** Take the photo with the card visible and legible, full cooler in frame. Do it in good light, straight on, with minimal glare. Repeat once if the verdict's code read is wrong, and show the re-capture flow.
6. **Verdicts.** Screen-record the two model verdicts and the signed result. Record the real share the models calculated, and manually count facings yourself on the photo and compare. Report any disagreement openly.
7. **Settle.** Film the on-chain payout (devnet or localnet, clearly labelled as test funds) and the Explorer transaction.
8. **Negative takes (30 seconds).** Show a rejected re-used photo and a rejected single-signature submission.
9. **Log.** Note shop area, date and time, phone model, and the verdict JSON. Keep the raw photos; they are the evidence if a viewer asks.

Honesty rules for the video: say if the verifier was in mock mode (the Duka tab shows a MOCK banner), say that all three verifier keys are run by the team in this demo and that the auditor key is a demo shortcut, and say that the currency is a test token. Limits to state: the two AI checks are the same model with two prompts; the code proves the photo is fresh, not that the cooler is the enrolled one or that its layout is normal (an owner can arrange it just for the photo); the pass rule uses the overall rival share, not only the lower deck.
