'use strict';
/* The edge sidebar: handle (collapsed) ⇄ panel (expanded) */

let S = null; // state from the main process
let view = null; // 'onboarding' | 'lock' | 'main'
let activeTab = null;
let query = '';
let modal = null;
let colorFilter = null;
const openItems = new Set();
const revealed = new Set();

try { activeTab = localStorage.getItem('activeTab'); } catch { /* ignore */ }

const body = document.body;
const panel = $('#panel');
const handleEl = $('#handle');

/* ───────────── wiring ───────────── */
api.on('state', (s) => { S = s; render(); });
api.on('ui:expanded', (v) => {
  body.classList.toggle('expanded', v);
  if (v) {
    if (view === 'lock') setTimeout(() => $('#pw') && $('#pw').focus(), 30);
  } else {
    revealed.clear();
    if (view === 'main' && !modal) renderList();
  }
});
api.on('toast', (t) => toast(t.message, t.kind));
api.on('ui:editLauncher', ({ key }) => {
  if (view !== 'main') return;
  const existing = key && S.data.launchers.find((l) => l.key === key);
  openLauncherEditor(existing || null, key);
});

handleEl.addEventListener('click', () => api.call('ui:expand', { focus: true }));

(async () => {
  const r = await api.call('state:get');
  S = r.state;
  body.classList.toggle('expanded', !!S.ui.expanded);
  render();
})();

/* hold = "don't auto-collapse": while a dialog is open, or while typing in the focused panel */
let holdSent = null;
function updateHold() {
  setTimeout(() => {
    const ae = document.activeElement;
    const typing = document.hasFocus() && ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName);
    const h = !!modal || !!typing;
    if (h !== holdSent) { holdSent = h; api.call('ui:hold', { hold: h }); }
  }, 0);
}
document.addEventListener('focusin', updateHold);
document.addEventListener('focusout', updateHold);
window.addEventListener('focus', updateHold);
window.addEventListener('blur', updateHold);

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (modal) { closeModal(); return; }
    if (view === 'main' && query) { setQuery(''); return; }
    if (!S.ui.pinned) api.call('ui:collapse');
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && view === 'main') {
    e.preventDefault();
    $('#q').focus();
  }
});

/* ───────────── render root ───────────── */
function render() {
  if (!S) return;
  renderSwitchTabs('sidebar', S);
  body.classList.toggle('side-left', S.config.side === 'left');
  body.classList.toggle('locked', !S.vaults.personal.unlocked);
  const v = !S.vaults.personal.configured ? 'onboarding' : (!S.vaults.personal.unlocked ? 'lock' : 'main');
  if (v !== view) {
    view = v;
    closeModal();
    if (v === 'onboarding') mountOnboarding();
    else if (v === 'lock') mountLock();
    else mountMain();
  }
  if (view === 'main') renderMain();
  if (view === 'lock') renderLockInfo();
}

/* ───────────── onboarding / vault setup ───────────── */
function setupHTML(which) {
  const team = which === 'team';
  const remember = team ? `
    <label class="check"><input type="checkbox" class="remember" checked>
      <span>לזכור את סיסמת הצוות בתוך הסרגל האישי שלי<small>כך כספת הצוות תיפתח לבד יחד עם הסרגל</small></span></label>` : '';
  return `
  <div class="setup" data-which="${which}">
    <div class="setup-step" data-step="choose">
      ${team
        ? `<h2>${icon('users')} חיבור כספת צוות</h2>
           <p class="muted">כספת צוות היא קובץ מוצפן נפרד, בתיקייה משותפת בדרייב. מי שיש לו את הקובץ ואת סיסמת הצוות רואה את הטאבים המשותפים — והאישיים נשארים רק אצלך.</p>`
        : `<div class="hero">${LOGO}</div>
           <h1>ברוכים הבאים לסרגל</h1>
           <p class="muted center">טקסטים, קישורים, פרטי לקוחות וגישות — בשליפה מהצד של המסך. הכל נשמר בקובץ מוצפן אחד שעובר איתך בין המחשבים.</p>`}
      <button class="big-choice" data-go="create">${icon('plus')}<span><b>${team ? 'כספת צוות חדשה' : 'סרגל חדש'}</b><small>${team ? 'יוצרים קובץ צוות בתיקייה משותפת' : 'מתחילים מאפס'}</small></span></button>
      <button class="big-choice" data-go="open">${icon('folder')}<span><b>${team ? 'הצטרפות לכספת צוות קיימת' : 'יש לי כבר סרגל'}</b><small>${team ? 'פותחים את קובץ הצוות שכבר נוצר' : 'פותחים את הקובץ שנוצר במחשב אחר'}</small></span></button>
    </div>

    <div class="setup-step hidden" data-step="create">
      <h2>${team ? 'כספת צוות חדשה' : 'סרגל חדש'}</h2>
      <div class="lbl-t">איפה לשמור את הקובץ?</div>
      <div class="folders"><div class="muted small">מחפש תיקיות…</div></div>
      <p class="hint">${icon('cloud')} כדי שהסרגל יעבור בין מחשבים — בוחרים תיקייה של Google Drive, OneDrive או Dropbox${team ? ' שמשותפת עם הצוות' : ''}.</p>
      <label class="lbl">${team ? 'סיסמת צוות' : 'סיסמה ראשית'}<input type="password" class="pw1" autocomplete="new-password" placeholder="8 תווים לפחות"></label>
      <label class="lbl">שוב, לאימות<input type="password" class="pw2" autocomplete="new-password"></label>
      ${remember}
      <p class="warn">${icon('key')}<span>אין דרך לשחזר סיסמה שנשכחה — כדאי לשמור אותה במקום בטוח.</span></p>
      <div class="err"></div>
      <div class="row-btns"><button class="ghost" data-go="choose">חזרה</button><button class="primary" data-do="create">יצירה</button></div>
    </div>

    <div class="setup-step hidden" data-step="open">
      <h2>${team ? 'הצטרפות לכספת צוות' : 'פתיחת סרגל קיים'}</h2>
      <p class="muted">${team ? 'בוחרים את הקובץ <b dir="ltr">sargel-team.sargel</b> מהתיקייה המשותפת.' : 'בוחרים את הקובץ <b dir="ltr">sargel-personal.sargel</b> — למשל מתוך Google Drive.'}</p>
      <button class="file-pick" data-do="pick-file">${icon('file')}<span class="file-name">בחירת קובץ…</span></button>
      <label class="lbl">${team ? 'סיסמת צוות' : 'סיסמה ראשית'}<input type="password" class="pw" autocomplete="current-password"></label>
      ${remember}
      <div class="err"></div>
      <div class="row-btns"><button class="ghost" data-go="choose">חזרה</button><button class="primary" data-do="open">פתיחה</button></div>
    </div>
  </div>`;
}

function bindSetup(root, which, done) {
  const st = { folder: null, file: null, folders: [] };
  const step = (name) => {
    $$('.setup-step', root).forEach((el) => el.classList.toggle('hidden', el.dataset.step !== name));
    const f = $(`.setup-step[data-step="${name}"] input[type=password]`, root);
    if (f) setTimeout(() => f.focus(), 30);
    if (name === 'create' && !st.folders.length) loadFolders();
  };
  const errEl = () => $('.setup-step:not(.hidden) .err', root);

  async function loadFolders() {
    const r = await api.call('vault:suggestFolders');
    st.folders = r.folders || [];
    const synced = st.folders.find((f) => f.synced);
    st.folder = (synced || st.folders[0] || {}).path || null;
    drawFolders();
  }
  function drawFolders() {
    const box = $('.folders', root);
    const opts = st.folders.map((f) => `
      <button class="folder-opt ${f.path === st.folder ? 'on' : ''}" data-folder="${esc(f.path)}">
        ${icon(f.synced ? 'cloud' : 'folder')}
        <span><b>${esc(f.label)}</b><span class="fp">${esc(f.path)}</span></span>
      </button>`).join('');
    const custom = st.folder && !st.folders.some((f) => f.path === st.folder)
      ? `<button class="folder-opt on" data-folder="${esc(st.folder)}">${icon('folder')}<span><b>תיקייה שבחרתי</b><span class="fp">${esc(st.folder)}</span></span></button>` : '';
    const noCloud = !st.folders.some((f) => f.synced)
      ? `<p class="warn small">${icon('warn')}<span>לא מצאתי במחשב הזה Google Drive / OneDrive / Dropbox. אפשר לשמור במסמכים ולהעביר אחר כך — או להתקין את Google Drive למחשב ולבחור אותו.</span></p>` : '';
    box.innerHTML = noCloud + opts + custom + `<button class="folder-opt dashed" data-do="pick-folder">${icon('plus')}<span><b>תיקייה אחרת…</b></span></button>`;
  }

  root.addEventListener('click', async (e) => {
    const go = e.target.closest('[data-go]');
    if (go) { step(go.dataset.go); return; }
    const fo = e.target.closest('[data-folder]');
    if (fo) { st.folder = fo.dataset.folder; drawFolders(); return; }
    const d = e.target.closest('[data-do]');
    if (!d) return;
    const err = errEl();
    if (err) err.textContent = '';

    if (d.dataset.do === 'pick-folder') {
      const r = await api.call('vault:pickFolder');
      if (r.path) { st.folder = r.path; drawFolders(); }
      return;
    }
    if (d.dataset.do === 'pick-file') {
      const r = await api.call('vault:pickFile');
      if (r.path) {
        st.file = r.path;
        $('.file-name', root).textContent = r.path;
        $('.file-pick', root).classList.add('on');
        $('.setup-step[data-step="open"] .pw', root).focus();
      }
      return;
    }
    const remember = $('.setup-step:not(.hidden) .remember', root);
    if (d.dataset.do === 'create') {
      const pw1 = $('.pw1', root).value;
      const pw2 = $('.pw2', root).value;
      if (!st.folder) { err.textContent = 'צריך לבחור תיקייה'; return; }
      if (pw1.length < 8) { err.textContent = ERRORS.WEAK_PASSWORD; return; }
      if (pw1 !== pw2) { err.textContent = 'הסיסמאות לא זהות'; return; }
      await busy(d, async () => {
        const r = await api.call('vault:create', { which, folder: st.folder, password: pw1, remember: remember ? remember.checked : false });
        if (!r.ok) { err.textContent = errText(r); return; }
        done();
      });
    }
    if (d.dataset.do === 'open') {
      const pw = $('.setup-step[data-step="open"] .pw', root).value;
      if (!st.file) { err.textContent = 'צריך לבחור קובץ'; return; }
      if (!pw) { err.textContent = 'צריך להקליד סיסמה'; return; }
      await busy(d, async () => {
        const r = await api.call('vault:open', { which, file: st.file, password: pw, remember: remember ? remember.checked : false });
        if (!r.ok) { err.textContent = errText(r); shake(root); return; }
        done();
      });
    }
  });

  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.target.tagName !== 'INPUT') return;
    const b = $('.setup-step:not(.hidden) .primary', root);
    if (b) b.click();
  });
}

async function busy(btn, fn) {
  const old = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = 'רגע…';
  try { await fn(); } finally { btn.disabled = false; btn.innerHTML = old; }
}

function shake(el) {
  el.classList.remove('shake');
  void el.offsetWidth;
  el.classList.add('shake');
}

function mountOnboarding() {
  panel.innerHTML = setupHTML('personal');
  bindSetup($('.setup', panel), 'personal', () => toast('הסרגל מוכן ✨'));
}

/* ───────────── lock screen ───────────── */
function mountLock() {
  panel.innerHTML = `
    <div class="lockview">
      <div class="hero">${LOGO}</div>
      <h2>הסרגל נעול</h2>
      <p class="muted small file-line" dir="ltr"></p>
      <div class="lock-missing hidden warn small">${icon('warn')}<span>${ERRORS.NOT_FOUND}</span></div>
      <form class="unlock">
        <div class="pw-wrap big">
          <input type="password" id="pw" placeholder="סיסמה ראשית" autocomplete="current-password">
          <button type="submit" class="primary">${icon('unlock')} פתיחה</button>
        </div>
      </form>
      <div class="err"></div>
      <div class="lock-foot">
        <span class="muted small">${esc(S.hotkeyLabel ? `חיפוש מהיר מכל מקום: ${S.hotkeyLabel}` : '')}</span>
        <button class="link-btn" data-act="switch">פתיחת קובץ סרגל אחר</button>
      </div>
    </div>`;
  const form = $('.unlock', panel);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pw = $('#pw').value;
    if (!pw) return;
    const btn = $('button[type=submit]', form);
    await busy(btn, async () => {
      const r = await api.call('vault:unlock', { password: pw });
      if (!r.ok) {
        $('.lockview .err').textContent = errText(r);
        shake(form);
        $('#pw').select();
      }
    });
  });
  $('[data-act="switch"]', panel).addEventListener('click', () => {
    confirmModal('פתיחת קובץ סרגל אחר', 'הסרגל יתנתק מהקובץ הנוכחי (הקובץ עצמו לא נמחק) ותוכלו לבחור קובץ אחר או ליצור חדש.', 'המשך', async () => {
      await api.call('vault:disconnect', { which: 'personal' });
    });
  });
  if (S.ui.expanded) setTimeout(() => $('#pw') && $('#pw').focus(), 50);
}

function renderLockInfo() {
  const p = S.vaults.personal;
  const line = $('.file-line', panel);
  if (line) line.textContent = p.name || '';
  const miss = $('.lock-missing', panel);
  if (miss) miss.classList.toggle('hidden', !!p.exists);
}

/* ───────────── main view ───────────── */
function mountMain() {
  panel.innerHTML = `
    <header class="top">
      <div class="brand">${LOGO}<span>הסרגל</span><span id="swdots" class="swdots"></span></div>
      <button class="upd-chip hidden" id="upd" data-action="update" title="יש גרסה חדשה"><i></i><span></span></button>
      <button class="icon-btn" data-action="keyboard" title="מקלדת קיצורים">${icon('keyboard')}</button>
      <button class="icon-btn" data-action="pin" title="נעיצה — הסרגל יישאר פתוח">${icon('pin')}</button>
      <button class="icon-btn" data-action="lock" title="נעילה">${icon('lock')}</button>
      <button class="icon-btn" data-action="settings" title="הגדרות">${icon('gear')}</button>
    </header>
    <div id="launch" class="launch"></div>
    <div id="workday" class="workday" data-action="mode" data-mode="day" title="פתיחת 'היום שלי'"></div>
    <div class="seg modes">
      <button data-action="mode" data-mode="agenda">${icon('checklist')} סדר יום</button>
      <button data-action="mode" data-mode="items">${icon('stack')} פריטים</button>
      <button data-action="mode" data-mode="notes">${icon('note')} פתקים</button>
      <button data-action="mode" data-mode="day">${icon('clock')} היום שלי</button>
    </div>
    <div class="view hidden" id="v-agenda">
      <div class="ag-sum"><div class="ag-t"><b id="ag-day"></b><span>סדר היום שלך</span></div><b class="ag-n" id="ag-n" dir="ltr"></b><button class="ag-crm" data-action="ag-paste" title="הדבקת הלו&quot;ז מה-CRM — טקסט או צילום מסך">📋 מה-CRM</button></div>
      <input id="ag-q" class="ag-add" placeholder="＋ משימה חדשה… (Enter)" autocomplete="off" dir="auto">
      <main id="agenda" class="list agenda"></main>
    </div>
    <div class="view hidden" id="v-items">
      <div class="searchbox">${icon('search')}<input id="q" placeholder="חיפוש בכל הסרגל…" autocomplete="off" spellcheck="false"><kbd id="hk"></kbd></div>
      <div id="banner"></div>
      <nav id="tabs" class="tabs"></nav>
      <main id="list" class="list"></main>
    </div>
    <div class="view hidden" id="v-notes">
      <div class="note-add"><input id="nq" placeholder="פתק חדש… (Enter לשמירה)" autocomplete="off" dir="auto"><button class="icon-btn" data-action="add-note" title="פתק מפורט">${icon('plus')}</button></div>
      <main id="notes" class="list notes"></main>
    </div>
    <div class="view hidden" id="v-day"><main id="day" class="list"></main></div>
    <footer class="foot" id="foot"><button class="primary" data-action="add-item">${icon('plus')} פריט חדש</button></footer>`;

  // notes: drag a card onto another to move it (pinned and regular notes stay in their own group)
  const nb = $('#notes');
  let ndrag = null;
  const noteById = (id) => S.data.notes.find((x) => x.id === id);
  const clearNoteMarks = () => $$('.note.drop, .note.dragging', nb).forEach((x) => x.classList.remove('drop', 'dragging'));
  nb.addEventListener('dragstart', (e) => {
    const n = e.target.closest && e.target.closest('.note');
    if (!n) return;
    ndrag = n.dataset.nid;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', ndrag);
    setTimeout(() => n.classList.add('dragging'), 0);
  });
  nb.addEventListener('dragend', () => { ndrag = null; clearNoteMarks(); });
  nb.addEventListener('dragover', (e) => {
    const n = e.target.closest('.note');
    if (!ndrag || !n || n.dataset.nid === ndrag) return;
    if (!!noteById(ndrag).pinned !== !!noteById(n.dataset.nid).pinned) return;
    e.preventDefault();
    $$('.note.drop', nb).forEach((x) => x.classList.toggle('drop', x === n));
    n.classList.add('drop');
  });
  nb.addEventListener('drop', async (e) => {
    const n = e.target.closest('.note');
    if (!ndrag || !n) return;
    e.preventDefault();
    const moving = noteById(ndrag);
    const ids = notesSorted().filter((x) => !!x.pinned === !!moving.pinned).map((x) => x.id).filter((id) => id !== ndrag);
    ids.splice(ids.indexOf(n.dataset.nid), 0, ndrag);
    ndrag = null;
    clearNoteMarks();
    await api.call('notes:reorder', { ids });
  });

  const nq = $('#nq');
  nq.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter' || !nq.value.trim()) return;
    const r = await api.call('notes:save', { note: { text: nq.value.trim() } });
    if (r.ok) { nq.value = ''; toast('הפתק נשמר'); } else toast(errText(r), 'warn');
  });

  const q = $('#q');
  q.addEventListener('input', () => { query = q.value; renderTabs(); renderList(); });
  q.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const first = $('#list .item .row');
      if (first) first.click();
    }
  });

  bindAgenda();
  panel.addEventListener('click', onPanelClick);
  panel.addEventListener('dblclick', (e) => {
    const t = e.target.closest('.tab[data-id]');
    if (t) openTabEditor(tabById(t.dataset.id));
  });
  panel.addEventListener('contextmenu', (e) => {
    const lb = e.target.closest('.lbtn[data-lid]');
    if (lb) { e.preventDefault(); openLauncherEditor(S.data.launchers.find((l) => l.id === lb.dataset.lid)); return; }
    const t = e.target.closest('.tab[data-id]');
    if (t) { e.preventDefault(); openTabEditor(tabById(t.dataset.id)); return; }
    const it = e.target.closest('.item');
    if (it) { e.preventDefault(); openItemEditor(findItem(it.dataset.id)); }
  });
  bindDrag();
}

