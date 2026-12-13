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

// Navigation is generated from the same numbered headings as the PDF outline.
#let section-no(it) = {
  let ns = counter(heading).at(it.location())
  if ns.len() == 1 { num(ns.first()) } else { ns.map(str).join(".") }
}
#let running = context {
  set text(size: 10pt)
  set par(leading: 5pt, spacing: 0pt)
  let page = here().page()
  let headings = query(heading)
  let current = headings.filter(h => h.location().page() == page)
  let main = current.filter(h => h.level == 1)
  let title = if page == 2 { [Contents] } else if main.len() > 0 {
    let prefix = if current.first().level == 1 { () } else { (current.first(),) }
    (prefix + main).map(h => h.body).join([ #h(1mm) / #h(1mm) ])
  } else {
    headings.filter(h => h.level == 1 and h.location().page() < page).last().body
  }
  brand(13pt, night)
  h(1fr)
  text(size: 9pt, fill: slate, title)
  v(2.1mm)
  line(length: 100%, stroke: hair)
}
#let folio = context {
  set text(size: 9pt, fill: slate)
  let page = here().page()
  let part = if page == 2 { [Vigil · Technical specification] }
    else if page < locate(<protocol>).page() { [Part I · Overview] }
    else { [Part II · Reference] }
  part
  h(1fr)
  if page != 2 { link(<contents>)[Contents]; h(5mm) }
  text(font: mono, fill: ink, num(page))
}
#let contents-page = context {
  let headings = query(heading)
  for h in headings {
    let major = counter(heading).at(h.location()).first()
    if h.level != 1 and major <= 10 { continue }
    if h.level == 1 and major in (1, 11) {
      let part = if major == 1 { [Part I · Overview] } else { [Part II · Reference] }
      block(above: 5mm, below: 2mm, text(14pt, weight: 600, part))
    }
    let sub = h.level > 1
    let indent = if sub { 11mm } else { 0pt }
    let size = if sub { 9.95pt } else { 10.9pt }
    let dest = h.location()
    link(dest, block(width: 100%, above: 0pt, below: 0pt,
      inset: (left: indent, y: if sub { 1.54mm } else { 2.02mm }),
      stroke: if not sub { (top: hair) }, {
        set text(size: size, fill: if sub { slate } else { ink })
        grid(columns: (13mm, 1fr, 10mm), align: (left, left, right),
          text(font: mono, size: 0.9em, section-no(h)),
          h.body, text(font: mono, size: 0.9em, num(dest.page())))
      }))
  }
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
  *Protocol specification.* Non-custodial stake delegation management for Cardano.
  #link(<overview>)[Part I] gives an overview. #link(<protocol>)[Part II] is the reference
  and governs if the two differ.

  Status: unaudited; deployed on the Cardano preprod testnet.

  = Summary <overview>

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

#sheet(10pt)[
  #block(above: 0pt, below: 4mm)[
    #text(26pt, weight: 500, tracking: -0.042em)[Contents]
  ] <contents>
  #contents-page
]

#sheet(10.2pt, leading: 0.48em, spacing: 0.7em)[
  = Model

  == Actors <actors>

  #rules((27mm, 1fr), size: 9.5pt, pad: 1.24mm,
    table.header([Actor], [Role]),
    [Owner], [Controls `owner` (key or script). Holds the ADA, publishes any certificate and
      withdraws rewards.],
    [Operator], [Controls `config.operator` in Settings. Re-delegates accounts within their pool
      group while Settings is live.],
    [Admin], [Owns the contracts-library `settings_typed` UTxO. Changes the operator, the pause flag and the pool groups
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
  = Account lifecycle <lifecycle>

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
  = Authority <authority>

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
  = Operator policy <policy-summary>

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
  = Fees <fees>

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

  = Settings and governance <settings>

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
  = Parameters and deployment <params>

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

// Reference sections have numbered subsections for precise citations.
#show heading.where(level: 2): it => block(above: 6mm, below: 3.8mm, {
  text(font: mono, size: 11pt, fill: blue, section-no(it))
  h(3mm)
  text(size: 15pt, weight: 600, tracking: -0.025em, it.body)
})
#show link: it => underline(stroke: 0.45pt + blue, offset: 2.5pt, it)
#set enum(numbering: n => text(font: mono, fill: slate, size: 0.9em, num(n)),
  body-indent: 0.7em, spacing: 0.85em)
