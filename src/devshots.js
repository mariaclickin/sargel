'use strict';
/* Development only — scripted check of "open without a password on this computer". Not packaged. */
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
  const js = (win, code) => win.webContents.executeJavaScript(`{ ${code} }`, true);
  const unlocked = () => !!(ctx.vaults.personal && ctx.vaults.personal.unlocked);
  const file = path.join(process.env.SARGEL_USER_DATA, 'unlock.bin');

  try {
    await wait(1800);
    const vdir = path.join(dir, 'vault');
    fs.rmSync(vdir, { recursive: true, force: true });
    await ctx.createVault('personal', vdir, 'test-pass-123', false);
    ctx.setExpanded(true, { explicit: true }, 'sidebar');
    await wait(700);
    const sb = ctx.sidebar();

    // settings → security: the toggle, then the password prompt
    await js(sb, 'openSettings()');
    await wait(600);
    await js(sb, "document.querySelector('.s-nopw').closest('.sec').scrollIntoView()");
    await wait(300);
    await snap(sb, '01-settings-off');
    await js(sb, "const el = document.querySelector('.s-nopw'); el.checked = true; el.onchange()");
    await wait(500);
    await js(sb, "document.querySelector('.np-pw').value = 'wrong-pass'; document.querySelector('.m-ok').click()");
    await wait(900);
    log(`wrong password: ${await js(sb, "document.querySelector('.m-err').textContent")} · file=${fs.existsSync(file)}`);
    await js(sb, "document.querySelector('.np-pw').value = 'test-pass-123'; document.querySelector('.m-ok').click()");
    await wait(1400);
    log(`right password: file=${fs.existsSync(file)} · config=${ctx.cfg().get('noPassword')} · plain text in file=${fs.readFileSync(file).includes('test-pass-123')}`);
    log(`remembered = ${ctx.rememberedPassword() === 'test-pass-123'}`);
    await js(sb, "document.querySelector('.s-nopw').closest('.sec').scrollIntoView()");
    await wait(300);
    await snap(sb, '02-settings-on');
    await js(sb, 'closeModal()');

    // automatic locks are skipped; the manual one still locks
    ctx.autoLock();
    await wait(300);
    log(`after an automatic lock (screen lock / sleep): unlocked=${unlocked()}`);
    ctx.lockAll();
    await wait(300);
    log(`after the lock button: unlocked=${unlocked()}`);
    // next start: opens by itself
    await ctx.autoUnlock();
    await wait(800);
    log(`at start: opened by itself=${unlocked()}`);

    // switching to home offers it — here it is already on, so no question
    await js(sb, "setMode('day')");
    await wait(600);
    await js(sb, "document.querySelector('[data-action=\"place\"]').click()");
    await wait(900);
    log(`home switch while already on → question shown: ${await js(sb, "!!document.querySelector('.m-yes')")}`);
    await js(sb, "document.querySelector('[data-action=\"place\"]').click()");
    await wait(600);

    // turn it off → asks for the password again
    await js(sb, 'openSettings()');
    await wait(600);
    await js(sb, "const el = document.querySelector('.s-nopw'); el.checked = false; el.onchange()");
    await wait(1200);
    log(`off: file=${fs.existsSync(file)} · config=${ctx.cfg().get('noPassword')}`);
    await js(sb, 'closeModal()');

    // with it off, switching to home asks
    await js(sb, "document.querySelector('[data-action=\"place\"]').click()");
    await wait(900);
    log(`home switch while off → question shown: ${await js(sb, "!!document.querySelector('.m-yes')")}`);
    await snap(sb, '03-home-suggestion');
    await js(sb, 'closeModal()');
    await js(sb, "document.querySelector('[data-action=\"place\"]').click()");
    await wait(500);
    log('ok');
  } catch (e) {
    log(`error: ${e && e.stack}`);
  }
  ctx.app.exit(0);
};
