/**
 * StartCheck: covers the app until App.jsx knows whether to lock.
 * Silent while waiting; if the PIN status can't be read, offers a retry.
 */
import emberMascot from '../../../assets/ember-mascot.png'
import './Splash.css'

export default function StartCheck({ failed, onRetry }) {
  return (
    <div className="splash" role="status" aria-live="polite" data-testid="start-check">
      <img
        src={emberMascot}
        alt="Ember"
        className={`splash-logo ${failed ? '' : 'pulse'}`}
      />
      {failed && (
        <div className="splash-error">
          <p className="splash-text splash-error-text">Couldn't check your PIN.</p>
          <button className="splash-retry" onClick={onRetry}>Try again</button>
        </div>
      )}
    </div>
  )
}
