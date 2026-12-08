import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

type Row = { line: string, blink: string | null, holds: boolean, variant: string }

const RIDING: Row = { line: 'RT 🚅 #1656 ▰▱▱▱▱▱ 1/16', blink: 'RT 🚅 #1656 ▰▰▱▱▱▱ 1/16', holds: false, variant: 'short name' }
const ARRIVED: Row = { line: 'ACME 🚅 #2505 ▰▰▰▰▰▰ 🔨 1', blink: null, holds: false, variant: 'short phrase' }
const WAITS: Row = { line: 'RD 🛒 #22 ⏥▱▱▱▱▱ 👉 your go', blink: null, holds: true, variant: 'short phrase' }
const RED: Row = { line: '🚅 #22 ⏥▱▱▱▱▱ ⛔ #31 blocks', blink: null, holds: false, variant: 'short phrase' }
const IDLE: Row = { line: 'RT 🚅 idle · last #16 v0.1.3', blink: null, holds: false, variant: 'full' }

async function start($: Engine, on: On, rows: Row[]) {
  const clock = mock.clock(on)
  const shown: (string | undefined)[] = []
  const runs: string[][] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.status', (_, e) => {
    shown.push(e.text)
    return { value: undefined }
  })
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    return { value: { exitCode: 0, stdout: `${JSON.stringify(rows)}\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  await $.session.start({ cwd: '/work/shop', surface: 'desktop', isInteractive: true })
  await clock.settle()
  return { clock, shown, runs }
}

// protects: #1644 the line turns between deployments every five seconds from one read, blinking the riding cell each second
test('#1644 the status line turns between deployments without a process per turn', async ($, on) => {
  const { clock, shown, runs } = await start($, on, [RIDING, ARRIVED])
  expect(shown).toEqual([RIDING.line])
  await clock.advance(1_000)
  expect(shown.at(-1)).toBe(RIDING.blink)
  await clock.advance(4_000)
  expect(shown.at(-1)).toBe(ARRIVED.line)
  await clock.advance(5_000)
  expect(shown.at(-1)).toBe(RIDING.line)
  expect(runs.filter((argv) => argv.includes('--json') && argv.some((a) => a.endsWith('trains-line.mjs'))).length).toBe(1)
})

// protects: #1645 no train rides and auto says nothing: the empty read clears the line
test('#1645 an empty read clears the status line', async ($, on) => {
  const { clock, shown } = await start($, on, [])
  await clock.advance(10_000)
  expect(shown).toEqual([undefined])
})

// protects: #1645 a ready train's red and the idle line of always turn like any other row, neither blinking nor holding
test('#1645 a red ready train and the idle line turn without blinking', async ($, on) => {
  const { clock, shown } = await start($, on, [RED, IDLE])
  await clock.advance(4_000)
  expect(shown).toEqual([RED.line])
  await clock.advance(1_000)
  expect(shown).toEqual([RED.line, IDLE.line])
})

// protects: #1644 a deployment that waits for the person holds the line and stops the turning
test('#1644 a deployment that waits for its go holds the line', async ($, on) => {
  const { clock, shown } = await start($, on, [RIDING, WAITS, ARRIVED])
  await clock.advance(20_000)
  expect(shown).toEqual([WAITS.line])
})
