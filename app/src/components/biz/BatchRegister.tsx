import { useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Alert, Autocomplete, Box, Button, Card, CardContent, Chip, LinearProgress, Link, Stack, TextField, Typography } from '@mui/material'
import CheckCircleIcon from '@mui/icons-material/CheckCircle'
import ErrorIcon from '@mui/icons-material/Error'
import NfcIcon from '@mui/icons-material/Nfc'
import PauseIcon from '@mui/icons-material/Pause'
import PlayArrowIcon from '@mui/icons-material/PlayArrow'
import RadioButtonUncheckedIcon from '@mui/icons-material/RadioButtonUnchecked'
import SkipNextIcon from '@mui/icons-material/SkipNext'
import UploadFileIcon from '@mui/icons-material/UploadFile'
import { PublicKey } from '@solana/web3.js'
import { errorNotice } from '../errorNotice'
import { TapDialog } from '../TapDialog'
import { useActions } from '../../hooks/useActions'
import { useNotify } from '../../hooks/useNotify'
import { itemHref, scan3dHref } from '../../hooks/useRoute'
import { explorerTxUrl } from '../../lib/explorer'
import { BATCH_MAX, parseBatch } from './batch'
import type { BatchRow } from './batch'
import { CATEGORIES } from './categories'
import { CATEGORY_MAX, utf8Len } from './registration'

type QStatus = 'ready' | 'done' | 'error' | 'skipped'
interface QRow extends BatchRow {
  status: QStatus
  /** Why it failed or was skipped (errorNotice: a missing profile also links to the profile form). */
  error?: ReactNode
  item?: string
  sig?: string
}

const EXAMPLE = `serial, name, category
356938035643809, Tecno Spark 20, phone
356938035643810, Tecno Spark 20, phone
SN-88213, HP EliteBook 840, laptop`

/**
 * Register many chips in one session: paste (or load a CSV of) serials and product names, check the list, then a
 * guided queue asks for each chip's tap in turn and registers it to the business wallet, one transaction per chip.
 * A failed chip pauses the queue (retry or skip); closing the tap dialog pauses it too.
 */
