'use strict';
/**
 * Time-at-computer tracking. One 1440-char string per day, one char per minute:
 *   'w' working (mouse/keyboard active)  'b' break (idle ≥ threshold, screen locked, asleep)
 *   'o' tracking switched off            '.' no data
 * Kept in a local file (works while the vault is locked) and copied into the encrypted
 * vault per computer, so days from several computers add up.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DAY = 1440;
const KEEP_DAYS = 120;

const dateKey = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

class Activity {
  constructor(file) {
    this.file = file;
    this.dirty = false;
    try { this.s = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { this.s = {}; }
    if (!this.s.machine) { this.s.machine = crypto.randomUUID(); this.dirty = true; }
    if (!this.s.days || typeof this.s.days !== 'object') this.s.days = {};
    this.prune();
  }

  get machine() { return this.s.machine; }

  day(key) {
    let d = this.s.days[key];
    if (!d) d = this.s.days[key] = { line: '.'.repeat(DAY), water: 0, notified: [], updatedAt: 0 };
    if (!Array.isArray(d.notified)) d.notified = [];
    return d;
  }

  touch(d) { d.updatedAt = Date.now(); this.dirty = true; }

  mark(key, from, to, ch, onlyOver) {
    const d = this.day(key);
    const a = d.line.split('');
    for (let i = Math.max(0, from); i < Math.min(DAY, to); i++) {
      if (!onlyOver || onlyOver.includes(a[i])) a[i] = ch;
    }
    const line = a.join('');
    if (line !== d.line) { d.line = line; this.touch(d); }
  }

  /** called about once a minute */
  sample({ enabled, idleSec, locked, breakMin, place, now = new Date() }) {
    const key = dateKey(now);
    const m = now.getHours() * 60 + now.getMinutes();
    if (place) this.setPlace(key, place);
    if (!enabled) { this.mark(key, m, m + 1, 'o'); return; }
    if (locked) { this.mark(key, m, m + 1, 'b'); return; }
    if (idleSec >= breakMin * 60) {
      // the quiet minutes before the threshold were recorded as work — re-label them as break
      const back = Math.min(m, Math.floor(idleSec / 60));
      this.mark(key, m - back, m + 1, 'b', ['w', '.', 'b']);
      return;
    }
    this.mark(key, m, m + 1, 'w');
  }

  addWater(key, delta) {
    const d = this.day(key);
    d.water = Math.max(0, Math.min(30, (d.water || 0) + delta));
    this.touch(d);
    return d.water;
  }

  /** where this computer worked that day: 'office' (default) or 'home' */
  setPlace(key, place) {
    const d = this.day(key);
    if (d.place !== place) { d.place = place; this.touch(d); }
  }

  /** this computer was switched to office / home: today, and every day recorded before places existed, follow it */
  switchPlace(place, today = dateKey()) {
    for (const [k, d] of Object.entries(this.s.days)) {
      if (k === today || !d.place) { d.place = place; this.touch(d); }
    }
    this.setPlace(today, place);
  }

  wasNotified(key, id) { return this.day(key).notified.includes(id); }

  setNotified(key, id) {
    const d = this.day(key);
    if (!d.notified.includes(id)) { d.notified.push(id); this.dirty = true; }
  }

  clear() { this.s.days = {}; this.dirty = true; }

  prune() {
    const keys = Object.keys(this.s.days).sort();
    for (const k of keys.slice(0, Math.max(0, keys.length - KEEP_DAYS))) { delete this.s.days[k]; this.dirty = true; }
  }

  save() {
    if (!this.dirty) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.s));
      this.dirty = false;
    } catch { /* try again next time */ }
  }

  /** records for the vault: [{id, date, machine, line, water, updatedAt}] */
  records(sinceDays = 14) {
    const cut = dateKey(new Date(Date.now() - sinceDays * 864e5));
    return Object.entries(this.s.days)
      .filter(([k]) => k >= cut)
      .map(([date, d]) => ({ id: `${date}|${this.s.machine}`, date, machine: this.s.machine, line: d.line, water: d.water || 0, place: d.place === 'home' ? 'home' : 'office', updatedAt: d.updatedAt || 0 }));
  }
}

