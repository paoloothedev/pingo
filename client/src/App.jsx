import { useState, useEffect, useCallback, useRef } from 'react'
import { Routes, Route, Navigate, useParams, useLocation, useNavigate } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import Sidebar from './components/Sidebar'
import Layout from './components/Layout'
import AiLauncher from './components/AiLauncher'
import Dashboard from './components/Dashboard'
import LeadsTable from './components/LeadsTable'
import DeadList from './components/DeadList'
import Campaigns from './components/Campaigns'
import CampaignPage from './components/CampaignPage'
import BroadcastPage from './components/BroadcastPage'
import Settings from './components/Settings'
import Import from './components/Import'
import LeadModal from './components/LeadModal'
import Toast from './components/Toast'
import ClockWidget from './components/ClockWidget'
import Login from './components/Login'
import GoogleMapsScraper from './components/GoogleMapsScraper'
import ProjectPicker from './components/ProjectPicker'
import DealsBoard from './components/DealsBoard'
import CompaniesList from './components/CompaniesList'
import ContactPage from './components/ContactPage'
import CompanyPage from './components/CompanyPage'
import GlobalSearch from './components/GlobalSearch'
import Duplicates from './components/Duplicates'
import Inbox from './components/Inbox'
import TasksPage from './components/TasksPage'
import FollowUps from './components/FollowUps'
import { setCurrentUser, can } from './permissions'
import { getStats, getStages, getTags, getCampaigns, getSettings, getProjects, setCurrentProjectId, getSetupStatus, getInboxUnread, getTaskCounts, getWaHealth, getFollowupCounts } from './api'
import SetupWizard from './components/SetupWizard'
import ForcePasswordChange from './components/ForcePasswordChange'
import Tour, { tourSeen } from './components/Tour'

const pageVariants = {
  initial: { opacity: 0, y: 12 },
  animate: { opacity: 1, y: 0, transition: { duration: 0.3, ease: [0.16, 1, 0.3, 1] } },
  exit: { opacity: 0, y: -8, transition: { duration: 0.15 } },
}

const VIEWS = ['dashboard', 'inbox', 'followups', 'tasks', 'leads', 'deals', 'companies', 'contact', 'company', 'duplicates', 'scraper', 'campaigns', 'broadcast', 'dead', 'settings', 'import']
// Record pages highlight their list in the sidebar
const NAV_PARENT = { contact: 'leads', company: 'companies', duplicates: 'leads', broadcast: 'campaigns', dead: 'leads' }

export default function App() {
  const [darkMode, setDarkMode] = useState(() => localStorage.getItem('darkMode') === 'true')
  const [user, setUser] = useState(null)
  const [authChecked, setAuthChecked] = useState(false)
  const [setupNeeded, setSetupNeeded] = useState(false)
  const navigate = useNavigate()

  useEffect(() => {
    fetch('/api/auth/me', { credentials: 'include' })
      .then(r => r.ok ? r.json() : null)
      .then(async data => {
        setUser(data)
        if (!data) setSetupNeeded((await getSetupStatus()).needed)
      })
      .catch(() => {})
      .finally(() => setAuthChecked(true))
  }, [])

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode)
  }, [darkMode])

  const toggleDarkMode = useCallback(() => {
    setDarkMode(prev => {
      const next = !prev
      localStorage.setItem('darkMode', next)
      document.documentElement.classList.toggle('dark', next)
      return next
    })
  }, [])

  const handleLogout = useCallback(async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' })
    } catch {}
    setUser(null)
    setCurrentProjectId(null)
  }, [])

  setCurrentUser(user)

  if (!authChecked) return null

  if (setupNeeded && !user) {
    return <SetupWizard onDone={(u) => { setSetupNeeded(false); setUser(u); navigate(`/p/${u.project_id}/dashboard`, { replace: true }) }} />
  }

  if (!user) {
    return <Login onLogin={setUser} />
  }

  if (user.must_change_password) {
    return <ForcePasswordChange user={user} onLogout={handleLogout}
      onDone={() => setUser(u => ({ ...u, must_change_password: false, default_password: false }))} />
  }

  return (
    <Routes>
      <Route
        path="/"
        element={
          <ProjectPicker
            user={user}
            onLogout={handleLogout}
            darkMode={darkMode}
            toggleDarkMode={toggleDarkMode}
          />
        }
      />
      <Route
        path="/p/:projectId/*"
        element={
          <ProjectShell
            user={user}
            onLogout={handleLogout}
            darkMode={darkMode}
            toggleDarkMode={toggleDarkMode}
          />
        }
      />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}

