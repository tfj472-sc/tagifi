import { useRef, useState } from 'react'
import { Alert, Autocomplete, Box, Button, Card, CardContent, Chip, CircularProgress, FormControlLabel, IconButton, Link, Radio, RadioGroup, Stack, TextField, Typography } from '@mui/material'
import AddAPhotoIcon from '@mui/icons-material/AddAPhoto'
import CheckCircleIcon from '@mui/icons-material/CheckCircle'
import CloseIcon from '@mui/icons-material/Close'
import NfcIcon from '@mui/icons-material/Nfc'
import { useWallet } from '@solana/wallet-adapter-react'
import { PublicKey } from '@solana/web3.js'
import { TxLink } from '../AddrLink'
import { errorNotice, errorSeverity } from '../errorNotice'
import { ChipSecurity } from '../StatusBits'
import { TapDialog } from '../TapDialog'
import { useActions } from '../../hooks/useActions'
import { useNotify } from '../../hooks/useNotify'
import { itemHref, scan3dHref } from '../../hooks/useRoute'
import type { TapResult } from '../../lib/api'
import { preparePhoto, uploadPhoto } from '../../lib/photo'
import type { PreparedPhoto } from '../../lib/photo'
import { setPhotoVersion } from '../../lib/photoState'
import { parseKey } from '../../lib/pubkey'
import { isFreshTap } from '../../lib/tapPolicy'
import { serialHashHex } from './batch'
import { bizError } from './problems'
import { CATEGORIES } from './categories'
import { CATEGORY_MAX, ITEM_NAME_MAX, utf8Len } from './registration'

interface Held {
  tap: TapResult
  /** The wallet the tap was made for (register_item checks actor = initial owner). */
  actor: string
}

interface Done {
  item: string
  name: string
  sig: string
  photo: 'saved' | 'failed' | 'none'
}

/**
 * Register one chip: tap it (NFC, a virtual chip, or a pasted chip URL), fill in the product, its owner (the business
 * by default: stock to sell later) and a photo, then register_item. The tap is made for the owner; if the owner
 * changes, or the tap gets old, Register asks for a fresh tap and registers at once.
 */
