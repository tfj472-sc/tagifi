import { useState } from 'react'
import { Box, LinearProgress, Typography } from '@mui/material'
import { alpha } from '@mui/material/styles'
import type { SxProps, Theme } from '@mui/material/styles'
import { photoUrl } from '../lib/photo'
import { markPhotoKnown, usePhotoBusy, usePhotoVersion } from '../lib/photoState'
import { CategoryIcon } from './CategoryIcon'

interface Props {
  item: string
  category: string
  name?: string
  /** CSS aspect-ratio, default 4:3 */
  ratio?: string
  /** Above the fold (item page): load right away instead of lazily. */
  eager?: boolean
  /** Icon size of the placeholder. */
  iconSize?: number
  sx?: SxProps<Theme>
}

/** The item's photo (4:3, cover), with a category-icon placeholder while loading, when there is none or on error. */
export function ItemPhoto({ item, category, name, ratio = '4 / 3', eager, iconSize = 56, sx }: Props) {
  const version = usePhotoVersion(item)
  const busy = usePhotoBusy(item)
  const src = photoUrl(item, version)
  // remember which URL failed, so a new version (after an upload) is tried again
  const [failed, setFailed] = useState<string | null>(null)
  const [loaded, setLoaded] = useState<string | null>(null)
  const broken = failed === src
  const shown = loaded === src && !broken

  return (
    <Box
      sx={[
        (t) => ({
          position: 'relative',
          aspectRatio: ratio,
          width: '100%',
          overflow: 'hidden',
          backgroundImage: `linear-gradient(135deg, ${alpha(t.palette.primary.main, 0.16)} 0%, ${alpha(t.palette.secondary.main, 0.14)} 100%)`,
        }),
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      {!shown && (
        <Box
          role={broken ? 'img' : undefined}
          aria-label={broken ? `No photo of ${name ?? 'this item'} yet` : undefined}
          sx={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', color: 'text.secondary' }}
        >
          <CategoryIcon category={category} sx={{ fontSize: iconSize, opacity: 0.55 }} />
        </Box>
      )}
      {!broken && (
        <Box
          component="img"
          key={src}
          src={src}
          alt={name ? `Photo of ${name}` : ''}
          loading={eager ? 'eager' : 'lazy'}
          decoding="async"
          onLoad={() => {
            setLoaded(src)
            markPhotoKnown(item, true)
          }}
          onError={() => {
            setFailed(src)
            markPhotoKnown(item, false)
          }}
          sx={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', display: 'block', opacity: shown ? 1 : 0, transition: 'opacity 200ms ease' }}
        />
      )}
      {busy && (
        <Box sx={(t) => ({ position: 'absolute', left: 0, right: 0, bottom: 0, px: 1.5, py: 1, bgcolor: alpha(t.palette.background.paper, 0.82), backdropFilter: 'blur(8px)' })}>
          <Typography variant="caption" sx={{ fontWeight: 700 }} aria-live="polite">{busy}</Typography>
          <LinearProgress sx={{ mt: 0.5, borderRadius: 2 }} />
        </Box>
      )}
    </Box>
  )
}
