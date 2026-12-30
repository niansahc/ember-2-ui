import { describe, it, expect } from 'vitest'
import { createPrefSaves } from './prefSaves.js'

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

/** Saves whose replies the test releases by hand. `shown` is what the row displays. */
function setup(confirmed = 'a') {
  const saves = createPrefSaves()
  saves.load({ k: confirmed })
  const view = { shown: confirmed }
  const save = (value) => {
    const reply = deferred()
    const result = saves.save('k', value, { send: () => reply.promise, show: (v) => { view.shown = v } })
    return { ...reply, result }
  }
  return { saves, view, save }
}

describe('createPrefSaves', () => {
  it('shows the new value at once and keeps it when saved', async () => {
    const { view, save } = setup()
    const b = save('b')
    expect(view.shown).toBe('b')
    b.resolve()
    expect(await b.result).toBe('saved')
    expect(view.shown).toBe('b')
  })

  it('goes back to the loaded value when refused', async () => {
    const { view, save } = setup()
    const b = save('b')
    b.reject(new Error('synthetic'))
    expect(await b.result).toBe('refused')
    expect(view.shown).toBe('a')
  })

  it('goes back to the last saved value, not the first loaded one', async () => {
    const { view, save } = setup()
    const b = save('b')
    b.resolve()
    await b.result
    const c = save('c')
    c.reject(new Error('synthetic'))
    await c.result
    expect(view.shown).toBe('b')
  })

  it('an older refusal leaves a newer change alone', async () => {
    const { view, save } = setup()
    const b = save('b')
    const c = save('c')
    b.reject(new Error('synthetic'))
    expect(await b.result).toBe('superseded')
    expect(view.shown).toBe('c')
  })

  it('an older save that lands after a newer refusal is the value shown', async () => {
    const { view, save } = setup()
    const b = save('b')
    const c = save('c')
    c.reject(new Error('synthetic'))
    await c.result
    expect(view.shown).toBe('a')
    b.resolve()
    await b.result
    expect(view.shown).toBe('b')
  })

  it('an older save that lands after a newer one does not replace it', async () => {
    const { view, save } = setup()
    const b = save('b')
    const c = save('c')
    c.resolve()
    await c.result
    b.resolve()
    await b.result
    expect(view.shown).toBe('c')
    const d = save('d')
    d.reject(new Error('synthetic'))
    await d.result
    expect(view.shown).toBe('c')
  })

  it('a reply from before a reset changes nothing', async () => {
    const { saves, view, save } = setup()
    const b = save('b')
    saves.reset()
    saves.load({ k: 'other vault' })
    view.shown = 'other vault'
    b.reject(new Error('synthetic'))
    expect(await b.result).toBe('dropped')
    expect(view.shown).toBe('other vault')
  })

  it('control: without a reset the same reply does change the value', async () => {
    const { saves, view, save } = setup()
    const b = save('b')
    saves.load({ k: 'reloaded' })
    b.reject(new Error('synthetic'))
    expect(await b.result).toBe('refused')
    expect(view.shown).toBe('reloaded')
  })
})
