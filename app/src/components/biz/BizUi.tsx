import type { ReactNode } from 'react'
import { Alert, Box, Button, Card, CardContent, Chip, CircularProgress, Skeleton, Stack, Typography } from '@mui/material'
import { alpha } from '@mui/material/styles'
import type { SvgIconComponent } from '@mui/icons-material'
import { apiProblem } from './problems'

/** One number on the dashboard's overview. */
export function StatTile({ label, value, sub, icon: Icon, tone = 'primary', onClick }: {
  label: string
  value: ReactNode
  sub?: ReactNode
  icon: SvgIconComponent
  tone?: 'primary' | 'secondary' | 'success' | 'warning' | 'error' | 'info'
  onClick?: () => void
}) {
  return (
    <Card
      component={onClick ? 'button' : 'div'}
      onClick={onClick}
      sx={{ textAlign: 'left', width: '100%', cursor: onClick ? 'pointer' : 'default', font: 'inherit', color: 'inherit', p: 0, '&:focus-visible': { outline: 2, outlineColor: 'primary.main' } }}
    >
      <CardContent sx={{ p: { xs: 1.5, sm: 2 }, '&:last-child': { pb: { xs: 1.5, sm: 2 } } }}>
        <Stack direction="row" spacing={1.25} sx={{ alignItems: 'center', mb: 0.5 }}>
          <Box sx={(t) => ({ width: 32, height: 32, borderRadius: 2, display: 'grid', placeItems: 'center', flexShrink: 0, color: t.palette[tone].main, bgcolor: alpha(t.palette[tone].main, 0.14) })}>
            <Icon fontSize="small" />
          </Box>
          <Typography variant="body2" color="text.secondary" sx={{ fontWeight: 700, lineHeight: 1.2 }}>{label}</Typography>
        </Stack>
        <Typography variant="h4" component="p" sx={{ fontWeight: 900, lineHeight: 1.1, fontSize: { xs: 28, sm: 32 } }}>{value}</Typography>
        {sub && <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.25 }}>{sub}</Typography>}
      </CardContent>
    </Card>
  )
}

/** Two columns on phones, four on wider screens. */
export function StatGrid({ children }: { children: ReactNode }) {
  return <Box sx={{ display: 'grid', gap: { xs: 1.25, sm: 2 }, gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', md: 'repeat(4, minmax(0, 1fr))' } }}>{children}</Box>
}

/** A friendly "nothing here yet" panel with an optional next step. */
export function EmptyState({ icon: Icon, title, text, action }: { icon: SvgIconComponent; title: string; text?: ReactNode; action?: ReactNode }) {
  return (
    <Card>
      <CardContent sx={{ textAlign: 'center', py: { xs: 4, sm: 5 } }}>
        <Box sx={(t) => ({ width: 56, height: 56, mx: 'auto', mb: 1.5, borderRadius: '50%', display: 'grid', placeItems: 'center', color: 'primary.main', bgcolor: alpha(t.palette.primary.main, 0.12) })}>
          <Icon />
        </Box>
        <Typography variant="h6" component="p" sx={{ fontWeight: 800 }}>{title}</Typography>
        {text && <Typography color="text.secondary" sx={{ mt: 0.5, maxWidth: 460, mx: 'auto' }}>{text}</Typography>}
        {action && <Box sx={{ mt: 2 }}>{action}</Box>}
      </CardContent>
    </Card>
  )
}

/** Placeholder rows while a list loads. */
export function LoadingRows({ rows = 3, height = 72 }: { rows?: number; height?: number }) {
  return (
    <Stack spacing={1.5} aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} variant="rounded" height={height} sx={{ borderRadius: 3 }} />
      ))}
    </Stack>
  )
}

export function Spinner({ label = 'Loading…' }: { label?: string }) {
  return (
    <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', justifyContent: 'center', py: 4 }} role="status">
      <CircularProgress size={22} />
      <Typography color="text.secondary">{label}</Typography>
    </Stack>
  )
}

/** The error of a failed load, in plain words, with a retry button (not for "log in" or "switched off"). */
export function ProblemAlert({ error, feature, onRetry }: { error: unknown; feature?: string; onRetry?: () => void }) {
  const p = apiProblem(error, feature)
  return (
    <Alert
      severity={p.kind === 'error' ? 'error' : 'info'}
      action={p.kind === 'error' && onRetry ? <Button color="inherit" size="small" onClick={onRetry}>Retry</Button> : undefined}
    >
      {p.text}
    </Alert>
  )
}

/** Section heading inside a tab. */
export function SectionHead({ title, sub, action }: { title: string; sub?: ReactNode; action?: ReactNode }) {
  return (
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { xs: 'stretch', sm: 'flex-end' }, justifyContent: 'space-between' }}>
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="h6" component="h2" sx={{ fontWeight: 800, lineHeight: 1.25 }}>{title}</Typography>
        {sub && <Typography variant="body2" color="text.secondary">{sub}</Typography>}
      </Box>
      {action && <Box sx={{ flexShrink: 0 }}>{action}</Box>}
    </Stack>
  )
}

/** A row of filter chips (wraps on phones); the selected one is filled. */
export function FilterChips<T extends string>({ value, options, onChange, label }: { value: T; options: readonly { id: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap' }} role="group" aria-label={label}>
      {options.map((o) => (
        <Chip
          key={o.id}
          label={o.label}
          clickable
          color={o.id === value ? 'primary' : 'default'}
          variant={o.id === value ? 'filled' : 'outlined'}
          onClick={() => onChange(o.id)}
          aria-pressed={o.id === value}
          sx={{ fontWeight: 700 }}
        />
      ))}
    </Stack>
  )
}
