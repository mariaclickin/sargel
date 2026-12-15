'use strict';
/* Development only — scripted check of "סדר יום": add, colours, sub-tasks, paste (text + screenshot), next day. Not packaged. */
const fs = require('fs');
const path = require('path');

module.exports = async function devShots(ctx) {
  const dir = process.env.SARGEL_SHOTS;
  fs.mkdirSync(dir, { recursive: true });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const log = (m) => fs.appendFileSync(path.join(dir, 'log.txt'), `${m}\n`);
  const snap = async (win, name) => {
    for (let i = 0; i < 3; i++) {
      try { const img = await win.webContents.capturePage(); fs.writeFileSync(path.join(dir, `${name}.png`), img.toPNG()); return; } catch (e) { await wait(500); if (i === 2) log(`snap ${name} failed: ${e.message}`); }
    }
  };
  const js = (win, code) => win.webContents.executeJavaScript(`(async () => { ${code} })()`, true);
  const list = () => ctx.vaults.personal.data.agenda.filter((t) => !t.deleted).map((t) => `${t.p || '-'}${t.done ? '✓' : ''} ${t.title} [${t.date}${t.subs.length ? ` subs ${t.subs.filter((s) => s.done).length}/${t.subs.length}` : ''}]`).join(' | ');

  try {
    await wait(1800);
    const vdir = path.join(dir, 'vault');
    fs.rmSync(vdir, { recursive: true, force: true });
    await ctx.createVault('personal', vdir, 'test-pass-123', false);
    ctx.setExpanded(true, { explicit: true }, 'sidebar');
    await wait(800);
    const sb = ctx.sidebar();
    await js(sb, "setMode('agenda')");
    await wait(500);
    log(`tabs: ${await js(sb, "return [...document.querySelectorAll('.modes button')].map(b => b.textContent.trim()).join(' | ')")}`);
    await snap(sb, '01-empty');

    // type two tasks
    for (const t of ['להתקשר לרואה חשבון', 'לשלוח הצעת מחיר ללקוח']) {
      await js(sb, `const q = document.querySelector('#ag-q'); q.value = ${JSON.stringify(t)}; q.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));`);
      await wait(400);
    }
    log(`typed: ${list()}`);

    // paste text from the CRM (through the same parser the dialog uses)
    const text = 'להעלות עמודים לאתר\nנוצר 13/12 • אילור\nחגי שחם\nמנהל מחלקה אורגנית\nספייס קאר | דוח רבעוני\nנוצר 10/12 • אילור\nספייס קאר\nמנהל מחלקה אורגנית';
    log(`parsed text: ${await js(sb, `return agParseText(${JSON.stringify(text)}).join(' / ')`)}`);
    await js(sb, `await api.call('agenda:add', { titles: agParseText(${JSON.stringify(text)}) })`);
    await wait(400);

    // a screenshot of the CRM column, read on this computer
    const shot = process.env.SARGEL_OCR_IMG;
    if (shot && fs.existsSync(shot)) {
      const t0 = Date.now();
      const r = await js(sb, `return await api.call('agenda:ocr', { png: ${JSON.stringify(fs.readFileSync(shot).toString('base64'))} })`);
      log(`screenshot read in ${Date.now() - t0}ms: ok=${r.ok} ${r.ok ? r.titles.join(' / ') : r.code}`);
    }

    // the paste dialog itself
    await js(sb, 'openAgendaPaste()');
    await wait(500);
    await snap(sb, '02-paste-dialog');
    await js(sb, 'closeModal()');

    // colours: first → red, "לעשות" stays regular, "ספייס" → yellow; a done one; sub-tasks
    const id = (title) => ctx.vaults.personal.data.agenda.find((t) => t.title === title).id;
    const click = async (title, sel) => { await js(sb, `document.querySelector('[data-aid="${id(title)}"] ${sel}').click()`); await wait(350); };
    await click('להתקשר לרואה חשבון', '.ag-tab');
    await click('להעלות עמודים לאתר', '.ag-tab');
    await click('ספייס קאר | דוח רבעוני', '.ag-tab');
    await click('ספייס קאר | דוח רבעוני', '.ag-tab');
    await click('להתקשר לרואה חשבון', '.ag-chk');
    await click('להעלות עמודים לאתר', '.ag-chev');
    for (const s of ['לבדוק כותרות H1', 'קישורים פנימיים']) {
      await js(sb, `const i = document.querySelector('.ag-subq'); i.value = ${JSON.stringify(s)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));`);
      await wait(400);
    }
    await js(sb, "document.querySelector('.ag-sub .ag-chk').click()");
    await wait(400);
    log(`after colours/subs: ${list()}`);
    log(`on screen: ${await js(sb, "return [...document.querySelectorAll('.ag-card')].map(c => (c.querySelector('.ag-tab').className.replace('ag-tab','').trim() || '-') + ' ' + c.querySelector('.ag-title').textContent).join(' | ')")}`);
    log(`counter: ${await js(sb, "return document.querySelector('#ag-n').textContent")}`);
    await snap(sb, '03-list');

    // drag "לשלוח הצעת מחיר" (regular) onto the red one → goes above it and turns red
    const ids = await js(sb, 'return agTasks().map((t) => t.id)');
    const mv = id('לשלוח הצעת מחיר ללקוח');
    const tgt = id('להעלות עמודים לאתר');
    const order = ids.filter((x) => x !== mv);
    order.splice(order.indexOf(tgt), 0, mv);
    await js(sb, `await api.call('agenda:reorder', { ids: ${JSON.stringify(order)}, id: '${mv}', p: 'r' })`);
    await wait(400);
    log(`after drag: ${await js(sb, "return [...document.querySelectorAll('.ag-card')].map(c => (c.querySelector('.ag-tab').className.replace('ag-tab','').trim() || '-') + ' ' + c.querySelector('.ag-title').textContent).join(' | ')")}`);

    // next day: make everything "yesterday", then the daily move
    const y = new Date(Date.now() - 864e5);
    const yk = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
    for (const t of ctx.vaults.personal.data.agenda) { if (!t.deleted) { t.date = yk; t.since = yk; } }
    const moved = ctx.carryAgenda();
    ctx.broadcast();
    await wait(600);
    log(`next day: moved=${moved} · ${list()}`);
    log(`on screen: ${await js(sb, "return [...document.querySelectorAll('.ag-card')].map(c => c.querySelector('.ag-title').textContent + (c.querySelector('.ag-old') ? ' (' + c.querySelector('.ag-old').textContent.trim() + ')' : '')).join(' | ')")}`);
    await snap(sb, '04-next-day');
    log(`layout: ${await js(sb, "const a = document.querySelector('#agenda'); const cs = getComputedStyle(a); const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return Math.round(b.left) + '..' + Math.round(b.right); }; return 'pad ' + cs.paddingLeft + '/' + cs.paddingRight + ' list ' + r('#agenda') + ' sum ' + r('.ag-sum') + ' card ' + r('.ag-card') + ' add ' + r('.ag-add') + ' items-list ' + r('#list')")}`);
    log('ok');
  } catch (e) {
    log(`error: ${e && e.stack}`);
  }
  ctx.app.exit(0);
};
