import { describe, it, expect } from 'vitest'
import { contextLengthView, contextLengthPatchValue } from './contextLength.js'

const LISTED = ['2048', '4096', '8192', '16384', '32768', '65536', '131072']
const values = (view) => view.options.map((o) => o.value)

describe('contextLengthView', () => {
  it('disables the row when the preference is unknown', () => {
    const view = contextLengthView(undefined, 16384)
    expect(view.disabled).toBe(true)
    expect(view.value).toBe('')
    expect(values(view)).toEqual(['', ...LISTED])
  })

  it('selects Default when no preference is saved', () => {
    const view = contextLengthView(null, 16384)
    expect(view.disabled).toBe(false)
    expect(view.value).toBe('')
    expect(view.options[0]).toEqual({ value: '', label: 'Default (16384)' })
  })

  it('reads "Default" with no number', () => {
    for (const n of [null, undefined]) {
      expect(contextLengthView(null, n).options[0].label).toBe('Default')
    }
  })

  it('selects a listed preference without adding an entry', () => {
    const view = contextLengthView(8192, 16384)
    expect(view.value).toBe('8192')
    expect(values(view)).toEqual(['', ...LISTED])
  })

  it('adds an unlisted preference in numeric order and selects it', () => {
    const view = contextLengthView(6553, 16384)
    expect(view.value).toBe('6553')
    expect(values(view)).toEqual(['', '2048', '4096', '6553', '8192', '16384', '32768', '65536', '131072'])
  })
})

describe('contextLengthPatchValue', () => {
  it('sends null for Default, never 0', () => {
    expect(contextLengthPatchValue('')).toBeNull()
  })

  it('sends the integer for any other entry', () => {
    expect(contextLengthPatchValue('8192')).toBe(8192)
    expect(contextLengthPatchValue('6553')).toBe(6553)
  })
})
