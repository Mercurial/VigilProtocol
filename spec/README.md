# Protocol specification

This folder says what Vigil's validators do and why that is safe, in plain
Markdown for people to read. Nothing here is built or run.

Use it to design a change before writing a validator, and to review one: if the
code and the spec disagree, one of them is wrong. A pull request that changes a
validator updates its spec in the same change.

Each document separates what the validators enforce (parameters, rules and
invariants) from what off-chain policy decides, and covers how an owner leaves,
the data the protocol relies on and how it fails. Add new documents next to the
existing one and list them here.

- [vigil.md](vigil.md): the Vigil account validator and the Settings it reads.
