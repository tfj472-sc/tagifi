import { useState } from 'react'
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Checkbox,
  Chip,
  CircularProgress,
  Collapse,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Stack,
  TextField,
  Typography,
} from '@mui/material'
import ExpandMoreIcon from '@mui/icons-material/ExpandMore'
import FactCheckIcon from '@mui/icons-material/FactCheck'
import { useWallet } from '@solana/wallet-adapter-react'
import { PublicKey } from '@solana/web3.js'
import type { BizApplication } from '../../../shared/api-contract'
import { TxLink } from '../AddrLink'
import { useActions } from '../../hooks/useActions'
import { useNotify } from '../../hooks/useNotify'
import { apiBizList, apiBizReview, bizReviewTarget, signAdminProof } from '../../lib/api'
import type { IssuerView } from '../../lib/model'
import { issuerOf } from '../../lib/selectors'
import { EmptyState, FilterChips } from './BizUi'
import { BizDetails, BizStatusChip, KybResult } from './KybResult'
import { apiProblem } from './problems'

type Filter = 'pending_review' | 'approved' | 'rejected' | 'all'
const FILTERS: readonly string[] = ['pending_review', 'approved', 'rejected', 'all'] satisfies Filter[]
const KYB_CHIP: Record<BizApplication['kyb']['status'], { label: string; color: 'success' | 'warning' | 'error' }> = {
  verified: { label: 'Registry: found', color: 'success' },
  not_found: { label: 'Registry: not found', color: 'warning' },
  invalid: { label: 'Registry: invalid', color: 'error' },
  unavailable: { label: 'Registry: unavailable', color: 'warning' },
  error: { label: 'Registry: error', color: 'warning' },
}

/**
 * The admin's review queue (POST /api/biz?op=list, signed by the admin wallet once per load). Approve sends the
 * on-chain approve_issuer from the admin wallet first, then records the review; reject records it with a note and can
 * revoke the on-chain approval.
 */
export function AdminReviewQueue({ issuers, apps, onApps, initialFilter }: { issuers: IssuerView[]; apps: BizApplication[] | null; onApps: (a: BizApplication[]) => void; initialFilter?: string | null }) {
  const { publicKey, signMessage } = useWallet()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>(FILTERS.includes(initialFilter as Filter) ? (initialFilter as Filter) : 'pending_review')

  const load = async () => {
    setError(null)
    if (!publicKey) return
    if (!signMessage) return setError('This wallet cannot sign messages, so it cannot open the review queue.')
    setBusy(true)
    try {
      onApps(await apiBizList(await signAdminProof(signMessage, publicKey.toBase58(), 'biz-list')))
    } catch (e) {
      setError(apiProblem(e, 'the review queue').text)
    } finally {
      setBusy(false)
    }
  }

  const counts = (s: Filter) => (apps ?? []).filter((a) => s === 'all' || a.status === s).length
  const shown = (apps ?? []).filter((a) => filter === 'all' || a.status === filter).sort((a, b) => b.updatedAt - a.updatedAt)

  return (
    <Stack spacing={2}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { sm: 'center' }, justifyContent: 'space-between' }}>
        <Box>
          <Typography variant="h6" component="h2" sx={{ fontWeight: 800 }}>Business applications</Typography>
          <Typography variant="body2" color="text.secondary">Loading asks the admin wallet to sign a one-time request.</Typography>
        </Box>
        <Button variant={apps ? 'outlined' : 'contained'} onClick={() => void load()} disabled={busy} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : <FactCheckIcon />}>
          {apps ? 'Refresh' : 'Load applications'}
        </Button>
      </Stack>
      {error && <Alert severity="error">{error}</Alert>}
      {apps && (
        <FilterChips
          label="Filter applications"
          value={filter}
          onChange={setFilter}
          options={[
            { id: 'pending_review', label: `Pending (${counts('pending_review')})` },
            { id: 'approved', label: `Approved (${counts('approved')})` },
            { id: 'rejected', label: `Rejected (${counts('rejected')})` },
            { id: 'all', label: `All (${counts('all')})` },
          ]}
        />
      )}
      {apps && !shown.length && (
        <EmptyState icon={FactCheckIcon} title={filter === 'pending_review' ? 'Nothing to review' : 'No applications here'} text={filter === 'pending_review' ? 'New business applications appear here after their registry check.' : undefined} />
      )}
      {shown.map((a) => (
        <ReviewCard
          key={a.id}
          app={a}
          issuer={issuerOf(issuers, a.issuerWallet)}
          onChanged={(next) => onApps((apps ?? []).map((x) => (x.id === next.id ? next : x)))}
        />
      ))}
    </Stack>
  )
}

