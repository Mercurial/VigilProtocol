// Build from the repository root with Typst 0.15.1:
// typst compile --font-path spec/assets spec/vigil.typ spec/vigil.pdf

#set document(
  title: "Vigil: technical specification",
  author: "Clark Alesna",
  date: datetime(year: 2026, month: 12, day: 13),
)

#let night = rgb("0a0d13")
#let paper = rgb("f5f7fb")
#let blue = rgb("558fff")
#let ink = rgb("18212e")
#let slate = rgb("505e71")
#let hair = 0.45pt + rgb("bdc8d9")
#let sky = rgb("edf4ff")
// Static Geist and Geist Mono from vercel/geist-font d07fbc10040381664adb11ca590ba9402ee1914c.
// The fonts and their SIL Open Font License are in assets/.
#let mono = "Geist Mono"
#let edition = [13 December 2026]
#let network = [Cardano preprod testnet · unaudited]
#let num(x) = if x < 10 { "0" + str(x) } else { str(x) }

#set text(font: "Geist", size: 11pt, fill: ink, tracking: -0.012em, lang: "en")
#set par(leading: 0.6em, spacing: 0.88em)
#show strong: set text(weight: 600)
// Typst scales raw text to 0.8 em before this rule is applied.
#show raw: it => text(font: mono, size: 1.08em, tracking: -0.023em, it.text)

// The two circles share a 22-unit view box.
#let brand(size, color) = box({
  set text(size: size, fill: color, weight: 600, tracking: -0.048em)
  box(width: 1em, height: 1em, baseline: 0.13em, {
    place(center + horizon, circle(radius: 9em / 22, stroke: 2em / 22 + color))
    place(center + horizon, circle(radius: 3.5em / 22, fill: blue))
  })
  h(0.28em)
  [Vigil]
})

#set heading(numbering: "1.1")
#show heading.where(level: 1): it => block(above: 5.5mm, below: 5mm, {
  text(font: mono, size: 16pt, weight: 400, fill: blue,
    num(counter(heading).at(it.location()).first()))
  h(4mm)
  text(size: 26pt, weight: 500, tracking: -0.042em, it.body)
})
#show heading.where(level: 2): it => block(above: 4mm, below: 2mm, {
  text(size: 13.5pt, weight: 600, tracking: -0.025em, it.body)
})
#show emph: it => text(weight: 500, it.body)
#set list(marker: text(blue)[•], body-indent: 0.55em, spacing: 0.7em)

#let cover(body) = {
  set page(paper: "a4", margin: (x: 22mm, y: 19mm), fill: night)
  set text(fill: paper, size: 11pt)
  set par(leading: 0.64em, spacing: 1.04em)
  grid(columns: (1fr, auto), align: horizon,
    brand(27pt, paper),
    align(right, text(9.5pt, fill: rgb("adb7c8"))[#edition \ #network]))
  v(1fr)
  block({
    set text(size: 64pt, weight: 500, tracking: -0.054em)
    set par(leading: 0.29em)
    [Technical \ #text(blue)[specification]]
  })
  v(2mm)
  text(size: 16.8pt, tracking: -0.027em)[A stake optimizer and load balancer for Cardano]
  v(1fr)
  line(length: 100%, stroke: 0.65pt + rgb("303947"))
  v(2mm)
  body
}
#let guarantees(..items) = {
  for (i, item) in items.pos().enumerate() {
    block(width: 100%, above: 4.1mm, below: 4.1mm, stroke: (left: 1pt + blue),
      inset: (left: 3.2mm, y: 0.7mm),
      grid(columns: (7mm, 1fr), text(font: mono, fill: blue, str(i + 1)), item))
  }
}

#let running = context {
  set text(size: 10pt)
  set par(leading: 5pt, spacing: 0pt)
  let sections = query(heading.where(level: 1)).filter(h => h.location().page() == here().page())
  brand(13pt, night)
  h(1fr)
  text(size: 9pt, fill: slate, sections.map(h => h.body).join([ #h(1mm) / #h(1mm) ]))
  v(2.1mm)
  line(length: 100%, stroke: hair)
}
#let folio = context {
  set text(size: 9pt, fill: slate)
  [Vigil · Technical specification #h(1fr)#text(font: mono, fill: ink)[#num(here().page())]]
}
#let sheet(size, body, leading: 0.54em, spacing: 0.8em) = {
  set page(
    paper: "a4", margin: (x: 22mm, top: 30mm, bottom: 24mm),
    header: running, header-ascent: 7mm,
    footer: folio, footer-descent: 9mm,
  )
  set text(size: size)
  set par(leading: leading, spacing: spacing)
  body
}
#let rules(widths, ..cells, size: 9.8pt, pad: 2mm, leading: 0.48em, header: true) = {
  set text(size: size)
  set par(leading: leading)
  show table.cell.where(y: 0): it => {
    if header { text(weight: 600, it) } else { it }
  }
  table(columns: widths,
    stroke: (x, y) => (rest: none, bottom: if y == 0 and header { 0.7pt + blue } else { hair }),
    inset: (x, y) => (left: 0pt, y: pad, right: if x < widths.len() - 1 { 3.5mm } else { 0pt }),
    ..cells)
}

// All diagram coordinates are in mm in the 166 mm text area.
#let at(x, y, body) = place(top + left, dx: x * 1mm, dy: y * 1mm, body)
#let panel(x, y, w, h, fill: white, stroke: hair, body) = at(x, y,
  rect(width: w * 1mm, height: h * 1mm, fill: fill, stroke: stroke,
    radius: 1.6mm, inset: 0pt, align(center + horizon, body)))
#let node(x, y, w, h, name, detail: none, fill: white, stroke: hair) = {
  panel(x, y, w, h, fill: fill, stroke: stroke, {
    set par(leading: 0.4em)
    text(9.1pt, weight: 600, name)
    if detail != none {
      v(1.3mm)
      text(8.1pt, fill: slate, detail)
    }
  })
}
#let caption(x, y, w, body, color: slate, size: 8.1pt) = at(x, y,
  block(width: w * 1mm, {
    set text(size: size, fill: color)
    set par(leading: 0.43em)
    align(center, body)
  }))

