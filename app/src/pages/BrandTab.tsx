import { useState } from 'react'
import { Stack } from '@mui/material'
import { PublicKey } from '@solana/web3.js'
import { DemoSetupCard } from '../components/DemoSetupCard'
import { CreateCampaignCard } from '../components/CreateCampaignCard'
import { CampaignManageCard } from '../components/CampaignManageCard'
import { lsGet, lsSet } from '../lib/store'

const loadMint = (): PublicKey | null => {
  const s = lsGet('cp.mint')
  try {
    return s ? new PublicKey(s) : null
  } catch {
    return null
  }
}

export default function BrandTab() {
  const [mint, setMint] = useState<PublicKey | null>(loadMint)
  const onMint = (m: PublicKey) => {
    lsSet('cp.mint', m.toBase58())
    setMint(m)
  }
  return (
    <Stack spacing={2}>
      <DemoSetupCard mint={mint} onMint={onMint} />
      <CreateCampaignCard mint={mint} />
      <CampaignManageCard />
    </Stack>
  )
}
