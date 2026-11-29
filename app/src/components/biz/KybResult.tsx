import { Alert, Box, Chip, Stack, Typography } from '@mui/material'
import type { AlertColor } from '@mui/material'
import type { BizApplication, KybResult as Kyb } from '../../../shared/api-contract'

const KYB_TEXT: Record<Kyb['status'], { title: string; text: string; severity: AlertColor }> = {
  verified: { title: 'Found in the business registry', text: 'The registration number matches a registered business.', severity: 'success' },
  not_found: { title: 'Not found in the registry', text: 'No business is registered under this number. Check it against the certificate and apply again.', severity: 'warning' },
  invalid: { title: 'Number not accepted by the registry', text: 'The registry says this number is not valid. Check it and apply again.', severity: 'error' },
  unavailable: { title: 'Registry unavailable', text: 'The registry could not be reached. The admin can still review your application, or you can apply again later.', severity: 'warning' },
  error: { title: 'Registry check failed', text: 'The check did not complete. The admin can still review your application, or you can apply again later.', severity: 'warning' },
}

const PROVIDER: Record<Kyb['provider'], string> = { mock: 'Simulated registry', smileid: 'Smile ID', dojah: 'Dojah' }

const when = (ms: number) => new Date(ms).toLocaleString()

/** The registry (KYB) check of an application: outcome, provider, what the registry returned. */
export function KybResult({ kyb, companyName }: { kyb: Kyb; companyName?: string }) {
  const t = KYB_TEXT[kyb.status]
  const rows: [string, string][] = []
  if (kyb.legalName) rows.push(['Registered name', kyb.legalName])
  if (kyb.registryStatus) rows.push(['Registry status', kyb.registryStatus])
  if (kyb.registrationDate) rows.push(['Registered on', kyb.registrationDate])
  if (kyb.code) rows.push(['Result code', kyb.code])
  rows.push(['Checked', `${when(kyb.checkedAt)} · ${PROVIDER[kyb.provider]}`])
  rows.push(['Reference', kyb.jobRef])
  return (
    <Stack spacing={1.25}>
      <Alert severity={t.severity}>
        <Typography sx={{ fontWeight: 800 }}>{t.title}</Typography>
        <Typography variant="body2">{t.text}</Typography>
      </Alert>
      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
        <Chip size="small" label={PROVIDER[kyb.provider]} variant="outlined" />
        {kyb.simulated && <Chip size="small" color="info" label="Simulated: not a real registry check" />}
        {kyb.nameMatch === true && <Chip size="small" color="success" label="Name matches" />}
        {kyb.nameMatch === false && <Chip size="small" color="warning" label={companyName ? `Name differs from "${companyName}"` : 'Name differs'} />}
      </Stack>
      <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'max-content 1fr' }, columnGap: 2, rowGap: { xs: 0, sm: 0.5 } }}>
        {rows.map(([k, v]) => (
          <Box key={k} sx={{ display: 'contents' }}>
            <Typography component="dt" variant="body2" color="text.secondary" sx={{ mt: { xs: 0.75, sm: 0 } }}>{k}</Typography>
            <Typography component="dd" variant="body2" sx={{ m: 0, fontWeight: 600, overflowWrap: 'anywhere' }}>{v}</Typography>
          </Box>
        ))}
      </Box>
    </Stack>
  )
}

const STATUS: Record<BizApplication['status'], { label: string; color: 'warning' | 'success' | 'error' }> = {
  pending_review: { label: 'Pending review', color: 'warning' },
  approved: { label: 'Approved', color: 'success' },
  rejected: { label: 'Rejected', color: 'error' },
}

export function BizStatusChip({ status, size = 'small' }: { status: BizApplication['status']; size?: 'small' | 'medium' }) {
  const s = STATUS[status]
  return <Chip size={size} color={s.color} label={s.label} sx={{ fontWeight: 800 }} />
}

/** The business details of an application as a definition list (admin review and the applicant's own view). */
export function BizDetails({ app }: { app: BizApplication }) {
  const rows: [string, string][] = [
    ['Company', app.companyName],
    ['Registration no.', `${app.registrationNumber} (${app.registrationType})`],
    ...(app.kraPin ? ([['KRA PIN', app.kraPin]] as [string, string][]) : []),
    ['Contact', [app.contact.name, app.contact.phone, app.contact.email].filter(Boolean).join(' · ')],
    ['Issuer wallet', app.issuerWallet],
    ['Applied', when(app.createdAt)],
  ]
  if (app.updatedAt !== app.createdAt) rows.push(['Updated', when(app.updatedAt)])
  return (
    <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'max-content 1fr' }, columnGap: 2, rowGap: { xs: 0, sm: 0.5 } }}>
      {rows.map(([k, v]) => (
        <Box key={k} sx={{ display: 'contents' }}>
          <Typography component="dt" variant="body2" color="text.secondary" sx={{ mt: { xs: 0.75, sm: 0 } }}>{k}</Typography>
          <Typography component="dd" variant="body2" sx={{ m: 0, fontWeight: 600, overflowWrap: 'anywhere', fontFamily: k === 'Issuer wallet' ? 'monospace' : undefined }}>{v}</Typography>
        </Box>
      ))}
    </Box>
  )
}
