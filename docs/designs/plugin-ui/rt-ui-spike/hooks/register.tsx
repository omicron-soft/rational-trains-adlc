import type { Register } from 'claude-code'

// A spike, on mock data: every place Claude Desktop lets a plugin draw, filled
// the way Rational Trains could fill it. `/rt-spike help` lists the switches.

type Scenario = 'running' | 'waits' | 'blocked' | 'fail' | 'ambulance' | 'arrived' | 'idle'
type Dot = 'done' | 'doing' | 'todo' | 'fail'
type Car = { n: number; title: string; state: 'merged' | 'working' | 'queued' | 'failed'; lane: number; model: string; lines: number; reviews: string; more: string }

const SCENARIOS: readonly Scenario[] = ['running', 'waits', 'blocked', 'fail', 'ambulance', 'arrived', 'idle']
const STAGES = [
  { key: 'go', label: 'Go', of: 1 },
  { key: 'cars', label: 'Cars', of: 2 },
  { key: 'checks', label: 'Checks', of: 2 },
  { key: 'review', label: 'Review', of: 2 },
  { key: 'triage', label: 'Triage', of: 1 },
  { key: 'release', label: 'Release', of: 2 },
  { key: 'stats', label: 'Stats', of: 1 },
  { key: 'retro', label: 'Retro', of: 1 },
  { key: 'arrived', label: 'Arrived', of: 1 },
  { key: 'manual', label: 'Manual', of: 3 },
] as const
const TOTAL = STAGES.reduce((n, s) => n + s.of, 0)
const PANE = 'rt-spike-train'
const TICK_MS = 4000
const FACTORY = 'http://127.0.0.1:8787/d/rt-accept-linux-0737/'
const REPO = 'rt-accept-linux-0737'
const REPO_SHORT = 'rt-accept'
const ISSUE ='https://github.com/omicron-soft/rational-trains/issues/1096'
const COLOR: Record<Dot, string> = { done: '#2ea043', doing: '#d29922', todo: 'rgba(139,148,158,0.35)', fail: '#f85149' }

let scenario: Scenario = 'running'
let step = 2
let statusMode: 'auto' | 'ruler' | 'multi' | 'off' = 'auto'
let show = { band: true, footer: true, hint: true }
let readAt = Date.now()
let bandSvg = false
let fleet = false
let turn = 0
let blink = false
let blinkPhase = false
let bandStyle: 'icons' | 'A' | 'B' | 'C' = 'C'
const diag = { ticks: 0, last: 0, maxGapMs: 0, unplaced: 0, started: Date.now() }

let longName = false
let nameLast = false
/** The three kinds, as train/ops/core/base.mjs names them. */
const KIND_ICON = { train: '🚅', cart: '🛒', ambulance: '🚑💉' } as const
let kind: keyof typeof KIND_ICON = 'train'
const train = () =>
  scenario === 'ambulance' || kind === 'ambulance'
    ? { icon: KIND_ICON.ambulance, n: 21, name: 'Ambulance #1', v: '0.1.4' }
    : { icon: KIND_ICON[kind], n: 16, name: longName ? 'Desktop Status Line And Band Rework' : kind === 'cart' ? 'Docs Fix' : 'Analysers On', v: kind === 'cart' ? '0.1.3.1' : '0.1.3' }

/** The status line's fixed-width head: number, kind, the version it brings. */
const mine = () => {
  const t = train()
  return `${t.icon} #${t.n} v${t.v}`
}

/** Beside the bar: cars merged of all while the cars ride, else the close-out stage's name. */
const where = () => {
  const list = cars()
  const merged = list.filter(c => c.state === 'merged').length
  return merged < list.length ? `${merged}/${list.length}` : progress().now
}

/** One train's status line: the name before the bar, or at the end, where a cut takes it and not the bar. */
const said = (lead: string, n: number, name: string, barText: string, rest: string) =>
  nameLast ? `${lead} #${n} ${barText} ${rest} · ${name}` : `${lead} #${n} ${name} ${barText} ${rest}`
const stepOf = (): number => ({ running: step, ambulance: step, waits: 0, blocked: 1, fail: 2, arrived: 13, idle: 0 })[scenario]
const moving = () => scenario === 'running' || scenario === 'ambulance'

function cars(): Car[] {
  const s = stepOf()
  if (scenario === 'ambulance') return [{ n: 24, title: 'proto-doc (Ambulance #21)', state: s >= 3 ? 'merged' : 'working', lane: 1, model: 'opus-5-5 medium', lines: 4, reviews: 'Sonnet ●', more: 'files read Sonnet 1/1 · tests PASSED · $0.09' }]
  // A train of 16 cars, three lanes: what is merged, what rides now, what waits.
  const merged = scenario === 'arrived' ? TITLES.length : scenario === 'fail' ? 6 : scenario === 'running' ? (s >= 3 ? TITLES.length : Math.min(TITLES.length, carTick)) : 0
  return TITLES.map((title, i): Car => {
    const n = 14 + i
    const ahead = i - merged
    const state: Car['state'] = i < merged ? 'merged' : ahead >= 0 && ahead < 3 && (scenario === 'running' || scenario === 'fail') ? (scenario === 'fail' && ahead === 0 ? 'failed' : 'working') : 'queued'
    return {
      n,
      title,
      state,
      lane: state === 'working' || state === 'failed' ? ahead + 1 : 0,
      model: i % 3 === 0 ? 'opus-5-5 high' : 'opus-5-5 medium',
      lines: 20 + ((i * 37) % 180),
      reviews: state === 'merged' ? 'Sonnet ● · Codex ●' : state === 'failed' ? 'Sonnet ✗ gate FAIL' : 'Sonnet ○ · Codex ○',
      more: state === 'failed' ? 'gate FAIL: 1 real P2 · the conductor retries once' : state === 'merged' ? `files read 4/4 · tests PASSED · $${(0.1 + i * 0.03).toFixed(2)}` : 'files read — · tests — · cost —',
    }
  })
}

const TITLES = [
  'Switch on the code analysers',
  'parsePairs skips blank keys and refuses __proto__',
  'Status line shows every deployment in turn',
  'Band above the prompt: one row, badge first',
  'Train pane: car cards from the snapshot',
  'Health line folds what is not this deployment’s',
  'No #null in Signal and queue',
  'Panes read again when drawn after a gap',
  'Stale data says so: read 3 min ago',
  'Telemetry: tests by day, not in the cloud, for local',
  'Count node --test results in the car report',
  'Baseline JSON is not counted as code lines',
  'pnpm on the login PATH before the start',
  'Codex car review reads the changed files',
  'Start card in the chat with every way to watch',
  'to-do list asked in the quick setup',
]

