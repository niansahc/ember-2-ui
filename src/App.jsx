/**
 * App: root component and global state orchestrator.
 *
 * Manages view routing (splash → chat), lock screen, onboarding,
 * PIN setup, sidebar/settings modals, keyboard shortcuts, and
 * session restore from localStorage.
 */
import { useState, useCallback, useEffect, useRef } from 'react'
import Splash from './components/Splash/Splash.jsx'
import StartCheck from './components/Splash/StartCheck.jsx'
import Sidebar from './components/Sidebar/Sidebar.jsx'
import Chat from './components/Chat/Chat.jsx'
import Settings from './components/Settings/Settings.jsx'
import BugReport from './components/BugReport/BugReport.jsx'
import About from './components/About/About.jsx'
import LockScreen from './components/LockScreen/LockScreen.jsx'
import PinSetup from './components/LockScreen/PinSetup.jsx'
import PinChange from './components/LockScreen/PinChange.jsx'
import ServiceStatus from './components/ServiceStatus/ServiceStatus.jsx'
import Onboarding from './components/Onboarding/Onboarding.jsx'
import { Search, GitBranch, Database, Flame, X, MoreVertical } from 'lucide-react'
import { getModel as realGetModel, getPinStatusStrict, getPreferencesStrict, updatePreferences, getDeveloperStatus } from './api/ember.js'
import { claimModelReply } from './utils/modelReplyOrder.js'
import { useChat } from './hooks/useChat.js'
import { parseEmberTimestamp } from './utils/parseTimestamp.js'
import { isValidConversationId } from './utils/conversationId.js'
import { useTour } from './hooks/useTour.js'
import { useIdleTimeout } from './hooks/useIdleTimeout.js'
import './App.css'
import './styles/tour.css'

// localStorage key for the active conversation id (session restore on refresh).
const SAVED_SESSION_KEY = 'ember_active_session'

// Stands in for preferences that failed to load: assume the locks are on, and
// skip everything meant for new users. web_search needs an explicit false
// because a missing key reads as on.
const PREFS_UNKNOWN = {
  lock_on_launch: true,
  idle_lock_enabled: true,
  onboarding_complete: true,
  pin_setup_dismissed: true,
  web_search: false,
}

const lockPrefsFrom = (prefs) => ({
  lock_on_launch: prefs.lock_on_launch || false,
  idle_timeout: prefs.idle_timeout || 15,
  idle_lock_enabled: prefs.idle_lock_enabled || false,
})

/** Forget the saved active conversation. localStorage can throw (private mode), so never let it. */
function forgetSavedSession() {
  try { localStorage.removeItem(SAVED_SESSION_KEY) } catch {}
}

// Abbreviate model IDs for the header pill (e.g. "claude-3-haiku-..." → "Claude Haiku").
function displayModelName(name) {
  if (!name) return ''
  if (name.startsWith('claude-')) {
    if (name.includes('haiku')) return 'Claude Haiku'
    if (name.includes('sonnet')) return 'Claude Sonnet'
    if (name.includes('opus')) return 'Claude Opus'
    return name
  }
  if (name.startsWith('gpt-')) return name
  return name.length > 15 ? name.slice(0, 13) + '...' : name
}

