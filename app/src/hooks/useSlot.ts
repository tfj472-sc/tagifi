import { useEffect, useState } from 'react'
import { useConnection } from '@solana/wallet-adapter-react'

export function useSlot(intervalMs = 2000): number | null {
  const { connection } = useConnection()
  const [slot, setSlot] = useState<number | null>(null)
  useEffect(() => {
    let alive = true
    const tick = () =>
      connection
        .getSlot('confirmed')
        .then((s) => alive && setSlot(s))
        .catch(() => {})
    void tick()
    const id = setInterval(tick, intervalMs)
    return () => {
      alive = false
      clearInterval(id)
    }
  }, [connection, intervalMs])
  return slot
}
