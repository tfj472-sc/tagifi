import { useState } from 'react'
import { Alert, Box, Button, Card, CardContent, Link, Stack, Step, StepContent, StepLabel, Stepper, TextField, Typography } from '@mui/material'
import StorefrontIcon from '@mui/icons-material/Storefront'
import type { BizApplication } from '../../../shared/api-contract'
import { useActions } from '../../hooks/useActions'
import { useHealth } from '../../hooks/useHealth'
import { hrefTo } from '../../hooks/useRoute'
import { useRunner } from '../../hooks/useRunner'
import { apiAccountMe, apiBizStatus } from '../../lib/api'
import { shorten } from '../../lib/explorer'
import type { IssuerView } from '../../lib/model'
import { BizApplyForm } from './BizApplyForm'
import { ProblemAlert, Spinner } from './BizUi'
import { BizDetails, BizStatusChip, KybResult } from './KybResult'
import { apiProblem } from './problems'
import { ISSUER_NAME_MAX, clipBytes, utf8Len } from './registration'
import { useRemote } from './useRemote'

/**
 * Before the dashboard: the business applies (registry check), creates its on-chain Issuer account, and waits for the
 * admin, who approves both the application and the Issuer account. Shown while the connected wallet is not an approved
 * issuer.
 */
export function BizOnboarding({ wallet, issuer }: { wallet: string; issuer: IssuerView | undefined }) {
  const health = useHealth()
  const status = useRemote(`biz:${wallet}`, apiBizStatus, 20_000)
  const me = useRemote(`me:${wallet}`, apiAccountMe)
  const [editing, setEditing] = useState(false)
  const app = status.data

  const problem = status.error ? apiProblem(status.error, 'business onboarding') : null

  return (
    <Stack spacing={2}>
      <Box>
        <Typography variant="h4" component="h1" sx={{ fontWeight: 900, fontSize: { xs: 28, sm: 34 } }}>TagiFi for business</Typography>
        <Typography color="text.secondary">
          Shops, makers and importers put a TagiFi chip on every item they sell. Buyers tap it to see it is genuine, and the sale
          moves ownership on-chain. Get verified once, then register your chips here.
        </Typography>
      </Box>

      {status.loading && <Spinner label="Loading your application…" />}

      {problem && (
        <Stack spacing={1}>
          <ProblemAlert error={status.error} feature="business onboarding" onRetry={status.reload} />
          {problem.kind !== 'error' && <OnChainOnly issuer={issuer} />}
        </Stack>
      )}

      {!status.loading && !problem && (app === null || editing) && (
        <Card>
          <CardContent>
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 1 }}>
              <StorefrontIcon color="primary" />
              <Typography variant="h6" component="h2" sx={{ fontWeight: 800 }}>{app ? 'Update your application' : 'Apply as a business'}</Typography>
            </Stack>
            <Typography color="text.secondary" sx={{ mb: 2 }}>
              We check the registration number with the business registry. An admin then reviews the result and approves your issuer account.
            </Typography>
            <BizApplyForm
              wallet={wallet}
              account={me.data?.account}
              previous={app}
              kybMode={health?.mode.kyb}
              onCancel={app ? () => setEditing(false) : undefined}
              onDone={() => {
                setEditing(false)
                status.reload()
              }}
            />
          </CardContent>
        </Card>
      )}

      {app && !editing && <ApplicationStatus app={app} wallet={wallet} issuer={issuer} sponsor={!!health?.mode.sponsor} onEdit={() => setEditing(true)} />}
    </Stack>
  )
}

/** Without accounts (no login, or accounts off on the server) the on-chain issuer path still works. */
function OnChainOnly({ issuer }: { issuer: IssuerView | undefined }) {
  if (issuer && !issuer.approved) return <Alert severity="warning">Your issuer account "{issuer.name}" is waiting for the admin's on-chain approval.</Alert>
  return (
    <Typography variant="body2" color="text.secondary">
      Already working with the TagiFi team? You can also register an issuer account directly on the <Link href={hrefTo('issuer')}>Issuer page</Link>; the
      admin approves it there.
    </Typography>
  )
}

