import { useEffect, useMemo, useState } from 'react'
import { Alert, Box, Button, Checkbox, FormControlLabel, Stack, TextField, Typography } from '@mui/material'
import { useRunner } from '../hooks/useRunner'
import { useActions } from '../hooks/useActions'
import { useHealth } from '../hooks/useHealth'
import { AuditSigner } from './AuditSigner'
import { VerdictCard } from './VerdictCard'
import { TxLink } from './AddrLink'
import { b64ToBytes, buildAttestationMessage, bytesToHex, hexToBytes } from '../lib/attestation'
import { preparePhoto } from '../lib/image'
import type { PreparedPhoto } from '../lib/image'
import { sha256Text } from '../lib/sha256'
import { auditStoreKey, lsGetJson, lsSet, specStoreKey, verifyStoreKey } from '../lib/store'
import { ROLE_NAMES } from '../lib/model'
import type { CampaignView, ClaimView } from '../lib/model'
import { fetchSpecText, verifyPhoto } from '../lib/verifier'
import type { SignedVerdict, Spec, VerifyResponse } from '../lib/verifier'

const ROLE_INDEX = { modelA: 0, modelB: 1, auditor: 2 } as const

/** Re-derive the 150-byte message locally and compare with what the verifier signed. */
function messageMatches(v: SignedVerdict, c: CampaignView, claim: ClaimView, photoHex: string): boolean {
  try {
    const mine = buildAttestationMessage({
      campaign: c.address.toBytes(),
      claim: claim.address.toBytes(),
      photoHash: hexToBytes(photoHex),
      code: claim.code,
      captureSlot: claim.captureSlot,
      rivalShareBps: v.rivalShareBps,
      pass: v.pass,
      specHash: c.specHash,
    })
    const theirs = b64ToBytes(v.message)
    return mine.length === theirs.length && mine.every((b, i) => b === theirs[i])
  } catch {
    return false
  }
}

function useSpec(c: CampaignView, pasted: string): { spec: Spec | null; source: 'saved' | 'pasted' | 'verifier' | null } {
  const hex = bytesToHex(c.specHash)
  const [fetched, setFetched] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void fetchSpecText(hex).then((t) => live && setFetched(t))
    return () => {
      live = false
    }
  }, [hex])
  return useMemo(() => {
    const check = (text: string | null): Spec | null => {
      if (!text) return null
      try {
        if (bytesToHex(sha256Text(text)) !== hex) return null
        const j = JSON.parse(text) as Spec
        return { minRivalShareBps: j.minRivalShareBps, incumbentBrands: j.incumbentBrands }
      } catch {
        return null
      }
    }
    let saved: string | null = null
    try {
      saved = localStorage.getItem(specStoreKey(hex))
    } catch {
      /* ignore */
    }
    const a = check(saved)
    if (a) return { spec: a, source: 'saved' as const }
    const f = check(fetched) // fetched from the verifier registry, but only trusted if sha256 matches the chain
    if (f) return { spec: f, source: 'verifier' as const }
    const b = check(pasted.trim())
    return b ? { spec: b, source: 'pasted' as const } : { spec: null, source: null }
  }, [hex, pasted, fetched])
}

