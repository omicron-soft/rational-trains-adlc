import fs from 'node:fs';
import path from 'node:path';
import { stateDir } from '../lib/files.mjs';

/** Every heartbeat writer and reader takes it from here; DISPATCH_STATE_DIR never moves it. */
export { stateDir };
export const heartbeatFile = (train, dir = stateDir()) => path.join(dir, `heartbeat-${Number(train)}.json`);
export const lanesFile = (train, dir = stateDir()) => path.join(dir, `lanes-${Number(train)}.json`);

/** A stale beat is shown, never dropped: the conductor may be what stopped. */
export const BEAT_STALE_MIN = 25;

/** Null when missing or unreadable. */
export function readBeat(train, { dir = undefined } = {}) {
  try {
    const beat = JSON.parse(fs.readFileSync(heartbeatFile(train, dir ?? stateDir()), 'utf8'));
    return beat && typeof beat === 'object' ? beat : null;
  } catch {
    return null;
  }
}

export function beatAge(beat, now = new Date()) {
  const at = Date.parse(beat?.at ?? '');
  const t = now instanceof Date ? now.getTime() : Date.parse(now);
  return Number.isFinite(at) && Number.isFinite(t) ? Math.max(0, Math.floor((t - at) / 60_000)) : null;
}

export const beatFresh = (beat, now = new Date()) => {
  const age = beatAge(beat, now);
  return age != null && age <= BEAT_STALE_MIN;
};

export function beatCars(beat) {
  if (!Number.isFinite(Date.parse(beat?.at ?? ''))) return new Map();
  return new Map((Array.isArray(beat?.inProgress) ? beat.inProgress : []).filter((p) => Number(p?.car) > 0).map((p) => [Number(p.car), p]));
}

export function beatLoad(beat) {
  const l = beat?.load;
  const l1 = Number(l?.l1);
  const cores = Number(l?.cores);
  if (!Number.isFinite(l1) || !(cores > 0)) return null;
  const lanes = Number(l.lanes) > 0 ? Number(l.lanes) : 1;
  const workers = Number(l.workers) > 0 ? `, ${Number(l.workers)} test workers` : '';
  return `load ${l1.toFixed(2)}/${cores}, ${lanes} lane${lanes === 1 ? '' : 's'}${workers}`;
}

export function parseOrder(text) {
  const parts = String(text ?? '')
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((p) => p.replace(/^#/, ''));
  if (!parts.length || !parts.every((p) => /^\d+$/.test(p))) return null;
  const order = parts.map(Number);
  return new Set(order).size === order.length ? order : null;
}

/** @param {{ lane: string | null, car: number | null }} f */
export const laneWhere = (f) => `${f.lane === 'conductor' ? 'the conductor' : f.lane ? `lane ${f.lane}` : 'a lane'}${f.car ? ` (#${f.car})` : ''}`;

/** A lane-watch flag in one line (#1585): never a command. @param {{ lane: string | null, car: number | null, kind: string, pid: number | null, minutes: number, why: string, route: string }} f */
export const flagText = (f) => `${laneWhere(f)}: ${f.kind}${f.pid ? `, pid ${f.pid}` : ''}, ${f.minutes} min: ${f.why}; ${f.route}`;

export const runOrder = (beat) => (Array.isArray(beat?.order) ? beat.order.map(Number).filter((n) => Number.isInteger(n) && n > 0) : []);

const said = (v) => (v == null || String(v).trim() === '' ? null : String(v));
const figure = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** A beat file as the status snapshot carries it (#835); null for none. */
export function heartbeatOf(beat) {
  if (!beat || typeof beat !== 'object' || !Number.isFinite(Date.parse(beat.at ?? ''))) return null;
  const l = beat.load;
  return {
    at: String(beat.at),
    line: said(beat.line),
    account: said(beat.account),
    load: l && typeof l === 'object' ? { l1: figure(l.l1), cores: figure(l.cores), lanes: figure(l.lanes), workers: figure(l.workers) } : null,
    order: runOrder(beat),
    in_progress: [...beatCars(beat).values()].map((p) => ({ car: Number(p.car), lane: said(p.lane), status: said(p.status), since: said(p.since) })),
  };
}

/** The snapshot's heartbeat as the beat file's readers take it. */
export const beatOf = (h) => (h ? { at: h.at, line: h.line, ...(h.account ? { account: h.account } : {}), ...(h.load ? { load: h.load } : {}), order: h.order ?? [], inProgress: (h.in_progress ?? []).map((p) => ({ car: p.car, lane: p.lane, status: p.status, ...(p.since ? { since: p.since } : {}) })) } : null);
