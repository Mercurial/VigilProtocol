import { lazy, Suspense } from 'react'
import { How } from './how'
import { Landing } from './landing'
import { Link, usePath } from './router'
import { Loading, Logo } from './ui'

// Load the wallet and chain libraries only when entering /app so `/` and `/how` stay lightweight.
const AppShell = lazy(() => import('./AppShell'))

function AppFallback() {
  return (
    <div className="shell">
      <aside className="side">
        <Link className="brand" to="/app" aria-label="Vigil, overview"><Logo /><span>Vigil</span></Link>
      </aside>
      <div className="main">
        <header className="mainbar">
          <Link className="brand mainbar-brand" to="/app" aria-label="Vigil, overview"><Logo /></Link>
          <h1 className="mainbar-title">Vigil</h1>
        </header>
        <main className="page">
          <Loading />
        </main>
      </div>
    </div>
  )
}

export default function App() {
  const path = usePath()
  if (path === '/how') return <How />
  if (path === '/app' || path.startsWith('/app/')) {
    return (
      <Suspense fallback={<AppFallback />}>
        <AppShell />
      </Suspense>
    )
  }
  return <Landing />
}
