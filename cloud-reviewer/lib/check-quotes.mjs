// A finding is kept only when its quote is really in the file it cites: a checked citation, never a confirmed defect.
// A critical claim in a shape the gate cannot check fails the run, never passes it.
import fs from 'node:fs';
import path from 'node:path';

export const WINDOW = 15;
export const MIN_QUOTE_CHARS = 8;

// gemini-settings.json's allowlist. No read_many_files: its globs cannot say which files it read.
export const ALLOWED_TOOLS = ['read_file', 'grep_search', 'search_file_content', 'glob', 'list_directory', 'update_topic'];

// On a line of its own: a refusal that only mentions the words is not one.
export const NO_FINDINGS = /^\s*[*_`]*NO FINDINGS[.!]?[*_`]*\s*$/im;

const strip = (line) => line.trim();
const HEADING = /^\s*(?:#{2,4}\s*)?(?:\d+[.)]\s*)?\*{0,2}\[(P[0-3])\]\*{0,2}\s*(.+)/i;
const SECTION = /^##\s/;
// Closes only on the same character, at least as long, with nothing after it.
const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;
const closes = (f, open) => f && f[1][0] === open[0] && f[1].length >= open.length && !f[2].trim();

const TAGS = String.raw`(?:(?:\[p[0-3]\]|or|and|nor|\/|,)\s*)*$`;
// "no [P1]", "not a [P1]", "didn't find a [P1]": a verb of finding only ("money.js doesn't validate [P1]" is a claim).
const DIRECT = new RegExp(String.raw`(?:\b(?:no|nor|neither|without|never|not(?:\s+(?:a|an|any|one))?)|n['’]t\s+(?:find|see|spot|identify|consider|count|rate|have|contain|reach|meet|rise\s+to)(?:\s+(?:a|an|any))?)\s+(?:a\s+|an\s+|any\s+)?${TAGS}`, 'i');
// "no defect meets the [P1] bar", "nothing here is a [P1]": the words between name what is judged (JUDGED), never a
// claim (POINTS: "no doubt this is a [P1]" asserts one).
const MEASURED = new RegExp(String.raw`\b(?:no|none|nothing|neither)\b((?:\s+[\w'’-]+){0,3}?)\s+(?:that\s+|which\s+)?(?:meets?|reach(?:es)?|rises?\s+to|qualif(?:y|ies)\s+as|counts?\s+as|is|are|was|were)\s+(?:the\s+|a\s+|an\s+)?${TAGS}`, 'i');
const JUDGED = /^\s*$|\b(?:defects?|findings?|issues?|problems?|bugs?|changes?|risks?|regressions?|items?|of|here|else|diff|code|files?)\b/i;
const POINTS = /\b(?:this|that|it|these|those|they|here's|it's|that's|doubt|question|way|wonder|surprise|matter|denying)\b/i;

// Failing a review wrongly is cheaper than passing a critical claim: anything but a denial shape is a claim.
export function claimsCritical(line) {
  const text = String(line ?? '');
  for (const m of text.matchAll(/\[p[01]\]/gi)) {
    const before = text.slice(0, m.index);
    const measured = before.match(MEASURED);
    const denied = DIRECT.test(before) || (measured && JUDGED.test(measured[1]) && !POINTS.test(measured[1]));
    if (!denied) return true;
  }
  return false;
}

function scan(answer) {
  const lines = answer.split('\n');
  const blocks = [];
  const strayCritical = [];
  let fence = null;
  let current = null;
  let inSideSection = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const f = line.match(FENCE);
    if (fence) {
      if (closes(f, fence)) fence = null;
      if (current) current.lines.push(line);
      continue;
    }
    if (f) fence = f[1];
    const head = !f && line.match(HEADING);
    if (head) {
      current = { severity: head[1].toUpperCase(), title: head[2].replace(/\*+$/, '').trim(), lines: [line] };
      blocks.push(current);
      inSideSection = false;
      continue;
    }
    if (!f && SECTION.test(line)) {
      current = null;
      inSideSection = /^##\s+(Disputed design|Needs a test|Known issues)/i.test(line);
      continue;
    }
    // Inside a finding, only a tag that STARTS the line is one; outside, every tag but a denied one is a stray claim.
    if (!f && !inSideSection && /\[p[01]\]/i.test(line) && (current ? /^\s*(?:[-*+]\s+|\d+[.)]\s+)?(?:#{1,6}\s*)?\*{0,2}\s*\[p[01]\]/i.test(line) : claimsCritical(line))) strayCritical.push(i + 1);
    if (current) current.lines.push(line);
  }
  return { blocks, strayCritical };
}

function quoteOf(lines) {
  for (let i = 0; i < lines.length; i++) {
    const label = lines[i].match(/\*{0,2}Quote:?\*{0,2}:?[ \t]*(.*)$/);
    if (!label) continue;
    let j = i;
    let open = label[1].match(FENCE);
    if (!open && !label[1].trim()) {
      do j++;
      while (j < lines.length && !lines[j].trim());
      open = (lines[j] ?? '').match(FENCE);
    }
    if (!open) continue;
    const body = [];
    for (let k = j + 1; k < lines.length; k++) {
      if (closes(lines[k].match(FENCE), open[1])) return body;
      body.push(lines[k]);
    }
    return null;
  }
  return null;
}

export function parseFindings(answer) {
  return scan(answer).blocks.map((b) => {
    const text = b.lines.join('\n');
    // The colon after "File" is required: a title "Crash when it loads File streams.js" must not stand in for it.
    const file = text.match(/^\s*\*{0,2}File\*{0,2}:\*{0,2}\s*`?([^\s`*:]+?)(?::(\d+))?(?::\d+)?(?:[-–]\d+)?`?\*{0,2}\s*$/m);
    const quote = quoteOf(b.lines);
    return {
      severity: b.severity,
      title: b.title,
      path: file ? file[1] : null,
      line: file && file[2] ? Number(file[2]) : null,
      quote: quote ? quote.map(strip).filter(Boolean) : [],
      raw: quote ? dedent(quote) : [],
      text: text.trim(),
    };
  });
}

export const strayCriticalTags = (answer) => scan(answer).strayCritical.length;

export function strayCriticalClaims(answer) {
  const lines = answer.split('\n');
  return scan(answer).strayCritical.map((n) => {
    const text = lines.slice(n - 1, n + 6).join('\n');
    const at = Math.max(0, text.search(/\[p[01]\]/i) - 80);
    return text.slice(at, at + 600).trim();
  });
}

export function locate(quote, lines) {
  const starts = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] !== quote[0]) continue;
    let j = i;
    let q = 1;
    while (q < quote.length) {
      j++;
      while (j < lines.length && lines[j] === '') j++;
      if (j >= lines.length || lines[j] !== quote[q]) break;
      q++;
    }
    if (q === quote.length) starts.push(i + 1);
  }
  return starts;
}

export function relativeTo(root, cited) {
  const roots = [path.resolve(root)];
  try {
    roots.push(fs.realpathSync(root));
  } catch {
  }
  const inside = roots.map((r) => r + path.sep).find((r) => cited.startsWith(r));
  return path.posix.normalize((inside ? cited.slice(inside.length) : cited).replace(/^\.\//, ''));
}

// Judges nothing on disk: a tracked path readInside refuses is an unreadable citation, never "not found".
export function resolvePath(root, cited, allFiles) {
  const tracked = new Set(allFiles);
  const clean = relativeTo(root, cited);
  if (tracked.has(clean)) return { path: clean, repaired: false };
  const tail = clean.split('/').slice(-2).join('/');
  const byTail = allFiles.filter((f) => f.endsWith('/' + tail) || f === tail);
  if (byTail.length === 1) return { path: byTail[0], repaired: true };
  const base = path.basename(clean);
  const byBase = allFiles.filter((f) => path.basename(f) === base);
  if (byBase.length === 1) return { path: byBase[0], repaired: true };
  return null;
}

// A regular file, no link, its real path inside the checkout: a committed link to a secret is never read.
export function readInside(root, rel) {
  const refuse = (code) => Object.assign(new Error(`${rel}: ${code}`), { code });
  const abs = path.join(root, rel);
  const st = fs.lstatSync(abs);
  if (st.isSymbolicLink()) throw refuse('ESYMLINK');
  if (!st.isFile()) throw refuse('ENOTREG');
  let realRoot;
  try {
    realRoot = fs.realpathSync.native(root);
  } catch {
    realRoot = path.resolve(root);
  }
  const real = fs.realpathSync.native(abs);
  if (!real.startsWith(realRoot + path.sep)) throw refuse('EOUTSIDE');
  return fs.readFileSync(real, 'utf8');
}

const substance = (quote) => quote.join('').replace(/[^\p{L}\p{N}]/gu, '').length;

function dedent(lines) {
  const kept = lines.filter((l) => l.trim()).map((l) => l.replace(/\s+$/, ''));
  const indent = Math.min(...kept.map((l) => l.match(/^[ \t]*/)[0].length));
  return kept.map((l) => l.slice(indent));
}

// Markers in the diff's own column first: code that itself starts with "-" or "+" is not a marker.
function readings(finding) {
  const out = [diffVersions(finding.raw ?? [], { raw: true }), diffVersions(finding.quote)];
  return JSON.stringify(out[0]) === JSON.stringify(out[1]) ? [out[1]] : out;
}

export function diffVersions(quote, { raw = false } = {}) {
  const lines = quote.map((q) => (/^[+-]/.test(q) ? { mark: q[0], text: q.slice(1).trim() } : { mark: null, text: raw ? q.trim() : q }));
  const marked = lines.some((l) => l.mark);
  if (!marked) return { marked, after: null, before: null, unmarked: null };
  return {
    marked,
    removes: lines.some((l) => l.mark === '-'),
    after: lines.filter((l) => l.mark !== '-').map((l) => l.text).filter(Boolean),
    before: lines.filter((l) => l.mark !== '+').map((l) => l.text).filter(Boolean),
    unmarked: lines.map((l) => l.text).filter(Boolean),
  };
}

export function checkReport(answer, { root, fileReads, allFiles = [], forbiddenTools = [], baseFiles = [], readBase = null, renames = {} }) {
  const kept = [];
  const copies = new Map();
  const dropped = [];
  const findings = parseFindings(answer);
  let uncheckableCritical = 0;
  for (const finding of findings) {
    const record = { severity: finding.severity, title: finding.title, cited: finding.path ? `${finding.path}${finding.line ? ':' + finding.line : ''}` : null };
    const critical = finding.severity === 'P0' || finding.severity === 'P1';
    if (!finding.path || !finding.quote.length) {
      if (critical) uncheckableCritical++;
      dropped.push({ ...record, verdict: !finding.path ? 'dropped: no file named' : 'dropped: no quote' });
      continue;
    }
    if (substance(finding.quote) < MIN_QUOTE_CHARS) {
      if (critical) uncheckableCritical++;
      dropped.push({ ...record, verdict: 'dropped: quote too generic to prove anything' });
      continue;
    }
    // A critical claim about a deleted file must not vanish: it is checked against the base version.
    const cited = relativeTo(root, finding.path);
    const now = new Set(allFiles);
    const deleted = !now.has(cited) && baseFiles.some((f) => !now.has(f) && (f === cited || f.endsWith('/' + cited)));
    const dropDeleted = () => {
      if (critical) uncheckableCritical++;
      dropped.push({ ...record, verdict: 'dropped: cites a file the change deleted' });
    };
    const versions = readings(finding);
    const baseOf = (file) => (readBase ? readBase(Object.hasOwn(renames, file) ? renames[file] : file) : null);
    const inBase = (file) => {
      const text = baseOf(file);
      if (text == null) return [];
      const baseLines = text.split('\n').map(strip);
      let s = locate(finding.quote, baseLines);
      for (const v of versions) {
        if (!s.length && v.marked) s = locate(v.before, baseLines);
        if (!s.length && v.marked) s = locate(v.unmarked, baseLines);
      }
      return s;
    };
    const keepFromBase = (file, starts, why) => {
      const closest = finding.line ? starts.reduce((x, y) => (Math.abs(y - finding.line) < Math.abs(x - finding.line) ? y : x)) : starts[0];
      const at = Object.hasOwn(renames, file) ? renames[file] : file;
      kept.push({ ...record, where: `${at}:${closest}`, verdict: `kept: ${why} (base version, line ${closest})`, text: finding.text });
    };
    const deletedFile = deleted ? baseFiles.find((f) => !now.has(f) && (f === cited || f.endsWith('/' + cited))) : null;
    const resolved = resolvePath(root, finding.path, allFiles);
    if (!resolved) {
      if (deleted) {
        const s = inBase(deletedFile);
        if (s.length) keepFromBase(deletedFile, s, 'the quote is from the file this change deleted');
        else dropDeleted();
      } else dropped.push({ ...record, verdict: 'dropped: file not found' });
      continue;
    }
    let lines;
    try {
      lines = readInside(root, resolved.path).split('\n').map(strip);
    } catch (error) {
      if (critical) uncheckableCritical++;
      dropped.push({ ...record, verdict: `dropped: file unreadable (${error.code ?? 'error'})` });
      continue;
    }
    let starts = locate(finding.quote, lines);
    // A removing quote is anchored by its after-version only when its removed lines are in the base: context alone
    // would carry an invented removed line through.
    const removedReal = (v) => {
      if (!v.removes) return true;
      const text = baseOf(resolved.path);
      return text == null || locate(v.before, text.split('\n').map(strip)).length > 0;
    };
    for (const v of versions) {
      if (!starts.length && v.marked && v.after.length && removedReal(v)) starts = locate(v.after, lines);
      if (!starts.length && v.marked) starts = locate(v.unmarked, lines);
    }
    const removes = versions.some((v) => v.marked && v.removes);
    if (!starts.length && deleted) {
      const s = inBase(deletedFile);
      if (s.length) keepFromBase(deletedFile, s, 'the quote is from the file this change deleted');
      else dropDeleted();
      continue;
    }
    if (!starts.length && removes) {
      const s = inBase(resolved.path);
      if (s.length) {
        keepFromBase(resolved.path, s, 'the quote is code this change removed');
        continue;
      }
      // No base version is no proof the quote was invented.
      if (baseOf(resolved.path) == null) {
        if (critical) uncheckableCritical++;
        dropped.push({ ...record, verdict: 'dropped: quotes removed code, and the base has no version of this file to check it against' });
        continue;
      }
    }
    if (!starts.length) {
      const missing = finding.quote.find((q) => !lines.includes(q));
      dropped.push({ ...record, verdict: `dropped: quote not in file (${JSON.stringify((missing ?? finding.quote[0]).slice(0, 70))})` });
      continue;
    }
    const closest = finding.line ? starts.reduce((a, b) => (Math.abs(b - finding.line) < Math.abs(a - finding.line) ? b : a)) : starts[0];
    const where = `${resolved.path}:${closest}`;
    // A repeat is the SAME title within the window: looser rules folded a different critical claim into another.
    const notes = [];
    if (resolved.repaired) notes.push(`path repaired from ${finding.path}`);
    if (!finding.line) notes.push('line repaired (none given)');
    else if (Math.abs(closest - finding.line) > WINDOW) notes.push(`line repaired from ${finding.line}`);
    const entry = { ...record, where, verdict: notes.length ? `kept: ${notes.join('; ')}` : 'kept', text: finding.text };
    const twin = kept.find((k) => k.title === finding.title && (copies.get(k) ?? []).some((c) => c.file === resolved.path && Math.abs(c.line - closest) <= WINDOW));
    if (twin) {
      copies.get(twin).push({ file: resolved.path, line: closest });
      if (finding.severity < twin.severity) Object.assign(twin, entry);
      continue;
    }
    kept.push(entry);
    copies.set(entry, [{ file: resolved.path, line: closest }]);
  }
  const critical = kept.filter((k) => k.severity === 'P0' || k.severity === 'P1').length;
  const stray = strayCriticalClaims(answer);
  const unparsed = stray.length;
  let gate;
  if (forbiddenTools.length) gate = `FAIL (used a tool outside the read allowlist: ${forbiddenTools.join(', ')})`;
  else if (!fileReads) gate = 'FAIL (reviewed without reading any file)';
  else if (unparsed > 0) gate = `FAIL (${unparsed} critical tag${unparsed > 1 ? 's' : ''} outside a finding in the required format)`;
  else if (uncheckableCritical) gate = `FAIL (${uncheckableCritical} critical finding${uncheckableCritical > 1 ? 's' : ''} without a checkable File: and Quote:)`;
  else if (critical) gate = `FAIL (${critical} critical finding${critical > 1 ? 's' : ''})`;
  // Nothing kept passes only when the report said so: a refusal or unchecked prose is not a review.
  else if (!kept.length && !findings.length && !NO_FINDINGS.test(answer) && !/^##\s+(Disputed design|Needs a test|Known issues)/im.test(answer)) gate = 'FAIL (no findings and no "NO FINDINGS": not a review)';
  else gate = kept.length ? 'PASS' : 'PASS (no findings)';
  return { gate, fileReads, kept, dropped, stray };
}

// Over every changed SOURCE file the filter kept, inlined or only named; skipped, binary and deleted files are out.
export function changedReads(diff, allFiles, opened) {
  const { included = [], omitted = [] } = Array.isArray(diff) ? { included: diff } : diff;
  const now = new Set(allFiles);
  const readable = [...new Set([...included, ...omitted])].filter((f) => now.has(f));
  const seen = new Set(opened);
  return { readable, read: readable.filter((f) => seen.has(f)) };
}