// Arrowheads follow the last leg of an orthogonal route.
#let pt(x, y) = (x * 1mm, y * 1mm)
#let arrow(..points, color: slate, dashed: false, weight: 0.8pt) = {
  let p = points.pos()
  let (x, y) = p.last()
  let (a, b) = p.at(-2)
  let sign(n) = if n > 0 { 1 } else if n == 0 { 0 } else { -1 }
  let dx = sign(x - a)
  let dy = sign(y - b)
  let style = (paint: color, thickness: weight, dash: if dashed { "dashed" })
  at(0, 0, curve(stroke: style,
    curve.move(pt(..p.first())),
    ..p.slice(1, -1).map(v => curve.line(pt(..v))),
    curve.line(pt(x - dx * 0.8, y - dy * 0.8))))
  at(0, 0, polygon(fill: color,
    pt(x, y), pt(x - 2.3 * dx + dy, y - 2.3 * dy + dx),
    pt(x - 2.3 * dx - dy, y - 2.3 * dy - dx)))
}

#let architecture = block(width: 100%, height: 106mm, {
  // The stepped boundary includes Settings but excludes the keys that govern it.
  at(0, 0, polygon(stroke: (paint: rgb("92a3bc"), thickness: 0.5pt, dash: "dashed"),
    pt(38, 0), pt(166, 0), pt(166, 30), pt(108, 30), pt(108, 106),
    pt(0, 106), pt(0, 81), pt(38, 81)))
  caption(45, -1, 61, box(fill: white, inset: (x: 2mm))[enforced on chain])
  panel(43, 6, 60, 26, fill: sky, stroke: none, [])
  caption(43, 9, 60, [*Account address*], size: 9.1pt, color: ink)
  caption(43, 17, 60, [payment part: owner credential], color: ink)
  at(46, 22, line(length: 54mm, stroke: hair))
  caption(43, 25, 60, [stake part: account script hash], color: ink)
  at(53, 32, line(end: (0pt, 15mm), stroke: hair))
  node(43, 47, 60, 21, [`account` validator], fill: sky, stroke: none,
    detail: [staking script; parameters: owner, \ Settings NFT, group, `fee_bps`, treasury])
  node(0, 31, 34, 15, [Owner], detail: [payment key or script])
  arrow((17, 31), (17, 18), (43, 18), color: blue, weight: 1.8pt)
  caption(0, 12, 38, [*spend: owner only*], color: ink, size: 8.8pt)
  arrow((17, 46), (17, 58), (43, 58))
  caption(0, 61, 37, [any certificate; \ withdraw rewards])

  node(5, 86, 39, 15, [Treasury], detail: [fixed address])
  arrow((52, 68), (52, 78), (24, 78), (24, 86))
  caption(0, 70, 37, [fee output, \ on withdrawal])
  panel(56, 83, 44, 15, [])
  panel(57.5, 84.5, 44, 15, [])
  node(59, 86, 44, 15, [Stake pools in group], detail: [`groups[group]`])
  arrow((78, 68), (78, 83))
  caption(79, 74, 27, [delegation])

  node(115, 7, 46, 18, [Settings UTxO #h(1mm)#text(font: mono, size: 7.6pt)[NFT]],
    detail: [operator · paused · groups])
  arrow((97, 47), (97, 38), (105.5, 38), (105.5, 16), (115, 16), dashed: true)
  caption(55, 35, 40, [reference input \ (operator path only)])
  node(138, 44, 28, 9, [Admin])
  arrow((160, 44), (160, 25))
  caption(110, 33, 48, [Propose / Apply after \ `apply_delay`; Close at once])
  node(130, 63, 36, 10, [Operator service])
  arrow((130, 66), (103, 66))
  caption(109, 55, 40, [delegate within group, \ if not paused])
  node(115, 86, 51, 19, [Pool data],
    detail: [Koios / Blockfrost; reports, \ not chain state])
  arrow((148, 86), (148, 73), dashed: true)
  caption(119, 78, 27, [pool metrics])
})