#let related(..targets) = {
  v(1fr)
  block(width: 100%, stroke: (top: hair), inset: (top: 3.5mm), {
    set text(size: 9.3pt, fill: slate)
    strong[See also]
    for target in targets.pos() {
      h(6mm)
      context {
        let h = query(target).first()
        link(target, [#section-no(h) #h.body])
      }
    }
  })
}

// Stacked rows keep even the longest test names intact on the page.
#let threat(name, defense, tests) = block(breakable: false, width: 100%,
  above: 6.1mm, below: 6.1mm, inset: (top: 4mm), stroke: (top: hair), {
    set par(leading: 0.49em)
    let label(s) = text(9.1pt, fill: slate, weight: 500, s)
    grid(columns: (28mm, 1fr), row-gutter: 3mm,
      label[Threat], text(11.35pt, weight: 600, name),
      label[What stops it], defense,
      label[Tests], text(10.55pt, tests))
  })

#sheet(11.55pt, leading: 0.63em, spacing: 1.02em)[
  #text(11pt, fill: slate, weight: 500)[Part II · Reference]

  = Vigil protocol <protocol>

  This document says what Vigil enforces on chain, what its operator does by
  policy, how an owner leaves, what data the protocol relies on, and what happens
  when something fails. The on-chain rules hold whatever any software does. The
  operator policy is off-chain code that a different operator could change
  without touching the validator.

  In short: each user has an account, a staking script applied to that user's
  parameters. The user's ADA stays at an address whose payment part is the
  user's own credential. The owner can publish any certificate and withdraw
  rewards without anyone else's approval. An operator can only re-delegate the stake to a pool in
  the account's curated group. The owner pays a fee to the Vigil treasury only
  when withdrawing rewards (product rate 5%, `500` bps); changing delegation
  carries no protocol fee.

  == Actors <reference-actors>

  The #link(<actors>)[Actors table in section 2 (Model)] defines the owner, operator, admin,
  treasury and stake pools.

  = On-chain rules <on-chain>

  == Account address <address>

  A user holds ADA at the base address `(owner_payment, Inline(Script(account_hash)))`,
  where `account_hash` is the hash of `account` applied to its parameters.
  Spending those UTxOs checks only `owner_payment` and never runs `account`.

  == Validator parameters <validator-params>

  The `account` validator takes, in order:

  - `owner: Credential`: key or script, checked with #box[`contracts_library/authorization.is_authorized`].
  - `settings_policy: PolicyId`, `settings_token_name: AssetName`: the NFT that identifies the Settings UTxO.
  - `group: ByteArray`: the account's curated pool group. The identifier is
    fixed for the account; the pools listed under it in Settings change when the
    admin changes Settings.
  - `fee_bps: Int`: withdrawal fee in basis points (product default `500`, clamped to `[0, 1_000]`).
  - `treasury: Address`: the exact address that receives withdrawal fees.
]

