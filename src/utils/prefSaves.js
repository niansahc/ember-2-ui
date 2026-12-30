/**
 * prefSaves.js: optimistic preference saves that go back when refused.
 *
 * Saves of one key can overlap and answer out of order, so each key tracks its
 * newest attempt and the last value the backend confirmed. No React here, so
 * the ordering is testable in the node lane.
 */
export function createPrefSaves() {
  let keys = new Map()

  function entry(key) {
    if (!keys.has(key)) keys.set(key, { confirmed: undefined, confirmedBy: 0, newest: 0, newestRefused: false })
    return keys.get(key)
  }

  return {
    /** Record freshly loaded values as confirmed. */
    load(values) {
      for (const [key, value] of Object.entries(values)) entry(key).confirmed = value
    },

    /** Forget everything, so replies still on their way are dropped (vault swap). */
    reset() {
      keys = new Map()
    },

    /**
     * Show `value`, send it, then settle on what the backend confirmed.
     * @returns {Promise<'saved'|'refused'|'superseded'|'dropped'>}
     */
    async save(key, value, { send, show }) {
      const mine = keys
      const e = entry(key)
      const attempt = ++e.newest
      e.newestRefused = false
      show(value)

      let ok = true
      try {
        await send({ [key]: value })
      } catch {
        ok = false
      }
      if (mine !== keys) return 'dropped'

      if (ok) {
        if (attempt < e.confirmedBy) return 'superseded'
        e.confirmedBy = attempt
        e.confirmed = value
        if (attempt === e.newest || e.newestRefused) show(value)
        return 'saved'
      }
      if (attempt !== e.newest) return 'superseded'
      e.newestRefused = true
      show(e.confirmed)
      return 'refused'
    },
  }
}
