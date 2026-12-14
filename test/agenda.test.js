'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseText, parseOcr, sortTasks, carry, daysBetween, tidy } = require('../src/agenda');

test('pasted CRM column: only the card titles, without "נוצר", clients and managers', () => {
  const text = [
    'יום שני', '14/12',
    'להעלות עמודים לאתר', 'נוצר 13/12 • אילור', 'חגי שחם', 'מנהל מחלקה אורגנית',
    'ספייס קאר | דוח רי...', 'נוצר 10/12 • אילור', 'ספייס קאר', 'מנהל מחלקה אורגנית',
    'לעשות חקר מחודש', 'נוצר 10/12', 'מכללת פז', 'מריה אורגוני',
  ].join('\n');
  assert.deepStrictEqual(parseText(text), ['להעלות עמודים לאתר', 'ספייס קאר | דוח רי...', 'לעשות חקר מחודש']);
});

test('pasted plain list: every line is a task, bullets and repeats dropped', () => {
  assert.deepStrictEqual(parseText('• משימה אחת\n- משימה שתיים\n\nמשימה אחת\n12'), ['משימה אחת', 'משימה שתיים']);
});

test('screenshot lines: titles kept, garbled card details dropped', () => {
  const lines = [
    [91, 'יום שני'], [74, '12'], [90, 'להעלות עמודים לאתר'], [89, 'ס בב ה ה נגד1ופויאימד'],
    [27, 'לנהל הלחה אורזנ תת'], [69, 'כס. וצרי סו + * דור'], [78, 'ס מאמרים ממתינים לא..,'],
    [63, 'ס0 נוצר :ו + אייל'], [88, 'מנהל תפשול'], [75, '5 נגדעו[יתדתארט'], [84, '- תקיפה - לחזק עוד 4...'],
    [76, 'ס בבש נצרעו יולה'], [92, 'לשלוח ליגאל 4-5 מונ...'],
  ].map(([confidence, text]) => ({ confidence, text }));
  assert.deepStrictEqual(parseOcr(lines), ['להעלות עמודים לאתר', 'מאמרים ממתינים לא...', 'תקיפה - לחזק עוד 4...', 'לשלוח ליגאל 4-5 מונ...']);
});

test('order: red on top, then yellow, then regular — your order inside each', () => {
  const t = [
    { id: 'a', p: '', order: 0 }, { id: 'b', p: 'y', order: 5 }, { id: 'c', p: 'r', order: 9 },
    { id: 'd', p: 'y', order: 1 }, { id: 'e', p: 'r', order: 2 },
  ];
  assert.deepStrictEqual(sortTasks(t).map((x) => x.id), ['e', 'c', 'd', 'b', 'a']);
});

test('a new day: unfinished tasks move over with colour and sub-tasks, done ones stay', () => {
  const tasks = [
    { id: 'open', date: '2026-12-13', p: 'r', done: false, subs: [{ id: 's', title: 'x', done: false }] },
    { id: 'done', date: '2026-12-13', done: true },
    { id: 'older', date: '2026-12-11', since: '2026-12-10', done: false },
    { id: 'gone', date: '2026-12-12', deleted: true },
    { id: 'today', date: '2026-12-14', done: false },
  ];
  assert.strictEqual(carry(tasks, '2026-12-14', 1), 2);
  const by = Object.fromEntries(tasks.map((t) => [t.id, t]));
  assert.strictEqual(by.open.date, '2026-12-14');
  assert.strictEqual(by.open.since, '2026-12-13');
  assert.strictEqual(by.open.p, 'r');
  assert.strictEqual(by.open.subs.length, 1);
  assert.strictEqual(by.done.date, '2026-12-13');
  assert.strictEqual(by.older.since, '2026-12-10');
  assert.strictEqual(daysBetween(by.older.since, '2026-12-14'), 4);
  assert.strictEqual(carry(tasks, '2026-12-14', 2), 0, 'running again moves nothing');
});

test('titles are tidied', () => {
  assert.strictEqual(tidy('  ○  דוח   חודשי..,'), 'דוח חודשי...');
  assert.strictEqual(tidy('x'.repeat(300)).length, 200);
});
