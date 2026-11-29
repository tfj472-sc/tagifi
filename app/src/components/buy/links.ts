/**
 * Spread onto a PillButton with an href to open it in a new tab without giving that page a handle on this one:
 *   <PillButton href={url} {...NEW_TAB}>...</PillButton>
 */
export const NEW_TAB = { target: '_blank', rel: 'noopener noreferrer' } as const
