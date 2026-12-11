import { useEffect, useState } from 'react'
import { fetchDevnetRuntimeInfo, getLightNetworkInfo } from './api/devnetEnv'
import { formatEpochDuration } from './lib/format'
import { Particles } from './particles'
import { Link } from './router'
import { Ada, AddressAnatomy, IconArrow, Logo, Permissions } from './ui'
import {
  DEPOSIT_LOVELACE,
  EXAMPLE_FEE_LOVELACE,
  EXAMPLE_REWARDS_LOVELACE,
  MIN_WITHDRAWAL_FEE,
  SMALL_EXAMPLE_FEE_LOVELACE,
  SMALL_EXAMPLE_REWARDS_LOVELACE,
} from './lib/constants'

/* An address of the right shape for the picture on this page. It is not a real account. */
const EXAMPLE_ADDRESS = 'addr_test1yr8p30wgx9mzp9dwpv6wu3q2m43fd4x9cxkksza8c9jhvyzwj9wxc3ah2hkd3y202ac3w5rwz5e3yd5dleafsg0smehwgl9r8f'

const EXAMPLE_REWARDS = EXAMPLE_REWARDS_LOVELACE
const SMALL_REWARDS = SMALL_EXAMPLE_REWARDS_LOVELACE

const SECTIONS: [string, string][] = [
  ['how', 'How it works'],
  ['permissions', 'Permissions'],
  ['fee', 'Fee'],
  ['leaving', 'Leaving'],
  ['limits', 'Limits'],
]

function Launch({ large }: { large?: boolean }) {
  return (
    <Link to="/app" className={`btn btn-primary ${large ? 'btn-lg' : 'btn-md'}`}>
      Launch app<IconArrow size={large ? 16 : 14} />
    </Link>
  )
}