/** One dot per step of the train, and where it stands. */
function progress() {
  const s = stepOf()
  const dots: Dot[] = []
  for (let i = 0; i < TOTAL; i++) dots.push(i < s ? 'done' : i === s && scenario !== 'idle' ? (scenario === 'fail' ? 'fail' : 'doing') : 'todo')
  let at = 0
  const stages = STAGES.map(g => {
    const own = dots.slice(at, at + g.of)
    at += g.of
    const state: Dot = own.includes('fail') ? 'fail' : own.every(d => d === 'done') ? 'done' : own.some(d => d !== 'todo') ? 'doing' : 'todo'
    return { ...g, dots: own, state }
  })
  const now = stages.find(g => g.state === 'doing' || g.state === 'fail')
  return { done: s, of: TOTAL, pct: Math.floor((100 * s) / TOTAL), stages, now: now?.label.toLowerCase() ?? '' }
}

/**
 * The cell where the train stopped. No colour in a status line, so a glyph:
 * `flat`, one parallelogram for every "needs attention" (the icon on the left
 * tells a failure apart); `plain`, no mark at all, the icon alone; `squares`,
 * the rejected square family.
 */
let markStyle: 'flat' | 'plain' | 'squares' = 'flat'
const SQUARES = { fail: '⊠', you: '▣', held: '◫' } as const
/** A failure: the empty parallelogram with a line laid through it (a combining overlay). */
let failMark: 'stroke' | 'slash' | 'same' = 'same'
const FAIL = { stroke: '▱̶', slash: '▱̸', same: '⏥' } as const
const MARK = {
  get fail() { return markStyle === 'flat' ? FAIL[failMark] : markStyle === 'plain' ? '' : SQUARES.fail },
  get you() { return markStyle === 'flat' ? '⏥' : markStyle === 'plain' ? '' : SQUARES.you },
  get held() { return markStyle === 'flat' ? '⏥' : markStyle === 'plain' ? '' : SQUARES.held },
}

/** Six cells always; `mark` puts the stop glyph in the cell where the train stands. */
const markedBar = (done: number, of: number, mark: string, n = 6) => {
  if (!mark) return bar(done, of, n)
  const f = Math.min(n - 1, Math.floor((done / of) * n))
  return '▰'.repeat(f) + mark + '▱'.repeat(n - f - 1)
}

/** Each car is a GitHub issue of the product; the journal holds its URL. */
const carUrl = (n: number) => `https://github.com/omicron-soft/rt-accept-linux-0737/issues/${n}`

/** Cut to `n` characters with an ellipsis: a proportional font, so the pane's columns are a guide. */
const cutTo = (s: string, n: number) => ([...s].length <= n ? s : `${[...s].slice(0, Math.max(1, n - 1)).join('')}…`)

/**
 * A merged car's facts, as the journal holds them (mock): real findings at P1/P2
 * only, the review rounds, the backlog issue a finding went to, its PR, railgun
 * (lines an hour), and the API price of its development plus its reviews.
 */
function mergedFacts(c: Car) {
  const i = c.n - 14
  const real = i % 7 === 3 ? '1 P1' : i % 5 === 0 ? '1 P2' : '—'
  const rounds = real === '—' ? 1 : 2
  const backlog = i % 6 === 2 ? 30 + i : 0
  return { real, rounds, backlog, pr: c.n + 3, rg: Math.round(c.lines / (0.3 + (i % 4) * 0.2)), api: 0.6 + c.lines / 300 + (rounds - 1) * 0.4 }
}

/** A riding car's road: build, tests, the two reviews, the gate, the merge queue. */
const ROAD = ['build', 'tests', 'Sonnet', 'Codex', 'gate'] as const
/** Ticks since the mock started: each riding car walks its road with them. */
let ride = 0

function carRoad(c: Car) {
  // Each lane is at its own place on the road; a failed car stopped at the gate.
  const done = c.state === 'failed' ? 4 : (ride + c.lane * 2) % (ROAD.length + 1)
  const steps = ROAD.map((name, i) => {
    const dot = c.state === 'failed' && i === 4 ? '✗' : i < done ? '●' : i === done ? '◐' : '○'
    const extra = name === 'tests' && i < done ? '12/12' : name === 'gate' && dot === '✗' ? 'FAIL' : ''
    return { name, dot, extra }
  })
  const read = done > 2 ? `${Math.min(5, done)}/5` : '—'
  const cost = done ? `$${(0.04 * done + c.lines / 2000).toFixed(2)}` : '—'
  const facts = `files read ${read} · tests ${done > 1 ? '12/12 passed' : done === 1 ? 'running' : '—'} · cost ${cost}`
  // Past the gate the car is merged: its badge says so, no step of its own.
  return { steps, facts, merged: c.state !== 'failed' && done >= ROAD.length }
}

/** Whether the train's manual steps hold the next train (⛔) or are the person's for later. */
let manualBlocking = true
/** How many cars the mock has merged while the train is in its cars stage: two a tick. */
let carTick = 0

/**
 * The six cells, as the owner laid them out: four for the cars (the first once one car
 * is merged, the go boxes alone fill none), two for the close-out (checks, review
 * and triage; then release, stats, retro, arrived). An arrived train is 6 of 6,
 * unless its manual steps hold the next train: then the sixth waits for you.
 * Returned as a share of 1, so bar() and markedBar() draw it as is.
 */
function weighted(): number {
  const s = stepOf()
  const list = cars()
  const m = list.filter(c => c.state === 'merged').length / Math.max(1, list.length)
  const dev = m >= 1 ? 4 : m > 0 ? Math.max(1, Math.floor(m * 4)) : 0
  const after = Math.max(0, Math.min(10, s - 3))
  let cells = dev + (dev === 4 && after >= 5 ? 1 : 0) + (dev === 4 && after >= 10 ? 1 : 0)
  if (scenario === 'arrived' && manualBlocking) cells = Math.min(cells, 5)
  return cells / 6
}

const bar = (done: number, of: number, n = 6) => {
  // Full only when everything is done, manual steps too: a rounding never fills the last cell.
  let f = Math.round((done / of) * n)
  if (done < of) f = Math.min(f, n - 1)
  // The active cell, the one after the done ones, blinks softly when asked.
  if (blink && f < n && done < of) return '▰'.repeat(f) + (blinkPhase ? '▰' : '▱') + '▱'.repeat(n - f - 1)
  return '▰'.repeat(f) + '▱'.repeat(n - f)
}

