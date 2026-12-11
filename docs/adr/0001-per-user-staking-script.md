# 0001: One staking script per user as the address stake part

## Status

Accepted (2026-12-10)

## Context

Many Cardano delegators pick a pool once and stop watching it. When the pool
retires, saturates or stops making blocks, their stake earns less or nothing.
Handing stake management to someone else usually means giving up custody of
the ADA or sharing a stake key.

A Cardano base address has separate payment and stake credentials, and each can
follow different rules. Vigil needs an operator who can move a user's stake
without ever touching their ADA or slowing down normal spending.

## Decision

Each user gets their own parameterised Plutus V3 staking script, `account`, as
the stake part of their base address. The payment part stays the user's own
key. The script's parameters fix the owner, the Settings NFT, the pool group,
the fee rate and the treasury address.

Spending ADA from the base address checks only the owner's payment key and
never runs the script. The script has a `spend` handler only so the owner can
recover ADA sent to the script as a payment address by mistake.

## Consequences

Vigil never holds user ADA, normal wallet spends pay no script fee, and each
account has its own parameters and reward balance.

Users have to move funds to their Vigil address to stake them, and each account
pays the standard 2 ADA stake-registration deposit.

There is no pooled liquidity and no way to combine stake across accounts in a
shared vault contract.

## Alternatives considered

- A pooled custody contract. Rejected: holding user ADA in a shared script is
  custodial and has a much larger attack surface.
- Delegating the user's own stake key to Vigil. Rejected: a Cardano stake key
  cannot be limited to re-delegation. Whoever holds it can also withdraw
  rewards, change the vote delegation or deregister.
