// The single place the UI gets its API from.
import { liveApi } from './live'
import type { VigilApi } from './types'

export const api: VigilApi = liveApi