function ruler(n: number) {
  let s = ''
  while (s.length < n) {
    const tag = String(s.length + 10)
    s += '-'.repeat(10 - tag.length) + tag
  }
  return s
}

/** The status line under the prompt: one plain string. */
function lineText(): string | undefined {
  if (statusMode === 'off') return undefined
  if (statusMode === 'ruler') return ruler(400)
  const t = train()
  const p = progress()
  if (fleet) {
    // Every deployment on the machine, one at a time, its name first. What waits
    // for you holds the line instead of turning.
    const all = [
      { name: 'acme', line: `🚅 #2341 v1.8.0 ${bar(5, 6, 6)} review`, alert: '' },
      {
        name: 'rational-trains',
        line: scenario === 'idle' ? 'no train' : `${mine()} ${bar(weighted(), 1, 6)} ${where()}`,
        alert: scenario === 'waits' ? `${mine()} ${markedBar(weighted(), 1, MARK.you)} 👉 your go` : scenario === 'fail' ? `${mine()} ${markedBar(weighted(), 1, MARK.fail)} ❌ gate FAIL` : '',
      },
    ]
    // No tail: the line fits, turns, and Desktop shows no hover plate for it.
    const hot = all.find(d => d.alert)
    if (hot) return `${hot.name} ${hot.alert}`
    const d = all[turn % all.length]!
    return `${d.name} ${d.line}`
  }
  const working = cars().find(c => c.state === 'working')
  if (statusMode === 'multi') {
    // The first ~30 characters are what the footer shows; the rest is the hover's.
    const head = `${t.icon} #${t.n} ${bar(p.done, p.of, 6)} ${p.done}/${p.of} · ${p.now}`
    return [
      head,
      `${t.name} v${t.v} · ${p.pct}% · quiet 2 min`,
      ...cars().map(c => `  #${c.n} ${c.state} · ${c.title}`),
      ...waitsFor().map(w => `  ⏳ ${w}`),
      'Press 🚆 above the prompt for the panel (P)',
    ].join('\n')
  }
  switch (scenario) {
    // Number, kind, version: a fixed width up front. The trouble icon sits by its words.
    case 'idle':
      return 'no train running · #22 draft'
    case 'waits':
      return `${mine()} ${markedBar(weighted(), 1, MARK.you)} 👉 waits for your go`
    case 'blocked':
      return `${mine()} ${markedBar(weighted(), 1, MARK.held)} ⛔ window at 22:10`
    case 'fail':
      return `${mine()} ${markedBar(weighted(), 1, MARK.fail)} ❌ gate FAIL, car #15`
    case 'arrived':
      return manualBlocking ? `${mine()} ${markedBar(weighted(), 1, MARK.held)} 🔨 3 manual · ⛔ blocks #22` : `${mine()} ${bar(1, 1)} 🔨 3 manual`
    default:
      return `${mine()} ${bar(weighted(), 1)} ${where()}`
  }
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** The stage ribbon as an interactive SVG: hover a stage for its tooltip. */
function ribbonSvg(width: number, withLabels: boolean) {
  const p = progress()
  const gapStep = 2
  const gapStage = 8
  const h = withLabels ? 40 : 12
  const seg = (width - gapStage * (STAGES.length - 1) - gapStep * (TOTAL - STAGES.length)) / TOTAL
  let x = 0
  const parts: string[] = []
  for (const g of p.stages) {
    const x0 = x
    const rects = g.dots.map(d => {
      const r = `<rect x="${x.toFixed(1)}" y="0" width="${seg.toFixed(1)}" height="10" rx="3" fill="${COLOR[d]}">${d === 'doing' ? '<animate attributeName="opacity" values="1;0.35;1" dur="1.6s" repeatCount="indefinite"/>' : ''}</rect>`
      x += seg + gapStep
      return r
    })
    x += gapStage - gapStep
    const tip = `${g.label}: ${g.dots.filter(d => d === 'done').length} of ${g.of} done${g.state === 'fail' ? ' — FAILED' : g.state === 'doing' ? ' — now' : ''}`
    const label = withLabels ? `<text x="${((x0 + x - gapStage) / 2).toFixed(1)}" y="26" text-anchor="middle" font-family="system-ui,sans-serif" font-size="10" font-weight="${g.state === 'doing' || g.state === 'fail' ? 700 : 400}" fill="${g.state === 'todo' ? '#8b949e' : COLOR[g.state]}">${esc(g.label)}</text>` : ''
    parts.push(`<g><title>${esc(tip)}</title><rect x="${x0.toFixed(1)}" y="-2" width="${(x - x0).toFixed(1)}" height="${h}" fill="transparent"/>${rects.join('')}${label}</g>`)
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${h}" viewBox="0 -2 ${width} ${h}">${parts.join('')}</svg>`
}

/** One glyph with a real tooltip: an interactive SVG's <title>. */
function glyphSvg(glyph: string, tip: string, dim = false) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="20" viewBox="0 0 22 20"><g><title>${esc(tip)}</title><rect width="22" height="20" fill="transparent"/><text x="11" y="15" text-anchor="middle" font-size="14" font-family="Segoe UI Emoji,Apple Color Emoji,Noto Color Emoji,sans-serif" fill="#8b949e" opacity="${dim ? 0.8 : 1}">${esc(glyph)}</text></g></svg>`
}

/** The train's cars as wagons, one per car, coloured by state; hover one for it. */
function wagonsSvg(list: Car[], width: number) {
  const fill: Record<Car['state'], string> = { merged: '#a371f7', working: '#d29922', queued: 'rgba(139,148,158,0.35)', failed: '#f85149' }
  const gap = 3
  const w = Math.max(6, (width - gap * (list.length - 1)) / list.length)
  const parts = list.map((c, i) => {
    const x = (i * (w + gap)).toFixed(1)
    const pulse = c.state === 'working' ? '<animate attributeName="opacity" values="1;0.4;1" dur="1.6s" repeatCount="indefinite"/>' : ''
    return `<g><title>${esc(`#${c.n} ${c.title} — ${c.state}${c.lane ? `, lane ${c.lane}` : ''}`)}</title><rect x="${x}" y="1" width="${w.toFixed(1)}" height="10" rx="2" fill="${fill[c.state]}">${pulse}</rect><circle cx="${(+x + w * 0.25).toFixed(1)}" cy="12.5" r="1.3" fill="#8b949e"/><circle cx="${(+x + w * 0.75).toFixed(1)}" cy="12.5" r="1.3" fill="#8b949e"/></g>`
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="14" viewBox="0 0 ${width} 14">${parts.join('')}</svg>`
}

/** A transparent hover target laid over a text, for its tooltip alone. */
function tipSvg(width: number, tip: string) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20"><g><title>${esc(tip)}</title><rect width="${width}" height="20" fill="transparent"/></g></svg>`
}