/** Photo -> verifier -> optional auditor signature -> one-tx submit. Remount (key) per capture. */
export function VerifyPanel({ campaign, claim }: { campaign: CampaignView; claim: ClaimView }) {
  const actions = useActions()
  const { busy, run } = useRunner()
  const [photo, setPhoto] = useState<PreparedPhoto | null>(null)
  const [pastedSpec, setPastedSpec] = useState('')
  const [result, setResult] = useState<VerifyResponse | null>(null)
  const [auditor, setAuditor] = useState<SignedVerdict | null>(null)
  const [pastedAudit, setPastedAudit] = useState('')
  const [skip, setSkip] = useState<Record<string, boolean>>({})
  const [txSig, setTxSig] = useState<string | null>(null)
  const { spec, source } = useSpec(campaign, pastedSpec)
  const { health } = useHealth()

  const saved = lsGetJson<{ photoHash: string; verdict: SignedVerdict }>(auditStoreKey(claim.address.toBase58()))
  const savedAudit = result && saved && saved.photoHash === result.photoHash && !auditor ? saved.verdict : null

  const onFile = (f: File | undefined) => {
    if (!f) return
    void run('prep', async () => {
      setResult(null)
      setAuditor(null)
      setPhoto(await preparePhoto(f))
    })
  }

  const verify = () =>
    run('verify', async () => {
      if (!photo || !spec) return
      const r = await verifyPhoto({
        campaign: campaign.address.toBase58(),
        claim: claim.address.toBase58(),
        code: claim.code,
        captureSlot: claim.captureSlot,
        specHash: bytesToHex(campaign.specHash),
        spec,
        photoBase64: photo.base64,
        mimeType: photo.mimeType,
      })
      setResult(r)
      setAuditor(null)
      setSkip({})
      lsSet(verifyStoreKey(claim.address.toBase58()), JSON.stringify(r))
    })

  const importAudit = () => {
    try {
      const j = JSON.parse(pastedAudit) as { verdict?: SignedVerdict } & Partial<SignedVerdict>
      const v = (j.verdict ?? j) as SignedVerdict
      if (!v.pubkey || !v.message || !v.signature) throw new Error('missing fields')
      setAuditor(v)
    } catch {
      void run('imp', async () => {
        throw new Error('That is not a valid auditor signature JSON')
      })
    }
  }

  const verdicts: SignedVerdict[] = result ? [...result.verdicts, ...(auditor ? [auditor] : savedAudit ? [savedAudit] : [])] : []
  const chosen = verdicts.filter((v) => !skip[v.role])
  const distinct = new Set(chosen.map((v) => v.pubkey)).size
  const passing = chosen.filter((v) => v.pass).length
  const willFail = chosen.length > 0 && passing < campaign.threshold
  const aiPass = result ? result.verdicts.filter((v) => v.pass).length : 0
  const aiAvg = result && result.verdicts.length ? Math.round(result.verdicts.reduce((s, v) => s + v.rivalShareBps, 0) / result.verdicts.length) : 2500

  const submit = () =>
    run('submit', async () => {
      if (!result) return
      setTxSig(await actions.submitAttestations(campaign, claim, result.photoHash, chosen))
    }, 'Attestations submitted. The result is on-chain.')

  return (
    <Stack spacing={2}>
      <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
        2. Take a photo of the cooler
      </Typography>
      <Typography variant="body2" color="text.secondary">
        Show the whole cooler, every deck, and the card with the code in the same shot.
      </Typography>

      {health?.mode === 'mock' && (
        <Alert severity="warning">MOCK verdicts: the verifier is in mock mode, so the photo is not analysed. Demo only.</Alert>
      )}
      {!spec && (
        <Alert severity="info" sx={{ '& .MuiAlert-message': { width: '100%' } }}>
          <Typography variant="body2" sx={{ mb: 1 }}>
            This browser does not have the campaign spec. Paste the spec JSON from the brand (its hash must match the campaign).
          </Typography>
          <TextField size="small" fullWidth multiline minRows={2} value={pastedSpec} onChange={(e) => setPastedSpec(e.target.value)} slotProps={{ htmlInput: { style: { fontFamily: 'monospace', fontSize: 12 } } }} />
          {pastedSpec && <Typography variant="caption" color="error">Spec does not match the on-chain hash yet.</Typography>}
        </Alert>
      )}
      {spec && source !== 'pasted' && (
        <Typography variant="caption" color="text.secondary">
          Incumbent brands: {spec.incumbentBrands.join(', ')} · min rival share {spec.minRivalShareBps / 100}%
        </Typography>
      )}

      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 1 }}>
        <Button variant="outlined" component="label" disabled={!!busy}>
          {photo ? 'Retake / choose another photo' : 'Take or choose photo'}
          <input hidden type="file" accept="image/*" capture="environment" onChange={(e) => onFile(e.target.files?.[0])} />
        </Button>
        <Button variant="contained" disabled={!photo || !spec || !!busy} onClick={() => void verify()}>
          {busy === 'verify' ? 'Checking with AI…' : 'Send to verifier'}
        </Button>
      </Stack>
      {photo && <Box component="img" src={photo.previewUrl} alt="Cooler preview" sx={{ maxWidth: '100%', maxHeight: 320, borderRadius: 2, alignSelf: 'flex-start' }} />}

      {result && (
        <Stack spacing={1.5}>
          <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
            3. Verdicts
          </Typography>
          {verdicts.map((v) => (
            <Stack key={v.role} spacing={0.5}>
              <VerdictCard v={v} expectedCode={claim.code} />
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                <FormControlLabel
                  control={<Checkbox size="small" checked={!skip[v.role]} onChange={(e) => setSkip((s) => ({ ...s, [v.role]: !e.target.checked }))} />}
                  label="Include in submission"
                />
                {!messageMatches(v, campaign, claim, result.photoHash) && <Typography variant="caption" color="error">Message differs from the one this app derives. The chain will likely reject it (BadAttestation).</Typography>}
                {campaign.verifiers[ROLE_INDEX[v.role]].toBase58() !== v.pubkey && <Typography variant="caption" color="error">Key is not this campaign's {ROLE_NAMES[ROLE_INDEX[v.role]]} verifier (UnknownVerifier).</Typography>}
              </Stack>
            </Stack>
          ))}

          {!auditor && (
            <Stack spacing={1} sx={{ p: 1.5, border: 1, borderColor: 'divider', borderRadius: 2 }}>
              <Typography variant="subtitle2">Optional: add the human auditor's signature</Typography>
              <Typography variant="caption" color="text.secondary">
                Needed when the AI models disagree or fewer than {campaign.threshold} sign. {aiPass}/{result.verdicts.length} models passed.
              </Typography>
              <AuditSigner campaign={campaign} claim={claim} photoHashHex={result.photoHash} defaultPass={aiPass > 0} defaultBps={aiAvg} onSigned={setAuditor} />
              <TextField size="small" multiline minRows={2} label="Or paste a signature JSON from the Auditor tab" value={pastedAudit} onChange={(e) => setPastedAudit(e.target.value)} />
              {pastedAudit && (
                <Button size="small" sx={{ alignSelf: 'flex-start' }} onClick={importAudit}>
                  Use pasted signature
                </Button>
              )}
            </Stack>
          )}

          <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
            4. Submit to the blockchain
          </Typography>
          <Typography variant="body2" color={distinct >= campaign.threshold ? 'text.secondary' : 'warning.main'}>
            {distinct} distinct signature{distinct === 1 ? '' : 's'} selected, {campaign.threshold} needed. {passing} of them pass (need {campaign.threshold} passing for a PASS).
          </Typography>
          {willFail && (
            <Alert severity="warning">
              Fewer than {campaign.threshold} passing signatures: submitting now records a FAIL on-chain and uses up this photo. Retake the photo, or add the auditor's signature first.
            </Alert>
          )}
          <Button variant="contained" color={willFail ? 'error' : 'secondary'} disabled={!!busy || distinct === 0} onClick={() => void submit()} sx={{ alignSelf: 'flex-start' }}>
            {busy === 'submit' ? 'Submitting…' : willFail ? 'Submit anyway (records a FAIL)' : 'Submit attestations'}
          </Button>
          {txSig && <TxLink signature={txSig} />}
        </Stack>
      )}
    </Stack>
  )
}