export function RegisterOneChip({ wallet, knownSerials }: { wallet: string; knownSerials: ReadonlySet<string> }) {
  const act = useActions()
  const { publicKey, signMessage } = useWallet()
  const notify = useNotify()
  const [held, setHeld] = useState<Held | null>(null)
  const [dialog, setDialog] = useState<'first' | 'confirm' | null>(null)
  const [ownerMode, setOwnerMode] = useState<'me' | 'other'>('me')
  const [otherOwner, setOtherOwner] = useState('')
  const [name, setName] = useState('')
  const [category, setCategory] = useState('phone')
  const [serial, setSerial] = useState('')
  const [photo, setPhoto] = useState<PreparedPhoto | null>(null)
  const [photoBusy, setPhotoBusy] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [done, setDone] = useState<Done | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const owner = ownerMode === 'me' ? wallet : parseKey(otherOwner.trim())?.toBase58() ?? null
  const nameErr = !name.trim() ? null : utf8Len(name.trim()) > ITEM_NAME_MAX ? `At most ${ITEM_NAME_MAX} characters` : null
  const catErr = utf8Len(category.trim()) > CATEGORY_MAX ? `At most ${CATEGORY_MAX} characters` : !category.trim() ? 'Pick or type a category' : null
  const dupSerial = serial.trim() !== '' && knownSerials.has(serialHashHex(serial))
  const formOk = !!name.trim() && !nameErr && !catErr && !!owner
  const tapFor = held && held.actor !== owner ? 'owner' : null

  const pickPhoto = async (input: HTMLInputElement) => {
    const f = input.files?.[0]
    input.value = ''
    if (!f) return
    setPhotoBusy(true)
    try {
      setPhoto(await preparePhoto(f))
    } catch (e) {
      notify(bizError(e), 'error')
    } finally {
      setPhotoBusy(false)
    }
  }

  const register = async (t: TapResult) => {
    if (!owner) return
    setBusy('Approve the registration in your wallet…')
    try {
      const sig = await act.registerItem({ tap: t, name: name.trim(), category: category.trim(), serial, owner: new PublicKey(owner) })
      let photoState: Done['photo'] = 'none'
      if (photo) {
        setBusy('Sign the photo upload in your wallet…')
        try {
          if (!publicKey || !signMessage) throw new Error('This wallet cannot sign messages, so it cannot add photos.')
          const r = await uploadPhoto(t.item, photo, { publicKey, signMessage })
          setPhotoVersion(t.item, r.sha256)
          photoState = 'saved'
        } catch (e) {
          photoState = 'failed'
          notify(`Chip registered, but the photo was not saved: ${bizError(e)} Add it from Inventory.`, 'warning')
        }
      }
      setDone({ item: t.item, name: name.trim(), sig, photo: photoState })
      setHeld(null)
      setName('')
      setSerial('')
      setPhoto(null)
    } catch (e) {
      console.error(e)
      setHeld(null) // the tap may be spent; the next Register asks for a fresh one
      notify(errorNotice(e), errorSeverity(e))
    } finally {
      setBusy(null)
    }
  }

  const onRegister = () => {
    if (held && held.actor === owner && isFreshTap(held.tap)) void register(held.tap)
    else setDialog('confirm')
  }

  if (done)
    return (
      <Card>
        <CardContent>
          <Stack spacing={1.5} sx={{ alignItems: 'flex-start' }}>
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
              <CheckCircleIcon color="success" />
              <Typography variant="h6" component="p" sx={{ fontWeight: 800 }}>Registered: {done.name}</Typography>
            </Stack>
            <Typography color="text.secondary">
              The chip is now on-chain. Anyone who taps it sees it as genuine. {done.photo === 'saved' && 'Its photo is saved.'}
            </Typography>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignSelf: 'stretch' }}>
              <Button variant="contained" startIcon={<NfcIcon />} onClick={() => setDone(null)}>Register another chip</Button>
              <Button variant="outlined" href={itemHref(done.item)}>Open item page</Button>
              <Button variant="outlined" href={scan3dHref(done.item)}>Add a 3D scan</Button>
            </Stack>
            <TxLink signature={done.sig} />
          </Stack>
        </CardContent>
      </Card>
    )

  return (
    <Card>
      <CardContent>
        <Stack spacing={2}>
          <Box>
            <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 800 }}>1. Tap the new chip</Typography>
            <Typography variant="body2" color="text.secondary">Hold your phone to the chip on the item, use a virtual chip, or paste a chip link.</Typography>
          </Box>
          {held ? (
            <Alert
              severity={held.tap.exists ? 'error' : 'success'}
              icon={<NfcIcon />}
              action={<IconButton aria-label="Forget this tap" color="inherit" size="small" onClick={() => setHeld(null)}><CloseIcon fontSize="small" /></IconButton>}
            >
              {held.tap.exists ? (
                <>
                  This chip is already registered. <Link href={itemHref(held.tap.item)} color="inherit" sx={{ fontWeight: 700 }}>Open its item</Link> or tap a new chip.
                </>
              ) : (
                <>
                  Chip {held.tap.chipHash.slice(0, 8)} · tap #{held.tap.counter} ready.
                </>
              )}
              <Box sx={{ mt: 0.75 }}><ChipSecurity secure={held.tap.secure} virtual={held.tap.virtual} /></Box>
            </Alert>
          ) : (
            <Button variant="outlined" size="large" startIcon={<NfcIcon />} disabled={!owner || !!busy} onClick={() => setDialog('first')} sx={{ alignSelf: { sm: 'flex-start' } }}>
              Tap chip
            </Button>
          )}

          <Box>
            <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 800 }}>2. Product details</Typography>
          </Box>
          <TextField label="Product name" required value={name} onChange={(e) => setName(e.target.value)} error={!!nameErr} helperText={nameErr ?? `${utf8Len(name.trim())}/${ITEM_NAME_MAX}`} placeholder="e.g. Tecno Spark 20" slotProps={{ htmlInput: { maxLength: 60 } }} />
          <Autocomplete
            freeSolo
            options={CATEGORIES}
            value={category}
            onInputChange={(_, v) => setCategory(v)}
            renderInput={(p) => <TextField {...p} label="Category" error={!!catErr} helperText={catErr ?? ' '} />}
          />
          <TextField
            label="Serial / IMEI (optional)"
            value={serial}
            onChange={(e) => setSerial(e.target.value)}
            helperText={dupSerial ? 'You already registered an item with this serial.' : 'Stored only as a hash, so it can be matched but not read.'}
            slotProps={{ formHelperText: { sx: dupSerial ? { color: 'warning.main', fontWeight: 700 } : undefined } }}
          />

          <Box>
            <Typography variant="body2" sx={{ fontWeight: 700, mb: 0.5 }}>Photo (optional)</Typography>
            <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
              {photo ? (
                <Box sx={{ position: 'relative', width: 96, aspectRatio: '4 / 3', borderRadius: 2, overflow: 'hidden', flexShrink: 0, border: 1, borderColor: 'divider' }}>
                  <Box component="img" src={photo.dataUrl} alt="Chosen photo" sx={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                </Box>
              ) : null}
              <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
                <Button variant="outlined" startIcon={photoBusy ? <CircularProgress size={16} color="inherit" /> : <AddAPhotoIcon />} disabled={photoBusy || !!busy} onClick={() => fileRef.current?.click()}>
                  {photo ? 'Change photo' : 'Add photo'}
                </Button>
                {photo && <Button onClick={() => setPhoto(null)} disabled={!!busy}>Remove</Button>}
              </Stack>
            </Stack>
            <Typography variant="caption" color="text.secondary">Resized to 800 px and stripped of location data. Uploaded after the chip is registered.</Typography>
            <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => void pickPhoto(e.currentTarget)} />
          </Box>

          <Box>
            <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 800 }}>3. Owner</Typography>
            <RadioGroup value={ownerMode} onChange={(e) => setOwnerMode(e.target.value as 'me' | 'other')}>
              <FormControlLabel value="me" control={<Radio />} label="This business (in stock, to sell later)" />
              <FormControlLabel value="other" control={<Radio />} label="A customer who already bought it (their wallet)" />
            </RadioGroup>
            {ownerMode === 'other' && (
              <TextField fullWidth size="small" label="Owner wallet address" value={otherOwner} onChange={(e) => setOtherOwner(e.target.value)} error={!!otherOwner.trim() && !owner} helperText={otherOwner.trim() && !owner ? 'Not a Solana address' : ' '} slotProps={{ htmlInput: { spellCheck: false, style: { fontFamily: 'monospace' } } }} />
            )}
          </Box>

          {tapFor && <Alert severity="info">The tap was made for another owner. Register will ask you to tap the chip once more.</Alert>}
          <Button variant="contained" size="large" disabled={!formOk || !!busy || !!held?.tap.exists} onClick={onRegister} startIcon={busy ? <CircularProgress size={18} color="inherit" /> : <NfcIcon />}>
            {busy ?? (held && !tapFor ? 'Register chip' : 'Tap chip & register')}
          </Button>
          {!held && <Chip size="small" variant="outlined" label="Your wallet asks you to approve the registration" sx={{ alignSelf: 'flex-start', maxWidth: '100%' }} />}
        </Stack>
      </CardContent>

      <TapDialog
        open={dialog !== null}
        title={dialog === 'confirm' ? 'Tap the chip to register it' : 'Tap the new chip'}
        hint={dialog === 'confirm' ? `Tap the chip on "${name.trim() || 'the item'}" now. It is registered as soon as the tap is verified.` : 'Tap the new chip, or use a virtual chip below. Nothing is registered yet.'}
        action="Register"
        actor={owner ?? undefined}
        fees="register"
        onClose={() => setDialog(null)}
        onTap={async (t) => {
          if (dialog === 'confirm') {
            if (t.exists) throw new Error('This chip is already registered. Tap a new, unregistered chip.')
            setDialog(null)
            await register(t)
          } else if (owner) setHeld({ tap: t, actor: owner })
        }}
      />
    </Card>
  )
}
