/**
 * TagiFi design primitives: the frosted-glass, event-page look (see providers/theme.ts).
 * Presentational only: no data fetching, no app state.
 */
export { BackdropProvider, SetBackdrop } from './Backdrop'
export { useBackdrop, useItemBackdrop } from './useBackdrop'
export type { BackdropTone, BackdropRequest } from './useBackdrop'
export { NetBackground } from './NetBackground'
export { GlassCard } from './GlassCard'
export type { GlassCardProps, GlassPadding, GlassTone } from './GlassCard'
export { IconTile, MetaList, MetaRow } from './MetaRow'
export type { IconTileProps, MetaRowProps } from './MetaRow'
export { PillButton } from './PillButton'
export type { PillButtonProps, PillEmphasis } from './PillButton'
export { SectionHeader } from './SectionHeader'
export type { SectionHeaderProps } from './SectionHeader'
export { ItemHero } from './ItemHero'
export type { ItemHeroProps } from './ItemHero'
