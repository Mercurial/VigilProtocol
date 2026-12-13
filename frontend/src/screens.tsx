// The pages of the app, one per sidebar section, for each state: not connected, no account, account open, account closed.
import { useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { Account, ActivityItem, Delegation, Network, Pool, PoolGroup, TxKind, WalletSession } from './api/types'
import { providerRecoveryMessage, saveDemeterKey } from './api/provider'
import { DEPOSIT_LOVELACE, MIN_STAKE_LOVELACE, MIN_WALLET_TO_OPEN, feeIsFloor, feeLabel, openFeeText, vigilFee, wholeAdaText } from './lib/fees'
import {
  EPOCHS_PER_YEAR, annualisedReturn, compactAda, explorerAddressUrl, explorerTxUrl, formatAda, formatDate, formatPoolCount,
  marginText, networkName, percent, rateText, relativeTime, reportedBlocks, shortHash, targetNetworkName,
} from './lib/format'
import { RewardsChart, Sparkbars, Sparkline } from './charts'
import { PoolLogo } from './PoolLogo'
import { Link } from './router'
import { defaultGroup, isAutomaticGroup, startPool } from './lib/poolChoices'
import {
  Ada, AddressAnatomy, Button, Card, Chip, ExtLink, HealthChip, IconArrow, LinkButton, Loading, Meter, Notice, Permissions, TableSkeleton, TxDetails,
} from './ui'

export { Loading, startPool }

/* ---------- the pools of a group, in the operator's order ---------- */

export function PoolsTable({
  pools,
  currentId,
}: {
  pools: Pool[]
  currentId?: string
}) {
  const current = pools.find((p) => p.id === currentId)
  const others = pools.filter((p) => p.id !== currentId)
  const ranked = others.filter((p) => p.producing !== false)
  const nextId = currentId ? ranked.find((p) => p.health === 'healthy')?.id : undefined
  const rows = current ? [current, ...others] : others
  const span = pools[0]?.history.length ?? 0
  return (
    <div className="tablewrap">
      <table className="pools">
        <thead>
          <tr>
            <th className="col-order">Order</th>
            <th>Pool</th>
            <th>Saturation</th>
            <th className="num">Margin</th>
            <th className="num col-fixed">Fixed cost</th>
            <th className="num col-pledge">Pledge</th>
            <th className="num col-blocks" title="Blocks in the latest reported epoch">Blocks<span className="th-sub">latest report</span></th>
            <th className="num" title={span ? `Yearly return to delegators, mean of the last ${span} epochs` : 'Yearly return to delegators'}>Return<span className="th-sub">est. yearly</span></th>
            <th className="col-status">Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => {
            const mine = p.id === currentId
            const idle = p.producing === false
            const order = ranked.indexOf(p) + 1
            const reason = p.retiringEpoch ? undefined : p.ineligibleReason
            const ann = idle ? null : annualisedReturn(p, span || 5)
            const blocks = reportedBlocks(p)
            return (
              <tr key={p.id} className={`${mine ? 'is-current' : ''}${idle ? ' is-idle' : ''}`.trim()} data-producing={!idle}>
                <td className="col-order" data-label="Order">
                  {mine ? <span className="current-dot" aria-label="Your pool" /> : idle ? '–' : <span className="order-n">{order}</span>}
                </td>
                <td className="col-pool">
                  <span className="pool-top">
                    <PoolLogo id={p.id} ticker={p.ticker} size={28} />
                    <span className="pool-ticker">{p.ticker}</span>
                    {mine && <Chip tone="accent">Your pool</Chip>}
                    {p.id === nextId && <Chip>Next in line</Chip>}
                  </span>
                  <span className="pool-name" title={p.name}>{p.name}</span>
                </td>
                <td data-label="Saturation">
                  <span className="satcell"><Meter value={p.saturation} /><span className="num">{percent(p.saturation)}%</span></span>
                </td>
                <td className="num" data-label="Margin">{marginText(p.margin)}</td>
                <td className="num col-fixed" data-label="Fixed cost"><span className="nowrap">{compactAda(p.fixedCost)} <span className="unit">ADA</span></span></td>
                <td className="num col-pledge" data-label="Pledge"><span className="nowrap">{compactAda(p.pledge)} <span className="unit">ADA</span></span></td>
                <td className="num col-blocks" data-label={blocks.label} title={blocks.label}>{blocks.value}</td>
                <td className="num col-return" data-label="Est. yearly return">
                  {idle ? <span role="img" aria-label="No recent return data">–</span> : (
                    <span className="returncell">
                      <Sparkline
                        values={ann === null ? [] : p.history.map((h) => h.returnRate)}
                        label={ann === null ? 'No recent return data' : `Return per epoch over ${p.history.length} epochs`}
                      />
                      <span>{ann === null ? '—' : rateText(ann)}</span>
                    </span>
                  )}
                </td>
                <td className="col-status" data-label="Status" title={idle ? reason : undefined}>
                  {idle ? <Chip dot>No blocks</Chip> : <HealthChip pool={p} />}
                  {p.retiringEpoch && <span className="cell-sub">epoch {p.retiringEpoch}</span>}
                  {reason && <span className={idle ? 'sr-only' : 'cell-sub'}>{reason}</span>}
                </td>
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

function Fact({ label, children }: { label: ReactNode; children: ReactNode }) {
  return <div className="fact"><dt>{label}</dt><dd>{children}</dd></div>
}

function SimTag() {
  return <span className="simtag">Simulated</span>
}

function PoolFacts({ pool, isDevnet }: { pool: Pool; isDevnet?: boolean }) {
  const blocks = reportedBlocks(pool)
  return (
    <dl className="facts">
      <Fact label={<>Saturation{isDevnet && <> <SimTag /></>}</>}>
        <span className="satcell"><Meter value={pool.saturation} /><span>{percent(pool.saturation)}%</span></span>
      </Fact>
      <Fact label="Margin">{marginText(pool.margin)}</Fact>
      <Fact label="Fixed cost">{compactAda(pool.fixedCost)} <span className="unit">ADA per epoch</span></Fact>
      <Fact label="Pledge">{compactAda(pool.pledge)} <span className="unit">ADA</span></Fact>
      {pool.liveStake !== undefined && (
        <Fact label="Live stake">{compactAda(pool.liveStake)} <span className="unit">ADA</span></Fact>
      )}
      <Fact label={blocks.label}>{blocks.value}</Fact>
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
      <Notice tone="info" title="Nothing staked yet">
        Deposit {floor} ADA or more and Vigil manages it.
      </Notice>
    )
  }
  return (
    <Notice tone="info" title={`Below ${floor} ADA`}>
      It still earns. Vigil moves stake from {floor} ADA.
    </Notice>
  )
}

function CardLink({ to, children }: { to: string; children: ReactNode }) {
  return <Link className="cardlink" to={to}>{children}<IconArrow size={14} /></Link>
}

function rewardsFoot(account: Account, f: ReturnType<typeof useFigures>) {
  if (f.r === 0n) {
    return f.hist.length ? 'Added each epoch.' : 'First rewards in 3 to 4 epochs.'
  }
  if (f.afterFee === 0n) return `Below the ${formatAda(account.minFeeLovelace)} ADA minimum fee.`
  return <><Ada lovelace={f.afterFee} /> after the {f.floor ? 'minimum Vigil fee' : `${account.feeBps / 100}% Vigil fee`}</>
}

function emptyRewardHistory(rewards: bigint) {
  return rewards > 0n
    ? 'No per-epoch history yet.'
    : 'No rewards yet.'
}

function earnedLabel(n: number) {
  return n === 0 ? 'Earned, last 6 epochs' : n === 1 ? 'Earned, last epoch' : `Earned, last ${n} epochs`
}

const NO_PUBLISHED_MOVES = 'No published moves yet.'
const MOVE_REWARD_DELAY = 'For 3 to 4 epochs, rewards may still come from the previous pool.'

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
        <thead><tr><th>Epoch</th><th>Pool</th><th className="num">Rewards</th></tr></thead>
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
}: {
  session: WalletSession
  account: Account
  activity: ActivityItem[]
  actions: Actions
  isDevnet?: boolean
  producingTickers?: readonly string[]
}) {
  const { pool, group } = account
  const f = useFigures(account)
  const { r, hist, last } = f
  const moved = account.advice.action === 'move'
  const empty = account.lovelace === 0n
  const lock = actions.busy ? 'Wait for the pending transaction' : undefined
  const nextPool = group.pools.find((p) => p.id !== pool.id && p.health === 'healthy')
  const lastEpoch = hist[hist.length - 1]

  return (
    <>
      <div className="stats">
        <Stat label="In your account"
          foot={
            empty
              ? undefined
              : pool.outsideGroup
                ? (pool.id ? 'Delegated outside this group.' : 'Not delegated.')
                : <>Staked with {pool.ticker}.</>
          }
          action={
            <>
              <Button variant="primary" size="sm" disabled={actions.busy} title={lock} onClick={() => actions.tx('deposit')}>Deposit</Button>
              <Button size="sm" disabled={actions.busy || empty} title={lock} onClick={() => actions.tx('reclaim')}>Withdraw ADA</Button>
            </>
          }>
          <Ada lovelace={account.lovelace} className="ada-lg" />
        </Stat>
        <Stat label="Rewards available" foot={rewardsFoot(account, f)}
          action={<Button size="sm" disabled={actions.busy || f.afterFee === 0n} title={lock} aria-label="Withdraw rewards" onClick={() => actions.tx('withdraw')}>Withdraw</Button>}>
          <Ada lovelace={r} className="ada-lg" />
        </Stat>
        <Stat label="Current pool"
          foot={
            pool.outsideGroup
              ? (pool.id ? 'Not in this group' : 'Not delegated')
              : <span className={`satcell satcell-wide${isDevnet ? ' is-simulated' : ''}`}>
                <Meter value={pool.saturation} />
                <span>{percent(pool.saturation)}% saturated</span>
                {isDevnet && <SimTag />}
              </span>
          }
          action={<span className="stat-more"><span>{nextPool ? <>Next in line <b>{nextPool.ticker}</b></> : 'No other healthy pool'}</span><Link className="cardlink" to="/app/pools" aria-label="All pools"><IconArrow size={14} /></Link></span>}>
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
          <Card title={`${group.name} group`} action={<CardLink to="/app/pools">All pools</CardLink>}>
            <div className="poolhead">
              <PoolLogo id={pool.id} ticker={pool.outsideGroup ? undefined : pool.ticker} size={40} />
              <span className="poolhead-ticker">{pool.ticker}</span>
              <span className="poolhead-name">{pool.outsideGroup ? <span className="mono">{pool.id || 'Not delegated'}</span> : pool.name}</span>
            </div>
            {pool.outsideGroup ? (
              <p className="card-note">
                {pool.id
                  ? 'Not in this group.'
                  : 'Not delegated.'}
              </p>
            ) : (
              <PoolFacts pool={pool} isDevnet={isDevnet} />
            )}
            <div className="why">
              <h3>{moved ? 'Why Vigil would move your stake' : 'Why your stake stays here'}{isDevnet && <> <SimTag /></>}</h3>
              <p>
                {account.advice.reason}{' '}
                {moved
                  ? MOVE_REWARD_DELAY
                  : `Checked in epoch ${account.advice.epoch}.`}
              </p>
            </div>
            <MinStakeNotice account={account} />
            {account.operatorPaused && (
              <Notice tone="warn" title="Vigil is paused">
                Your stake stays where it is until it resumes. You can still withdraw and close.
              </Notice>
            )}
          </Card>

          <Card title="Recent activity" flush
            action={activity.length > 0 && <CardLink to="/app/activity">All activity</CardLink>}>
            {activity.length === 0
              ? <p className="empty">{NO_PUBLISHED_MOVES}</p>
              : <ActivityList items={activity.slice(0, 2)} network={session.network} isDevnet={isDevnet} />}
          </Card>
        </div>
        <div className="col">
          <Card title="Rewards per epoch" sub="Before the fee"
            flush={hist.length > 0 && hist.length < 3}
            action={hist.length > 0 && <CardLink to="/app/rewards">Rewards</CardLink>}>
            {hist.length === 0
              ? (
                <p className="empty">
                  {emptyRewardHistory(r)}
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

          <Card title="Account address" action={<CardLink to="/app/account">Account</CardLink>}>
            <AddressAnatomy address={account.address} network={session.network} compact isDevnet={isDevnet} />
            <dl className="kv kv-tight">
              <div><dt>Refundable deposit</dt><dd><Ada lovelace={account.depositLovelace} /></dd></div>
              <div><dt>In your wallet</dt><dd><Ada lovelace={session.lovelace} /></dd></div>
            </dl>
          </Card>
        </div>
      </div>
    </>
  )
}

/* ---------- /app/pools ---------- */

const STATUS_KEY: { tone: 'ok' | 'warn' | 'alert' | 'bad'; word: string; text: string }[] = [
  { tone: 'ok', word: 'Healthy', text: 'Producing blocks, pledge met, below 90% saturation.' },
  { tone: 'warn', word: 'Saturated', text: 'At or above 90%. Rewards per ADA fall.' },
  { tone: 'warn', word: 'Ineligible', text: 'Missed its pledge or made no blocks.' },
  { tone: 'alert', word: 'Retiring', text: 'Retirement announced. Rewards stop after it.' },
  { tone: 'bad', word: 'Retired', text: 'No longer a pool. Stake there earns nothing.' },
]

export function PoolsPage({
  groups,
  currentId,
  myGroupId,
  isDevnet,
  cooldownEpochs,
}: {
  groups: PoolGroup[] | null
  currentId?: string
  myGroupId?: string
  walletPool?: boolean
  isDevnet?: boolean
  cooldownEpochs?: number
}) {
  const home = myGroupId ?? groups?.find((g) => g.pools.some((p) => p.id === currentId))?.id
  const [groupId, setGroupId] = useState<string | undefined>(undefined)
  const group = groups?.find((g) => g.id === (groupId ?? home)) ?? groups?.[0]
  const marked = group && group.pools.some((p) => p.id === currentId) ? currentId : undefined
  const activeCooldown = cooldownEpochs ?? (isDevnet ? 1 : 3)
  return (
    <>
      <div className="pagehead">
        <p className="pagehead-text">
          Vigil moves your stake when your pool becomes ineligible. For a better return it needs over 5% more
          {activeCooldown > 0 ? ` and waits ${activeCooldown} ${activeCooldown === 1 ? 'epoch' : 'epochs'} between moves` : ''}.
        </p>
        {Boolean(groups?.length) && (
          <div className="tabs" role="tablist" aria-label="Pool group">
            {groups?.map((g) => (
              <button type="button" role="tab" key={g.id} aria-selected={g.id === group?.id}
                className={g.id === group?.id ? 'is-active' : ''} onClick={() => setGroupId(g.id)}>
                {g.name}<span>{g.pools.length}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <Card flush
        title={group ? `${group.name} pools` : 'Pools'}
        sub={group ? group.rule : groups === null ? 'Loading pools' : undefined}
        action={group && group.id === myGroupId ? <Chip tone="accent">Your group</Chip> : undefined}>
        {group && isDevnet && <p className="tablenote"><SimTag /> Saturation and return.</p>}
        {group ? (
          <PoolsTable
            pools={group.pools}
            currentId={marked}
          />
        ) : groups === null ? <TableSkeleton /> : <p className="empty">No pool groups are available.</p>}
      </Card>

      <Card title="Status">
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
  return (
    <>
      <div className="stats stats-3">
        <Stat label="Rewards available" foot={closed ? 'Withdrawn at close.' : rewardsFoot(account, f)}
          action={!closed && <Button variant="primary" size="sm" disabled={actions.busy || f.afterFee === 0n} title={lock} aria-label="Withdraw rewards" onClick={() => actions.tx('withdraw')}>Withdraw</Button>}>
          <Ada lovelace={r} className="ada-lg" />
        </Stat>
        <Stat label={earnedLabel(last.length)}
          foot="Before the fee.">
          <Ada lovelace={f.earned} className="ada-lg" />
        </Stat>
        <Stat label={hist.length ? `Earned, epochs ${hist[0].epoch} to ${hist[hist.length - 1].epoch}` : 'Total earned'}
          foot="Before the fee.">
          <Ada lovelace={f.total} className="ada-lg" />
        </Stat>
      </div>

      <div className="row row-8-4">
        <div className="col">
          {hist.length >= 3 && (
            <Card title="Rewards per epoch" sub="Before the fee" action={<ChartLegend account={account} />}>
              <RewardsChart history={hist} activity={activity} currentPool={account.pool.ticker} />
            </Card>
          )}
          <Card title="By epoch" flush>
            {hist.length === 0
              ? (
                <p className="empty">
                  {emptyRewardHistory(r)}
                </p>
              )
              : <EpochRows hist={hist} />}
          </Card>
        </div>
        <div className="col">
          {!closed && r > 0n && (
            <Card title="Withdrawal estimate" sub="Before network fee">
              <dl className="kv">
                <div><dt>Rewards available</dt><dd><Ada lovelace={r} /></dd></div>
                <div><dt>{feeLabel(account.feeBps, f.floor)}</dt><dd><Ada lovelace={f.fee} sign="−" /></dd></div>
                <div className="kv-total"><dt>After Vigil fee</dt><dd><Ada lovelace={f.afterFee} /></dd></div>
              </dl>
              {f.afterFee === 0n && (
                <p className="card-note">Below the minimum fee. Nothing to withdraw yet.</p>
              )}
            </Card>
          )}
          <Card title="Fee">
            <ul className="plainlist">
              <li>{account.feeBps / 100}% of the rewards you withdraw, never below {formatAda(account.minFeeLovelace)} ADA.</li>
              <li>No Vigil fee on deposits, ADA withdrawals or moves.</li>
            </ul>
          </Card>
        </div>
      </div>
    </>
  )
}

/* ---------- /app/activity ---------- */

export function ActivityPage({ account, activity, network = 'preprod', isDevnet }: { account: Account; activity: ActivityItem[]; network?: Network; isDevnet?: boolean }) {
  return (
    <div className="row row-8-4">
      <Card title="Moves" flush>
        {activity.length === 0
          ? <p className="empty">{NO_PUBLISHED_MOVES}</p>
          : <ActivityList items={activity} network={network} isDevnet={isDevnet} />}
      </Card>
      <div className="col">
        <Card title="What is listed">
          <p className="prose">
            Published moves for this account: the pool left, the pool chosen and the reason.
          </p>
          <p className="prose">
            Your deposits and withdrawals are in your wallet&apos;s history.
          </p>
          {!isDevnet && <ExtLink href={explorerAddressUrl(account.address, network)}>Account address on the explorer</ExtLink>}
        </Card>
        <Card title="After a move">
          <p className="prose">{MOVE_REWARD_DELAY}</p>
        </Card>
      </div>
    </div>
  )
}

/* ---------- /app/account ---------- */

function GroupIdentity({ group }: { group: PoolGroup }) {
  return <TxDetails><dl className="kv"><div><dt>Group id</dt><dd className="mono">{group.id}</dd></div></dl></TxDetails>
}

export function AccountPage({ session, account, actions, isDevnet }: { session: WalletSession; account: Account; actions: Actions; isDevnet?: boolean }) {
  const empty = account.lovelace === 0n
  const lock = actions.busy ? 'Wait for the pending transaction' : undefined
  return (
    <div className="row row-7-5">
      <div className="col">
        <Card title="Account address">
          <AddressAnatomy address={account.address} network={session.network} isDevnet={isDevnet} />
          <GroupIdentity group={account.group} />
        </Card>
        <Card title="What Vigil can and cannot do">
          <Permissions />
          <p className="card-note">A group&apos;s pools can change, after a delay.</p>
        </Card>
        <Notice tone="info" title="Your wallet may not show this ADA">
          Some wallets list only their own stake key. It is still yours.
        </Notice>
      </div>
      <div className="col">
        <Card title="Balances">
          <dl className="kv">
            <div><dt>In your account</dt><dd><Ada lovelace={account.lovelace} /></dd></div>
            <div><dt>Rewards available</dt><dd><Ada lovelace={account.rewardsLovelace} /></dd></div>
            <div><dt>Refundable deposit</dt><dd><Ada lovelace={account.depositLovelace} /></dd></div>
            <div><dt>In your wallet ({session.walletName})</dt><dd><Ada lovelace={session.lovelace} /></dd></div>
            <div><dt>Pool group</dt><dd>{account.group.name}{isAutomaticGroup(account.group) && <span className="muted"> · Automatic</span>}</dd></div>
            <div>
              <dt>Current pool</dt>
              <dd>
                <PoolLogo id={account.pool.id} ticker={account.pool.outsideGroup ? undefined : account.pool.ticker} size={20} />
                <span className="pool-ticker">{account.pool.outsideGroup ? (account.pool.id || 'None') : account.pool.ticker}</span>
                {account.pool.outsideGroup && account.pool.id && <span className="muted"> not in this group</span>}
              </dd>
            </div>
            <div><dt>Fee</dt><dd>{account.feeBps / 100}% of withdrawn rewards, minimum {formatAda(account.minFeeLovelace)} ADA</dd></div>
          </dl>
          <TxDetails title="Change pool group">
            <p>A pool group is part of your account address. It cannot be switched in place.</p>
            <ol className="steps">
              <li>Close this account. Rewards are paid out after the Vigil fee, and the deposit is refunded.</li>
              <li>Withdraw the ADA left at the account address.</li>
              <li>Open a new account. Choose a group there, or keep Automatic. You review it before signing.</li>
              <li>Deposit again if you want.</li>
            </ol>
            <p>Each step needs your approval and a network fee. Rewards at the new address start after 3 to 4 epochs.</p>
            <div className="cardactions"><Button size="sm" disabled={actions.busy} title={lock} onClick={() => actions.tx('close')}>Close account</Button></div>
          </TxDetails>
          <MinStakeNotice account={account} />
          <div className="cardactions">
            <Button variant="primary" disabled={actions.busy} title={lock} onClick={() => actions.tx('deposit')}>Deposit</Button>
            <Button disabled={actions.busy || empty} title={lock} onClick={() => actions.tx('reclaim')}>Withdraw ADA</Button>
          </div>
        </Card>
        <Card title="Close account" sub="Two transactions, both signed by your wallet">
          <ol className="steps">
            <li>
              <strong>Close.</strong> Pays out rewards after the fee, returns the {wholeAdaText(account.depositLovelace)} ADA deposit, ends Vigil's permission.
            </li>
            <li>
              <strong>Withdraw ADA.</strong> Until then it sits at the account address, unstaked.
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

const CONNECT_TEXT: Record<string, string> = {
  overview: 'Connect a wallet to see your account',
  rewards: 'Connect a wallet to see your rewards',
  activity: 'Connect a wallet to see activity',
  account: 'Connect a wallet to see your account',
}

export function ConnectPanel({ page, groups, groupsError, onRetryGroups, actions }: {
  page: string; groups: PoolGroup[] | null; groupsError?: string | null; onRetryGroups?: () => void; actions: Actions
}) {
  const title = CONNECT_TEXT[page] ?? CONNECT_TEXT.overview
  return (
    <div className={page === 'overview' ? 'row row-7-5' : 'narrow'}>
      <section className="card connectpanel">
        <h2>{title}</h2>
        <p className="muted">Only your wallet can spend your ADA. Vigil can switch pools within your group.</p>
        <div className="connectpanel-actions">
          <Button variant="primary" size="lg" onClick={actions.connect}>Connect wallet</Button>
          <Link className="cardlink" to="/">What is Vigil?<IconArrow size={14} /></Link>
        </div>
      </section>
      {page === 'overview' && (
        <Card title="Pool groups" flush action={<CardLink to="/app/pools">View pools</CardLink>}>
          {groups?.length ? (
            <ul className="grouplist">
              {groups.map((g) => (
                <li key={g.id}>
                  <span className="group-main"><strong>{g.name}</strong><span>{g.rule}</span></span>
                  <span className="group-meta"><span>{formatPoolCount(g.pools.length)}</span></span>
                </li>
              ))}
            </ul>
          ) : groups ? <p className="empty">No pool groups are available.</p> : groupsError ? (
            <div className="empty">
              <p>Could not load the pools.</p>
              <RecoveryGuidance message={groupsError} />
              <p>Your ADA is not affected.</p>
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
  rewards: ['No rewards yet', 'Open an account and deposit. The first arrive after 3 to 4 epochs.'],
  activity: ['No activity yet', "Vigil's moves are listed here, each with its reason."],
  account: ['No Vigil account yet', 'Opening costs a refundable 2 ADA deposit.'],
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
      <Card title="Your account is closed" sub="Vigil's permission has ended.">
        <div className="closed-figure">
          <span className="stat-label">Still at your account address</span>
          <Ada lovelace={account.lovelace} className="ada-xl" />
        </div>
        <Notice tone="warn" title="This ADA earns nothing here">
          Only your wallet can move it.
        </Notice>
        <AddressAnatomy address={account.address} network={session.network} closed isDevnet={isDevnet} />
        <GroupIdentity group={account.group} />
        <div className="closed-actions">
          <Button variant="primary" size="lg" disabled={actions.busy} onClick={() => actions.tx('reclaim')}>Withdraw ADA</Button>
        </div>
      </Card>
    </div>
  )
}

/* ---------- connected, no account ---------- */

function walletPoolVerdict(pool: Pool, currentEpoch: number): string {
  if (pool.outsideGroup) return 'Not in this group.'
  const epoch = pool.retiringEpoch ?? currentEpoch
  switch (pool.health) {
    case 'healthy': return 'Producing blocks.'
    case 'saturated': return 'Rewards per ADA fall above the cap.'
    case 'retiring': return `Retires in epoch ${epoch}. Rewards stop after that.`
    case 'retired': return `Retired in epoch ${epoch}. Stake there earns nothing.`
    case 'ineligible': return pool.ineligibleReason
      ? `Not eligible: ${pool.ineligibleReason}.`
      : 'This pool is not eligible.'
  }
}

export function NoAccount({ session, delegation, delegationError, groups, actions, isDevnet, feeBps }: {
  session: WalletSession; delegation?: Delegation; delegationError?: string; groups: PoolGroup[]; actions: Actions; epochLengthSec?: number; isDevnet?: boolean; feeBps?: number
}) {
  const [groupId, setGroupId] = useState<string>()
  const [pickerOpen, setPickerOpen] = useState(false)
  const pickerId = useId()
  const fallback = defaultGroup(groups)
  const automatic = fallback && isAutomaticGroup(fallback) ? fallback : undefined
  const group = (groupId === undefined ? undefined : groups.find((g) => g.id === groupId)) ?? fallback
  const isAutomatic = group !== undefined && isAutomaticGroup(group)
  const canChoose = groups.length > 1
  const needsChoice = canChoose && !group
  const expanded = canChoose && (pickerOpen || needsChoice)
  const choices = automatic ? [automatic, ...groups.filter((g) => g !== automatic)] : groups
  const pool = delegation?.pool ?? null
  const delegatedPool = pool?.outsideGroup && !pool.id ? null : pool
  const tooPoor = session.lovelace < MIN_WALLET_TO_OPEN
  const start = group && startPool(group)
  return (
    <div className="row row-5-7">
      <div className="col">
        <Card title="Your wallet's delegation" sub={delegation ? `Checked ${relativeTime(delegation.checkedAt)}` : undefined}
          action={delegation ? <HealthChip pool={delegatedPool} /> : undefined}>
          {!delegation && <p className="muted">{delegationError ? 'Wallet delegation unavailable.' : 'Checking wallet delegation.'}</p>}
          {delegationError && <RecoveryGuidance message={delegationError} />}
          {delegation && delegatedPool && (
            <>
              <div className="poolhead">
                <PoolLogo id={delegatedPool.id} ticker={delegatedPool.outsideGroup ? undefined : delegatedPool.ticker} size={40} />
                <span className="poolhead-ticker">{delegatedPool.ticker}</span>
                <span className="poolhead-name">{delegatedPool.name}</span>
              </div>
              <p className={`verdict verdict-${delegatedPool.health}`}>{walletPoolVerdict(delegatedPool, delegation.currentEpoch)}</p>
              {!delegatedPool.outsideGroup && <PoolFacts pool={delegatedPool} isDevnet={isDevnet} />}
            </>
          )}
          <dl className="kv kv-tight">
            <div><dt>In this wallet ({session.walletName})</dt><dd><Ada lovelace={session.lovelace} /></dd></div>
          </dl>
          {delegatedPool && (
            <p className="card-note">
              Nobody is watching this pool for you.
            </p>
          )}
        </Card>
      </div>

      <Card title="Open a Vigil account" sub="Vigil chooses among eligible pools by estimated return."
        action={<CardLink to="/app/pools">Compare pools</CardLink>}>
        {groups.length > 0 && (
          <dl className="kv poolmode">
            <div><dt>Pools</dt><dd>{isAutomatic ? 'Automatic' : group?.name ?? 'Choose a pool group'}</dd></div>
          </dl>
        )}
        {group && <p className="muted">{isAutomatic && <>Vigil&apos;s default group, {group.name} · </>}{formatPoolCount(group.pools.length)}</p>}
        {needsChoice && <p className="muted">Choose a pool group to continue.</p>}
        {canChoose && (
          <>
            <div className="cardactions">
              <Button size="sm" aria-expanded={expanded} aria-controls={pickerId} disabled={needsChoice}
                onClick={() => setPickerOpen(!expanded)}>Choose a pool group</Button>
              {automatic && group && !isAutomatic && <Button size="sm" variant="ghost" onClick={() => {
                setGroupId(automatic.id)
                setPickerOpen(false)
              }}>Back to Automatic</Button>}
            </div>
            <div id={pickerId} hidden={!expanded}>
              <fieldset className="groups">
                <legend>Pool group</legend>
                {choices.map((g) => {
                  const first = startPool(g)
                  return (
                    <label key={g.id} className={`group${g.id === group?.id ? ' is-selected' : ''}`}>
                      <input type="radio" name="group" checked={g.id === group?.id} onChange={() => { setGroupId(g.id); setPickerOpen(true) }} />
                      <span className="group-main">
                        <strong>{isAutomaticGroup(g) ? 'Automatic' : g.name}</strong>
                        <span>{isAutomaticGroup(g) ? `Vigil's default group, ${g.name}` : g.rule}</span>
                      </span>
                      <span className="group-meta">
                        <span>{formatPoolCount(g.pools.length)}</span>
                        <span>{first ? <>starts in <PoolLogo id={first.id} ticker={first.ticker} size={20} />{first.ticker}</> : 'No eligible pool'}</span>
                      </span>
                    </label>
                  )
                })}
              </fieldset>
            </div>
          </>
        )}
        {!needsChoice && (
          <p className="startnote">
            {group && start ? (
              <>Your account would start in <strong>{start.ticker}</strong>, the eligible pool with the best estimated return in {isAutomatic ? "Vigil's default group" : group.name}.</>
            ) : group ? (
              <>No eligible pool in <strong>{group.name}</strong>. Choose another group or wait for a pool to become eligible.</>
            ) : 'No pool groups are available.'}
          </p>
        )}
        <Permissions />
        <div className="openbar">
          <p>
            Refundable <strong>{wholeAdaText(DEPOSIT_LOVELACE)} ADA</strong> deposit. {openFeeText(feeBps)}
          </p>
          <Button variant="primary" size="lg" disabled={!start || tooPoor || actions.busy} onClick={() => { if (group && start) actions.open(group) }}>Open account</Button>
        </div>
        {tooPoor && (
          <Notice tone="warn" title="Not enough ADA in this wallet">
            Opening needs about {wholeAdaText(MIN_WALLET_TO_OPEN)} ADA. This wallet has {formatAda(session.lovelace)}.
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
      <Card title={`Vigil is not on ${network} yet`}>
        <p className="lead">
          See the README to run it locally.
        </p>
      </Card>
    </div>
  )
}

export function MissingProvider({ network, providerOpen, onConfigure, onSaved }: {
  network: Network
  providerOpen: boolean
  onConfigure: () => void
  onSaved: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState<string | null>(null)

  if (network === 'preprod') {
    return (
      <form className="narrow" onSubmit={(event) => {
        event.preventDefault()
        const message = saveDemeterKey(input.current?.value ?? '')
        setError(message)
        if (!message) onSaved()
      }}>
        <Card title="Connect to preprod" sub="Your key is saved in this browser and sent only to Demeter.">
          <div className="field">
            <div className="field-top">
              <label htmlFor="preprod-demeter-key">Demeter API key</label>
            </div>
            <div className="field-box">
              <input
                ref={input}
                id="preprod-demeter-key"
                type="password"
                autoComplete="off"
                placeholder="Paste your key"
                aria-describedby="preprod-key-hint"
                aria-invalid={Boolean(error)}
              />
            </div>
            <p className="field-hint" id="preprod-key-hint">No key? Koios works without one, under Other providers.</p>
          </div>
          {error && <Notice tone="bad" title="Invalid provider settings">{error}</Notice>}
          <div className="closed-actions">
            <Button type="submit" variant="primary">Connect</Button>
            <LinkButton className="card-note" aria-haspopup="dialog" aria-expanded={providerOpen} onClick={onConfigure}>
              Other providers
            </LinkButton>
          </div>
          <p className="card-note">For the full local demo, run <code>just dev</code>.</p>
        </Card>
      </form>
    )
  }

  return (
    <div className="narrow">
      <Card title="Choose a provider">
        <p className="lead">
          Vigil reads {network} through Demeter, Blockfrost or Koios.
        </p>
        <p className="muted">Your key stays in this browser.</p>
        <div className="closed-actions">
          <Button variant="primary" size="md" onClick={onConfigure}>Choose provider</Button>
        </div>
      </Card>
    </div>
  )
}

export function WrongNetwork({ session, expectedNetwork = 'preprod', isDevnet, onDisconnect }: { session: WalletSession; expectedNetwork?: Network; isDevnet?: boolean; onDisconnect: () => void }) {
  return (
    <div className="narrow">
      <Card title={`Switch your wallet to ${targetNetworkName(expectedNetwork, isDevnet)}`}>
        <p className="lead">
          {session.walletName} is on {networkName(session.network)}.
        </p>
        <p className="muted">Then connect again.</p>
        <div className="closed-actions"><Button onClick={onDisconnect}>Disconnect</Button></div>
      </Card>
    </div>
  )
}

function RecoveryGuidance({ message }: { message: string }) {
  const guidance = providerRecoveryMessage(message)
  return guidance ? <p>{guidance}</p> : null
}

export function LoadError({ title, message, onRetry }: {
  title?: string; message: string; onRetry: () => void
}) {
  return (
    <div className="narrow">
      <Card title={title === 'Vigil could not load the pools' ? 'Could not load the pools.' : 'Could not load your account'}>
        <RecoveryGuidance message={message} />
        <p className="lead">Your ADA is not affected.</p>
        <div className="closed-actions"><Button variant="primary" onClick={onRetry}>Try again</Button></div>
      </Card>
    </div>
  )
}
