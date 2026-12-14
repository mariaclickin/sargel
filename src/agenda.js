'use strict';
/**
 * "סדר יום" — the day's tasks (purple sidebar, first tab).
 * Pure helpers: turning pasted CRM text or a screenshot's lines into task titles, and moving
 * unfinished tasks to the next day. Kept apart from main.js so they can be tested.
 */

const PRIORITIES = new Set(['', 'r', 'y']); // '' regular · r urgent (red) · y important (yellow)
const RANK = { r: 0, y: 1, '': 2 };
const MAX_TITLE = 200;

/** a line that is not a task title: CRM card details, day names, bare numbers */
const NOISE = [
  /^נוצר/, /נוצר\s*\d/, /^\d+[\s/.\-:]*\d*$/, /^יום\s+(ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת)$/,
  /^(ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת)$/, /^\d{1,2}[/.]\d{1,2}([/.]\d{2,4})?$/, /^מנהל/, /מחלקה\s+אורגני/, /^מפריד$/,
];

/** tidy one title: bullets / stray marks at the start, spaces */
function tidy(s) {
  return String(s || '')
    .replace(/[\u200e\u200f\u202a-\u202e]/g, '')
    .replace(/^[\s•·*\-–—○◯☐☑✓✔>|,.:;'"`]+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s*[.,…]{2,}$/, '...') // a cut title: "לא..," → "לא..."
    .slice(0, MAX_TITLE);
}

const key = (s) => tidy(s).replace(/(\.{2,}|…)$/, '').trim().toLowerCase();

function uniq(list) {
  const seen = new Set();
  return list.filter((t) => { const k = key(t); if (!k || seen.has(k)) return false; seen.add(k); return true; });
}

/**
 * Pasted text → titles. A CRM column copies as cards: title, "נוצר 13/12 • name", client, manager —
 * when that "נוצר" line is there the title is the line just above it; otherwise every line is a task.
 */
function parseText(text) {
  const lines = String(text || '').split(/\r?\n/).map(tidy).filter(Boolean);
  const created = lines.map((l, i) => (/^נוצר\b|^נוצר\s/.test(l) ? i : -1)).filter((i) => i > 0);
  if (created.length) return uniq(created.map((i) => lines[i - 1]).filter((l) => !NOISE.some((r) => r.test(l))));
  return uniq(lines.filter((l) => l.length > 1 && !NOISE.some((r) => r.test(l))));
}

/**
 * A screenshot's lines (from the text reader) → titles. The reader also returns the small grey details
 * of each card, usually garbled — those come back with low confidence or letters glued to digits.
 */
function parseOcr(lines) {
  const out = [];
  for (const l of lines || []) {
    const conf = Number(l && l.confidence) || 0;
    // the reader often turns a round checkbox / icon at the start into a letter: "ס ", "ס0 ", "5 "
    const text = tidy(String(l && l.text || '').replace(/^\s*(?:[ס0-9]{1,2}|[-–])\s+(?=\S)/, ''));
    if (conf < 70 || text.length < 4) continue;
    if (!/[א-ת]{2,}/.test(text)) continue; // no Hebrew word at all
    if (/[א-ת]\d|\d[א-ת]/.test(text)) continue; // letters glued to digits: a garbled detail line
    if (/[[\]\\{}₪]/.test(text)) continue;
    if (/נצר|נוצר/.test(text)) continue;
    if (NOISE.some((r) => r.test(text))) continue;
    out.push(text);
  }
  return uniq(out);
}

/** the day's list in order: red, then yellow, then regular — inside each, the order you set */
function sortTasks(tasks) {
  return tasks.slice().sort((a, b) => (RANK[a.p || ''] - RANK[b.p || '']) || ((a.order || 0) - (b.order || 0)) || ((a.createdAt || 0) - (b.createdAt || 0)));
}

/** unfinished tasks from earlier days move to `today` (keeping colour, order and sub-tasks). Returns how many moved. */
function carry(tasks, today, now = Date.now()) {
  let moved = 0;
  for (const t of tasks) {
    if (t.deleted || t.done || !t.date || t.date >= today) continue;
    if (!t.since) t.since = t.date;
    t.date = today;
    t.updatedAt = now;
    moved++;
  }
  return moved;
}

/** whole days between two YYYY-MM-DD keys */
function daysBetween(a, b) {
  const d = (k) => { const [y, m, dd] = k.split('-').map(Number); return Date.UTC(y, m - 1, dd); };
  return Math.round((d(b) - d(a)) / 864e5);
}

module.exports = { PRIORITIES, RANK, MAX_TITLE, tidy, parseText, parseOcr, sortTasks, carry, daysBetween, key };