function OnChainChip({ issuer }: { issuer: IssuerView | undefined }) {
  if (!issuer) return <Chip size="small" variant="outlined" label="No issuer account yet" />
  return issuer.approved ? <Chip size="small" color="success" variant="outlined" label="Approved on-chain" /> : <Chip size="small" color="warning" variant="outlined" label="On-chain: not approved" />
}

function ReviewCard({ app, issuer, onChanged }: { app: BizApplication; issuer: IssuerView | undefined; onChanged: (a: BizApplication) => void }) {
  const [open, setOpen] = useState(app.status === 'pending_review')
  const [decision, setDecision] = useState<'approve' | 'reject' | null>(null)
  const k = KYB_CHIP[app.kyb.status]
  const needsChain = app.status === 'approved' && !!issuer && !issuer.approved
  return (
    <Card>
      <CardContent>
        <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
          <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 800, mr: 'auto', overflowWrap: 'anywhere' }}>{app.companyName}</Typography>
          <BizStatusChip status={app.status} />
        </Stack>
        <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap', mt: 0.75 }}>
          <Chip size="small" color={k.color} label={k.label} />
          {app.kyb.simulated && <Chip size="small" color="info" variant="outlined" label="simulated" />}
          <OnChainChip issuer={issuer} />
          {issuer && issuer.name !== app.companyName && <Chip size="small" variant="outlined" label={`On-chain name: ${issuer.name}`} sx={{ maxWidth: '100%' }} />}
        </Stack>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75 }}>
          {app.registrationNumber} · {app.contact.name} · {app.contact.phone}
        </Typography>
        {app.review && (
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
            {app.review.decision === 'approve' ? 'Approved' : 'Rejected'} {new Date(app.review.at).toLocaleString()}
            {app.review.note ? `: "${app.review.note}"` : ''}
          </Typography>
        )}

        <Button size="small" sx={{ mt: 1, ml: -1 }} onClick={() => setOpen((o) => !o)} aria-expanded={open} endIcon={<ExpandMoreIcon sx={{ transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 150ms' }} />}>
          {open ? 'Hide details' : 'Details and registry result'}
        </Button>
        <Collapse in={open}>
          <Stack spacing={2} sx={{ pt: 1 }}>
            <BizDetails app={app} />
            <KybResult kyb={app.kyb} companyName={app.companyName} />
          </Stack>
        </Collapse>

        {!issuer && app.status !== 'rejected' && (
          <Alert severity="info" sx={{ mt: 1.5 }}>
            The business has not created its on-chain issuer account yet (it does this from its business page). On-chain approval is possible once it exists.
          </Alert>
        )}
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ mt: 1.5 }}>
          {(app.status === 'pending_review' || needsChain || (app.status === 'rejected' && !!issuer)) && (
            <Button variant="contained" color="success" disabled={!issuer} onClick={() => setDecision('approve')}>
              {needsChain ? 'Approve on-chain' : 'Approve'}
            </Button>
          )}
          {app.status !== 'rejected' && (
            <Button variant="outlined" color="error" onClick={() => setDecision('reject')}>Reject</Button>
          )}
        </Stack>
      </CardContent>
      {decision && <ReviewDialog app={app} issuer={issuer} decision={decision} onClose={() => setDecision(null)} onChanged={onChanged} />}
    </Card>
  )
}

