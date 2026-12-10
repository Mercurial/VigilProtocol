# 0010: Public source with all rights reserved

## Status

Accepted (2026-12-10)

## Context

Vigil is developed in a public GitHub repository so that anyone can read the
specification, on-chain validator, off-chain code, and tests. Making source
readable does not require granting an open-source licence to copy, deploy, or
commercialise the protocol before licensing decisions are finalised. The
repository also builds on open-source third-party components (`cardano-init`,
`ContractsLibrary`, Aiken stdlib, MeshJS, Yaci DevKit) whose own licences must
remain clear and intact.

## Decision

The repository is public under an all-rights-reserved notice in `LICENSE`
(`LicenseRef-All-Rights-Reserved` in `on-chain/aiken.toml`,
`SEE LICENSE IN ../LICENSE` in `off-chain/package.json`). Reading the code and
building and running it locally to review or evaluate it are permitted; no
licence to copy, modify, distribute, or deploy the original work is granted
without prior written permission. Third-party dependencies keep their own
licences.

## Consequences

- **Buys:** Full public inspectability of the smart contract, specification, and
  tests while retaining copyright control over original protocol code.
- **Costs:** External contributors and third-party deployers cannot fork,
  modify, or deploy the code without written permission.
- **Rules out:** Treating the repository as open source or accepting unlicensed
  downstream redistribution until a different licence is explicitly chosen.

## Alternatives considered

- **Permissive open-source licence (MIT / Apache-2.0):** Rejected for now so
  original protocol code is not opened for unrestricted forks or deployments
  before licensing terms are decided.
- **Private repository:** Rejected because users and developers need to read
  and verify the validator and specification directly.
