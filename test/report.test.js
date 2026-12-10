'use strict';
const test = require('node:test');
const assert = require('node:assert');
const zlib = require('zlib');
const xlsx = require('../src/xlsx');
const report = require('../src/report');

/** read every entry of a zip made by xlsx.zip() back */
function unzip(buf) {
  const out = {};
  const endAt = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(endAt + 10);
  let p = buf.readUInt32LE(endAt + 16);
  for (let i = 0; i < count; i++) {
    assert.strictEqual(buf.readUInt32LE(p), 0x02014b50);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nlen).toString('utf8');
    const lnlen = buf.readUInt16LE(off + 26);
    const data = zlib.inflateRawSync(buf.slice(off + 30 + lnlen, off + 30 + lnlen + csize));
    assert.strictEqual(zlib.crc32(data) >>> 0, crc, `crc of ${name}`);
    out[name] = data.toString('utf8');
    p += 46 + nlen;
  }
  return out;
}

const days = [
  { date: '2026-11-02', dow: 0, place: 'office', fixed: false, off: null, arrival: 522, leave: 1055, total: 533, meet: 0, breaks: 41, overtime: 53, focus: 130, note: '' },
  { date: '2026-11-03', dow: 1, place: 'home', fixed: false, off: null, arrival: 555, leave: 1082, total: 432, meet: 90, breaks: null, overtime: 0, focus: 105, note: 'הקמה אצל לקוח' },
  { date: '2026-11-04', dow: 2, place: 'office', fixed: false, off: 'vac', arrival: null, leave: null, total: 480, meet: 0, breaks: 0, overtime: 0, focus: 0, note: '' },
];

test('monthly report: totals', () => {
  const s = report.summarize(days, 20 * 480);
  assert.deepStrictEqual({ days: s.days, office: s.office, home: s.home, off: s.off }, { days: 3, office: 1, home: 1, off: 1 });
  assert.strictEqual(s.total, 533 + 432 + 480);
  assert.strictEqual(s.meet, 90);
  assert.strictEqual(s.overtime, 53);
});

test('monthly report: a real .xlsx with a sheet per day list and TIME BLOCKS', () => {
  const sheets = report.sheets({ month: '2026-11', days, blocks: [{ name: 'לקוח X', minutes: 200, count: 3 }], target: 9600 });
  assert.strictEqual(sheets.length, 2);
  const buf = xlsx.build(sheets);
  assert.strictEqual(buf.slice(0, 2).toString(), 'PK');
  const files = unzip(buf);
  for (const f of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/styles.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml']) assert.ok(files[f], f);
  const s1 = files['xl/worksheets/sheet1.xml'];
  assert.ok(s1.includes('rightToLeft="1"'));
  assert.ok(s1.includes('דוח שעות · נובמבר 2026'));
  assert.ok(s1.includes('הקמה אצל לקוח'));
  assert.ok(s1.includes('<v>0.37013889</v>'), '8:53 is stored as a real time (533 / 1440)');
  assert.ok(files['xl/worksheets/sheet2.xml'].includes('לקוח X'));
  assert.ok(files['xl/workbook.xml'].includes('TIME BLOCKS'));
});
