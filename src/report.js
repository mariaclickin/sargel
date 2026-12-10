'use strict';
/**
 * Monthly hours report → sheets for xlsx.build().
 * Sheet 1: a row per day + a total row. Sheet 2: time per TIME BLOCK.
 * Pure (no Electron) so it can be tested.
 */
const MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const DOW = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];
const PLACE = { office: 'משרד', home: 'בית', mixed: 'משרד + בית' };
const OFF = { vac: '🏖 חופש', sick: '🩹 מחלה' };

const monthTitle = (month) => { const [y, m] = month.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; };
const clock = (m) => (m == null ? '' : `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
const dur = (v) => ({ t: 'dur', v });
const fmt = (m) => `${Math.floor(m / 60)}:${String(Math.round(m) % 60).padStart(2, '0')}`;

/** totals for the dialog and the last row */
function summarize(days, target) {
  const worked = days.filter((d) => d.off || d.total > 0);
  return {
    days: worked.length,
    office: worked.filter((d) => !d.off && d.place !== 'home').length,
    home: worked.filter((d) => !d.off && d.place === 'home').length,
    off: worked.filter((d) => d.off).length,
    total: days.reduce((a, d) => a + (d.total || 0), 0),
    meet: days.reduce((a, d) => a + (d.meet || 0), 0),
    breaks: days.reduce((a, d) => a + (d.breaks || 0), 0),
    overtime: days.reduce((a, d) => a + (d.overtime || 0), 0),
    target,
  };
}

/**
 * days = [{date:'YYYY-MM-DD', dow, place, fixed, off, arrival, leave, total, meet, breaks, overtime, focus, note}]
 * blocks = [{name, minutes, count}]
 */
function sheets({ month, who = '', days, blocks = [], target = 0 }) {
  const sum = summarize(days, target);
  const head = ['תאריך', 'יום', 'מקום', 'הגעה', 'יציאה', 'שעות עבודה', 'מתוכן פגישות', 'הפסקות', 'שעות נוספות', 'רצף ריכוז', 'הערה'];
  const rows = [
    [{ b: true, v: `דוח שעות · ${monthTitle(month)}${who ? ` · ${who}` : ''}` }],
    [],
    head.map((h) => ({ b: true, v: h })),
  ];
  for (const d of days) {
    const [, mm, dd] = d.date.split('-');
    const note = [d.off ? OFF[d.off] : '', d.fixed ? 'תוקן ידנית' : '', d.note || ''].filter(Boolean).join(' · ');
    rows.push([
      `${dd}.${mm}`,
      DOW[d.dow],
      d.off ? '' : `${PLACE[d.place] || ''}`,
      d.off ? '' : clock(d.arrival),
      d.off ? '' : clock(d.leave),
      dur(d.total || 0),
      d.meet ? dur(d.meet) : '',
      d.breaks != null && !d.off ? dur(d.breaks) : '',
      d.overtime ? dur(d.overtime) : '',
      d.focus ? dur(d.focus) : '',
      note,
    ]);
  }
  rows.push([]);
  rows.push([
    { b: true, v: 'סה״כ' },
    '',
    { b: true, v: `${sum.days} ימים · ${sum.office} משרד · ${sum.home} בית · ${sum.off} חופש/מחלה` },
    '', '',
    { b: true, v: dur(sum.total) },
    sum.meet ? { b: true, v: dur(sum.meet) } : '',
    { b: true, v: dur(sum.breaks) },
    { b: true, v: dur(sum.overtime) },
    '',
    target ? { b: true, v: `יעד החודש ${fmt(target)}` } : '',
  ]);

  const out = [{ name: `שעות ${monthTitle(month)}`, rows, widths: [9, 5, 12, 7, 7, 11, 12, 9, 11, 10, 28] }];
  if (blocks.length) {
    const b = [[{ b: true, v: `TIME BLOCKS · ${monthTitle(month)}` }], [], [{ b: true, v: 'בלוק' }, { b: true, v: 'זמן' }, { b: true, v: 'פעמים' }]];
    for (const x of blocks.slice().sort((p, q) => q.minutes - p.minutes)) b.push([x.name, dur(x.minutes), x.count]);
    b.push([], [{ b: true, v: 'סה״כ' }, { b: true, v: dur(blocks.reduce((a, x) => a + x.minutes, 0)) }, { b: true, v: blocks.reduce((a, x) => a + x.count, 0) }]);
    out.push({ name: 'TIME BLOCKS', rows: b, widths: [34, 10, 8] });
  }
  return out;
}

module.exports = { sheets, summarize, monthTitle, MONTHS };