function ReviewDialog({ app, issuer, decision, onClose, onChanged }: { app: BizApplication; issuer: IssuerView | undefined; decision: 'approve' | 'reject'; onClose: () => void; onChanged: (a: BizApplication) => void }) {
  const { publicKey, signMessage } = useWallet()
  const act = useActions()
  const notify = useNotify()
  const [note, setNote] = useState('')
  const [revoke, setRevoke] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sig, setSig] = useState<string | null>(null)
  const approve = decision === 'approve'
  const chainStep = approve ? !!issuer && !issuer.approved : !!issuer?.approved && revoke
  const reviewStep = approve ? app.status !== 'approved' : true

  const go = async () => {
    setError(null)
    if (!publicKey) return
    try {
      if (chainStep && issuer && !sig) {
        setBusy(approve ? 'Approve the issuer in your wallet…' : 'Revoke the issuer in your wallet…')
        const s = await act.approveIssuer(new PublicKey(app.issuerWallet), approve)
        setSig(s)
      }
      let next = app
      if (reviewStep) {
        if (!signMessage) throw new Error('This wallet cannot sign messages, so the review cannot be recorded.')
        setBusy('Sign the review in your wallet…')
        // the signature names the version on screen: a re-application in between is refused (BIZ_CHANGED), not approved
        const admin = await signAdminProof(signMessage, publicKey.toBase58(), 'biz-review', bizReviewTarget(app.id, decision, app.updatedAt))
        const r = await apiBizReview({ admin, id: app.id, decision, updatedAt: app.updatedAt, note: note.trim() || undefined })
        if (r) next = r
      }
      onChanged(next)
      notify(approve ? `${app.companyName} approved.` : `${app.companyName} rejected.`, 'success')
      onClose()
    } catch (e) {
      console.error(e)
      setError(apiProblem(e, 'the review').text)
    } finally {
      setBusy(null)
    }
  }

  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="xs">
      <DialogTitle>{approve ? `Approve ${app.companyName}` : `Reject ${app.companyName}`}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 0.5 }}>
          {approve ? (
            <Typography variant="body2">
              {chainStep && 'Your wallet sends approve_issuer for '}
              {chainStep && <Box component="span" sx={{ fontFamily: 'monospace' }}>{app.issuerWallet.slice(0, 6)}…</Box>}
              {chainStep && reviewStep && ', then signs the review. '}
              {!chainStep && reviewStep && 'The issuer is already approved on-chain; your wallet signs the review. '}
              {chainStep && !reviewStep && '. The application is already approved. '}
              Items this issuer registers then show as GENUINE.
            </Typography>
          ) : (
            <Typography variant="body2">The business sees your note and can fix its details and apply again.</Typography>
          )}
          {app.kyb.status !== 'verified' && approve && (
            <Alert severity="warning">The registry did not confirm this business ({KYB_CHIP[app.kyb.status].label.toLowerCase()}). Approve only if you checked it another way.</Alert>
          )}
          {reviewStep && (
            <TextField label={approve ? 'Note (optional)' : 'Reason for the business'} multiline minRows={2} value={note} onChange={(e) => setNote(e.target.value)} slotProps={{ htmlInput: { maxLength: 300 } }} />
          )}
          {!approve && issuer?.approved && (
            <FormControlLabel control={<Checkbox checked={revoke} onChange={(e) => setRevoke(e.target.checked)} />} label="Also revoke its on-chain approval (its items show ISSUER NOT APPROVED)" />
          )}
          {sig && <Alert severity="success">On-chain step done. <TxLink signature={sig} /></Alert>}
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={!!busy}>Cancel</Button>
        <Button variant="contained" color={approve ? 'success' : 'error'} onClick={() => void go()} disabled={!!busy} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}>
          {busy ?? (approve ? 'Approve' : 'Reject')}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
