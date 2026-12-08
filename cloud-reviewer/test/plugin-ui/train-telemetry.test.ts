import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

const AT = '2026-11-27T12:00:00.000Z'
const STAGES = ['go', 'cars', 'checks', 'review', 'triage', 'release', 'stats', 'retro', 'arrived', 'manual'].map((name) => ({ name, dots: '●' }))
const CARS = [{ car: 14, state: 'merged', title: 'Switch on the analysers' }, { car: 15, state: 'merged', title: 'Blank keys' }]
const ARRIVED = { train: 16, state: 'arrived', version: '0.1.3', kind: 'standard', short_name: 'Analysers On', go: 'xx', cars: CARS, manual: null, closeout: null, gate: null, roles: null, heartbeat: null, progress: { stages: STAGES, done: 10, of: 10, pct: 100, current: 'manual' } }
const values = (dev: number, real: number) => ({ Status: 'Done', Rounds: 1, 'Test runs': 2, 'Passed (%)': 100, 'Flaky runs': 0, 'Findings real': real, 'Findings false': 0, 'Dev Time (min)': dev, 'Release Time (min)': 10, 'PR to live (min)': null, 'Cost (USD)': 2.5, 'To Pay (USD)': 2.5, 'API price (USD)': 4, 'Human equivalent (h)': 3 })
const BOARD = { trains: [{ train: 16, state: 'arrived', label: '0.1.3', label_why: null, live: 'snapshot', cars: [{ car: 14, prs: [24], state: 'merged', values: values(30, 1), why: {} }, { car: 15, prs: [25], state: 'merged', values: values(50, 0), why: {} }] }] }
const YIELD = { reviewers: [{ train_issue: 16, reviewer: 'sonnet', model: 'model-s', cars: 2, reviews: 2, failed_runs: 0, verified_real: 1, verified_false: 0, verdicts_unknown: 0, precision: 1, cost_usd: 0.6, cost_unknown: 0, cost_failed: 0, cost_per_real: 0.6 }] }
const STATUS = { deployment: { repo: 'acme/shop', deployment: 'shop', system_name: 'Shop', versions: { line: 'RT 0.7.42' } }, trains: [ARRIVED], waiting: [], dispatch: [], sources: {} }
const SAID: Record<string, unknown> = {
  status: { status: STATUS, snapshot: { at: AT, repo: 'acme/shop', deployment: 'shop' } },
  health: { findings: [], checked: [{ signal: 'dispatcher', ok: true }] },
  board: BOARD,
  railgun: { trains: [{ train_issue: 16, cars: 2, hours: 4, lines: 400, speed: 100, peak_cars: 2 }], cars: [], weeks: [] },
  review_yield: YIELD,
}
const TYPED = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as const
const PANE = { plugin: 'rational-trains', component: 'Pane', requestId: 'trains-dispatcher', props: { title: 'Train', isFocused: false, placement: 'dock', scroll: { offset: 0, bodyRows: 200 }, view: {} } } as const

async function start($: Engine, on: On) {
  const clock = mock.clock(on, { now: Date.parse(AT) + 60_000 })
  const opened: string[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.open', (_, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('ui.panes', () => ({ value: [{ id: 'trains-dispatcher', title: 'Train', isShown: true, isFocused: false, isPlaced: true }] }))
  on('mcp.connect', () => ({ value: { isConnected: true, server: 'plugin:rational-trains:trains' } }))
  on('mcp.call', (_, e) => {
    const data = SAID[e.tool]
    return { value: data == null ? { isError: true, content: [{ type: 'text', text: `no ${e.tool} here` }] } : { isError: false, content: [{ type: 'text', text: JSON.stringify(data) }] } }
  })
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  await $.session.start({ cwd: '/work/shop', surface: 'desktop', isInteractive: true })
  await clock.settle()
  return { clock, opened }
}

for (const cols of [40, 100]) {
  // protects: #1649 both aliases open the one pane id at their tab; the Telemetry tab draws its trends as Svg bars, the models, the trains side by side and a train in numbers, no aligning spaces; the Train tab a press away
  test(`#1649 one pane, the Train and Telemetry tabs, at ${cols} columns`, async ($, on) => {
    const { clock, opened } = await start($, on)
    await $.command.run({ command: 'trains-dispatcher', args: '', ...TYPED })
    await $.command.run({ command: 'trains-telemetry', args: '16', ...TYPED })
    await clock.settle()
    expect([...new Set(opened)]).toEqual(['trains-dispatcher'])
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, bodyColumns: cols } })
    await clock.settle()
    expect((await ui.find({ key: 'tab-telemetry' }))?.props.variant).toBe('primary')
    const texts = (await ui.findAll({ type: 'Text' })).map((t) => t.text ?? '')
    for (const want of [/^Trends · the last 1 finished trains, 0\.1\.3 → 0\.1\.3$/, /^Lead time .*: 4 h · 0\.1\.3$/, /^Models over the trains/, /^sonnet \(model-s\): 1 real over 2 reviews/, /^Trains side by side/, /^🚅 #16 · 0\.1\.3 · arrived · cars 2\/2$/, /^#16 0\.1\.3 Analysers On in numbers$/, /^#14 · Done$/]) expect(texts.some((t) => want.test(t))).toBe(true)
    const bars = await ui.findAll({ type: 'Svg' })
    expect(bars.length).toBeGreaterThan(1)
    for (const b of bars) expect(String(b.props.source)).toContain('viewBox="0 0 100 30"')
    for (const t of texts) expect(t.trim().includes('  ')).toBe(false)
    await ui.press({ key: 'tab-train' })
    expect((await ui.find({ key: 'tab-train' }))?.props.variant).toBe('primary')
    expect((await ui.findAll({ type: 'Text' })).map((t) => t.text)).toContain(' ARRIVED ')
    await ui.unmount()
  })
}