/** combine the same day from several computers: work beats break beats off beats nothing */
const RANK = { '.': 0, o: 1, b: 2, m: 3, w: 4 };
/** 'w' worked at the computer, 'm' a meeting / setup away from it — both are work */
const isWork = (ch) => ch === 'w' || ch === 'm';
const firstWork = (line) => { for (let i = 0; i < line.length; i++) if (isWork(line[i])) return i; return -1; };
const lastWork = (line) => { for (let i = line.length - 1; i >= 0; i--) if (isWork(line[i])) return i; return -1; };
function combine(lines) {
  if (!lines.length) return '.'.repeat(DAY);
  const out = lines[0].split('');
  for (const l of lines.slice(1)) {
    for (let i = 0; i < DAY; i++) if ((RANK[l[i]] || 0) > (RANK[out[i]] || 0)) out[i] = l[i];
  }
  return out.join('');
}

function stats(line, breakMin) {
  const first = firstWork(line);
  if (first < 0) return { active: 0, breaks: 0, breakMinutes: 0, arrival: null, leave: null, longest: 0, longestAt: null };
  const last = lastWork(line);
  let active = 0;
  let breaks = 0;
  let bmin = 0;
  let longest = 0;
  let longestAt = null;
  let i = first;
  while (i <= last) {
    if (isWork(line[i])) { active++; i++; continue; }
    let j = i;
    while (j <= last && !isWork(line[j])) j++;
    const run = line.slice(i, j);
    const len = j - i;
    if (/^o+$/.test(run)) { /* tracking was off — not counted */ } else if (len >= breakMin) {
      breaks++;
      bmin += len;
      if (len > longest) { longest = len; longestAt = i; }
    } else {
      active += len; // a short pause inside work
    }
    i = j;
  }
  return { active, breaks, breakMinutes: bmin, arrival: first, leave: last + 1, longest, longestAt };
}

/** longest stretch of work where no pause reached the break threshold: {len, start, end} in minutes */
function focusStreak(line, breakMin) {
  let best = { len: 0, start: null, end: null };
  let start = -1;
  let lastW = -1;
  for (let i = 0; i < line.length; i++) {
    if (line[i] !== 'w') continue;
    if (start < 0 || i - lastW - 1 >= breakMin) start = i;
    lastW = i;
    const len = i + 1 - start;
    if (len > best.len) best = { len, start, end: i + 1 };
  }
  return best;
}

/**
 * The workday as she counts it: from arrival to leaving, breaks included, with optional manual fixes.
 * fix = {type:'work'|'vac'|'sick', arrive:'HH:MM'|'', leave:'HH:MM'|'', breaks:number|null}
 * Returns {total, arrival, leave, early, overtime, off, fixed, breakMinutes, breaks}
 */
function workday(line, breakMin, { ws, we, fix = null, nowMin = null } = {}) {
  const target = we - ws;
  if (fix && (fix.type === 'vac' || fix.type === 'sick')) {
    return { total: target, arrival: null, leave: null, early: 0, overtime: 0, off: fix.type, fixed: true, breakMinutes: 0, breaks: 0 };
  }
  const st = stats(line, breakMin);
  const hm = (s) => { if (!s) return null; const [h, m] = s.split(':').map(Number); return h * 60 + m; };
  let arrival = st.arrival;
  let leave = st.leave;
  if (nowMin != null && leave != null && leave > nowMin) leave = nowMin;
  const fa = fix ? hm(fix.arrive) : null;
  const fl = fix ? hm(fix.leave) : null;
  if (fa != null) arrival = fa;
  if (fl != null) leave = fl;
  if (arrival == null || leave == null || leave <= arrival) {
    return { total: 0, arrival, leave, early: 0, overtime: 0, off: null, fixed: !!fix, breakMinutes: st.breakMinutes, breaks: st.breaks };
  }
  // minutes where tracking was switched off are not counted
  let offMin = 0;
  if (fa == null && fl == null) for (let i = arrival; i < leave; i++) if (line[i] === 'o') offMin++;
  const total = leave - arrival - offMin;
  const breakMinutes = fix && typeof fix.breaks === 'number' ? fix.breaks : st.breakMinutes;
  // extra time = before the start time + after the end time
  const early = Math.max(0, Math.min(ws, leave) - arrival);
  const late = Math.max(0, leave - Math.max(we, arrival));
  return {
    total,
    arrival,
    leave,
    early,
    late,
    overtime: early + late,
    off: null,
    fixed: !!fix,
    breakMinutes,
    breaks: fix && typeof fix.breaks === 'number' ? null : st.breaks,
  };
}

