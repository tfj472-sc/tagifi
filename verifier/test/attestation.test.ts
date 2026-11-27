import test from "node:test";
import assert from "node:assert/strict";
import nacl from "tweetnacl";
import { ALPHABET, MESSAGE_LEN, buildAttestationMessage, codeFromSlotHash, sha256 } from "../src/attestation.ts";

const f = (n: number) => new Uint8Array(32).fill(n);

test("message layout is exactly 150 bytes", () => {
  const m = buildAttestationMessage({
    campaign: f(1), claim: f(2), photoHash: f(3), code: "ABC23", captureSlot: 0x0102030405060708n,
    rivalShareBps: 0x1234, pass: true, specHash: f(4),
  });
  assert.equal(m.length, MESSAGE_LEN);
  assert.equal(new TextDecoder().decode(m.slice(0, 6)), "CPACT1");
  assert.deepEqual([...m.slice(6, 38)], [...f(1)]);
  assert.deepEqual([...m.slice(38, 70)], [...f(2)]);
  assert.deepEqual([...m.slice(70, 102)], [...f(3)]);
  assert.equal(new TextDecoder().decode(m.slice(102, 107)), "ABC23");
  assert.deepEqual([...m.slice(107, 115)], [8, 7, 6, 5, 4, 3, 2, 1]);
  assert.deepEqual([...m.slice(115, 117)], [0x34, 0x12]);
  assert.equal(m[117], 1);
  assert.deepEqual([...m.slice(118, 150)], [...f(4)]);
});

test("pass=false encodes 0 and rejects bad inputs", () => {
  const base = { campaign: f(1), claim: f(2), photoHash: f(3), code: "ABC23", captureSlot: 1, rivalShareBps: 0, pass: false, specHash: f(4) };
  assert.equal(buildAttestationMessage(base)[117], 0);
  assert.throws(() => buildAttestationMessage({ ...base, code: "ABCO0" }));
  assert.throws(() => buildAttestationMessage({ ...base, campaign: new Uint8Array(31) }));
  assert.throws(() => buildAttestationMessage({ ...base, rivalShareBps: 70000 }));
});

test("codeFromSlotHash matches the on-chain derivation", () => {
  assert.equal(ALPHABET.length, 32);
  assert.equal(codeFromSlotHash(new Uint8Array(32)), "22222");
  // v = 0xFFFFFFFF -> top 30 bits all ones -> 'Z' x5
  assert.equal(codeFromSlotHash(Uint8Array.from([255, 255, 255, 255, ...new Array(28).fill(0)])), "ZZZZZ");
  // v = 0x08_43_10_80 : 5-bit groups of the top 25 bits (v>>2 groups) -> 00001 00001 00001 00001 00001? compute independently
  const v = 0x12345678;
  const expect = [27, 22, 17, 12, 7].map((s) => ALPHABET[(v >>> s) & 31]).join("");
  const h = Uint8Array.from([0x12, 0x34, 0x56, 0x78, ...new Array(28).fill(9)]);
  assert.equal(codeFromSlotHash(h), expect);
});

test("sha256 and ed25519 signature roundtrip", () => {
  const d = sha256(new TextEncoder().encode("abc"));
  assert.equal(Buffer.from(d).toString("hex"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  const kp = nacl.sign.keyPair();
  const m = buildAttestationMessage({ campaign: f(1), claim: f(2), photoHash: d, code: "ABC23", captureSlot: 5, rivalShareBps: 2500, pass: true, specHash: f(4) });
  assert.ok(nacl.sign.detached.verify(m, nacl.sign.detached(m, kp.secretKey), kp.publicKey));
});

import { specHashHex, specJson } from "../src/spec.ts";
import { bytesToHex as b2h } from "../src/attestation.ts";

test("spec hash is sha256 of the canonical spec JSON and changes with the spec", () => {
  const spec = { minRivalShareBps: 2000, incumbentBrands: ["Coca-Cola"] };
  assert.equal(specJson(spec), '{"v":1,"incumbentBrands":["Coca-Cola"],"minRivalShareBps":2000}');
  assert.equal(specHashHex(spec), b2h(sha256(new TextEncoder().encode(specJson(spec)))));
  assert.notEqual(specHashHex({ ...spec, incumbentBrands: [] }), specHashHex(spec));
});
