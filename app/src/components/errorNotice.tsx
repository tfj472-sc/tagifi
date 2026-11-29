import type { ReactNode } from 'react'
import { Link } from '@mui/material'
import { onboardQuery } from '../auth/loginFlow'
import { hrefTo } from '../hooks/useRoute'
import { FeeError, NeedProfileError, friendlyError } from '../lib/errors'

/**
 * friendlyError as toast content. A wallet that needs the free SOL top-up but has no profile yet (NeedProfileError)
 * also gets a link to the profile form, which brings the user back here once it is saved.
 */
export function errorNotice(e: unknown): ReactNode {
  const text = friendlyError(e)
  if (!(e instanceof NeedProfileError)) return text
  return (
    <>
      {text}{' '}
      <Link href={hrefTo('account', onboardQuery(window.location.hash))} color="inherit" sx={{ fontWeight: 700 }}>
        Open my profile
      </Link>
    </>
  )
}

/** A wallet that could not get SOL for a transaction is something to fix (a warning), not a failure of the action. */
export const errorSeverity = (e: unknown): 'warning' | 'error' => (e instanceof FeeError ? 'warning' : 'error')
