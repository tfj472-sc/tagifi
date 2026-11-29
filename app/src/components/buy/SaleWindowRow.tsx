import { Box } from '@mui/material'
import AccessTimeIcon from '@mui/icons-material/AccessTime'
import LocalShippingIcon from '@mui/icons-material/LocalShipping'
import { fmtClock, useSaleClock } from '../../lib/clock'
import type { SaleView } from '../../lib/model'
import { DELIVERY_WINDOW, SALE_WINDOW, isDeliverySale } from '../../lib/sale'
import { MetaRow } from '../design'

/**
 * The listing's payment window as a MetaRow, ticking every second: "Seller ready · 07:42 left" while the seller has
 * an in-person sale open, "Pay on handover" between meetings, or the reserved delivery window.
 */
export function SaleWindowRow({ sale }: { sale: Pick<SaleView, 'createdTs' | 'windowSecs'> }) {
  const { open, left } = useSaleClock(sale)
  const delivery = isDeliverySale(sale)
  const value = delivery
    ? open
      ? `Reserved for a delivery · ${fmtClock(left)} left`
      : 'Delivery window closed'
    : open
      ? `Seller ready · ${fmtClock(left)} left`
      : 'Opens when you meet'
  const label = delivery
    ? `The buyer pays at the door, within ${DELIVERY_WINDOW.long}`
    : open
      ? 'Scan the chip and pay now'
      : `The seller scans the chip to start a ${SALE_WINDOW.adj} window to pay`
  return (
    <MetaRow
      icon={delivery ? <LocalShippingIcon /> : <AccessTimeIcon />}
      order="value-first"
      value={
        <Box component="span" role={open ? 'timer' : undefined} sx={{ fontVariantNumeric: 'tabular-nums', color: open && left <= 60 ? 'warning.main' : undefined }}>
          {value}
        </Box>
      }
      label={label}
    />
  )
}