function ProjectShell({ user, onLogout, darkMode, toggleDarkMode }) {
  const { projectId } = useParams()
  const location = useLocation()
  const navigate = useNavigate()

  // Set project id SYNCHRONOUSLY during render — before any child effects fire.
  // (Child useEffects run before parent useEffects, so setting it only in an
  // effect causes a race where the first data fetches go out without the header.)
  setCurrentProjectId(projectId)

  const [refreshId, setRefreshId] = useState(0)
  const [assistantProject, setAssistantProject] = useState(null)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => localStorage.getItem('sidebarCollapsed') === 'true')
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const menuButtonRef = useRef(null)
  const [stats, setStats] = useState(null)
  const [stages, setStages] = useState([])
  const [tags, setTags] = useState([])
  const [campaigns, setCampaigns] = useState([])
  const [leadModalOpen, setLeadModalOpen] = useState(false)
  const [editingLeadId, setEditingLeadId] = useState(null)
  const [toastMsg, setToastMsg] = useState(null)
  const [timezone, setTimezone] = useState(() => localStorage.getItem('timezone') || 'UTC')
  const [project, setProject] = useState(null)
  const [projectError, setProjectError] = useState(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [showCompanies, setShowCompanies] = useState(false)
  const [showClock, setShowClock] = useState(false)
  const [touring, setTouring] = useState(false)
  const [unreadChats, setUnreadChats] = useState(0)
  const [dueTasks, setDueTasks] = useState(0)
  const [dueFollowups, setDueFollowups] = useState(0)
  const toastTimer = useRef(null)

  // Derive view from path: /p/:projectId/dashboard → 'dashboard'
  const pathParts = location.pathname.split('/')
  const rawView = pathParts[3] || 'dashboard'
  const view = VIEWS.includes(rawView) ? rawView : 'dashboard'
  const recordId = pathParts[4] || null

  // Verify project exists (header already set during render above)
  useEffect(() => {
    let cancelled = false
    getProjects()
      .then(list => {
        if (cancelled) return
        const p = list.find(x => x.id === projectId)
        if (!p) {
          setProjectError('Workspace not found')
          navigate('/', { replace: true })
        } else {
          setProject(p)
          setProjectError(null)
        }
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [projectId, navigate])

  // First visit: show the tour once the menu has rendered
  useEffect(() => {
    if (tourSeen()) return
    const t = setTimeout(() => setTouring(true), 900)
    return () => clearTimeout(t)
  }, [])

  // Unread chats for the menu badge
  const seesInbox = can(user, 'whatsapp.view')
  const loadUnread = useCallback(async () => {
    try { setUnreadChats((await getInboxUnread()).chats) } catch {}
  }, [])
  // Show workspace-wide outreach status and the next scheduled or estimated change.
  const [waBlock, setWaBlock] = useState(null)
  const seesWa = can(user, 'whatsapp.view') || can(user, 'broadcast.view') || can(user, 'campaigns.send')
  useEffect(() => {
    setWaBlock(null)
    if (!seesWa || !projectId) return
    let active = true
    const load = async () => {
      try {
        const health = await getWaHealth()
        if (!active) return
        if (health.restricted_until) setWaBlock({ kind: 'restricted', until: health.restricted_until, reason: health.restricted_reason })
        else if (health.paused_until) setWaBlock({ kind: 'paused', until: health.paused_until, reason: health.pause_reason })
        else if (health.multiplier < 1) {
          const reason = health.reduced_until ? 'The number is in a recovery period after an earlier pause.' :
            health.events?.find(event => event.points > 0 && event.detail)?.detail || 'The health score reduced the allowance for first messages.'
          setWaBlock({ kind: 'slowed', until: health.estimated_normal_at, reason })
        } else setWaBlock(null)
      } catch {}
    }
    load()
    const t = setInterval(load, 30000)
    return () => { active = false; clearInterval(t) }

  }, [seesWa, projectId, refreshId])

  // Overdue + due-today tasks for the menu badge
  const seesTasks = can(user, 'leads.view') || can(user, 'deals.view')
  const loadTaskCounts = useCallback(async () => {
    try { setDueTasks((await getTaskCounts()).today) } catch {}
  }, [])
  // Follow-ups due today, overdue, or waiting for our reply: the menu badge
  const loadFollowupCounts = useCallback(async () => {
    try { setDueFollowups((await getFollowupCounts()).total) } catch {}
  }, [])
  useEffect(() => {
    if (!can(user, 'leads.view') || !projectId) return
    loadFollowupCounts()
    const t = setInterval(loadFollowupCounts, 60000)
    return () => clearInterval(t)
  }, [user, projectId, loadFollowupCounts, refreshId])

  useEffect(() => {
    if (!seesTasks || !projectId) return
    loadTaskCounts()
    const t = setInterval(loadTaskCounts, 60000)
    return () => clearInterval(t)
  }, [seesTasks, projectId, loadTaskCounts, refreshId])

  useEffect(() => {
    if (!seesInbox) return
    loadUnread()
    const t = setInterval(loadUnread, 30000)
    return () => clearInterval(t)
  }, [seesInbox, projectId, loadUnread])

  const showToast = useCallback((msg, warn = false) => {
    setToastMsg({ msg, warn })
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToastMsg(null), 3200)
  }, [])

  const refresh = useCallback(() => {
    setRefreshId(r => r + 1)
  }, [])

  // Refresh data when project or view changes
  useEffect(() => {
    refresh()
  }, [projectId, refresh])

  const loadStats = useCallback(async () => {
    try {
      const s = await getStats()
      setStats(s)
    } catch {}
  }, [])

  useEffect(() => { loadStats() }, [loadStats, refreshId])

  const loadStages = useCallback(async () => {
    try {
      const s = await getStages()
      setStages(s)
    } catch {}
  }, [])

  const loadTags = useCallback(async () => {
    try {
      const t = await getTags()
      setTags(t)
    } catch {}
  }, [])

  useEffect(() => { loadStages() }, [loadStages, refreshId])
  useEffect(() => { loadTags() }, [loadTags, refreshId])

  const loadCampaigns = useCallback(async () => {
    try {
      const c = await getCampaigns()
      setCampaigns(c)
    } catch {}
  }, [])

  useEffect(() => {
    loadCampaigns()
  }, [loadCampaigns, refreshId])

  useEffect(() => {
    (async () => {
      try {
        const s = await getSettings()
        setShowCompanies(s.show_companies === '1')
        setShowClock(s.show_clock === '1')
        if (s.timezone) {
          setTimezone(s.timezone)
          localStorage.setItem('timezone', s.timezone)
        }
      } catch {}
    })()
  }, [refreshId])

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed(prev => {
      const next = !prev
      localStorage.setItem('sidebarCollapsed', next)
      return next
    })
  }, [])

  const openMobileMenu = useCallback(() => setMobileMenuOpen(true), [])
  const closeMobileMenu = useCallback(() => setMobileMenuOpen(false), [])

  const goView = useCallback((v) => {
    navigate(`/p/${projectId}/${v}`)
    refresh()
  }, [navigate, projectId, refresh])

  // Ctrl/Cmd+K opens global search
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setSearchOpen(true) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const onSearchPick = useCallback((kind, id) => {
    if (kind === 'contact') goView(`contact/${id}`)
    else if (kind === 'company') goView(`company/${id}`)
    else if (kind === 'deal') goView(`deals?deal=${id}`)
  }, [goView])

  const openLeadModal = useCallback((id) => {
    setEditingLeadId(id)
    setLeadModalOpen(true)
  }, [])

  const closeLeadModal = useCallback(() => {
    setLeadModalOpen(false)
    setEditingLeadId(null)
  }, [])

  const renderView = () => {
    switch (view) {
      case 'dashboard':
        return <Dashboard stats={stats} loadStats={loadStats} refreshId={refreshId} goView={goView} openLeadModal={openLeadModal} />
      case 'followups':
        return <FollowUps user={user} goView={goView} showToast={showToast} onCountsChange={() => { loadFollowupCounts(); loadTaskCounts() }} initialTab={recordId} />
      case 'tasks':
        return <TasksPage goView={goView} showToast={showToast} onCountsChange={loadTaskCounts} />
      case 'inbox':
        return <Inbox chatId={recordId} user={user} showToast={showToast} goView={goView} onUnreadChange={loadUnread} />
      case 'leads':
        return <LeadsTable user={user} stages={stages} tags={tags} campaigns={campaigns} refreshId={refreshId} openLeadModal={openLeadModal} showToast={showToast} refresh={refresh} goView={goView} />
      case 'duplicates':
        return <Duplicates user={user} showToast={showToast} goView={goView} refresh={refresh} />
      case 'companies':
        return <CompaniesList user={user} refreshId={refreshId} showToast={showToast} goView={goView} />
      case 'contact':
        return <ContactPage id={recordId} user={user} stages={stages} refreshId={refreshId} showToast={showToast} goView={goView} openLeadModal={openLeadModal} />
      case 'company':
        return <CompanyPage id={recordId} user={user} refreshId={refreshId} showToast={showToast} goView={goView} />
      case 'deals':
        return <DealsBoard user={user} refreshId={refreshId} showToast={showToast} goView={goView} />
      case 'scraper':
        return <GoogleMapsScraper campaigns={campaigns} showToast={showToast} refresh={refresh} goView={goView} />
      case 'dead':
        return <DeadList stages={stages} tags={tags} campaigns={campaigns} refreshId={refreshId} openLeadModal={openLeadModal} showToast={showToast} refresh={refresh} goView={goView} />
      case 'campaigns':
        return recordId
          ? <CampaignPage id={recordId} stages={stages} showToast={showToast} refresh={refresh} goView={goView} />
          : <Campaigns refreshId={refreshId} showToast={showToast} refresh={refresh} goView={goView} />
      case 'broadcast':
        return <BroadcastPage id={recordId} showToast={showToast} goView={goView} />
      case 'settings':
        return <Settings onOpenAssistant={() => setAssistantProject(projectId)} user={user} stages={stages} loadStages={loadStages} tags={tags} loadTags={loadTags} refreshId={refreshId} showToast={showToast} refresh={refresh} />
      case 'import':
        return <Import showToast={showToast} refresh={refresh} goView={goView} />
      default:
        return null
    }
  }

  if (projectError) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center bg-zinc-50 dark:bg-zinc-950">
        <p className="text-sm text-zinc-500">{projectError}</p>
      </div>
    )
  }

  return (
    <div>
      <Sidebar
        view={view === 'company' && !showCompanies ? 'leads' : (NAV_PARENT[view] || view)}
        goView={goView}
        showToast={showToast}
        refresh={refresh}
        stats={stats}
        darkMode={darkMode}
        toggleDarkMode={toggleDarkMode}
        sidebarCollapsed={sidebarCollapsed}
        toggleSidebar={toggleSidebar}
        mobileMenuOpen={mobileMenuOpen}
        closeMobileMenu={closeMobileMenu}
        menuButtonRef={menuButtonRef}
        user={user}
        onLogout={onLogout}
        project={project}
        openSearch={() => setSearchOpen(true)}
        showCompanies={showCompanies}
        unreadChats={unreadChats}
        dueTasks={dueTasks}
        dueFollowups={dueFollowups}
        openTour={() => setTouring(true)}
      />
      <Layout sidebarCollapsed={sidebarCollapsed} mobileMenuOpen={mobileMenuOpen} menuButtonRef={menuButtonRef} openMobileMenu={openMobileMenu}
        openSearch={() => setSearchOpen(true)} project={project}>
        {showClock && <ClockWidget timezone={timezone} />}
        {user?.default_password && (
          <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-amber-300/60 dark:border-amber-700/50 bg-amber-50 dark:bg-amber-900/20 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
            <span className="flex-1 min-w-[200px]">You are still using the default admin password. Anyone who finds this site can log in.</span>
            <button onClick={() => goView('settings?tab=account')} className="font-medium underline underline-offset-2">Change password</button>
          </div>
        )}
        {waBlock && (
          <div role="status" className={`mb-4 flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-xs ${waBlock.kind === 'slowed'
            ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100'
            : 'border-red-300 bg-red-50 text-red-800 dark:border-red-800/60 dark:bg-red-900/20 dark:text-red-300'}`}>
            <div className="min-w-0 flex-1 break-words" dir="auto">
              <p className="font-semibold">{waBlock.kind === 'restricted' ? 'WhatsApp restricted this number' : waBlock.kind === 'paused' ? 'WhatsApp outreach is paused' : 'WhatsApp outreach is slowed'}</p>
              {waBlock.reason && <p>{waBlock.reason}</p>}
              {waBlock.until && <p>{waBlock.kind === 'slowed' ? 'Estimated return to normal pacing' : 'Outreach blocked until'} {new Date(waBlock.until).toLocaleString()}</p>}
              {waBlock.kind !== 'slowed' && <p>You can still reply to people who wrote in the past 24 hours.</p>}
            </div>
            <button onClick={() => goView('settings?tab=whatsapp')} className="font-medium underline underline-offset-2">Status and actions</button>
          </div>
        )}
        <AnimatePresence mode="wait">
          <motion.div
            key={projectId + (view === 'inbox' ? 'inbox' : view + (recordId || ''))}
            variants={pageVariants}
            initial="initial"
            animate="animate"
            exit="exit"
          >
            {renderView()}
          </motion.div>
        </AnimatePresence>
      </Layout>

      {leadModalOpen && (
        <LeadModal leadId={editingLeadId} stages={stages} tags={tags} close={closeLeadModal} showToast={showToast} refresh={refresh} />
      )}

      {touring && <Tour close={() => setTouring(false)} />}
      <GlobalSearch open={searchOpen} close={() => setSearchOpen(false)} onPick={onSearchPick} />
      {can(user, 'settings.edit') && <AiLauncher key={projectId} open={assistantProject === projectId}
        pageContext={assistantProject === projectId ? { path: location.pathname, view, recordId } : null}
        onOpen={() => setAssistantProject(projectId)} onClose={() => setAssistantProject(null)}
        onCampaignPrepared={['campaigns.view', 'campaigns.edit', 'leads.import', 'leads.edit'].every(permission => can(user, permission))
          ? runId => { setAssistantProject(null); goView(`campaigns?prep=${encodeURIComponent(runId)}`) } : undefined} />}
      <Toast msg={toastMsg} />
    </div>
  )
}