/* ───────────── modes: items / notes / my day ───────────── */
let mode = 'agenda';
try { mode = localStorage.getItem('mode') || 'agenda'; } catch { /* ignore */ }

function setMode(m) {
  mode = m;
  if (m === 'day') weekOffset = 0;
  try { localStorage.setItem('mode', m); } catch { /* ignore */ }
  renderMode();
}

function renderMode() {
  $$('.modes button', panel).forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
  for (const v of ['agenda', 'items', 'notes', 'day']) $(`#v-${v}`).classList.toggle('hidden', v !== mode);
  const foot = $('#foot');
  foot.classList.toggle('hidden', mode === 'day' || mode === 'agenda');
  foot.innerHTML = mode === 'notes'
    ? `<button class="primary" data-action="add-note">${icon('plus')} פתק חדש</button>`
    : `<button class="primary" data-action="add-item">${icon('plus')} פריט חדש</button>`;
  if (mode === 'items') { renderTabs(); renderList(); }
  if (mode === 'notes') renderNotes();
  if (mode === 'agenda') renderAgenda();
  if (mode === 'day') renderDay();
}

/* ───────────── "סדר יום": the day's tasks ─────────────
   colour tab on the side: red = urgent, yellow = important, grey = regular (the default).
   Red always on top, then yellow, then regular; inside each — your order (drag).
   Unfinished tasks move to the next day by themselves ("מאתמול"). */
const AG_NEXT = { '': 'r', r: 'y', y: '' };
const AG_TITLE = { '': 'רגיל — לחיצה: דחוף', r: 'דחוף — לחיצה: חשוב', y: 'חשוב — לחיצה: רגיל' };
const agOpen = new Set();
let agDrag = null;
const agTasks = () => (S.data.agenda && S.data.agenda.tasks) || [];
const agById = (id) => agTasks().find((t) => t.id === id);
const agSave = async (task) => { const r = await api.call('agenda:save', { task }); if (!r.ok) toast(errText(r), 'warn'); return r; };

function renderAgenda() {
  const box = $('#agenda');
  if (!box || !S.data.agenda) return;
  // typing a sub-task or a new title — don't redraw under the cursor; an empty sub-task field gets its focus back
  const ae = document.activeElement;
  if (box.contains(ae) && ae.tagName === 'INPUT' && ae.value.trim()) return;
  const refocus = box.contains(ae) && ae.classList.contains('ag-subq') ? ae.closest('[data-aid]').dataset.aid : null;
  const list = agTasks();
  const [y, mo, d] = S.data.agenda.date.split('-').map(Number);
  $('#ag-day').textContent = `${DOW[new Date(y, mo - 1, d).getDay()]} ${d}.${mo}`;
  $('#ag-n').textContent = list.length ? `${list.filter((t) => t.done).length} / ${list.length}` : '';
  if (!list.length) {
    box.innerHTML = `<div class="ag-empty"><div>☀️</div><b>היום עוד ריק</b><p>כתבי משימה בשדה למעלה,<br>או הדביקי את הלו"ז מה-CRM.</p><button class="ag-crm" data-action="ag-paste">📋 הדבקה מה-CRM</button></div>`;
    return;
  }
  box.innerHTML = list.map((t) => {
    const subs = t.subs || [];
    const sd = subs.filter((x) => x.done).length;
    const open = agOpen.has(t.id);
    const meta = [
      subs.length ? `<span>${icon('check')} ${sd}/${subs.length} תתי-משימות</span>` : '',
      t.age ? `<span class="ag-old">${icon('rotate')} ${t.age === 1 ? 'מאתמול' : `לפני ${t.age} ימים`}</span>` : '',
    ].join('');
    return `<div class="ag-card ${t.done ? 'done' : ''}" draggable="true" data-aid="${esc(t.id)}">
      <button class="ag-tab ${t.p || ''}" data-ag="p" title="${AG_TITLE[t.p || '']}"><i></i></button>
      <div class="ag-body"><div class="ag-title" dir="auto">${esc(t.title)}</div>${meta ? `<div class="ag-meta">${meta}</div>` : ''}</div>
      <div class="ag-end">
        <button class="ag-x" data-ag="x" title="מחיקה">${icon('x')}</button>
        <button class="ag-chk ${t.done ? 'on' : ''}" data-ag="d" title="${t.done ? 'בוצע — לחיצה מחזירה' : 'סימון כבוצע'}">${t.done ? icon('check') : ''}</button>
        <button class="ag-chev ${open ? 'open' : ''}" data-ag="o" title="תתי-משימות">${icon('chevL')}</button>
      </div>
    </div>${open ? `<div class="ag-subs" data-aid="${esc(t.id)}">
      ${subs.map((x) => `<div class="ag-sub ${x.done ? 'done' : ''}" data-sid="${esc(x.id)}"><button class="ag-chk sm ${x.done ? 'on' : ''}" data-ag="sd">${x.done ? icon('check') : ''}</button><span dir="auto">${esc(x.title)}</span><button class="ag-x" data-ag="sx" title="מחיקה">${icon('x')}</button></div>`).join('')}
      <input class="ag-subq" placeholder="＋ תת-משימה… (Enter)" dir="auto" autocomplete="off">
    </div>` : ''}`;
  }).join('');
  if (refocus) { const i = $(`.ag-subs[data-aid="${CSS.escape(refocus)}"] .ag-subq`, box); if (i) i.focus(); }
}

function bindAgenda() {
  const box = $('#agenda');
  const q = $('#ag-q');
  q.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter' || !q.value.trim()) return;
    const r = await agSave({ title: q.value.trim() });
    if (r.ok) q.value = '';
  });
  box.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-ag]');
    if (!el) return;
    const card = el.closest('[data-aid]');
    const t = card && agById(card.dataset.aid);
    if (!t) return;
    const subs = (t.subs || []).map((x) => ({ ...x }));
    const sid = el.closest('[data-sid]')?.dataset.sid;
    switch (el.dataset.ag) {
      case 'p': await agSave({ id: t.id, p: AG_NEXT[t.p || ''] }); break;
      case 'd': await agSave({ id: t.id, done: !t.done }); break;
      case 'o':
        if (agOpen.has(t.id)) agOpen.delete(t.id); else agOpen.add(t.id);
        renderAgenda();
        if (agOpen.has(t.id)) { const i = $(`.ag-subs[data-aid="${CSS.escape(t.id)}"] .ag-subq`, box); if (i && !subs.length) i.focus(); }
        break;
      case 'x': {
        const r = await api.call('agenda:delete', { ids: [t.id] });
        if (r.ok) toast('המשימה נמחקה');
        break;
      }
      case 'sd': { const x = subs.find((s) => s.id === sid); if (x) { x.done = !x.done; await agSave({ id: t.id, subs }); } break; }
      case 'sx': await agSave({ id: t.id, subs: subs.filter((s) => s.id !== sid) }); break;
      default:
    }
  });
  box.addEventListener('keydown', async (e) => {
    const i = e.target.closest('.ag-subq');
    if (!i || e.key !== 'Enter' || !i.value.trim()) return;
    const t = agById(i.closest('[data-aid]').dataset.aid);
    const title = i.value.trim();
    i.value = '';
    i.blur();
    await agSave({ id: t.id, subs: [...(t.subs || []), { title, done: false }] });
    const again = $(`.ag-subs[data-aid="${CSS.escape(t.id)}"] .ag-subq`, box);
    if (again) again.focus();
  });
  // rename: double-click the title
  box.addEventListener('dblclick', (e) => {
    const el = e.target.closest('.ag-title');
    if (!el) return;
    const t = agById(el.closest('[data-aid]').dataset.aid);
    const inp = document.createElement('input');
    inp.className = 'ag-edit';
    inp.value = t.title;
    inp.dir = 'auto';
    el.replaceWith(inp);
    inp.focus();
    inp.select();
    let done = false;
    const finish = async (save) => {
      if (done) return;
      done = true;
      if (save && inp.value.trim() && inp.value.trim() !== t.title) await agSave({ id: t.id, title: inp.value.trim() });
      else renderAgenda();
    };
    inp.onkeydown = (k) => { if (k.key === 'Enter') finish(true); if (k.key === 'Escape') finish(false); };
    inp.onblur = () => finish(true);
  });
  // drag: dropped on a task → goes right above it and takes its colour
  const marks = () => $$('.ag-card.drop', box).forEach((x) => x.classList.remove('drop'));
  box.addEventListener('dragstart', (e) => {
    const c = e.target.closest('.ag-card');
    if (!c) return;
    agDrag = c.dataset.aid;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', agDrag);
    setTimeout(() => c.classList.add('dragging'), 0);
  });
  box.addEventListener('dragend', () => { agDrag = null; marks(); $$('.ag-card.dragging', box).forEach((x) => x.classList.remove('dragging')); });
  box.addEventListener('dragover', (e) => {
    const c = e.target.closest('.ag-card');
    if (!agDrag || !c || c.dataset.aid === agDrag) return;
    e.preventDefault();
    marks();
    c.classList.add('drop');
  });
  box.addEventListener('drop', async (e) => {
    const c = e.target.closest('.ag-card');
    if (!agDrag || !c) return;
    e.preventDefault();
    const target = agById(c.dataset.aid);
    const moving = agDrag;
    agDrag = null;
    marks();
    const ids = agTasks().map((t) => t.id).filter((id) => id !== moving);
    ids.splice(ids.indexOf(target.id), 0, moving);
    await api.call('agenda:reorder', { ids, id: moving, p: target.p || '' });
  });
}

/* paste the day's list from the CRM: text, or a screenshot (read here, on this computer) */
function openAgendaPaste() {
  let titles = [];
  showModal(`
    <h3>📋 הדבקה מה-CRM</h3>
    <p class="muted small">מעתיקים את עמודת היום (טקסט) או מצלמים אותה, ולוחצים כאן <b>Ctrl+V</b>.</p>
    <div class="ag-drop" tabindex="0"><span>הדביקי כאן — טקסט או צילום מסך</span></div>
    <div class="ag-found"></div>
    <div class="m-actions">
      <span class="spacer"></span>
      <button class="ghost m-cancel">ביטול</button>
      <button class="primary m-ok" disabled>הוספה</button>
    </div>`, (m) => {
    const drop = $('.ag-drop', m);
    const found = $('.ag-found', m);
    const ok = $('.m-ok', m);
    const have = new Set(agTasks().map((t) => t.title.replace(/(\.{2,}|…)$/, '').trim().toLowerCase()));
    const draw = (from) => {
      if (!titles.length) { found.innerHTML = `<p class="warn small">${from === 'img' ? 'לא זוהו כותרות בצילום. אפשר לנסות צילום חד יותר, או להדביק טקסט.' : 'לא נמצאו שורות להוספה.'}</p>`; ok.disabled = true; return; }
      found.innerHTML = `<div class="muted small">זוהו ${titles.length} כותרות · אפשר לתקן או להוריד סימון</div>` + titles.map((t, i) => {
        const dup = have.has(t.replace(/(\.{2,}|…)$/, '').trim().toLowerCase());
        return `<label class="ag-row"><input type="checkbox" data-i="${i}" ${dup ? 'disabled' : 'checked'}><input type="text" class="ag-rt" data-i="${i}" value="${esc(t)}" dir="auto" ${dup ? 'disabled title="כבר ברשימה"' : ''}></label>`;
      }).join('');
      const count = () => { const n = $$('.ag-row input[type=checkbox]:checked', m).length; ok.disabled = !n; ok.textContent = n ? `הוספת ${n}` : 'הוספה'; };
      found.onchange = count;
      count();
    };
    drop.focus();
    drop.addEventListener('paste', async (e) => {
      e.preventDefault();
      const items = [...(e.clipboardData.items || [])];
      const img = items.find((x) => x.type.startsWith('image/'));
      if (img) {
        drop.innerHTML = '<span>קוראת את הצילום…</span>';
        const buf = await img.getAsFile().arrayBuffer();
        let bin = '';
        const bytes = new Uint8Array(buf);
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        const r = await api.call('agenda:ocr', { png: btoa(bin) });
        drop.innerHTML = '<span>✓ הצילום נקרא · אפשר להדביק שוב</span>';
        if (!r.ok) { toast(errText(r), 'warn'); return; }
        titles = r.titles || [];
        draw('img');
        return;
      }
      titles = agParseText(e.clipboardData.getData('text/plain'));
      drop.innerHTML = '<span>✓ הטקסט הודבק · אפשר להדביק שוב</span>';
      draw('text');
    });
    $('.m-cancel', m).onclick = closeModal;
    ok.onclick = async () => {
      const pick = $$('.ag-row input[type=checkbox]:checked', m).map((c) => $(`.ag-rt[data-i="${c.dataset.i}"]`, m).value.trim()).filter(Boolean);
      const r = await api.call('agenda:add', { titles: pick });
      if (!r.ok) { toast(errText(r), 'warn'); return; }
      closeModal();
      toast(r.ids.length ? `נוספו ${r.ids.length} משימות` : 'כל המשימות כבר ברשימה');
    };
  });
}

