# 0003: Operator limited to in-group stake re-delegation

## Status

Accepted (2026-12-10)

## Context

For Vigil to move stake away from retiring, saturated, or underperforming pools
automatically, an operator must be able to submit delegation transactions
without asking the owner to sign each time. Giving that operator broad
authority over the stake credential would let a compromised operator drain
rewards, hijack governance voting, or delegate to an attacker's pool. The
on-chain script must restrict what the operator can sign down to the smallest
action needed for pool management.

## Decision

The `account` validator (`on-chain/validators/account.ak`) allows the operator
only on the `publish` path, and only when the certificate is
`DelegateCredential` with `DelegateBlockProduction`, Settings is not paused,
the transaction is authorised by `config.operator`, and the target `stake_pool`
is listed under the account's `group` in `config.groups`. The operator cannot
register, register-and-delegate, deregister, delegate votes (`DelegateVote` or
`DelegateBoth`), withdraw rewards, spend from the script, or delegate outside
the account's assigned group.

## Consequences

- **Buys:** A compromised operator key cannot steal ADA or rewards, alter vote
  delegation, deregister accounts, act while paused, or delegate to an unlisted
  pool.
- **Costs:** Owners must register the account, set initial delegation and vote
  delegation (`open`), and withdraw rewards themselves; operators cannot act on
  accounts before they are opened or while paused.
- **Rules out:** Operator-initiated reward claiming, governance voting, or
  delegation to pools outside the account's configured group. A live operator
  can still pick the worst-performing pool within the allowed group until the
  admin removes it or the owner overrides or closes the account.

## Alternatives considered

- **Allow operator to publish any delegation certificate (including vote or
  registration):** Rejected because governance voting and registration/exit
  deposits belong exclusively to the owner.
- **Allow operator to pick any registered pool without a group list:** Rejected
  because a compromised operator could redirect all managed stake to a rogue
  zero-reward pool.
