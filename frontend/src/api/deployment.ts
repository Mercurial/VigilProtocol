import type { SettingsDeployment } from 'vigil-off-chain'
import rawDeployment from '../deployment.json'
import type { Network } from './types'

export interface VigilDeployment extends SettingsDeployment {
  network: Network
  treasury: string
  feeBps: number
}

const ZERO_TX = '0'.repeat(64)
const ZERO_HASH = '0'.repeat(56)

export function isDeploymentConfigured(d: VigilDeployment): boolean {
  return (
    typeof d.seedUtxo?.txHash === 'string' &&
    d.seedUtxo.txHash !== ZERO_TX &&
    typeof d.authKeyHash === 'string' &&
    d.authKeyHash !== ZERO_HASH &&
    typeof d.treasury === 'string' &&
    d.treasury.trim() !== ''
  )
}

export function networkIdFor(network: Network): 0 | 1 {
  return network === 'mainnet' ? 1 : 0
}

export const defaultDeployment: VigilDeployment = rawDeployment as VigilDeployment