/* same rules as src/agenda.js parseText: a CRM card copies as title + "נוצר …" + client + manager */
function agParseText(text) {
  const tidy = (s) => String(s || '').replace(/[\u200e\u200f\u202a-\u202e]/g, '').replace(/^[\s•·*\-–—○◯☐☑✓✔>|,.:;'"`]+/, '').replace(/\s+/g, ' ').trim().replace(/\s*[.,…]{2,}$/, '...').slice(0, 200);
  const noise = [/^נוצר/, /^\d+[\s/.\-:]*\d*$/, /^יום\s+(ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת)$/, /^(ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת)$/, /^מנהל/, /מחלקה\s+אורגני/, /^מפריד$/];
  const lines = String(text || '').split(/\r?\n/).map(tidy).filter(Boolean);
  const created = lines.map((l, i) => (/^נוצר\s/.test(l) ? i : -1)).filter((i) => i > 0);
  const out = created.length ? created.map((i) => lines[i - 1]) : lines.filter((l) => l.length > 1);
  const seen = new Set();
  return out.filter((l) => !noise.some((r) => r.test(l))).filter((l) => { const k = l.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

/* workday progress bar */
function workdayInfo() {
  const c = S.config;
  const now = new Date();
  const isDay = (c.workDays || []).includes(now.getDay());
  const ws = hmToMin(c.workStart);
  const we = hmToMin(c.workEnd);
  const m = now.getHours() * 60 + now.getMinutes();
  const pct = Math.max(0, Math.min(100, Math.round(((m - ws) / (we - ws)) * 100)));
  let note;
  if (m < ws) note = `מתחיל ב-${c.workStart}`;
  else if (m >= we) note = 'סיימת להיום';
  else note = `נשארו ${fmtMin(we - m)}`;
  return { isDay, pct: m < ws ? 0 : pct, note, ws, we };
}

function renderWorkday() {
  const el = $('#workday');
  if (!el) return;
  const w = workdayInfo();
  const off = S.data.todayOff;
  el.classList.toggle('hidden', !w.isDay && !off);
  if (off) {
    el.innerHTML = `<div class="wd-top"><span>${off === 'vac' ? '🏖 היום: חופש' : '🩹 היום: מחלה'}</span><span class="muted">נספר כיום מלא</span></div>`;
    return;
  }
  if (!w.isDay) return;
  if (S.config.workPlace === 'home') { renderHomeday(el); return; }
  el.innerHTML = `
    <div class="wd-top"><span>${icon('sun')} יום עבודה <b>${w.pct}%</b></span><span class="muted">${w.note}</span></div>
    <div class="wd-bar"><div class="wd-fill ${w.pct >= 100 ? 'done' : ''}" style="width:${w.pct}%"></div></div>`;
}

/* at home there are no work hours: the bar is the time actually worked out of a full day */
async function renderHomeday(el) {
  const r = await api.call('activity:today');
  if (!r.ok || S.config.workPlace !== 'home') return;
  const pct = Math.max(0, Math.min(100, Math.round((r.worked / Math.max(1, r.target)) * 100)));
  el.innerHTML = `
    <div class="wd-top"><span>${icon('home')} עבדת היום <b>${fmtMin(r.worked)}</b> מתוך ${fmtMin(r.target)}</span><span class="muted">${pct}%</span></div>
    <div class="wd-bar"><div class="wd-fill ${pct >= 100 ? 'done' : ''}" style="width:${pct}%"></div></div>`;
}
setInterval(() => { if (view === 'main') renderWorkday(); }, 30000);

/* notes */
// pinned first; inside each group: dragged order, then newest (notes never dragged keep newest-first)
const noteKey = (n) => (typeof n.order === 'number' ? n.order : -((n.createdAt || n.updatedAt || 0) / 1e13));
const notesSorted = () => S.data.notes.slice().sort((a, b) => (!!b.pinned - !!a.pinned) || (noteKey(a) - noteKey(b)));

function noteHTML(n) {
  const c = COLORS[n.color];
  const body = n.checklist
    ? `<div class="n-checks">${(n.checks || []).map((k) => `<div class="n-check ${k.done ? 'done' : ''}" data-action="note-check" data-cid="${k.id}">${icon(k.done ? 'checkbox' : 'square')}<span dir="auto">${esc(k.text)}</span></div>`).join('')}</div>`
    : `<div class="n-text" dir="auto">${esc(n.text)}</div>`;
  return `
    <div class="note ${n.color ? 'colored' : ''}" draggable="true" data-action="note-open" data-nid="${n.id}" ${c ? `style="--c:${c[1]}"` : ''} title="לחיצה לעריכה · גרירה להזזה">
      ${n.pinned ? `<span class="n-pin">${icon('pin')}</span>` : ''}
      ${n.title ? `<div class="n-title" dir="auto">${esc(n.title)}</div>` : ''}
      ${body}
    </div>`;
}

function renderNotes() {
  const box = $('#notes');
  if (!box) return;
  const ns = notesSorted();
  box.innerHTML = ns.length
    ? `<div class="notes-grid">${ns.map(noteHTML).join('')}</div>`
    : `<div class="empty"><div class="big">🗒️</div>עוד אין פתקים.<br>כותבים למעלה ו-Enter, או מכל מקום במחשב: <kbd>${esc(S.quickHotkeyLabel || '')}</kbd></div>`;
}

function openNoteEditor(note) {
  const isNew = !note;
  const d = note ? JSON.parse(JSON.stringify(note)) : { id: null, title: '', text: '', checklist: false, checks: [], color: '', pinned: false };
  showModal(`
    <h3>${isNew ? 'פתק חדש' : 'פתק'}</h3>
    <input class="n-t" placeholder="כותרת (רשות)" dir="auto">
    <div class="n-body"></div>
    <div class="n-tools">
      <button class="ghost sm n-mode">${icon('checkbox')} <span></span></button>
      <button class="ghost sm n-pinb">${icon('pin')} <span></span></button>
    </div>
    <div class="lbl-t">צבע</div>
    <div class="swatches"></div>
    <div class="err m-err"></div>
    <div class="m-actions">
      ${isNew ? '' : '<button class="danger m-del">מחיקה</button>'}
      <span class="spacer"></span>
      <button class="ghost m-cancel">ביטול</button>
      <button class="primary m-save">שמירה</button>
    </div>`, (m) => {
    $('.n-t', m).value = d.title || '';
    const body = $('.n-body', m);
    const drawBody = () => {
      if (d.checklist) {
        body.innerHTML = `<div class="n-edit-checks">${d.checks.map((k, i) => `
          <div class="n-ec" data-i="${i}"><button class="icon-btn sm n-ecb">${icon(k.done ? 'checkbox' : 'square')}</button><input class="n-eci" dir="auto"><button class="icon-btn sm n-ecx">${icon('x')}</button></div>`).join('')}</div>
          <button class="ghost sm n-addc">${icon('plus')} שורה</button>`;
        $$('.n-ec', body).forEach((row) => { $('.n-eci', row).value = d.checks[Number(row.dataset.i)].text; });
      } else {
        body.innerHTML = '<textarea class="n-x" rows="7" dir="auto" placeholder="הפתק…"></textarea>';
        $('.n-x', body).value = d.text || '';
      }
      $('.n-mode span', m).textContent = d.checklist ? 'טקסט רגיל' : 'רשימת סימון';
      $('.n-pinb span', m).textContent = d.pinned ? 'ביטול נעיצה' : 'נעיצה למעלה';
      $('.n-pinb', m).classList.toggle('on', d.pinned);
    };
    const pull = () => {
      d.title = $('.n-t', m).value;
      if (d.checklist) $$('.n-ec', body).forEach((row) => { d.checks[Number(row.dataset.i)].text = $('.n-eci', row).value; });
      else d.text = $('.n-x', body).value;
    };
    drawBody();
    bindLook(m, d, [], true);
    body.addEventListener('click', (e) => {
      const row = e.target.closest('.n-ec');
      if (e.target.closest('.n-addc')) { pull(); d.checks.push({ id: rid(), text: '', done: false }); drawBody(); const ins = $$('.n-eci', body); ins[ins.length - 1].focus(); return; }
      if (!row) return;
      pull();
      const i = Number(row.dataset.i);
      if (e.target.closest('.n-ecb')) { d.checks[i].done = !d.checks[i].done; drawBody(); }
      if (e.target.closest('.n-ecx')) { d.checks.splice(i, 1); drawBody(); }
    });
    body.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.classList.contains('n-eci')) {
        e.preventDefault();
        pull();
        const i = Number(e.target.closest('.n-ec').dataset.i);
        d.checks.splice(i + 1, 0, { id: rid(), text: '', done: false });
        drawBody();
        $$('.n-eci', body)[i + 1].focus();
      }
    });
    $('.n-mode', m).onclick = () => {
      pull();
      if (d.checklist) {
        d.text = d.checks.map((k) => k.text).filter(Boolean).join('\n');
      } else {
        const lines = String(d.text || '').split('\n').map((s) => s.trim()).filter(Boolean);
        d.checks = (lines.length ? lines : ['']).map((t) => ({ id: rid(), text: t, done: false }));
      }
      d.checklist = !d.checklist;
      drawBody();
    };
    $('.n-pinb', m).onclick = () => { pull(); d.pinned = !d.pinned; drawBody(); };
    $('.m-cancel', m).onclick = closeModal;
    const del = $('.m-del', m);
    if (del) {
      del.onclick = async () => {
        if (!del.dataset.sure) { del.dataset.sure = '1'; del.textContent = 'בטוח? לחיצה נוספת'; return; }
        const r = await api.call('notes:delete', { id: note.id });
        if (r.ok) { closeModal(); toast('הפתק נמחק'); }
      };
    }
    $('.m-save', m).onclick = async () => {
      pull();
      d.checks = d.checks.filter((k) => k.text.trim());
      if (!d.title.trim() && !String(d.text || '').trim() && !d.checks.length) { $('.m-err', m).textContent = 'הפתק ריק'; return; }
      const r = await api.call('notes:save', { note: d });
      if (!r.ok) { $('.m-err', m).textContent = errText(r); return; }
      closeModal();
    };
  }, 'tall');
}

async function toggleNoteCheck(nid, cid) {
  const n = S.data.notes.find((x) => x.id === nid);
  if (!n) return;
  const d = JSON.parse(JSON.stringify(n));
  const k = d.checks.find((x) => x.id === cid);
  if (!k) return;
  k.done = !k.done;
  await api.call('notes:save', { note: d });
}

/* my day */
let daySummary = null;
let weekOffset = 0; // 0 = this week, 1 = last week, ...
const dm = (key) => { const [, m, d] = key.split('-').map(Number); return `${d}.${m}`; };
async function renderDay() {
  const box = $('#day');
  if (!box) return;
  const r = await api.call('activity:get', { weekOffset });
  if (!r.ok) return;
  daySummary = r.summary;
  const s = daySummary;
  const t = s.today.stats;
  const wd = s.today.workday;
  const fo = s.today.focus;
  const c = S.config;
  const goal = c.waterGoal || 8;
  const { ws, we, target } = s;
  // a home day runs 05:00 → 05:00: its line starts at minute `sh` of the clock (0 at the office)
  const sh = s.today.shift || 0;
  const ck = (i) => clock((i + sh) % 1440);
  const nowMin = (new Date().getHours() * 60 + new Date().getMinutes() - sh + 1440) % 1440;
  let from;
  let to;
  if (sh) {
    // no work hours at home: show from the first activity to the last (or now)
    from = t.arrival != null ? Math.max(0, Math.floor(t.arrival / 60) * 60 - 60) : Math.max(0, Math.floor(nowMin / 60) * 60 - 180);
    to = Math.min(1440, Math.max(t.leave != null ? Math.ceil(t.leave / 60) * 60 + 60 : 0, Math.ceil((nowMin + 1) / 60) * 60, from + 360));
  } else {
    const arr = wd.arrival != null ? wd.arrival : t.arrival;
    const lv = wd.leave != null ? wd.leave : t.leave;
    from = Math.max(0, Math.min(ws - 60, arr != null ? Math.floor(arr / 60) * 60 : ws - 60));
    to = Math.min(1440, Math.max(we + 60, lv != null ? Math.ceil(lv / 60) * 60 : we + 60));
  }

  // timeline: work before the start time is shown lighter ("early")
  const line = s.today.line;
  const chAt = (i) => {
    let ch = line[i];
    // at home a quiet stretch is just "not working" (empty), never a break
    if (wd.place === 'home') { if (ch === 'b') ch = '.'; } else if (ch === '.' && t.arrival != null && i > t.arrival && i < t.leave) ch = 'b';
    if (ch === 'w' && i < ws && wd.place !== 'home') ch = 'e'; // at home there is no start time
    return ch;
  };
  const runs = [];
  for (let i = from; i < to;) {
    const ch = chAt(i);
    let j = i + 1;
    while (j < to && chAt(j) === ch) j++;
    runs.push([i, j, ch]);
    i = j;
  }
  const span = to - from;
  const ticks = [];
  for (let h = Math.ceil(from / 60); h * 60 <= to; h += (span > 720 ? 3 : 2)) ticks.push(h * 60);

  // week chart: the dashed line is a full day; a full day reads 8:00 and fills up to the line
  const days = s.week.filter((d) => d.workday || d.total > 0 || d.off);
  const scale = Math.max(target * 1.375, ...days.map((d) => d.total));
  const pct = (m) => Math.round((m / scale) * 1000) / 10;
  const offLabel = { vac: 'חופש', sick: 'מחלה' };
  const weekHTML = days.map((d) => {
    const base = Math.min(d.total, target);
    const today = d.date === s.today.date;
    const label = d.total >= target ? fmtMin(target) : (d.total ? fmtMin(d.total) : '');
    const sub = d.overtime ? `+${fmtMin(d.overtime)}` : d.off ? offLabel[d.off] : today ? 'עכשיו' : '';
    return `
      <button class="wk2 ${today ? 'today' : ''} ${d.future && !d.off ? 'fut' : ''}" data-action="day-edit" data-date="${d.date}" title="לחיצה: תיקון / חופש / מחלה">
        <div class="wk2-col">
          <i class="wk2-tgt" style="bottom:${pct(target)}%"></i>
          ${d.overtime ? `<div class="wk2-ot" style="height:${pct(d.overtime)}%"></div>` : ''}
          ${base ? `<div class="wk2-fill ${d.off || ''} ${today && !d.off ? 'now' : ''} ${d.overtime ? 'flat' : ''}" style="height:${pct(base)}%">${d.off === 'vac' ? '🏖' : d.off === 'sick' ? '🩹' : ''}</div>` : ''}
        </div>
        <b>${label}${d.fixed ? ' ✎' : ''}</b><small>${sub}</small><span>${DOW[d.dow]}</span>
      </button>`;
  }).join('');

  // which per-day averages to show under the week (chosen in settings)
  const home = c.workPlace === 'home';
  const avgs = [];
  if (c.avgWork !== false) avgs.push(['ממוצע עבודה ליום', s.weekAvg.work]);
  if (c.avgBreaks !== false) avgs.push(['ממוצע הפסקות ליום', s.weekAvg.breaks]);

  box.innerHTML = `
    <div class="day-track ${s.enabled ? '' : 'off'} ${home ? 'home' : ''}">
      <span>${icon('clock')} מעקב שעות: <b>${s.enabled ? 'פועל' : 'כבוי'}</b></span>
      <button class="pchip ${home ? 'home' : ''}" data-action="place" title="${home ? 'המחשב הזה נספר כבית — לחיצה: משרד' : 'המחשב הזה נספר כמשרד — לחיצה: בית'}">${icon(home ? 'home' : 'office')}${home ? 'בית' : 'משרד'}<span class="swap">${icon('swap')}</span></button>
    </div>
    ${s.enabled ? '' : `<p class="muted small center">כשהמעקב כבוי לא נרשם דבר. מפעילים אותו בהגדרות ← מעקב שעות.</p>`}
    ${wd.off ? `
      <div class="day-off ${wd.off}">${wd.off === 'vac' ? '🏖 היום מסומן כחופש' : '🩹 היום מסומן כמחלה'} · נספר ${fmtMin(target)}
        <button class="ghost sm" data-action="day-edit" data-date="${s.today.date}">שינוי</button></div>` : `
      <div class="stats ${wd.place === 'home' ? 'stats3' : 'stats4'}">
        <div class="stat"><b>${fmtMin(wd.total)}</b><span>${wd.place === 'home' ? 'זמן עבודה<br>בפועל' : 'זמן עבודה<br>כולל הפסקות'}</span></div>
        ${wd.place === 'home'
          ? `<div class="stat"><b>${wd.sessions || 0}</b><span>פרקי<br>עבודה</span></div>`
          : `<div class="stat"><b>${fmtMin(wd.breakMinutes || 0)}</b><span>הפסקות${wd.breaks != null ? `<br>(${wd.breaks})` : ''}</span></div>`}
        ${wd.place === 'home' ? '' : `<div class="stat"><b class="acc">${wd.overtime ? `+${fmtMin(wd.overtime)}` : '0:00'}</b><span>שעות<br>נוספות</span></div>`}
        <div class="stat hl"><b class="acc">${fmtMin(fo.len || 0)}</b><span>רצף ריכוז<br>הכי ארוך</span></div>
      </div>
      ${wd.place === 'home' ? `<p class="muted small day-note">${icon('home')} מצב בית: נספר רק זמן הפעילות, בלי שעות התחלה וסוף</p>` : ''}
      ${wd.place === 'mixed' && wd.homeMinutes ? `<p class="muted small day-note">${icon('home')} <b class="acc">+${fmtMin(wd.homeMinutes)}</b> מהבית, מחוץ לשעות המשרד</p>` : ''}
      ${fo.len ? `<p class="muted small day-note">${icon('bolt')} הרצף הארוך: <span dir="ltr">${ck(fo.start)}–${ck(fo.end)}</span> בלי הפסקה של ${s.breakMin}+ דק׳</p>` : ''}
      ${wd.early ? `<p class="muted small day-note">${icon('sun')} הגעת ב-${clock(wd.arrival)} · <b class="acc">+${fmtMin(wd.early)} לפני ${clock(ws)}</b> נספר כשעות נוספות</p>` : ''}
      ${wd.late ? `<p class="muted small day-note">${icon('clock')} <b class="acc">+${fmtMin(wd.late)} אחרי ${clock(we)}</b> נספר כשעות נוספות</p>` : ''}`}
    <div class="sec-t">ציר היום</div>
    <div class="tl">${runs.map(([a, b, ch]) => `<div class="tl-${ch === 'w' ? 'w' : ch === 'm' ? 'm' : ch === 'e' ? 'e' : ch === 'b' ? 'b' : ch === 'o' ? 'o' : 'n'}" style="width:${((b - a) / span) * 100}%" title="${ck(a)}–${ck(b)}"></div>`).join('')}
      ${nowMin >= from && nowMin <= to ? `<div class="tl-now" style="left:${((nowMin - from) / span) * 100}%"></div>` : ''}</div>
    <div class="tl-axis">${ticks.map((m) => `<span style="left:${((m - from) / span) * 100}%">${ck(m)}</span>`).join('')}</div>
    <div class="tl-legend">${wd.place === 'home'
      ? '<span><i class="lg-w"></i>עבודה</span><span><i class="lg-n"></i>בלי פעילות</span><span><i class="lg-o"></i>מעקב כבוי</span>'
      : `<span><i class="lg-w"></i>עבודה</span><span><i class="lg-e"></i>לפני ${clock(ws)}</span><span><i class="lg-b"></i>הפסקה (${s.breakMin}+ דק׳)</span><span><i class="lg-o"></i>לא נמדד</span>`}${line.includes('m') ? '<span><i class="lg-m"></i>ישיבה / הקמה</span>' : ''}</div>
    <div class="kv"><span>${wd.place === 'home' ? 'התחלה ראשונה' : 'הגעה'}${wd.fixed && !wd.off ? ' <small class="acc">(תוקן ידנית)</small>' : ''}</span><b dir="ltr">${wd.arrival != null ? clock(wd.arrival) : '—'} <button class="icon-btn sm kv-edit" data-action="day-edit" data-date="${s.today.date}" title="תיקון היום">${icon('edit')}</button></b></div>
    ${wd.place === 'home'
      ? `<div class="kv"><span>סיום אחרון</span><b dir="ltr">${wd.leave != null ? clock(wd.leave) : '—'}</b></div>`
      : `<div class="kv"><span>הפסקה הכי ארוכה</span><b>${t.longest ? `${t.longest} דק׳ (${clock(t.longestAt)})` : '—'}</b></div>`}
    <div class="kv"><span>השבוע עד עכשיו</span><b>${fmtMin(s.weekTotal)} / ${fmtMin(s.weekTarget)}</b></div>
    <div class="kv"><span>שעות נוספות החודש</span><b class="acc">${s.monthOver ? `+${fmtMin(s.monthOver)}` : '0:00'}</b></div>
    <div class="sec-t">${icon('droplet')} מים היום <span class="muted">${s.today.water} / ${goal} כוסות</span></div>
    <div class="cups">${Array.from({ length: Math.max(goal, s.today.water) }, (_, i) => `<span class="cup ${i < s.today.water ? 'full' : ''}"></span>`).join('')}</div>
    <div class="btns"><button class="ghost sm" data-action="water" data-d="1">${icon('plus')} שתיתי כוס</button>${s.today.water ? `<button class="ghost sm" data-action="water" data-d="-1">${icon('minus')} ביטול</button>` : ''}</div>
    <div class="sec-t">${s.weekOffset ? `שבוע <span class="wk-range">${dm(s.week[0].date)}–${dm(s.week[6].date)}</span>` : 'השבוע'}
      <span class="wk-nav">
        <button class="icon-btn sm" data-action="week" data-w="${s.weekOffset + 1}" title="שבוע קודם" ${s.weekOffset >= s.weekMax ? 'disabled' : ''}>${icon('chevR')}</button>
        <button class="icon-btn sm" data-action="week" data-w="${s.weekOffset - 1}" title="שבוע הבא" ${s.weekOffset ? '' : 'disabled'}>${icon('chevL')}</button>
      </span></div>
    <div class="week2">${weekHTML}</div>
    ${avgs.length ? `<div class="wk-avg">${avgs.map(([label, v]) => `<div><span>${label}</span><b>${v != null ? fmtMin(v) : '—'}</b></div>`).join('')}</div>` : ''}
    <div class="wk-avg-n">${avgs.length ? (s.weekAvg.days ? `לפי ${s.weekAvg.days} ימי עבודה${s.weekOffset ? '' : ' (בלי היום)'} · ` : `${s.weekOffset ? 'אין ימי עבודה בשבוע הזה' : 'עוד אין יום עבודה שלם השבוע'} · `) : ''}לחיצה על יום = תיקון / חופש / מחלה</div>
    <div class="tl-legend wk2-legend"><span><i class="lg-w"></i>עבודה</span><span><i class="lg-ot"></i>שעות נוספות</span><span><i class="lg-vac"></i>חופש</span><span><i class="lg-sick"></i>מחלה</span><span>✎ תוקן ידנית</span></div>
    <button class="rep-btn" data-action="report">${icon('file')} דוח שעות חודשי</button>`;
}

/* monthly hours report → Excel */
function openReport() {
  const now = new Date();
  const months = [2, 1, 0].map((back) => {
    const d = new Date(now.getFullYear(), now.getMonth() - back, 1);
    return { key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`, label: back ? d.toLocaleDateString('he-IL', { month: 'long' }) : `${d.toLocaleDateString('he-IL', { month: 'long' })} (עד היום)` };
  });
  // default: last month during the first days of a new month, otherwise this month
  let month = now.getDate() <= 10 ? months[1].key : months[2].key;
  showModal(`
    <h3>${icon('file')} דוח שעות חודשי</h3>
    <div class="seg rp-m">${months.map((x) => `<button data-m="${x.key}">${esc(x.label)}</button>`).join('')}</div>
    <p class="muted small rp-sum">…</p>
    <div class="m-actions"><span class="spacer"></span><button class="ghost m-cancel">ביטול</button><button class="primary m-ok">שמירה כאקסל</button></div>`, (m) => {
    const draw = async () => {
      $$('.rp-m button', m).forEach((b) => b.classList.toggle('on', b.dataset.m === month));
      const r = await api.call('report:summary', { month });
      if (!r.ok) { $('.rp-sum', m).textContent = errText(r); return; }
      const x = r.summary;
      $('.rp-sum', m).textContent = x.days
        ? `${x.days} ימים (${x.office} משרד · ${x.home} בית · ${x.off} חופש/מחלה) · ${fmtMin(x.total)} שעות${x.overtime ? ` · +${fmtMin(x.overtime)} נוספות` : ''}`
        : 'אין עדיין שעות בחודש הזה';
    };
    draw();
    $('.rp-m', m).onclick = (e) => { const b = e.target.closest('[data-m]'); if (b) { month = b.dataset.m; draw(); } };
    $('.m-cancel', m).onclick = closeModal;
    $('.m-ok', m).onclick = async () => {
      const r = await api.call('report:save', { month });
      if (!r.ok) { toast(errText(r), 'warn'); return; }
      if (r.saved) { closeModal(); toast('הדוח נשמר ונפתח'); }
    };
  });
}

/* fix a day / mark vacation or sick */
const TIME15 = Array.from({ length: 76 }, (_, i) => clock(300 + i * 15));
async function openDayEdit(date) {
  const r = await api.call('activity:day', { date });
  if (!r.ok) { toast(errText(r), 'warn'); return; }
  const { measured, fix, future, meets = [], shift = 0, kinds = { meeting: 'ישיבה', setup: 'הקמה', other: 'עבודה אחרת' } } = r.day;
  // meetings: edited here, saved with "שמירה". Times run from the start of this day (05:00 at home), in quarter hours.
  const mStart = shift || 0;
  const inDay = (x) => (x < mStart ? x + 1440 : x);
  const mt = meets.map((x) => {
    const from = inDay(x.from);
    return { id: x.id, kind: x.kind || 'other', from, to: from + (x.to - x.from), orig: [x.kind || 'other', from, from + (x.to - x.from)].join('|') };
  });
  const mTimes = (sel, min, isEnd) => {
    const list = Array.from({ length: isEnd ? 97 : 96 }, (_, i) => mStart + i * 15);
    if (sel != null && !list.includes(sel)) list.push(sel);
    list.sort((a, b) => a - b);
    return list.map((x) => `<option value="${x}" ${x === sel ? 'selected' : ''} ${min != null && x <= min ? 'disabled' : ''}>${clock(x % 1440)}</option>`).join('');
  };
  const [y, mo, d] = date.split('-').map(Number);
  const dt = new Date(y, mo - 1, d);
  const st = { type: fix ? fix.type : (future ? 'vac' : 'work'), arrive: fix ? fix.arrive : '', leave: fix ? fix.leave : '', breaks: fix && fix.breaks != null ? String(fix.breaks) : '', note: fix ? fix.note || '' : '' };
  const mArr = measured.arrival != null ? clock(measured.arrival) : '';
  const mLeave = measured.leave != null ? clock(measured.leave) : '';
  const opts = (sel, mLabel) => `<option value="">${mLabel ? `לפי המדידה (${mLabel})` : 'לא נמדד'}</option>${TIME15.map((x) => `<option value="${x}" ${x === sel ? 'selected' : ''}>${x}</option>`).join('')}`;

  showModal(`
    <h3>${icon('edit')} ${DOW[dt.getDay()]} ${d}.${mo}${future ? ' <small class="muted">(עתידי)</small>' : ''}</h3>
    <div class="seg de-type">
      ${future ? '' : `<button data-t="work">${icon('briefcase')} יום עבודה</button>`}
      <button data-t="vac">🏖 חופש</button>
      <button data-t="sick">🩹 מחלה</button>
    </div>
    <div class="de-work">
      <div class="set-row"><span>הגעה</span><select class="de-a">${opts(st.arrive, mArr)}</select></div>
      <div class="set-row"><span>יציאה</span><select class="de-l">${opts(st.leave, mLeave)}</select></div>
      <div class="set-row"><span>הפסקות</span><select class="de-b">
        <option value="">לפי המדידה (${fmtMin(measured.breakMinutes || 0)})</option>
        ${[0, 15, 30, 45, 60, 90, 120].map((m) => `<option value="${m}">${fmtMin(m)}</option>`).join('')}
      </select></div>
      <div class="lbl-t" style="margin:10px 0 4px">ישיבות והקמות · נספרות כעבודה</div>
      <div class="de-meets"></div>
      <button class="m-add" type="button">＋ הוספת ישיבה</button>
      <label class="lbl">הערה (רשות)<input class="de-n" dir="auto" placeholder="למשל: ישיבה אצל לקוח"></label>
      <div class="de-prev"></div>
    </div>
    <div class="de-off warn small"></div>
    <div class="m-actions">
      ${fix ? '<button class="ghost m-reset">החזרה למדידה האוטומטית</button>' : ''}
      <span class="spacer"></span>
      <button class="ghost m-cancel">ביטול</button>
      <button class="primary m-save">שמירה</button>
    </div>`, (m) => {
    $('.de-b', m).value = st.breaks;
    $('.de-n', m).value = st.note;
    const target = daySummary ? daySummary.target : 480;
    const draw = () => {
      $$('.de-type button', m).forEach((b) => b.classList.toggle('on', b.dataset.t === st.type));
      $('.de-work', m).classList.toggle('hidden', st.type !== 'work');
      $('.de-off', m).classList.toggle('hidden', st.type === 'work');
      $('.de-off', m).innerHTML = `<span>היום יסומן כ<b>${st.type === 'vac' ? 'חופש' : 'מחלה'}</b> וייספר כ-${fmtMin(target)} בשבוע ובחודש — בלי שעות נוספות ובלי התראות שעה ומים.</span>`;
      const a = st.arrive ? hmToMin(st.arrive) : measured.arrival;
      const l = st.leave ? hmToMin(st.leave) : measured.leave;
      const tot = a != null && l != null && l > a ? l - a : 0;
      $('.de-prev', m).innerHTML = `אחרי התיקון: <b>${fmtMin(tot)}</b>${measured.total && tot !== measured.total ? ` (במקום ${fmtMin(measured.total)})` : ''}${tot > target ? ` · <span class="acc">+${fmtMin(tot - target)} נוספות</span>` : ''}`;
    };
    draw();
    $('.de-type', m).onclick = (e) => { const b = e.target.closest('button'); if (b) { st.type = b.dataset.t; draw(); } };
    $('.de-a', m).onchange = (e) => { st.arrive = e.target.value; draw(); };
    $('.de-l', m).onchange = (e) => { st.leave = e.target.value; draw(); };
    $('.m-cancel', m).onclick = closeModal;
    const drawMeets = () => {
      $('.de-meets', m).innerHTML = mt.map((x, i) => (x.deleted ? '' : `<div class="mrow" data-i="${i}">
        <select class="mk">${Object.entries(kinds).map(([k, l]) => `<option value="${k}" ${k === x.kind ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <select class="mf">${mTimes(x.from)}</select><span class="muted">עד</span><select class="mt">${mTimes(x.to, x.from, true)}</select>
        <button class="icon-btn sm m-del" type="button" title="הסרה — הזמן הזה יחזור להיות הפסקה">${icon('x')}</button></div>`)).join('');
    };
    drawMeets();
    $('.de-meets', m).onchange = (e) => {
      const row = e.target.closest('.mrow');
      if (!row) return;
      const x = mt[Number(row.dataset.i)];
      const v = e.target.value;
      if (e.target.classList.contains('mk')) x.kind = v;
      else if (e.target.classList.contains('mf')) {
        const len = x.to - x.from;
        x.from = Number(v);
        x.to = Math.min(x.from + Math.max(15, len), mStart + 1440); // moving the start keeps the length
        drawMeets();
      } else if (e.target.classList.contains('mt')) x.to = Number(v);
    };
    $('.de-meets', m).onclick = (e) => {
      const b = e.target.closest('.m-del');
      if (!b) return;
      mt[Number(b.closest('.mrow').dataset.i)].deleted = true;
      drawMeets();
    };
    $('.m-add', m).onclick = () => {
      const last = mt.filter((x) => !x.deleted).pop();
      const base = last ? last.to : Math.round(((measured.arrival != null ? measured.arrival : 540) + 60) / 15) * 15;
      const from = Math.max(mStart, Math.min(base, mStart + 1440 - 60));
      mt.push({ kind: 'meeting', from, to: from + 60 });
      drawMeets();
    };
    const meetChanges = () => mt
      .filter((x) => (x.id ? x.deleted || [x.kind, x.from, x.to].join('|') !== x.orig : !x.deleted))
      .map((x) => (x.deleted ? { id: x.id, deleted: true } : { id: x.id, kind: x.kind, from: x.from, to: x.to }));
    const reset = $('.m-reset', m);
    if (reset) reset.onclick = async () => { await api.call('activity:unfix', { date }); closeModal(); toast('חזר למדידה האוטומטית'); renderDay(); };
    $('.m-save', m).onclick = async () => {
      const mc = meetChanges();
      if (mc.length) {
        const rm = await api.call('meets:save', { date, items: mc });
        if (!rm.ok) { toast(errText(rm), 'warn'); return; }
      }
      if (st.type === 'work' && !st.arrive && !st.leave && $('.de-b', m).value === '' && !$('.de-n', m).value.trim()) {
        closeModal();
        if (mc.length) { toast('הישיבות עודכנו'); renderDay(); }
        return;
      }
      const res = await api.call('activity:fix', { date, type: st.type, arrive: st.arrive, leave: st.leave, breaks: $('.de-b', m).value === '' ? null : Number($('.de-b', m).value), note: $('.de-n', m).value });
      if (!res.ok) { toast(errText(res), 'warn'); return; }
      closeModal();
      toast(st.type === 'work' ? 'היום תוקן' : `סומן כ${st.type === 'vac' ? 'חופש' : 'מחלה'}`);
      renderDay();
    };
  });
}
setInterval(() => { if (view === 'main' && mode === 'day' && S.ui.expanded) renderDay(); }, 60000);

/* a new version — a small tag in the header, only when there is one */
function renderUpdate() {
  const el = $('#upd');
  if (!el) return;
  const u = S.update;
  el.classList.toggle('hidden', !u);
  if (u) $('span', el).textContent = u.version;
}
function openUpdate() {
  const u = S.update;
  if (!u) return;
  const mac = S.platform === 'darwin';
  showModal(`
    <h3>✨ גרסה ${esc(u.version)} זמינה</h3>
    ${mac
    ? '<p class="muted small" style="margin:-4px 0 0">מורידים, פותחים וגוררים את Sargel ל-Applications (מחליפים את הקיימת). בפתיחה הראשונה: קליק ימני ← "פתח".</p>'
    : `<p class="muted small" style="margin:-4px 0 0">${u.ready ? 'הגרסה כבר הורדה ותותקן לבד כשסוגרים את הסרגל. אפשר גם עכשיו — זה לוקח כמה שניות.' : 'הגרסה יורדת ברקע ותותקן לבד כשסוגרים את הסרגל.'}</p>`}
    <div class="m-actions"><span class="spacer"></span><button class="ghost m-cancel">אחר כך</button>
      ${mac && u.url ? '<button class="primary m-ok">הורדה למק</button>' : ''}
      ${!mac && u.ready ? '<button class="primary m-ok">להתקין עכשיו</button>' : ''}</div>`, (m) => {
    $('.m-cancel', m).onclick = closeModal;
    const ok = $('.m-ok', m);
    if (ok) ok.onclick = async () => { await api.call(mac ? 'update:download' : 'update:install'); closeModal(); };
  });
}

function renderMain() {
  renderSwitchTabs('sidebar', S);
  renderUpdate();
  $('[data-action="pin"]', panel).classList.toggle('on', !!S.ui.pinned);
  const hk = $('#hk');
  hk.textContent = S.hotkeyLabel || '';
  hk.classList.toggle('hidden', !S.hotkeyLabel);
  hk.title = 'חיפוש מהיר מכל מקום במחשב';
  const t = S.vaults.team;
  $('#banner').innerHTML = t.configured && !t.unlocked
    ? `<div class="banner">${icon('users')}<span>כספת הצוות נעולה</span><button class="ghost sm" data-action="unlock-team">פתיחה</button></div>` : '';
  renderLaunch();
  renderWorkday();
  renderMode();
}

/* shortcut buttons: one row, the rest behind "+N עוד" (opened state remembered on this computer) */
let launchOpen = false;
try { launchOpen = localStorage.getItem('launchOpen') === '1'; } catch { /* ignore */ }
function renderLaunch() {
  const box = $('#launch');
  const ls = S.data.launchers;
  const tile = (l) => `
    <button class="lbtn" data-action="launch" data-lid="${l.id}" title="${esc(l.title)}${l.key ? ` · ${esc(S.launcherHotkeyLabel)} ואז ${l.key}` : ''} · קליק ימני לעריכה">
      <span class="ltile" ${tileStyle(l.color)}>${icon(l.icon || 'bolt')}${l.key ? `<span class="lkey">${l.key}</span>` : ''}</span>
      <span class="lname">${esc(l.title)}</span>
    </button>`;
  const add = `<button class="lbtn add" data-action="add-launch" title="כפתור חדש"><span class="ltile">${icon('plus')}</span><span class="lname">הוספה</span></button>`;
  // how many 54px buttons (+4px gap) fit in one row
  const perRow = Math.max(3, Math.floor(((box.clientWidth || 360) - 24 + 4) / 58));
  if (ls.length + 1 <= perRow) { box.innerHTML = ls.map(tile).join('') + add; return; }
  if (launchOpen) {
    box.innerHTML = ls.map(tile).join('') + add
      + `<button class="lbtn more" data-action="launch-more" title="להציג שורה אחת"><span class="ltile">${icon('chevron')}</span><span class="lname">פחות</span></button>`;
    return;
  }
  const shown = perRow - 1;
  box.innerHTML = ls.slice(0, shown).map(tile).join('')
    + `<button class="lbtn more" data-action="launch-more" title="להציג את כל הקיצורים"><span class="ltile" dir="ltr">+${ls.length - shown}</span><span class="lname">עוד</span></button>`;
}
window.addEventListener('resize', () => { if (view === 'main') renderLaunch(); });

async function runLaunch(id, el) {
  const r = await api.call('launch:run', { id });
  if (!r.ok) { toast(r.code === 'NOT_FOUND' ? 'הקובץ או התיקייה לא נמצאו' : errText(r), 'warn'); return; }
  flash(el);
  if (r.done === 'block') return; // the corner popup already says paused / resumed
  toast(r.done === 'copied' && r.secret ? 'הסיסמה הועתקה · תימחק מהלוח בעוד 30 שניות' : LAUNCH_DONE[r.done] || 'בוצע');
}

const tabsSorted = () => S.data.tabs.slice().sort((a, b) => (a.order || 0) - (b.order || 0));
const tabById = (id) => S.data.tabs.find((t) => t.id === id);
const findItem = (id) => S.data.items.find((i) => i.id === id);
const itemsOf = (tabId) => S.data.items.filter((i) => i.tabId === tabId).sort((a, b) => (!!a.done - !!b.done) || (a.order || 0) - (b.order || 0));
let hideDone = false;
try { hideDone = localStorage.getItem('hideDone') === '1'; } catch { /* ignore */ }

function setQuery(v) {
  query = v;
  const q = $('#q');
  if (q) q.value = v;
  renderTabs();
  renderList();
}

function renderTabs() {
  const tabs = tabsSorted();
  if (!tabs.find((t) => t.id === activeTab)) activeTab = tabs[0] ? tabs[0].id : null;
  $('#tabs').innerHTML = tabs.map((t) => `
    <button class="tab ${t.id === activeTab && !query ? 'active' : ''}" data-action="tab" data-id="${t.id}" draggable="true"
      title="${t.vault === 'team' ? 'משותף לצוות · ' : ''}לחיצה כפולה לעריכה">
      ${t.icon ? `<span class="ticon">${esc(t.icon)}</span>` : ''}<span class="tname">${esc(t.name)}</span>
      ${t.vault === 'team' ? `<span class="team-badge">${icon('users')}</span>` : ''}
    </button>`).join('')
    + `<button class="tab add" data-action="add-tab" title="טאב חדש">${icon('plus')}</button>`;
}

function itemHTML(it, showTab) {
  const fs = fieldsOf(it);
  const multi = fs.length > 1;
  const f = fs[0];
  const open = multi && openItems.has(it.id);
  const kind = multi ? 'stack' : (f ? f.kind : 'text');
  let sub;
  if (multi) sub = fs.map((x) => x.label || KIND_LABEL[x.kind]).join(' · ');
  else if (f && f.kind === 'secret' && revealed.has(f.id)) sub = f.value;
  else sub = preview(f);

  let actions = '';
  if (!multi && f) {
    if (f.kind === 'link' && normalizeUrl(f.value)) actions += `<button class="icon-btn sm" data-action="open-field" data-fid="${f.id}" title="פתיחה בדפדפן">${icon('external')}</button>`;
    if (f.kind === 'secret') actions += `<button class="icon-btn sm" data-action="reveal" data-fid="${f.id}" title="הצגה">${icon(revealed.has(f.id) ? 'eyeOff' : 'eye')}</button>`;
    actions += `<button class="icon-btn sm" data-action="copy-field" data-fid="${f.id}" title="העתקה">${icon('copy')}</button>`;
  }
  actions = `<button class="icon-btn sm done-btn" data-action="toggle-done" title="${it.done ? 'ביטול "בוצע"' : 'סימון כבוצע'}">${icon('check')}</button>${actions}`;
  actions += `<button class="icon-btn sm" data-action="edit-item" title="עריכה">${icon('edit')}</button>`;
  const tab = showTab ? tabById(it.tabId) : null;
  const col = COLORS[it.color];
  const tint = it.done ? 'style="--c:#2E9E5B"' : (col ? `style="--c:${col[1]}"` : '');
  const tile = it.done
    ? `<span class="kind k-done">${icon('check')}</span>`
    : `<span class="kind ${it.color ? '' : `k-${multi ? 'stack' : kind}`}" ${tileStyle(it.color)}>${icon(it.icon || (multi ? 'stack' : KIND_ICON[kind] || 'text'))}</span>`;

  return `
  <div class="item ${multi ? 'multi' : ''} ${open ? 'open' : ''} ${(col || it.done) ? 'tinted' : ''} ${it.done ? 'done' : ''}" ${tint} data-id="${it.id}" draggable="${query ? 'false' : 'true'}">
    <div class="row" data-action="${multi ? 'toggle' : 'copy-field'}" ${!multi && f ? `data-fid="${f.id}"` : ''}
      title="${multi ? 'לחיצה פותחת' : 'לחיצה מעתיקה'}">
      ${tile}
      <div class="txt">
        <div class="title">${esc(it.title || preview(f) || '(ללא כותרת)')}</div>
        ${tab ? `<div class="from">${esc(tab.icon || '')} ${esc(tab.name)}</div>` : ''}
        <div class="sub" dir="auto">${it.done ? `<span class="done-tag">בוצע · ${esc(whenText(it.doneAt))}</span> ` : ''}${esc(sub)}</div>
      </div>
      <div class="row-actions">${actions}</div>
      ${multi ? `<span class="chev">${icon('chevron')}</span>` : ''}
    </div>
    ${open ? `<div class="fields">${fs.map(fieldHTML).join('')}</div>` : ''}
  </div>`;
}

function fieldHTML(f) {
  const secret = f.kind === 'secret';
  const shown = secret && !revealed.has(f.id) ? '••••••••••' : f.value;
  let actions = '';
  if (f.kind === 'link' && normalizeUrl(f.value)) actions += `<button class="icon-btn sm" data-action="open-field" data-fid="${f.id}" title="פתיחה בדפדפן">${icon('external')}</button>`;
  if (secret) actions += `<button class="icon-btn sm" data-action="reveal" data-fid="${f.id}" title="הצגה">${icon(revealed.has(f.id) ? 'eyeOff' : 'eye')}</button>`;
  actions += `<button class="icon-btn sm" data-action="copy-field" data-fid="${f.id}" title="העתקה">${icon('copy')}</button>`;
  return `
    <div class="field" data-action="copy-field" data-fid="${f.id}" title="לחיצה מעתיקה">
      <span class="flabel">${esc(f.label || KIND_LABEL[f.kind])}</span>
      <span class="fval ${secret ? 'secret' : ''}" dir="auto">${esc(shown)}</span>
      <span class="row-actions">${actions}</span>
    </div>`;
}

function searchItems(q) {
  const tabs = new Map(S.data.tabs.map((t) => [t.id, t]));
  return S.data.items
    .map((it) => {
      const tab = tabs.get(it.tabId);
      const parts = [[it.title, 4], [tab && tab.name, 1]];
      for (const f of fieldsOf(it)) {
        parts.push([f.label, 2]);
        if (f.kind !== 'secret') parts.push([f.value, 1]);
      }
      return { it, s: matchScore(parts, q) };
    })
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, 80)
    .map((x) => x.it);
}

function renderList() {
  const list = $('#list');
  if (!list) return;
  if (query.trim()) {
    const res = searchItems(query.trim());
    list.innerHTML = res.length
      ? `<div class="list-head"><span>תוצאות חיפוש</span><span class="count">${res.length}</span></div>${res.map((it) => itemHTML(it, true)).join('')}`
      : `<div class="empty"><div class="big">🔎</div>לא נמצא שום דבר עבור „${esc(query)}”</div>`;
    return;
  }
  const tab = tabById(activeTab);
  if (!tab) {
    list.innerHTML = `<div class="empty"><div class="big">🗂️</div>אין עדיין טאבים.<br>לוחצים על <b>+</b> למעלה כדי ליצור את הראשון.</div>`;
    return;
  }
  const all = itemsOf(tab.id);
  const used = Object.keys(COLORS).filter((c) => all.some((it) => it.color === c));
  if (colorFilter && !used.includes(colorFilter)) colorFilter = null;
  const doneCount = all.filter((it) => it.done).length;
  const items = all.filter((it) => (!colorFilter || it.color === colorFilter) && !(hideDone && it.done));
  const doneBtn = doneCount
    ? `<button class="icon-btn sm ${hideDone ? 'on' : ''}" data-action="hide-done" title="${hideDone ? `הצגת ${doneCount} שבוצעו` : 'הסתרת מה שבוצע'}">${icon(hideDone ? 'eyeOff' : 'checkbox')}</button>` : '';
  const dots = used.length
    ? `<span class="cfilter">${used.map((c) => `<button class="cdot ${c === colorFilter ? 'on' : ''}" data-action="cfilter" data-c="${c}" title="רק ${COLORS[c][0]}" style="--c:${COLORS[c][1]}"></button>`).join('')}${colorFilter ? `<button class="cdot-x" data-action="cfilter" data-c="" title="הצגת הכל">${icon('x')}</button>` : ''}</span>` : '';
  list.innerHTML = `
    <div class="list-head">
      <span class="lh-name">${esc(tab.icon || '')} ${esc(tab.name)}</span>
      <span class="count">${items.length}</span>
      ${tab.vault === 'team' ? '<span class="pill">צוות</span>' : ''}
      <span class="grow"></span>
      ${dots}
      ${doneBtn}
      <button class="icon-btn sm" data-action="edit-tab" data-id="${tab.id}" title="עריכת הטאב">${icon('edit')}</button>
    </div>
    ${items.length ? items.map((it) => itemHTML(it, false)).join('')
      : `<div class="empty"><div class="big">${esc(tab.icon || '📭')}</div>הטאב ריק.<br>לוחצים על <b>פריט חדש</b> כדי להוסיף טקסט, קישור, פרטי לקוח או סיסמה.</div>`}`;
}

async function onPanelClick(e) {
  const a = e.target.closest('[data-action]');
  if (!a || !panel.contains(a)) return;
  const itemEl = a.closest('.item');
  const item = itemEl ? findItem(itemEl.dataset.id) : null;
  const field = item && a.dataset.fid ? fieldsOf(item).find((f) => f.id === a.dataset.fid) : null;

  switch (a.dataset.action) {
    case 'tab':
      activeTab = a.dataset.id;
      colorFilter = null;
      try { localStorage.setItem('activeTab', activeTab); } catch { /* ignore */ }
      if (query) setQuery(''); else { renderTabs(); renderList(); }
      break;
    case 'add-tab': openTabEditor(null); break;
    case 'edit-tab': openTabEditor(tabById(a.dataset.id)); break;
    case 'toggle':
      if (openItems.has(item.id)) openItems.delete(item.id); else openItems.add(item.id);
      renderList();
      break;
    case 'copy-field': {
      if (!field) break;
      e.stopPropagation();
      await api.call('clip:copy', { text: field.value, secret: field.kind === 'secret' });
      recordRecent(`${item.id}:${field.id}`);
      flash(a.closest('.field') || a.closest('.row') || a);
      toast(field.kind === 'secret' ? 'הסיסמה הועתקה · תימחק מהלוח בעוד 30 שניות' : 'הועתק');
      break;
    }
    case 'open-field': {
      e.stopPropagation();
      const url = field && normalizeUrl(field.value);
      if (url) api.call('shell:open', { url });
      break;
    }
    case 'reveal':
      e.stopPropagation();
      if (revealed.has(field.id)) revealed.delete(field.id); else revealed.add(field.id);
      renderList();
      break;
    case 'edit-item': e.stopPropagation(); openItemEditor(item); break;
    case 'add-item': openItemEditor(null); break;
    case 'mode': setMode(a.dataset.mode); break;
    case 'ag-paste': openAgendaPaste(); break;
    case 'day-edit': e.stopPropagation(); openDayEdit(a.dataset.date); break;
    case 'report': openReport(); break;
    case 'update': openUpdate(); break;
    case 'week': if (!a.disabled) { weekOffset = Math.max(0, Number(a.dataset.w) || 0); renderDay(); } break;
    case 'toggle-done': {
      e.stopPropagation();
      const r = await api.call('data:toggleDone', { vault: item.vault, id: item.id });
      if (r.ok) toast(r.done ? 'בוצע ✓' : 'הוחזר לפתוח');
      break;
    }
    case 'hide-done':
      hideDone = !hideDone;
      try { localStorage.setItem('hideDone', hideDone ? '1' : '0'); } catch { /* ignore */ }
      renderList();
      break;
    case 'add-note': openNoteEditor(null); break;
    case 'note-open': openNoteEditor(S.data.notes.find((n) => n.id === a.dataset.nid)); break;
    case 'note-check': e.stopPropagation(); toggleNoteCheck(a.closest('.note').dataset.nid, a.dataset.cid); break;
    case 'water': await api.call('activity:water', { delta: Number(a.dataset.d) }); renderDay(); break;
    case 'place': { const wp = S.config.workPlace === 'home' ? 'office' : 'home'; await api.call('config:set', { patch: { workPlace: wp } }); S.config.workPlace = wp; renderDay(); renderWorkday(); if (wp === 'home') suggestNoPassword(); break; }
    case 'cfilter': colorFilter = a.dataset.c === colorFilter ? null : (a.dataset.c || null); renderList(); break;
    case 'launch': runLaunch(a.dataset.lid, a.querySelector('.ltile')); break;
    case 'add-launch': openLauncherEditor(null); break;
    case 'launch-more':
      launchOpen = !launchOpen;
      try { localStorage.setItem('launchOpen', launchOpen ? '1' : '0'); } catch { /* ignore */ }
      renderLaunch();
      break;
    case 'keyboard': openKeyboard(); break;
    case 'pin': api.call('ui:pin', { pinned: !S.ui.pinned }); break;
    case 'lock': api.call('vault:lock'); break;
    case 'settings': openSettings(); break;
    case 'unlock-team': openTeamUnlock(); break;
    default: break;
  }
}

/* ───────────── drag & drop ───────────── */
function bindDrag() {
  let drag = null; // {type:'item'|'tab', id}
  const clearMarks = () => $$('.drop-before,.drop-after,.drop', panel).forEach((el) => el.classList.remove('drop-before', 'drop-after', 'drop'));

  panel.addEventListener('dragstart', (e) => {
    const tab = e.target.closest && e.target.closest('.tab[data-id]');
    const item = e.target.closest && e.target.closest('.item');
    if (e.target.closest && e.target.closest('.note')) return; // notes have their own drag & drop
    if (tab) drag = { type: 'tab', id: tab.dataset.id, el: tab };
    else if (item && !query) drag = { type: 'item', id: item.dataset.id, el: item };
    else { e.preventDefault(); return; }
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', drag.id);
    setTimeout(() => drag && drag.el.classList.add('dragging'), 0);
  });
  panel.addEventListener('dragend', () => {
    if (drag) drag.el.classList.remove('dragging');
    drag = null;
    clearMarks();
  });
  panel.addEventListener('dragover', (e) => {
    if (!drag) return;
    clearMarks();
    if (drag.type === 'item') {
      const tab = e.target.closest('.tab[data-id]');
      if (tab && tab.dataset.id !== activeTab) { e.preventDefault(); tab.classList.add('drop'); return; }
      const over = e.target.closest('.item');
      if (over && over.dataset.id !== drag.id) {
        e.preventDefault();
        const r = over.getBoundingClientRect();
        over.classList.add(e.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after');
      }
    } else {
      const over = e.target.closest('.tab[data-id]');
      if (over && over.dataset.id !== drag.id) {
        e.preventDefault();
        const r = over.getBoundingClientRect();
        const before = (e.clientX > r.left + r.width / 2); // RTL: right half = before
        over.classList.add(before ? 'drop-before' : 'drop-after');
      }
    }
  });
  panel.addEventListener('drop', async (e) => {
    if (!drag) return;
    e.preventDefault();
    const d = drag;
    clearMarks();
    if (d.type === 'item') {
      const tabEl = e.target.closest('.tab[data-id]');
      const item = findItem(d.id);
      if (tabEl && item) {
        const target = tabById(tabEl.dataset.id);
        const r = await api.call('data:saveItem', { vault: target.vault, fromVault: item.vault, item: { ...item, tabId: target.id } });
        if (r.ok) toast(`הועבר אל ${target.name}`); else toast(errText(r), 'warn');
        return;
      }
      const over = e.target.closest('.item');
      if (!over || !item) return;
      const r = over.getBoundingClientRect();
      const after = e.clientY >= r.top + r.height / 2;
      const ids = itemsOf(activeTab).map((x) => x.id).filter((id) => id !== d.id);
      let idx = ids.indexOf(over.dataset.id);
      if (after) idx += 1;
      ids.splice(idx, 0, d.id);
      api.call('data:reorder', { entries: ids.map((id, i) => ({ vault: findItem(id).vault, kind: 'items', id, order: i })) });
    } else {
      const over = e.target.closest('.tab[data-id]');
      if (!over) return;
      const r = over.getBoundingClientRect();
      const before = e.clientX > r.left + r.width / 2;
      const ids = tabsSorted().map((t) => t.id).filter((id) => id !== d.id);
      let idx = ids.indexOf(over.dataset.id);
      if (!before) idx += 1;
      ids.splice(idx, 0, d.id);
      api.call('data:reorder', { entries: ids.map((id, i) => ({ vault: tabById(id).vault, kind: 'tabs', id, order: i })) });
    }
  });
}

/* ───────────── modals ───────────── */
function showModal(html, bind, cls = '') {
  closeModal();
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal ${cls}" role="dialog">${html}</div>`;
  panel.appendChild(back);
  modal = back;
  updateHold();
  back.addEventListener('mousedown', (e) => { if (e.target === back) closeModal(); });
  const m = back.firstElementChild;
  bind(m);
  const first = $('input:not([type=checkbox]):not([type=range]), textarea', m);
  if (first) setTimeout(() => first.focus(), 40);
}

function closeModal() {
  if (!modal) return;
  modal.remove();
  modal = null;
  updateHold();
}

function confirmModal(title, text, okLabel, onOk, danger = false) {
  showModal(`
    <h3>${esc(title)}</h3>
    <p class="muted">${esc(text)}</p>
    <div class="m-actions"><span class="spacer"></span><button class="ghost m-cancel">ביטול</button><button class="${danger ? 'danger' : 'primary'} m-ok">${esc(okLabel)}</button></div>`, (m) => {
    $('.m-cancel', m).onclick = closeModal;
    $('.m-ok', m).onclick = async () => { closeModal(); await onOk(); };
  });
}

/* item editor */
function openItemEditor(item) {
  const tabs = tabsSorted();
  if (!tabs.length) { toast('קודם צריך ליצור טאב', 'warn'); openTabEditor(null); return; }
  const isNew = !item;
  const draft = item
    ? JSON.parse(JSON.stringify(item))
    : { id: null, tabId: activeTab || tabs[0].id, title: '', fields: [{ id: rid(), label: '', kind: 'text', value: '' }] };
  if (!draft.fields.length) draft.fields.push({ id: rid(), label: '', kind: 'text', value: '' });

  showModal(`
    <h3>${isNew ? 'פריט חדש' : 'עריכת פריט'}</h3>
    <label class="lbl">כותרת<input class="m-title" placeholder="למשל: מייל פתיחה ללקוח / משה כהן – אינסטלציה"></label>
    <label class="lbl">טאב<select class="m-tab">${tabs.map((t) => `<option value="${t.id}">${esc(`${t.icon ? `${t.icon} ` : ''}${t.name}`)}${t.vault === 'team' ? ' · צוות' : ''}</option>`).join('')}</select></label>
    <div class="lbl-t">צבע <span class="muted small">— לסיווג ולסינון</span></div>
    <div class="swatches"></div>
    <div class="lbl-t">אייקון</div>
    <div class="icon-grid"></div>
    <label class="check"><input type="checkbox" class="m-done"><span>בוצע <small>הפריט הופך לירוק ויורד לתחתית הטאב</small></span></label>
    <div class="lbl-t">תוכן <span class="muted small">— שדה אחד: לחיצה מעתיקה. כמה שדות: נפתח כמו מחסנית.</span></div>
    <div class="m-fields"></div>
    <button class="ghost add-field">${icon('plus')} הוספת שדה</button>
    <div class="err m-err"></div>
    <div class="m-actions">
      ${isNew ? '' : `<button class="danger m-del">מחיקה</button>`}
      <span class="spacer"></span>
      <button class="ghost m-cancel">ביטול</button>
      <button class="primary m-save">שמירה</button>
    </div>`, (m) => {
    $('.m-title', m).value = draft.title || '';
    $('.m-tab', m).value = draft.tabId;
    bindLook(m, draft, ITEM_ICONS, true);
    $('.m-done', m).checked = !!draft.done;

    const box = $('.m-fields', m);
    const draw = () => {
      box.innerHTML = draft.fields.map((f, i) => `
        <div class="fe" data-i="${i}">
          <div class="fe-top">
            <input class="fe-label" placeholder="תווית (רשות) — למשל טלפון">
            <select class="fe-kind"><option value="text">טקסט</option><option value="link">קישור</option><option value="secret">סיסמה</option></select>
            ${draft.fields.length > 1 ? `<button class="icon-btn sm fe-del" title="הסרת השדה">${icon('x')}</button>` : ''}
          </div>
          ${f.kind === 'text' ? '<textarea class="fe-value" rows="2" dir="auto" placeholder="התוכן שיועתק"></textarea>'
            : f.kind === 'secret' ? `<div class="pw-wrap"><input type="password" class="fe-value" dir="ltr" placeholder="סיסמה" autocomplete="off"><button class="icon-btn sm fe-eye" title="הצגה">${icon('eye')}</button><button class="icon-btn sm fe-gen" title="יצירת סיסמה חזקה">${icon('dice')}</button></div>`
            : '<input class="fe-value" dir="ltr" placeholder="https://…">'}
        </div>`).join('');
      $$('.fe', box).forEach((row) => {
        const f = draft.fields[Number(row.dataset.i)];
        $('.fe-label', row).value = f.label || '';
        $('.fe-kind', row).value = f.kind;
        $('.fe-value', row).value = f.value || '';
      });
    };
    draw();

    box.addEventListener('input', (e) => {
      const row = e.target.closest('.fe');
      if (!row) return;
      const f = draft.fields[Number(row.dataset.i)];
      if (e.target.classList.contains('fe-label')) f.label = e.target.value;
      if (e.target.classList.contains('fe-value')) f.value = e.target.value;
    });
    box.addEventListener('change', (e) => {
      if (!e.target.classList.contains('fe-kind')) return;
      draft.fields[Number(e.target.closest('.fe').dataset.i)].kind = e.target.value;
      draw();
    });
    box.addEventListener('click', (e) => {
      const row = e.target.closest('.fe');
      if (!row) return;
      const i = Number(row.dataset.i);
      if (e.target.closest('.fe-del')) { draft.fields.splice(i, 1); draw(); }
      if (e.target.closest('.fe-eye')) {
        const inp = $('.fe-value', row);
        inp.type = inp.type === 'password' ? 'text' : 'password';
      }
      if (e.target.closest('.fe-gen')) {
        const inp = $('.fe-value', row);
        inp.value = strongPassword();
        inp.type = 'text';
        draft.fields[i].value = inp.value;
      }
    });
    $('.add-field', m).onclick = () => {
      draft.fields.push({ id: rid(), label: '', kind: 'text', value: '' });
      draw();
      const rows = $$('.fe-label', box);
      rows[rows.length - 1].focus();
    };
    $('.m-cancel', m).onclick = closeModal;

    const del = $('.m-del', m);
    if (del) {
      del.onclick = async () => {
        if (!del.dataset.sure) { del.dataset.sure = '1'; del.textContent = 'בטוח? לחיצה נוספת מוחקת'; return; }
        const r = await api.call('data:deleteItem', { vault: item.vault, id: item.id });
        if (r.ok) { closeModal(); toast('נמחק'); } else $('.m-err', m).textContent = errText(r);
      };
    }

    $('.m-save', m).onclick = async () => {
      const title = $('.m-title', m).value.trim();
      const tabId = $('.m-tab', m).value;
      let fields = draft.fields.filter((f) => String(f.label || '').trim() || String(f.value || '').trim());
      if (!fields.length) { $('.m-err', m).textContent = 'צריך למלא לפחות שדה אחד'; return; }
      fields = fields.map((f) => ({ ...f, value: f.kind === 'link' ? String(f.value).trim() : f.value }));
      const finalTitle = title || String(fields[0].label || fields[0].value).split('\n')[0].slice(0, 60);
      const target = tabById(tabId);
      const r = await api.call('data:saveItem', {
        vault: target.vault,
        fromVault: item ? item.vault : null,
        item: { id: draft.id, tabId, title: finalTitle, fields, color: draft.color || '', icon: draft.icon || '', done: $('.m-done', m).checked },
      });
      if (!r.ok) { $('.m-err', m).textContent = errText(r); return; }
      activeTab = tabId;
      if (fields.length > 1 && r.id) openItems.add(r.id);
      closeModal();
      toast(isNew ? 'נוסף' : 'נשמר');
    };

    m.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('.m-save', m).click();
    });
  }, 'tall');
}

