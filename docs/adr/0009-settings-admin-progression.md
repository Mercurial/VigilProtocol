# 0009: Single team key for Settings first, then multisig and DAO

## Status

Accepted (2026-12-10)

## Context

Someone has to administer the Settings UTxO: keep the curated pool groups up to
date, rotate the operator and set the pause flag during an incident. Building
multisig or DAO governance before the core protocol is deployed and tested adds
complexity and slows work down. Users also need a plain statement of who
controls Settings today and how much harm that key could do.

## Decision

Today a single team payment key administers Settings: launch sets both
`proposeAuth` and `applyAuth` to the deploying wallet's payment key hash
(`authKeyHash`). Control is planned to move to a multisig and then to a DAO.

That key can propose and apply changes to `operator`, `paused` and `groups`,
after the configured `applyDelay` and proposal validity window, or close
Settings.

It cannot spend or move any user's ADA, withdraw or redirect anyone's rewards,
raise `fee_bps` or change `treasury` on an existing account, or stop an owner
from withdrawing, re-delegating or closing their account.

## Consequences

Setup is simple and fast while the protocol is brought up, and the chain
strictly limits what the admin key can affect.

The key is a single point of failure for Settings updates. A thief who holds it
can, after the delay, redirect all future staking rewards until owners leave;
the spec describes this worst case in
[If a key is stolen](../../spec/vigil.md#if-a-key-is-stolen).

`proposeAuth` and `applyAuth` are fixed parameters of ContractsLibrary's
`settings_typed` validator, and every account is tied to the Settings instance
it reads. So moving from a key to a multisig or DAO means deploying a new
Settings instance, and every owner opening a new account at a new address,
unless a script credential is used from launch. Mainnet therefore requires a
multisig or script admin and an `applyDelay` of at least one epoch
(`432,000,000` ms).

Settings governance is not decentralised in this version.

## Alternatives considered

- DAO governance from day one. Rejected: it adds governance contracts, token
  mechanics and audit scope before the staking protocol is proven.
- Settings fixed inside every account. Rejected: pools retire and operator keys
  must be rotatable.
