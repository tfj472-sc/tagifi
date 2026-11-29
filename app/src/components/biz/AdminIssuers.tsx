import { Button, Card, CardContent, Chip, Stack, Typography } from '@mui/material'
import type { BizApplication } from '../../../shared/api-contract'
import { AddrLink } from '../AddrLink'
import { useActions } from '../../hooks/useActions'
import { useRunner } from '../../hooks/useRunner'
import type { IssuerView } from '../../lib/model'

/**
 * Every on-chain Issuer account with approve / revoke (approve_issuer), as on the Issuer page, plus the matching
 * business application once the review queue is loaded.
 */
export function AdminIssuerList({ issuers, apps }: { issuers: IssuerView[]; apps: BizApplication[] | null }) {
  const act = useActions()
  const { busy, tx } = useRunner()
  const appOf = (wallet: string) => apps?.find((a) => a.issuerWallet === wallet)
  const sorted = [...issuers].sort((a, b) => Number(a.approved) - Number(b.approved) || a.name.localeCompare(b.name))
  return (
    <Card>
      <CardContent>
        <Typography variant="h6" component="h2" sx={{ fontWeight: 800 }}>Issuer accounts on-chain</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
          Anyone can create an issuer account; only the ones you approve make items show as GENUINE. Revoking turns all of an issuer's items to ISSUER NOT
          APPROVED.
        </Typography>
        {!issuers.length && <Typography color="text.secondary">No issuer accounts yet.</Typography>}
        <Stack spacing={1.5}>
          {sorted.map((i) => {
            const w = i.authority.toBase58()
            const app = appOf(w)
            return (
              <Stack key={i.address.toBase58()} direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { sm: 'center' }, borderTop: 1, borderColor: 'divider', pt: 1.5 }}>
                <Stack spacing={0.5} sx={{ minWidth: 0, flex: 1 }}>
                  <Typography sx={{ fontWeight: 800, overflowWrap: 'anywhere' }}>{i.name}</Typography>
                  <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
                    <AddrLink address={w} />
                    <Chip size="small" label={`${i.items} item${i.items === 1 ? '' : 's'}`} />
                    <Chip size="small" color={i.approved ? 'success' : 'warning'} label={i.approved ? 'approved' : 'not approved'} />
                    {apps && <Chip size="small" variant="outlined" label={app ? `Application: ${app.status.replace('_', ' ')}` : 'No application'} />}
                  </Stack>
                </Stack>
                <Button
                  size="small"
                  variant="outlined"
                  color={i.approved ? 'error' : 'success'}
                  disabled={!!busy}
                  onClick={() => void tx(`appr-${w}`, () => act.approveIssuer(i.authority, !i.approved), i.approved ? `${i.name} revoked.` : `${i.name} approved.`)}
                  sx={{ alignSelf: { xs: 'flex-start', sm: 'center' } }}
                >
                  {i.approved ? 'Revoke' : 'Approve'}
                </Button>
              </Stack>
            )
          })}
        </Stack>
      </CardContent>
    </Card>
  )
}