/* color + icon pickers (shared by the item and button editors) */
function bindLook(m, draft, icons, allowNone) {
  const sw = $('.swatches', m);
  const ig = $('.icon-grid', m) || document.createElement('div');
  const draw = () => {
    sw.innerHTML = (allowNone ? `<button class="swatch none ${!draft.color ? 'on' : ''}" data-c="" title="בלי צבע">${icon('x')}</button>` : '')
      + Object.entries(COLORS).map(([k, [name, hex]]) => `<button class="swatch ${draft.color === k ? 'on' : ''}" data-c="${k}" title="${name}" style="--c:${hex}"></button>`).join('');
    ig.innerHTML = (allowNone ? `<button class="icon-opt ${!draft.icon ? 'on' : ''}" data-i="" title="לפי סוג התוכן"><span class="small">אוטו׳</span></button>` : '')
      + icons.map((i) => `<button class="icon-opt ${draft.icon === i ? 'on' : ''}" data-i="${i}" ${draft.icon === i ? tileStyle(draft.color) : ''}>${icon(i)}</button>`).join('');
  };
  draw();
  sw.onclick = (e) => { const b = e.target.closest('[data-c]'); if (b) { draft.color = b.dataset.c; draw(); } };
  ig.onclick = (e) => { const b = e.target.closest('[data-i]'); if (b) { draft.icon = b.dataset.i; draw(); } };
}

