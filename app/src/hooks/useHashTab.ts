import { useCallback, useEffect, useState } from 'react'

export const TABS = ['brand', 'duka', 'auditor', 'ledger'] as const
export type Tab = (typeof TABS)[number]

const read = (): Tab => {
  const h = window.location.hash.replace(/^#\/?/, '')
  return (TABS as readonly string[]).includes(h) ? (h as Tab) : 'brand'
}

export function useHashTab(): [Tab, (t: Tab) => void] {
  const [tab, setTab] = useState<Tab>(read)
  useEffect(() => {
    const on = () => setTab(read())
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  const set = useCallback((t: Tab) => {
    window.location.hash = `#${t}`
  }, [])
  return [tab, set]
}
