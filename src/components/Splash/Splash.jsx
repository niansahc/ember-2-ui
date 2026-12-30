/**
 * Splash: the first screen. Probes the backend, shows the mascot
 * with a pulse animation while connecting, then transitions to the app.
 * No mock fallback: a failed probe is shown, with a retry (ADR 0003).
 */
import { useEffect, useState } from 'react'
import { checkConnection } from '../../api/ember.js'
import { SPLASH_UNREACHABLE } from '../../utils/splashCopy.js'
import emberMascot from '../../../assets/ember-mascot.png'
import './Splash.css'

export default function Splash({ onConnected }) {
  const [status, setStatus] = useState('connecting')

  useEffect(() => {
    // Guard against setState on an unmounted component if the user navigates away
    let cancelled = false

    async function check() {
      const result = await checkConnection()
      if (cancelled) return
      if (!result.ok) {
        setStatus('error')
        return
      }
      setStatus('connected')
      // 200ms is enough to flash "Ready." without feeling sluggish.
      // Was 600ms, cut per v0.15.0 performance audit.
      setTimeout(() => onConnected(result.model), 200)
    }

    check()
    return () => { cancelled = true }
  }, [onConnected])

  return (
    <div className="splash" role="status" aria-live="polite">
      <img
        src={emberMascot}
        alt="Ember"
        className={`splash-logo ${status === 'connecting' ? 'pulse' : ''}`}
      />
      {status === 'connecting' && (
        <p className="splash-text">Connecting to Ember...</p>
      )}
      {status === 'connected' && (
        <p className="splash-text splash-ready">Ready.</p>
      )}
      {status === 'error' && (
        <div className="splash-error">
          <p className="splash-text splash-error-text">{SPLASH_UNREACHABLE}</p>
          <button
            className="splash-retry"
            onClick={() => window.location.reload()}
            aria-label="Retry connection"
          >
            Retry
          </button>
        </div>
      )}
    </div>
  )
}