export function How() {
  const fee = EXAMPLE_FEE_LOVELACE
  const smallFee = SMALL_EXAMPLE_FEE_LOVELACE
  const { isDevnet, network, devnetServiceUrl } = getLightNetworkInfo()
  const [epochLen, setEpochLen] = useState<number | undefined>(isDevnet ? 60 : undefined)
  const [cooldownEpochs, setCooldownEpochs] = useState<number>(isDevnet ? 1 : 3)
  useEffect(() => {
    if (!isDevnet) return
    let live = true
    void fetchDevnetRuntimeInfo(devnetServiceUrl).then((info) => {
      if (!live) return
      if (info.epochLengthSec) setEpochLen(info.epochLengthSec)
      if (info.cooldownEpochs !== undefined) setCooldownEpochs(info.cooldownEpochs)
    })
    return () => { live = false }
  }, [isDevnet, devnetServiceUrl])
  const netChip = isDevnet ? 'Cardano devnet' : `Cardano ${network}`
  return (
    <div className="home">
      <Particles />
      <header className="hnav">
        <div className="hnav-in">
          <Link className="brand" to="/" aria-label="Vigil, home"><Logo /><span>Vigil</span></Link>
          <nav className="hnav-links" aria-label="On this page">
            {SECTIONS.map(([id, label]) => <a key={id} href={`#${id}`}>{label}</a>)}
          </nav>
          <Launch />
        </div>
      </header>

      <main>
        <section className="hhero">
          <div className="hhero-text">
            <p className="hhero-kicker"><span className="chip-dot" />{netChip}</p>
            <h1>How Vigil works</h1>
            <p className="hhero-lead">
              A staking account whose pool is chosen by a script and whose ADA is spent only by your key.
              If the pool retires, oversaturates or stops producing blocks, Vigil re-delegates to the next healthy pool in the group you picked.
            </p>
            <div className="hhero-actions">
              <Launch large />
              <Link className="btn btn-secondary btn-lg" to="/">Back to home</Link>
            </div>
            <p className="hhero-note">
              {isDevnet
                ? 'Vigil on a local Cardano devnet. Test ADA only.'
                : `Vigil MVP on Cardano ${network}.${network !== 'mainnet' ? ' Test ADA only.' : ''}`}
            </p>
          </div>
          <figure className="hhero-card">
            <figcaption>
              <span className="hhero-card-title">One address, two parts</span>
              <span className="hhero-card-tag">Example address</span>
            </figcaption>
            <AddressAnatomy address={EXAMPLE_ADDRESS} plain />
          </figure>
        </section>

        <section className="hfacts" aria-label="Key facts">
          <div className="hfact">
            <span className="hfact-k">Custody</span>
            <strong className="hfact-v">Your payment key</strong>
            <span className="hfact-d">Vigil cannot spend, withdraw or close.</span>
          </div>
          <div className="hfact">
            <span className="hfact-k">Fee</span>
            <strong className="hfact-v">5% of rewards</strong>
            <span className="hfact-d">Taken only when you withdraw them; non-zero fees meet the ledger minimum (about <Ada short lovelace={MIN_WITHDRAWAL_FEE} />).</span>
          </div>
          <div className="hfact">
            <span className="hfact-k">Deposit</span>
            <strong className="hfact-v"><Ada short lovelace={DEPOSIT_LOVELACE} /></strong>
            <span className="hfact-d">The ledger's stake deposit. Refunded in full when you close.</span>
          </div>
          <div className="hfact">
            <span className="hfact-k">Leaving</span>
            <strong className="hfact-v">Any time</strong>
            <span className="hfact-d">Close, then move your ADA out. Your wallet signs alone.</span>
          </div>
        </section>

        <section className="hsec" id="how">
          <div className="hsec-head">
            <h2>How it works</h2>
            <p>Three steps. You sign the first two. The third happens without you, and only when it is needed.</p>
          </div>
          <ol className="hsteps">
            <li>
              <span className="hstep-n">1</span>
              <h3>Open an account</h3>
              <p>Pick a group of pools and sign one transaction. It registers a stake credential run by the Vigil script and pays the <Ada short lovelace={DEPOSIT_LOVELACE} /> ledger deposit.</p>
            </li>
            <li>
              <span className="hstep-n">2</span>
              <h3>Deposit ADA</h3>
              <p>Send ADA from your wallet to your account address. The address carries your own payment key, so it stays yours to spend.</p>
            </li>
            <li>
              <span className="hstep-n">3</span>
              <h3>Vigil keeps watch</h3>
              <p>While the pool is healthy nothing happens. If it retires, oversaturates or stops producing blocks, Vigil re-delegates to the next healthy pool in your group.</p>
            </li>
          </ol>
        </section>

        <section className="hsec" id="permissions">
          <div className="hsec-head">
            <h2>What Vigil is allowed to do</h2>
            <p>The script that holds the stake part of your address enforces this list. Withdrawing rewards is authorised by your key through the account script; the operator can never withdraw.</p>
          </div>
          <div className="hpanel"><Permissions /></div>
        </section>

        <section className="hsec hsplit" id="fee">
          <div className="hsec-head">
            <h2>The fee</h2>
            <p>Vigil takes 5% of the rewards you withdraw, rounded up, in the same transaction. Depositing, moving ADA out and re-delegation carry no Vigil fee.</p>
            <p>Because Cardano enforces a minimum output value (about <Ada short lovelace={MIN_WITHDRAWAL_FEE} />), a non-zero fee below that minimum is raised to it. Withdrawing <Ada short lovelace={SMALL_REWARDS} /> of rewards therefore pays about <Ada short lovelace={smallFee} />, so small balances are better left to grow. Withdrawing nothing is free.</p>
          </div>
          <div className="hpanel hreceipt">
            <p className="hreceipt-title">Example withdrawal</p>
            <dl>
              <div><dt>Rewards withdrawn</dt><dd><Ada lovelace={EXAMPLE_REWARDS} /></dd></div>
              <div><dt>Vigil fee (5%)</dt><dd><Ada lovelace={fee} sign="−" /></dd></div>
              <div className="hreceipt-total"><dt>To your wallet</dt><dd><Ada lovelace={EXAMPLE_REWARDS - fee} /></dd></div>
            </dl>
            <p className="hreceipt-note">The network fee (about 0.17 ADA for deposits and moves out, and 0.27 to 0.29 ADA for script transactions) is built and shown before you sign.</p>
          </div>
        </section>

        <section className="hsec" id="leaving">
          <div className="hsec-head">
            <h2>Leaving</h2>
            <p>Two transactions, both signed by your wallet alone. Vigil cannot refuse or delay either one.</p>
          </div>
          <ol className="hsteps hsteps-2">
            <li>
              <span className="hstep-n">1</span>
              <h3>Close the account</h3>
              <p>One transaction withdraws any remaining rewards, less the fee, and returns the <Ada short lovelace={DEPOSIT_LOVELACE} /> deposit. After it, Vigil controls nothing.</p>
            </li>
            <li>
              <span className="hstep-n">2</span>
              <h3>Move your ADA out</h3>
              <p>Your ADA stays at the account address until you move it back to your wallet. You can move it out at any time, before or after closing: moving everything pays the network fee from the moved ADA, while a partial move needs some ADA in your wallet for the fee.</p>
            </li>
          </ol>
        </section>

        <section className="hsec" id="limits">
          <div className="hsec-head">
            <h2>What Vigil does not do</h2>
            <p>Read this before you deposit.</p>
          </div>
          <ul className="hlimits">
            <li><strong>It does not promise a return.</strong><span>Rewards come from the pool, as with any delegation. The app shows what was paid.</span></li>
            <li><strong>It only delegates inside your chosen group.</strong><span>Eligible pools are ranked by recent delegator return; Vigil moves when your pool fails a health check or another eligible pool beats it by more than 5% relative (after a {cooldownEpochs}-epoch cool-down).</span></li>
            <li><strong>It does not act instantly.</strong><span>After a move, the new pool affects your rewards 3 to 4 epochs later. {isDevnet && epochLen ? `An epoch is ${formatEpochDuration(1, epochLen)} on this devnet (5 days on preprod and mainnet).` : 'An epoch is 5 days.'}</span></li>
            <li><strong>It may not appear in your wallet.</strong><span>The account address is not one of your wallet's own, so some wallets leave this ADA out of the balance. It is always shown in the app and on an explorer.</span></li>
            <li><strong>It is not on mainnet.</strong><span>{isDevnet ? 'This instance runs on a local Cardano devnet with test ADA.' : `This is an MVP on the ${network} testnet. Use test ADA.`}</span></li>
          </ul>
        </section>

        <section className="hcta">
          <h2>See your pool's status before you decide.</h2>
          <p>Connecting a wallet only reads your address and delegation. Nothing is signed until you open an account.</p>
          <Launch large />
        </section>
      </main>

      <footer className="hfoot">
        <div className="hfoot-in">
          <span className="hfoot-brand"><Logo /><span>{isDevnet ? 'Vigil · Cardano devnet' : `Vigil MVP · Cardano ${network}`}</span></span>
        </div>
      </footer>
    </div>
  )
}