export function BatchRegister({ wallet, knownSerials }: { wallet: string; knownSerials: ReadonlySet<string> }) {
  const act = useActions()
  const notify = useNotify()
  const [text, setText] = useState('')
  const [defaultCategory, setDefaultCategory] = useState('phone')
  const [queue, setQueue] = useState<QRow[] | null>(null)
  const [running, setRunning] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const advancing = useRef(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const parsed = useMemo(() => parseBatch(text, defaultCategory.trim(), knownSerials), [text, defaultCategory, knownSerials])
  const okRows = parsed.rows.filter((r) => !r.problems.length)
  const badRows = parsed.rows.filter((r) => r.problems.length)
  const catErr = utf8Len(defaultCategory.trim()) > CATEGORY_MAX

  const loadFile = async (input: HTMLInputElement) => {
    const f = input.files?.[0]
    input.value = ''
    if (!f) return
    if (f.size > 256 * 1024) return notify('That file is too large for a chip list (at most 256 KB).', 'error')
    setText(await f.text())
  }

  const start = () => {
    setQueue(parsed.rows.map((r) => ({ ...r, status: r.problems.length ? 'skipped' : 'ready', error: r.problems.join('; ') || undefined })))
    setAttempt((a) => a + 1)
    setRunning(true)
  }

  if (!queue)
    return (
      <Card>
        <CardContent>
          <Stack spacing={2}>
            <Box>
              <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 800 }}>Register a batch</Typography>
              <Typography variant="body2" color="text.secondary">
                One line per chip: serial, product name and (optional) category. Paste from a spreadsheet or load a CSV file. Up to {BATCH_MAX} chips; each
                one is registered to your business wallet as stock.
              </Typography>
            </Box>
            <TextField
              label="Chips to register"
              multiline
              minRows={5}
              maxRows={14}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={EXAMPLE}
              slotProps={{ htmlInput: { spellCheck: false, style: { fontFamily: 'monospace', fontSize: 14 } } }}
            />
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ alignItems: { sm: 'flex-start' } }}>
              <Button variant="outlined" startIcon={<UploadFileIcon />} onClick={() => fileRef.current?.click()}>Load CSV file</Button>
              <Button onClick={() => setText(EXAMPLE)}>Use example</Button>
              <Autocomplete
                freeSolo
                options={CATEGORIES}
                value={defaultCategory}
                onInputChange={(_, v) => setDefaultCategory(v)}
                sx={{ minWidth: { sm: 220 }, flexGrow: { sm: 1 } }}
                renderInput={(p) => <TextField {...p} size="small" label="Category when a line has none" error={catErr} helperText={catErr ? `At most ${CATEGORY_MAX} characters` : ' '} />}
              />
            </Stack>
            <input ref={fileRef} type="file" accept=".csv,.tsv,.txt,text/csv,text/plain" hidden onChange={(e) => void loadFile(e.currentTarget)} />

            {parsed.rows.length > 0 && (
              <Box>
                <Typography variant="body2" sx={{ fontWeight: 700, mb: 1 }}>
                  {okRows.length} chip{okRows.length === 1 ? '' : 's'} ready{badRows.length ? `, ${badRows.length} with problems (skipped)` : ''}
                  {parsed.skipped ? `, ${parsed.skipped} over the limit of ${BATCH_MAX}` : ''}
                </Typography>
                <RowList rows={parsed.rows.map((r) => ({ ...r, status: r.problems.length ? 'skipped' : 'ready', error: r.problems.join('; ') || undefined }))} />
              </Box>
            )}

            <Alert severity="info">
              Have the chips and items next to you. The queue asks you to tap each chip in turn, and your wallet asks you to approve each registration.
            </Alert>
            <Button variant="contained" size="large" startIcon={<PlayArrowIcon />} disabled={!okRows.length || catErr} onClick={start}>
              Start registering {okRows.length || ''} chip{okRows.length === 1 ? '' : 's'}
            </Button>
          </Stack>
        </CardContent>
      </Card>
    )

  const next = queue.findIndex((r) => r.status === 'ready')
  const total = queue.filter((r) => r.status !== 'skipped').length
  const done = queue.filter((r) => r.status === 'done').length
  const errors = queue.filter((r) => r.status === 'error').length
  const finished = next === -1
  const row = next >= 0 ? queue[next] : null
  const position = row ? queue.slice(0, next + 1).filter((r) => r.status !== 'skipped').length : 0

  const patch = (i: number, p: Partial<QRow>) => setQueue((q) => (q ? q.map((r, j) => (j === i ? { ...r, ...p } : r)) : q))
  const retry = (i: number) => {
    patch(i, { status: 'ready', error: undefined })
    setAttempt((a) => a + 1)
    setRunning(true)
  }

  return (
    <Card>
      <CardContent>
        <Stack spacing={2}>
          <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
            <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 800, mr: 'auto' }}>
              {finished ? 'Batch finished' : running ? `Chip ${position} of ${total}` : 'Batch paused'}
            </Typography>
            <Chip size="small" color="success" label={`${done} registered`} />
            {errors > 0 && <Chip size="small" color="error" label={`${errors} failed`} />}
          </Stack>
          <LinearProgress variant="determinate" value={total ? (done / total) * 100 : 0} sx={{ height: 8, borderRadius: 4 }} aria-label="Batch progress" />

          {row && !running && (
            <Alert severity="info" action={<Button color="inherit" startIcon={<PlayArrowIcon />} onClick={() => { setAttempt((a) => a + 1); setRunning(true) }}>Resume</Button>}>
              Next: {row.name}{row.serial ? ` (${row.serial})` : ''}
            </Alert>
          )}
          {finished && (
            <Alert severity={errors ? 'warning' : 'success'}>
              {done} of {total} chip{total === 1 ? '' : 's'} registered.{errors ? ' Retry the failed ones below, or start a new batch.' : ''}
            </Alert>
          )}

          <RowList rows={queue} current={running ? next : -1} onRetry={retry} onSkip={(i) => patch(i, { status: 'skipped', error: 'Skipped' })} />

          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
            {row && running && (
              <Button variant="outlined" startIcon={<PauseIcon />} onClick={() => setRunning(false)}>Pause</Button>
            )}
            {row && (
              <Button startIcon={<SkipNextIcon />} onClick={() => patch(next, { status: 'skipped', error: 'Skipped' })}>Skip this chip</Button>
            )}
            <Button
              onClick={() => {
                setRunning(false)
                setQueue(null)
                if (finished && !errors) setText('')
              }}
            >
              {finished ? 'New batch' : 'Stop and edit the list'}
            </Button>
          </Stack>
        </Stack>
      </CardContent>

      {row && (
        <TapDialog
          key={`${next}-${attempt}`}
          open={running}
          title={`Chip ${position} of ${total}: ${row.name}`}
          hint={`Tap the chip on "${row.name}"${row.serial ? ` (serial ${row.serial})` : ''}. It is registered to your business wallet right away.`}
          action="Register"
          actor={wallet}
          fees="register"
          onClose={() => {
            if (advancing.current) advancing.current = false
            else setRunning(false)
          }}
          onTap={async (t) => {
            if (t.exists) throw new Error('This chip is already registered. Tap the next, unregistered chip.')
            advancing.current = true
            try {
              const sig = await act.registerItem({ tap: t, name: row.name, category: row.category, serial: row.serial, owner: new PublicKey(wallet) })
              patch(next, { status: 'done', sig, item: t.item, error: undefined })
            } catch (e) {
              console.error(e)
              patch(next, { status: 'error', error: errorNotice(e) })
              setRunning(false)
            }
          }}
        />
      )}
    </Card>
  )
}

