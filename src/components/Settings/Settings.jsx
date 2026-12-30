/**
 * Settings: full-page tabbed settings panel.
 *
 * Tabs: General, Security, Memory, Features, About (+ Developer when dev mode is on).
 * Wrapped in React.memo because App.jsx re-renders often (modal state, streaming)
 * and we don't want to re-render the settings panel when its props haven't changed.
 *
 * Data fetching is deferred per-tab: each tab only fetches its data when activated,
 * not on mount. This keeps the initial open fast and avoids unnecessary API calls.
 */
import { useState, useEffect, useRef, memo } from 'react'
import {
  getModel as realGetModel,
  getModelStrict,
  setModel as realSetModel,
  getProviderKey,
  setProviderKey,
  deleteProviderKey,
  getPreferencesStrict,
  updatePreferences,
  getThinking,
  setThinking,
  getPinStatusStrict,
  getLodestone,
  createLodestone,
  updateLodestone,
  getDiskEncryption,
  getDeveloperStatus,
  swapVault,
  launchInstaller,
  getVaultStorage,
} from '../../api/ember.js'
import { useModal } from '../../hooks/useModal.js'
import {
  DEFAULT_VISION_MODEL,
  readLegacyVisionSettings,
  resolveVisionSettings,
} from '../../utils/visionSettings.js'
import {
  THINKING_COPY,
  deriveThinkingView,
  readyFromBody,
  toggleThinking,
} from '../../utils/thinkingSettings.js'
import { deriveModelListView } from '../../utils/modelListView.js'
import { contextLengthView, contextLengthPatchValue } from '../../utils/contextLength.js'
import { claimModelReply } from '../../utils/modelReplyOrder.js'
import {
  CONVERSATIONAL_STYLES,
  GENERATION_HOST_HINT,
  MODEL_LIST_COPY,
  PREFERENCES_COPY,
} from '../../utils/settingsCopy.js'
import { createPrefSaves } from '../../utils/prefSaves.js'
import { PIN_COPY } from '../../utils/pinCopy.js'
import { useAppearance } from '../../contexts/AppearanceContext.jsx'
import StylePackPicker from './StylePackPicker.jsx'
import Segmented from './Segmented.jsx'
import MemoryBrowser from './MemoryBrowser.jsx'
import './Settings.css'