/* quick-launch button editor */
const LAUNCH_KINDS = [['web', 'globe', 'אתר / כרום'], ['app', 'apps', 'תוכנה'], ['path', 'folder', 'תיקייה / קובץ'], ['copy', 'copy', 'העתקת פריט'], ['block', 'clock', 'TIME BLOCK']];

async function openLauncherEditor(l, presetKey) {
  const isNew = !l;
  const draft = l ? { ...l } : { id: null, key: presetKey || '', title: '', icon: 'globe', color: 'blue', type: 'web', url: '', profile: '', target: '', itemId: '', fieldId: '' };
  const used = new Map(S.data.launchers.filter((x) => x.key && x.id !== draft.id).map((x) => [x.key, x.title]));
  const keyOpts = ['', ...KEY_ROWS.join('')].map((k) => `<option value="${k}">${k ? `${k}${used.has(k) ? ` (במקום: ${used.get(k)})` : ''}` : 'בלי מקש'}</option>`).join('');

  showModal(`
    <h3>${isNew ? 'כפתור חדש' : 'עריכת כפתור'}</h3>
    <label class="lbl">שם<input class="l-title" maxlength="40" placeholder="למשל: כרום עבודה / Gmail / לקוחות"></label>
    <div class="lbl-t">מה הכפתור עושה?</div>
    <div class="seg l-type">${LAUNCH_KINDS.map(([v, ic, label]) => `<button data-v="${v}">${icon(ic)} ${label}</button>`).join('')}</div>
    <div class="l-body"></div>
    <label class="lbl">מקש במקלדת הקיצורים <span class="muted small">— ${esc(S.launcherHotkeyLabel || '')} ואז המקש</span><select class="l-key">${keyOpts}</select></label>
    <div class="lbl-t">צבע</div>
    <div class="swatches"></div>
    <div class="lbl-t">אייקון</div>
    <div class="icon-grid"></div>
    <div class="err m-err"></div>
    <div class="m-actions">
      ${isNew ? '' : '<button class="danger m-del">מחיקה</button>'}
      <span class="spacer"></span>
      <button class="ghost m-test">${icon('play')} ניסיון</button>
      <button class="ghost m-cancel">ביטול</button>
      <button class="primary m-save">שמירה</button>
    </div>`, async (m) => {
    $('.l-title', m).value = draft.title;
    $('.l-key', m).value = draft.key;
    bindLook(m, draft, LAUNCH_ICONS, false);

    const pr = await api.call('launch:chromeProfiles');
    const profiles = pr.profiles || [];
    let apps = null;

    const body = $('.l-body', m);
    const drawType = () => {
      $$('.l-type button', m).forEach((b) => b.classList.toggle('on', b.dataset.v === draft.type));
      if (draft.type === 'web') {
        body.innerHTML = `
          <label class="lbl">פרופיל כרום<select class="l-profile">
            <option value="">הדפדפן הרגיל של המחשב</option>
            ${profiles.map((p) => `<option value="${esc(p.dir)}">${esc(p.name)}${p.email ? ` · ${esc(p.email)}` : ''}</option>`).join('')}
          </select></label>
          <label class="lbl">כתובת <span class="muted small">— אפשר להשאיר ריק כדי רק לפתוח את הפרופיל</span><input class="l-url" dir="ltr" placeholder="https://mail.google.com"></label>`;
        $('.l-profile', body).value = draft.profile || '';
        $('.l-url', body).value = draft.url || '';
      } else if (draft.type === 'app') {
        body.innerHTML = `
          <div class="lbl-t">תוכנה</div>
          <div class="app-picked muted small"></div>
          <div class="pw-wrap"><input class="l-appq" placeholder="חיפוש תוכנה מותקנת…"><button class="ghost l-pickexe" title="בחירת קובץ">${icon('folder')}</button></div>
          <div class="app-list"><div class="muted small">טוען תוכנות…</div></div>
          <label class="lbl" style="margin-top:10px">אם התוכנה לא מותקנת — לפתוח את האתר <span class="muted small">(רשות)</span><input class="l-url" dir="ltr" placeholder="https://chatgpt.com"></label>`;
        $('.l-url', body).value = draft.url || '';
        const picked = () => {
          const t = draft.target || '';
          $('.app-picked', body).textContent = t ? `נבחר: ${t.startsWith('name:') ? t.slice(5) : t.startsWith('appid:') ? (apps || []).find((a) => a.target === t)?.name || t.slice(6) : t}` : 'עוד לא נבחרה תוכנה';
        };
        const drawApps = () => {
          if (!apps) return;
          const q = $('.l-appq', body).value.trim().toLowerCase();
          const list = apps.filter((a) => !q || a.name.toLowerCase().includes(q)).slice(0, 60);
          $('.app-list', body).innerHTML = list.map((a) => `<button class="app-opt ${a.target === draft.target ? 'on' : ''}" data-t="${esc(a.target)}" data-n="${esc(a.name)}">${icon('apps')}<span>${esc(a.name)}</span></button>`).join('') || '<div class="muted small">לא נמצאה תוכנה בשם הזה</div>';
          picked();
        };
        picked();
        api.call('launch:apps').then((r) => { apps = r.apps || []; drawApps(); });
        $('.l-appq', body).addEventListener('input', drawApps);
        $('.app-list', body).addEventListener('click', (e) => {
          const b = e.target.closest('.app-opt');
          if (!b) return;
          draft.target = b.dataset.t;
          if (!$('.l-title', m).value.trim()) $('.l-title', m).value = b.dataset.n;
          drawApps();
        });
        $('.l-pickexe', body).onclick = async () => {
          const r = await api.call('launch:pickPath', { kind: 'file' });
          if (r.path) { draft.target = r.path; drawApps(); picked(); }
        };
      } else if (draft.type === 'path') {
        body.innerHTML = `
          <div class="file-pick ${draft.target ? 'on' : ''}">${icon('folder')}<span class="file-name">${esc(draft.target || 'עוד לא נבחר')}</span></div>
          <div class="btns" style="margin-bottom:12px"><button class="ghost l-pickdir">${icon('folder')} בחירת תיקייה</button><button class="ghost l-pickfile">${icon('file')} בחירת קובץ</button></div>`;
        const pick = async (kind) => {
          const r = await api.call('launch:pickPath', { kind });
          if (r.path) { draft.target = r.path; drawType(); }
        };
        $('.l-pickdir', body).onclick = () => pick('folder');
        $('.l-pickfile', body).onclick = () => pick('file');
      } else if (draft.type === 'block') {
        const blocks = ((S.data.tracker && S.data.tracker.blocks) || []).filter((b) => !b.done);
        body.innerHTML = `
          <label class="lbl">מה הכפתור עושה?<select class="l-block">
            <option value="">השהיה / המשך של הבלוק הנוכחי</option>
            ${blocks.map((b) => `<option value="${esc(b.id)}">התחלת הבלוק: ${esc(b.name)}</option>`).join('')}
          </select></label>
          <p class="muted small">בלוקים מגדירים בפאנל הוורוד (TIME BLOCKS). ${esc(S.blockHotkeyLabel ? `יש גם קיצור קבוע מכל מקום: ${S.blockHotkeyLabel}` : '')}</p>`;
        $('.l-block', body).value = draft.target || '';
      } else {
        const tabsMap = new Map(S.data.tabs.map((t) => [t.id, t]));
        const opts = [];
        for (const it of S.data.items) {
          const t = tabsMap.get(it.tabId);
          for (const f of fieldsOf(it)) {
            opts.push({ v: `${it.id}|${f.id}`, label: `${t ? `${t.name} › ` : ''}${it.title}${fieldsOf(it).length > 1 ? ` › ${f.label || KIND_LABEL[f.kind]}` : ''}` });
          }
        }
        body.innerHTML = `<label class="lbl">איזה פריט להעתיק?<select class="l-item">${opts.map((o) => `<option value="${esc(o.v)}">${esc(o.label)}</option>`).join('')}</select></label>`;
        const sel = $('.l-item', body);
        if (draft.itemId) sel.value = `${draft.itemId}|${draft.fieldId}`;
      }
    };
    drawType();

    $('.l-type', m).onclick = (e) => {
      const b = e.target.closest('button');
      if (!b || b.dataset.v === draft.type) return;
      draft.type = b.dataset.v;
      draft.target = '';
      draft.icon = { web: draft.profile ? 'chrome' : 'globe', app: 'apps', path: 'folder', copy: 'copy', block: 'pause' }[draft.type];
      if (draft.type === 'block') draft.color = 'pink';
      bindLook(m, draft, LAUNCH_ICONS, false);
      drawType();
    };

    const collect = () => {
      draft.title = $('.l-title', m).value.trim();
      draft.key = $('.l-key', m).value;
      if (draft.type === 'web') {
        draft.profile = $('.l-profile', m).value;
        draft.url = $('.l-url', m).value.trim();
        if (!draft.url && !draft.profile) return 'צריך כתובת או פרופיל כרום';
        if (draft.url && !normalizeUrl(draft.url)) return ERRORS.BAD_URL;
        if (draft.url) draft.url = normalizeUrl(draft.url);
        if (!draft.title) draft.title = draft.profile ? (profiles.find((p) => p.dir === draft.profile) || {}).name || 'כרום' : draft.url.replace(/^https?:\/\/(www\.)?/, '').split('/')[0];
      } else if (draft.type === 'app') {
        draft.url = $('.l-url', m).value.trim();
        if (draft.url && !normalizeUrl(draft.url)) return ERRORS.BAD_URL;
        if (draft.url) draft.url = normalizeUrl(draft.url);
        if (!draft.target) return 'צריך לבחור תוכנה';
      } else if (draft.type === 'path') {
        if (!draft.target) return 'צריך לבחור תיקייה או קובץ';
        if (!draft.title) draft.title = draft.target.split(/[\\/]/).filter(Boolean).pop();
      } else if (draft.type === 'block') {
        draft.target = $('.l-block', m).value;
        if (!draft.title) {
          const b = draft.target && ((S.data.tracker && S.data.tracker.blocks) || []).find((x) => x.id === draft.target);
          draft.title = b ? b.name.slice(0, 20) : 'השהיה/המשך';
        }
        if (draft.target && draft.icon === 'pause') draft.icon = 'play';
      } else {
        const v = ($('.l-item', m) || {}).value;
        if (!v) return 'אין עדיין פריטים להעתקה';
        [draft.itemId, draft.fieldId] = v.split('|');
        if (!draft.title) draft.title = (S.data.items.find((i) => i.id === draft.itemId) || {}).title || 'העתקה';
      }
      if (!draft.title) return 'צריך לתת שם לכפתור';
      return null;
    };

    $('.m-cancel', m).onclick = closeModal;
    $('.m-save', m).onclick = async () => {
      const err = collect();
      if (err) { $('.m-err', m).textContent = err; return; }
      const r = await api.call('launch:save', { launcher: draft });
      if (!r.ok) { $('.m-err', m).textContent = errText(r); return; }
      closeModal();
      toast(isNew ? 'הכפתור נוסף' : 'נשמר');
    };
    $('.m-test', m).onclick = async () => {
      const err = collect();
      if (err) { $('.m-err', m).textContent = err; return; }
      const r = await api.call('launch:save', { launcher: draft });
      if (!r.ok) { $('.m-err', m).textContent = errText(r); return; }
      draft.id = r.id;
      const run = await api.call('launch:run', { id: r.id });
      $('.m-err', m).textContent = run.ok ? '' : (run.code === 'NOT_FOUND' ? 'הקובץ או התיקייה לא נמצאו' : errText(run));
      if (run.ok) toast(LAUNCH_DONE[run.done] || 'בוצע');
    };
    const del = $('.m-del', m);
    if (del) {
      del.onclick = async () => {
        if (!del.dataset.sure) { del.dataset.sure = '1'; del.textContent = 'בטוח? לחיצה נוספת'; return; }
        const r = await api.call('launch:delete', { id: l.id });
        if (r.ok) { closeModal(); toast('הכפתור נמחק'); }
      };
    }
  }, 'tall');
}

