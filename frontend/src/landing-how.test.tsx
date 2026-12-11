// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { getLightNetworkInfo } from './api/devnetEnv'
import { How } from './how'
import { Landing } from './landing'

vi.mock('./api/devnetEnv', () => ({ getLightNetworkInfo: vi.fn() }))

function parse(html: string) {
  const el = document.createElement('div')
  el.innerHTML = html
  return el
}

function onDevnet() {
  vi.mocked(getLightNetworkInfo).mockReturnValue({ isDevnet: true, network: 'preprod', devnetServiceUrl: null })
}

function onPreprod() {
  vi.mocked(getLightNetworkInfo).mockReturnValue({ isDevnet: false, network: 'preprod', devnetServiceUrl: null })
}

describe('public pages', () => {
  it('keeps the devnet badge and launch link on both pages', () => {
    onDevnet()
    for (const html of [renderToStaticMarkup(<Landing />), renderToStaticMarkup(<How />)]) {
      expect(html.match(/Cardano devnet/g)).toHaveLength(1)
      expect(html).toMatch(/<a [^>]*href="\/app"[^>]*>Launch app/)
    }
  })

  it('keeps four numbered scenes and puts the optional vault in an unnumbered planned section', () => {
    onPreprod()
    const html = renderToStaticMarkup(<Landing />)
    expect(html.match(/0[1-4] \/ 04/g)).toEqual(['01 / 04', '02 / 04', '03 / 04', '04 / 04'])
    expect(html.match(/>How it works<\/a>/g)).toHaveLength(1)
    const page = parse(html)
    expect(page.querySelector('h1')?.textContent).toBe('When a pool fails, Vigil moves your stake. Not your ADA.')
    expect(page.querySelector('h1 span')?.textContent).toBe('Not your ADA.')
    expect(html).toContain('Only your wallet can spend the ADA.')
    expect(html).toContain('Vigil moves your stake within your group.')
    expect(html).toContain('Withdraw ADA')
    expect(html).toContain('Connecting your wallet signs nothing.')
    expect(html.match(/5% of rewards/g)).toHaveLength(1)
    const planned = html.match(/<section class="lnext".*?<\/section>/)?.[0] ?? ''
    expect(planned).toContain('>Planned<')
    expect([...page.querySelectorAll('#next-title span')].map((span) => span.textContent))
      .toEqual(['An optional vault.', 'Keep your account.'])
    expect(planned).toContain('A vault could put staked ADA to work in lending or liquidity. A smart contract, not your key alone, would control that ADA.')
    expect(planned).toMatch(/role="img" aria-label="[^"]*a vault contract[^"]*the Vigil contract/)
    expect([...page.querySelectorAll('#next svg text')].map((text) => text.textContent))
      .toEqual(expect.arrayContaining(['Vault contract', 'Vigil contract']))
    expect(planned).not.toMatch(/<a\b|0[1-4] \/ 04|\d+%/)
    expect(html.indexOf('id="leave"')).toBeLessThan(html.indexOf('id="next"'))
    expect(html.indexOf('id="next"')).toBeLessThan(html.indexOf('id="close"'))
  })

  it('describes the stake contract and clarifies the landing fee example', () => {
    onPreprod()
    const page = parse(renderToStaticMarkup(<Landing />))
    expect(page.querySelector('#keys svg')?.getAttribute('aria-label')).toContain('The stake part is the Vigil contract.')
    expect(page.querySelector('#keys svg')?.textContent).toContain('Vigil contract')
    expect(page.querySelector('#fee h2')?.textContent).toBe('5% of rewards, only when you withdraw.')
    expect(page.querySelector('#fee .scene-cap p')?.textContent).toBe('A minimum fee applies.')
    expect([...page.querySelectorAll('#fee svg text')].map((text) => text.textContent))
      .toEqual(expect.arrayContaining(['After Vigil fee', 'Before network fee']))
    expect(page.querySelector('#fee svg')?.getAttribute('aria-label')).toContain('remains after the Vigil fee, before the network fee.')
  })

  it('uses contract terms and explains when Vigil moves the stake on the how page', () => {
    onPreprod()
    const page = parse(renderToStaticMarkup(<How />))
    expect(page.querySelector('.hhero-lead')?.textContent)
      .toBe('A staking account where Vigil picks the pool, a smart contract limits it to your group, and only your key spends the ADA.')
    expect(page.querySelector('.hhero-card .anatomy-legend')?.textContent).toContain('Stake part: Vigil contract')
    expect(page.querySelector('#how li:last-child p')?.textContent)
      .toBe('Vigil watches pool health and return. It can move your stake to another pool in your group.')
    expect(page.querySelector('#permissions .hsec-head p')?.textContent)
      .toBe('The contract in the stake part of your address enforces this list.')
    expect(page.querySelector('#permissions .perms-note')?.textContent)
      .toBe("Enforced on chain by the account's smart contract, not by a promise.")
    expect(page.textContent).not.toMatch(/\bscript\b/i)
  })

  it('states the fee once, discloses it before signing, and describes the withdrawal limits', () => {
    onPreprod()
    const html = renderToStaticMarkup(<How />)
    expect(html.match(/5% of rewards/g)).toHaveLength(1)
    const fee = parse(html).querySelector('#fee')
    expect(fee?.querySelector('.hreceipt-total dt')?.textContent).toBe('After Vigil fee')
    expect(fee?.querySelector('.hreceipt-note')?.textContent).toBe('Before the network fee. Both fees are shown before you sign.')
    expect(html).not.toMatch(/0\.17|0\.27 to 0\.29/)
    expect(html).toContain('Withdrawing nothing carries no Vigil fee.')
    expect(html).toContain('You can withdraw ADA any time, before or after closing.')
    expect(html).toContain('That second kind waits 3 epochs after the last move.')
    expect(html).toContain('The ADA here is test ADA.')
    expect(html.match(/vault/gi)).toHaveLength(1)
    expect(html).toContain('It does not lend your ADA; an optional vault for that is planned.')
  })
})
