# 0001: One staking script per user as the address stake part

## Status

Accepted (2026-12-10)

## Context

Cardano delegators often pick a stake pool once and stop watching it, so their
stake keeps earning less or nothing when a pool retires, saturates, or stops
making blocks. Delegating stake management to a third party normally forces a
choice between handing over custody of ADA or sharing a stake key. Cardano base
addresses separate the payment credential from the stake credential, which lets
each half have different rules. Vigil needs an operator to move a user's stake
without ever touching their ADA or slowing down normal spending.

## Decision

Each user gets a parameterised Plutus V3 staking script (`account` in
`on-chain/validators/account.ak`) used as the stake part of their base address,
while the payment part remains the user's own key. The script's parameters fix
the owner credential, Settings NFT, pool group, fee rate, and treasury address.
Spending ADA from the base address checks only the owner's payment key and never
runs the script; a `spend` handler exists only so the owner can recover ADA sent
by mistake to the script as a payment address.

## Consequences

- **Buys:** Vigil never holds user ADA, normal wallet spends pay no script fee,
  and each account has its own isolated parameters and reward balance.
- **Costs:** Users must move funds to their Vigil base address to stake them and
  pay the standard 2 ADA stake-registration deposit per account.
- **Rules out:** Pooled liquidity or cross-account stake aggregation inside a
  shared vault contract.

## Alternatives considered

- **Pooled custody contract:** Rejected because holding user ADA in a shared
  script is custodial and creates a much larger attack surface.
- **Delegating the user's own stake key to Vigil:** Rejected because a Cardano
  stake key cannot be restricted to stake re-delegation only; anyone holding it
  could also withdraw rewards, change vote delegation, or deregister.