#sheet(11pt, leading: 0.61em, spacing: 1em)[
  == Settings value <settings-value>

  The value lives in `SettingsDatum.current` of a contracts-library
  `settings_typed` UTxO found by `(settings_policy, settings_token_name)`. It is
  wrapped in one field to match the `Constr(0, [_])` shape `settings_typed`
  requires: \
  `VigilSettings { config: Config { operator, paused, groups } }` \
  (`Constr 0 [Constr 0 [operator, paused, groups]]`), where `operator: Credential`,
  `paused: Bool` and `groups: Pairs<ByteArray, List<StakePoolId>>`.

  `settings.read` requires the reference input to hold exactly the NFT
  `(settings_policy, settings_token_name)` (`has_nft_strict`) and to sit at the
  Settings script itself (`payment_credential == Script(settings_policy)`). The
  address check means `account` does not rely on ContractsLibrary alone to keep
  the NFT at the script. Vigil still relies on ContractsLibrary's one-shot mint
  and its `Close` burn, so no second NFT can exist or outlive closure.

  Every change to the Settings datum, including `paused = True` and a new
  `operator`, goes through `Propose` and `Apply` and waits for `apply_delay` plus
  the proposal validity window. Only closing Settings (`Close`, which burns the
  NFT) is immediate. It is permanent and ends operator automation for every
  existing account, without touching owners' ADA or blocking exit.

  On chain, `pairs.get_first` takes the first matching key in `groups`; the
  off-chain decoder rejects duplicate group keys.

  == Validator rules <validator-rules>

  - `publish(_, certificate, tx)`
    1. If `is_authorized(owner, tx.extra_signatories, tx.withdrawals)`, succeed
       without reading Settings.
    2. Otherwise `certificate` must be
       `DelegateCredential { delegate: DelegateBlockProduction { stake_pool }, .. }`.
       Read Settings through `(settings_policy, settings_token_name)` and require
       `!paused`, `is_authorized(operator, tx.extra_signatories, tx.withdrawals)`
       and `stake_pool` in `groups[group]`.
  - `withdraw(_, reward_account, tx)`, which never reads Settings:
    1. Require `is_authorized(owner, tx.extra_signatories, tx.withdrawals)`.
    2. Read `amount` for `reward_account` in `tx.withdrawals` and compute `fee`.
    3. If `fee > 0`, some output in `tx.outputs` must have
       `output.address == treasury`, `lovelace_of(output.value) >= fee` and
       `output.datum == InlineDatum(reward_account)`. If `fee == 0`, no fee
       output is needed.
  - `spend` requires `is_authorized(owner, ...)`. Accounts never hold UTxOs at the
    script; this only lets the owner recover ADA sent by mistake to an address
    that uses the script as its payment part.
  - Any other purpose (`else`) fails.
]

#sheet(11.9pt, leading: 0.66em, spacing: 1.05em)[
  == Fee formula <fee-formula>

  `rate = clamp(fee_bps, 0, MAX_FEE_BPS)` with `MAX_FEE_BPS = 1_000` (10%).
  \
  For `amount <= 0`, `fee = 0`; otherwise

  #block(fill: sky, width: 100%, inset: 4mm, radius: 1.5mm)[
    `fee = ceil(amount * rate / 10_000) = (amount * rate + 9_999) / 10_000`.
  ]

  For example, withdrawing `64_011_280` lovelace at `500` bps owes \
  `(64_011_280 * 500 + 9_999) / 10_000 = 3_200_564` lovelace.

  There is no dust waiver: withdrawing 1 lovelace at `500` bps owes 1 lovelace.
  A zero withdrawal owes `0` and needs no fee output.

  The fee applies to every lovelace withdrawn from `reward_account`, not only
  staking rewards: a governance deposit refund credited to that reward address
  pays it too.

  == Invariants <invariants>

  Whatever the operator, the admin or any off-chain code does:

  1. Only `owner` can spend ADA at the account address.
  2. Only `owner` can withdraw rewards. When the fee is positive, the
     transaction must include an output to `treasury` of at least the fee,
     tagged with that reward account. The fee is computed at a rate capped at 10%
     (rounded up). The validator sets a minimum, not a maximum, and the output
     must also meet the ledger minimum (about 1.15 ADA), so a small withdrawal can
     pay more than 10% of its amount. A zero fee needs no output.
  3. The operator can publish only a block-production delegation, only to a pool
     in `groups[group]`, only while `paused` is false, and only with the genuine
     Settings UTxO as a reference input.
  4. No owner action reads Settings, so no state of Settings, including paused or
     closed, can block the owner.
  5. `fee_bps`, `treasury` and `group` are fixed for the life of the account.

  #related(<fees>, <authority>, <owner-exit>)
]

