import { motion } from 'framer-motion'
import { List, MagnifyingGlass } from '@phosphor-icons/react'
import InstallPingo from './InstallPingo'
import PingoBrand from './PingoBrand'

export default function Layout({ children, sidebarCollapsed, mobileMenuOpen, menuButtonRef, openMobileMenu, openSearch, project }) {
  return (
    <div className="min-h-[100dvh] bg-zinc-50 dark:bg-zinc-950" inert={mobileMenuOpen ? '' : undefined}>
      <header className="pingo-mobile-header sticky top-0 z-30 flex items-center gap-2 border-b border-zinc-200 bg-white/95 py-1.5 backdrop-blur dark:border-zinc-800 dark:bg-zinc-950/95 md:hidden">
        <button ref={menuButtonRef} onClick={openMobileMenu} aria-label="Open menu" aria-controls="pingo-sidebar" aria-expanded={mobileMenuOpen}
          className="flex size-11 shrink-0 items-center justify-center rounded-lg text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800">
          <List size={22} />
        </button>
        <PingoBrand compact markOnly />
        <span className="min-w-0 flex-1 truncate text-sm font-semibold">{project?.name || 'Workspace'}</span>
        {openSearch && (
          <button type="button" onClick={openSearch} aria-label="Search"
            className="flex size-11 shrink-0 items-center justify-center rounded-lg text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800">
            <MagnifyingGlass size={20} />
          </button>
        )}
        <InstallPingo iconOnly className="size-11 justify-center text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800" />
      </header>
      <main className={`pingo-content min-w-0 transition-[margin] duration-300 md:p-6 lg:p-8 ${sidebarCollapsed ? 'md:ml-16' : 'md:ml-60'}`}>
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.2 }}>
          {children}
        </motion.div>
      </main>
    </div>
  )
}
