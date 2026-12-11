import { useEffect, useState } from 'react'
import { epochAt, epochLeftWords, epochTickDelay, formatEpochLeft, type EpochClock } from './lib/format'

export function EpochBar({ clock, epoch }: { clock: EpochClock | null | undefined; epoch?: number }) {
  const [tick, setTick] = useState(() => ({ now: Date.now(), rollover: false }))

  useEffect(() => {
    if (!clock) return
    let lastEpoch = epochAt(clock, Date.now()).epoch
    let timer: ReturnType<typeof setTimeout>
    const update = (timed: boolean) => {
      clearTimeout(timer)
      const now = Date.now()
      const at = epochAt(clock, now)
      setTick({ now, rollover: timed && at.epoch !== lastEpoch })
      lastEpoch = at.epoch
      timer = setTimeout(() => update(true), epochTickDelay(at.leftMs, clock.lengthMs))
    }
    const onVisibilityChange = () => update(false)
    update(false)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [clock])

  if (clock === undefined) {
    return <span className="epochbar epochbar-skeleton" aria-hidden="true"><span /><span /><span /></span>
  }
  if (!clock) return epoch === undefined ? null : (
    <span className="epochbar epochbar-unknown">
      <span className="epochbar-number">Epoch {epoch}</span>
      <span className="epochbar-phone-label">Epoch</span>
      <span className="epochbar-phone-number">{epoch}</span>
    </span>
  )

  const at = epochAt(clock, tick.now)
  return (
    <span className="epochbar" role="progressbar" aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={Math.floor(at.fraction * 100)} aria-label={`Epoch ${at.epoch}, ${epochLeftWords(at.leftMs, clock.lengthMs)} left`}>
      <span key={`number-${at.epoch}`} className={`epochbar-number${tick.rollover ? ' epochbar-rollover' : ''}`}>Epoch {at.epoch}</span>
      <span className="epochbar-phone-label" aria-hidden="true">Epoch</span>
      <span className="epochbar-track">
        <span key={at.epoch} className="epochbar-fill" style={{ transform: `translateX(${(at.fraction - 1) * 100}%)` }} />
      </span>
      <span className="epochbar-left">{formatEpochLeft(at.leftMs, clock.lengthMs)}</span>
    </span>
  )
}
