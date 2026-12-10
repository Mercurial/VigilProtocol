// The single place the UI gets its API from. Live is the default; Demo is explicit via `?demo`.
import { liveApi } from './live'
import { mockApi } from './mock'
import { getAppMode } from './mode'
import type { VigilApi } from './types'

export const appMode = getAppMode()
export const api: VigilApi = appMode === 'demo' ? mockApi : liveApi
