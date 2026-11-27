import { useCallback, useEffect, useRef, useState } from 'react'
import { useConnection, useWallet } from '@solana/wallet-adapter-react'

export function useBalance() {
  const { connection } = useConnection()
  const { publicKey } = useWallet()
  const [lamports, setLamports] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)

  const reqId = useRef(0)

  const refresh = useCallback(async () => {
    if (!publicKey) return
    const id = ++reqId.current
    setLoading(true)
    try {
      const value = await connection.getBalance(publicKey, 'confirmed')
      if (id === reqId.current) setLamports(value)
    } catch {
      /* ignore transient RPC errors */
    } finally {
      if (id === reqId.current) setLoading(false)
    }
  }, [connection, publicKey])

  useEffect(() => {
    // invalidate in-flight requests and drop the previous wallet's value
    reqId.current++
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLamports(null)
    if (!publicKey) return
    void refresh()
    const subId = connection.onAccountChange(
      publicKey,
      (info) => {
        reqId.current++
        setLamports(info.lamports)
      },
      'confirmed',
    )
    return () => {
      void connection.removeAccountChangeListener(subId)
    }
  }, [connection, publicKey, refresh])

  return { lamports: publicKey ? lamports : null, loading, refresh }
}
