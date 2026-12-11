// The pages of the app, one per sidebar section, for each state: not connected, no account, account open, account closed.
import { useState } from 'react'
import type { ReactNode } from 'react'
import type { Account, ActivityItem, Delegation, Network, Pool, PoolGroup, SimPoolState, TxKind, WalletSession } from './api/types'
import { DEPOSIT_LOVELACE, FEE_BPS, MIN_STAKE_LOVELACE, MIN_WALLET_TO_OPEN, feeIsFloor, feeLabel, vigilFee, wholeAdaText } from './lib/fees'
import {
  DEFAULT_EPOCH_LENGTH_SEC, EPOCHS_PER_YEAR, annualisedReturn, compactAda, explorerAddressUrl, explorerTxUrl, formatAda, formatDate,
  formatEpochDuration, formatEpochRange, lastEpochBlocks, marginText, networkName, percent, rateText,
  relativeTime, shortHash, statusSentence,
} from './lib/format'
import { RewardsChart, Sparkbars, Sparkline } from './charts'
import { PoolLogo } from './PoolLogo'
import { Link } from './router'
import {
  Ada, AddressAnatomy, Button, Card, Chip, ExtLink, HealthChip, IconArrow, Loading, Meter, Notice, Permissions, TableSkeleton,
} from './ui'

export { Loading }

/* ---------- the pools of a group, in the operator's order ---------- */

const SIM_STATE_BUTTONS: readonly { state: SimPoolState; label: string }[] = [
  { state: 'healthy', label: 'Healthy' },
  { state: 'saturated', label: 'Saturated' },
  { state: 'retiring', label: 'Retiring' },
  { state: 'stopped', label: 'Stopped' },
]

