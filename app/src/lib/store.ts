// Per-browser conveniences (localStorage can be unavailable; never throw).
export function lsGet(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
export function lsSet(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* ignore */
  }
}
export function lsGetJson<T>(key: string): T | null {
  const s = lsGet(key)
  if (!s) return null
  try {
    return JSON.parse(s) as T
  } catch {
    return null
  }
}

export const auditStoreKey = (claim: string) => `cp.audit.${claim}`
export const verifyStoreKey = (claim: string) => `cp.verify.${claim}`
export const specStoreKey = (hashHex: string) => `cp.spec.${hashHex}`
