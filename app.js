(function () {
  'use strict';

  const API = (window.CBT_CONFIG && window.CBT_CONFIG.API_URL || '').trim();
  const DEFAULT_LABELS = ['עיוותי חשיבה', 'ספרים מומלצים', 'שירים', 'משחקים', 'מצגות', 'דיבור חיובי'];
  const MAX_MB = 30;
  const CACHE_KEY = 'cbt.cache.v2';
  const TOKEN_KEY = 'cbt.token';
  const EMAIL_KEY = 'cbt.email';

  const $ = (id) => document.getElementById(id);
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (_) {} },
    del(k) { try { localStorage.removeItem(k); } catch (_) {} },
  };
  const state = {
    token: store.get(TOKEN_KEY) || '',
    docs: [],
    labels: DEFAULT_LABELS.slice(),
    selected: new Set(),
    matchAll: true,
    q: '',
    loaded: false,
    pick: new Set(),
    src: 'file',
    loginEmail: store.get(EMAIL_KEY) || '',
  };

  /* ---------- utils ---------- */
  const norm = (s) => String(s || '').toLowerCase()
    .replace(/[֑-ׇ]/g, '') // ניקוד
    .replace(/[״"׳']/g, '')
    .replace(/\s+/g, ' ').trim();

  const hay = (d) => norm([d.title, d.description, d.uploader, d.fileName, (d.labels || []).join(' ')].join(' '));

  function hue(label) {
    let h = 0;
    for (const ch of label) h = (h * 31 + ch.codePointAt(0)) % 360;
    return (h * 7) % 360;
  }

  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'style') n.style.cssText = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid.nodeType ? kid : String(kid));
    return n;
  }

  function svg(path) {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('aria-hidden', 'true');
    s.innerHTML = path;
    return s;
  }

  const fmtDate = (iso) => {
    const d = new Date(iso);
    return isNaN(d) ? '' : d.toLocaleDateString('he-IL', { day: 'numeric', month: 'short', year: 'numeric' });
  };
  const fmtSize = (b) => !b ? '' : b < 1024 * 1024 ? Math.max(1, Math.round(b / 1024)) + 'KB' : (b / 1024 / 1024).toFixed(1) + 'MB';
  const cleanLabel = (v) => String(v || '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);

  function typeBadge(doc) {
    if (doc.kind === 'link') {
      if (/youtu\.?be/i.test(doc.url)) return svg('<path d="M4 7.5c0-1.4 1.1-2.5 2.5-2.5h11C18.9 5 20 6.1 20 7.5v9c0 1.4-1.1 2.5-2.5 2.5h-11C5.1 19 4 17.9 4 16.5z"/><path d="m10 9 5 3-5 3z"/>');
      return svg('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>');
    }
    const ext = (doc.fileName.split('.').pop() || '').toUpperCase();
    if (ext && ext.length <= 4 && ext !== doc.fileName.toUpperCase()) return ext;
    return svg('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>');
  }

  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
  }

  function busy(btn, on, text) {
    btn.disabled = on;
    btn.classList.toggle('busy', on);
    if (text) btn.querySelector('.lbl').textContent = text;
  }

  /* ---------- API ---------- */
  class AuthError extends Error {}

  async function api(action, body) {
    let res;
    try {
      // text/plain כדי להימנע מבקשת preflight שחסומה ב-Apps Script
      res = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(Object.assign({ action, token: state.token }, body || {})),
      });
    } catch (_) {
      throw new Error('אין חיבור לשרת. כדאי לבדוק את האינטרנט ולנסות שוב.');
    }
    const data = await res.json();
    if (data.authError) {
      logout(true);
      throw new AuthError(data.error || 'צריך להתחבר מחדש');
    }
    if (!data.ok) throw new Error(data.error || 'משהו השתבש');
    return data;
  }

  /* ---------- login ---------- */
  function showLogin() {
    $('app').hidden = true;
    $('topActions').hidden = true;
    $('login').hidden = false;
    $('emailForm').hidden = false;
    $('otpForm').hidden = true;
    $('loginEmail').value = state.loginEmail;
    loginMsg('');
    setTimeout(() => $('loginEmail').focus({ preventScroll: true }), 0);
  }

  function showApp() {
    $('login').hidden = true;
    $('app').hidden = false;
    $('topActions').hidden = false;
    $('logoutBtn').title = 'יציאה (' + state.loginEmail + ')';
  }

  function loginMsg(msg, ok) {
    const m = $('loginMsg');
    m.textContent = msg;
    m.hidden = !msg;
    m.classList.toggle('ok', !!ok);
  }

  async function sendCode(e) {
    e.preventDefault();
    const email = $('loginEmail').value.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return loginMsg('צריך להזין כתובת מייל תקינה.');
    const btn = $('sendCodeBtn');
    busy(btn, true, 'שולח…');
    loginMsg('');
    try {
      await api('requestLogin', { email });
      state.loginEmail = email;
      store.set(EMAIL_KEY, email);
      $('otpEmail').textContent = email;
      $('emailForm').hidden = true;
      $('otpForm').hidden = false;
      $('loginOtp').value = '';
      loginMsg('שלחנו קוד בן 6 ספרות למייל. כדאי לבדוק גם בתיקיית הספאם.', true);
      $('loginOtp').focus();
    } catch (err) {
      loginMsg(err.message);
    } finally {
      busy(btn, false, 'שליחת קוד');
    }
  }

  async function verifyCode(e) {
    e.preventDefault();
    const otp = $('loginOtp').value.replace(/\D/g, '');
    if (otp.length !== 6) return loginMsg('הקוד צריך להיות 6 ספרות.');
    const btn = $('verifyBtn');
    busy(btn, true, 'נכנס…');
    loginMsg('');
    try {
      const data = await api('verifyLogin', { email: state.loginEmail, otp });
      state.token = data.token;
      store.set(TOKEN_KEY, data.token);
      showApp();
      load();
    } catch (err) {
      loginMsg(err.message);
    } finally {
      busy(btn, false, 'כניסה');
    }
  }

  function logout(expired) {
    const token = state.token;
    state.token = '';
    state.docs = [];
    state.loaded = false;
    store.del(TOKEN_KEY);
    store.del(CACHE_KEY);
    if (!expired && token) {
      fetch(API, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'logout', token }) }).catch(() => {});
    }
    if ($('uploadDlg').open) $('uploadDlg').close();
    if ($('labelsDlg').open) $('labelsDlg').close();
    $('list').replaceChildren();
    showLogin();
    if (expired) loginMsg('צריך להתחבר מחדש.');
  }

  /* ---------- data ---------- */
  function mergeLabels(list) {
    const seen = new Set();
    const out = [];
    for (const l of list || []) {
      const v = String(l || '').trim();
      if (v && !seen.has(v)) { seen.add(v); out.push(v); }
    }
    return out;
  }

  function applyData(data) {
    state.docs = (data.docs || []).map((d) => Object.assign(d, { _hay: hay(d) }));
    state.labels = mergeLabels(data.labels);
    for (const l of [...state.selected]) if (!state.labels.includes(l)) state.selected.delete(l);
    state.loaded = true;
    render();
  }

  function saveCache() {
    store.set(CACHE_KEY, JSON.stringify({ docs: state.docs.map(({ _hay, ...d }) => d), labels: state.labels }));
  }

  async function load() {
    try {
      const cached = JSON.parse(store.get(CACHE_KEY) || 'null');
      if (cached && cached.docs) applyData(cached);
    } catch (_) { /* ignore */ }
    if (!state.loaded) renderSkeleton();

    try {
      const data = await api('list');
      applyData(data);
      saveCache();
      $('notice').hidden = true;
    } catch (err) {
      if (err instanceof AuthError) return;
      console.error(err);
      showNotice(state.docs.length ? 'לא הצלחנו לרענן את הרשימה – מוצגת הגרסה השמורה האחרונה.' : err.message);
      state.loaded = true;
      render();
    }
  }

  function showNotice(msg) { const n = $('notice'); n.textContent = msg; n.hidden = false; }

  /* ---------- filtering ---------- */
  function filtered() {
    const words = norm(state.q).split(' ').filter(Boolean);
    const sel = [...state.selected];
    return state.docs.filter((d) => {
      if (sel.length) {
        const has = (l) => d.labels.includes(l);
        if (state.matchAll ? !sel.every(has) : !sel.some(has)) return false;
      }
      return words.every((w) => d._hay.includes(w));
    });
  }

  function labelCounts() {
    const c = new Map();
    for (const d of state.docs) for (const l of d.labels) c.set(l, (c.get(l) || 0) + 1);
    return c;
  }

  /* ---------- render ---------- */
  function chip(label, pressed, onclick, extra) {
    return el('button', {
      type: 'button', class: 'chip' + (extra && extra.cls ? ' ' + extra.cls : ''),
      'aria-pressed': pressed ? 'true' : 'false',
      'aria-label': extra && extra.aria, style: '--h:' + hue(label), onclick,
    }, label, extra && extra.count != null ? el('span', { class: 'n' }, extra.count) : null, extra && extra.x ? el('span', { class: 'x', 'aria-hidden': 'true' }, '×') : null);
  }

  function renderFilters() {
    const counts = labelCounts();
    $('filterChips').replaceChildren(...state.labels.map((l) => chip(l, state.selected.has(l), () => toggleFilter(l), { count: counts.get(l) || 0 })));
    $('clearFilters').hidden = !state.selected.size && !state.q;
    $('modeWrap').hidden = state.selected.size < 2;
    $('modeBtn').textContent = state.matchAll ? 'כל התוויות שנבחרו' : 'לפחות אחת מהתוויות';
  }

  function toggleFilter(l) {
    state.selected.has(l) ? state.selected.delete(l) : state.selected.add(l);
    render();
  }

  function card(d) {
    const metaBits = [d.uploader && ('הועלה ע"י ' + d.uploader), fmtDate(d.date), fmtSize(d.size)].filter(Boolean);
    const openTxt = d.kind === 'link' ? 'מעבר לקישור' : 'פתיחת הקובץ';
    return el('article', { class: 'card' },
      el('div', { class: 'card-head' },
        el('div', { class: 'ftype' }, typeBadge(d)),
        el('div', { style: 'min-width:0' },
          el('h3', null, el('a', { href: d.url, target: '_blank', rel: 'noopener' }, d.title)),
          metaBits.length ? el('div', { class: 'meta' }, metaBits.join(' · ')) : null,
        ),
      ),
      d.description ? el('p', { class: 'desc' }, d.description) : null,
      d.labels.length ? el('div', { class: 'chips' }, d.labels.map((l) => chip(l, state.selected.has(l), () => toggleFilter(l)))) : null,
      el('div', { class: 'card-tools' },
        el('a', { class: 'open', href: d.url, target: '_blank', rel: 'noopener' },
          openTxt, svg('<path d="M14 5h5v5M19 5l-8 8M10 5H6a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-4"/>')),
        el('button', { type: 'button', class: 'edit-labels', onclick: () => openDocLabels(d) },
          svg('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>'), 'עריכת תוויות'),
      ),
    );
  }

  function render() {
    renderFilters();
    if (!state.loaded) return;
    const list = filtered();
    $('list').replaceChildren(...list.map(card));
    const total = state.docs.length;
    $('count').textContent = total
      ? (list.length === total ? total + ' חומרים' : 'נמצאו ' + list.length + ' מתוך ' + total)
      : '';
    const empty = $('empty');
    if (!list.length) {
      empty.hidden = false;
      empty.textContent = total ? 'לא נמצאו חומרים שמתאימים לחיפוש. אפשר לנקות את הסינון או לנסות מילה אחרת.' : 'עוד אין חומרים במאגר. אפשר להיות הראשונים להעלות!';
    } else empty.hidden = true;
  }

  function renderSkeleton() {
    $('list').replaceChildren(...Array.from({ length: 6 }, () => el('div', { class: 'skel' })));
  }

  /* ---------- upload dialog ---------- */
  const dlg = $('uploadDlg');

  function renderPick() {
    $('pickChips').replaceChildren(...state.labels.map((l) => chip(l, state.pick.has(l), () => {
      state.pick.has(l) ? state.pick.delete(l) : state.pick.add(l);
      renderPick();
    })));
  }

  function setSrc(src) {
    state.src = src;
    document.querySelectorAll('.seg button').forEach((b) => {
      const on = b.dataset.src === src;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $('srcFile').hidden = src !== 'file';
    $('srcLink').hidden = src !== 'link';
  }

  function openUpload() {
    $('fName').value = store.get('cbt.name') || '';
    state.pick = new Set(state.selected);
    renderPick();
    formMsg('');
    dlg.showModal();
    $('fTitle').focus({ preventScroll: true });
  }

  function resetForm() {
    $('fFile').value = '';
    $('fileLabel').textContent = 'בחירת קובץ';
    $('fLink').value = '';
    $('fTitle').value = '';
    $('fDesc').value = '';
    $('fNewLabel').value = '';
    state.pick = new Set();
    setSrc('file');
  }

  function formMsg(msg) { const m = $('formMsg'); m.textContent = msg; m.hidden = !msg; if (msg) m.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }

  function addNewLabel() {
    const v = cleanLabel($('fNewLabel').value);
    if (!v) return;
    if (!state.labels.includes(v)) state.labels.push(v);
    state.pick.add(v);
    $('fNewLabel').value = '';
    renderPick();
  }

  function readBase64(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1] || '');
      r.onerror = () => reject(new Error('לא הצלחנו לקרוא את הקובץ'));
      r.readAsDataURL(file);
    });
  }

  async function submit(e) {
    e.preventDefault();
    addNewLabel();
    const file = $('fFile').files[0];
    const link = $('fLink').value.trim();
    const title = $('fTitle').value.trim() || (file ? file.name.replace(/\.[^.]+$/, '') : '');

    if (state.src === 'file' && !file) return formMsg('צריך לבחור קובץ.');
    if (state.src === 'file' && file.size > MAX_MB * 1024 * 1024) return formMsg('הקובץ גדול מ-' + MAX_MB + 'MB. אפשר להעלות אותו ל-Drive ולשתף כקישור.');
    if (state.src === 'link' && !/^https?:\/\/\S+$/i.test(link)) return formMsg('הקישור צריך להתחיל ב-https://');
    if (!title) { formMsg('צריך לתת כותרת.'); $('fTitle').focus(); return; }
    if (!state.pick.size) return formMsg('צריך לבחור לפחות תווית אחת.');

    const btn = $('submitBtn');
    busy(btn, true, state.src === 'file' ? 'מעלה…' : 'שומר…');
    formMsg('');

    try {
      const body = {
        title,
        description: $('fDesc').value.trim(),
        uploader: $('fName').value.trim(),
        labels: [...state.pick],
      };
      if (state.src === 'file') body.file = { name: file.name, type: file.type || 'application/octet-stream', data: await readBase64(file) };
      else body.link = link;

      const data = await api('upload', body);
      store.set('cbt.name', body.uploader);
      const d = data.doc;
      d._hay = hay(d);
      state.docs.unshift(d);
      state.labels = mergeLabels([...state.labels, ...d.labels]);
      saveCache();
      resetForm();
      dlg.close();
      render();
      toast('“' + d.title + '” נוסף למאגר');
    } catch (err) {
      if (!(err instanceof AuthError)) formMsg(err.message);
    } finally {
      busy(btn, false, 'העלאה');
    }
  }

  /* ---------- labels dialog: per document, or manage all ---------- */
  const ldlg = $('labelsDlg');
  const lstate = { mode: 'doc', doc: null, pick: new Set(), add: [], del: new Set() };

  function lblMsg(msg) { const m = $('lblMsg'); m.textContent = msg; m.hidden = !msg; }

  function renderLblChips() {
    const box = $('lblChips');
    box.classList.toggle('manage', lstate.mode === 'manage');
    if (lstate.mode === 'doc') {
      const all = mergeLabels([...state.labels, ...lstate.pick]);
      box.replaceChildren(...all.map((l) => chip(l, lstate.pick.has(l), () => {
        lstate.pick.has(l) ? lstate.pick.delete(l) : lstate.pick.add(l);
        renderLblChips();
      })));
    } else {
      const counts = labelCounts();
      const all = mergeLabels([...state.labels, ...lstate.add]);
      box.replaceChildren(...all.map((l) => {
        const del = lstate.del.has(l);
        const n = counts.get(l) || 0;
        return chip(l, false, () => {
          del ? lstate.del.delete(l) : lstate.del.add(l);
          renderLblChips();
        }, { x: !del, cls: del ? 'del' : '', count: n || null, aria: (del ? 'ביטול מחיקה של ' : 'מחיקת התווית ') + l });
      }));
      const n = lstate.del.size;
      $('lblSave').querySelector('.lbl').textContent = n ? 'שמירה (מחיקת ' + n + ')' : 'שמירה';
    }
  }

  function openDocLabels(d) {
    lstate.mode = 'doc';
    lstate.doc = d;
    lstate.pick = new Set(d.labels);
    $('lblTitle').textContent = 'תוויות של החומר';
    $('lblIntro').textContent = '“' + d.title + '” – לוחצים על תווית כדי להוסיף או להוריד אותה.';
    $('lblSave').querySelector('.lbl').textContent = 'שמירה';
    $('lblNew').value = '';
    lblMsg('');
    renderLblChips();
    ldlg.showModal();
  }

  function openManage() {
    lstate.mode = 'manage';
    lstate.add = [];
    lstate.del = new Set();
    $('lblTitle').textContent = 'ניהול תוויות';
    $('lblIntro').textContent = 'אפשר להוסיף תוויות חדשות, או ללחוץ על תווית כדי למחוק אותה. מחיקה מורידה את התווית מכל החומרים.';
    $('lblNew').value = '';
    lblMsg('');
    renderLblChips();
    ldlg.showModal();
  }

  function lblAddNew() {
    const v = cleanLabel($('lblNew').value);
    if (!v) return;
    $('lblNew').value = '';
    if (lstate.mode === 'doc') lstate.pick.add(v);
    else if (!state.labels.includes(v) && !lstate.add.includes(v)) lstate.add.push(v);
    else lstate.del.delete(v);
    renderLblChips();
  }

  async function saveLabels(e) {
    e.preventDefault();
    lblAddNew();
    const btn = $('lblSave');
    lblMsg('');
    try {
      if (lstate.mode === 'doc') {
        if (!lstate.pick.size) return lblMsg('צריך להשאיר לפחות תווית אחת.');
        busy(btn, true, 'שומר…');
        const data = await api('updateLabels', { id: lstate.doc.id, labels: [...lstate.pick] });
        lstate.doc.labels = data.labels;
        lstate.doc._hay = hay(lstate.doc);
        state.labels = mergeLabels([...state.labels, ...data.labels]);
        toast('התוויות עודכנו');
      } else {
        if (!lstate.add.length && !lstate.del.size) { ldlg.close(); return; }
        busy(btn, true, 'שומר…');
        for (const l of lstate.add) if (!lstate.del.has(l)) await api('addLabel', { label: l });
        for (const l of lstate.del) {
          if (lstate.add.includes(l)) continue;
          await api('deleteLabel', { label: l });
          state.labels = state.labels.filter((x) => x !== l);
          state.selected.delete(l);
          for (const d of state.docs) {
            if (d.labels.includes(l)) { d.labels = d.labels.filter((x) => x !== l); d._hay = hay(d); }
          }
        }
        state.labels = mergeLabels([...state.labels, ...lstate.add.filter((l) => !lstate.del.has(l))]);
        toast('התוויות עודכנו');
      }
      saveCache();
      ldlg.close();
      render();
    } catch (err) {
      if (!(err instanceof AuthError)) lblMsg(err.message);
    } finally {
      busy(btn, false);
      if (lstate.mode === 'doc') btn.querySelector('.lbl').textContent = 'שמירה';
    }
  }

  /* ---------- wire up ---------- */
  let qTimer;
  $('q').addEventListener('input', (e) => {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => { state.q = e.target.value; render(); }, 120);
  });
  $('clearFilters').addEventListener('click', () => {
    state.selected.clear(); state.q = ''; $('q').value = ''; render();
  });
  $('modeBtn').addEventListener('click', () => { state.matchAll = !state.matchAll; render(); });
  $('manageLabels').addEventListener('click', openManage);

  $('emailForm').addEventListener('submit', sendCode);
  $('otpForm').addEventListener('submit', verifyCode);
  $('backToEmail').addEventListener('click', () => { $('otpForm').hidden = true; $('emailForm').hidden = false; loginMsg(''); $('loginEmail').focus(); });
  $('loginOtp').addEventListener('input', (e) => {
    e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6);
    if (e.target.value.length === 6) $('otpForm').requestSubmit();
  });
  $('logoutBtn').addEventListener('click', () => logout(false));

  $('openUpload').addEventListener('click', openUpload);
  $('closeUpload').addEventListener('click', () => dlg.close());
  $('cancelUpload').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  $('uploadForm').addEventListener('submit', submit);
  $('addLabel').addEventListener('click', addNewLabel);
  $('fNewLabel').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addNewLabel(); } });
  document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => setSrc(b.dataset.src)));

  $('closeLabels').addEventListener('click', () => ldlg.close());
  $('lblCancel').addEventListener('click', () => ldlg.close());
  ldlg.addEventListener('click', (e) => { if (e.target === ldlg) ldlg.close(); });
  $('labelsForm').addEventListener('submit', saveLabels);
  $('lblAdd').addEventListener('click', lblAddNew);
  $('lblNew').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); lblAddNew(); } });

  $('fFile').addEventListener('change', () => {
    const f = $('fFile').files[0];
    $('fileLabel').textContent = f ? f.name + ' (' + fmtSize(f.size) + ')' : 'בחירת קובץ';
    if (f && !$('fTitle').value.trim()) $('fTitle').value = f.name.replace(/\.[^.]+$/, '');
  });
  const drop = $('srcFile');
  ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, () => drop.classList.add('over')));
  ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, () => drop.classList.remove('over')));

  if (!API) {
    $('login').hidden = false;
    $('emailForm').hidden = true;
    loginMsg('האתר עוד לא מחובר לשרת (config.js).');
  } else if (state.token) {
    showApp();
    load();
  } else {
    showLogin();
  }
})();