function ApplicationStatus({ app, wallet, issuer, sponsor, onEdit }: { app: BizApplication; wallet: string; issuer: IssuerView | undefined; sponsor: boolean; onEdit: () => void }) {
  const otherWallet = app.issuerWallet !== wallet
  // 0 applied, 1 registry checked, 2 issuer account on chain, 3 approved
  const step = app.status === 'rejected' ? 1 : !issuer ? 2 : !issuer.approved || app.status !== 'approved' ? 3 : 4
  return (
    <Card>
      <CardContent>
        <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', mb: 1.5 }}>
          <Typography variant="h6" component="h2" sx={{ fontWeight: 800, mr: 'auto', overflowWrap: 'anywhere' }}>{app.companyName}</Typography>
          <BizStatusChip status={app.status} />
        </Stack>

        {otherWallet && (
          <Alert severity="warning" sx={{ mb: 2 }}>
            This application names the wallet {shorten(app.issuerWallet, 6)}, not the one connected now. Connect that wallet to continue, or update the
            application to use this one.
          </Alert>
        )}

        <Stepper activeStep={step} orientation="vertical" sx={{ mb: 2 }}>
          <Step completed>
            <StepLabel>Application sent</StepLabel>
          </Step>
          <Step completed={app.kyb.status === 'verified'}>
            <StepLabel error={app.kyb.status === 'invalid' || app.kyb.status === 'not_found'}>Business registry check</StepLabel>
            <StepContent>
              <Typography variant="body2" color="text.secondary">See the result below.</Typography>
            </StepContent>
          </Step>
          <Step completed={!!issuer}>
            <StepLabel>Issuer account on Solana</StepLabel>
            <StepContent>{!otherWallet && <CreateIssuer companyName={app.companyName} sponsor={sponsor} />}</StepContent>
          </Step>
          <Step completed={app.status === 'approved' && !!issuer?.approved}>
            <StepLabel>Admin approval</StepLabel>
            <StepContent>
              <Typography variant="body2" color="text.secondary">
                {app.status === 'approved' && issuer && !issuer.approved
                  ? 'Your application is approved. The admin still has to approve your issuer account on-chain.'
                  : 'An admin reviews the registry result and approves your application and your issuer account together. This page updates by itself.'}
              </Typography>
            </StepContent>
          </Step>
        </Stepper>

        {app.status === 'rejected' && (
          <Alert severity="error" sx={{ mb: 2 }}>
            <Typography sx={{ fontWeight: 800 }}>Your application was not approved.</Typography>
            {app.review?.note && <Typography variant="body2">Reviewer's note: {app.review.note}</Typography>}
            <Typography variant="body2">Fix the details and submit again.</Typography>
          </Alert>
        )}
        {app.status === 'approved' && app.review?.note && <Alert severity="success" sx={{ mb: 2 }}>Reviewer's note: {app.review.note}</Alert>}

        <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 800, mb: 1 }}>Registry check</Typography>
        <KybResult kyb={app.kyb} companyName={app.companyName} />

        <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 800, mt: 2.5, mb: 1 }}>Your details</Typography>
        <BizDetails app={app} />

        {app.status !== 'approved' && (
          <Button sx={{ mt: 2 }} variant="outlined" onClick={onEdit}>
            {app.status === 'rejected' ? 'Fix and submit again' : 'Edit application'}
          </Button>
        )}
      </CardContent>
    </Card>
  )
}

/**
 * register_issuer for the connected wallet (anyone may create one; it starts unapproved). A new wallet gets the SOL for
 * it first, by itself (hooks/useSendTx.ts): there is no separate top-up button, which would race that one.
 */
function CreateIssuer({ companyName, sponsor }: { companyName: string; sponsor: boolean }) {
  const act = useActions()
  const { busy, tx } = useRunner()
  const [name, setName] = useState(() => clipBytes(companyName, ISSUER_NAME_MAX))
  const tooLong = utf8Len(name) > ISSUER_NAME_MAX
  return (
    <Stack spacing={1.5} sx={{ pt: 1 }}>
      <Typography variant="body2" color="text.secondary">
        Create your issuer account with this wallet. Buyers see this name on every item you register. It costs a little SOL
        for the account{sponsor ? ', which TagiFi sends a new wallet first' : ''}.
      </Typography>
      <TextField
        size="small"
        label="Issuer name on items"
        value={name}
        onChange={(e) => setName(e.target.value)}
        error={tooLong}
        helperText={tooLong ? `At most ${ISSUER_NAME_MAX} characters` : `${utf8Len(name)}/${ISSUER_NAME_MAX}`}
      />
      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
        <Button
          variant="contained"
          disabled={!!busy || !name.trim() || tooLong}
          onClick={() => void tx('issuer', () => act.registerIssuer(name.trim()), 'Issuer account created.')}
        >
          Create issuer account
        </Button>
      </Stack>
    </Stack>
  )
}
