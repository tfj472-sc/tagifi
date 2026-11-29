import type { ReactNode } from 'react'
import { Box, Typography } from '@mui/material'
import type { SxProps, Theme } from '@mui/material'
import { RADIUS, tokens } from '../../providers/theme'

export interface ItemHeroProps {
  /** The picture: <ItemPhoto ... />, a 3D viewer, an <img>. Shown in a rounded frame with a hairline. */
  media: ReactNode
  /** Right column (desktop) / after the media (phones): status, price, the pay card. */
  children?: ReactNode
  /** Under the media on desktop, after the content on phones: seller, issuer, small facts. */
  aside?: ReactNode
  /** A small line or pill above the title ("Genuine", a category). */
  eyebrow?: ReactNode
  /** The big title (rendered as the page's h1). */
  title?: ReactNode
  /** A muted line under the title. */
  subtitle?: ReactNode
  /** Something over the media frame's bottom-right corner (a Photo / 3D switch, a "Change photo" button). */
  mediaOverlay?: ReactNode
  /**
   * CSS aspect-ratio of the media frame, e.g. '1 / 1'. Default: none, the media sizes itself (ItemPhoto has its own
   * ratio prop; pass ratio="1 / 1" to it for a square cover).
   */
  mediaRatio?: string
  sx?: SxProps<Theme>
}

/**
 * The item page's top: on desktop (md and up) two columns, the rounded media left (with `aside` under it) and the
 * title, status and pay card right; on phones one column: media, title and content, then aside.
 *   <ItemHero media={<ItemPhoto item={a} category={c} eager ratio="1 / 1" />} eyebrow={<TrustBadge ... />}
 *             title={name} subtitle={category} aside={<SellerCard />}>
 *     <PayCard />
 *   </ItemHero>
 * Layout only: no data, no state.
 */
export function ItemHero({ media, children, aside, eyebrow, title, subtitle, mediaOverlay, mediaRatio, sx }: ItemHeroProps) {
  return (
    <Box
      sx={[
        {
          display: 'grid',
          columnGap: { md: 5 },
          rowGap: { xs: 2.5, md: 3 },
          alignItems: 'start',
          gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 5fr) minmax(0, 7fr)' },
          gridTemplateAreas: { xs: '"media" "content" "aside"', md: '"media content" "aside content"' },
          gridTemplateRows: { md: 'auto 1fr' },
        },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      <Box sx={{ gridArea: 'media', position: 'relative', minWidth: 0 }}>
        <Box
          sx={(t) => ({
            position: 'relative',
            overflow: 'hidden',
            borderRadius: `${RADIUS.media}px`,
            border: `1px solid ${tokens(t.palette.mode).border}`,
            bgcolor: tokens(t.palette.mode).fill,
            boxShadow: t.palette.mode === 'dark' ? '0 18px 48px -18px rgba(0, 0, 0, 0.7)' : '0 18px 40px -20px rgba(30, 16, 60, 0.35)',
            // a fixed ratio: the media child fills the frame; otherwise it sizes itself (ItemPhoto's own ratio)
            ...(mediaRatio && {
              aspectRatio: mediaRatio,
              '& > *': { width: '100%', height: '100%' },
              '& > img, & > video, & > canvas': { display: 'block', objectFit: 'cover' },
            }),
          })}
        >
          {media}
        </Box>
        {mediaOverlay && <Box sx={{ position: 'absolute', right: 12, bottom: 12, display: 'flex', gap: 1 }}>{mediaOverlay}</Box>}
      </Box>

      <Box sx={{ gridArea: 'content', minWidth: 0 }}>
        {eyebrow && <Box sx={{ mb: 1.25, display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>{eyebrow}</Box>}
        {title && (
          <Typography
            component="h1"
            variant="h3"
            sx={{ fontSize: { xs: '2rem', sm: '2.4rem', md: '2.75rem' }, overflowWrap: 'anywhere', mb: subtitle ? 0.75 : 2.5 }}
          >
            {title}
          </Typography>
        )}
        {subtitle && (
          <Typography variant="body1" color="text.secondary" sx={{ mb: 2.5 }}>
            {subtitle}
          </Typography>
        )}
        {children}
      </Box>

      {aside && <Box sx={{ gridArea: 'aside', minWidth: 0 }}>{aside}</Box>}
    </Box>
  )
}
