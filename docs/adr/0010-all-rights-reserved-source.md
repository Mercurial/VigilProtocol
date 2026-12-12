# 0010: Public source with all rights reserved

## Status

Accepted (2026-12-10)

## Context

Vigil is developed in a public GitHub repository so anyone can read the
specification, validator, off-chain code and tests. Making the source readable
does not require granting an open-source licence to copy, deploy or
commercialise the protocol before licensing is decided. The project also builds
on open-source components (`cardano-init`, `ContractsLibrary`, Aiken stdlib,
MeshJS, Yaci DevKit) whose own licences must stay clear and intact.

## Decision

The repository is public under an all-rights-reserved notice in `LICENSE`
(`LicenseRef-All-Rights-Reserved` in `on-chain/aiken.toml`,
`SEE LICENSE IN ../LICENSE` in `off-chain/package.json`). Anyone may read the
code and build and run it locally to review or evaluate it. No licence to copy,
modify, distribute or deploy the original work is granted without prior written
permission. Third-party dependencies keep their own licences.

## Consequences

The contract, specification and tests are fully open to inspection, while the
original protocol code stays under copyright control.

Outside contributors and deployers cannot fork, modify or deploy the code
without written permission, and the repository is not open source until a
different licence is chosen.

## Alternatives considered

- A permissive open-source licence (MIT or Apache-2.0). Rejected for now, so
  the original code is not open to unrestricted forks or deployments before
  licensing terms are decided.
- A private repository. Rejected: users and developers need to read and check
  the validator and specification directly.