const hms = (ms: number) => new Date(ms).toTimeString().slice(0, 8)
const agoS = (ms: number) => Math.round((Date.now() - ms) / 1000)

const BADGE: Record<Scenario, { text: string; color: string }> = {
  running: { text: 'RUNNING', color: 'success' },
  ambulance: { text: 'RUNNING', color: 'success' },
  waits: { text: 'WAITS FOR YOU', color: 'warning' },
  blocked: { text: 'READY · BLOCKED', color: 'warning' },
  fail: { text: 'GATE FAIL', color: 'error' },
  arrived: { text: 'ARRIVED', color: 'merged' },
  idle: { text: 'IDLE', color: 'inactive' },
}
const CAR_COLOR: Record<Car['state'], string> = { merged: 'merged', working: 'warning', queued: 'inactive', failed: 'error' }

function waitsFor(): string[] {
  switch (scenario) {
    case 'waits':
      return ['Tick the 6 go boxes on #16 (Authority, Models, Resources, Lanes, Closing, Resume)']
    case 'blocked':
      return ['Nothing to do: it starts on the first tick after the 5h window resets (~22:10)']
    case 'fail':
      return ['Car #15: the gate failed with 1 real P2. The conductor retries once; then it is yours']
    case 'arrived':
      return ['🐘 run the migration', '📧 send the release note', '🔧 restart the service']
    default:
      return []
  }
}

function refresh($: any) {
  $.ui.status(lineText())
  $.ui.invalidate('ui.render')
}

/** Which notifications reach the person: as notify.mjs grades them (action, warn, info). */
let notifyLevel: 'important' | 'all' | 'off' = 'important'
let updateShown = true
/** The star: asked, thanked for a moment, then gone; the mock stars nothing on GitHub. */
let starState: 'ask' | 'thanks' | 'gone' = 'ask'

async function setNotify($: any, v: string) {
  notifyLevel = v === 'all' || v === 'off' ? v : 'important'
  if (notifyLevel !== 'off') $.ui.toast(`Notifications: ${notifyLevel}`)
  $.ui.invalidate('ui.render')
}

/**
 * The real plugin would star with `gh api -X PUT user/starred/<owner>/<repo>` on this press
 * (a Link to the repository where gh is not signed in), and keep "starred" in ~/.rational-trains
 * for Factory Center to read too. The mock only plays the states.
 */
async function giveStar($: any) {
  starState = 'thanks'
  $.ui.invalidate('ui.render')
  $.clock.after(4000, () => {
    starState = 'gone'
    $.ui.invalidate('ui.render')
  })
}

/** The terminal button: the attach command onto the clipboard. */
async function copyAttach($: any) {
  const text = `tmux -L rt-trains-rt-accept-linux-0737 attach -t train-${train().n}`
  const r = await $.ui.copy({ text })
  $.ui.toast(r.isCopied ? `Copied: ${text}` : `Could not copy (${r.reason}): ${text}`)
}

/** The band's menu: what a pick does. */
async function pick($: any, v: string) {
  if (v === 'panel') await $.ui.open({ id: PANE, title: `${train().icon} #${train().n}` })
  else if (v === 'start') await $.ui.place({ id: `start-${train().n}` })
  else if (v.startsWith('sc:')) {
    scenario = v.slice(3) as Scenario
    if (moving()) step = 2
  }
  refresh($)
}