#sheet(12pt, leading: 0.78em, spacing: 1.37em)[
  = Opening an account <opening>

  The owner's `open` transaction registers the account's stake credential,
  delegates it to the starting pool, sets its vote delegation to always-abstain
  and attaches the `open` announcement. It takes the owner path, so the validator
  does not check the starting pool against the group.

  The web app opens new accounts automatically in group `core`. Without `core`,
  it uses the only group, shown by its name rather than as Automatic, or, with
  several groups, requires the owner to choose one. The account starts on the
  pool with the best estimated return among those that pass the operator's
  eligibility checks below. It gives no preference
  to the wallet's current pool.

  When Settings has more than one group, the owner
  may choose another named group before signing; it need not be a subset of
  `core`. If no pool in the group is eligible, the app does not open the account.
  On the local devnet the app checks the reviewed pool's eligibility again
  immediately before signing. This choice is the app's, not the validator's: the CLI takes
  both explicitly, `open <group> <pool>`, and the operator applies its own policy
  from its next pass.

  Preprod Settings has only `core` (checked 11 December 2026), so the app there
  shows no picker; the local devnet has three groups. When Settings has more than
  one group, you can open *Choose a pool group* before signing and pick another
  named group; *Back to Automatic* returns to the default.

  `group` is a validator parameter, so it is part of the account's script hash
  and address. Moving to a different group means a new account: `close`,
  `reclaim`, then `open` and deposit again, each a transaction the owner signs.
  The Account page lists these steps under *Change pool group*. Existing
  accounts keep their group.

  #related(<lifecycle>, <operator-policy>, <owner-exit>)
]

#sheet(11.55pt, leading: 0.65em, spacing: 1.03em)[
  = Operator policy <operator-policy>

  The operator service runs passes: every 15 minutes on preprod, and every 15
  seconds on the local devnet. None of this policy is enforced on chain. The
  reasons for each default, and the gaps still open, are in
  #link("https://github.com/Mercurial/VigilProtocol/blob/master/docs/adr/0012-rebalance-policy.md")[ADR 0012].

  Each pass reads Settings once to decide, and stops if it is paused or the
  operator wallet is not `config.operator`. Each move it submits fetches the
  Settings UTxO again as its reference input, and the operator's wallet pays that
  transaction's network fee, one transaction per moved account. It serves only accounts whose `treasury` matches its
  own, whose `fee_bps` is at least `500` and whose controlled stake is at least
  100 ADA; others are skipped with no transaction.

  For each served account, a pool in its group is eligible unless it is (checked
  in this order) `retired`, `retiring`, reporting `invalid_metrics`, `saturated`
  (at or above 90%), `pledge_not_met`, or `no_blocks` (fewer than 1 block in
  either of the 2 latest completed epochs the indexer reports). Eligible pools
  are ranked by mean annualised delegator return over the 5 latest reported
  completed epochs. The indexer's latest epochs are not guaranteed to be up to
  date (see #link(<pool-data-and-its-limits>)[Pool data and its limits]).

  - If the account is undelegated, delegated outside its group, or its pool is
    ineligible, it moves at once to the best eligible pool.
  - If its pool is eligible, it moves only when the best pool's return is more
    than 5% higher (any higher return, if the current pool's is zero or below;
    `better_return`) and the account has not moved in the last 3 epochs. The devnet service shortens this cool-down to 1 epoch.
  - If no pool in the group is eligible, it stays.

  Every move the operator service makes carries a `rebalance` record (below)
  with the reason; a manual CLI `rebalance` does not.

  *Example:* an
  account on a pool that made no blocks in the latest completed epoch gets
  `no_blocks` with `epochs_without_blocks = 1` and `live_epochs = 2`, and moves
  on the next pass whatever its cool-down.

  #related(<policy-summary>, <pool-data-and-its-limits>, <rebalance>)
]