/* visual keyboard editor */
function openKeyboard() {
  showModal(`
    <h3>${icon('keyboard')} מקלדת קיצורים</h3>
    <p class="muted small">מכל מקום במחשב: <kbd>${esc(S.launcherHotkeyLabel || '—')}</kbd> ואז המקש. לחיצה על מקש כאן — הגדרה או עריכה.</p>
    ${S.launcherHotkeyOk ? '' : `<p class="warn small">${icon('warn')}<span>הקיצור תפוס על ידי תוכנה אחרת — אפשר לשנות בהגדרות.</span></p>`}
    <div class="kbd-wrap"></div>
    <div class="m-actions"><button class="ghost m-try">${icon('play')} פתיחת המקלדת עכשיו</button><span class="spacer"></span><button class="primary m-close">סגירה</button></div>`, (m) => {
    const draw = () => { $('.kbd-wrap', m).innerHTML = keyboardHTML(S.data.launchers); };
    draw();
    $('.kbd-wrap', m).onclick = (e) => {
      const b = e.target.closest('.key');
      if (!b) return;
      const l = S.data.launchers.find((x) => x.key === b.dataset.key);
      openLauncherEditor(l || null, b.dataset.key);
    };
    $('.m-try', m).onclick = () => { closeModal(); api.call('keys:show'); };
    $('.m-close', m).onclick = closeModal;
  }, 'wide');
}