export const register: Register = on => {

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'rt-spike', description: 'Rational Trains UI spike: open the train pane, switch scenario (running, waits, blocked, fail, ambulance, arrived, idle), ruler, start card, band/footer/hint on|off' })
    refresh($)
    $.clock.every(1000, () => {
      if (!blink || !(moving() || fleet)) return
      blinkPhase = !blinkPhase
      $.ui.status(lineText())
    })
    $.clock.every(TICK_MS, async () => {
      const now = Date.now()
      if (diag.last) diag.maxGapMs = Math.max(diag.maxGapMs, now - diag.last)
      diag.last = now
      diag.ticks += 1
      const panes = await $.ui.panes()
      if (panes.some(p => p.id === PANE) && !panes.some(p => p.id === PANE && p.isPlaced)) diag.unplaced += 1
      readAt = now
      if (diag.ticks % 2 === 0) turn += 1
      ride += 1
      if (moving()) {
        if (scenario === 'running' && step < 3 && carTick < TITLES.length) {
          carTick += 2
          if (carTick >= TITLES.length) step = 3
        } else step += 1
        const t = train()
        // Milestones are `info`: shown at "all" alone. What needs a person is `action`.
        if (step === 3 && notifyLevel === 'all') $.ui.toast(`${t.icon} #${t.n}: cars merged into the train`)
        if (step === 9 && notifyLevel === 'all') $.ui.toast(`${t.icon} #${t.n}: v${t.v}.0 released to main`)
        // At the manual steps the train has arrived and waits for a person: no longer running.
        if (step >= 13) {
          scenario = 'arrived'
          if (notifyLevel !== 'off') $.ui.toast(`${t.icon} #${t.n} arrived: 3 manual steps are yours · notifications: the train panel`)
        }
      }
      refresh($)
    })
    return started
  })

  on('command.run', { command: 'rt-spike' }, async ($, e) => {
    const [word, arg] = String(e.args ?? '').trim().split(/\s+/)
    if (SCENARIOS.includes(word as Scenario)) {
      scenario = word as Scenario
      if (moving()) {
        step = 1
        carTick = 0
      }
      refresh($)
      return { text: `scenario: ${scenario}` }
    }
    if (word === 'ruler' || word === 'auto' || word === 'multi' || word === 'off') {
      statusMode = word
      refresh($)
      return { text: `status line: ${word}` }
    }
    if (word === 'band' && (arg === 'A' || arg === 'B' || arg === 'C' || arg === 'icons')) {
      bandStyle = arg
      refresh($)
      return { text: `band style: ${arg}` }
    }
    if (word === 'mark' && (arg === 'flat' || arg === 'plain' || arg === 'squares')) {
      markStyle = arg
      refresh($)
      return { text: `stop mark: ${arg}` }
    }
    if (word === 'failmark' && (arg === 'stroke' || arg === 'slash' || arg === 'same')) {
      failMark = arg
      refresh($)
      return { text: `failure mark: ${arg} (${FAIL[arg]})` }
    }
    if (word === 'star') {
      starState = 'ask'
      refresh($)
      return { text: 'star button: shown again (mock reset)' }
    }
    if (word === 'update') {
      updateShown = arg !== 'off'
      refresh($)
      return { text: `update notice: ${updateShown ? 'on' : 'off'}` }
    }
    if (word === 'manual' &&(arg === 'blocking' || arg === 'free')) {
      manualBlocking = arg === 'blocking'
      refresh($)
      return { text: `manual steps: ${arg === 'blocking' ? 'hold the next train' : 'yours for later, the train is 6 of 6'}` }
    }
    if (word === 'kind' &&(arg === 'train' || arg === 'cart' || arg === 'ambulance')) {
      kind = arg
      refresh($)
      return { text: `kind: ${arg} ${KIND_ICON[arg]}` }
    }
    if (word === 'longname' || word === 'namelast') {
      if (word === 'longname') longName = arg !== 'off'
      else nameLast = arg !== 'off'
      refresh($)
      return { text: `${word}: ${arg === 'off' ? 'off' : 'on'}` }
    }
    if (word === 'blink') {
      blink = arg !== 'off'
      blinkPhase = false
      refresh($)
      return { text: `blinking active cell: ${blink ? 'on' : 'off'}` }
    }
    if (word === 'fleet') {
      fleet = arg !== 'off'
      refresh($)
      return { text: `status line, every deployment: ${fleet ? 'on' : 'off'}` }
    }
    if (word === 'bandsvg') {
      bandSvg = arg === 'on'
      refresh($)
      return { text: `band ribbon: ${bandSvg ? 'on' : 'off'}` }
    }
    if ((word === 'band' || word === 'footer' || word === 'hint') && (arg === 'on' || arg === 'off')) {
      show = { ...show, [word]: arg === 'on' }
      refresh($)
      return { text: `${word}: ${arg}` }
    }
    if (word === 'start') {
      await $.ui.place({ id: `start-${train().n}` })
      return { text: 'start card placed' }
    }
    if (word === 'help') return { text: 'rt-spike [running|waits|blocked|fail|ambulance|arrived|idle] · ruler|auto|off (status line) · start (card in the chat) · band|footer|hint on|off · no word: open the pane' }
    const placed = await $.ui.open({ id: PANE, title: `${train().icon} #${train().n}` })
    return { text: placed.isPlaced ? 'train pane open' : `train pane waits: ${(placed as any).reason}` }
  })

  // The footer's mode labels, right of the prompt.
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    if (!show.footer || scenario === 'idle') return next(e)
    const t = train()
    const p = progress()
    return next({ ...e, props: { ...e.props, modes: [...e.props.modes, `${t.icon} #${t.n} ${p.done}/${p.of}`] } })
  })

  // The dim hint line under the prompt.
  on('ui.render', { component: 'PromptHint' }, async ($, e, next) => {
    if (!show.hint || scenario === 'idle') return next(e)
    const t = train()
    const tail = ` · ${t.icon} #${t.n} ${bar(progress().done, TOTAL, 6)}`
    return next({ ...e, props: { ...e.props, tail } })
  })

  // The band above the prompt: the running train in one row, with buttons.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!show.band || e.props.hasSurvey) return next(e)
    const E = $.ui.resolve(e) as any
    const { Box, Text, Button, Link } = E
    const t = train()
    const p = progress()
    const narrow = e.props.bodyColumns < 70
    // The status line already says where the train is: the band says only what
    // needs the person, and holds the ways in (panel, menu, Factory Center).
    const openPane = () => void $.ui.open({ id: PANE, title: `${t.icon} #${t.n}` })
    const b = BADGE[scenario]

    // A: the same three ways in, said in words.
    if (bandStyle === 'A') {
      return (
        <Box key="band" flexDirection="row" gap="md" alignItems="center">
          <Text dimColor>{scenario === 'idle' ? '🚅 No train running' : `${t.icon} Train #${t.n}`}</Text>
          {scenario !== 'idle' && <Button key="open" label="Open train" hotkey="p" onPress={openPane} />}
          <Link href={FACTORY} label="Factory Center ↗" />
          {scenario !== 'idle' && <Button key="term" plain label="Copy terminal command" onPress={() => void copyAttach($)} />}
        </Box>
      )
    }

    // B: one primary action, chosen by what the train needs now.
    if (bandStyle === 'B') {
      const primary =
        scenario === 'waits' ? <Link href={ISSUE} label={`Tick the go boxes on #${t.n} ↗`} />
        : scenario === 'fail' ? <Button key="act" variant="primary" label="See what failed" hotkey="p" onPress={openPane} />
        : scenario === 'arrived' ? <Link href={ISSUE} label="3 manual steps ↗" />
        : scenario === 'idle' ? <Link href={ISSUE} label="Start the next train ↗" />
        : <Button key="act" label={`Open train #${t.n}`} hotkey="p" onPress={openPane} />
      const say =
        scenario === 'waits' ? `⏳ Train #${t.n} is ready and waits for you`
        : scenario === 'fail' ? `❌ Train #${t.n} stopped: the review gate failed`
        : scenario === 'arrived' ? `✅ Train #${t.n} arrived · v${t.v}.0 on main`
        : scenario === 'blocked' ? `⛔ Train #${t.n} starts at ~22:10, when the 5-hour window resets`
        : scenario === 'idle' ? '🚅 No train running'
        : `${t.icon} Train #${t.n} is running · ${p.now}`
      return (
        <Box key="band" flexDirection="row" gap="md" alignItems="center">
          <Text weight={scenario === 'running' || scenario === 'ambulance' || scenario === 'idle' ? 'regular' : 'semibold'} color={scenario === 'fail' ? 'error' : scenario === 'waits' ? 'warning' : undefined} dimColor={scenario === 'running' || scenario === 'ambulance' || scenario === 'idle'}>{say}</Text>
          {primary}
          <Link href={FACTORY} label="All trains ↗" />
        </Box>
      )
    }

    // C: the band is the status; the status line can stay short.
    if (bandStyle === 'C') {
      // One row, always. What does not fit is a glyph whose tooltip says it.
      const marks: { glyph: string; tip: string }[] = []
      if (scenario === 'waits') marks.push({ glyph: '👉', tip: `Waits for you: tick the 6 go boxes on #${t.n}` })
      if (scenario === 'fail') marks.push({ glyph: '👉', tip: 'Waits for you: car #15 failed the review gate; the conductor retries once, then it is yours' })
      if (scenario === 'blocked') marks.push({ glyph: '⏳', tip: 'Held: starts by itself at ~22:10, when the 5-hour window resets' })
      if (scenario === 'arrived') {
        marks.push({ glyph: '🔨', tip: '3 manual steps after arrival: run the migration, send the release note, restart the service' })
        if (manualBlocking) marks.push({ glyph: '⛔', tip: 'Blocks the next train: #22 starts only after these manual steps are done' })
      }
      const merged = cars().filter(c => c.state === 'merged').length
      const nameWidth = Math.round(([...`${t.icon} #${t.n} ${t.name} v${t.v}`].length) * 8.2 + 8)
      const info = `${REPO} · lead 0.4 h · cars ${merged}/${cars().length} merged · reviews 2 real / 1 false · tests 100% passed · $0.44 paid ($1.39 at API prices)`
      return (
        <Box key="band" flexDirection="row" gap="sm" alignItems="center" justifyContent="space-between" flexWrap="nowrap">
          <Box flexDirection="row" gap="sm" alignItems="center" flexShrink={1} flexWrap="nowrap">
            <Text size="caption" weight="semibold" color="inverseText" backgroundColor={b.color} wrap="truncate-end"> {b.text} </Text>
            <Box position="relative">
              <Text weight="semibold" wrap="truncate-end">{scenario === 'idle' ? 'No train running' : `${t.icon} #${t.n} ${t.name} · v${t.v}`}</Text>
              {E.Svg && scenario !== 'idle' && (
                <Box position="absolute" top={0} left={0}>
                  <E.Svg source={tipSvg(nameWidth, info)} alt={info} width={nameWidth} height={20} isInteractive />
                </Box>
              )}
            </Box>
            {scenario !== 'idle' && <Text dimColor wrap="truncate-end">· {scenario === 'arrived' ? '3 manual' : where()}</Text>}
            {E.Svg && marks.map(m => (
              <Box flexDirection="row" gap="xs" alignItems="center">
                <Text dimColor>·</Text>
                <E.Svg source={glyphSvg(m.glyph, m.tip)} alt={m.tip} width={22} height={20} isInteractive />
              </Box>
            ))}
          </Box>
          <Box flexDirection="row" gap="sm" alignItems="center" flexShrink={0}>
            {scenario !== 'idle' && <Button key="open" label="Details" hotkey="p" onPress={openPane} />}
            <Link href={FACTORY} label="Factory Center ↗" />
          </Box>
        </Box>
      )
    }

    const call = scenario === 'waits' ? `⏳ #${t.n} waits for your go: 0/6 boxes` : scenario === 'fail' ? `❌ #${t.n}: gate FAIL on car #15` : scenario === 'arrived' ? `🖐 #${t.n}: 3 manual steps are yours` : ''
    return (
      <Box key="band" flexDirection="column">
        <Box flexDirection="row" gap="sm" alignItems="center">
          {call ? <Text weight="semibold" color={scenario === 'fail' ? 'error' : 'warning'}>{call}</Text> : <Text dimColor>{scenario === 'idle' ? '🚅 no train running' : `${t.icon} #${t.n}`}</Text>}
          {bandSvg && E.Svg && <E.Svg source={ribbonSvg(narrow ? 140 : 200, false)} alt={`${p.done} of ${p.of} steps`} width={narrow ? 140 : 200} height={12} isInteractive />}
          <Box key="b-panel" flexDirection="row" gap="xs" alignItems="center">
            <Button key="open" label="🚆" hotkey="p" onPress={() => void $.ui.open({ id: PANE, title: `${t.icon} #${t.n}` })} />
            <Box display="none" hover={{ display: 'flex' }}>
              <Text size="footnote" dimColor>this train beside the chat</Text>
            </Box>
          </Box>
          <Box key="b-fc" flexDirection="row" gap="xs" alignItems="center">
            <Link href={FACTORY} label="🏭" />
            <Box display="none" hover={{ display: 'flex' }}>
              <Text size="footnote" dimColor>Factory Center: every train, in the browser</Text>
            </Box>
          </Box>
          <Box key="b-term" flexDirection="row" gap="xs" alignItems="center">
            <Button key="term" label="⌨️" onPress={() => void copyAttach($)} />
            <Box display="none" hover={{ display: 'flex' }}>
              <Text size="footnote" dimColor>copy the command that opens the conductor's terminal</Text>
            </Box>
          </Box>
        </Box>
        <Box display="none" hover={{ display: 'flex' }} flexDirection="column">
          {cars().map(c => (
            <Text size="footnote" dimColor>#{c.n} {c.state} · {c.title} · {c.reviews}</Text>
          ))}
          <Text size="footnote" dimColor>read {hms(readAt)} · heartbeat “1 of 2 done; #15 in lane 1”</Text>
        </Box>
      </Box>
    )
  })

  // The train pane: a card like the web Dispatcher's RUNNING card.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const E = $.ui.resolve(e) as any
    const { Box, Text, Link, Button } = E
    const t = train()
    const p = progress()
    const b = BADGE[scenario]
    const cols = e.props.bodyColumns ?? 60
    const narrow = cols < 56
    const stale = agoS(readAt) > 90
    const waits = waitsFor()
    const svgWidth = Math.max(180, Math.min(620, cols * 8 - 16))
    const all = cars()
    const active = all.filter(c => c.state === 'working' || c.state === 'failed')
    const queued = all.filter(c => c.state === 'queued')
    const merged = all.filter(c => c.state === 'merged')
    return (
      <Box flexDirection="column" gap="sm" paddingX={1}>
        <Box flexDirection="row" gap="sm" alignItems="center" flexWrap="wrap">
          <Text size="title" weight="bold">{t.icon} #{t.n} {t.name}</Text>
          <Text size="caption" weight="semibold" color="inverseText" backgroundColor={b.color}> {b.text} </Text>
        </Box>
        <Text size="footnote" dimColor>v{t.v} · conductor sonnet-5-5 high · developers opus-5-5 · lanes 1</Text>
        {scenario !== 'idle' && (E.Svg ? <E.Svg source={ribbonSvg(svgWidth, !narrow)} alt={`${p.pct}% · ${p.done} of ${p.of} steps`} width={svgWidth} height={narrow ? 12 : 40} isInteractive /> : <Text>{bar(p.done, p.of, 24)}</Text>)}
        <Text>
          <Text weight="semibold">{p.pct}%</Text> · {p.done} of {p.of} steps{p.now ? ` · now: ${p.now}` : ''} · quiet 2 min
        </Text>
        {/* The ways out sit above the cars, so they never move as cars come and go. */}
        <Box flexDirection="row" gap="md" flexWrap="wrap">
          <Link href={FACTORY} label="Factory Center ↗" />
          <Link href={ISSUE} label={`Train #${t.n} ↗`} />
          <Link href="https://github.com/users/omicron-soft/projects/6" label="Train Guard ↗" />
        </Box>
        {/* One star, at the top, centred; once starred it says thanks and is gone everywhere. */}
        {starState === 'ask' && (
          <Box key="star" flexDirection="column" alignItems="center" gap="xs">
            <Button key="star-btn" variant="secondary" label="⭐ Star Rational Trains on GitHub" onPress={() => void giveStar($)} />
            <Text size="footnote" dimColor>everything runs without it, though</Text>
          </Box>
        )}
        {starState === 'thanks' && (
          <Box key="star" flexDirection="column" alignItems="center">
            <Text weight="semibold" color="warning">⭐ Thank you!</Text>
          </Box>
        )}
        {scenario !== 'idle' && (
          <Box key="term" flexDirection="column" borderStyle="round" borderColor="subtle" paddingX={1}>
            <Box flexDirection="row" gap="sm" alignItems="center" justifyContent="space-between">
              <Text size="footnote" weight="semibold">Watch the conductor in a terminal</Text>
            </Box>
            {E.Code ? <E.Code source={`tmux -L rt-trains-rt-accept-linux-0737 attach -t train-${t.n}`} language="bash" /> : <Text size="footnote" mono dimColor wrap="truncate-end">tmux -L rt-trains-rt-accept-linux-0737 attach -t train-{t.n}</Text>}
            <Text size="footnote" dimColor>leave with Ctrl+b, then d · or run: tw {t.n}</Text>
          </Box>
        )}
        {waits.length > 0 && (
          <Box flexDirection="column" borderStyle="round" borderColor="warning" paddingX={1}>
            <Text weight="semibold" color="warning">{scenario === 'blocked' ? 'Held' : 'Waits for you'}</Text>
            {waits.map(w => (
              <Text>• {w}</Text>
            ))}
            <Link href={ISSUE} label={`open #${t.n} ↗`} />
          </Box>
        )}
        <Box flexDirection="row" gap="sm" alignItems="center" flexWrap="wrap">
          <Text weight="semibold">Cars</Text>
          <Text dimColor>
            {all.filter(c => c.state === 'merged').length}/{all.length} merged · {active.length} riding · {queued.length} waiting
          </Text>
        </Box>
        {E.Svg && <E.Svg source={wagonsSvg(all, Math.max(180, Math.min(620, cols * 8 - 16)))} alt={`${all.length} cars`} width={Math.max(180, Math.min(620, cols * 8 - 16))} height={14} isInteractive />}
        {merged.length > 0 && (() => {
          // What the operator asks of a merged car: where was trouble. Real P1/P2
          // only, the rounds, where a finding went, the API price of building and
          // reviewing it. Lines and railgun when the pane is wide; the rest is
          // Factory Center's.
          const showPr = cols >= 56
          const wide = cols >= 72
          const facts = merged.map(c => mergedFacts(c))
          const real = facts.filter(f => f.real !== '—').length
          const total = facts.reduce((s, f) => s + f.api, 0)
          const cell = (w: number, text: string, color?: string) => (
            <Box width={w} flexShrink={0} justifyContent="flex-end">
              <Text size="footnote" tabular dimColor={!color} color={color}>{text}</Text>
            </Box>
          )
          return (
            <Box key="merged" flexDirection="column">
              <Text size="footnote" weight="semibold" color="merged">
                Merged ({merged.length}) · {real} with real findings · ${total.toFixed(2)} at API prices
              </Text>
              <Box flexDirection="row" gap="sm">
                <Box flexGrow={1} flexShrink={1}><Text size="caption" dimColor>car</Text></Box>
                {showPr && cell(5, 'PR')}
                {cell(13, 'real P1/P2')}
                {cell(4, 'rnd')}
                {wide && cell(6, 'lines')}
                {wide && cell(6, 'RG l/h')}
                {cell(7, 'API $')}
              </Box>
              {merged.map((c, i) => {
                const f = facts[i]!
                return (
                  <Box flexDirection="row" gap="sm">
                    <Box flexShrink={0} flexDirection="row" gap="xs">
                      <Text size="footnote" color="merged">✓</Text>
                      <Link href={carUrl(c.n)} label={`#${c.n}`} />
                    </Box>
                    <Box flexGrow={1} flexShrink={1}>
                      <Text size="footnote" color="merged" wrap="truncate-end">{cutTo(c.title, Math.max(10, cols - (wide ? 58 : showPr ? 44 : 38)))}</Text>
                    </Box>
                    {showPr && (
                      <Box width={5} flexShrink={0} justifyContent="flex-end">
                        <Link href={carUrl(f.pr)} label={`#${f.pr}`} />
                      </Box>
                    )}
                    <Box width={13} flexShrink={0} flexDirection="row" justifyContent="flex-end" gap="xs">
                      <Text size="footnote" color={f.real.includes('P1') ? 'error' : f.real === '—' ? undefined : 'warning'} dimColor={f.real === '—'}>{f.real}</Text>
                      {f.backlog ? <Link href={carUrl(f.backlog)} label={`→ #${f.backlog}`} /> : null}
                    </Box>
                    {cell(4, f.rounds > 1 ? `${f.rounds} ⚠` : String(f.rounds), f.rounds > 1 ? 'warning' : undefined)}
                    {wide && cell(6, String(c.lines))}
                    {wide && cell(6, String(f.rg))}
                    {cell(7, `$${f.api.toFixed(2)}`)}
                  </Box>
                )
              })}
            </Box>
          )
        })()}
        {/* The flow runs upwards: a car just merged sits above the ones still working. */}
        {[...active].sort((a, b) => Number(carRoad(b).merged) - Number(carRoad(a).merged)).map(c => (
          <Box key={`car-${c.n}`} flexDirection="column" borderStyle="round" borderColor={CAR_COLOR[carRoad(c).merged ? 'merged' : c.state]} paddingX={1}>
            <Box flexDirection="row" gap="sm" flexWrap="wrap">
              <Text size="caption" weight="semibold" color="inverseText" backgroundColor={CAR_COLOR[carRoad(c).merged ? 'merged' : c.state]}> {carRoad(c).merged ? 'MERGED' : c.state.toUpperCase()} </Text>
              <Link href={carUrl(c.n)} label={`#${c.n}`} />
              <Text weight="medium" wrap={narrow ? 'truncate-end' : 'wrap'}>{c.title}</Text>
            </Box>
            <Text size="footnote" dimColor>lane {c.lane} · {c.model} · ~{c.lines} lines</Text>
            {(() => {
              // The car's own road, every line always drawn: nothing grows on hover.
              const r = carRoad(c)
              return (
                <>
                  <Text size="footnote">
                    {r.steps.map((s, i) => (
                      <Text color={s.dot === '✗' ? 'error' : s.dot === '●' ? 'success' : s.dot === '◐' ? 'warning' : 'subtle'}>
                        {i ? '  ' : ''}{s.name} {s.dot}{s.extra ? ` ${s.extra}` : ''}
                      </Text>
                    ))}
                  </Text>
                  <Text size="footnote" dimColor>{r.facts}</Text>
                </>
              )
            })()}
          </Box>
        ))}
        {queued.length > 0 && (
          <Box key="queued" flexDirection="column">
            <Text size="footnote" weight="semibold" dimColor>Next ({queued.length})</Text>
            {/* Every list is drawn open: a hover that reveals rows in the flow jams the scroll. */}
            {queued.map(c => (
              <Box flexDirection="row" gap="xs">
                <Text size="footnote" dimColor>○</Text>
                <Link href={carUrl(c.n)} label={`#${c.n}`} />
                <Text size="footnote" dimColor wrap="truncate-end">{cutTo(c.title, Math.max(12, cols - 10))}</Text>
              </Box>
            ))}
          </Box>
        )}
        <Box flexDirection="row" gap="xs" justifyContent="flex-end">
          <Text size="footnote" dimColor>Every other figure and the charts:</Text>
          <Link href={FACTORY} label="Factory Center ↗" />
        </Box>
        <Box key="health" flexDirection="column">
          <Text size="footnote" color="success">✓ health: all quiet · checked dispatcher, watchdog, lanes, board, usage (5h 31%, week 91%)</Text>
          <Text size="footnote" dimColor>➖ not this deployment's: test_cost, nightly_coverage (local)</Text>
        </Box>
        {/* A newer release: said here, in words, never in the status line. */}
        {updateShown && (
          <Box key="update" flexDirection="column" borderStyle="round" borderColor="suggestion" paddingX={1}>
            <Text size="footnote" weight="semibold" color="suggestion">⬆ Rational Trains 0.7.38 is available · you run 0.7.37</Text>
            <Text size="footnote" dimColor>Fixes the stale panes and adds the band above the prompt. Trains keep running; update between trains.</Text>
            <Box flexDirection="row" gap="md" flexWrap="wrap">
              <Link href="https://github.com/omicron-soft/rational-trains/releases" label="What's new ↗" />
              <Text size="footnote" dimColor>update: ask a session «update Rational Trains»</Text>
            </Box>
          </Box>
        )}
        {/* As tw's rt-version.mjs says it: the system, main, the dispatcher's checkout, the train. For debugging. */}
        <Text size="footnote" mono dimColor wrap="truncate-end">
          RT 0.7.37 · main 0.1.2.0 @4e2a6d3 · dispatcher 0.1.2.0 ✓ · {train().icon} #{train().n} {train().v}
        </Text>
        {/* Notifications: toasts have no buttons, so their level lives here, in sight even when they are off. */}
        <Box key="notify" flexDirection="row" gap="sm" alignItems="center" flexWrap="wrap">
          <Text size="footnote" dimColor>{notifyLevel === 'off' ? '🔕' : '🔔'}</Text>
          <E.Select
            key="notify-level"
            label="Notifications"
            value={notifyLevel}
            options={[
              { value: 'important', label: 'important: manual steps, failures, blocks' },
              { value: 'all', label: 'all: every milestone too' },
              { value: 'off', label: 'off' },
            ]}
            onSelect={(v: string) => void setNotify($, v)}
          />
        </Box>
        <Text size="footnote" color={stale ? 'warning' : 'subtle'}>
          {stale ? `⚠ stale: last read ${hms(readAt)}, ${Math.round(agoS(readAt) / 60)} min ago` : `read ${hms(readAt)} · ${agoS(readAt)} s ago`}
        </Text>
        <Text size="footnote" dimColor>
          spike timer: {diag.ticks} ticks · largest gap {Math.round(diag.maxGapMs / 1000)} s · unplaced {diag.unplaced} · surface {e.surface} · {cols} cols · {(e.props as any).placement}
        </Text>
      </Box>
    )
  })

  // A card in the conversation when a train starts: every way to watch it.
  on('ui.render', { component: 'Placed' }, async ($, e, next) => {
    if (e.props.plugin !== 'rt-ui-spike') return next(e)
    const { Box, Text, Button, Link } = $.ui.resolve(e) as any
    const t = train()
    return (
      <Box flexDirection="column" borderStyle="round" borderColor="success" paddingX={1} gap="xs">
        <Text weight="semibold">{t.icon} #{t.n} {t.name} v{t.v} started on 🟢 · 16 cars · 3 lanes</Text>
        <Box flexDirection="row" gap="sm" flexWrap="wrap">
          <Button key="pane" label="Train panel" onPress={() => void $.ui.open({ id: PANE, title: `${t.icon} #${t.n}` })} />
          <Link href={FACTORY} label="Factory Center ↗" />
          <Link href={ISSUE} label={`Train #${t.n} ↗`} />
          <Link href="https://github.com/users/omicron-soft/projects/6" label="Train Guard ↗" />
        </Box>
        <Text size="footnote" mono dimColor>tw {t.n}   ·   tmux -L rt-trains-rt-accept-linux-0737 attach -t train-{t.n}</Text>
      </Box>
    )
  })
}