export function PoolsTable({
  pools,
  currentId,
  isDevnet,
  onSetPoolState,
  busyPoolId,
}: {
  pools: Pool[]
  currentId?: string
  isDevnet?: boolean
  onSetPoolState?: (poolId: string, state: SimPoolState) => void
  busyPoolId?: string | null
}) {
  const current = pools.find((p) => p.id === currentId)
  const others = pools.filter((p) => p.id !== currentId)
  const nextId = currentId ? others.find((p) => p.health === 'healthy')?.id : undefined
  const rows = current ? [current, ...others] : others
  const span = pools[0]?.history.length ?? 0
  const showSim = Boolean(isDevnet && onSetPoolState)
  return (
    <div className="tablewrap">
      <table className={showSim ? 'pools has-sim' : 'pools'}>
        <thead>
          <tr>
            <th className="col-order">Order</th>
            <th>Pool</th>
            <th>Saturation</th>
            <th className="num">Margin</th>
            <th className="num col-fixed">Fixed cost</th>
            <th className="num col-pledge">Pledge</th>
            <th className="num col-blocks">Blocks, last epoch</th>
            <th className="num" title={span ? `Mean annualised delegator return over the last ${span} completed epochs` : 'Annualised delegator return'}>Annualised return</th>
            <th className="col-status">Status</th>
            {showSim && <th className="col-sim">Simulate</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => {
            const mine = p.id === currentId
            const order = others.indexOf(p) + 1
            const ann = annualisedReturn(p, span || 5)
            const curState: SimPoolState = p.simState ?? (p.health === 'saturated' ? 'saturated' : p.health === 'retiring' ? 'retiring' : p.health === 'ineligible' ? 'stopped' : 'healthy')
            const rowBusy = busyPoolId === p.id
            return (
              <tr key={p.id} className={mine ? 'is-current' : ''}>
                <td className="col-order" data-label="Order">
                  {mine ? <span className="current-dot" aria-label="Your pool" /> : <span className="order-n">{order}</span>}
                </td>
                <td className="col-pool">
                  <span className="pool-top">
                    <PoolLogo id={p.id} ticker={p.ticker} size={28} />
                    <span className="pool-ticker">{p.ticker}</span>
                    {mine && <Chip tone="accent">Your pool</Chip>}
                    {p.id === nextId && <Chip>Next in line</Chip>}
                  </span>
                  <span className="pool-name" title={p.name}>{p.name}</span>
                  {isDevnet && p.producing && <span className="pool-badge"><Chip tone="ok">Pays rewards on this devnet</Chip></span>}
                </td>
                <td data-label="Saturation">
                  <span className="satcell"><Meter value={p.saturation} /><span className="num">{percent(p.saturation)}%</span></span>
                </td>
                <td className="num" data-label="Margin">{marginText(p.margin)}</td>
                <td className="num col-fixed" data-label="Fixed cost"><span className="nowrap">{compactAda(p.fixedCost)} <span className="unit">ADA</span></span></td>
                <td className="num col-pledge" data-label="Pledge"><span className="nowrap">{compactAda(p.pledge)} <span className="unit">ADA</span></span></td>
                <td className="num col-blocks" data-label="Blocks, last epoch">{lastEpochBlocks(p)}</td>
                <td className="num col-return" data-label="Annualised return">
                  <span className="returncell">
                    <Sparkline
                      values={ann === null ? [] : p.history.map((h) => h.returnRate)}
                      label={ann === null ? 'No recent return data' : `Return per epoch over ${p.history.length} epochs`}
                    />
                    <span>{ann === null ? '—' : rateText(ann)}</span>
                  </span>
                </td>
                <td className="col-status" data-label="Status">
                  <HealthChip pool={p} />
                  {p.retiringEpoch && <span className="cell-sub">epoch {p.retiringEpoch}</span>}
                  {!p.retiringEpoch && p.ineligibleReason && <span className="cell-sub">{p.ineligibleReason}</span>}
                </td>
                {showSim && (
                  <td className="col-sim" data-label="Simulate">
                    {p.producing ? (
                      <div className="tabs sim-tabs" role="tablist" aria-label={`Simulate state for ${p.ticker}`}>
                        {SIM_STATE_BUTTONS.map((b) => (
                          <button
                            key={b.state}
                            type="button"
                            role="tab"
                            aria-selected={curState === b.state}
                            className={curState === b.state ? 'is-active' : ''}
                            disabled={rowBusy}
                            onClick={() => onSetPoolState?.(p.id, b.state)}
                          >
                            {b.label}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                )}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/* ---------- shared bits ---------- */

function Stat({ label, children, foot, action }: { label: string; children: ReactNode; foot?: ReactNode; action?: ReactNode }) {
  return (
    <section className="stat">
      <h2 className="stat-label">{label}</h2>
      <div className="stat-value">{children}</div>
      {foot && <div className="stat-foot">{foot}</div>}
      {action && <div className="stat-action">{action}</div>}
    </section>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div className="fact"><dt>{label}</dt><dd>{children}</dd></div>
}

function PoolFacts({ pool }: { pool: Pool }) {
  return (
    <dl className="facts">
      <Fact label="Saturation">
        <span className="satcell"><Meter value={pool.saturation} /><span>{percent(pool.saturation)}%</span></span>
      </Fact>
      <Fact label="Margin">{marginText(pool.margin)}</Fact>
      <Fact label="Fixed cost">{compactAda(pool.fixedCost)} <span className="unit">ADA per epoch</span></Fact>
      <Fact label="Pledge">{compactAda(pool.pledge)} <span className="unit">ADA</span></Fact>
      {pool.liveStake !== undefined && (
        <Fact label="Live stake">{compactAda(pool.liveStake)} <span className="unit">ADA</span></Fact>
      )}
      <Fact label="Blocks, last epoch">{lastEpochBlocks(pool)}</Fact>
    </dl>
  )
}

export interface Actions {
  tx: (kind: TxKind) => void
  open: (group: PoolGroup) => void
  connect: () => void
  /** a transaction is waiting for the network */
  busy: boolean
}

/* ---------- small pieces the pages share ---------- */

function useFigures(account: Account) {
  const r = account.rewardsLovelace
  const fee = vigilFee(r, account.feeBps, account.minFeeLovelace)
  const floor = feeIsFloor(r, account.feeBps, account.minFeeLovelace)
  const afterFee = r > fee ? r - fee : 0n
  const hist = account.rewardHistory
  const last = hist.slice(-6)
  const earned = last.reduce((s, e) => s + e.lovelace, 0n)
  const rate = account.lovelace > 0n ? Number(earned) / Number(account.lovelace) : 0
  const yearly = last.length ? rate * (EPOCHS_PER_YEAR / last.length) : 0
  const total = hist.reduce((s, e) => s + e.lovelace, 0n)
  return { r, fee, floor, afterFee, hist, last, earned, rate, yearly, total }
}

function MinStakeNotice({ account }: { account: Account }) {
  if (account.status !== 'open' || account.stakedLovelace >= MIN_STAKE_LOVELACE) return null
  const floor = wholeAdaText(MIN_STAKE_LOVELACE)
  if (account.stakedLovelace === 0n) {
    return (
      <Notice tone="info" title="No ADA staked yet">
        Deposit ADA to start earning. Vigil manages accounts with at least {floor} ADA.
      </Notice>
    )
  }
  return (
    <Notice tone="info" title={`Below ${floor} ADA`}>
      Vigil does not move this account until it reaches {floor} ADA. It still earns with its current pool.
    </Notice>
  )
}

function CardLink({ to, children }: { to: string; children: ReactNode }) {
  return <Link className="cardlink" to={to}>{children}<IconArrow size={14} /></Link>
}

function formatTickerList(tickers: readonly string[] | undefined, conj: 'and' | 'or'): string {
  const unique = [...new Set((tickers ?? []).filter(Boolean))]
  if (unique.length === 0) return ''
  if (unique.length === 1) return unique[0]!
  if (unique.length === 2) return `${unique[0]} ${conj} ${unique[1]}`
  return `${unique.slice(0, -1).join(', ')}, ${conj} ${unique[unique.length - 1]}`
}

function producingTickersFromGroups(groups: readonly PoolGroup[] | null | undefined, fromSetup?: readonly string[]): string[] {
  if (fromSetup && fromSetup.length > 0) return [...fromSetup]
  const seen = new Set<string>()
  for (const g of groups ?? []) {
    for (const p of g.pools) {
      if (p.producing && p.ticker) seen.add(p.ticker)
    }
  }
  return [...seen]
}

function rewardsFoot(account: Account, f: ReturnType<typeof useFigures>) {
  if (f.r === 0n) {
    return f.hist.length ? 'Nothing to withdraw right now. Rewards are added at the end of each epoch.' : 'The first rewards arrive 3 to 4 epochs after your first deposit.'
  }
  if (f.afterFee === 0n) return `Smaller than the ${formatAda(account.minFeeLovelace)} ADA minimum fee. They keep earning if you leave them.`
  return <><Ada lovelace={f.afterFee} /> after the {f.floor ? 'minimum fee' : `${account.feeBps / 100}% fee`}</>
}

function earnedLabel(n: number) {
  return n === 0 ? 'Earned, last 6 epochs' : n === 1 ? 'Earned, last epoch' : `Earned, last ${n} epochs`
}

function ActivityList({ items, network = 'preprod', isDevnet }: { items: ActivityItem[]; network?: Network; isDevnet?: boolean }) {
  return (
    <ul className="activity">
      {items.map((a) => (
        <li key={a.txHash}>
          <div className="activity-main">
            <span className="activity-move">
              <PoolLogo id={a.fromPoolId} ticker={a.from === 'None' ? undefined : a.from} size={20} />{a.from}
              <IconArrow size={14} />
              <PoolLogo id={a.toPoolId} ticker={a.to} size={20} />{a.to}
            </span>
            <span className="activity-reason">{a.reason}</span>
          </div>
          <div className="activity-meta">
            {a.epoch > 0 && <span>Epoch {a.epoch}</span>}
            {a.time && <span>{formatDate(a.time)}</span>}
            {isDevnet
              ? <span className="mono">{shortHash(a.txHash)}</span>
              : <ExtLink href={explorerTxUrl(a.txHash, network)}><span className="mono">{shortHash(a.txHash)}</span></ExtLink>}
          </div>
        </li>
      ))}
    </ul>
  )
}

function EpochRows({ hist, limit }: { hist: Account['rewardHistory']; limit?: number }) {
  const rows = [...hist].reverse().slice(0, limit)
  return (
    <div className="tablewrap">
      <table className="epochs">
        <thead><tr><th>Epoch</th><th>Pool</th><th className="num">Rewards, before the fee</th></tr></thead>
        <tbody>
          {rows.map((e) => (
            <tr key={e.epoch}>
              <td className="num-l">{e.epoch}</td>
              <td><span className="pool-ticker"><PoolLogo ticker={e.pool === '—' ? undefined : e.pool} size={20} />{e.pool}</span></td>
              <td className="num"><Ada lovelace={e.lovelace} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function ChartLegend({ account }: { account: Account }) {
  const hist = account.rewardHistory
  if (hist.length === 0) return null
  return (
    <span className="legend">
      <span><i className="swatch swatch-bar" />{account.pool.ticker}</span>
      {hist.some((h) => h.pool !== account.pool.ticker) && <span><i className="swatch swatch-past" />Earlier pools</span>}
    </span>
  )
}

/* ---------- /app: overview of an open account ---------- */

export function OverviewPage({
  session,
  account,
  activity,
  actions,
  isDevnet,
  producingTickers,
  onSetPoolState,
  busyPoolId,
}: {
  session: WalletSession
  account: Account
  activity: ActivityItem[]
  actions: Actions
  isDevnet?: boolean
  producingTickers?: readonly string[]
  onSetPoolState?: (poolId: string, state: SimPoolState) => void
  busyPoolId?: string | null
}) {
  const { pool, group } = account
  const producers = producingTickersFromGroups([group], producingTickers)
  const producerListAnd = formatTickerList(producers, 'and')
  const producerListOr = formatTickerList(producers, 'or')
  const f = useFigures(account)
  const { r, hist, last } = f
  const moved = account.advice.action === 'move'
  const empty = account.lovelace === 0n
  const lock = actions.busy ? 'Wait for the pending transaction' : undefined
  const nextPool = group.pools.find((p) => p.id !== pool.id && p.health === 'healthy')
  const lastEpoch = hist[hist.length - 1]
  const epochLen = account.epochLengthSec ?? DEFAULT_EPOCH_LENGTH_SEC
  const curSimState: SimPoolState =
    pool.simState ??
    (pool.health === 'saturated' ? 'saturated' : pool.health === 'retiring' ? 'retiring' : pool.health === 'ineligible' ? 'stopped' : 'healthy')
  const poolSimBusy = busyPoolId === pool.id

  return (
    <>
      <div className="stats">
        <Stat label="In your account"
          foot={
            empty
              ? 'Nothing deposited yet. Minimum deposit is 5 ADA.'
              : pool.outsideGroup
                ? (pool.id ? 'Delegated outside this group. Only your wallet can move it.' : 'Not delegated. Only your wallet can move it.')
                : <>Staked with {pool.ticker}. Only your wallet can move it.</>
          }
          action={
            <>
              <Button variant="primary" size="sm" disabled={actions.busy} title={lock} onClick={() => actions.tx('deposit')}>Deposit</Button>
              <Button size="sm" disabled={actions.busy || empty} title={lock} onClick={() => actions.tx('reclaim')}>Move ADA out</Button>
            </>
          }>
          <Ada lovelace={account.lovelace} className="ada-lg" />
        </Stat>
        <Stat label="Rewards available" foot={rewardsFoot(account, f)}
          action={<Button size="sm" disabled={actions.busy || f.afterFee === 0n} title={lock} onClick={() => actions.tx('withdraw')}>Withdraw</Button>}>
          <Ada lovelace={r} className="ada-lg" />
        </Stat>
        <Stat label="Current pool"
          foot={
            pool.outsideGroup
              ? (pool.id ? 'Not in this group' : 'Not delegated')
              : <span className="satcell satcell-wide"><Meter value={pool.saturation} /><span>{percent(pool.saturation)}% saturated</span></span>
          }
          action={<span className="stat-more"><span>{nextPool ? <>Next in line <b>{nextPool.ticker}</b></> : 'No other healthy pool'}</span><Link className="cardlink" to="/app/pools" aria-label="All pools in the group"><IconArrow size={14} /></Link></span>}>
          <span className="stat-pool">
            <PoolLogo id={pool.id} ticker={pool.outsideGroup ? undefined : pool.ticker} size={36} />
            <span className="stat-ticker">{pool.ticker}</span>
            <HealthChip pool={pool} />
          </span>
          <span className="stat-sub">{pool.outsideGroup ? <span className="mono">{pool.id || '—'}</span> : pool.name}</span>
        </Stat>
        <Stat label={earnedLabel(last.length)}
          foot={
            last.length === 0 ? 'No completed epochs yet.'
            : <>{rateText(f.rate, 3)} of your balance.</>
          }
          action={<span className="stat-more">
            <span>{lastEpoch ? <>Epoch {lastEpoch.epoch} <Ada lovelace={lastEpoch.lovelace} /></> : 'Paid each epoch'}</span>
            <Link className="cardlink" to="/app/rewards" aria-label="Rewards per epoch"><IconArrow size={14} /></Link>
          </span>}>
          <span className="stat-row">
            <Ada lovelace={f.earned} className="ada-lg" />
            {last.length > 2 && <Sparkbars values={last.map((e) => Number(e.lovelace))} label={`Rewards in the last ${last.length} epochs`} />}
          </span>
        </Stat>
      </div>

      <div className="row row-7-5 row-fill">
        <div className="col">
          <Card title="Your pool" sub={`${group.name} group, epoch ${account.currentEpoch}`} action={<CardLink to="/app/pools">All pools in the group</CardLink>}>
            <div className="poolhead">
              <PoolLogo id={pool.id} ticker={pool.outsideGroup ? undefined : pool.ticker} size={40} />
              <span className="poolhead-ticker">{pool.ticker}</span>
              <span className="poolhead-name">{pool.outsideGroup ? <span className="mono">{pool.id || 'Not delegated'}</span> : pool.name}</span>
            </div>
            {pool.outsideGroup ? (
              <p className="card-note">
                {pool.id
                  ? 'This pool is not in this group. No pool metrics are shown.'
                  : 'This account is not delegated to a stake pool.'}
              </p>
            ) : (
              <PoolFacts pool={pool} />
            )}
            <div className="why">
              <h3>{moved ? `Why Vigil would move your stake in epoch ${account.advice.epoch}` : 'Why Vigil keeps your stake here'}</h3>
              <p>
                {account.advice.reason}{' '}
                {moved
                  ? 'Rewards follow a pool change after 3 to 4 epochs.'
                  : `Checked in epoch ${account.advice.epoch}.`}
              </p>
            </div>
            <MinStakeNotice account={account} />
            {account.operatorPaused && (
              <Notice tone="warn" title="Vigil's operator is paused">
                Your stake will not be moved until it resumes. Your ADA and rewards are unaffected: you can still withdraw, move ADA out or close.
              </Notice>
            )}
          </Card>

          <Card title="Recent activity" sub="Published re-delegation records for this account" flush
            action={activity.length > 0 && <CardLink to="/app/activity">All activity</CardLink>}>
            {activity.length === 0
              ? <p className="empty">Vigil has not moved your stake yet.</p>
              : <ActivityList items={activity.slice(0, 2)} network={session.network} isDevnet={isDevnet} />}
          </Card>
        </div>
        <div className="col">
          {isDevnet && onSetPoolState && account.status === 'open' && !pool.outsideGroup && Boolean(pool.producing) && (
            <Card
              title="Make something happen to your pool"
              sub={`Simulate an incident on ${pool.ticker}. Vigil's operator checks every 15 seconds.`}
            >
              <div className="cardactions">
                <Button
                  size="sm"
                  variant={curSimState === 'stopped' ? 'primary' : 'secondary'}
                  disabled={poolSimBusy || curSimState === 'stopped'}
                  onClick={() => onSetPoolState(pool.id, 'stopped')}
                >
                  Stop producing blocks
                </Button>
                <Button
                  size="sm"
                  variant={curSimState === 'retiring' ? 'primary' : 'secondary'}
                  disabled={poolSimBusy || curSimState === 'retiring'}
                  onClick={() => onSetPoolState(pool.id, 'retiring')}
                >
                  Announce retirement
                </Button>
                <Button
                  size="sm"
                  variant={curSimState === 'saturated' ? 'primary' : 'secondary'}
                  disabled={poolSimBusy || curSimState === 'saturated'}
                  onClick={() => onSetPoolState(pool.id, 'saturated')}
                >
                  Push over 90% saturation
                </Button>
                {curSimState !== 'healthy' && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={poolSimBusy}
                    onClick={() => onSetPoolState(pool.id, 'healthy')}
                  >
                    Reset to healthy
                  </Button>
                )}
              </div>
              <p className="card-note">
                Block counts come from the chain; only saturation, return estimates, and incidents on producing pools are simulated.{' '}
                {producerListAnd
                  ? `${producerListAnd} run real block-producing nodes and pay real rewards.`
                  : 'Pools marked "Pays rewards on this devnet" run real block-producing nodes and pay real rewards.'}
              </p>
            </Card>
          )}
          <Card title="Rewards per epoch" sub={hist.length ? `Before the fee. Epochs ${hist[0].epoch} to ${hist[hist.length - 1].epoch}.` : 'Before the fee.'}
            flush={hist.length > 0 && hist.length < 3}
            action={hist.length > 0 && <CardLink to="/app/rewards">Rewards</CardLink>}>
            {hist.length === 0
              ? (
                <p className="empty">
                  {r > 0n
                    ? 'Total withdrawable rewards are shown above; per-epoch reward history is not available yet.'
                    : isDevnet
                      ? `No rewards yet. The first rewards arrive 3 to 4 epochs (${formatEpochRange(3, 4, epochLen)}) after your first deposit on a reward-paying pool${producerListOr ? ` (${producerListOr})` : ''}.`
                      : `No rewards yet. The first rewards arrive 3 to 4 epochs (${formatEpochRange(3, 4, epochLen)}) after your first deposit.`}
                </p>
              )
              : hist.length < 3 ? <EpochRows hist={hist} />
              : (
                <>
                  <RewardsChart history={hist} activity={activity} currentPool={pool.ticker} height={300} />
                  <ChartLegend account={account} />
                </>
              )}
          </Card>

          <Card title="Account address" sub="Where your ADA is and who controls it" action={<CardLink to="/app/account">Account</CardLink>}>
            <AddressAnatomy address={account.address} network={session.network} compact isDevnet={isDevnet} />
            <dl className="kv kv-tight">
              <div><dt>Refundable deposit, returned when you close</dt><dd><Ada lovelace={account.depositLovelace} /></dd></div>
              <div><dt>In your wallet ({session.walletName})</dt><dd><Ada lovelace={session.lovelace} /></dd></div>
            </dl>
          </Card>
        </div>
      </div>
    </>
  )
}

/* ---------- /app/pools ---------- */

const STATUS_KEY: { tone: 'ok' | 'warn' | 'alert' | 'bad'; word: string; text: string }[] = [
  { tone: 'ok', word: 'Healthy', text: 'Producing blocks, pledge met, below 90% saturation, no retirement announced.' },
  { tone: 'warn', word: 'Saturated', text: 'At or above 90% saturation. Pools above the cap earn less per ADA staked.' },
  { tone: 'warn', word: 'Ineligible', text: 'Missed its declared pledge or produced zero blocks in recent epochs.' },
  { tone: 'alert', word: 'Retiring', text: 'Retirement announced for a set epoch. Rewards stop after it.' },
  { tone: 'bad', word: 'Retired', text: 'No longer a pool. Stake left with it earns nothing.' },
]

export function PoolsPage({
  groups,
  currentId,
  myGroupId,
  walletPool,
  isDevnet,
  cooldownEpochs,
  producingTickers,
  onSetPoolState,
  busyPoolId,
}: {
  groups: PoolGroup[] | null
  currentId?: string
  myGroupId?: string
  walletPool?: boolean
  isDevnet?: boolean
  cooldownEpochs?: number
  producingTickers?: readonly string[]
  onSetPoolState?: (poolId: string, state: SimPoolState) => void
  busyPoolId?: string | null
}) {
  const home = myGroupId ?? groups?.find((g) => g.pools.some((p) => p.id === currentId))?.id
  const [groupId, setGroupId] = useState<string | undefined>(undefined)
  const group = groups?.find((g) => g.id === (groupId ?? home)) ?? groups?.[0]
  const marked = group && group.pools.some((p) => p.id === currentId) ? currentId : undefined
  const activeCooldown = cooldownEpochs ?? (isDevnet ? 1 : 3)
  const producerListAnd = formatTickerList(producingTickersFromGroups(groups, producingTickers), 'and')
  return (
    <>
      <div className="pagehead">
        <p className="pagehead-text">
          The pools Vigil watches, by group, ranked by eligibility and recent annualised delegator return.
          Vigil moves stake when the current pool becomes ineligible, or when another eligible pool beats it by more than 5% relative after a {activeCooldown}-epoch cool-down.
        </p>
        {groups && (
          <div className="tabs" role="tablist" aria-label="Pool group">
            {groups.map((g) => (
              <button type="button" role="tab" key={g.id} aria-selected={g.id === group?.id}
                className={g.id === group?.id ? 'is-active' : ''} onClick={() => setGroupId(g.id)}>
                {g.name}<span>{g.pools.length}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {isDevnet && (
        <Notice tone="info" title="Devnet: pool numbers are simulated">
          Block counts and registrations come from the chain for all pools; only saturation, return estimates, and incidents on the producing pools are simulated.{' '}
          {producerListAnd
            ? `${producerListAnd} run real block-producing nodes and pay real rewards.`
            : 'Pools marked "Pays rewards on this devnet" run real block-producing nodes and pay real rewards.'}
        </Notice>
      )}

      <Card flush
        title={group ? `${group.name} pools` : 'Pools'}
        sub={group ? group.rule : 'Loading pools'}
        action={group && group.id === myGroupId ? <Chip tone="accent">Your group</Chip> : undefined}>
        {group ? (
          <PoolsTable
            pools={group.pools}
            currentId={marked}
            isDevnet={isDevnet}
            onSetPoolState={onSetPoolState}
            busyPoolId={busyPoolId}
          />
        ) : <TableSkeleton />}
        {group && marked && walletPool && <p className="tablenote">"Your pool" marks the pool your wallet delegates to today.</p>}
      </Card>

      <Card title="What the status means" sub={isDevnet ? 'From on-chain blocks and registrations, plus simulated saturation and incidents on producing pools' : 'From on-chain data for the current epoch'}>
        <dl className="statuskey">
          {STATUS_KEY.map((s) => (
            <div key={s.word}><dt><Chip tone={s.tone} dot>{s.word}</Chip></dt><dd>{s.text}</dd></div>
          ))}
        </dl>
      </Card>
    </>
  )
}

/* ---------- /app/rewards ---------- */

export function RewardsPage({
  account,
  activity,
  actions,
  isDevnet,
  producingTickers,
}: {
  account: Account
  activity: ActivityItem[]
  actions: Actions
  isDevnet?: boolean
  producingTickers?: readonly string[]
}) {
  const f = useFigures(account)
  const { r, hist, last } = f
  const closed = account.status === 'closed'
  const lock = actions.busy ? 'Wait for the pending transaction' : undefined
  const epochLen = account.epochLengthSec ?? DEFAULT_EPOCH_LENGTH_SEC
  const producerListOr = formatTickerList(producingTickersFromGroups([account.group], producingTickers), 'or')
  return (
    <>
      <div className="stats stats-3">
        <Stat label="Rewards available" foot={closed ? 'Withdrawn when the account was closed.' : rewardsFoot(account, f)}
          action={!closed && <Button variant="primary" size="sm" disabled={actions.busy || f.afterFee === 0n} title={lock} onClick={() => actions.tx('withdraw')}>Withdraw</Button>}>
          <Ada lovelace={r} className="ada-lg" />
        </Stat>
        <Stat label={earnedLabel(last.length)}
          foot={
            last.length === 0 ? 'No completed epochs yet.'
            : closed ? 'Before the fee.'
            : <>{rateText(f.rate, 3)} of your balance.</>
          }>
          <Ada lovelace={f.earned} className="ada-lg" />
        </Stat>
        <Stat label={hist.length ? `Earned, epochs ${hist[0].epoch} to ${hist[hist.length - 1].epoch}` : 'Total earned'}
          foot={hist.length ? `Before the fee, over ${hist.length} ${hist.length === 1 ? 'epoch' : 'epochs'}.` : 'Since opening, before the fee.'}>
          <Ada lovelace={f.total} className="ada-lg" />
        </Stat>
      </div>

      <div className="row row-8-4">
        <div className="col">
          {hist.length >= 3 && (
            <Card title="Rewards per epoch" sub={`Before the fee. An epoch lasts ${formatEpochDuration(1, epochLen)}.`} action={<ChartLegend account={account} />}>
              <RewardsChart history={hist} activity={activity} currentPool={account.pool.ticker} />
            </Card>
          )}
          <Card title="By epoch" sub="Newest first" flush>
            {hist.length === 0
              ? (
                <p className="empty">
                  {r > 0n
                    ? 'Total withdrawable rewards are shown above; per-epoch reward history is not available yet.'
                    : isDevnet
                      ? `No rewards yet. The first rewards arrive 3 to 4 epochs (${formatEpochRange(3, 4, epochLen)}) after your first deposit on a reward-paying pool${producerListOr ? ` (${producerListOr})` : ''}.`
                      : `No rewards yet. The first rewards arrive 3 to 4 epochs (${formatEpochRange(3, 4, epochLen)}) after your first deposit.`}
                </p>
              )
              : <EpochRows hist={hist} />}
          </Card>
        </div>
        <div className="col">
          {!closed && (
            <Card title="Withdrawing now" sub="Rewards go to your wallet, not back into the account">
              <dl className="kv">
                <div><dt>Rewards available</dt><dd><Ada lovelace={r} /></dd></div>
                <div><dt>{feeLabel(account.feeBps, f.floor)}</dt><dd>{r === 0n ? <Ada lovelace={0n} /> : <Ada lovelace={f.fee} sign="−" />}</dd></div>
                <div className="kv-total"><dt>You receive, before the network fee</dt><dd><Ada lovelace={f.afterFee} /></dd></div>
              </dl>
              {r > 0n && f.afterFee === 0n && (
                <p className="card-note">These rewards are smaller than the minimum fee, so withdrawing now would leave nothing. They stay yours and keep earning.</p>
              )}
            </Card>
          )}
          <Card title="How the fee works">
            <ul className="plainlist">
              <li>{account.feeBps / 100}% of the rewards you withdraw, rounded up to the next lovelace.</li>
              <li>A non-zero fee below the ledger&apos;s minimum output ({formatAda(account.minFeeLovelace)} ADA) is raised to that minimum. Withdrawing nothing is free.</li>
              <li>Withdrawing rewards is authorised by your key through the account script; the operator can never withdraw.</li>
              <li>No Vigil fee on deposits, moving ADA out, or re-delegation.</li>
            </ul>
          </Card>
        </div>
      </div>
    </>
  )
}

/* ---------- /app/activity ---------- */

export function ActivityPage({ account, activity, network = 'preprod', isDevnet }: { account: Account; activity: ActivityItem[]; network?: Network; isDevnet?: boolean }) {
  const epochLen = account.epochLengthSec ?? DEFAULT_EPOCH_LENGTH_SEC
  return (
    <div className="row row-8-4">
      <Card title="Re-delegations" sub="Re-delegation records published for your account" flush>
        {activity.length === 0
          ? <p className="empty">Vigil has not moved your stake yet.</p>
          : <ActivityList items={activity} network={network} isDevnet={isDevnet} />}
      </Card>
      <div className="col">
        <Card title="What is listed here">
          <p className="prose">
            Re-delegation records published on chain under Vigil&apos;s metadata label (84445) that name this account in the {account.group.name} group. Each record names the pool left, the pool chosen and the reason{isDevnet ? '.' : '; use the transaction link to check the on-chain re-delegation.'}
          </p>
          <p className="prose">
            Your own deposits, withdrawals and moves are signed by your wallet. They are in your wallet&apos;s history and on the explorer.
          </p>
          {!isDevnet && <ExtLink href={explorerAddressUrl(account.address, network)}>Account address on the explorer</ExtLink>}
        </Card>
        <Card title="After a move">
          <p className="prose">Rewards follow a pool change after 3 to 4 epochs ({formatEpochRange(3, 4, epochLen)}). Until then the earlier pool&apos;s rewards keep arriving.</p>
        </Card>
      </div>
    </div>
  )
}

/* ---------- /app/account ---------- */

export function AccountPage({ session, account, actions, isDevnet }: { session: WalletSession; account: Account; actions: Actions; isDevnet?: boolean }) {
  const empty = account.lovelace === 0n
  const lock = actions.busy ? 'Wait for the pending transaction' : undefined
  return (
    <div className="row row-7-5">
      <div className="col">
        <Card title="Account address" sub="One address, two parts. Deposits go here.">
          <AddressAnatomy address={account.address} network={session.network} isDevnet={isDevnet} />
        </Card>
        <Card title="What Vigil can and cannot do">
          <Permissions />
        </Card>
        <Notice tone="info" title="Your wallet may not show this ADA">
          Some wallets only list ADA at their own stake key. It is still yours: this page and any explorer show it, and only your wallet can move it.
        </Notice>
      </div>
      <div className="col">
        <Card title="Balances">
          <dl className="kv">
            <div><dt>In your account</dt><dd><Ada lovelace={account.lovelace} /></dd></div>
            <div><dt>Rewards available</dt><dd><Ada lovelace={account.rewardsLovelace} /></dd></div>
            <div><dt>Refundable deposit</dt><dd><Ada lovelace={account.depositLovelace} /></dd></div>
            <div><dt>In your wallet ({session.walletName})</dt><dd><Ada lovelace={session.lovelace} /></dd></div>
            <div><dt>Pool group</dt><dd>{account.group.name}</dd></div>
            <div>
              <dt>Current pool</dt>
              <dd>
                <PoolLogo id={account.pool.id} ticker={account.pool.outsideGroup ? undefined : account.pool.ticker} size={20} />
                <span className="pool-ticker">{account.pool.outsideGroup ? (account.pool.id || 'None') : account.pool.ticker}</span>
                {account.pool.outsideGroup && account.pool.id && <span className="muted"> (not in this group)</span>}
              </dd>
            </div>
            <div><dt>Vigil fee</dt><dd>{account.feeBps / 100}% of withdrawn rewards</dd></div>
          </dl>
          <MinStakeNotice account={account} />
          <div className="cardactions">
            <Button variant="primary" disabled={actions.busy} title={lock} onClick={() => actions.tx('deposit')}>Deposit</Button>
            <Button disabled={actions.busy || empty} title={lock} onClick={() => actions.tx('reclaim')}>Move ADA out</Button>
          </div>
        </Card>
        <Card title="Close account" sub="Leaving takes two transactions. Your wallet signs both alone.">
          <ol className="steps">
            <li>
              <strong>Close.</strong> Withdraws any remaining rewards with the fee, returns the {wholeAdaText(account.depositLovelace)} ADA deposit and ends Vigil's permission.
            </li>
            <li>
              <strong>Move your ADA out.</strong> It stays at the account address, unstaked, until you send it to your wallet.
            </li>
          </ol>
          <div className="cardactions">
            <Button size="sm" disabled={actions.busy} title={lock} onClick={() => actions.tx('close')}>Close account</Button>
          </div>
        </Card>
      </div>
    </div>
  )
}

/* ---------- not connected ---------- */

const CONNECT_TEXT: Record<string, [string, string]> = {
  overview: ['Connect a wallet to see your account', 'Vigil shows where your ADA is staked, whether that pool is healthy and what you have earned.'],
  rewards: ['Connect a wallet to see your rewards', 'What your account has earned each epoch, and what withdrawing would cost.'],
  activity: ['Connect a wallet to see activity', 'Every time Vigil moved your stake, with the reason and the transaction.'],
  account: ['Connect a wallet to see your account', 'Your account address, what Vigil is allowed to do with it, and how to leave.'],
}

export function ConnectPanel({ page, groups, groupsError, onRetryGroups, actions }: {
  page: string; groups: PoolGroup[] | null; groupsError?: string | null; onRetryGroups?: () => void; actions: Actions
}) {
  const [title, text] = CONNECT_TEXT[page] ?? CONNECT_TEXT.overview
  return (
    <div className={page === 'overview' ? 'row row-7-5' : 'narrow'}>
      <section className="card connectpanel">
        <h2>{title}</h2>
        <p>{text}</p>
        <p className="muted">Connecting shares your address and balance with this page. Nothing moves until you sign a transaction in your wallet.</p>
        <div className="connectpanel-actions">
          <Button variant="primary" size="lg" onClick={actions.connect}>Connect wallet</Button>
          <Link className="cardlink" to="/">What is Vigil?<IconArrow size={14} /></Link>
        </div>
      </section>
      {page === 'overview' && (
        <Card title="Pool groups" sub="You pick one when you open an account" flush action={<CardLink to="/app/pools">View pools</CardLink>}>
          {groups ? (
            <ul className="grouplist">
              {groups.map((g) => (
                <li key={g.id}>
                  <span className="group-main"><strong>{g.name}</strong><span>{g.rule}</span></span>
                  <span className="group-meta"><span>{g.pools.length} pools</span></span>
                </li>
              ))}
            </ul>
          ) : groupsError ? (
            <div className="empty">
              <p>{groupsError}</p>
              {onRetryGroups && (
                <div className="cardactions" style={{ marginTop: 12 }}>
                  <Button size="sm" onClick={onRetryGroups}>Try again</Button>
                </div>
              )}
            </div>
          ) : <TableSkeleton />}
        </Card>
      )}
    </div>
  )
}

/* ---------- connected, no account: the other pages ---------- */

const NEED_TEXT: Record<string, [string, string]> = {
  rewards: ['No rewards yet', 'Rewards appear here once you have a Vigil account with ADA in it. The first arrive 3 to 4 epochs after your first deposit.'],
  activity: ['No activity yet', 'When you have an account, every move Vigil makes is listed here with its reason.'],
  account: ['You have no Vigil account', 'Opening one costs a refundable 2 ADA deposit and moves none of your ADA.'],
}

export function NeedAccount({ page }: { page: string }) {
  const [title, text] = NEED_TEXT[page] ?? NEED_TEXT.account
  return (
    <div className="narrow">
      <section className="card connectpanel">
        <h2>{title}</h2>
        <p>{text}</p>
        <div className="connectpanel-actions">
          <Link className="btn btn-primary btn-md" to="/app">Open account</Link>
          <Link className="cardlink" to="/app/pools">See the pools<IconArrow size={14} /></Link>
        </div>
      </section>
    </div>
  )
}

/* ---------- account closed, ADA still at the address ---------- */

export function Closed({ session, account, actions, isDevnet }: { session: WalletSession; account: Account; actions: Actions; isDevnet?: boolean }) {
  return (
    <div className="narrow">
      <Card title="Your account is closed" sub="Vigil no longer controls anything.">
        <div className="closed-figure">
          <span className="stat-label">Still at your account address</span>
          <Ada lovelace={account.lovelace} className="ada-xl" />
        </div>
        <Notice tone="warn" title="This ADA earns nothing while it stays here">
          It is yours, and only your wallet can move it. Moving it is one transaction signed by {session.walletName} alone.
        </Notice>
        <AddressAnatomy address={account.address} network={session.network} closed isDevnet={isDevnet} />
        <div className="closed-actions">
          <Button variant="primary" size="lg" disabled={actions.busy} onClick={() => actions.tx('reclaim')}>Move ADA to your wallet</Button>
          <span className="muted">In your wallet now: <Ada lovelace={session.lovelace} /></span>
        </div>
      </Card>
    </div>
  )
}

/* ---------- connected, no account ---------- */

/** The account starts in the wallet's own pool when that is an eligible member of the group; otherwise in the highest-return eligible pool. */
export function startPool(group: PoolGroup, walletPool: Pool | null): Pool | undefined {
  const own = walletPool ? group.pools.find((p) => p.id === walletPool.id && p.health === 'healthy') : undefined
  if (own) return own
  let best: Pool | undefined
  let bestReturn = -Infinity
  for (const p of group.pools) {
    if (p.health !== 'healthy') continue
    const r = annualisedReturn(p)
    const score = r !== null && Number.isFinite(r) ? r : -Infinity
    if (!best || score > bestReturn) {
      best = p
      bestReturn = score
    }
  }
  return best
}

export function NoAccount({ session, delegation, groups, actions, epochLengthSec }: {
  session: WalletSession; delegation: Delegation; groups: PoolGroup[]; actions: Actions; epochLengthSec?: number
}) {
  const [groupId, setGroupId] = useState(groups[0]?.id)
  const group = groups.find((g) => g.id === groupId) ?? groups[0]
  const pool = delegation.pool
  const tooPoor = session.lovelace < MIN_WALLET_TO_OPEN
  const start = group && startPool(group, pool)
  const epochLen = epochLengthSec ?? delegation.epochTiming?.epochLengthSec ?? DEFAULT_EPOCH_LENGTH_SEC
  return (
    <div className="row row-5-7">
      <div className="col">
        <Card title="Your wallet's delegation" sub={`Checked ${relativeTime(delegation.checkedAt)}, epoch ${delegation.currentEpoch}`}
          action={<HealthChip pool={pool} />}>
          {pool ? (
            <>
              <div className="poolhead">
                <PoolLogo id={pool.id} ticker={pool.outsideGroup ? undefined : pool.ticker} size={40} />
                <span className="poolhead-ticker">{pool.ticker}</span>
                <span className="poolhead-name">{pool.name}</span>
              </div>
              <p className={`verdict verdict-${pool.health}`}>{statusSentence(pool, delegation.currentEpoch, epochLen)}</p>
              <PoolFacts pool={pool} />
            </>
          ) : (
            <p className="verdict verdict-retired">{statusSentence(null, delegation.currentEpoch)}</p>
          )}
          <dl className="kv kv-tight">
            <div><dt>In this wallet ({session.walletName})</dt><dd><Ada lovelace={session.lovelace} /></dd></div>
          </dl>
          {pool && (
            <p className="card-note">
              Nobody is watching this for you. If the pool retires or stops producing blocks, your rewards stop until you notice and re-delegate.
            </p>
          )}
        </Card>
      </div>

      <Card title="Open a Vigil account" sub="Vigil watches your pool and re-delegates inside the group you pick. It can never move your ADA."
        action={<CardLink to="/app/pools">Compare the pools</CardLink>}>
        <fieldset className="groups">
          <legend>Pool group</legend>
          {groups.map((g) => {
            const first = startPool(g, pool)
            return (
              <label key={g.id} className={`group${g.id === group?.id ? ' is-selected' : ''}`}>
                <input type="radio" name="group" checked={g.id === group?.id} onChange={() => setGroupId(g.id)} />
                <span className="group-main">
                  <strong>{g.name}</strong>
                  <span>{g.rule}</span>
                </span>
                <span className="group-meta">
                  <span>{g.pools.length} pools</span>
                  <span>{first ? <>starts in <PoolLogo id={first.id} ticker={first.ticker} size={20} />{first.ticker}</> : 'No eligible pool'}</span>
                </span>
              </label>
            )
          })}
        </fieldset>
        <p className="startnote">
          {group && start ? (
            <>Your account would start in <strong>{start.ticker}</strong>{start.id === pool?.id ? ', the pool your wallet already uses' : `, the highest-return eligible pool in ${group.name}`}.</>
          ) : group ? (
            <>No eligible pool in <strong>{group.name}</strong>. Choose another group or wait for a pool to become eligible.</>
          ) : 'No pool groups are available.'}
        </p>
        <Permissions />
        <div className="openbar">
          <p>
            Costs a refundable <strong>{wholeAdaText(DEPOSIT_LOVELACE)} ADA</strong> deposit plus the network fee. Opening moves none of your ADA.
            The fee is {FEE_BPS / 100}% of rewards, taken only when you withdraw them.
            Vigil&apos;s operator moves accounts with at least {wholeAdaText(MIN_STAKE_LOVELACE)} ADA.
          </p>
          <Button variant="primary" size="lg" disabled={!start || tooPoor || actions.busy} onClick={() => { if (group && start) actions.open(group) }}>Open account</Button>
        </div>
        {tooPoor && (
          <Notice tone="warn" title="Not enough ADA in this wallet">
            Opening needs about {wholeAdaText(MIN_WALLET_TO_OPEN)} ADA: the {wholeAdaText(DEPOSIT_LOVELACE)} ADA deposit and the network fee. This wallet has {formatAda(session.lovelace)} ADA.
          </Notice>
        )}
      </Card>
    </div>
  )
}

/* ---------- wrong network, setup states, loading, error ---------- */

export function NotDeployed({ network }: { network: Network }) {
  return (
    <div className="narrow">
      <Card title={`Vigil is not deployed on ${network} yet`}>
        <p className="lead">
          This build carries placeholder deployment details in <code>frontend/src/deployment.json</code>. Once Settings is launched on {network} and its parameters are filled in, the app will connect automatically.
        </p>
        <p className="muted">
          Run <code>just dev</code> from the repository root to start Vigil locally on a devnet with no wallet extension and no provider key.
        </p>
      </Card>
    </div>
  )
}

export function MissingProvider({ network, onConfigure }: { network: Network; onConfigure: () => void }) {
  return (
    <div className="narrow">
      <Card title="Configure a chain provider">
        <p className="lead">
          Run <code>just dev</code> to run everything locally on a devnet with no wallet extension and no provider key. To connect to {network}, add a Demeter API key, a {networkName(network)} Blockfrost project id, or Koios (public tier works without a token).
        </p>
        <p className="muted">Your key is stored only in this browser&apos;s local storage.</p>
        <div className="closed-actions">
          <Button variant="primary" size="md" onClick={onConfigure}>Configure provider</Button>
        </div>
      </Card>
    </div>
  )
}

export function WrongNetwork({ session, expectedNetwork = 'preprod', onDisconnect }: { session: WalletSession; expectedNetwork?: Network; onDisconnect: () => void }) {
  return (
    <div className="narrow">
      <Card title={`Switch your wallet to ${expectedNetwork}`}>
        <p className="lead">
          {session.walletName} is on {session.network}. This Vigil deployment runs on {expectedNetwork} only.
        </p>
        <p className="muted">Change the network in your wallet's settings, then connect again.</p>
        <div className="closed-actions"><Button onClick={onDisconnect}>Disconnect</Button></div>
      </Card>
    </div>
  )
}

export function LoadError({ title = 'Vigil could not load your account', message, onRetry }: {
  title?: string; message: string; onRetry: () => void
}) {
  const clean = message.endsWith('.') ? message : `${message}.`
  return (
    <div className="narrow">
      <Card title={title}>
        <p className="lead">Your ADA is not affected. It is on chain at your own address whether or not this page loads.</p>
        <p className="muted">Reason given: {clean}</p>
        <div className="closed-actions"><Button variant="primary" onClick={onRetry}>Try again</Button></div>
      </Card>
    </div>
  )
}