/** how many separate stretches of work: a quiet gap of breakMin+ minutes starts a new one */
function sessions(line, breakMin) {
  let n = 0;
  let lastW = -1;
  for (let i = 0; i < line.length; i++) {
    if (!isWork(line[i])) continue;
    if (lastW < 0 || i - lastW - 1 >= breakMin) n++;
    lastW = i;
  }
  return n;
}

/**
 * The workday when the minutes come from computers set to office and/or home.
 * office: from arrival to leaving, breaks included (workday above).
 * home: only active time — mouse/keyboard minutes and the short pauses between them; no work hours, no overtime.
 * Both on the same day: the office day, plus home activity outside the office span.
 * A manual fix with arrival/leave times counts as an office day.
 * Returns workday()'s fields + place ('office' | 'home' | 'mixed') + homeMinutes.
 */
function workdayPlaces({ office, home }, breakMin, opts = {}) {
  // shift: the home line starts at that minute of the clock (a home day runs 05:00 → 05:00); nowMin is in the same frame
  const { fix = null, nowMin = null, shift = 0 } = opts;
  const clockOf = (i) => (i == null ? null : (i + shift) % DAY);
  const worked = (l) => !!l && (l.includes('w') || l.includes('m'));
  const manual = fix && (fix.type === 'vac' || fix.type === 'sick' || fix.arrive || fix.leave);
  if (!worked(home) || manual) {
    const line = worked(office) ? office : (office || home || '.'.repeat(DAY));
    const merged = worked(home) && worked(office) ? combine([office, home]) : line;
    return { ...workday(manual ? merged : line, breakMin, opts), place: 'office', homeMinutes: 0 };
  }
  if (!worked(office)) {
    // at home a long quiet stretch is not a break — the computer just wasn't being worked on
    const st = stats(home, breakMin);
    let leave = st.leave;
    if (nowMin != null && leave != null && leave > nowMin) leave = nowMin;
    return {
      total: st.active,
      arrival: clockOf(st.arrival), // clock minutes, for showing
      leave: clockOf(leave),
      early: 0,
      late: 0,
      overtime: 0,
      off: null,
      fixed: !!fix,
      breakMinutes: 0,
      breaks: null,
      sessions: sessions(home, breakMin),
      place: 'home',
      homeMinutes: st.active,
    };
  }
  const wd = workday(office, breakMin, opts);
  let rest = home;
  if (wd.arrival != null && wd.leave != null && wd.leave > wd.arrival) {
    rest = home.slice(0, wd.arrival) + '.'.repeat(wd.leave - wd.arrival) + home.slice(wd.leave);
  }
  const extra = stats(rest, breakMin).active;
  return { ...wd, total: wd.total + extra, place: 'mixed', homeMinutes: extra };
}

/**
 * Mark meetings / setups (time worked away from the computer) on a day line: quiet minutes inside them become 'm'.
 * meets = [{from, to}] in clock minutes; shift = the clock minute the line starts at (05:00 for a home day).
 * Returns { line, minutes } — minutes = how many quiet minutes turned into work.
 */
function withMeetings(line, meets, shift = 0) {
  if (!meets || !meets.length) return { line, minutes: 0 };
  const a = line.split('');
  let minutes = 0;
  for (const mt of meets) {
    for (let c = mt.from; c < mt.to; c++) {
      const i = ((c - shift) % DAY + DAY) % DAY;
      if (a[i] !== 'w' && a[i] !== 'm') { a[i] = 'm'; minutes++; }
    }
  }
  return { line: a.join(''), minutes };
}

module.exports = { Activity, combine, stats, focusStreak, sessions, workday, workdayPlaces, withMeetings, isWork, dateKey, DAY };