/* tab editor */
const EMOJIS = ['✉️', '📌', '👥', '🔑', '🔗', '📞', '💼', '🧾', '📝', '💡', '⭐', '📁', '🏷️', '🛒', '📣', '🗓️', '💬', '🧩', '🎨', '⚙️', '🌐', '📊', '🏠', '❤️', '🤝', '🚀', '📦', '🧠', '💳', '📷', '🎯', ''];

function openTabEditor(tab) {
  const isNew = !tab;
  const teamOpen = S.vaults.team.unlocked;
  let chosenIcon = tab ? tab.icon || '' : '📌';
  let vault = tab ? tab.vault : 'personal';
  const count = tab ? itemsOf(tab.id).length : 0;

  showModal(`
    <h3>${isNew ? 'טאב חדש' : 'עריכת טאב'}</h3>
    <label class="lbl">שם<input class="t-name" maxlength="60" placeholder="למשל: נושאים ומיילים"></label>
    <div class="lbl-t">אייקון</div>
    <div class="emoji-grid">${EMOJIS.map((e) => `<button class="emoji" data-e="${e}" title="${e ? '' : 'בלי אייקון'}">${e || '∅'}</button>`).join('')}</div>
    ${isNew && teamOpen ? `
      <div class="lbl-t">מי רואה את הטאב?</div>
      <div class="seg"><button data-v="personal">${icon('lock')} רק אני</button><button data-v="team">${icon('users')} כל הצוות</button></div>` : ''}
    ${!isNew && tab.vault === 'team' ? `<p class="muted small">${icon('users')} טאב משותף לצוות</p>` : ''}
    <div class="err m-err"></div>
    <div class="m-actions">
      ${isNew ? '' : '<button class="danger m-del">מחיקה</button>'}
      <span class="spacer"></span>
      <button class="ghost m-cancel">ביטול</button>
      <button class="primary m-save">${isNew ? 'יצירה' : 'שמירה'}</button>
    </div>`, (m) => {
    $('.t-name', m).value = tab ? tab.name : '';
    const drawEmoji = () => $$('.emoji', m).forEach((b) => b.classList.toggle('on', b.dataset.e === chosenIcon));
    const drawSeg = () => $$('.seg button', m).forEach((b) => b.classList.toggle('on', b.dataset.v === vault));
    drawEmoji();
    drawSeg();
    $('.emoji-grid', m).onclick = (e) => { const b = e.target.closest('.emoji'); if (b) { chosenIcon = b.dataset.e; drawEmoji(); } };
    const seg = $('.seg', m);
    if (seg) seg.onclick = (e) => { const b = e.target.closest('button'); if (b) { vault = b.dataset.v; drawSeg(); } };
    $('.m-cancel', m).onclick = closeModal;
    const del = $('.m-del', m);
    if (del) {
      del.onclick = async () => {
        if (!del.dataset.sure) {
          del.dataset.sure = '1';
          del.textContent = count ? `למחוק גם ${count} פריטים? לחיצה נוספת` : 'בטוח? לחיצה נוספת';
          return;
        }
        const r = await api.call('data:deleteTab', { vault: tab.vault, id: tab.id });
        if (r.ok) { closeModal(); toast('הטאב נמחק'); } else $('.m-err', m).textContent = errText(r);
      };
    }
    $('.m-save', m).onclick = async () => {
      const name = $('.t-name', m).value.trim();
      if (!name) { $('.m-err', m).textContent = 'צריך לתת שם לטאב'; return; }
      const r = await api.call('data:saveTab', { vault, tab: { id: tab ? tab.id : null, name, icon: chosenIcon } });
      if (!r.ok) { $('.m-err', m).textContent = errText(r); return; }
      if (isNew) {
        activeTab = r.id;
        if (query) setQuery('');
      }
      closeModal();
    };
    $('.t-name', m).addEventListener('keydown', (e) => { if (e.key === 'Enter') $('.m-save', m).click(); });
  });
}

/* team unlock */
function openTeamUnlock() {
  showModal(`
    <h3>${icon('users')} פתיחת כספת הצוות</h3>
    <p class="muted small" dir="ltr">${esc(S.vaults.team.name || '')}</p>
    ${S.vaults.team.exists ? '' : `<p class="warn small">${icon('warn')}<span>${ERRORS.NOT_FOUND}</span></p>`}
    <label class="lbl">סיסמת צוות<input type="password" class="t-pw"></label>
    <label class="check"><input type="checkbox" class="remember" checked><span>לזכור בתוך הסרגל האישי שלי</span></label>
    <div class="err m-err"></div>
    <div class="m-actions"><button class="link-btn m-disc">ניתוק מכספת הצוות</button><span class="spacer"></span><button class="ghost m-cancel">ביטול</button><button class="primary m-ok">פתיחה</button></div>`, (m) => {
    $('.m-cancel', m).onclick = closeModal;
    $('.m-disc', m).onclick = () => confirmModal('ניתוק מכספת הצוות', 'הטאבים המשותפים יוסרו מהסרגל במחשב הזה. הקובץ המשותף עצמו לא נמחק.', 'ניתוק', () => api.call('vault:disconnect', { which: 'team' }), true);
    const go = async () => {
      const r = await api.call('vault:unlockTeam', { password: $('.t-pw', m).value, remember: $('.remember', m).checked });
      if (!r.ok) { $('.m-err', m).textContent = errText(r); shake(m); return; }
      closeModal();
      toast('כספת הצוות נפתחה');
    };
    $('.m-ok', m).onclick = go;
    $('.t-pw', m).addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  });
}

/* team connect */
function openTeamConnect() {
  showModal(setupHTML('team'), (m) => {
    bindSetup($('.setup', m), 'team', () => { closeModal(); toast('כספת הצוות מחוברת'); });
  }, 'tall');
}

/* change password */
function openChangePassword(which) {
  showModal(`
    <h3>${which === 'team' ? 'שינוי סיסמת צוות' : 'שינוי סיסמה ראשית'}</h3>
    ${which === 'team' ? `<p class="warn small">${icon('warn')}<span>אחרי השינוי, כל אנשי הצוות יצטרכו להקליד את הסיסמה החדשה.</span></p>` : ''}
    <label class="lbl">הסיסמה הנוכחית<input type="password" class="c-cur"></label>
    <label class="lbl">סיסמה חדשה<input type="password" class="c-new" placeholder="8 תווים לפחות"></label>
    <label class="lbl">שוב, לאימות<input type="password" class="c-new2"></label>
    <div class="err m-err"></div>
    <div class="m-actions"><span class="spacer"></span><button class="ghost m-cancel">ביטול</button><button class="primary m-ok">שינוי</button></div>`, (m) => {
    $('.m-cancel', m).onclick = closeModal;
    $('.m-ok', m).onclick = async () => {
      const cur = $('.c-cur', m).value;
      const n1 = $('.c-new', m).value;
      const n2 = $('.c-new2', m).value;
      if (n1.length < 8) { $('.m-err', m).textContent = ERRORS.WEAK_PASSWORD; return; }
      if (n1 !== n2) { $('.m-err', m).textContent = 'הסיסמאות לא זהות'; return; }
      const r = await api.call('vault:changePassword', { which, current: cur, next: n1 });
      if (!r.ok) { $('.m-err', m).textContent = errText(r); return; }
      closeModal();
      toast('הסיסמה שונתה');
    };
  });
}

/* open without a password on this computer — confirmed once with the current password */
function setNoPassword(on, done) {
  if (!on) {
    api.call('security:noPassword', { on: false }).then((r) => { if (r.ok) { S.security = { ...S.security, noPassword: false }; toast('הסרגל יבקש שוב סיסמה במחשב הזה'); } if (done) done(); });
    return;
  }
  showModal(`
    <h3>${icon('unlock')} פתיחה בלי סיסמה במחשב הזה</h3>
    <p class="muted small" style="margin:-6px 0 10px">כדי לאשר, מקלידים פעם אחת את הסיסמה הנוכחית. היא תישמר מוצפנת בכספת של המחשב הזה בלבד (${S.platform === 'darwin' ? 'Keychain' : 'Windows'}).</p>
    <label class="lbl">הסיסמה הנוכחית<input type="password" class="np-pw" autocomplete="current-password"></label>
    <div class="err m-err"></div>
    <div class="m-actions"><span class="spacer"></span><button class="ghost m-cancel">ביטול</button><button class="primary m-ok">אישור</button></div>`, (m) => {
    $('.m-cancel', m).onclick = () => { closeModal(); if (done) done(); };
    const ok = async () => {
      const r = await api.call('security:noPassword', { on: true, password: $('.np-pw', m).value });
      if (!r.ok) { $('.m-err', m).textContent = errText(r); shake(m); $('.np-pw', m).select(); return; }
      S.security = { ...S.security, noPassword: true };
      closeModal();
      toast('מעכשיו הסרגל ייפתח לבד במחשב הזה');
      if (done) done();
    };
    $('.m-ok', m).onclick = ok;
    $('.np-pw', m).addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); });
  });
}

/* switched this computer to home — offer (not force) to open it without a password */
function suggestNoPassword() {
  const sec = S.security || {};
  if (sec.noPassword || !sec.canRemember) return;
  showModal(`
    <h3>${icon('home')} המחשב עבר למצב בית</h3>
    <p class="muted" style="margin:-6px 0 12px">רוצה שבמחשב הזה הסרגל ייפתח בלי סיסמה?</p>
    <div class="m-actions"><span class="spacer"></span><button class="ghost m-no">לא, תודה</button><button class="primary m-yes">כן, בלי סיסמה</button></div>`, (m) => {
    $('.m-no', m).onclick = closeModal;
    $('.m-yes', m).onclick = () => setNoPassword(true);
  });
}

function reopenSettings() {
  const top = $('.modal', document)?.scrollTop || 0;
  closeModal();
  openSettings();
  const md = $('.modal', document);
  if (md) md.scrollTop = top;
}

/* settings */
function accelFromEvent(e) {
  const mac = S.platform === 'darwin';
  const mods = [];
  if (mac ? e.metaKey : e.ctrlKey) mods.push('CommandOrControl');
  if (mac && e.ctrlKey) mods.push('Control');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  const c = e.code;
  let key = null;
  if (/^Key[A-Z]$/.test(c)) key = c.slice(3);
  else if (/^Digit\d$/.test(c)) key = c.slice(5);
  else if (/^F\d{1,2}$/.test(c)) key = c;
  else if (c === 'Space') key = 'Space';
  else if (c.startsWith('Arrow')) key = c.slice(5);
  else if (['Backquote', 'Minus', 'Equal', 'Comma', 'Period', 'Slash', 'Semicolon', 'Quote', 'BracketLeft', 'BracketRight', 'Backslash'].includes(c)) {
    key = { Backquote: '`', Minus: '-', Equal: '=', Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Backslash: '\\' }[c];
  }
  if (!key || !mods.length) return null;
  return [...mods, key].join('+');
}

const TIME_OPTS = Array.from({ length: 38 }, (_, i) => clock(300 + i * 30)).map((t) => `<option value="${t}">${t}</option>`).join('');