const ICON: Record<QStatus, typeof CheckCircleIcon> = { ready: RadioButtonUncheckedIcon, done: CheckCircleIcon, error: ErrorIcon, skipped: SkipNextIcon }
const COLOR: Record<QStatus, 'disabled' | 'success' | 'error' | 'warning'> = { ready: 'disabled', done: 'success', error: 'error', skipped: 'warning' }

function RowList({ rows, current = -1, onRetry, onSkip }: { rows: QRow[]; current?: number; onRetry?: (i: number) => void; onSkip?: (i: number) => void }) {
  return (
    <Box component="ol" sx={{ listStyle: 'none', p: 0, m: 0, maxHeight: 420, overflowY: 'auto', borderRadius: 2, border: 1, borderColor: 'divider' }}>
      {rows.map((r, i) => {
        const Icon = ICON[r.status]
        return (
          <Box
            component="li"
            key={`${r.line}-${i}`}
            aria-current={i === current ? 'step' : undefined}
            sx={{ display: 'flex', gap: 1.25, alignItems: 'flex-start', px: 1.5, py: 1, borderTop: i ? 1 : 0, borderColor: 'divider', bgcolor: i === current ? 'action.selected' : undefined }}
          >
            {i === current ? <NfcIcon color="primary" fontSize="small" sx={{ mt: 0.25 }} /> : <Icon color={COLOR[r.status]} fontSize="small" sx={{ mt: 0.25 }} />}
            <Box sx={{ minWidth: 0, flex: 1 }}>
              <Typography variant="body2" sx={{ fontWeight: 700, overflowWrap: 'anywhere' }}>
                {r.item ? <Link href={itemHref(r.item)} underline="hover">{r.name || '(no name)'}</Link> : r.name || '(no name)'}
              </Typography>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', overflowWrap: 'anywhere' }}>
                Line {r.line} · {r.category}{r.serial ? ` · ${r.serial}` : ' · no serial'}
                {r.sig && (
                  <>
                    {' · '}
                    <Link href={explorerTxUrl(r.sig)} target="_blank" rel="noreferrer">transaction</Link>
                  </>
                )}
                {r.item && r.status === 'done' && (
                  <>
                    {' · '}
                    <Link href={scan3dHref(r.item)}>3D scan</Link>
                  </>
                )}
              </Typography>
              {r.error && r.status !== 'done' && (
                <Typography variant="caption" sx={{ display: 'block', color: r.status === 'error' ? 'error.main' : 'warning.main', overflowWrap: 'anywhere' }}>{r.error}</Typography>
              )}
            </Box>
            {r.status === 'error' && onRetry && (
              <Stack direction="row" spacing={0.5}>
                <Button size="small" onClick={() => onRetry(i)}>Retry</Button>
                {onSkip && <Button size="small" color="inherit" onClick={() => onSkip(i)}>Skip</Button>}
              </Stack>
            )}
          </Box>
        )
      })}
    </Box>
  )
}
