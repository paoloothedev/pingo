import InstallPingo from './InstallPingo'
import { useEffect, useRef } from 'react'
import PingoBrand from './PingoBrand'
import { motion, AnimatePresence } from 'framer-motion'
import { useNavigate } from 'react-router-dom'
import {
  ChartLine, Users, Megaphone, GearSix, Upload,
  X, SidebarSimple, SunDim, MoonStars, DotsThree, SignOut, UserCircle, EnvelopeSimple, MagnifyingGlass, GithubLogo, SquaresFour, Handshake, Buildings, Compass, ChatCircleText, CheckSquare, ArrowsClockwise } from '@phosphor-icons/react'
import { can } from '../permissions'

const NAV_ITEMS = [
  { id: 'dashboard', label: 'Dashboard', icon: ChartLine, perms: ['dashboard.view', 'leads.view'] },
  { id: 'inbox', label: 'Inbox', icon: ChatCircleText, perms: ['whatsapp.view'] },
  { id: 'followups', label: 'Follow-ups', icon: ArrowsClockwise, perms: ['leads.view'] },
  { id: 'tasks', label: 'Tasks', icon: CheckSquare, perms: ['leads.view', 'deals.view'] },
  { id: 'leads', label: 'Contacts', icon: Users, perms: ['leads.view'] },
  { id: 'companies', label: 'Companies', icon: Buildings, perms: ['leads.view'] },
  { id: 'deals', label: 'Deals', icon: Handshake, perms: ['deals.view'] },
  { id: 'scraper', label: 'Find Businesses', icon: MagnifyingGlass, perms: ['leads.import'] },
  { id: 'campaigns', label: 'Campaigns', icon: Megaphone, perms: ['campaigns.view'] },
  { id: 'settings', label: 'Settings', icon: GearSix, perms: [] },
  { id: 'import', label: 'Import', icon: Upload, perms: ['leads.import'] },
]

const containerVariants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: { staggerChildren: 0.03, delayChildren: 0.1 }
  }
}

const itemVariants = {
  hidden: { opacity: 0, x: -12 },
  visible: { opacity: 1, x: 0, transition: { type: 'spring', stiffness: 120, damping: 20 } }
}

