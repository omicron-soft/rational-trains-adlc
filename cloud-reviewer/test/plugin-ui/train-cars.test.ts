import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

type Car = Record<string, unknown> & { car: number, state: string }

const AT = '2026-11-27T12:00:00.000Z'
const ISSUES = 'https://github.com/acme/shop/issues'
const LINKS = { deployment: 'shop', checkout: '/work/shop', issue: { url: `${ISSUES}/16`, why: null }, guard: { url: 'https://github.com/orgs/acme/projects/7', why: null }, attach: 'tmux -L rt-trains-shop attach -t train-16', attach_why: null }
const HUB = { state: 'ready', url: 'http://127.0.0.1:8787/d/shop/', why: null, hub: 'http://127.0.0.1:8787/' }
const PANE = { plugin: 'rational-trains', component: 'Pane', requestId: 'trains-dispatcher', props: { title: 'Train', isFocused: false, placement: 'dock', scroll: { offset: 0, bodyRows: 200 }, view: {} } } as const
const sonnet = (round: number) => ({ round, reviewer: 'sonnet', gate: 'PASS', kept: 1, real: 1, false: 0, failed: null })
const at = (h: number) => `2026-11-27T${String(h).padStart(2, '0')}:00:00.000Z`

const PASSED = { verdict: 'PASSED', at: AT, total: 12, passed: 12 }
const twice = (i: number) => i % 3 === 0

function ridingCar(base: Car, state: string, lane: number): Car {
  const built = state !== 'working'
  const events = state === 'review' ? [{ id: 'e', stage: 'review_start', at: AT, reviewer: 'codex', head: null, detail: null }] : []
  return { ...base, state, lane: String(lane), pr: built ? base.car + 1000 : null, review: built ? { rounds: 1, verdicts: [sonnet(1)] } : null, tests: built ? PASSED : null, events }
}

/** A train of n cars: merged first, then the riding ones in lanes 1-3, the rest waiting. */
function carsOf(n: number, merged: number, riding: string[]): Car[] {
  return Array.from({ length: n }, (_, i) => {
    const car = 100 + i
    const base = { car, state: 'planned', place: i + 1, title: `Car ${car}: a change whose title runs long enough to be cut`, depends: i ? [car - 1] : [], events: [], moments: [], size: { said: 'about 120 code lines' }, lane: null, pr: null, review: null, tests: null }
    const lane = i === merged - 1 && riding.length < 3 ? '3' : null
    if (i < merged) return { ...base, state: 'merged', lane, pr: car + 1000, merged_at: at(i % 10), review: { rounds: twice(i) ? 2 : 1, verdicts: [sonnet(1), ...(twice(i) ? [sonnet(2)] : [])] }, tests: PASSED }
    return i - merged < riding.length ? ridingCar(base, riding[i - merged] ?? 'working', i - merged + 1) : base
  })
}

const WORLDS = [
  { name: '1 car', cars: carsOf(1, 0, ['working']), merged: 0, cards: { MERGED: 0, WORKING: 1 }, next: 0 },
  { name: '6 cars', cars: carsOf(6, 3, ['review', 'ready']), merged: 3, cards: { MERGED: 1, WORKING: 2 }, next: 1 },
  { name: '16 cars', cars: carsOf(16, 10, ['working', 'review', 'ready']), merged: 10, cards: { MERGED: 0, WORKING: 3 }, next: 3 },
]

function answers(cars: Car[]): Record<string, unknown> {
  const train = { train: 16, state: 'running', version: '0.1.3', kind: 'standard', short_name: 'Analysers On', go: 'xx', cars, manual: null, closeout: null, gate: null, roles: null, heartbeat: null, progress: null }
  const costs = { cars: cars.filter((c) => c.pr != null).map((c) => ({ train: 16, car: c.car, usd: 1, session_usd: 1.2, review_usd: 0.3 })) }
  const status = { deployment: { repo: 'acme/shop', deployment: 'shop', system_name: 'Shop', versions: { line: 'RT 0.7.42' } }, trains: [train], waiting: [], dispatch: [], sources: {}, costs }
  const findings = { train: 16, findings: [{ train_issue: 16, car_issue: 100, pr: 1100, head: 'h', round: 1, finding_id: 'S1', reviewer: 'sonnet', kind: 'kept', severity: 'P2', verdict: 'real', train_run_at: null, finding_key: 'Faaaaaaaaaaaaaaa' }] }
  return { status: { status, snapshot: { at: AT, repo: 'acme/shop', deployment: 'shop' } }, findings, health: { findings: [], checked: [] } }
}

