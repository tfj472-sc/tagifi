/** The chip parameters of a tap, by URL query name (picc, cmac, uid, sig). */
export type ChipParams = Partial<Record<string, string>>

/**
 * One kind of NFC chip the API can verify. Adding a kind (another SDM layout, ICODE DNA, a card-format tag) means one
 * new module implementing this and one line in registry.ts; processTap does not know about chip kinds.
 */
export interface ChipScheme {
  id: 'sun424' | 'static-sticker'
  /** The URL query parameters that carry this kind's tap. A tap is this kind when all of them are present. */
  params: readonly string[]
  /**
   * Verify the tap cryptographically (throws ApiError): the chip's UID and its read counter, or null when the chip has
   * no hardware counter (the server then supplies a monotonic one).
   */
  verify(p: ChipParams): { uid: Buffer; counter: number | null }
  /** The item identity of a chip of this kind. Every kind has its own chip_hash namespace. */
  chipHash(uid: Uint8Array): Buffer
  /** 'secure': per-tap cryptography (TapResponse.secure); 'clonable': a static URL anyone can copy. */
  security: 'secure' | 'clonable'
  /** Accepted only while the simulator is on (HALISI_ENABLE_SIM), with this refusal otherwise. */
  simulatorOnly: false | { disabledMessage: string }
}
