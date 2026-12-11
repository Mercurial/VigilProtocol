# 0003: Operator limited to in-group stake re-delegation

## Status

Accepted (2026-12-10)

## Context

To move stake away from retiring, saturated or underperforming pools on its
own, an operator has to submit delegations without asking the owner to sign
each time. Broad authority over the stake credential would let a compromised
operator drain rewards, take over governance voting or delegate to an
attacker's pool. The script must limit the operator to the smallest action pool
management needs.

## Decision

The `account` validator accepts the operator only on the `publish` path, and
only when all of these hold:

- the certificate is `DelegateCredential` with `DelegateBlockProduction`;
- Settings is not paused;
- `config.operator` authorised the transaction;
- the target `stake_pool` is listed under the account's `group` in
  `config.groups`.

The operator cannot register, register-and-delegate, deregister, delegate votes
(`DelegateVote` or `DelegateBoth`), withdraw rewards, spend from the script, or
delegate outside the account's group.

## Consequences

A compromised operator key cannot steal ADA or rewards, change the vote
delegation, deregister accounts, act while paused or delegate to an unlisted
pool.

Owners open the account themselves (registration, first delegation and vote
delegation) and withdraw their own rewards. The operator cannot act on an
account before it is opened or while Settings is paused.

The operator cannot claim rewards, vote, or use pools outside the account's
group. A live operator can still pick the worst-performing pool within the
group until the admin removes that pool or the owner overrides or closes the
account.

## Alternatives considered

- Let the operator publish any delegation certificate, including vote
  delegation and registration. Rejected: voting and the registration and exit
  deposits belong to the owner alone.
- Let the operator pick any registered pool, with no group list. Rejected: a
  compromised operator could send all managed stake to a rogue pool that pays
  nothing.