async function open($: Engine, on: On, cars: Car[], cols: number) {
  const clock = mock.clock(on, { now: Date.parse(AT) + 60_000 })
  const said = answers(cars)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [{ id: 'trains-dispatcher', title: 'Train', isShown: true, isFocused: false, isPlaced: true }] }))
  on('mcp.connect', () => ({ value: { isConnected: true, server: 'plugin:rational-trains:trains' } }))
  on('mcp.call', (_, e) => {
    const data = said[e.tool]
    return { value: data == null ? { isError: true, content: [{ type: 'text', text: `no ${e.tool} here` }] } : { isError: false, content: [{ type: 'text', text: JSON.stringify(data) }] } }
  })
  on('process.run', (_, e) => {
    const out = e.argv.some((a) => a.endsWith('train-links.mjs')) ? LINKS : e.argv.includes('--deployment') ? HUB : e.argv.includes('--band') ? null : []
    return { value: { exitCode: 0, stdout: `${JSON.stringify(out)}\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  await $.session.start({ cwd: '/work/shop', surface: 'desktop', isInteractive: true })
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, bodyColumns: cols } })
  await clock.settle()
  return ui
}

for (const w of WORLDS) {
  for (const cols of [40, 56, 72]) {
    // protects: #1648 the cars flow upward in each size and width: the summary and the train Svg, Merged with its columns by width and its titles cut to fit, MERGED cards above WORKING with the road, Next, the Factory Center line; no aligning spaces, no ?
    test(`#1648 the cars flow for ${w.name} at ${cols} columns`, async ($, on) => {
      const ui = await open($, on, w.cars, cols)
      const texts = (await ui.findAll({ type: 'Text' })).map((t) => t.text ?? '')
      const riding = w.cars.filter((c) => ['working', 'review', 'ready'].includes(c.state)).length
      const waiting = w.cars.filter((c) => c.state === 'planned').length
      const summary = `Cars ${w.merged}/${w.cars.length} merged · ${riding} riding · ${waiting} waiting`
      expect(texts).toContain(summary)
      const svgs = await ui.findAll({ type: 'Svg' })
      const train = svgs.find((s) => String(s.props.alt) === summary)
      expect(train?.props).toMatchObject({ isInteractive: true, height: 12 })
      expect((String(train?.props.source).match(/<title>/g) ?? []).length).toBe(w.cars.length)
      const merged = texts.find((t) => t.startsWith(`Merged (${w.merged})`)) ?? ''
      expect(merged.length > 0).toBe(true)
      if (w.merged) expect(merged).toBe(`Merged (${w.merged}) · 1 with real findings · $${(1.5 * w.merged).toFixed(2)} at API prices`)
      expect(texts.includes('real P1/P2')).toBe(w.merged > 0)
      expect(texts.includes('PR')).toBe(w.merged > 0 && cols >= 56)
      expect(texts.includes('RG l/h')).toBe(w.merged > 0 && cols >= 72)
      if (w.merged) expect(texts).toContain('1 P2')
      const links = (await ui.findAll({ type: 'Link' })).map((l): [string, string] => [String(l.props.label), String(l.props.href)])
      for (const c of w.cars) {
        const own = links.filter(([label, href]) => label.startsWith(`#${c.car}`) && href === `${ISSUES}/${c.car}`)
        expect(own.length >= 1).toBe(true)
        for (const [label] of own) expect(label.length <= cols).toBe(true)
      }
      expect(links.filter(([l]) => l === 'Factory Center ↗').length).toBe(2)
      expect(texts.filter((t) => t === ' MERGED ').length).toBe(w.cards.MERGED)
      expect(texts.filter((t) => t === ' WORKING ').length).toBe(w.cards.WORKING)
      expect(texts.some((t) => /^build [●◐○] tests [●◐○✗]( \d+\/\d+)? Sonnet [●◐○✗]/.test(t))).toBe(true)
      expect(texts.includes(`Next (${w.next})`)).toBe(w.next > 0)
      expect(texts).toContain('Every other figure and the charts:')
      const order = [summary, merged, ...(w.next ? [`Next (${w.next})`] : []), 'Every other figure and the charts:'].map((t) => texts.indexOf(t))
      expect(order).toEqual([...order].sort((a, b) => a - b))
      for (const t of texts) {
        expect(t.trim().includes('  ')).toBe(false)
        expect(t.includes('?')).toBe(false)
      }
      await ui.unmount()
    })
  }
}
