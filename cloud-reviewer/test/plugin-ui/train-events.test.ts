import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

type Facts = { deployment: string, checkout: string, at: string, lets: string[], trains: Record<string, unknown>[], waits: Record<string, unknown>[] }

const AT = '2026-11-27T12:00:00.000Z'
const TRAIN = { train: 16, title: '🚅 #16 Analysers On', version: '0.1.3', state: 'ready', cars: 3, merged: [14], released: false, manual: 0, gate: null, lanes: [{ lane: '1', car: 15 }, { lane: '2', car: 17 }] }
const facts = (o: Record<string, unknown>, lets = ['action', 'warn', 'info']): Facts => ({ deployment: 'shop', checkout: '/work/shop', at: AT, lets, trains: [{ ...TRAIN, ...o }], waits: [] })
const LINKS = { deployment: 'shop', checkout: '/work/shop', issue: { url: 'https://github.com/acme/shop/issues/16', why: null }, guard: { url: 'https://github.com/orgs/acme/projects/7', why: null }, attach: 'tmux -L rt-trains-shop attach -t train-16', attach_why: null }
const HUB = { state: 'ready', url: 'http://127.0.0.1:8787/d/shop/', why: null, hub: 'http://127.0.0.1:8787/' }
const BAND = { deployment: 'shop', checkout: '/work/shop', train: 16, title: '🚅 #16 Analysers On', version: '0.1.3', where: '1/3', badge: { text: 'RUNNING', color: 'success' }, marks: [], tip: 'acme/shop', stale: false }

async function start($: Engine, on: On, first: Facts) {
  const clock = mock.clock(on, { now: Date.parse(AT) })
  mock.store(on, {})
  const reading = { facts: first }
  const toasts: string[] = []
  const placed: string[] = []
  const opened: string[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', (_, e) => (toasts.push(e.text), { value: undefined }))
  on('ui.place', (_, e) => (placed.push(e.id), { value: { isPlaced: true, requestId: e.id } }))
  on('ui.open', (_, e) => (opened.push(e.id), { value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('process.run', (_, e) => {
    const out = e.argv.includes('--events') ? reading.facts : e.argv.some((a) => a.endsWith('train-links.mjs')) ? LINKS : e.argv.includes('--deployment') ? HUB : e.argv.includes('--band') ? BAND : []
    return { value: { exitCode: 0, stdout: `${JSON.stringify(out)}\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  await $.session.start({ cwd: '/work/shop', surface: 'desktop', isInteractive: true })
  await clock.settle()
  return { clock, reading, toasts, placed, opened }
}

// protects: on the engine's kit, a car merged between two minutes' reads is one toast, and the minutes after it say nothing more
test('#1652 a milestone between two reads is one toast, once', async ($, on) => {
  const { clock, reading, toasts } = await start($, on, facts({ state: 'running' }))
  expect(toasts).toEqual([])
  reading.facts = facts({ state: 'running', merged: [14, 15] })
  await clock.advance(60_000)
  await clock.advance(60_000)
  expect(toasts).toEqual(['🚅 #16 Analysers On: car #15 merged into the train · notifications: the train panel'])
})

// protects: notifications off: the same milestones give no toast
test('#1652 notifications off gives no toast', async ($, on) => {
  const { clock, reading, toasts } = await start($, on, facts({ state: 'running' }, []))
  reading.facts = facts({ state: 'running', merged: [14, 15], gate: { car: 17, at: AT } }, [])
  await clock.advance(60_000)
  await clock.advance(60_000)
  expect(toasts).toEqual([])
})

// protects: the train's start places one card in the chat, drawn with the train, its lanes, Details, Factory Center, the issue, Train Guard, tw N and the attach command
test('#1652 the start card renders with every link', async ($, on) => {
  const { clock, reading, placed, opened } = await start($, on, facts({}))
  reading.facts = facts({ state: 'running' })
  await clock.advance(60_000)
  await clock.advance(60_000)
  expect(placed).toEqual(['start-16'])
  const ui = await $.ui.mount({ plugin: 'rational-trains', surface: 'desktop', component: 'Placed', props: { id: 'start-16', plugin: 'rational-trains' } })
  await clock.settle()
  expect((await ui.find({ type: 'Text', text: /started/ }))?.text).toBe('🚅 #16 Analysers On v0.1.3 started · 3 cars · 2 lanes')
  expect((await ui.findAll({ type: 'Text', text: /^lane / })).map((t) => t.text)).toEqual(['lane 1: car #15', 'lane 2: car #17'])
  expect((await ui.findAll({ type: 'Link' })).map((l) => [l.props.label, l.props.href])).toEqual([['Factory Center ↗', 'http://localhost:8787/d/shop/'], ['Train #16 ↗', LINKS.issue.url], ['Train Guard ↗', LINKS.guard.url]])
  expect((await ui.find({ type: 'Text', text: /^tw   ·/ }))?.text).toBe(`tw   ·   ${LINKS.attach}`)
  await ui.press({ key: 'details' })
  expect(opened).toEqual(['trains-dispatcher'])
  await ui.unmount()
})
