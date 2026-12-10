'use strict';
/* Development only — scripted check of meetings (the "what was that?" question), the monthly report and the new-version tag. Not packaged. */
const fs = require('fs');
const path = require('path');
const xlsx = require('./xlsx');
const report = require('./report');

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

  try {
    await wait(1800);
    const vdir = path.join(dir, 'vault');
    fs.rmSync(vdir, { recursive: true, force: true });
    await ctx.createVault('personal', vdir, 'test-pass-123', false);
    ctx.cfg().set({ workStart: '00:00', workEnd: '23:30', workDays: [0, 1, 2, 3, 4, 5, 6] }); // so the check runs at any hour

    // today: work, then 75 minutes away, then back
    const act = ctx.activity();
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const a = '.'.repeat(1440).split('');
    for (let i = Math.max(0, nowMin - 200); i < nowMin - 75; i++) a[i] = 'w';
    for (let i = Math.max(0, nowMin - 75); i < nowMin; i++) a[i] = 'b';
    act.day(key(now)).line = a.join('');
    act.dirty = true;

    // 1. coming back after 75 minutes → the question
    ctx.checkReturnAt(Date.now() - 75 * 60000);
    await wait(900);
    const tw = ctx.toastWin();
    await wait(800);
    log(`question shown: ${tw.isVisible()} · ${await js(tw, "document.querySelector('.ntf').className + ' | ' + document.querySelector('.ntf').textContent.replace(/\\s+/g, ' ').trim()")}`);
    await snap(tw, '01-question');
    await js(tw, "document.querySelector('[data-c=\"meeting\"]').click()");
    await wait(900);
    const meets = ctx.vaults.personal.data.meets.filter((m) => !m.deleted);
    log(`answered "meeting": saved=${meets.length} · ${meets[0] ? `${meets[0].from}–${meets[0].to} ${meets[0].kind}` : ''}`);

    ctx.setExpanded(true, { explicit: true }, 'sidebar');
    await wait(700);
    const sb = ctx.sidebar();
    await js(sb, "setMode('day')");
    await wait(1000);
    log(`timeline has a meeting part: ${await js(sb, "!!document.querySelector('.tl-m')")} · legend: ${await js(sb, "!!document.querySelector('.lg-m')")}`);
    log(`tiles: ${await js(sb, "document.querySelector('.stats').innerText.replace(/\\s+/g, ' ')")}`);
    await snap(sb, '02-day-with-meeting');

    // 2. monthly report: the thin button, the dialog, and the file
    log(`report button: ${await js(sb, "document.querySelector('.rep-btn').innerText.trim()")}`);
    await js(sb, "document.querySelector('.rep-btn').scrollIntoView()");
    await wait(300);
    await snap(sb, '03-report-button');
    await js(sb, "document.querySelector('.rep-btn').click()");
    await wait(1200);
    log(`report dialog: ${await js(sb, "document.querySelector('.modal').innerText.replace(/\\s+/g, ' ').trim()")}`);
    await snap(sb, '04-report-dialog');
    await js(sb, 'closeModal()');
    const month = key(now).slice(0, 7);
    const data = ctx.monthData(month);
    const out = path.join(dir, `report-${month}.xlsx`);
    fs.writeFileSync(out, xlsx.build(report.sheets(data)));
    log(`report file: ${fs.statSync(out).size} bytes · days=${data.days.length} · today meet=${(data.days.find((d) => d.date === key(now)) || {}).meet}`);

    // 3. new version tag
    log(`isNewer 0.1.12>0.1.11 ${ctx.isNewer('0.1.12', '0.1.11')} · 0.1.11>0.1.11-beta.2 ${ctx.isNewer('0.1.11', '0.1.11-beta.2')} · 0.1.11>0.1.11 ${ctx.isNewer('0.1.11', '0.1.11')}`);
    ctx.setUpdate({ version: '0.1.12', url: null, ready: true });
    await wait(600);
    await js(sb, "document.querySelector('.top').scrollIntoView()");
    log(`tag: ${await js(sb, "document.querySelector('#upd').classList.contains('hidden') ? 'hidden' : document.querySelector('#upd').innerText.trim()")}`);
    await js(sb, "document.querySelector('#upd').click()");
    await wait(600);
    log(`update dialog: ${await js(sb, "document.querySelector('.modal').innerText.replace(/\\s+/g, ' ').trim()")}`);
    await snap(sb, '05-update');
    await js(sb, 'closeModal()');
    log('ok');
  } catch (e) {
    log(`error: ${e && e.stack}`);
  }
  ctx.app.exit(0);
};
