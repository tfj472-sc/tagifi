import type { ReactNode } from 'react'
import BadgeOutlinedIcon from '@mui/icons-material/BadgeOutlined'
import GppGoodOutlinedIcon from '@mui/icons-material/GppGoodOutlined'
import NfcIcon from '@mui/icons-material/Nfc'
import PaymentsOutlinedIcon from '@mui/icons-material/PaymentsOutlined'
import PersonOutlineIcon from '@mui/icons-material/PersonOutlined'
import StorefrontOutlinedIcon from '@mui/icons-material/StorefrontOutlined'
import VerifiedIcon from '@mui/icons-material/Verified'
import { MetaList, MetaRow } from '../design'
import type { ShortCaption, ShortCaptionKind } from '../../lib/short/captions'

const ICON: Record<ShortCaptionKind, ReactNode> = {
  name: <BadgeOutlinedIcon />,
  genuine: <VerifiedIcon />,
  issuer: <StorefrontOutlinedIcon />,
  owner: <PersonOutlineIcon />,
  clean: <GppGoodOutlinedIcon />,
  price: <PaymentsOutlinedIcon />,
  cta: <NfcIcon />,
  brand: <BadgeOutlinedIcon />,
}

const SOURCE: Record<ShortCaptionKind, string> = {
  name: 'Item name',
  genuine: 'Registered by an approved issuer',
  issuer: 'Issuer record',
  owner: 'Transfer count',
  clean: 'Theft report status',
  price: 'Listing price',
  cta: 'End card',
  brand: 'End card',
}

const secs = (t: number) => `${t.toFixed(1).replace(/\.0$/, '')} s`

/** Every line the video shows, when, and which on-chain record it comes from. */
export function ShortFacts({ captions }: { captions: readonly ShortCaption[] }) {
  return (
    <MetaList spacing={1.5}>
      {captions
        .filter((c) => c.kind !== 'brand')
        .map((c) => (
          <MetaRow key={c.kind} icon={ICON[c.kind]} value={c.text} label={`${SOURCE[c.kind]} · ${secs(c.t0)} to ${secs(c.t1)}`} />
        ))}
    </MetaList>
  )
}