export default function Sidebar({ view, goView, stats, darkMode, toggleDarkMode, sidebarCollapsed: desktopCollapsed, toggleSidebar, mobileMenuOpen, closeMobileMenu, menuButtonRef, user, onLogout, project, openSearch, showCompanies, openTour, unreadChats = 0, dueTasks = 0, dueFollowups = 0 }) {
  const navigate = useNavigate()
  const sidebarCollapsed = desktopCollapsed && !mobileMenuOpen
  const drawerRef = useRef(null)
  const closeRef = useRef(null)

  useEffect(() => {
    if (!mobileMenuOpen) return
    const media = window.matchMedia('(min-width: 768px)')
    const closeOnDesktop = () => {
      if (media.matches) closeMobileMenu()
    }
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeRef.current?.focus()
    media.addEventListener('change', closeOnDesktop)
    return () => {
      document.body.style.overflow = previousOverflow
      media.removeEventListener('change', closeOnDesktop)
      requestAnimationFrame(() => menuButtonRef.current?.focus())
    }
  }, [mobileMenuOpen, closeMobileMenu, menuButtonRef])

  const handleDrawerKeys = event => {
    if (!mobileMenuOpen) return
    if (event.key === 'Escape') closeMobileMenu()
    if (event.key !== 'Tab') return
    const controls = Array.from(drawerRef.current.querySelectorAll('button, a[href]'))
      .filter(element => element.getClientRects().length > 0 && !element.disabled)
    const first = controls[0]
    const last = controls.at(-1)
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last?.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first?.focus()
    }
  }

  const goProjects = () => {
    closeMobileMenu()
    navigate('/')
  }

  return (
    <>
      {mobileMenuOpen && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-40 md:hidden" onClick={closeMobileMenu} />
      )}
      <aside
        id="pingo-sidebar"
        ref={drawerRef}
        role={mobileMenuOpen ? 'dialog' : undefined}
        aria-modal={mobileMenuOpen ? true : undefined}
        aria-label="Workspace navigation"
        onKeyDown={handleDrawerKeys}
        className={`pingo-drawer fixed inset-y-0 left-0 z-50 flex w-[min(20rem,90vw)] flex-col overflow-hidden border-r border-white/10 bg-pingo-rail text-zinc-100 transition-[transform,width] motion-reduce:transition-none ${
          mobileMenuOpen ? 'visible translate-x-0' : 'invisible -translate-x-full'
        } md:visible md:translate-x-0 ${sidebarCollapsed ? 'md:w-16' : 'md:w-60'}`}
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 px-3 py-2.5 md:px-2">
          <button onClick={goProjects} title="All workspaces" aria-label="All workspaces"
            className={`flex min-h-11 min-w-0 flex-1 items-center rounded-lg hover:bg-white/10 ${sidebarCollapsed ? 'justify-center' : 'gap-2.5 px-2'}`}>
            <PingoBrand compact markOnly />
            {!sidebarCollapsed && (
              <span className="min-w-0 text-left">
                <span className="block text-sm font-bold">Pingo</span>
                {project && <span className="block truncate text-xs text-zinc-300">{project.name}</span>}
              </span>
            )}
          </button>
          <button type="button" ref={closeRef} onClick={closeMobileMenu} aria-label="Close menu"
            className="grid size-11 shrink-0 place-items-center rounded-lg text-zinc-300 hover:bg-white/10 md:hidden">
            <X size={20} />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
          {openSearch && (
            <div className="hidden px-2 pt-3 md:block">
              <button onClick={openSearch} title="Search (Ctrl+K)"
                className={`w-full flex items-center h-9 rounded-lg text-sm text-zinc-400 bg-zinc-800/60 hover:bg-zinc-800 hover:text-zinc-200 transition-colors ${sidebarCollapsed ? 'justify-center px-0' : 'px-3 gap-2.5'}`}>
                <MagnifyingGlass size={16} className="shrink-0" />
                {!sidebarCollapsed && <><span className="flex-1 text-left text-xs">Search…</span><kbd className="text-[10px] text-zinc-500 border border-zinc-700 rounded px-1">Ctrl K</kbd></>}
              </button>
            </div>
          )}

          <div className={`hidden px-2 pt-2 md:flex ${sidebarCollapsed ? 'justify-center' : ''}`}>
            <InstallPingo iconOnly={sidebarCollapsed} className="min-h-10 px-3 text-xs text-pingo-mint hover:bg-white/10" />
          </div>

          <motion.nav
            variants={containerVariants}
            initial="hidden"
            animate="visible"
            className="flex-1 shrink-0 space-y-0.5 px-2 py-3"
          >
            {NAV_ITEMS.filter(item => (showCompanies || item.id !== 'companies')).filter(item => can(user, ...item.perms)).map(item => {
              const Icon = item.icon
              const isActive = view === item.id
              return (
                <motion.button
                  key={item.id}
                  data-tour={item.id}
                  variants={itemVariants}
                  onClick={() => { goView(item.id); closeMobileMenu() }}
                  whileTap={{ scale: 0.97 }}
                  className={`w-full flex items-center rounded-lg text-sm font-medium transition-colors relative ${
                    sidebarCollapsed ? 'justify-center h-10' : 'px-3 min-h-11 gap-2.5 md:min-h-9'
                  } ${
                    isActive
                      ? 'bg-pingo-mint/10 text-pingo-mint'
                      : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/50'
                  }`}
                  aria-current={isActive ? 'page' : undefined}
                  title={sidebarCollapsed ? item.label : undefined}
                >
                  <Icon size={18} weight={isActive ? 'fill' : 'regular'} className="shrink-0" />
                  {!sidebarCollapsed && <span className="truncate text-sm md:text-xs">{item.label}</span>}
                  {item.id === 'followups' && dueFollowups > 0 && (
                    <span title="Due, overdue or waiting for your reply" className={`min-w-4 h-4 px-1 rounded-full bg-sky-500 text-white text-[10px] font-semibold flex items-center justify-center ${sidebarCollapsed ? 'absolute top-0.5 right-1.5' : 'ml-auto'}`}>{dueFollowups > 99 ? '99+' : dueFollowups}</span>
                  )}
                  {item.id === 'tasks' && dueTasks > 0 && (
                    <span title="Overdue or due today" className={`min-w-4 h-4 px-1 rounded-full bg-amber-500 text-white text-[10px] font-semibold flex items-center justify-center ${sidebarCollapsed ? 'absolute top-0.5 right-1.5' : 'ml-auto'}`}>{dueTasks > 99 ? '99+' : dueTasks}</span>
                  )}
                  {item.id === 'inbox' && unreadChats > 0 && (
                    <span className={`min-w-4 h-4 px-1 rounded-full bg-emerald-500 text-white text-[10px] font-semibold flex items-center justify-center ${sidebarCollapsed ? 'absolute top-0.5 right-1.5' : 'ml-auto'}`}>{unreadChats > 99 ? '99+' : unreadChats}</span>
                  )}
                  {isActive && !sidebarCollapsed && (
                    <motion.div
                      layoutId="activeNav"
                      className="absolute left-0 top-1/2 -translate-y-1/2 w-0.5 h-5 rounded-full bg-emerald-400"
                      transition={{ type: 'spring', stiffness: 200, damping: 25 }}
                    />
                  )}
                </motion.button>
              )
            })}
          </motion.nav>

          <div className={`hidden px-2 pb-1 md:block ${sidebarCollapsed ? 'md:flex md:justify-center' : ''}`}>
            <button
              onClick={toggleSidebar}
              className={`flex items-center rounded-lg transition-colors text-zinc-500 hover:text-zinc-300 hover:bg-zinc-800/50 ${
                sidebarCollapsed ? 'justify-center w-10 h-10' : 'w-full px-3 h-9 gap-2.5 text-xs font-medium'
              }`}
              title="Toggle sidebar"
            >
              <SidebarSimple size={16} className="shrink-0" />
              {!sidebarCollapsed && <span>Collapse</span>}
            </button>
          </div>
          <div className={`px-2 pb-3 ${sidebarCollapsed ? 'flex justify-center' : ''}`}>
            <button
              onClick={toggleDarkMode}
              className={`flex items-center rounded-lg transition-colors text-zinc-500 hover:text-zinc-300 hover:bg-zinc-800/50 ${
                sidebarCollapsed ? 'justify-center w-10 h-10' : 'w-full px-3 h-9 gap-2.5 text-xs font-medium'
              }`}
              title={darkMode ? 'Light mode' : 'Dark mode'}
            >
              {darkMode ? <SunDim size={16} className="shrink-0" /> : <MoonStars size={16} className="shrink-0" />}
              {!sidebarCollapsed && <span>{darkMode ? 'Light mode' : 'Dark mode'}</span>}
            </button>
          </div>

          {user && (
            <div className={`px-2 pb-3 border-t border-zinc-800 pt-3 ${sidebarCollapsed ? 'flex justify-center' : ''}`}>
              {!sidebarCollapsed && (
                <div className="px-1 mb-2">
                  <div className="text-[11px] font-medium text-zinc-200 truncate">{user.display_name || user.username}</div>
                  <div className="text-[10px] text-zinc-500 capitalize">{user.role}</div>
                </div>
              )}
              <button
                onClick={() => { closeMobileMenu(); openTour() }}
                className={`flex items-center rounded-lg transition-colors text-zinc-500 hover:text-zinc-200 hover:bg-zinc-800/50 ${
                  sidebarCollapsed ? 'justify-center w-10 h-10' : 'w-full px-3 h-9 gap-2.5 text-xs font-medium'
                }`}
                title="Take the tour"
              >
                <Compass size={16} className="shrink-0" />
                {!sidebarCollapsed && <span>Take the tour</span>}
              </button>
              <button
                onClick={onLogout}
                className={`flex items-center rounded-lg transition-colors text-zinc-500 hover:text-red-400 hover:bg-zinc-800/50 ${
                  sidebarCollapsed ? 'justify-center w-10 h-10' : 'w-full px-3 h-9 gap-2.5 text-xs font-medium'
                }`}
                title="Sign out"
              >
                <SignOut size={16} className="shrink-0" />
                {!sidebarCollapsed && <span>Sign out</span>}
              </button>
            </div>
          )}

          <div className={`px-2 pb-2 border-t border-zinc-800 pt-2 ${sidebarCollapsed ? 'hidden' : ''}`}>
            <div className="px-3 py-2 space-y-1.5">
              <div className="flex items-center gap-1.5">
                <a href="https://github.com/paoloothedev/pingo" target="_blank" rel="noopener"
                  className="text-[10px] text-zinc-500 hover:text-zinc-300 transition-colors flex items-center gap-1">
                  <GithubLogo size={11} /> v1.0.0
                </a>
              </div>
              <div className="text-[10px] text-zinc-600">
                by <a href="https://paoloothedev.com" target="_blank" rel="noopener" className="text-zinc-500 hover:text-emerald-400 transition-colors">PaoloTheDev</a>
              </div>
            </div>
          </div>


        </div>
      </aside>
    </>
  )
}
