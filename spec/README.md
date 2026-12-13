# Protocol specification

Read the [Vigil specification](vigil.pdf). Part I is an overview of the
protocol. Part II is the reference for validator rules, operator policy,
account recovery and failure cases.

Use the specification to design and review changes. If the code and the spec
disagree, one of them is wrong. A pull request that changes a validator updates
the [Typst source](vigil.typ) and rebuilds the PDF in the same change.

From the repository root, with Typst 0.15.1:

```sh
typst compile --font-path spec/assets spec/vigil.typ spec/vigil.pdf
```

The fonts and their [license](assets/OFL.txt) are in `spec/assets/`.
