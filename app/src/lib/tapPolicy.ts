/**
 * How long a tap stays usable on the client. The API enforces its own copy of the hand-off rule (HANDOFF_MS in
 * app/api/_lib/tap.ts; test/api.test.ts checks that the two agree) and the program enforces the attestation age.
 */
import { durationLabels } from './format'

/** The API accepts one action after a Check of the same tap URL for this long (the iPhone hand-off between tabs). */
export const HANDOFF_MS = 2 * 60_000
/** The hand-off in UI words: "2 minutes". */
export const HANDOFF = durationLabels(HANDOFF_MS / 1000)

/** The buy flow converts the Check tap that opened the page into its Buy tap only this long after it (a margin). */
export const CHECK_TAP_USABLE_MS = HANDOFF_MS - 15_000

/** A held Buy tap is reused this long; the program allows about 6 minutes (900 slots), so this keeps a margin. */
export const TAP_MAX_AGE_MS = 4 * 60_000
/** "4 minutes" */
export const TAP_MAX_AGE = durationLabels(TAP_MAX_AGE_MS / 1000)

/** Whether a held tap is still fresh enough to send (only call from event handlers, never during render). */
export const isFreshTap = (t: { at: number }, nowMs = Date.now()): boolean => nowMs - t.at < TAP_MAX_AGE_MS