#sheet(12pt, leading: 0.76em, spacing: 1.32em)[
  = Owner exit <owner-exit>

  On chain, the owner leaves in two steps, in any Settings state and without the
  operator or admin:

  #block(fill: sky, width: 100%, inset: 5mm, radius: 1.5mm)[
  1. `close` withdraws any remaining rewards, paying the fee, and deregisters the
     account's stake credential, which refunds its deposit.
  2. `reclaim` spends the ADA at the account address back to the owner's wallet.
     A partial `reclaim` needs some ADA in the wallet for the network fee.

  ]

  *Finding the account is a separate matter.* The web app rebuilds an owner's
  account from the live Settings UTxO and its current group identifiers, so if
  Settings is closed or the account's group is removed, the app may not find it.
  Recovery then needs a client that knows the account's original parameters
  (owner, Settings policy and token name, group, `fee_bps`, `treasury`) and can
  sign for the owner. The CLI reads them from `off-chain/account.json`, which it
  writes only for accounts it opened itself.

  In Conway a stake credential can only deregister with a zero reward balance, so
  closing an account that holds dust rewards means withdrawing them first and
  paying a fee output of at least the ledger minimum (about 1.15 ADA). That costs
  more than the dust but does not block leaving. For the same reason a small
  withdrawal costs about 1.15 ADA in practice. Unwithdrawn rewards stay in the
  reward account, which counts toward the delegated stake.

  *There is no per-account opt-out short of closing.* If the owner delegates
  outside the group, the operator's next pass treats it as `outside_group` and
  moves the account back.

  #related(<lifecycle>, <fee-formula>, <failures>)
]

#sheet(10.45pt, leading: 0.52em, spacing: 0.77em)[
  = Transaction metadata (label `84445`) <metadata>

  Off-chain transactions attach metadata under label `84445` so accounts can be
  found from the chain and operator moves leave a public record. Every text and
  byte string stays within Cardano's 64-byte metadata limit. CBOR metadata has no
  float type, so fractions are integer basis points (`*_bps`, scaled by `10_000`).

  == `open` announcement <open-announcement>

  Attached to the owner's `open` transaction:

  - `v`: `1` (schema version)
  - `type`: `"open"`
  - `owner_kind`: `"key"` or `"script"`
  - `owner_hash`: 28-byte owner credential hash (bytes)
  - `group`: UTF-8 pool group name (1–64 bytes)
  - `treasury`: 29-byte enterprise or 57-byte base CIP-19 Shelley address (bytes)
  - `fee_bps`: non-negative integer fee rate in basis points

  With the active Settings NFT deployment, these fields are enough to derive the
  account script and reward address.

  == `rebalance` activity record <rebalance>

  Attached to an operator's re-delegation:

  - `v`: `1`
  - `type`: `"rebalance"`
  - `account`: 28-byte account script hash (bytes)
  - `from`: optional bech32 pool id (`pool1...`) left; omitted if the account was undelegated
  - `to`: bech32 pool id (`pool1...`) delegated to
  - `epoch`: optional non-negative integer epoch in which the operator submitted the move (used for the `better_return` cool-down)
  - `reason`: a map with `code` and integer details, one of:
    - `not_delegated`
    - `outside_group` (`current_pool`)
    - `retired` (optional `retiring_epoch`)
    - `retiring` (`retiring_epoch`)
    - `invalid_metrics`
    - `saturated` (`saturation_bps`, `max_saturation_bps`)
    - `pledge_not_met` (`pledge` in lovelace)
    - `no_blocks` (`epochs_without_blocks`, `live_epochs`)
    - `better_return` (`current_return_bps`, `best_return_bps`)

  == Trust rule <trust-rule>

  Metadata is unauthenticated: anyone can publish anything under label `84445`.
  Discovery must validate each payload strictly, rebuild the account script
  against the active Settings deployment, keep only accounts whose derived stake
  credential is registered on chain, and deduplicate by script hash. It skips
  malformed or unregistered entries silently and never halts a run over them.
]

