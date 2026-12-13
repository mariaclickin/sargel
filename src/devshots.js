'use strict';
/* Development only — scripted check of meetings: answered while locked, saved after unlock, edited in the day dialog. Not packaged. */
const fs = require('fs');
const path = require('path');
const { Activity } = require('./activity');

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
  const js = (win, code) => win.webContents.executeJavaScript(`{ ${code} }`, true);
  const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const live = () => ctx.vaults.personal.data.meets.filter((m) => !m.deleted).map((m) => `${m.kind} ${m.from}-${m.to}`).join(', ');

  try {
    await wait(1800);
    const vdir = path.join(dir, 'vault');
    fs.rmSync(vdir, { recursive: true, force: true });
    await ctx.createVault('personal', vdir, 'test-pass-123', false);
    ctx.cfg().set({ workStart: '00:00', workEnd: '23:30', workDays: [0, 1, 2, 3, 4, 5, 6], workPlace: 'office' });

    // today: work, then 75 minutes away, then back
    const act = ctx.activity();
    const now = new Date();
    const today = key(now);
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const a = '.'.repeat(1440).split('');
    for (let i = Math.max(0, nowMin - 200); i < nowMin - 75; i++) a[i] = 'w';
    for (let i = Math.max(0, nowMin - 75); i < nowMin; i++) a[i] = 'b';
    act.day(today).line = a.join('');
    act.dirty = true;

    // 1. the sargel locked itself during the meeting
    ctx.lockAll();
    await wait(500);
    log(`locked: ${!ctx.vaults.personal || !ctx.vaults.personal.unlocked}`);

    // 2. back after 75 minutes → the question → "ישיבה"
    ctx.checkReturnAt(Date.now() - 75 * 60000);
    await wait(900);
    const tw = ctx.toastWin();
    await wait(800);
    log(`question: ${await js(tw, "document.querySelector('.ntf').textContent.replace(/\\s+/g, ' ').trim()")}`);
    await snap(tw, '01-question');
    await js(tw, "document.querySelector('[data-c=\"meeting\"]').click()");
    await wait(900);
    const onDisk = new Activity(act.file).s.pendingMeets || [];
    log(`while locked: waiting on disk=${onDisk.length} ${onDisk[0] ? `${onDisk[0].kind} ${onDisk[0].from}-${onDisk[0].to}` : ''}`);

    // 3. unlock → it goes into the hours
    await ctx.unlockPersonal('test-pass-123');
    await wait(500);
    log(`after unlock: vault meets=[${live()}] · still waiting=${(act.s.pendingMeets || []).length} · on disk=${(new Activity(act.file).s.pendingMeets || []).length}`);
    await ctx.unlockPersonal('test-pass-123'); // a second unlock must not double it
    log(`after second unlock: [${live()}]`);

    ctx.setExpanded(true, { explicit: true }, 'sidebar');
    await wait(700);
    const sb = ctx.sidebar();
    await js(sb, "setMode('day')");
    await wait(1000);
    log(`timeline meeting part: ${await js(sb, "!!document.querySelector('.tl-m')")} · legend: ${await js(sb, "(document.querySelector('.legend') || document.body).innerText.includes('ישיבה')")}`);
    log(`tiles: ${await js(sb, "document.querySelector('.stats').innerText.replace(/\\s+/g, ' ')")}`);
    await snap(sb, '02-day-with-meeting');

    // 4. the day dialog: change the kind, add one, save
    await js(sb, `openDayEdit('${today}')`);
    await wait(900);
    log(`dialog rows: ${await js(sb, "document.querySelectorAll('.mrow').length")} · first: ${await js(sb, "[...document.querySelectorAll('.mrow select')].slice(0,3).map(s => s.selectedOptions[0].textContent).join(' / ')")}`);
    await snap(sb, '03-dialog');
    await js(sb, "const s = document.querySelector('.mrow .mk'); s.value = 'setup'; s.dispatchEvent(new Event('change', { bubbles: true }))");
    await js(sb, "document.querySelector('.m-add').click()");
    await wait(300);
    await snap(sb, '04-dialog-added');
    await js(sb, "document.querySelector('.m-save').click()");
    await wait(1000);
    log(`after save: [${live()}]`);
    log(`tiles: ${await js(sb, "document.querySelector('.stats').innerText.replace(/\\s+/g, ' ')")}`);

    // 5. remove the added one
    await js(sb, `openDayEdit('${today}')`);
    await wait(900);
    await js(sb, "[...document.querySelectorAll('.m-del')].pop().click()");
    await wait(200);
    log(`rows after ✕: ${await js(sb, "document.querySelectorAll('.mrow').length")}`);
    await js(sb, "document.querySelector('.m-save').click()");
    await wait(1000);
    log(`after delete: [${live()}]`);

    // 6. cancel discards
    await js(sb, `openDayEdit('${today}')`);
    await wait(900);
    await js(sb, "document.querySelector('.m-del').click()");
    await js(sb, "document.querySelector('.m-cancel').click()");
    await wait(500);
    log(`after cancel: [${live()}]`);
    log('ok');
  } catch (e) {
    log(`error: ${e && e.stack}`);
  }
  ctx.app.exit(0);
};
