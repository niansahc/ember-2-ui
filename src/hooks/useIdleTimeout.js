import { useEffect, useRef } from 'react'

/**
 * Fires onIdle after `minutes` of inactivity.
 *
 * Uses two listeners: pointerdown (covers mouse + touch in one event)
 * and keydown (covers keyboard). A 1-second debounce prevents rapid-fire
 * resetTimer calls from high-frequency events like mouse drags. The old
 * implementation used 4 raw listeners (mousemove, keydown, click,
 * touchstart) with no debounce, causing measurable overhead on high-DPI
 * displays where mousemove fires hundreds of times per second.
 */
/**
 * @param {number} minutes: idle duration before firing. 0 disables the timer.
 * @param {Function} onIdle: called once when the timeout fires.
 * @param {boolean} enabled: master switch (false = no listeners, no timer).
 */
export function useIdleTimeout(minutes, onIdle, enabled = true) {
  // Held in a ref so a new callback on every render does not restart the clock.
  const onIdleRef = useRef(onIdle)
  useEffect(() => { onIdleRef.current = onIdle })

  useEffect(() => {
    if (!enabled || minutes <= 0) return
    let idleTimer = null
    let debounceTimer = null

    function resetTimer() {
      clearTimeout(idleTimer)
      idleTimer = setTimeout(() => onIdleRef.current(), minutes * 60 * 1000)
    }

    // Debounced activity handler, fires resetTimer at most once per second.
    // Prevents cascading resets from rapid pointer or keyboard events.
    function handleActivity() {
      if (debounceTimer) return
      debounceTimer = setTimeout(() => { debounceTimer = null }, 1000)
      resetTimer()
    }

    // pointerdown: covers mouse click, touch tap, pen tap, one listener
    // instead of separate click + touchstart + mousemove.
    // keydown: covers keyboard activity.
    // Both passive: we never preventDefault on these.
    window.addEventListener('pointerdown', handleActivity, { passive: true })
    window.addEventListener('keydown', handleActivity, { passive: true })

    resetTimer()

    return () => {
      clearTimeout(idleTimer)
      clearTimeout(debounceTimer)
      window.removeEventListener('pointerdown', handleActivity)
      window.removeEventListener('keydown', handleActivity)
    }
  }, [minutes, enabled])
}