#sheet(11.35pt, leading: 0.61em, spacing: 1em)[
  = Pool data and its limits <pool-data-and-its-limits>

  The operator decides from pool metrics read from Koios or a
  Blockfrost-compatible API; on the local devnet they come from a simulator,
  combined with real block counts for the pools that run a node. These are
  reports, not chain state the validator can check.

  - An epoch missing from the history counts as an epoch without blocks, so a
    new pool, a short history or a lagging indexer can flag a healthy pool.
  - Koios and Blockfrost compute return and saturation differently, so rankings
    can differ between providers.
  - The saturation check does not account for the size of the account being
    moved; a very large account could push its target past 90%.
  - The cool-down reads the last move from unauthenticated `rebalance` metadata,
    so a forged record can delay a `better_return` move. Moves for an ineligible
    pool are not affected.

  = Failure cases <failures>

  #rules((59mm, 1fr), size: 10.85pt, pad: 4.2mm, leading: 0.55em,
    table.header([Situation], [What happens]),
    [The operator is offline], [No moves. Owners are unaffected.],
    [Settings is paused], [The validator rejects operator moves. Owners are unaffected.],
    [Settings is closed], [Automation ends for good for every account. Owners can still leave on chain, but the web app may not find their accounts (see #link(<owner-exit>)[Owner exit]).],
    [An account's group is removed from Settings], [The validator rejects operator moves for it. The owner can still leave on chain, but the web app may not find the account.],
    [No eligible pool in the group], [The account stays where it is.],
    [Pool data for a group cannot be fetched], [Its accounts are reported as errors and none of them moves; the pass continues.],
    [An account cannot be processed], [It is reported as an error; the pass continues.],
    [A withdrawal's fee output is missing, too small or untagged], [The validator rejects the transaction.],
  )
]

#sheet(10.95pt)[
  = Threats <threats>

  Tests are in `on-chain/validators/account.ak`.

  #threat(
    [Stolen operator key],
    [The operator branch reads Settings, requires `!paused` and `stake_pool` in `groups[group]`, and rejects every other certificate and all withdrawals. See #link(<if-a-key-is-stolen>)[below].],
    [`fail_operator_delegate_pool_outside_group`, \
     `fail_operator_delegate_pool_in_other_group`, \
     `fail_operator_delegate_when_paused`],
  )

  #threat(
    [Stolen admin key],
    [Owner paths never read Settings; `fee_bps` and `treasury` are fixed per account. See #link(<if-a-key-is-stolen>)[below].],
    [`success_owner_unregister_without_settings`, \
     `success_owner_publish_when_paused`, \
     `fail_operator_pending_next_settings_not_active`],
  )

  #threat(
    [Operator tries vote delegation, registration, deregistration, governance or pool certificates, or a withdrawal],
    [The operator branch accepts only `DelegateCredential` with `DelegateBlockProduction`; `withdraw` accepts only `owner`.],
    [`fail_operator_delegate_vote`, \
     `fail_operator_delegate_both`, \
     `fail_operator_register`, \
     `fail_operator_register_and_delegate`, \
     `fail_operator_unregister`, \
     `fail_operator_register_drep`, \
     `fail_operator_register_pool`, \
     `fail_operator_withdraw`],
  )

  #threat(
    [Fake or displaced Settings UTxO as reference input],
    [`settings.read` requires `has_nft_strict` with the fixed `(settings_policy, settings_token_name)` and `payment_credential == Script(settings_policy)`.],
    [`fail_operator_wrong_settings_nft`, \
     `fail_operator_wrong_settings_token_name`, \
     `fail_operator_settings_nft_with_extra_token`, \
     `fail_operator_settings_at_non_script_address`, \
     `fail_operator_missing_settings`],
  )
]

