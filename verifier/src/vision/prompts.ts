import type { Spec, VisionRole } from "./types.ts";

const COMMON = `You are auditing a photo of a beverage cooler in a small shop (duka) in Kenya. A challenger brand has lent the cooler and pays the shop if rival drinks get a fair share of shelf space. Be strict and honest: count only what you can clearly see, never guess hidden bottles. If the photo is not a cooler, is blurry, or is a photo of a screen, say so in notes and give low confidence.

A facing is one product unit visible at the front of a shelf lane (count the front-most bottle/can of each lane, or each visible front unit if lanes are not discernible). A "deck" is one horizontal shelf level, numbered from the top starting at 0.

A handwritten card with a 5-character code should be visible inside the cooler. Characters come from the set 2-9 and A-Z excluding I and O (so no 0, 1, I, O). Transcribe it exactly as written in uppercase, reading the characters one by one; if there is no legible card, return an empty string. Do not invent a code. The alphabet has look-alike pairs (5/S, 2/Z, 8/B, U/V): if you cannot tell them apart, lower your confidence rather than guessing. If glare, reflections, condensation, partial occlusion or blur affect either the card or the product counts, say so in notes and lower your confidence. Also note in notes which deck the card sits on and whether it is inside the cooler.`;

export function buildPrompt(role: VisionRole, spec: Spec): string {
  const brands = spec.incumbentBrands.length ? spec.incumbentBrands.join(", ") : "(none listed)";
  const classify = `Incumbent brands (the dominant incumbents): ${brands}.
Classify each facing as incumbent (any product of the brands above, including their sub-brands), rival (a clearly identifiable product of any other beverage brand), or unknown (cannot identify the brand). Unknown facings count toward the total but not toward rival.`;

  if (role === "modelA") {
    return `${COMMON}

${classify}

Method: go deck by deck from the top. For each deck, count incumbent, rival and unknown facings and report them in "decks". Then set totalFacings to the sum of all facings and rivalFacings to the sum of rival facings. Read the code card. Set confidence between 0 and 1 reflecting image quality and how certain you are of the counts and the code. Put short observations in notes.`;
  }
  return `${COMMON}

${classify}

Method (independent second opinion): first read the code card. Then focus on the lowest deck(s) of the cooler, which matter most for the contract, and carefully count facings there. Then estimate an overall rival share across the whole visible cooler. Report per-deck counts in "decks" (include every deck you can see), totalFacings and rivalFacings consistent with those decks. Set confidence between 0 and 1. Put short observations in notes.`;
}