function openSettings() {
  const c = S.config;
  const homePc = c.workPlace === 'home';
  const sec = S.security || {};
  const p = S.vaults.personal;
  const t = S.vaults.team;
  const lockOpts = [[5, '5 דקות'], [10, '10 דקות'], [15, '15 דקות'], [30, 'חצי שעה'], [60, 'שעה'], [240, '4 שעות'], [0, 'אף פעם']];

  showModal(`
    <h3>${icon('gear')} הגדרות</h3>

    <div class="sec">
      <h4>ידיות בצד המסך</h4>
      <div class="hrow"><i class="hdot" style="background:#7F77DD"></i><span>הסרגל (סגולה)<small>תמיד מוצגת</small></span><input type="checkbox" class="tg" checked disabled></div>
      <label class="hrow"><i class="hdot" style="background:#F29CBF"></i><span>המעקב (ורודה)<small>חודש · צ'קליסט · TIME BLOCKS · עבודות</small></span><input type="checkbox" class="tg s-tracker"></label>
      <label class="hrow"><i class="hdot" style="background:#9AC4F8"></i><span>היומן (כחולה)<small>ספרים · אימונים · למידה · תאריכים · משפטים</small></span><input type="checkbox" class="tg s-journal"></label>
      <p class="muted small">נשמר למחשב הזה בלבד. המידע לא נמחק, ואפשר להגיע לפאנלים גם בנקודות שבכותרת.</p>
    </div>

    <div class="sec">
      <h4>מראה</h4>
      <div class="set-row"><span>צד המסך</span>
        <div class="seg sm" data-k="side"><button data-v="right">ימין</button><button data-v="left">שמאל</button></div></div>
      <div class="set-row"><span>ערכת צבע</span>
        <div class="seg sm" data-k="theme"><button data-v="system">אוטומטי</button><button data-v="light">בהיר</button><button data-v="dark">כהה</button></div></div>
      <div class="set-row"><span>גובה הידית</span><input type="range" min="0" max="100" class="s-handle"></div>
      <div class="set-row"><span>רוחב הסרגל</span><input type="range" min="320" max="560" step="10" class="s-width"></div>
    </div>

    <div class="sec">
      <h4>קיצורי מקשים מכל מקום</h4>
      <div class="set-row"><span>חיפוש מהיר</span><input class="hotkey" data-k="hotkey" readonly title="לוחצים כאן ואז על צירוף המקשים הרצוי"></div>
      ${S.hotkeyOk ? '' : `<p class="warn small">${icon('warn')}<span>קיצור החיפוש תפוס על ידי תוכנה אחרת — כדאי לבחור צירוף אחר.</span></p>`}
      <div class="set-row"><span>מקלדת קיצורים</span><input class="hotkey" data-k="launcherHotkey" readonly title="לוחצים כאן ואז על צירוף המקשים הרצוי"></div>
      ${S.launcherHotkeyOk ? '' : `<p class="warn small">${icon('warn')}<span>קיצור המקלדת תפוס — כדאי לבחור צירוף אחר.</span></p>`}
      <div class="set-row"><span>פתק מהיר</span><input class="hotkey" data-k="quickNoteHotkey" readonly title="לוחצים כאן ואז על צירוף המקשים הרצוי"></div>
      <div class="set-row"><span>TIME BLOCK: השהיה / המשך</span><input class="hotkey" data-k="blockHotkey" readonly title="לוחצים כאן ואז על צירוף המקשים הרצוי"></div>
      ${S.blockHotkeyOk ? '' : `<p class="warn small">${icon('warn')}<span>קיצור ה-TIME BLOCK תפוס — כדאי לבחור צירוף אחר.</span></p>`}
      ${S.quickHotkeyOk ? '' : `<p class="warn small">${icon('warn')}<span>קיצור הפתק המהיר תפוס — כדאי לבחור צירוף אחר.</span></p>`}
      <p class="muted small">לוחצים על השדה ואז על הצירוף החדש (למשל Ctrl+Shift+K).</p>
    </div>

    <div class="sec">
      <h4>${icon('sun')} יום עבודה ותזכורות</h4>
      <div class="day-track set-place ${homePc ? 'home' : ''}"><span>המחשב הזה נספר כ־</span>
        <button class="pchip ${homePc ? 'home' : ''}" data-s="place">${icon(homePc ? 'home' : 'office')}${homePc ? 'בית' : 'משרד'}<span class="swap">${icon('swap')}</span></button></div>
      <div class="set-row ${homePc ? 'hidden' : ''}"><span>שעות</span><select class="s-ws inp-sm">${TIME_OPTS}</select> <span class="muted">עד</span> <select class="s-we inp-sm">${TIME_OPTS}</select></div>
      <div class="set-row ${homePc ? '' : 'hidden'}"><span>יעד עבודה ביום</span><select class="s-hg">${[4, 5, 6, 7, 8, 9, 10].map((h) => `<option value="${h * 60}">${h} שעות</option>`).join('')}</select></div>
      ${homePc ? '<p class="muted small" style="margin:-2px 0 6px">בלי שעות התחלה וסוף — נספר כל רגע של פעילות, מתי שעובדים.</p>' : ''}
      <div class="set-row"><span>ימים</span><div class="days">${DOW.map((d, i) => `<button class="day-b" data-d="${i}">${d}</button>`).join('')}</div></div>
      <label class="check"><input type="checkbox" class="s-hourly"><span>${homePc ? 'התראה על כל שעת עבודה שהושלמה <small>"עבדת 3 שעות מתוך 8"</small>' : 'התראה בכל שעה עגולה <small>"שעה 3 מתוך 8 הושלמה"</small>'}</span></label>
      <label class="check"><input type="checkbox" class="s-confetti"><span>קונפטי בסוף היום 🎉 <small>${homePc ? 'כשמשלימים את יעד השעות' : 'בסוף שעות העבודה'} · פעם אחת ביום</small></span></label>
      <label class="check"><input type="checkbox" class="s-water"><span>תזכורת לשתות מים</span></label>
      <div class="set-row"><span>כל כמה זמן</span><select class="s-wm">${homePc
        ? '<option value="45">45 דקות של עבודה</option><option value="60">שעה של עבודה</option><option value="90">שעה וחצי של עבודה</option><option value="120">שעתיים של עבודה</option>'
        : '<option value="45">45 דקות</option><option value="60">שעה (יחד עם התראת השעה)</option><option value="90">שעה וחצי</option><option value="120">שעתיים</option>'}</select></div>
      <div class="set-row"><span>יעד כוסות ביום</span><select class="s-wg">${[4, 5, 6, 7, 8, 9, 10, 12].map((n) => `<option value="${n}">${n}</option>`).join('')}</select></div>
      <div class="btns"><button class="ghost" data-s="test-toast">${icon('bell')} איך זה ייראה</button></div>
    </div>

    <div class="sec">
      <h4>${icon('clock')} מעקב שעות</h4>
      <label class="check"><input type="checkbox" class="s-track"><span>מעקב שעות פועל <small>נמדד רק אם יש פעילות עכבר/מקלדת — לא אילו תוכנות או אתרים</small></span></label>
      <div class="set-row"><span>הפסקה אחרי</span><select class="s-break"><option value="5">5 דקות בלי פעילות</option><option value="10">10 דקות בלי פעילות</option><option value="15">15 דקות בלי פעילות</option></select></div>
      ${homePc ? '<p class="muted small" style="margin:-2px 0 6px">בבית: עצירה קצרה מזה נספרת כעבודה, וארוכה ממנה היא הפסקה ולא נספרת.</p>' : ''}
      <div class="lbl-t" style="margin:6px 0 4px">מתחת לגרף השבוע</div>
      <label class="check"><input type="checkbox" class="s-avgw"><span>ממוצע עבודה ליום</span></label>
      <label class="check"><input type="checkbox" class="s-avgb"><span>ממוצע הפסקות ליום</span></label>
      <div class="btns"><button class="ghost" data-s="clear-activity">${icon('x')} מחיקת היסטוריית שעות</button></div>
    </div>

    <div class="sec">
      <h4>${icon('lock')} אבטחה</h4>
      ${sec.canRemember || sec.noPassword ? `<label class="hrow"><span>פתיחה בלי סיסמה במחשב הזה<small>${sec.noPassword ? 'הסרגל נפתח לבד כשהמחשב נדלק' : 'הסרגל ייפתח לבד כשהמחשב נדלק'}</small></span><input type="checkbox" class="tg s-nopw" ${sec.noPassword ? 'checked' : ''}></label>` : ''}
      ${sec.noPassword ? `
      <div class="set-row"><span class="muted">נעילה אוטומטית</span><span class="muted small">כבויה במחשב הזה</span></div>
      <p class="warn small">${icon('warn')}<span>מי שיושב מול המחשב הזה כשהוא פתוח רואה את כל הסרגל, כולל סיסמאות ששמרת בו. ההגנה היא הסיסמה של המחשב עצמו. הקובץ בדרייב נשאר מוצפן.</span></p>` : `
      <div class="set-row"><span>נעילה אוטומטית אחרי חוסר שימוש במחשב</span>
        <select class="s-lock">${lockOpts.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></div>
      <p class="muted small">הסרגל ננעל גם כשהמחשב ננעל או נכנס למצב שינה.</p>`}
    </div>

    <div class="sec">
      <h4>${icon('file')} הסרגל האישי</h4>
      <div class="path">${esc(p.path || '')}</div>
      <div class="btns">
        <button class="ghost" data-s="pw-personal">${icon('key')} שינוי סיסמה</button>
        <button class="ghost" data-s="backup-personal">${icon('save')} גיבוי לקובץ</button>
        <button class="ghost" data-s="reveal-personal">${icon('folder')} הצגה בתיקייה</button>
      </div>
    </div>

    <div class="sec">
      <h4>${icon('users')} כספת צוות</h4>
      ${t.configured ? `
        <div class="path">${esc(t.path || '')}</div>
        <div class="set-row"><span>מצב</span><span class="pill">${t.unlocked ? 'מחוברת ופתוחה' : 'נעולה'}</span></div>
        <div class="btns">
          ${t.unlocked ? `<button class="ghost" data-s="pw-team">${icon('key')} שינוי סיסמת צוות</button><button class="ghost" data-s="backup-team">${icon('save')} גיבוי</button>` : `<button class="ghost" data-s="unlock-team">${icon('unlock')} פתיחה</button>`}
          <button class="ghost" data-s="reveal-team">${icon('folder')} הצגה בתיקייה</button>
          <button class="ghost" data-s="disc-team">${icon('logout')} ניתוק</button>
        </div>` : `
        <p class="muted small">טאבים שכל הצוות רואה — בקובץ מוצפן נפרד עם סיסמת צוות.</p>
        <button class="ghost" data-s="connect-team">${icon('plus')} חיבור כספת צוות</button>`}
    </div>

    <div class="sec">
      <h4>כללי</h4>
      <label class="check"><input type="checkbox" class="s-login"><span>הפעלה אוטומטית כשהמחשב נדלק</span></label>
      <div class="set-row"><span class="muted small">גרסה ${esc(S.version)}</span><button class="link-btn" data-s="quit">יציאה מהסרגל</button></div>
    </div>

    <div class="m-actions"><span class="spacer"></span><button class="primary m-close">סגירה</button></div>`, (m) => {
    const set = (patch) => api.call('config:set', { patch });
    const drawSeg = () => $$('.seg[data-k]', m).forEach((sg) => $$('button', sg).forEach((b) => b.classList.toggle('on', b.dataset.v === S.config[sg.dataset.k])));
    drawSeg();
    $$('.seg[data-k]', m).forEach((sg) => {
      sg.onclick = async (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        await set({ [sg.dataset.k]: b.dataset.v });
        drawSeg();
      };
    });
    const hY = $('.s-handle', m);
    hY.value = Math.round((c.handleY || 0) * 100);
    hY.onchange = () => set({ handleY: Number(hY.value) / 100 });
    const w = $('.s-width', m);
    w.value = c.width;
    w.onchange = () => set({ width: Number(w.value) });
    const nopw = $('.s-nopw', m);
    if (nopw) nopw.onchange = () => { const want = nopw.checked; nopw.checked = !want; setNoPassword(want, () => reopenSettings()); };
    const lk = $('.s-lock', m) || { set value(_v) { /* hidden on a computer that opens without a password */ } };
    lk.value = String(c.autoLockMinutes);
    lk.onchange = () => set({ autoLockMinutes: Number(lk.value) });
    const lg = $('.s-login', m);
    lg.checked = !!c.launchAtLogin;
    lg.onchange = () => set({ launchAtLogin: lg.checked });
    const tk = $('.s-tracker', m);
    tk.checked = c.trackerEnabled !== false;
    tk.onchange = () => set({ trackerEnabled: tk.checked });
    const jk = $('.s-journal', m);
    jk.checked = c.journalEnabled !== false;
    jk.onchange = () => set({ journalEnabled: jk.checked });

    // office / home for this computer — the section above changes with it, so reopen the settings
    $('[data-s="place"]', m).onclick = async () => {
      const wp = S.config.workPlace === 'home' ? 'office' : 'home';
      await set({ workPlace: wp });
      S.config.workPlace = wp;
      const top = $('.modal', document)?.scrollTop || 0;
      closeModal();
      openSettings();
      const md = $('.modal', document);
      if (md) md.scrollTop = top;
      if (mode === 'day') renderDay();
      renderWorkday();
      if (wp === 'home') suggestNoPassword();
    };
    const hg = $('.s-hg', m);
    hg.value = String(c.homeGoal || 480);
    hg.onchange = () => set({ homeGoal: Number(hg.value) });

    const ws = $('.s-ws', m);
    const we = $('.s-we', m);
    ws.value = c.workStart;
    we.value = c.workEnd;
    ws.onchange = () => { if (ws.value < we.value) set({ workStart: ws.value }); else { ws.value = S.config.workStart; toast('שעת ההתחלה צריכה להיות לפני הסיום', 'warn'); } };
    we.onchange = () => { if (we.value > ws.value) set({ workEnd: we.value }); else { we.value = S.config.workEnd; toast('שעת הסיום צריכה להיות אחרי ההתחלה', 'warn'); } };
    const drawDays = () => $$('.day-b', m).forEach((b) => b.classList.toggle('on', (S.config.workDays || []).includes(Number(b.dataset.d))));
    drawDays();
    $('.days', m).onclick = async (e) => {
      const b = e.target.closest('.day-b');
      if (!b) return;
      const d = Number(b.dataset.d);
      const cur = S.config.workDays || [];
      await set({ workDays: cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d] });
      drawDays();
    };
    const bindCheck = (sel, key) => { const el = $(sel, m); el.checked = !!c[key]; el.onchange = () => set({ [key]: el.checked }); };
    bindCheck('.s-hourly', 'hourlyNotify');
    bindCheck('.s-water', 'waterReminder');
    const cf = $('.s-confetti', m);
    cf.checked = c.confetti !== false;
    // turning it on shows it once, so you see what you get
    cf.onchange = async () => { await set({ confetti: cf.checked }); if (cf.checked) api.call('confetti:show'); };
    bindCheck('.s-track', 'trackEnabled');
    for (const [sel, key] of [['.s-avgw', 'avgWork'], ['.s-avgb', 'avgBreaks']]) {
      const el = $(sel, m);
      el.checked = c[key] !== false;
      el.onchange = async () => { await set({ [key]: el.checked }); renderDay(); };
    }
    const bindSel = (sel, key) => { const el = $(sel, m); el.value = String(c[key]); el.onchange = () => set({ [key]: Number(el.value) }); };
    bindSel('.s-wm', 'waterMinutes');
    bindSel('.s-wg', 'waterGoal');
    bindSel('.s-break', 'breakMinutes');

    $$('.hotkey', m).forEach((hk) => {
      const k = hk.dataset.k;
      const label = () => ({ hotkey: S.hotkeyLabel, launcherHotkey: S.launcherHotkeyLabel, quickNoteHotkey: S.quickHotkeyLabel, blockHotkey: S.blockHotkeyLabel }[k]) || '—';
      hk.value = label();
      hk.addEventListener('focus', () => { hk.value = 'לחצו על הצירוף…'; });
      hk.addEventListener('blur', () => { hk.value = label(); });
      hk.addEventListener('keydown', async (e) => {
        e.preventDefault();
        if (e.key === 'Escape') { hk.blur(); return; }
        const acc = accelFromEvent(e);
        if (!acc) return;
        await set({ [k]: acc });
        const r = await api.call('state:get');
        S = r.state;
        hk.blur();
        const ok = { hotkey: S.hotkeyOk, launcherHotkey: S.launcherHotkeyOk, quickNoteHotkey: S.quickHotkeyOk, blockHotkey: S.blockHotkeyOk }[k];
        toast(ok ? `הקיצור עודכן: ${label()}` : 'הקיצור תפוס — נסו צירוף אחר', ok ? 'ok' : 'warn');
      });
    });

    m.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-s]');
      if (!b) return;
      const a = b.dataset.s;
      if (a === 'pw-personal') openChangePassword('personal');
      if (a === 'pw-team') openChangePassword('team');
      if (a === 'backup-personal' || a === 'backup-team') {
        const r = await api.call('vault:backup', { which: a.endsWith('team') ? 'team' : 'personal' });
        if (r.ok && r.saved) toast('הגיבוי נשמר');
      }
      if (a === 'reveal-personal') api.call('vault:reveal', { which: 'personal' });
      if (a === 'reveal-team') api.call('vault:reveal', { which: 'team' });
      if (a === 'connect-team') openTeamConnect();
      if (a === 'test-toast') api.call('toast:test', { kind: 'hour' });
      if (a === 'clear-activity') confirmModal('מחיקת היסטוריית שעות', 'כל נתוני השעות, ההפסקות והמים יימחקו — בכל המחשבים. אי אפשר לשחזר.', 'מחיקה', async () => { await api.call('activity:clear'); toast('היסטוריית השעות נמחקה'); }, true);
      if (a === 'unlock-team') openTeamUnlock();
      if (a === 'disc-team') confirmModal('ניתוק מכספת הצוות', 'הטאבים המשותפים יוסרו מהסרגל במחשב הזה. הקובץ המשותף עצמו לא נמחק.', 'ניתוק', () => api.call('vault:disconnect', { which: 'team' }), true);
      if (a === 'quit') confirmModal('יציאה מהסרגל', 'הסרגל ייסגר עד ההפעלה הבאה של המחשב (או עד שתפתחו אותו שוב).', 'יציאה', () => api.call('app:quit'), true);
    });
    $('.m-close', m).onclick = closeModal;
  }, 'tall');
}
