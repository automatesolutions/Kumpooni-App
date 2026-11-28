import {Link, NavLink, Outlet, ScrollRestoration} from 'react-router-dom'
import {HuddleDock} from './Huddle'
import {IncomingCalls} from './IncomingCalls'
import {Briefcase, Building, CircleCheck, CircleUser, Folder, Home, Info, MessageCircle, Store} from '@/components/icons'
import {useMyShopsQuery} from '@/state/queries/business'
import {useMyCustomerChatsQuery} from '@/state/queries/customerChat'
import {useSession, useUserId} from '@/state/session'
import {useUiStore} from '@/stores/ui'

/** Same five places on phone and desktop. History is inside Repairs, and Ask lives on a file. */
const NAV = [
  {to: '/', label: 'Home', icon: Home, end: true},
  {to: '/files', label: 'Repairs', icon: Folder},
  {to: '/nearby', label: 'Top shops', icon: Store, highlight: true},
  {to: '/offices', label: 'DTI offices', icon: Building},
  {to: '/account', label: 'Account', icon: CircleUser},
]

export function Layout() {
  return (
    <div className="shell">
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <Header />
      {/* ScrollSmoother hooks onto these two on pages that turn it on (see useSmoothScroll).
          Fixed and sticky UI stays outside, because the smoothed content moves with a transform. */}
      <div id="smooth-wrapper" className="smooth-wrapper">
        <div id="smooth-content" className="smooth-content">
          <main id="main" className="main">
            <Outlet />
          </main>
          <Footer />
        </div>
      </div>
      <TabBar />
      <HuddleDock />
      <IncomingCalls />
      <Toasts />
      <ScrollRestoration />
    </div>
  )
}

function Header() {
  const {session, isGuest} = useSession()
  const email = session?.user.email ?? ''
  const avatar: string | undefined = session?.user.user_metadata.avatar_url

  return (
    <header className="header">
      <div className="container header__inner">
        <Link to="/" className="brand" aria-label="Kumpooni home">
          <img src="/images/mascot-round.png" alt="" width={34} height={34} />
          <span>Kumpooni</span>
        </Link>

        <nav className="nav" aria-label="Main">
          {NAV.map(item => (
            <NavLink key={item.to} to={item.to} end={item.end} className={item.highlight ? 'nav-highlight' : undefined}>
              {item.label}
            </NavLink>
          ))}
        </nav>

        <div className="header__actions">
          {session && !isGuest && <Shortcuts />}
          {session && !isGuest ? (
            <Link to="/account" className="user-chip" aria-label={`Signed in as ${email}. Open your account.`}>
              {avatar ? (
                <img src={avatar} alt="" width={28} height={28} referrerPolicy="no-referrer" />
              ) : (
                <span className="user-chip__initial" aria-hidden>
                  {(email[0] ?? 'K').toUpperCase()}
                </span>
              )}
              <span className="user-chip__email">{email}</span>
            </Link>
          ) : (
            <Link to="/login" className="btn btn--secondary btn--sm">
              Sign in
            </Link>
          )}
        </div>
      </div>
    </header>
  )
}

/** Messages with shops, and My shop for shop teams, one tap from any page. */
function Shortcuts() {
  const userId = useUserId()
  const {data: shops} = useMyShopsQuery(userId)
  const {data: chats} = useMyCustomerChatsQuery()
  const unread = (chats ?? []).reduce((n, c) => n + c.unread, 0)
  return (
    <>
      {!!chats?.length && (
        <NavLink to="/messages" className="header-shortcut" aria-label={unread ? `Messages, ${unread} unread` : 'Messages'}>
          <MessageCircle size={20} aria-hidden />
          <span className="header-shortcut__text">Messages</span>
          {unread > 0 && <span className="header-shortcut__count">{unread}</span>}
        </NavLink>
      )}
      {!!shops?.length && (
        <NavLink to="/business" className="header-shortcut header-shortcut--shop">
          <Briefcase size={20} aria-hidden />
          <span className="header-shortcut__text">My shop</span>
        </NavLink>
      )}
    </>
  )
}

function TabBar() {
  return (
    <nav className="tabbar" aria-label="Main">
      {NAV.map(({to, label, icon: Icon, end, highlight}) => (
        <NavLink key={to} to={to} end={end} className={highlight ? 'nav-highlight' : undefined}>
          <span className="tabbar__icon">
            <Icon size={22} aria-hidden />
          </span>
          {label}
        </NavLink>
      ))}
    </nav>
  )
}

function Footer() {
  return (
    <footer className="footer">
      <div className="container">
        <nav aria-label="Footer">
          <Link to="/about">About</Link>
          <Link to="/terms">Terms &amp; conditions</Link>
          <Link to="/privacy">Privacy</Link>
          <a href="mailto:appdev@automatesolutionsinc.com">Contact</a>
        </nav>
      </div>
    </footer>
  )
}

function Toasts() {
  const toasts = useUiStore(s => s.toasts)
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map(t => (
        <div key={t.id} className="toast">
          {t.tone === 'success' ? <CircleCheck size={18} aria-hidden /> : <Info size={18} aria-hidden />}
          {t.message}
        </div>
      ))}
    </div>
  )
}