#sheet(10.95pt)[
  #text(16pt, weight: 500)[Threats, continued]

  #threat(
    [Paused or closed Settings traps the owner],
    [The owner `publish` branch and all of `withdraw` never read Settings.],
    [`success_owner_unregister_without_settings`, \
     `success_owner_publish_when_paused`, \
     `success_owner_paths_ignore_settings_at_non_script_address`, \
     `success_withdraw_with_exact_fee`],
  )

  #threat(
    [One fee output satisfies several accounts in one transaction],
    [The fee output must carry `InlineDatum(reward_account)`.],
    [`fail_withdraw_fee_wrong_account_tag`, \
     `fail_withdraw_fee_untagged`, \
     `fail_two_key_owner_accounts_cannot_share_fee_output`, \
     `success_two_accounts_cannot_share_single_fee_output`],
  )

  #threat(
    [A huge `fee_bps` blocks withdrawals],
    [`calculate_fee` clamps `fee_bps` to `1_000` (10%); a zero withdrawal needs no fee output.],
    [`success_withdraw_fee_bps_clamped`, \
     `success_withdraw_zero_without_fee_output`],
  )

  #threat(
    [A script owner's single withdrawal authorises several accounts],
    [Not stopped by `account`: `is_authorized` looks for `owner` anywhere in `tx.withdrawals` (withdraw-0). The owner script must constrain the transaction's certificates and withdrawals itself. Each withdrawing account still owes its own tagged fee output.],
    [`success_script_owner_authorises_two_accounts_with_separate_fees`, \
     `fail_script_owner_withdraw_without_owner_withdrawal`],
  )

  #related(<validator-rules>, <if-a-key-is-stolen>)
]

#sheet(11.8pt, leading: 0.67em, spacing: 1.05em)[
  == If a key is stolen <if-a-key-is-stolen>

  A thief with the *operator key* can move accounts only between pools already in
  their group, and only while Settings is not paused. That lasts until the admin
  replaces the operator or pauses Settings, which both wait `apply_delay` plus
  the proposal window, or closes Settings, which is immediate. The damage is
  bounded by the worst listed pool in the group for the affected epochs.

  A thief with the *admin key* can, after `apply_delay` plus the proposal window,
  install a hostile operator and replace every group with a hostile pool (for
  example one with a 100% margin). That redirects future staking rewards until
  each owner closes their account and moves their ADA away. The thief can also
  close Settings at once, which ends automation for good but loses no funds. The
  thief cannot move ADA, withdraw or redirect rewards already earned, raise fees
  or block exit.

  Owners cannot stay registered and opt out, because the hostile operator can
  move them back in the next block, and a delegation change takes about two
  epochs to settle. With a single shared admin key, overwriting the thief's
  proposals is an endless race. The real admin's only decisive move is to close
  Settings at once, which ends automatic re-delegation for existing accounts with
  no funds lost.

  *The delay cuts both ways.* Pausing and replacing the operator wait for
  `apply_delay` as well, so a longer delay protects owners against a stolen admin
  key but gives a stolen operator key longer to act. What really bounds operator
  damage is the quality of the curated group list, not the pause flag.

  = Limits and non-goals <limits>

  - No per-user pool whitelists on chain; accounts follow a curated `group`.
  - No DAO governance. An admin controls Settings; every change but closing
    waits for `apply_delay`.
  - On mainnet, Settings would need a multisig or script admin and a delay of at
    least one epoch (`432,000,000` ms). `settings-init` refuses a shorter delay;
    it does not check the admin.
  - No pooled liquidity; ADA stays at each user's own address.
  - A live operator can still pick the worst-performing pool in the `group`
    until the admin removes that pool or the owner leaves (closes the
    account and moves the ADA away).
  - `contracts-library-aiken` is pre-release and unaudited, and its
    `authorization` module is experimental.
]
