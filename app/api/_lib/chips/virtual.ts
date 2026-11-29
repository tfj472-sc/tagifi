/** Virtual (simulator) chips use UIDs starting with 0xFE; real NXP UIDs start with 0x04. */
export const VIRTUAL_UID_PREFIX = 0xfe
/** Whether a UID is a simulator chip's (whatever its scheme). Virtual chips are refused while the simulator is off. */
export const isVirtualUid = (uid: Uint8Array): boolean => uid[0] === VIRTUAL_UID_PREFIX
