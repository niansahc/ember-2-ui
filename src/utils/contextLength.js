// Settings context length row. The preference has three states: undefined (not
// loaded or the request failed), null (no saved value) and a number.

const LISTED = [2048, 4096, 8192, 16384, 32768, 65536, 131072]

/** `defaultNumber` is the backend's context_length_default; the UI never computes it. */
export function contextLengthView(preference, defaultNumber) {
  const saved = typeof preference === 'number'
  const numbers = saved && !LISTED.includes(preference)
    ? [...LISTED, preference].sort((a, b) => a - b)
    : LISTED
  const defaultLabel = typeof defaultNumber === 'number' ? `Default (${defaultNumber})` : 'Default'
  return {
    disabled: preference === undefined,
    value: saved ? String(preference) : '',
    options: [
      { value: '', label: defaultLabel },
      ...numbers.map((n) => ({ value: String(n), label: String(n) })),
    ],
  }
}

/** Number('') is 0, so Default has to map to null before any conversion. */
export function contextLengthPatchValue(selected) {
  return selected === '' ? null : Number(selected)
}