#let lifecycle = block(width: 100%, height: 84mm, {
  node(0, 31, 25, 19, [Unopened], detail: [no stake \ credential])
  node(42, 29, 41, 23, [Active], fill: sky, stroke: none,
    detail: [registered and delegated; \ ADA at the account \ address])
  node(103, 30, 28, 21, [Closed],
    detail: [deregistered; \ ADA still at the \ account address])
  node(147, 31, 19, 19, [Exited], detail: [ADA back in \ the owner's \ wallet])
  let tag(body, operator: false) = box(fill: if operator { sky } else { paper },
    radius: 1mm, inset: (x: 1.3mm, y: 0.6mm), text(font: mono, size: 7.2pt, body))
  let transition(x1, x2, action) = {
    arrow((x1, 40), (x2, 40))
    caption(x1, 35, x2 - x1, [*#action*], color: ink)
    caption(x1, 42, x2 - x1, tag[owner])
  }
  transition(25, 42, [open])
  transition(83, 103, [close])
  transition(131, 147, [reclaim])
  caption(85, 19, 35, [withdraw + deregister; \ deposit refunded])

  arrow((56, 29), (56, 13), (48, 13), (48, 29))
  caption(40, 0, 24, [*deposit* \ #tag[owner]])
  arrow((69, 29), (69, 13), (77, 13), (77, 29))
  caption(61, 0, 24, [*delegate* \ #tag[owner]])
  arrow((56, 52), (56, 63), (48, 63), (48, 52))
  caption(20, 67, 44, [*withdraw rewards* \ #tag[owner] \ fee to treasury])
  arrow((69, 52), (69, 63), (77, 63), (77, 52), color: blue, weight: 1.3pt)
  caption(65, 67, 44, [*move within group* \ #tag(operator: true)[operator] \ only if not paused])
})

// Break base addresses at a known character boundary, without visible hyphens.
#let address(s) = [#raw(s.slice(0, 54)) \ #raw(s.slice(54))]

// Each sheet is a self-contained page; section numbers also drive the PDF outline.
#cover[
  *Protocol specification, short form.* Non-custodial stake delegation management for Cardano.
  The full specification is
  #link("https://github.com/Mercurial/VigilProtocol/blob/master/spec/vigil.md")[`spec/vigil.md`]\;
  where the two differ, that file governs.

  Status: unaudited; deployed on the Cardano preprod testnet.

  = Summary

  Vigil is a stake optimizer and load balancer for Cardano. Each account is a staking script,
  `account`, used as the stake part of its owner's address, while the payment part stays the
  owner's own credential. An operator service watches the account's pool and can re-delegate the
  stake to another pool in the curated group the owner chose, without the owner signing again.
  The owner pays a fee to the Vigil treasury only when withdrawing rewards (5% by default);
  deposits and delegation changes carry no protocol fee.

  Three guarantees hold on chain, whatever the operator, the admin or any off-chain code does:

  #guarantees(
    [*Spending.* Only the owner can spend the ADA at the account address.],
    [*Withdrawing.* Only the owner can withdraw rewards, and no state of the shared
      configuration can block the owner from doing so or from leaving.],
    [*Operator scope.* The operator can publish one kind of certificate only: a block-production
      delegation to a pool in the account's group, while Vigil is not paused.],
  )

  When the operator moves an account, and where to, is off-chain policy. A different operator
  could change it without touching the validator.
]

#sheet(10.2pt, leading: 0.48em, spacing: 0.7em)[
  = Model

  == Actors

  #rules((27mm, 1fr), size: 9.5pt, pad: 1.24mm,
    table.header([Actor], [Role]),
    [Owner], [Controls `owner` (a key or a script). Holds the ADA, publishes any certificate and
      withdraws rewards.],
    [Operator], [Controls `config.operator` in Settings. Re-delegates accounts within their pool
      group while Settings is live.],
    [Admin], [Owns the Settings UTxO. Changes the operator, the pause flag and the pool groups
      after `apply_delay`.],
    [Treasury], [Receives withdrawal fees at the fixed `treasury` address.],
    [Stake pools], [Ordinary Cardano pools. A pool can receive an operator delegation only while
      it is listed in a group.],
  )

  == Objects

  *Account.* The `account` validator applied to six parameters, in order: `owner`,
  `settings_policy`, `settings_token_name`, `group`, `fee_bps`, `treasury`. Each account
  therefore has its own script hash. `group`, `fee_bps` and `treasury` are fixed for the life of
  the account; moving to another group means closing the account and opening a new one.

  *Account address.* The base address

  $ "addr" = (#`owner_payment`, #`Inline(Script(account_hash))`) $

  Spending its UTxOs checks only `owner_payment` and never runs `account`. Accounts hold no
  UTxOs at the script itself, and there is no pooled liquidity.

  *Settings UTxO.* One ContractsLibrary `settings_typed` UTxO, identified by the NFT
  `(settings_policy, settings_token_name)`, shared by all accounts. Its datum holds the operator
  credential, the pause flag and the pool groups.

  *Pool group.* A named list of stake pool IDs in Settings. The group identifier is fixed in the
  account; the pools listed under it change when the admin changes Settings.

  #v(2mm)
  #architecture
]

#sheet(11pt, spacing: 0.92em)[
  = Account lifecycle

  #lifecycle

  #rules((32mm, 22mm, 1fr), size: 10.35pt, pad: 2.75mm,
    table.header([Step], [Signer], [What the transaction does]),
    [Open], [Owner], [Registers the account's stake credential, delegates it to the starting
      pool, sets vote delegation to always-abstain and attaches the `open` announcement.],
    [Deposit], [Owner], [Sends ADA to the account address. No script runs.],
    [Delegate], [Owner], [Publishes any certificate, in any Settings state.],
    [Operator move], [Operator], [Re-delegates to a pool in the account's group, with the
      Settings UTxO as reference input; attaches a `rebalance` record with the reason. The
      operator pays the network fee.],
    [Withdraw rewards], [Owner], [Withdraws from the reward account and pays the fee output to
      the treasury.],
    [Close], [Owner], [Withdraws any remaining rewards, paying the fee, and deregisters the
      stake credential, which refunds its deposit.],
    [Reclaim], [Owner], [Spends the ADA at the account address back to the owner's wallet.],
  )

  Close and reclaim need only the owner's signature, even while Settings is paused or after it
  is closed. A stake credential can deregister only with a zero reward balance, so closing an
  account that holds dust rewards means withdrawing them first.

  There is no per-account opt-out short of closing: if the owner delegates outside the group,
  the operator's next pass moves the account back.

  Open announcements and `rebalance` records are transaction metadata under label `84445`.
  Metadata is unauthenticated, so discovery rebuilds each account script from the announced
  parameters and keeps only accounts whose stake credential is registered on chain.
]

#sheet(11.5pt)[
  = Authority

  #rules((55mm, 27mm, 1fr), size: 11.15pt, pad: 5.1mm, leading: 0.57em,
    table.header([Action], [Who], [Condition]),
    [Spend ADA at the account address], [Owner], [The owner's payment credential only; `account`
      does not run.],
    [Withdraw rewards], [Owner], [If the fee is positive, an output to `treasury` of at least
      the fee, with inline datum equal to the reward account. Never reads Settings.],
    [Publish any certificate (delegate to any pool, delegate the vote, deregister)], [Owner],
      [None. Never reads Settings.],
    [Delegate to a pool in the account's group], [Owner, or operator], [Operator only: the
      certificate is a block-production delegation, `paused` is false, the pool is in
      `groups[group]`, and the genuine Settings UTxO is a reference input.],
    [Vote delegation, registration, deregistration, governance or pool certificates; any
      withdrawal], [Never the operator], [The operator branch rejects them all.],
    [Change the operator, the pause flag or the pools in a group], [Admin], [`Propose`, then
      `Apply` after `apply_delay` plus the proposal validity window.],
    [Close Settings], [Admin], [Immediate and permanent; burns the Settings NFT.],
    [Change an account's `group`, `fee_bps` or `treasury`], [Nobody], [They are validator
      parameters, part of the script hash.],
  )

  The validator accepts a Settings reference input only if it holds exactly the Settings NFT and
  sits at the Settings script's own address. The fee output is tagged with the reward account so
  that one output cannot satisfy several accounts in one transaction.
]

#sheet(11.2pt, leading: 0.58em, spacing: 0.96em)[
  = Operator policy

  None of this section is enforced on chain. The operator service runs in passes (every 15
  minutes on preprod). Each pass reads Settings once and stops if Settings is paused or the
  operator wallet is not `config.operator`.

  *Accounts served.* Only accounts whose `treasury` matches the operator's own, whose `fee_bps`
  is at least `500`, and whose controlled stake is at least 100 ADA. Others are skipped with no
  transaction.

  *Eligibility.* A pool in the account's group is eligible unless one of these holds, checked in
  this order:

  #rules((48mm, 1fr), size: 10.5pt, pad: 2.35mm,
    table.header([Code], [The pool is ineligible when it]),
    [`retired`], [has retired],
    [`retiring`], [has announced retirement],
    [`invalid_metrics`], [reports invalid metrics],
    [`saturated`], [is at or above 90% saturation],
    [`pledge_not_met`], [misses its pledge],
    [`no_blocks`], [made fewer than 1 block in either of the 2 latest completed epochs the
      indexer reports],
  )

  *Ranking.* Eligible pools are ranked by mean annualised delegator return over the 5 latest
  reported completed epochs. The target of every move is the best eligible pool in the group.

  *Move rules.*

  #rules((62mm, 1fr), size: 10.5pt, pad: 2.45mm,
    table.header([The account], [Then]),
    [is undelegated, delegated outside its group, or on an ineligible pool], [It moves at once
      to the best eligible pool.],
    [is on an eligible pool], [It moves only if the best pool's return is more than 5% higher
      (any higher return, if the current pool's is zero or below) and the account has not moved
      in the last 3 epochs.],
    [has no eligible pool in its group], [It stays.],
  )

  Each move is one transaction per account and carries a `rebalance` record with the reason code
  above, `not_delegated`, `outside_group` or `better_return`. Vigil does not split an account's
  stake across pools.

  *Data limits.* Pool metrics come from Koios or a Blockfrost-compatible API; they are reports,
  not chain state. An epoch missing from the history counts as an epoch without blocks, so a
  lagging indexer can flag a healthy pool. The saturation check ignores the size of the account
  being moved. The cool-down reads the last move from unauthenticated metadata, so a forged
  record can delay a `better_return` move, but not a move off an ineligible pool.
]

#sheet(10.75pt, leading: 0.54em, spacing: 0.78em)[
  = Fees

  The fee is charged only on withdrawal, including the withdrawal made on close. For a
  withdrawal of $a$ lovelace from an account with parameter `fee_bps`:

  #block(fill: sky, width: 100%, radius: 1.5mm, inset: (y: 3mm))[
      $ r = min(max(#`fee_bps`, 0), 1000) $

      $ "fee"(a) = cases(0 & quad a <= 0, display(ceil((a dot r)/(10 thin 000))) & quad a > 0) $
  ]

  In integer arithmetic the validator computes $floor((a dot r + 9 thin 999) \/ 10 thin 000)$.

  - *Default and cap.* The product rate is `500` bps (5%), fixed when the account is opened. The
    validator clamps the rate to `1_000` bps (10%).
  - *No dust waiver.* Withdrawing 1 lovelace at `500` bps owes 1 lovelace. A zero fee needs no
    output.
  - *Base.* The fee applies to every lovelace withdrawn from the reward account, not only
    staking rewards: a governance deposit refund credited there pays it too.
  - *Minimum, not maximum.* The validator requires an output of _at least_ the fee, and that
    output must also meet the ledger minimum $m approx 1.15$ ADA. At the default rate the owner
    pays more than 5% of the withdrawal below about 23 ADA of rewards, and more than 10% below
    about 11.5 ADA.

  *Worked example.* Withdrawing $64 thin 011 thin 280$ lovelace (64.011280 ADA) at `500` bps:

  $ "fee" = floor((64 thin 011 thin 280 times 500 + 9 thin 999)/(10 thin 000)) = 3 thin 200 thin 564 " lovelace" $

  The treasury receives 3.200564 ADA and the owner keeps 60.810716 ADA, before network fees.

  = Settings and governance

  The Settings datum holds one value, \ `VigilSettings { config: Config { operator, paused, groups } }`:

  #rules((23mm, 66mm, 1fr), size: 9.6pt, pad: 1.76mm,
    table.header([Field], [Type], [Meaning]),
    [`operator`], [`Credential`], [Who may take the operator path.],
    [`paused`], [`Bool`], [When true, the validator rejects every operator move.],
    [`groups`], [`Pairs<ByteArray, List<StakePoolId>>`], [Group identifier to the pools the
      operator may delegate to.],
  )

  - *Who.* Only the admin, who owns the Settings UTxO.
  - *Delay.* Every change to the datum, including `paused = True` and a new `operator`, goes
    through `Propose` and `Apply` and waits for `apply_delay` plus the proposal validity window.
    `apply_delay` is a parameter of the Settings script, fixed at launch; it is not stored in
    the datum.
  - *Pause.* Pausing stops operator moves only. Owner actions never read Settings, so a paused
    Settings cannot affect them.
  - *Close.* `Close` burns the NFT at once. It is permanent and ends operator automation for
    every existing account, without touching owners' ADA or blocking exit.
  - *Removed group.* If an account's group is removed, the validator rejects operator moves for
    it; the owner can still leave.

  Vigil relies on ContractsLibrary's one-shot mint and its `Close` burn for the uniqueness of
  the Settings NFT.
]

#sheet(11.8pt, leading: 0.68em, spacing: 1.1em)[
  #set list(spacing: 0.93em)
  #show heading.where(level: 2): set block(above: 6.5mm, below: 3.25mm)

  = Security properties and limits

  == Stolen operator key.

  The thief can move accounts only between pools already in their group, and only while Settings
  is not paused. The damage is bounded by the worst listed pool in the group for the affected
  epochs. It lasts until the admin replaces the operator or pauses Settings (both wait for the
  delay) or closes Settings (immediate).

  == Stolen admin key.

   After `apply_delay` plus the proposal window, the thief can install a hostile operator and
  replace every group with a hostile pool, for example one with a 100% margin. That redirects
  _future_ staking rewards until each owner closes their account and moves their ADA away. The
  thief can also close Settings at once. The thief cannot move ADA, withdraw or redirect rewards
  already earned, raise fees or block exit.

  == The delay cuts both ways.

  A longer delay protects owners against a stolen admin key but gives a stolen operator key
  longer to act. What bounds operator damage is the quality of the curated group list, not the
  pause flag.

  == Not guaranteed.

  - No move is guaranteed. The operator must be running and serving the account, Settings not
    paused, and another pool eligible.
  - A live operator can choose badly within the group, or react to stale data about a healthy
    pool.
  - The web app finds accounts from the live Settings UTxO. If Settings is closed or a group is
    removed, recovery needs a client that knows the account's original parameters.
  - For a script owner, one withdrawal by the owner script can authorise several accounts in a
    transaction; the owner script must constrain that itself. Each withdrawing account still
    owes its own tagged fee output.

  == Out of scope and open.

  - Vigil is unaudited. `contracts-library-aiken` is pre-release and unaudited, and its
    `authorization` module is experimental.
  - The deployment is on the preprod testnet. No reward withdrawal has been made on preprod yet;
    the devnet tests withdraw real rewards.
  - Signing with third-party wallet extensions (Lace, Eternl, Typhon) is untested.
  - No per-user pool lists on chain, no DAO governance, no pooled liquidity.
]

#sheet(9.6pt, leading: 0.43em, spacing: 0.63em)[
  = Parameters and deployment

  == Constants

  #rules((68mm, 60mm, 1fr), size: 9.2pt, pad: 1.22mm, leading: 0.41em,
    table.header([Parameter], [Value], [Enforced by]),
    [Default fee rate (`fee_bps`)], [`500` bps (5%)], [Account parameter],
    [Maximum fee rate (`MAX_FEE_BPS`)], [`1_000` bps (10%)], [Validator],
    [Ledger minimum for the fee output], [about 1.15 ADA], [Ledger],
    [Stake credential deposit, refunded on close], [2 ADA], [Ledger],
    [Saturation limit for eligibility], [90%], [Operator policy],
    [No-blocks window], [fewer than 1 block in either of the 2 latest completed epochs],
      [Operator policy],
    [Return window for ranking], [5 latest reported completed epochs], [Operator policy],
    [Margin for a `better_return` move], [more than 5% higher], [Operator policy],
    [Cool-down for a `better_return` move], [3 epochs], [Operator policy],
    [Minimum fee rate served], [`500` bps], [Operator policy],
    [Minimum controlled stake served], [100 ADA], [Operator policy],
    [Operator pass interval (preprod)], [15 minutes], [Operator service],
    [Settings delay (`apply_delay`, preprod)], [1 hour], [Settings script],
    [Metadata label], [`84445`], [Convention],
  )

  On mainnet, Settings would need a multisig or script admin and a delay of at least one epoch
  (`432,000,000`~ms).

  == Preprod deployment: Settings

  #rules((48mm, 1fr), size: 9.35pt, pad: 1.22mm, leading: 0.41em, header: false,
    [Settings policy ID], [`827c819522336bb92eb1850aedcb9f885618b687405ac9cd6fc36b5d`],
    [Settings token name], [`73657474696e6773` (`settings`)],
    [Settings script address],
      [`addr_test1wzp8eqv4ygekhwfwkxzs4mwtn7y9vx9ksaq94jwddlpkkhgaa90ap`],
    [Delay before a Settings change applies], [1 hour],
    [Settings launch (transaction)],
      [`64176f272a25c31f95d0df63eeab3468fe51a1aad3e135e312f68c8df8be5643`],
    [Operator key hash], [`3934da6ce47079b8d8cf180531dbc54014b833c85537f00aa65d6c76`],
    [Fee treasury],
      [#address("addr_test1qp9lthpv0yccg0sq8gnrgvpzvwdxwmpk89u08tptqkpa6x03tn3hwqp67ehht9t58sv8zul0k789j95nhyvqedm0tv6qluxvd4")],
  )

  == Preprod deployment: the live account

  #rules((48mm, 1fr), size: 9.35pt, pad: 1.22mm, leading: 0.41em, header: false,
    [Account script hash (its stake credential)],
      [`b4550ebfced9cb8e1f76530dad6e62326ed0839208735f73285cc785`],
    [Account address],
      [#address("addr_test1yzydt3akmzjt5skyax2t9yjscv4ug83z9jlzwgzudq7wkwd5258tlnkeew8p7ajnpkkkuc3jdmgg8ysgwd0hx2zuc7zs774uct")],
    [Reward address], [`stake_test17z692r4lemvuhrslwefsmttwvgexa5yrjgy8xhmn9pwv0pgfp8t4y`],
    [Opened, delegated to ADACT],
      [`08fa05d832c561ecd571cddeef02e60928afe5c6261047ac28b9f7ee18c43a23`],
    [Deposit of 1,000 tADA],
      [`a083f64ba844455320aa5595435ae8115930d934cc5dbd5f4b80bd899bad1bd8`],
    [Operator moved it to GRADA],
      [`091b25c5236afe883113bfd47a15b62342879af9f497cda2154fc8e7f936c55e`],
  )

  Preprod Settings has one group, `core` (checked 11 December 2026).

  = Planned

  None of the following exists today.

  - *Planned:* pool lists that users define on chain.
  - *Planned:* control of Settings moving from a team key to a multisig and then a DAO.
  - *Planned:* an opt-in vault mode in which the payment part of the address is a script too, so
    ADA in the vault could also be lent or supplied as liquidity.
]