export default function App() {
  const [view, setView] = useState('splash')
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsInitialTab, setSettingsInitialTab] = useState(null)
  const [bugReportOpen, setBugReportOpen] = useState(false)
  const [aboutOpen, setAboutOpen] = useState(false)
  const [activeConversation, setActiveConversation] = useState(null)
  const [activeProject, setActiveProject] = useState('general')
  const [model, setModel] = useState(null)
  // 'checking' | 'pin-failed' | 'ready'. Nothing of the app renders until
  // 'ready', so it can't be seen before it locks. Whatever runs without
  // rendering (shortcuts, session restore) has to check `appOpen` itself.
  const [startCheck, setStartCheck] = useState('checking')
  const [startAttempt, setStartAttempt] = useState(0)
  const [prefsFailed, setPrefsFailed] = useState(false)
  const [isLocked, setIsLocked] = useState(false)
  const appOpen = startCheck === 'ready' && !isLocked
  const [showPinSetup, setShowPinSetup] = useState(false)
  const [showPinChange, setShowPinChange] = useState(false)
  const [showOnboarding, setShowOnboarding] = useState(false)
  const [onboardingInitial, setOnboardingInitial] = useState({ profile: {}, lodestone: {} })
  // Returning-user greeting, populated from prefs after first load.
  // `userName` is parsed from onboarding's free-form identity answer.
  // `hasOnboarded` gates between the welcome copy (first-timers) and
  // the personalized time-of-day greeting (returning users).
  const [userName, setUserName] = useState(null)
  const [hasOnboarded, setHasOnboarded] = useState(false)
  const [pinIsSet, setPinIsSet] = useState(false)
  const [lockPrefs, setLockPrefs] = useState({ lock_on_launch: false, idle_timeout: 15 })
  const [devMode, setDevMode] = useState(false)
  const [devVaultLabel, setDevVaultLabel] = useState(null)
  // Bumped on every vault swap; used as Sidebar's key so it remounts and
  // reloads its vault-scoped lists. See handleVaultSwapped.
  const [vaultEpoch, setVaultEpoch] = useState(0)
  const [webSearchOn, setWebSearchOn] = useState(false)

  const [deviationOn, setDeviationOn] = useState(false)

  // `model` feeds useChat so a failed request can name the right provider in
  // the error copy (Ollama vs Anthropic vs OpenAI). It is already in hand from
  // the Splash /api/health handshake, so this costs no extra request. Null is
  // fine: the copy falls back to provider-neutral wording.
  const { messages, isStreaming, streamingStatus, sessionId, sendMessage, stopStreaming, clearMessages, loadConversation, regenerate, setProjectForNewConversation, setChatOptions, editAndResend } = useChat({ model })
  const [bareMode, setBareMode] = useState(false)
  const [vaultOff, setVaultOff] = useState(false)

  // Mobile overflow menu ("⋯"): collapses the right-side action cluster
  // below 600px so the header fits a single row on phones. Mirrors the
  // ServiceStatus open/outside-click pattern; hidden on desktop via CSS.
  const [overflowOpen, setOverflowOpen] = useState(false)
  const overflowRef = useRef(null)

  // Guided first-run tour: shows once for new users, when nothing covers the app
  useTour(
    appOpen && !showOnboarding && !showPinSetup && !showPinChange &&
    !settingsOpen && !aboutOpen && !bugReportOpen,
  )

  /**
   * Take over everything App keeps from a preferences load. `identity` is a
   * free-form string like "Alex, they/them": the Chat component parses out the
   * first name at render time.
   */
  function applyPreferences(prefs) {
    setLockPrefs(lockPrefsFrom(prefs))
    setHasOnboarded(!!prefs.onboarding_complete)
    setUserName(prefs.onboarding_profile_answers?.identity || null)
    // feature flags for header icons
    setWebSearchOn(prefs.web_search !== false)
    setDeviationOn(prefs.deviation_enabled || false)
  }

  // Check PIN status and lock preferences on app load
  useEffect(() => {
    if (view !== 'chat') return
    let cancelled = false
    async function checkLock() {
      try {
        const [pinStatus, loadedPrefs] = await Promise.all([
          getPinStatusStrict(),
          getPreferencesStrict().catch(() => null),
        ])
        if (cancelled) return
        setPinIsSet(pinStatus.pin_set)
        setPrefsFailed(!loadedPrefs)
        setStartCheck('ready')
        const prefs = loadedPrefs ?? PREFS_UNKNOWN
        applyPreferences(prefs)

        // Lock on launch if PIN is set and lock_on_launch is enabled
        if (pinStatus.pin_set && prefs.lock_on_launch) {
          setIsLocked(true)
        }

        // Show onboarding for new users who haven't completed it
        if (!prefs.onboarding_complete) {
          setOnboardingInitial({
            profile: prefs.onboarding_profile_answers || {},
            lodestone: prefs.onboarding_lodestone_answers || {},
          })
          setShowOnboarding(true)
        }

        // Show PIN setup prompt for new users (once, after tour)
        if (!pinStatus.pin_set && !prefs.pin_setup_dismissed && prefs.first_run_tour_complete) {
          setShowPinSetup(true)
        }
      } catch {
        if (!cancelled) setStartCheck('pin-failed')
      }
    }
    checkLock()

    // Developer mode: fetch vault label for header/sidebar badges
    async function checkDevMode() {
      try {
        const result = await getDeveloperStatus()
        setDevMode(result.dev_mode || false)
        if (result.active_vault) setDevVaultLabel(result.active_vault.label)
      } catch {}
    }
    checkDevMode()
    return () => { cancelled = true }
  }, [view, startAttempt])

  // Idle timeout: lock after N minutes of inactivity
  useIdleTimeout(
    lockPrefs.idle_timeout,
    () => { if (pinIsSet) setIsLocked(true) },
    pinIsSet && lockPrefs.idle_lock_enabled && !isLocked,
  )

  // Persist new session ID to localStorage so the conversation survives a page refresh.
  // Only fires once per session, when the first message arrives and no conversation is
  // tracked yet. Subsequent messages in the same session are a no-op.
  // An error turn alone does not count: after a 404 on load the screen holds
  // only the not-found notice under a fresh session id that the backend has
  // never seen, and persisting that would restore a conversation that does
  // not exist.
  const hasRealMessage = messages.some((m) => !m.isError)
  useEffect(() => {
    if (hasRealMessage && sessionId && !activeConversation) {
      setActiveConversation(sessionId)
      try { localStorage.setItem(SAVED_SESSION_KEY, sessionId) } catch {}
    }
  }, [hasRealMessage, sessionId, activeConversation])
  // Appearance state (theme / style pack / font scale / density / motion) now
  // lives in AppearanceContext; App no longer instantiates or forwards it.

  // Close overflow menu on outside tap/click. Mirrors ServiceStatus.
  useEffect(() => {
    if (!overflowOpen) return
    function handleClick(e) {
      if (overflowRef.current && !overflowRef.current.contains(e.target)) {
        setOverflowOpen(false)
      }
    }
    document.addEventListener('pointerdown', handleClick)
    return () => document.removeEventListener('pointerdown', handleClick)
  }, [overflowOpen])

  // Global keyboard shortcuts
  useEffect(() => {
    if (!appOpen) return
    function handleKey(e) {
      // Escape closes sidebar
      if (e.key === 'Escape' && sidebarOpen) {
        setSidebarOpen(false)
        return
      }
      // Ctrl/Cmd+N: new conversation
      if ((e.ctrlKey || e.metaKey) && e.key === 'n') {
        e.preventDefault()
        handleNewConversation()
        return
      }
      // Ctrl/Cmd+Shift+E: export conversation
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'E') {
        e.preventDefault()
        exportConversation()
        return
      }
      // Ctrl/Cmd+,: open settings
      if ((e.ctrlKey || e.metaKey) && e.key === ',') {
        e.preventDefault()
        setSettingsOpen((prev) => !prev)
        return
      }
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [appOpen, sidebarOpen, messages])

  function exportConversation() {
    if (messages.length === 0) return
    const md = messages
      .map((m) => `**${m.role === 'user' ? 'You' : 'Ember'}** (${(parseEmberTimestamp(m.timestamp) || new Date()).toLocaleString()})\n\n${m.content}`)
      .join('\n\n---\n\n')
    const blob = new Blob([md], { type: 'text/markdown' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `ember-conversation-${new Date().toISOString().slice(0, 10)}.md`
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleConnected = useCallback((detectedModel) => {
    setModel(detectedModel)
    setView('chat')
    // Splash already provides the model from /api/health; no need for a
    // redundant GET /model here. Settings will fetch fresh model info when
    // opened. Dropping this saves one network request on every boot.
  }, [])

  // Restore active conversation from localStorage if one was saved. Once per
  // page load, and only when the app first opens, so nothing of it is
  // requested or held in memory before unlock.
  const restoredRef = useRef(false)
  useEffect(() => {
    if (!appOpen || restoredRef.current) return
    restoredRef.current = true
    try {
      const savedSession = localStorage.getItem(SAVED_SESSION_KEY)
      if (savedSession && !isValidConversationId(savedSession)) {
        // A leftover from before ids were validated (the string "false").
        // Clear it rather than request /conversations/<junk> on every boot.
        forgetSavedSession()
      } else if (savedSession) {
        setActiveConversation(savedSession)
        // loadConversation never rejects, so this used to be a .catch that
        // could not fire: a deleted saved session left its ID behind and every
        // reload re-requested it. Only a 404 clears it. Any other failure
        // keeps the ID, since the conversation probably still exists and the
        // error turn already says the load failed. A 404 lands on the same
        // reset as New conversation, not a hand-rolled partial copy of it.
        loadConversation(savedSession, {
          onNotFound: () => {
            clearMessages()
            setActiveConversation(null)
            forgetSavedSession()
          },
        })
      }
    } catch {}
  }, [appOpen, loadConversation, clearMessages])

  /**
   * Re-read the preferences. A failed load keeps what is in hand; a good one
   * also clears the start-up failure banner. prefsSeq drops an older reply.
   */
  const prefsSeq = useRef(0)
  function refreshPreferences() {
    const seq = ++prefsSeq.current
    getPreferencesStrict().then((prefs) => {
      if (seq !== prefsSeq.current) return
      applyPreferences(prefs)
      setPrefsFailed(false)
    }).catch(() => {})
  }

  /** A saved lock setting applies at once; the re-read outdates any reply already on its way. */
  function handlePreferenceSaved(change) {
    if (!('idle_lock_enabled' in change || 'idle_timeout' in change)) return
    setLockPrefs((prev) => ({ ...prev, ...change }))
    refreshPreferences()
  }

  /**
   * Reset every vault-scoped surface after a developer vault swap.
   *
   * Swapping vaults used to update one piece of state inside Settings and
   * nothing else, so the sidebar kept listing the previous vault's
   * conversations, the open transcript stayed on screen, and
   * `ember_active_session` still pointed at a session ID that does not exist
   * in the vault now active. The UI looked like the swap had not happened.
   *
   * `vaultEpoch` is bumped to remount Sidebar, which is the cheapest way to
   * re-run its conversation, project, and task loads without threading a
   * refresh signal through each of them.
   */
  function handleVaultSwapped(label) {
    setDevVaultLabel(label)
    clearMessages()
    setActiveConversation(null)
    setActiveProject(null)
    setBareMode(false)
    setVaultOff(false)
    setChatOptions({ bareMode: false, vaultEnabled: true })
    // The stored session belongs to the vault we just left.
    forgetSavedSession()
    setVaultEpoch((n) => n + 1)
    // Preferences are per-vault, so the ones in hand are now the wrong ones.
    // Until the new ones load, assume idle lock is on, as at app start.
    setLockPrefs(lockPrefsFrom(PREFS_UNKNOWN))
    setUserName(null)
    refreshPreferences()
  }

  function handleNewConversation(projectId) {
    clearMessages()
    setActiveConversation(null)
    setBareMode(false)
    setVaultOff(false)
    setChatOptions({ bareMode: false, vaultEnabled: true })
    forgetSavedSession()
    setSidebarOpen(false)
    // If started from a project view, assign new conversation to that project
    if (projectId && projectId !== 'general') {
      setProjectForNewConversation(projectId)
    }
  }

  function handleSelectConversation(id, projectId) {
    // Nothing to open, and writing it to localStorage would make the next
    // boot request it too. Sidebar already filters, so this is the backstop.
    if (!isValidConversationId(id)) return
    setActiveConversation(id)
    try { localStorage.setItem(SAVED_SESSION_KEY, id) } catch {}
    if (projectId) setActiveProject(projectId)
    setSidebarOpen(false)
    // Per-conversation toggles reset on any conversation entry: vault ON, bare OFF.
    // setChatOptions clears the ref-side flags so the next request sends defaults.
    setBareMode(false)
    setVaultOff(false)
    setChatOptions({ bareMode: false, vaultEnabled: true })
    // A 404 leaves the error turn on screen but starts a fresh session, so
    // the dead id must not stay as the active conversation or the saved one.
    loadConversation(id, {
      onGone: () => {
        setActiveConversation(null)
        forgetSavedSession()
      },
    })
  }

  if (view === 'splash') {
    return <Splash onConnected={handleConnected} />
  }

  if (startCheck !== 'ready') {
    return (
      <StartCheck
        failed={startCheck === 'pin-failed'}
        onRetry={() => {
          setStartCheck('checking')
          setStartAttempt((n) => n + 1)
        }}
      />
    )
  }

  // Lock screen: renders over everything when locked
  if (isLocked) {
    return <LockScreen onUnlock={() => setIsLocked(false)} />
  }

  // Onboarding: first-run structured flow
  if (showOnboarding) {
    return (
      <Onboarding
        initialProfile={onboardingInitial.profile}
        initialLodestone={onboardingInitial.lodestone}
        onComplete={(lodestoneData) => {
          setShowOnboarding(false)
          // Open Settings to Memory tab with findings expanded
          setSettingsOpen(true)
          setSettingsInitialTab('memory:expanded')
        }}
      />
    )
  }

  // PIN setup prompt: after tour, before first use
  if (showPinSetup) {
    return (
      <PinSetup
        onComplete={() => {
          setShowPinSetup(false)
          setPinIsSet(true)
        }}
        onSkip={() => {
          setShowPinSetup(false)
          updatePreferences({ pin_setup_dismissed: true }).catch(() => {})
        }}
        onAlreadySet={() => setPinIsSet(true)}
      />
    )
  }

  // PIN change flow: triggered from Settings when a PIN already exists
  if (showPinChange) {
    return (
      <PinChange
        onDone={() => setShowPinChange(false)}
        onCancel={() => setShowPinChange(false)}
      />
    )
  }

  return (
    <div className="app-layout">
      {/* Skip link: first focusable element on the page so keyboard /
          screen-reader users can bypass the sidebar + header on Tab. */}
      <a href="#main-content" className="skip-link">Skip to main content</a>
      <Sidebar
        key={vaultEpoch}
        isOpen={sidebarOpen}
        isStreaming={isStreaming}
        onClose={() => setSidebarOpen(false)}
        onNewConversation={handleNewConversation}
        activeConversationId={activeConversation}
        activeProjectId={activeProject}
        onSelectConversation={handleSelectConversation}
        onSelectProject={setActiveProject}
        onDeleteConversation={(id) => { if (activeConversation === id) clearMessages(); }}
        onOpenSettings={() => { setSettingsOpen(true); setSidebarOpen(false) }}
        onOpenAbout={() => { setAboutOpen(true); setSidebarOpen(false) }}
        devVaultLabel={devMode ? devVaultLabel : null}
      />

      <main className="app-main" id="main-content" tabIndex={-1}>
        {/* Mobile header */}
        <header className="app-header">
          <button
            className="app-menu-btn"
            onClick={() => setSidebarOpen(true)}
            aria-label="Open menu"
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <line x1="3" y1="6" x2="21" y2="6" />
              <line x1="3" y1="12" x2="21" y2="12" />
              <line x1="3" y1="18" x2="21" y2="18" />
            </svg>
          </button>
          <div className="app-header-title-group">
            <h1 className="app-header-title">Ember-2</h1>
            {devMode && devVaultLabel && (
              <span className="dev-vault-header-badge" data-testid="dev-vault-header-badge">[{devVaultLabel}]</span>
            )}
            <ServiceStatus />
            {model && (
              <button
                className="app-model-indicator"
                onClick={() => { setSettingsOpen(true); setSettingsInitialTab('general') }}
                title={model}
                aria-label={`Current model: ${model}. Click to change.`}
              >
                <span className="app-model-name">{displayModelName(model)}</span>
              </button>
            )}
            {webSearchOn && (
              <button
                className="app-feature-icon"
                onClick={() => { setSettingsOpen(true); setSettingsInitialTab('features') }}
                title="Web search is on"
                aria-label="Web search is on. Click to open Features settings."
              >
                <Search size={15} aria-hidden="true" />
              </button>
            )}
            {deviationOn && (
              <button
                className="app-feature-icon"
                onClick={() => { setSettingsOpen(true); setSettingsInitialTab('features') }}
                title="Deviation engine is on"
                aria-label="Deviation engine is on. Click to open Features settings."
              >
                <GitBranch size={15} aria-hidden="true" />
              </button>
            )}
          </div>
          <div className="app-header-actions">
            <button
              className={`app-conv-toggle ${bareMode ? 'app-conv-toggle-active' : ''}`}
              onClick={() => {
                const next = !bareMode
                setBareMode(next)
                setChatOptions({ bareMode: next })
              }}
              title={bareMode ? 'Bare mode on, personality off. Click to restore.' : 'Personality on. Click to enable bare mode.'}
              aria-label={bareMode ? 'Bare mode is on. Click to restore personality.' : 'Personality is on. Click to enable bare mode for this conversation.'}
            >
              {bareMode ? <X size={15} aria-hidden="true" /> : <Flame size={15} aria-hidden="true" />}
            </button>
            <button
              className={`app-conv-toggle ${vaultOff ? 'app-conv-toggle-active' : ''}`}
              onClick={() => {
                const next = !vaultOff
                setVaultOff(next)
                setChatOptions({ vaultEnabled: !next })
              }}
              title={vaultOff ? 'Vault off: conversation not saved' : 'Vault on: conversation saved'}
              aria-label={vaultOff ? 'Vault is off. Click to enable saving.' : 'Vault is on. Click to disable saving for this conversation.'}
            >
              <Database size={15} aria-hidden="true" />
            </button>
            {messages.length > 0 && (
              <button
                className="app-header-btn"
                onClick={exportConversation}
                aria-label="Export conversation"
                title="Export (Ctrl+Shift+E)"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
              </button>
            )}
            {/* Overflow "⋯": mobile only (CSS-gated). Surfaces the three
                actions above so the header can fit a single row at 360px. */}
            <div className="app-overflow" ref={overflowRef}>
              <button
                className="app-header-btn app-overflow-btn"
                onClick={() => setOverflowOpen((v) => !v)}
                aria-label="More actions"
                aria-expanded={overflowOpen}
                aria-haspopup="menu"
                title="More actions"
                data-testid="overflow-btn"
              >
                <MoreVertical size={18} aria-hidden="true" />
              </button>
              {overflowOpen && (
                <div className="app-overflow-panel" role="menu" data-testid="overflow-panel">
                  <button
                    role="menuitem"
                    className="app-overflow-item"
                    onClick={() => {
                      const next = !bareMode
                      setBareMode(next)
                      setChatOptions({ bareMode: next })
                      setOverflowOpen(false)
                    }}
                  >
                    {bareMode ? <X size={16} aria-hidden="true" /> : <Flame size={16} aria-hidden="true" />}
                    <span>Bare mode</span>
                    <span className="app-overflow-state">{bareMode ? 'On' : 'Off'}</span>
                  </button>
                  <button
                    role="menuitem"
                    className="app-overflow-item"
                    onClick={() => {
                      const next = !vaultOff
                      setVaultOff(next)
                      setChatOptions({ vaultEnabled: !next })
                      setOverflowOpen(false)
                    }}
                  >
                    <Database size={16} aria-hidden="true" />
                    <span>Save to vault</span>
                    <span className="app-overflow-state">{vaultOff ? 'Off' : 'On'}</span>
                  </button>
                  {messages.length > 0 && (
                    <button
                      role="menuitem"
                      className="app-overflow-item"
                      onClick={() => {
                        exportConversation()
                        setOverflowOpen(false)
                      }}
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                        <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
                        <polyline points="7 10 12 15 17 10" />
                        <line x1="12" y1="15" x2="12" y2="3" />
                      </svg>
                      <span>Export conversation</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          <button
            className="app-header-btn"
            onClick={() => setSettingsOpen(true)}
            aria-label="Open settings"
            title="Settings (Ctrl+,)"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <circle cx="12" cy="12" r="3" />
              <path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42" />
            </svg>
          </button>
          </div>
        </header>

        {prefsFailed && (
          <div className="app-vault-banner" role="status">
            Couldn't load your preferences. Refresh to try again.
          </div>
        )}

        {vaultOff && (
          <div className="app-vault-banner" role="status">
            Vault off. This conversation won't be saved.
          </div>
        )}

        <Chat
          messages={messages}
          isStreaming={isStreaming}
          streamingStatus={streamingStatus}
          onSend={sendMessage}
          onStop={stopStreaming}
          onRegenerate={regenerate}
          onEdit={editAndResend}
          userName={userName}
          hasOnboarded={hasOnboarded}
        />
      </main>

      <Settings
        isOpen={settingsOpen}
        initialTab={settingsInitialTab}
        onRequestPinSetup={() => setShowPinSetup(true)}
        onRequestPinChange={() => setShowPinChange(true)}
        onClose={() => {
          setSettingsOpen(false)
          setSettingsInitialTab(null)
          // re-fetch model and feature prefs in case they changed in Settings
          const isNewestModel = claimModelReply()
          realGetModel().then((data) => { if (data.model && isNewestModel()) setModel(data.model) }).catch(() => {})
          refreshPreferences()
        }}
        onOpenBugReport={() => { setBugReportOpen(true); setSettingsOpen(false) }}
        onOpenAbout={() => { setAboutOpen(true); setSettingsOpen(false) }}
        onModelChange={setModel}
        onVaultSwapped={handleVaultSwapped}
        onPreferenceSaved={handlePreferenceSaved}
      />

      <BugReport
        isOpen={bugReportOpen}
        onClose={() => setBugReportOpen(false)}
      />

      <About
        isOpen={aboutOpen}
        onClose={() => setAboutOpen(false)}
        onOpenBugReport={() => { setBugReportOpen(true); setAboutOpen(false) }}
      />
    </div>
  )
}
