import { useContext } from 'react'
import { NotifyContext } from '../providers/NotifyProvider'

export const useNotify = () => useContext(NotifyContext)