/** Human-readable byte size (e.g. 1024 → "1.0 KB"). Used for vault storage display. */
function formatBytes(bytes) {
  if (bytes == null) return 'Unknown'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

// Cloud models by provider, hardcoded copy of CLOUD_MODELS from backend config.py.
// If G adds new models, this list must be updated manually to match.
const CLOUD_MODELS = {
  anthropic: [
    { id: 'claude-haiku-4-5-20251001', name: 'Claude Haiku 4.5', desc: 'Best value. 8.7/10, fastest, cheapest.' },
    { id: 'claude-sonnet-4-20250514', name: 'Claude Sonnet 4.6', desc: '8.5/10, 1M token context window.' },
  ],
  openai: [
    { id: 'gpt-4o-mini', name: 'GPT-4o Mini', desc: 'Fast, cheap. Not yet tested against Ember eval.' },
    { id: 'gpt-4o', name: 'GPT-4o', desc: 'Strong reasoning. Not yet tested against Ember eval.' },
    { id: 'gpt-4-turbo', name: 'GPT-4 Turbo', desc: '128K context. Not yet tested against Ember eval.' },
    { id: 'gpt-3.5-turbo', name: 'GPT-3.5 Turbo', desc: 'Cheapest OpenAI option. Not yet tested.' },
  ],
}

const PROVIDERS = [
  { id: 'anthropic', name: 'Anthropic' },
  { id: 'openai', name: 'OpenAI' },
]

// Disk encryption docs links, official vendor docs only, routed by the
// `method` field (preferred) or `platform` field (fallback) from
// GET /v1/system/disk-encryption.
const DISK_ENCRYPTION_DOCS = {
  bitlocker: 'https://support.microsoft.com/en-us/windows/device-encryption-in-windows-ad5dcf4b-dbe0-2331-228f-7925c2a3012d',
  filevault: 'https://support.apple.com/guide/mac-help/protect-data-on-your-mac-with-filevault-mh11785/mac',
  luks: 'https://wiki.archlinux.org/title/Dm-crypt/Device_encryption',
}
const DISK_ENCRYPTION_DOCS_FALLBACK = 'https://en.wikipedia.org/wiki/Disk_encryption'
const DISK_ENCRYPTION_LABELS = {
  bitlocker: 'BitLocker',
  filevault: 'FileVault',
  luks: 'LUKS',
}
// Fallback: if backend returns method=null, infer from platform.
const PLATFORM_TO_METHOD = {
  windows: 'bitlocker',
  darwin: 'filevault',
  linux: 'luks',
}

// Tab definitions: icon is an SVG path rendered inline in the tab bar.
// Order here = order in the UI. Developer tab is added dynamically when devMode is true.
const TABS = [
  { id: 'general', label: 'General', icon: 'M12 15a3 3 0 100-6 3 3 0 000 6z M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z' },
  // Appearance tab: four swatch-style squares hint at the theme-picker grid inside.
  { id: 'appearance', label: 'Appearance', icon: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z' },
  { id: 'security', label: 'Security', icon: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z' },
  { id: 'memory', label: 'Memory', icon: 'M21 5c0-1.1-4-2-9-2S3 3.9 3 5m18 0v14c0 1.1-4 2-9 2s-9-.9-9-2V5m18 0c0 1.1-4 2-9 2s-9-.9-9-2m18 7c0 1.1-4 2-9 2s-9-.9-9-2' },
  { id: 'features', label: 'Features', icon: 'M12 2L2 7l10 5 10-5-10-5z M2 17l10 5 10-5 M2 12l10 5 10-5' },
  { id: 'about', label: 'About', icon: 'M12 22c5.523 0 10-4.477 10-10S17.523 2 12 2 2 6.477 2 12s4.477 10 10 10z M12 16v-4 M12 8h.01' },
]

// A toggle backed by a preference: off, disabled and untitled until the
// preferences load, so a fallback never reads as a saved value.
function PrefToggle({ label, ready, on, onChange }) {
  return (
    <label className="toggle" aria-label={label} title={ready ? (on ? 'Click to disable' : 'Click to enable') : undefined}>
      <input
        type="checkbox" role="switch"
        checked={ready && on}
        disabled={!ready}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="toggle-track" />
    </label>
  )
}

// React.memo prevents re-render when App.jsx re-renders (e.g. modal
// state changes) but Settings props haven't changed.
export default memo(function Settings({
  isOpen, initialTab, onClose,
  onRequestPinSetup, onRequestPinChange,
  onOpenBugReport, onOpenAbout, onModelChange, onVaultSwapped, onPreferenceSaved,
}) {
  // Appearance state/setters come from context now, not props (issue #24).
  const {
    theme, setTheme, themes, customColors, setCustomColors,
    stylePack, setStylePack, stylePacks,
    fontScale, setFontScale, fontScales,
    density, setDensity, densities,
    motionReduced, setMotionReduced,
  } = useAppearance()
  const modalRef = useModal(isOpen, onClose)
  const [activeTab, setActiveTab] = useState(initialTab || 'general')

  // 'loading' | 'error' | 'ready', for every row backed by preferences. Until
  // 'ready' the values below are fallbacks, so no row shows them.
  const [prefsStatus, setPrefsStatus] = useState('loading')
  const [prefSaves] = useState(createPrefSaves)
  const [prefErrors, setPrefErrors] = useState({})                // { key: true } after a refused save
  const [surveyError, setSurveyError] = useState(false)

  // ── General tab state ──
  const [webSearch, setWebSearch] = useState(true)
  const [tone, setTone] = useState('balanced')
  const [currentModel, setCurrentModel] = useState('')
  // Vision now lives in backend preferences (issue #131), not localStorage.
  // These are just the pre-fetch defaults; loadPreferences() below fills in
  // the real values the same way tone/deviationEnabled/webSearch do.
  const [visionEnabled, setVisionEnabled] = useState(true)
  const [visionModel, setVisionModel] = useState(DEFAULT_VISION_MODEL)
  const [localModels, setLocalModels] = useState([])
  // Split generation host (ember-2 #170): null means no split is configured
  // and text generation falls back to `available` (localModels), same as
  // before this feature existed. Presence of the key on the /model response
  // is the signal, not array length: an empty generation_available still
  // means "split is active, host reports zero models."
  const [generationAvailable, setGenerationAvailable] = useState(null)
  const [generationHost, setGenerationHost] = useState(null)
  // 'loading' | 'error' | 'ready'. modelsSeq drops a stale reply (a retry or a
  // close/reopen must not be overwritten by an older request finishing late).
  const [modelsStatus, setModelsStatus] = useState('loading')
  const modelsSeq = useRef(0)
  const [modelTab, setModelTab] = useState('local')              // 'local' | 'cloud'
  // "Think before replying" (ember-2 #316). Server-owned via its own endpoint,
  // not preferences. thinkingSeq orders requests: a late reply from an older
  // fetch or click must not overwrite a newer one.
  const [thinking, setThinkingState] = useState({ status: 'loading' })
  const [thinkingError, setThinkingError] = useState('')
  // Blocks a second click while a save is in flight, so a rollback always
  // restores a value the server actually confirmed.
  const [thinkingSaving, setThinkingSaving] = useState(false)
  const thinkingSeq = useRef(0)
  const seenModelRef = useRef(null) // last model the refetch effect saw while open

  // ── Cloud provider key state ──
  const [providerStatus, setProviderStatus] = useState({})        // { anthropic: { configured: true }, ... }
  const [addingKeyFor, setAddingKeyFor] = useState(null)          // provider id being configured, or null
  const [keyInput, setKeyInput] = useState('')
  const [keySaving, setKeySaving] = useState(false)
  const [keyError, setKeyError] = useState('')
  const [confirmingRemove, setConfirmingRemove] = useState(null)  // provider id pending removal confirm

  // ── Memory tab state ──
  const [vaultPathRevealed, setVaultPathRevealed] = useState(false)
  const [vaultCopied, setVaultCopied] = useState(false)
  const [vaultStorage, setVaultStorage] = useState(null)

  // ── Security tab state ──
  // 'loading' | 'error' | 'set' | 'unset'. pinSeq drops a stale reply.
  const [pinStatus, setPinStatus] = useState('loading')
  const pinSeq = useRef(0)
  const [diskEncryption, setDiskEncryption] = useState(null)      // null = not yet fetched
  const [lockOnLaunch, setLockOnLaunch] = useState(false)
  const [idleLockEnabled, setIdleLockEnabled] = useState(false)
  const [idleTimeout, setIdleTimeout] = useState(15)

  // ── Developer tab state ──
  const [devMode, setDevMode] = useState(false)
  const [devActiveVault, setDevActiveVault] = useState(null)      // { label, path }
  const [devAvailableVaults, setDevAvailableVaults] = useState([])
  const [devSwapping, setDevSwapping] = useState(false)
  // Bumped on every swap, to reload what came from the old vault. The ref lets
  // a request that spans a swap see that its reply is stale.
  const [vaultEpoch, setVaultEpoch] = useState(0)
  const vaultEpochRef = useRef(0)

  // ── Features tab state ──
  const [deviationEnabled, setDeviationEnabled] = useState(false)
  const [webSearchAutonomous, setWebSearchAutonomous] = useState(false)
  // undefined when the backend sends none, which keeps the row disabled.
  const [contextLength, setContextLength] = useState(undefined)
  const [contextLengthDefault, setContextLengthDefault] = useState(null)

  // ── Lodestone panel state (Memory tab) ──
  const [lodestoneRecords, setLodestoneRecords] = useState([])
  const [lodestoneLoading, setLodestoneLoading] = useState(false)
  const [lodestoneEditing, setLodestoneEditing] = useState(null)  // { id, value } when editing inline
  const [lodestoneExpanded, setLodestoneExpanded] = useState(false)
  const [lodestoneAdding, setLodestoneAdding] = useState(null)    // category key when adding a new record
  const [lodestoneAddValue, setLodestoneAddValue] = useState('')

  const prefSetters = {
    conversational_style: setTone,
    lock_on_launch: setLockOnLaunch,
    idle_lock_enabled: setIdleLockEnabled,
    idle_timeout: setIdleTimeout,
    deviation_enabled: setDeviationEnabled,
    web_search: setWebSearch,
    web_search_autonomous: setWebSearchAutonomous,
    context_length: setContextLength,
    vision_enabled: setVisionEnabled,
    vision_model: setVisionModel,
  }

  async function savePref(key, value) {
    setPrefErrors((prev) => ({ ...prev, [key]: false }))
    const outcome = await prefSaves.save(key, value, { send: updatePreferences, show: prefSetters[key] })
    if (outcome === 'saved') onPreferenceSaved?.({ [key]: value })
    if (outcome === 'refused') setPrefErrors((prev) => ({ ...prev, [key]: true }))
  }

  const prefError = (key) => prefErrors[key] && (
    <p className="settings-row-error" role="alert">{PREFERENCES_COPY.saveError}</p>
  )

  /** Drop everything read from, or meant for, the vault we just left. */
  function forgetVault() {
    prefSaves.reset()
    setVaultStorage(null)
    setLodestoneRecords([])
    setLodestoneEditing(null)
    setLodestoneAdding(null)
    setLodestoneAddValue('')
    setVaultEpoch(++vaultEpochRef.current)
  }

  // Switch to requested tab when Settings opens with initialTab
  useEffect(() => {
    if (isOpen && initialTab) {
      // Support 'memory:expanded' to auto-expand lodestone findings
      if (initialTab === 'memory:expanded') {
        setActiveTab('memory')
        setLodestoneExpanded(true)
      } else {
        setActiveTab(initialTab)
      }
    }
  }, [isOpen, initialTab])

  // The current model, its context default and the header always come from the
  // same reply.
  function applyModelReply(model, data) {
    setContextLengthDefault(data.context_length_default ?? null)
    if (!model) return
    setCurrentModel(model)
    onModelChange?.(model)
  }

  // Model list. Throws-and-times-out via getModelStrict so a dead or hung
  // /model lands in an error state with a retry. No mock fallback: a failed
  // request must not invent models (ADR 0003).
  async function loadModels() {
    const seq = ++modelsSeq.current
    const isNewestModel = claimModelReply()
    setContextLengthDefault(null)
    setModelsStatus('loading')
    try {
      const data = await getModelStrict()
      if (seq !== modelsSeq.current) return
      // A later switch owns the model; the list below is still this reply's.
      if (isNewestModel()) {
        applyModelReply(data.model, data)
        // Set tab based on current model
        if (data.model) {
          setModelTab(data.model.startsWith('claude-') || data.model.startsWith('gpt-') ? 'cloud' : 'local')
        }
      }
      if (data.available && data.available.length > 0) {
        setLocalModels(data.available)
      }
      // Split generation host (#170): key presence, not truthiness, is
      // the signal. An absent key must reproduce today's behavior exactly.
      if ('generation_available' in data) {
        setGenerationAvailable(data.generation_available)
      }
      if ('generation_host' in data && data.generation_host) {
        setGenerationHost(data.generation_host)
      }
      // Deliberately no vision handling here. /model used to be read for a
      // `vision_model` field, which forced visionEnabled true and raced
      // loadPreferences() below. The backend never actually sent that field,
      // so the branch was dead, but it was a second writer to state that
      // preferences now owns outright. Removed with issue #131; if /model
      // ever starts returning vision_model, it still must not win here.
      setModelsStatus('ready')
    } catch {
      if (seq === modelsSeq.current) setModelsStatus('error')
    }
  }

  // Separate from preferences, so a failed load there does not read as "no PIN".
  async function loadPinStatus() {
    const seq = ++pinSeq.current
    setPinStatus('loading')
    try {
      const status = await getPinStatusStrict()
      if (seq === pinSeq.current) setPinStatus(status.pin_set ? 'set' : 'unset')
    } catch {
      if (seq === pinSeq.current) setPinStatus('error')
    }
  }

  useEffect(() => {
    if (!isOpen) return
    let ignore = false

    loadModels()
    loadPinStatus()

    // Check provider key status
    async function checkProviders() {
      const status = {}
      for (const p of PROVIDERS) {
        try {
          const result = await getProviderKey(p.id)
          status[p.id] = result
        } catch {
          status[p.id] = { configured: false }
        }
      }
      if (!ignore) setProviderStatus(status)
    }
    checkProviders()

    // Device security: disk encryption status. Independent fetch so a
    // slow/unavailable endpoint does not block the rest of Settings load.
    async function loadDiskEncryption() {
      const result = await getDiskEncryption()
      if (!ignore) setDiskEncryption(result)
    }
    loadDiskEncryption()

    // Developer status and lodestone are deferred to their own useEffects
    // below: they only fetch when the relevant tab is selected. This
    // avoids 2 unnecessary API calls when the user opens Settings to a
    // different tab (the common case).

    return () => { ignore = true; modelsSeq.current++; pinSeq.current++ }
  }, [isOpen])

  // Preferences are per vault, so a swap reloads them.
  useEffect(() => {
    if (!isOpen) return
    let ignore = false
    async function loadPreferences() {
      setPrefsStatus('loading')
      setPrefErrors({})
      setSurveyError(false)
      try {
        const prefs = await getPreferencesStrict()
        if (ignore) return
        // Vision (issue #131). Preferences is the source of truth; the old
        // localStorage keys are only a seed for users upgrading from the
        // localStorage-only build. When prefs carries neither vision key we
        // push the local values up once; see visionSettings.js for why we
        // leave the localStorage keys in place rather than deleting them.
        const vision = resolveVisionSettings(prefs, readLegacyVisionSettings())
        const values = {
          conversational_style: prefs.conversational_style || 'balanced',
          lock_on_launch: prefs.lock_on_launch || false,
          idle_lock_enabled: prefs.idle_lock_enabled || false,
          idle_timeout: prefs.idle_timeout || 15,
          deviation_enabled: prefs.deviation_enabled || false,
          web_search: prefs.web_search !== false,
          web_search_autonomous: prefs.web_search_autonomous || false,
          context_length: prefs.context_length,
          vision_enabled: vision.enabled,
          vision_model: vision.model,
        }
        prefSaves.load(values)
        for (const [key, value] of Object.entries(values)) prefSetters[key](value)
        if (vision.needsPromotion) {
          // Silent: the keys stay missing, so the next open tries again.
          updatePreferences({
            vision_enabled: vision.enabled,
            vision_model: vision.model,
          }).catch(() => {})
        }
        setPrefsStatus('ready')
      } catch {
        if (!ignore) setPrefsStatus('error')
      }
    }
    loadPreferences()
    return () => { ignore = true }
  }, [isOpen, vaultEpoch])

  // Thinking setting. Fetched on open, independent of the model list: the
  // endpoint reports the model itself, so a slow or failed /model must not
  // leave this row stuck disabled. fetchThinking restarts the load; thinkingSeq
  // drops a late reply from an older fetch or click.
  function fetchThinking() {
    const seq = ++thinkingSeq.current
    setThinkingState({ status: 'loading' })
    setThinkingError('')
    setThinkingSaving(false)
    getThinking()
      .then((body) => { if (seq === thinkingSeq.current) setThinkingState(readyFromBody(body)) })
      .catch(() => { if (seq === thinkingSeq.current) setThinkingState({ status: 'error' }) })
  }

  useEffect(() => {
    if (!isOpen) return
    fetchThinking()
    return () => {
      // Invalidate on close so a stale reply is dropped; forget the last
      // model so the next open's first value is not mistaken for a change.
      thinkingSeq.current++
      seenModelRef.current = null
    }
  }, [isOpen])

  // supported/cloud describe the ACTIVE model, so a confirmed model CHANGE
  // refetches. The first model we see after open is only recorded, not a
  // trigger (open already fetched), so open sends exactly one request.
  useEffect(() => {
    if (!isOpen || !currentModel) return
    const prev = seenModelRef.current
    seenModelRef.current = currentModel
    if (prev !== null && prev !== currentModel) fetchThinking()
  }, [isOpen, currentModel])

  // Optimistic toggle: paint first, roll back to the pre-click state on failure.
  async function handleToggleThinking(next) {
    const before = thinking
    const seq = ++thinkingSeq.current
    setThinkingError('')
    setThinkingSaving(true)
    setThinkingState({ ...before, enabled: next })
    const result = await toggleThinking({ current: before, next, save: setThinking })
    if (seq !== thinkingSeq.current) return // a refetch (model change) owns the UI now
    setThinkingSaving(false)
    setThinkingState(result.state)
    if (!result.ok) setThinkingError(result.error)
  }

  // Deferred: vault storage stats, only fetched when Memory tab is active.
  useEffect(() => {
    if (!isOpen || activeTab !== 'memory') return
    let ignore = false
    getVaultStorage().then((data) => { if (data && !ignore) setVaultStorage(data) }).catch(() => {})
    return () => { ignore = true }
  }, [isOpen, activeTab, vaultEpoch])

  // Deferred: lodestone records, only fetched when Memory tab is active.
  // Saves one API call when opening Settings to any other tab.
  useEffect(() => {
    if (!isOpen || activeTab !== 'memory') return
    if (lodestoneRecords.length > 0) return // already loaded this session
    let ignore = false
    async function loadLodestone() {
      setLodestoneLoading(true)
      try {
        const data = await getLodestone()
        if (!ignore) setLodestoneRecords(data.records || [])
      } catch {
        if (!ignore) setLodestoneRecords([])
      } finally {
        if (!ignore) setLodestoneLoading(false)
      }
    }
    loadLodestone()
    return () => { ignore = true }
  }, [isOpen, activeTab, vaultEpoch])

  // Deferred: developer status, only fetched when Developer tab is active
  // or on initial open (for the header badge). The badge needs devMode on
  // first open, so we fetch once on open, then re-fetch on tab switch.
  useEffect(() => {
    if (!isOpen) return
    let ignore = false
    async function loadDevStatus() {
      const result = await getDeveloperStatus()
      if (ignore) return
      setDevMode(result.dev_mode || false)
      if (result.active_vault) setDevActiveVault(result.active_vault)
      if (result.available_vaults) {
        const vaults = [...result.available_vaults]
        if (result.active_vault && !vaults.some((v) => v.label === result.active_vault.label)) {
          vaults.unshift(result.active_vault)
        }
        // Always offer a swap-back option to the personal vault, even if it
        // isn't in the backend's available_vaults list (the swap endpoint
        // accepts 'private_vault' as a label since cc798be).
        if (!vaults.some((v) => v.label === 'private_vault')) {
          vaults.push({ label: 'private_vault', path: '(your personal vault)' })
        }
        setDevAvailableVaults(vaults)
      }
    }
    loadDevStatus()
    return () => { ignore = true }
  }, [isOpen])

  async function handleSelectModel(modelId) {
    setContextLengthDefault(null)
    try {
      await realSetModel(modelId)
      // Re-fetch to confirm what the backend is actually running
      const isNewestModel = claimModelReply()
      const confirmed = await realGetModel()
      if (isNewestModel()) applyModelReply(confirmed.model || modelId, confirmed)
    } catch {
      console.warn('[Settings] Failed to switch model')
    }
  }

  async function handleSaveKey(providerId) {
    if (!keyInput.trim()) return
    setKeySaving(true)
    setKeyError('')
    try {
      await setProviderKey(providerId, keyInput.trim())
      setProviderStatus((prev) => ({ ...prev, [providerId]: { configured: true } }))
      setAddingKeyFor(null)
      setKeyInput('')
    } catch (err) {
      setKeyError('Failed to save key. Check the API and try again.')
    } finally {
      setKeySaving(false)
    }
  }

  async function handleRemoveKey(providerId) {
    try {
      await deleteProviderKey(providerId)
      setProviderStatus((prev) => ({ ...prev, [providerId]: { configured: false } }))
    } catch {
      console.warn('[Settings] Failed to remove key')
    }
  }

  async function handleLodestoneConfirm(id) {
    try {
      await updateLodestone(id, { confirmed: true })
      setLodestoneRecords((prev) => prev.map((r) => r.id === id ? { ...r, confirmed: true } : r))
    } catch (err) {
      alert(err.message || 'Failed to confirm record')
    }
  }

  async function handleLodestoneDismiss(id) {
    try {
      await updateLodestone(id, { flagged_as_noise: true })
      setLodestoneRecords((prev) => prev.filter((r) => r.id !== id))
    } catch { console.warn('[Settings] Failed to dismiss lodestone') }
  }

  async function handleLodestoneSaveEdit(id) {
    if (!lodestoneEditing || lodestoneEditing.id !== id) return
    const epoch = vaultEpochRef.current
    try {
      await updateLodestone(id, { user_note: lodestoneEditing.value })
      if (epoch !== vaultEpochRef.current) return
      setLodestoneRecords((prev) => prev.map((r) =>
        r.id === id ? { ...r, value: lodestoneEditing.value } : r,
      ))
      setLodestoneEditing(null)
    } catch { console.warn('[Settings] Failed to edit lodestone') }
  }

  async function handleLodestoneAdd(category) {
    const value = lodestoneAddValue.trim()
    if (!value) return
    const epoch = vaultEpochRef.current
    try {
      const result = await createLodestone(value, category, 'user_input')
      if (epoch !== vaultEpochRef.current) return
      if (result.record) {
        setLodestoneRecords((prev) => [...prev, result.record])
      }
      setLodestoneAdding(null)
      setLodestoneAddValue('')
    } catch { console.warn('[Settings] Failed to add lodestone record') }
  }

  async function handleLodestoneDeleteCategory(category) {
    const toDelete = lodestoneRecords.filter(
      (r) => r.metadata?.taxonomy_category === category && !r.metadata?.flagged_as_noise,
    )
    const epoch = vaultEpochRef.current
    for (const r of toDelete) {
      if (epoch !== vaultEpochRef.current) return
      try {
        await updateLodestone(r.id, { flagged_as_noise: true })
      } catch {}
    }
    setLodestoneRecords((prev) => prev.filter(
      (r) => r.metadata?.taxonomy_category !== category || r.metadata?.flagged_as_noise,
    ))
  }

  if (!isOpen) return null

  const thinkingView = deriveThinkingView(thinking)

  // Vision runs local only: always read `available` (localModels), even
  // when a split generation host is configured.
  const visionModels = localModels.filter(
    (m) => m.toLowerCase().includes('vision') || m.toLowerCase().includes('llava'),
  )
  // Text/generation reads the split host's list when one is configured
  // (generationAvailable !== null), otherwise falls back to `available`.
  const textModelSource = generationAvailable !== null ? generationAvailable : localModels
  const textModels = textModelSource.filter(
    (m) => !m.toLowerCase().includes('vision') && !m.toLowerCase().includes('llava'),
  )

  const modelListView = deriveModelListView({ status: modelsStatus, models: textModels })
  const prefsReady = prefsStatus === 'ready'
  const prefsFailed = prefsStatus === 'error'
  const prefsHint = (hint) => (prefsFailed ? PREFERENCES_COPY.loadError : hint)
  const prefsRowClass = prefsFailed ? ' settings-row-disabled' : ''
  const contextRow = prefsReady
    ? contextLengthView(contextLength, contextLengthDefault)
    : { value: '', disabled: true, options: [] }

  return (
    <>
      <div className="settings-overlay" onClick={onClose} aria-hidden="true" />
      <div ref={modalRef} className="settings-page" role="dialog" aria-label="Settings" aria-modal="true">
        <div className="settings-header">
          <h2 className="settings-title">Settings</h2>
          <button
            className="settings-close"
            onClick={onClose}
            aria-label="Close settings"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        {/* Tab bar: horizontal on mobile, left rail on desktop */}
        <nav className="settings-tabs" role="tablist" aria-label="Settings sections">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              className={`settings-tab ${activeTab === tab.id ? 'settings-tab-active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
              role="tab"
              aria-selected={activeTab === tab.id}
              aria-controls={`settings-panel-${tab.id}`}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d={tab.icon} />
              </svg>
              <span className="settings-tab-label">{tab.label}</span>
            </button>
          ))}
          {devMode && (
            <button
              className={`settings-tab ${activeTab === 'developer' ? 'settings-tab-active' : ''}`}
              onClick={() => setActiveTab('developer')}
              role="tab"
              aria-selected={activeTab === 'developer'}
              aria-controls="settings-panel-developer"
              data-testid="settings-tab-developer"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="16 18 22 12 16 6" /><polyline points="8 6 2 12 8 18" />
              </svg>
              <span className="settings-tab-label">Developer</span>
            </button>
          )}
        </nav>

        <div className="settings-content">
          {/* ── General tab ───────────────────────────────────── */}
          {activeTab === 'general' && (
            <div id="settings-panel-general" role="tabpanel" className="settings-tab-panel">
              <div className="settings-section-label">Models</div>

              {/* Tab selector */}
              <div className="model-tabs" role="tablist">
                <button
                  className={`model-tab ${modelTab === 'local' ? 'model-tab-active' : ''}`}
                  onClick={() => setModelTab('local')}
                  role="tab"
                  aria-selected={modelTab === 'local'}
                >
                  Local
                </button>
                <button
                  className={`model-tab ${modelTab === 'cloud' ? 'model-tab-active' : ''}`}
                  onClick={() => setModelTab('cloud')}
                  role="tab"
                  aria-selected={modelTab === 'cloud'}
                >
                  Cloud
                </button>
              </div>

              {/* Local tab */}
              {modelTab === 'local' && (
                <div className="model-list" role="tabpanel">
                  {generationHost && (
                    <p className="settings-row-hint generation-host-hint">
                      {GENERATION_HOST_HINT}
                    </p>
                  )}
                  {modelListView === 'loading' ? (
                    <p className="model-list-empty">Loading models...</p>
                  ) : modelListView === 'error' ? (
                    <div className="model-list-empty" role="alert">
                      <p>{MODEL_LIST_COPY.error}</p>
                      <button className="model-list-retry" onClick={loadModels}>{MODEL_LIST_COPY.retry}</button>
                    </div>
                  ) : modelListView === 'empty' ? (
                    <p className="model-list-empty">No local models found. Install one with <code>ollama pull qwen3:8b</code></p>
                  ) : (
                    textModels.map((m) => (
                      <button
                        key={m}
                        className={`model-list-item ${m === currentModel ? 'model-list-item-active' : ''}`}
                        onClick={() => handleSelectModel(m)}
                      >
                        <span className="model-list-item-name">{m}</span>
                        {m === currentModel && <span className="model-list-item-check">Active</span>}
                      </button>
                    ))
                  )}
                </div>
              )}

              {/* Cloud tab */}
              {modelTab === 'cloud' && (
                <div className="model-list" role="tabpanel">
                  {PROVIDERS.map((provider) => {
                    const configured = providerStatus[provider.id]?.configured
                    const models = CLOUD_MODELS[provider.id] || []

                    return (
                      <div key={provider.id} className="cloud-provider-section">
                        <div className="cloud-provider-header">
                          <span className="cloud-provider-name">{provider.name}</span>
                          {configured ? (
                            <span className="cloud-provider-status cloud-provider-configured">
                              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                                <polyline points="20 6 9 17 4 12" />
                              </svg>
                              Configured
                            </span>
                          ) : (
                            <span className="cloud-provider-status cloud-provider-not-configured">Not configured</span>
                          )}
                        </div>

                        {configured && models.map((m) => (
                          <button
                            key={m.id}
                            className={`model-list-item ${m.id === currentModel ? 'model-list-item-active' : ''}`}
                            onClick={() => handleSelectModel(m.id)}
                          >
                            <div className="model-list-item-info">
                              <span className="model-list-item-name">{m.name}</span>
                              <span className="model-list-item-desc">{m.desc}</span>
                            </div>
                            {m.id === currentModel && <span className="model-list-item-check">Active</span>}
                          </button>
                        ))}

                        {!configured && (
                          <button className="cloud-configure-link" onClick={() => setActiveTab('security')}>
                            Add API key in Security
                          </button>
                        )}
                      </div>
                    )
                  })}

                  <div className="cloud-disclosure">
                    When using a cloud model, your conversation and relevant memories are sent to your cloud provider for processing. Your vault, history, and files remain on your device.
                  </div>
                </div>
              )}

              {/* Think before replying: under the model picker because support
                  depends on the active model. Hint/disabled come from
                  deriveThinkingView; save failures roll back and show inline. */}
              <div className={`settings-row${thinkingView.disabled ? ' settings-row-disabled' : ''}`} aria-disabled={thinkingView.disabled}>
                <div className="settings-row-info">
                  <span className="settings-row-label">{THINKING_COPY.label}</span>
                  {thinkingView.hint && <span className="settings-row-hint">{thinkingView.hint}</span>}
                </div>
                <label className="toggle" aria-label="Toggle thinking" title={thinkingView.checked ? 'Click to disable' : 'Click to enable'}>
                  <input
                    type="checkbox" role="switch"
                    checked={thinkingView.checked}
                    disabled={thinkingView.disabled || thinkingSaving}
                    onChange={(e) => handleToggleThinking(e.target.checked)}
                  />
                  <span className="toggle-track" />
                </label>
              </div>
              {thinkingError && (
                <p className="settings-row-error" role="alert">{thinkingError}</p>
              )}

              <hr className="settings-divider" />

              <div className="settings-section-label">Conversation</div>

              <div className={`settings-style-section${prefsRowClass}`}>
                <div className="settings-row-info">
                  <span className="settings-row-label">Conversational Style</span>
                  <span className="settings-row-hint">{prefsHint('Controls how Ember responds')}</span>
                </div>
                <div className="settings-style-options" role="radiogroup" aria-label="Conversational style">
                  {CONVERSATIONAL_STYLES.map((opt) => (
                    <label
                      key={opt.value}
                      className={`settings-style-option ${prefsReady && tone === opt.value ? 'settings-style-option-active' : ''}`}
                    >
                      <input
                        type="radio"
                        name="conversational_style"
                        value={opt.value}
                        checked={prefsReady && tone === opt.value}
                        disabled={!prefsReady}
                        onChange={() => savePref('conversational_style', opt.value)}
                        className="sr-only"
                      />
                      <span className="settings-style-label">{opt.label}</span>
                      <span className="settings-style-desc">{opt.desc}</span>
                    </label>
                  ))}
                </div>
                {prefError('conversational_style')}
              </div>

            </div>
          )}

          {/* ── Appearance tab ─────────────────────────────────────
             Theme, custom colors, and style pack selector. Moved out
             of General so that tab can focus on behavior defaults
             (models + conversation style), and so the theming surface
             has room to grow (font scale, density, reduced motion
             land in follow-up commits). */}
          {activeTab === 'appearance' && (
            <div id="settings-panel-appearance" role="tabpanel" className="settings-tab-panel">
              <div className="settings-section-label">Theme</div>

              <div className="theme-picker" role="radiogroup" aria-label="Choose a theme">
                {themes?.map((t) => (
                  <button
                    key={t.id}
                    className={`theme-swatch ${theme === t.id ? 'theme-swatch-active' : ''}`}
                    onClick={() => setTheme(t.id)}
                    role="radio"
                    aria-checked={theme === t.id}
                    aria-label={t.name}
                    title={t.name}
                  >
                    <div className="theme-swatch-colors">
                      <span className="theme-swatch-bg" style={{ background: t.preview[0] }} />
                      <span className="theme-swatch-accent" style={{ background: t.preview[1] }} />
                      <span className="theme-swatch-text" style={{ background: t.preview[2] }} />
                    </div>
                    <span className="theme-swatch-name">{t.name}</span>
                  </button>
                ))}
              </div>

              {theme === 'custom' && (
                <div className="custom-theme-pickers">
                  <label className="custom-theme-field">
                    <span className="custom-theme-label">Accent</span>
                    <input
                      type="color"
                      value={customColors.accent}
                      onChange={(e) => setCustomColors({ accent: e.target.value })}
                      className="custom-theme-input"
                      aria-label="Custom accent color"
                    />
                    <span className="custom-theme-hex">{customColors.accent}</span>
                  </label>
                  <label className="custom-theme-field">
                    <span className="custom-theme-label">Background</span>
                    <input
                      type="color"
                      value={customColors.bg}
                      onChange={(e) => setCustomColors({ bg: e.target.value })}
                      className="custom-theme-input"
                      aria-label="Custom background color"
                    />
                    <span className="custom-theme-hex">{customColors.bg}</span>
                  </label>
                </div>
              )}

              <hr className="settings-divider" />

              <div className="settings-section-label">Style Pack</div>
              <div className="settings-row">
                <div className="settings-row-info">
                  <span className="settings-row-hint">
                    Changes typography and styling. Colors come from your theme above.
                  </span>
                </div>
              </div>
              <StylePackPicker
                stylePack={stylePack}
                setStylePack={setStylePack}
                packs={stylePacks}
              />

              <hr className="settings-divider" />

              <div className="settings-section-label">Display</div>

              <Segmented
                label="Font size"
                hint="Scales text across the whole app."
                options={fontScales}
                value={fontScale}
                onChange={setFontScale}
              />

              <Segmented
                label="Density"
                hint="Compact tightens spacing, handy on small screens."
                options={densities}
                value={density}
                onChange={setDensity}
              />

              <div className="settings-row">
                <div className="settings-row-info">
                  <span className="settings-row-label">Reduced motion</span>
                  <span className="settings-row-hint">
                    Disables transitions. Your system preference is always respected; this adds an override.
                  </span>
                </div>
                <label className="toggle">
                  <input
                    type="checkbox"
                    checked={motionReduced}
                    onChange={(e) => setMotionReduced(e.target.checked)}
                    aria-label="Force reduced motion"
                  />
                  <span className="toggle-track"></span>
                </label>
              </div>

            </div>
          )}

          {/* ── Security tab ──────────────────────────────────── */}
          {activeTab === 'security' && (
            <div id="settings-panel-security" role="tabpanel" className="settings-tab-panel">
              <div className="settings-section-label">PIN Lock</div>

              <div className={`settings-row${prefsRowClass}`}>
                <div className="settings-row-info">
                  <span className="settings-row-label">Lock on launch</span>
                  <span className="settings-row-hint">{prefsHint('Require PIN when Ember opens')}</span>
                </div>
                <PrefToggle
                  label="Toggle lock on launch"
                  ready={prefsReady}
                  on={lockOnLaunch}
                  onChange={(next) => savePref('lock_on_launch', next)}
                />
              </div>
              {prefError('lock_on_launch')}

              <div className={`settings-row${prefsRowClass}`}>
                <div className="settings-row-info">
                  <span className="settings-row-label">Lock after idle</span>
                  <span className="settings-row-hint">{prefsHint('Auto-lock after inactivity')}</span>
                </div>
                <PrefToggle
                  label="Toggle idle lock"
                  ready={prefsReady}
                  on={idleLockEnabled}
                  onChange={(next) => savePref('idle_lock_enabled', next)}
                />
              </div>
              {prefError('idle_lock_enabled')}

              {prefsReady && idleLockEnabled && (
                <div className="settings-row settings-row-nested">
                  <div className="settings-row-info">
                    <span className="settings-row-label">Idle timeout</span>
                    <span className="settings-row-hint">Minutes before auto-lock</span>
                  </div>
                  <select
                    className="settings-select"
                    value={idleTimeout}
                    onChange={(e) => savePref('idle_timeout', Number(e.target.value))}
                    aria-label="Idle timeout minutes"
                  >
                    <option value={5}>5 min</option>
                    <option value={10}>10 min</option>
                    <option value={15}>15 min</option>
                    <option value={30}>30 min</option>
                    <option value={60}>60 min</option>
                  </select>
                </div>
              )}
              {prefsReady && idleLockEnabled && prefError('idle_timeout')}

              {pinStatus === 'error' && (
                <div className="settings-pin-error" role="alert">
                  <p className="settings-row-error">{PIN_COPY.checkError}</p>
                  <button className="settings-action-btn" onClick={loadPinStatus}>{PIN_COPY.retry}</button>
                </div>
              )}

              {pinStatus === 'unset' && (
                <button
                  className="settings-action-btn"
                  onClick={() => { onClose(); onRequestPinSetup() }}
                >
                  Set up PIN
                </button>
              )}

              {pinStatus === 'set' && (
                <button
                  className="settings-action-btn"
                  data-testid="settings-change-pin"
                  onClick={() => { onClose(); onRequestPinChange() }}
                >
                  Change PIN
                </button>
              )}


              <hr className="settings-divider" />

              {/* ── Device security ────────────────────────────────
                  Shows disk encryption status for the host device. Backend
                  endpoint GET /v1/system/disk-encryption is in flight with G;
                  until then, Playwright intercepts the route in tests. */}
              <div className="settings-section-label">Device Security</div>

              {diskEncryption && diskEncryption.ok && diskEncryption.enabled && (
                <div className="device-security-row device-security-enabled" data-testid="device-security-enabled">
                  <span className="device-security-dot device-security-dot-enabled" aria-hidden="true" />
                  <span className="device-security-text">Your device storage is encrypted.</span>
                </div>
              )}

              {diskEncryption && diskEncryption.ok && !diskEncryption.enabled && (
                <div className="device-security-row device-security-disabled" data-testid="device-security-disabled">
                  <span className="device-security-dot device-security-dot-disabled" aria-hidden="true" />
                  <div className="device-security-body">
                    <span className="device-security-text">Your vault data is not encrypted at rest.</span>
                    {(() => {
                      const key = diskEncryption.method || PLATFORM_TO_METHOD[(diskEncryption.platform || '').toLowerCase()]
                      if (!key) return null
                      return (
                        <a
                          className="device-security-link"
                          href={DISK_ENCRYPTION_DOCS[key] || DISK_ENCRYPTION_DOCS_FALLBACK}
                          target="_blank"
                          rel="noopener noreferrer"
                          data-testid="device-security-link"
                        >
                          Learn how to enable {DISK_ENCRYPTION_LABELS[key] || 'disk encryption'}
                        </a>
                      )
                    })()}
                  </div>
                </div>
              )}

              {diskEncryption && !diskEncryption.ok && (
                <div className="device-security-row device-security-error" data-testid="device-security-error">
                  <span className="device-security-dot device-security-dot-error" aria-hidden="true" />
                  <span className="device-security-text">Unable to check encryption status.</span>
                </div>
              )}

              <hr className="settings-divider" />

              <div className="settings-section-label">Cloud API Keys</div>

              {PROVIDERS.map((provider) => {
                const configured = providerStatus[provider.id]?.configured
                const isAdding = addingKeyFor === provider.id

                return (
                  <div key={provider.id} className="cloud-provider-section">
                    <div className="cloud-provider-header">
                      <span className="cloud-provider-name">{provider.name}</span>
                      {configured ? (
                        <span className="cloud-provider-status cloud-provider-configured">
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                            <polyline points="20 6 9 17 4 12" />
                          </svg>
                          Configured
                        </span>
                      ) : (
                        <span className="cloud-provider-status cloud-provider-not-configured">Not configured</span>
                      )}
                    </div>

                    {configured && confirmingRemove !== provider.id && (
                      <button className="cloud-remove-key-btn" onClick={() => setConfirmingRemove(provider.id)}>
                        Remove key
                      </button>
                    )}

                    {confirmingRemove === provider.id && (
                      <div className="cloud-remove-confirm">
                        <p className="cloud-remove-confirm-text">
                          Remove your {provider.name} API key? You'll need to add it again to use cloud models.
                        </p>
                        <div className="cloud-key-actions">
                          <button className="settings-action-btn" onClick={() => setConfirmingRemove(null)}>Cancel</button>
                          <button className="settings-action-btn cloud-remove-confirm-btn" onClick={() => { handleRemoveKey(provider.id); setConfirmingRemove(null) }}>Remove</button>
                        </div>
                      </div>
                    )}

                    {!configured && !isAdding && (
                      <button className="cloud-add-key-btn" onClick={() => { setAddingKeyFor(provider.id); setKeyInput(''); setKeyError('') }}>
                        Add API key
                      </button>
                    )}

                    {isAdding && (
                      <div className="cloud-key-form">
                        <p className="cloud-key-disclosure">
                          Your key is stored securely in your system's credential store on this device. It never leaves your machine and is never stored in a file.
                        </p>
                        <input
                          type="password"
                          className="cloud-key-input"
                          placeholder={`${provider.name} API key`}
                          value={keyInput}
                          onChange={(e) => setKeyInput(e.target.value)}
                          onKeyDown={(e) => e.key === 'Enter' && handleSaveKey(provider.id)}
                          autoFocus
                        />
                        {keyError && <p className="cloud-key-error">{keyError}</p>}
                        <div className="cloud-key-actions">
                          <button className="settings-action-btn cloud-key-save" onClick={() => handleSaveKey(provider.id)} disabled={keySaving}>
                            {keySaving ? 'Saving...' : 'Save'}
                          </button>
                          <button className="settings-action-btn" onClick={() => { setAddingKeyFor(null); setKeyInput(''); setKeyError('') }}>
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}

          {/* ── Memory tab ────────────────────────────────────── */}
          {activeTab === 'memory' && (
            <div id="settings-panel-memory" role="tabpanel" className="settings-tab-panel">
              <div className="settings-section-label">Vault{devMode && devActiveVault ? ` (${devActiveVault.label})` : ''}</div>

              <div className="settings-row vault-path-row">
                <div className="settings-row-info">
                  <span className="settings-row-label">Where is my vault?</span>
                  <span className="settings-row-hint settings-row-path" data-testid="memory-vault-path">
                    {vaultPathRevealed ? (devMode && devActiveVault ? devActiveVault.path : 'C:\\EmberVault') : '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022'}
                  </span>
                </div>
                <div className="vault-path-actions">
                  <button
                    className="vault-path-icon-btn"
                    onClick={() => {
                      setVaultPathRevealed(true)
                      setTimeout(() => setVaultPathRevealed(false), 10000)
                    }}
                    aria-label={vaultPathRevealed ? 'Path visible' : 'Reveal vault path'}
                    title={vaultPathRevealed ? 'Hiding in 10s' : 'Reveal path'}
                  >
                    {vaultPathRevealed ? (
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                        <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                        <circle cx="12" cy="12" r="3" />
                      </svg>
                    ) : (
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                        <path d="M17.94 17.94A10.07 10.07 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 015.06-5.94" />
                        <path d="M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19" />
                        <line x1="1" y1="1" x2="23" y2="23" />
                      </svg>
                    )}
                  </button>
                  <button
                    className="vault-path-icon-btn"
                    onClick={() => {
                      navigator.clipboard.writeText(devMode && devActiveVault ? devActiveVault.path : 'C:\\EmberVault').then(() => {
                        setVaultCopied(true)
                        setTimeout(() => setVaultCopied(false), 2000)
                      })
                    }}
                    aria-label="Copy vault path"
                    title={vaultCopied ? 'Copied!' : 'Copy path'}
                  >
                    {vaultCopied ? (
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    ) : (
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                        <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                        <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
                      </svg>
                    )}
                  </button>
                </div>
              </div>

              {vaultStorage && (
                <div className="settings-row vault-storage-row">
                  <div className="settings-row-info">
                    <span className="settings-row-label">Storage</span>
                    <span className="settings-row-hint">
                      {formatBytes(vaultStorage.current_bytes)}
                      {vaultStorage.projection_30d_bytes != null && (
                        <>, projected {formatBytes(vaultStorage.projection_30d_bytes)} in 30 days</>
                      )}
                    </span>
                  </div>
                </div>
              )}

              <hr className="settings-divider" />

              <div className="settings-section-label">Lodestone</div>

              <button
                className="settings-action-btn lodestone-survey-btn"
                onClick={async () => {
                  setSurveyError(false)
                  try {
                    await updatePreferences({ onboarding_complete: false })
                  } catch {
                    setSurveyError(true)
                    return
                  }
                  onClose()
                  window.location.reload()
                }}
              >
                Edit Onboarding Survey
              </button>
              {surveyError && (
                <p className="settings-row-error" role="alert">{PREFERENCES_COPY.surveyError}</p>
              )}

              <button
                className="lodestone-expand-btn"
                onClick={() => setLodestoneExpanded(!lodestoneExpanded)}
                aria-expanded={lodestoneExpanded}
              >
                <svg
                  width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth="2" strokeLinecap="round" aria-hidden="true"
                  className={`lodestone-expand-icon ${lodestoneExpanded ? 'lodestone-expand-icon-open' : ''}`}
                >
                  <polyline points="9 18 15 12 9 6" />
                </svg>
                View Lodestone Values
              </button>

              {lodestoneExpanded && (
              <div className="lodestone-findings">

              {lodestoneLoading && <p className="lodestone-empty">Loading...</p>}

              {!lodestoneLoading && (() => {
                const active = lodestoneRecords.filter((r) => !r.metadata?.flagged_as_noise)
                const grouped = {}
                for (const r of active) {
                  const cat = r.metadata?.taxonomy_category || 'other'
                  if (!grouped[cat]) grouped[cat] = []
                  if (!grouped[cat].some((existing) => existing.value === r.value)) {
                    grouped[cat].push(r)
                  }
                }

                return (
                  <>
                    {LODESTONE_CATEGORIES.map((cat) => (
                      <div key={cat.key} className="lodestone-category-group">
                        <div className="lodestone-category-header">
                          <div className="lodestone-category-title">{cat.name}</div>
                          <div className="lodestone-category-subtitle">{cat.subtitle}</div>
                        </div>

                        {(grouped[cat.key] || []).map((r) => (
                          <LodestoneEntry
                            key={r.id}
                            record={r}
                            editing={lodestoneEditing}
                            onEdit={() => setLodestoneEditing({ id: r.id, value: r.value })}
                            onEditChange={(val) => setLodestoneEditing({ id: r.id, value: val })}
                            onSaveEdit={() => handleLodestoneSaveEdit(r.id)}
                            onCancelEdit={() => setLodestoneEditing(null)}
                            onConfirm={!r.confirmed ? () => handleLodestoneConfirm(r.id) : undefined}
                            onDismiss={() => handleLodestoneDismiss(r.id)}
                          />
                        ))}

                        {lodestoneAdding === cat.key ? (
                          <div className="lodestone-add-form">
                            <textarea
                              className="lodestone-edit-input"
                              placeholder="Write a value statement..."
                              value={lodestoneAddValue}
                              onChange={(e) => setLodestoneAddValue(e.target.value)}
                              rows={2}
                              autoFocus
                            />
                            <div className="lodestone-edit-actions">
                              <button className="settings-action-btn" onClick={() => handleLodestoneAdd(cat.key)}>Save</button>
                              <button className="settings-action-btn" onClick={() => { setLodestoneAdding(null); setLodestoneAddValue('') }}>Cancel</button>
                            </div>
                          </div>
                        ) : (
                          <div className="lodestone-category-actions">
                            <button
                              className="lodestone-add-btn"
                              onClick={() => { setLodestoneAdding(cat.key); setLodestoneAddValue('') }}
                            >
                              + Add value
                            </button>
                            {(grouped[cat.key] || []).length > 0 && (
                              <button
                                className="lodestone-delete-cat-btn"
                                onClick={() => handleLodestoneDeleteCategory(cat.key)}
                              >
                                Delete all in this category
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    ))}

                    {/* Custom categories from data */}
                    {Object.keys(grouped)
                      .filter((k) => !LODESTONE_CATEGORIES.some((c) => c.key === k))
                      .map((k) => (
                        <div key={k} className="lodestone-category-group">
                          <div className="lodestone-category-header">
                            <div className="lodestone-category-title">{k}</div>
                          </div>
                          {grouped[k].map((r) => (
                            <LodestoneEntry
                              key={r.id}
                              record={r}
                              editing={lodestoneEditing}
                              onEdit={() => setLodestoneEditing({ id: r.id, value: r.value })}
                              onEditChange={(val) => setLodestoneEditing({ id: r.id, value: val })}
                              onSaveEdit={() => handleLodestoneSaveEdit(r.id)}
                              onCancelEdit={() => setLodestoneEditing(null)}
                              onConfirm={!r.confirmed ? () => handleLodestoneConfirm(r.id) : undefined}
                              onDismiss={() => handleLodestoneDismiss(r.id)}
                            />
                          ))}
                          <button
                            className="lodestone-delete-cat-btn"
                            onClick={() => handleLodestoneDeleteCategory(k)}
                          >
                            Delete all in this category
                          </button>
                        </div>
                      ))
                    }

                  </>
                )
              })()}

              <p className="lodestone-footer-note">
                Lodestone categories and seed values can also be edited directly in{' '}
                <code>config/lodestone.yaml</code> and{' '}
                <code>config/lodestone_taxonomy.yaml</code>.
                Changes take effect on next restart.
              </p>

              </div>
              )}

              <hr className="settings-divider" />

              <MemoryBrowser active={activeTab === 'memory'} />
            </div>
          )}

          {/* ── Features tab ──────────────────────────────────── */}
          {activeTab === 'features' && (
            <div id="settings-panel-features" role="tabpanel" className="settings-tab-panel">
              <div className="settings-section-label">Search</div>

              <div className={`settings-row${prefsRowClass}`}>
                <div className="settings-row-info">
                  <span className="settings-row-label">
                    Can Ember search the web?
                    <button type="button" className="settings-info-icon" aria-label="Web search privacy information">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                        <circle cx="12" cy="12" r="10" />
                        <line x1="12" y1="16" x2="12" y2="12" />
                        <line x1="12" y1="8" x2="12.01" y2="8" />
                      </svg>
                      <span className="settings-info-tooltip">
                        Web search queries are sent through a local SearXNG instance running on your machine. SearXNG forwards queries to external search engines without exposing your IP address or identity. Your queries are not stored. Disable web search here to keep all processing fully local.
                      </span>
                    </button>
                  </span>
                  <span className="settings-row-hint">{prefsHint('Enables live web results via SearXNG')}</span>
                </div>
                <PrefToggle
                  label="Toggle web search"
                  ready={prefsReady}
                  on={webSearch}
                  onChange={(next) => savePref('web_search', next)}
                />
              </div>
              {prefError('web_search')}

              {/* Ask-first toggle: re-enabled in v0.17 once the ADR-034
                  classifier shipped on the backend. When web search is off
                  the row stays disabled (the question doesn't apply). */}
              <div
                className={`settings-row settings-row-nested${prefsFailed || (prefsReady && !webSearch) ? ' settings-row-disabled' : ''}`}
                aria-disabled={!prefsReady || !webSearch}
              >
                <div className="settings-row-info">
                  <span className="settings-row-label">Search automatically when uncertain</span>
                  <span className="settings-row-hint">
                    {prefsHint(prefsReady && webSearchAutonomous
                      ? 'Ember searches without asking'
                      : 'Ember will ask before searching')}
                  </span>
                </div>
                <label
                  className="toggle"
                  aria-label="Toggle autonomous web search"
                  title={
                    !prefsReady
                      ? undefined
                      : !webSearch
                      ? 'Enable web search to use this'
                      : webSearchAutonomous
                        ? 'Click to require ask-first'
                        : 'Click to enable autonomous search'
                  }
                >
                  <input
                    type="checkbox" role="switch"
                    checked={prefsReady && webSearchAutonomous}
                    disabled={!prefsReady || !webSearch}
                    onChange={(e) => savePref('web_search_autonomous', e.target.checked)}
                  />
                  <span className="toggle-track" />
                </label>
              </div>
              {prefError('web_search_autonomous')}

              <hr className="settings-divider" />

              <div className="settings-section-label">Vision</div>

              <div className={`settings-row${prefsRowClass}`}>
                <div className="settings-row-info">
                  <span className="settings-row-label">Can Ember see images?</span>
                  <span className="settings-row-hint">{prefsHint('Enables image analysis in chat')}</span>
                </div>
                <PrefToggle
                  label="Toggle vision model"
                  ready={prefsReady}
                  on={visionEnabled}
                  onChange={(next) => savePref('vision_enabled', next)}
                />
              </div>
              {prefError('vision_enabled')}

              {prefsReady && visionEnabled && (
                <div className="settings-row settings-row-nested">
                  <div className="settings-row-info">
                    <span className="settings-row-label">Vision model</span>
                    <span className="settings-row-hint">Used when you send images</span>
                  </div>
                  <select
                    className="settings-select"
                    value={visionModel}
                    onChange={(e) => savePref('vision_model', e.target.value)}
                    aria-label="Vision model"
                  >
                    {visionModels.length > 0 ? (
                      visionModels.map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))
                    ) : (
                      <option value="">No vision models found</option>
                    )}
                  </select>
                </div>
              )}
              {prefsReady && visionEnabled && prefError('vision_model')}

              <hr className="settings-divider" />

              <div className="settings-section-label">Features</div>

              <div className={`settings-row${prefsRowClass}`}>
                <div className="settings-row-info">
                  <span className="settings-row-label">Context length</span>
                  <span className="settings-row-hint">
                    {prefsHint('Max tokens Ollama uses for context. Higher values use more VRAM.')}
                  </span>
                </div>
                <select
                  className="settings-select"
                  value={contextRow.value}
                  disabled={contextRow.disabled}
                  onChange={(e) => savePref('context_length', contextLengthPatchValue(e.target.value))}
                  aria-label="Context length tokens"
                >
                  {contextRow.options.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
              </div>
              {prefError('context_length')}

              <div className={`settings-row${prefsRowClass}`}>
                <div className="settings-row-info">
                  <span className="settings-row-label">
                    Deviation Engine
                    <button type="button" className="settings-info-icon" aria-label="Deviation engine information">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                        <circle cx="12" cy="12" r="10" />
                        <line x1="12" y1="16" x2="12" y2="12" />
                        <line x1="12" y1="8" x2="12.01" y2="8" />
                      </svg>
                      <span className="settings-info-tooltip">
                        Ember tracks when she responds differently than her training would normally produce and records those choices to your vault. Over time, recorded deviations outweigh default patterns in retrieval. Off by default.
                      </span>
                    </button>
                  </span>
                  {prefsFailed && <span className="settings-row-hint">{PREFERENCES_COPY.loadError}</span>}
                </div>
                <PrefToggle
                  label="Toggle deviation detection"
                  ready={prefsReady}
                  on={deviationEnabled}
                  onChange={(next) => savePref('deviation_enabled', next)}
                />
              </div>
              {prefError('deviation_enabled')}

            </div>
          )}

          {/* ── About tab ─────────────────────────────────────── */}
          {activeTab === 'about' && (
            <div id="settings-panel-about" role="tabpanel" className="settings-tab-panel">
              <div className="settings-section-label">Ember</div>

              <button className="settings-link-btn" onClick={() => { onClose(); onOpenAbout() }}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M12 22c5.523 0 10-4.477 10-10S17.523 2 12 2 2 6.477 2 12s4.477 10 10 10z" />
                  <path d="M12 16v-4" />
                  <path d="M12 8h.01" />
                </svg>
                About Ember
              </button>

              <button
                className="settings-link-btn"
                data-testid="launch-installer-btn"
                onClick={async () => {
                  try { await launchInstaller() } catch (err) {
                    console.warn('[Settings] Launch installer failed:', err.message)
                  }
                }}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
                Launch Installer
              </button>

              <button className="settings-link-btn" onClick={() => { onClose(); onOpenBugReport() }}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" />
                  <line x1="12" y1="8" x2="12" y2="12" />
                  <line x1="12" y1="16" x2="12.01" y2="16" />
                </svg>
                Report a bug
              </button>

            </div>
          )}

          {/* ── Developer tab (dev mode only) ─────────────────── */}
          {activeTab === 'developer' && devMode && (
            <div id="settings-panel-developer" role="tabpanel" className="settings-tab-panel" data-testid="settings-panel-developer">
              <div className="settings-section-label">Active Vault</div>

              {devActiveVault && (
                <>
                  <div className="settings-row">
                    <div className="settings-row-info">
                      <span className="settings-row-label">Vault</span>
                    </div>
                    <span className="dev-vault-badge" data-testid="dev-vault-badge">{devActiveVault.label}</span>
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <span className="settings-row-label">Path</span>
                      <span className="settings-row-hint" data-testid="dev-vault-path">{devActiveVault.path}</span>
                    </div>
                  </div>
                </>
              )}

              <div className="dev-vault-switcher" data-testid="dev-vault-switcher">
                <div className="settings-section-label">Switch Vault</div>
                {devAvailableVaults
                  .filter((v) => !devActiveVault || v.label !== devActiveVault.label)
                  .length > 0
                  ? devAvailableVaults
                      .filter((v) => !devActiveVault || v.label !== devActiveVault.label)
                      .map((vault) => (
                        <button
                          key={vault.label}
                          className="dev-vault-option"
                          data-testid={`dev-vault-option-${vault.label}`}
                          disabled={devSwapping}
                          onClick={async () => {
                            setDevSwapping(true)
                            try {
                              const result = await swapVault(vault.label)
                              forgetVault()
                              const label = result.label || vault.label
                              setDevActiveVault({ label, path: result.active_vault || vault.path })
                              // Everything vault-scoped in the app is now stale:
                              // sidebar lists, the open transcript, the stored
                              // session ID, per-vault preferences. App owns those,
                              // so hand the swap up rather than trying to reach
                              // across from here (ADR 0002: explicit props).
                              onVaultSwapped?.(label)
                            } catch { /* next poll will correct state */ }
                            finally { setDevSwapping(false) }
                          }}
                        >
                          <span className="dev-vault-option-label">{vault.label}</span>
                          <span className="dev-vault-option-path">{vault.path}</span>
                        </button>
                      ))
                  : <p className="dev-vault-empty" data-testid="dev-vault-empty">No alternate vaults configured.</p>
                }
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  )
}) // end memo(Settings)

const LODESTONE_CATEGORIES = [
  { key: 'character', name: 'Character', subtitle: 'Who you are and how you see yourself' },
  { key: 'relational', name: 'Relational', subtitle: 'How you interact with people and things in your world' },
  { key: 'directional', name: 'Directional', subtitle: "What you're moving toward and what you're protecting" },
  { key: 'ground', name: 'Ground', subtitle: 'What you draw from when everything else is uncertain' },
  { key: 'beyond', name: 'Beyond', subtitle: 'What connects you to something larger than yourself' },
]

function LodestoneEntry({ record, editing, onEdit, onEditChange, onSaveEdit, onCancelEdit, onConfirm, onDismiss }) {
  const isEditing = editing && editing.id === record.id
  const hasDifferentEvidence = record.supporting_evidence && record.supporting_evidence !== record.value

  return (
    <div className="lodestone-entry">
      {isEditing ? (
        <div className="lodestone-edit">
          <textarea
            className="lodestone-edit-input"
            value={editing.value}
            onChange={(e) => onEditChange(e.target.value)}
            rows={2}
            autoFocus
          />
          <div className="lodestone-edit-actions">
            <button className="settings-action-btn" onClick={onSaveEdit}>Save</button>
            <button className="settings-action-btn" onClick={onCancelEdit}>Cancel</button>
          </div>
        </div>
      ) : (
        <>
          <p className="lodestone-value">{record.value}</p>
          {hasDifferentEvidence && (
            <p className="lodestone-evidence">{record.supporting_evidence}</p>
          )}
          <div className="lodestone-entry-footer">
            <span className={`lodestone-badge ${record.confirmed ? 'lodestone-badge-confirmed' : 'lodestone-badge-proposed'}`}>
              {record.confirmed ? 'Confirmed' : 'Proposed'}
            </span>
            <div className="lodestone-actions">
              {onConfirm && (
                <button className="settings-action-btn" onClick={onConfirm}>Confirm</button>
              )}
              <button className="settings-action-btn" onClick={onEdit}>Edit</button>
              <button className="settings-action-btn settings-action-btn-danger" onClick={onDismiss}>Dismiss</button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
