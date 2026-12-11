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
    set(k, v) { try { localStorage.setItem(k, v); return true; } catch (_) { return false; } },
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
    isAdmin: false,
    links: null,
    users: [],
  };

  /** כפתור מחיקה בשתי לחיצות: הראשונה "מחמשת", השנייה מבצעת (בלי חלונות קופצים) */
  function armed(btn, armedText, action) {
    if (btn.classList.contains('armed')) {
      clearTimeout(btn._t);
      btn.classList.remove('armed');
      action();
      return;
    }
    const label = btn.querySelector('.lbl') || btn;
    const orig = label.textContent;
    btn.classList.add('armed');
    label.textContent = armedText;
    btn._t = setTimeout(() => { btn.classList.remove('armed'); label.textContent = orig; }, 4000);
  }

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
    state.isAdmin = false;
    state.users = [];
    $('admin').hidden = true;
    $('adminBtn').hidden = true;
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
    if ('aiEnabled' in data) { state.aiEnabled = !!data.aiEnabled; syncAuto(); }
    if ('isAdmin' in data) {
      state.isAdmin = !!data.isAdmin;
      state.links = data.links || null;
    }
    $('adminBtn').hidden = !state.isAdmin;
    $('manageLabels').hidden = !state.isAdmin;
    state.loaded = true;
    render();
    if (!$('admin').hidden) renderAdmin();
  }

  function saveCache() {
    const pack = (withThumbs) => JSON.stringify({
      docs: state.docs.map(({ _hay, ...d }) => (withThumbs ? d : Object.assign(d, { thumb: '' }))),
      labels: state.labels, isAdmin: state.isAdmin, links: state.links,
    });
    // התמונות המקדימות נשמרות בדפדפן רק אם יש מקום; אחרת הן נטענות מהשרת
    if (!store.set(CACHE_KEY, pack(true))) store.set(CACHE_KEY, pack(false));
  }

  async function deleteDoc(d, btn) {
    btn.disabled = true;
    try {
      await api('deleteDoc', { id: d.id });
      state.docs = state.docs.filter((x) => x.id !== d.id);
      saveCache();
      render();
      if (!$('admin').hidden) renderAdmin();
      toast('“' + d.title + '” נמחק');
    } catch (err) {
      btn.disabled = false;
      if (!(err instanceof AuthError)) toast(err.message);
    }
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
      fillThumbs();
      runAuto();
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

  // תמונה מקדימה: מהשרת (נוצרה מהקובץ), תמונת הסרטון ביוטיוב, או ריבוע עם סוג הקובץ
  function youtubeId(url) {
    const m = String(url).match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/))([\w-]{11})/i);
    return m ? m[1] : '';
  }

  function thumbSrc(d) {
    if (d.thumb) return d.thumb;
    const yt = d.kind === 'link' && youtubeId(d.url);
    return yt ? 'https://img.youtube.com/vi/' + yt + '/hqdefault.jpg' : '';
  }

  function thumbBox(d) {
    const src = thumbSrc(d);
    const box = el('a', { class: 'thumb', href: d.url, target: '_blank', rel: 'noopener', tabindex: '-1', 'aria-hidden': 'true' });
    const fallback = () => { box.classList.add('none'); box.replaceChildren(el('span', { class: 'thumb-type' }, typeBadge(d))); };
    if (src) {
      const img = el('img', { src, alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' });
      img.onerror = fallback;
      box.append(img);
    } else fallback();
    return box;
  }

  function card(d) {
    const metaBits = [d.uploader && ('הועלה ע"י ' + d.uploader), fmtDate(d.date), fmtSize(d.size)].filter(Boolean);
    const openTxt = d.kind === 'link' ? 'מעבר לקישור' : 'פתיחת הקובץ';
    return el('article', { class: 'card' },
      thumbBox(d),
      el('div', { class: 'card-head' },
        el('div', { class: 'ftype' }, typeBadge(d)),
        el('div', { style: 'min-width:0' },
          el('h3', null, el('a', { href: d.url, target: '_blank', rel: 'noopener' }, d.title)),
          metaBits.length ? el('div', { class: 'meta' }, metaBits.join(' · ')) : null,
          d.autoPending && state.aiEnabled ? el('div', { class: 'ai-pending' }, '✨ קורא את הקובץ ונותן שם ותוויות…') : null,
        ),
      ),
      d.description ? el('p', { class: 'desc' }, d.description) : null,
      d.labels.length ? el('div', { class: 'chips' }, d.labels.map((l) => chip(l, state.selected.has(l), () => toggleFilter(l)))) : null,
      el('div', { class: 'card-tools' },
        el('a', { class: 'open', href: d.url, target: '_blank', rel: 'noopener' },
          openTxt, svg('<path d="M14 5h5v5M19 5l-8 8M10 5H6a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-4"/>')),
        el('span', { class: 'right' },
          el('button', { type: 'button', class: 'edit-labels', onclick: () => (state.isAdmin ? openEditDoc(d) : openDocLabels(d)) },
            svg('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>'), el('span', { class: 'lbl' }, state.isAdmin ? 'עריכה' : 'עריכת תוויות')),
          d.canDelete ? el('button', {
            type: 'button', class: 'edit-labels del', 'aria-label': 'מחיקת ' + d.title,
            onclick: (e) => armed(e.currentTarget, 'בטוח? למחוק', () => deleteDoc(d, e.currentTarget)),
          }, svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'), el('span', { class: 'lbl' }, 'מחיקה')) : null,
        ),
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
  // קבצים שנבחרו: [{ file, title, status: '' | 'up' | 'ok' | 'err', error }]
  let files = [];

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
    $('fileList').hidden = src !== 'file' || !files.length;
    $('srcLink').hidden = src !== 'link';
    $('titleField').hidden = src === 'file';
    syncAuto();
    updateSubmitLabel();
  }

  const baseName = (n) => n.replace(/\.[^.]+$/, '');

  // «שם ותוויות אוטומטיים» – רק לקבצים
  function syncAuto() {
    $('autoOpt').hidden = !(state.aiEnabled && state.src === 'file');
  }
  const autoOn = () => state.aiEnabled && state.src === 'file' && $('fAuto').checked;

  function addFiles(list) {
    const tooBig = [];
    for (const f of list) {
      if (f.size > MAX_MB * 1024 * 1024) { tooBig.push(f.name); continue; }
      if (files.some((x) => x.file.name === f.name && x.file.size === f.size)) continue;
      files.push({ file: f, title: baseName(f.name), status: '' });
    }
    $('fFile').value = '';
    renderFiles();
    formMsg(tooBig.length ? 'גדולים מ-' + MAX_MB + 'MB ולא נוספו: ' + tooBig.join(', ') + '. אפשר להעלות אותם ל-Drive ולשתף כקישור.' : '');
  }

  function renderFiles() {
    const statusText = { up: 'מעלה…', ok: 'הועלה ✓', err: 'נכשל' };
    $('fileList').hidden = state.src !== 'file' || !files.length;
    $('fileLabel').textContent = files.length ? 'הוספת עוד קבצים' : 'בחירת קבצים';
    $('fileList').replaceChildren(...files.map((x) => el('li', { class: 'file-row' + (x.status ? ' ' + x.status : '') },
      el('div', { class: 'file-meta' },
        el('span', { class: 'fname', dir: 'auto' }, x.file.name),
        el('span', { class: 'fsize' }, x.status ? statusText[x.status] + (x.error ? ' – ' + x.error : '') : fmtSize(x.file.size)),
      ),
      el('div', { class: 'file-edit' },
        el('input', {
          value: x.title, maxlength: '150', 'aria-label': 'כותרת עבור ' + x.file.name, placeholder: 'כותרת',
          disabled: x.status === 'up' || x.status === 'ok',
          oninput: (e) => { x.title = e.target.value; },
        }),
        el('button', {
          type: 'button', class: 'icon-btn sm', 'aria-label': 'הסרת ' + x.file.name,
          disabled: x.status === 'up',
          onclick: () => { files = files.filter((y) => y !== x); renderFiles(); },
        }, svg('<path d="M6 6l12 12M18 6 6 18"/>')),
      ),
    )));
    updateSubmitLabel();
  }

  function updateSubmitLabel() {
    const btn = $('submitBtn');
    if (btn.classList.contains('busy')) return;
    const n = files.length;
    btn.querySelector('.lbl').textContent = state.src === 'file' && n > 1 ? 'העלאת ' + n + ' קבצים' : 'העלאה';
  }

  function openUpload() {
    $('fName').value = store.get('cbt.name') || '';
    state.pick = new Set(state.selected);
    renderPick();
    renderFiles();
    formMsg('');
    dlg.showModal();
  }

  function resetForm() {
    files = [];
    $('fFile').value = '';
    $('fLink').value = '';
    $('fTitle').value = '';
    $('fDesc').value = '';
    $('fNewLabel').value = '';
    state.pick = new Set();
    renderFiles();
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


  // מקטינים תמונה (קובץ שנבחר או תמונה מקדימה מ-Drive) לגרסה קטנה (JPEG) שנכנסת לתא בגיליון
  function shrinkImage(src) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        let out = '';
        try {
          for (const max of [480, 360, 240]) {
            const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
            const c = document.createElement('canvas');
            c.width = Math.max(1, Math.round(img.naturalWidth * k));
            c.height = Math.max(1, Math.round(img.naturalHeight * k));
            const g = c.getContext('2d');
            g.fillStyle = '#fff';
            g.fillRect(0, 0, c.width, c.height);
            g.drawImage(img, 0, 0, c.width, c.height);
            out = c.toDataURL('image/jpeg', 0.72);
            if (out.length <= 44000) break;
            out = '';
          }
        } catch (_) { out = ''; }
        resolve(out);
      };
      img.onerror = () => resolve('');
      img.src = src;
    });
  }

  async function imageThumb(file) {
    if (!/^image\/(jpeg|png|webp|gif|bmp)$/i.test(file.type || '')) return '';
    const url = URL.createObjectURL(file);
    try { return await shrinkImage(url); } finally { URL.revokeObjectURL(url); }
  }

  // לקבצים בלי תמונה מקדימה: מבקשים מהשרת את זו של Google Drive, מקטינים, ושומרים בחזרה
  const thumbTried = new Set();
  let thumbBusy = false;
  async function fillThumbs() {
    if (thumbBusy) return;
    thumbBusy = true;
    try {
      const todo = state.docs.filter((d) => d.kind === 'file' && !d.thumb && !d.noThumb && !thumbTried.has(d.id)).slice(0, 8);
      for (const d of todo) {
        thumbTried.add(d.id);
        const r = await api('getThumb', { id: d.id });
        if (r.giveUp) d.noThumb = true;
        if (!r.data) continue;
        const small = await shrinkImage(r.data);
        if (!small) continue;
        await api('saveThumb', { id: d.id, thumb: small });
        d.thumb = small;
        render();
        saveCache();
      }
    } catch (err) {
      if (!(err instanceof AuthError)) console.warn('thumbs', err);
    } finally {
      thumbBusy = false;
    }
  }

  // Google Drive מכין את התמונה המקדימה של PDF ומצגות כמה שניות אחרי ההעלאה: מנסים שוב עוד מעט
  let thumbTimer;
  function waitForThumbs(round = 0) {
    clearTimeout(thumbTimer);
    const fresh = () => state.docs.filter((d) => d.kind === 'file' && !d.thumb && !d.noThumb && Date.now() - new Date(d.date) < 15 * 60000);
    if (round > 3 || !fresh().length) return;
    thumbTimer = setTimeout(async () => {
      fresh().forEach((d) => thumbTried.delete(d.id));
      await fillThumbs();
      waitForThumbs(round + 1);
    }, [5, 25, 60, 150][round] * 1000);
  }

  // שם ותוויות אוטומטיים: השרת מזהה את הטקסט בקובץ (OCR של Google Drive) ושומר שם ותוויות
  let autoBusy = false;
  let autoTimer;
  async function runAuto(round = 0) {
    clearTimeout(autoTimer);
    if (autoBusy || !state.aiEnabled) return;
    const todo = state.docs.filter((d) => d.autoPending);
    if (!todo.length) return;
    autoBusy = true;
    let waiting = false;
    try {
      for (const d of todo) {
        let r;
        try {
          r = await api('autoTag', { id: d.id, save: true });
        } catch (err) {
          if (err instanceof AuthError) return;
          r = { error: err.message };
        }
        if (r.pending || r.retry) { waiting = true; continue; } // Google Drive עוד מכין את הקובץ
        d.autoPending = false;
        if (r.saved) {
          d.title = r.title;
          d.labels = r.labels;
          d._hay = hay(d);
          state.labels = mergeLabels([...state.labels, ...r.labels]);
        } else if (r.error) {
          toast('“' + d.title + '”: ' + r.error);
        }
        render();
        saveCache();
      }
    } finally {
      autoBusy = false;
    }
    if (waiting && round < 6) autoTimer = setTimeout(() => runAuto(round + 1), [5, 10, 20, 40, 60, 120][round] * 1000);
  }

  function readBase64(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1] || '');
      r.onerror = () => reject(new Error('לא הצלחנו לקרוא את הקובץ'));
      r.readAsDataURL(file);
    });
  }

  function addedDoc(d) {
    d._hay = hay(d);
    state.docs.unshift(d);
    state.labels = mergeLabels([...state.labels, ...d.labels]);
  }

  async function submit(e) {
    e.preventDefault();
    addNewLabel();
    const link = $('fLink').value.trim();
    const pending = files.filter((x) => x.status !== 'ok');

    if (state.src === 'file' && !pending.length) return formMsg('צריך לבחור לפחות קובץ אחד.');
    if (state.src === 'link' && !/^https?:\/\/\S+$/i.test(link)) return formMsg('הקישור צריך להתחיל ב-https://');
    if (state.src === 'link' && !$('fTitle').value.trim()) { formMsg('צריך לתת כותרת.'); $('fTitle').focus(); return; }
    const auto = autoOn();
    if (state.src === 'file' && !auto && pending.some((x) => !x.title.trim())) return formMsg('לכל קובץ צריכה להיות כותרת.');
    if (!state.pick.size && !auto) return formMsg('צריך לבחור לפחות תווית אחת (או לסמן «שם ותוויות אוטומטיים»).');

    const btn = $('submitBtn');
    const common = { description: $('fDesc').value.trim(), uploader: $('fName').value.trim(), labels: [...state.pick] };
    store.set('cbt.name', common.uploader);
    formMsg('');
    busy(btn, true, 'שומר…');

    try {
      if (state.src === 'link') {
        const data = await api('upload', Object.assign({ title: $('fTitle').value.trim(), link }, common));
        addedDoc(data.doc);
        saveCache();
        resetForm();
        dlg.close();
        render();
        toast('“' + data.doc.title + '” נוסף למאגר');
        return;
      }

      // קבצים: אחד אחרי השני, כדי שכל בקשה תהיה קטנה מספיק לשרת
      let ok = 0;
      for (let i = 0; i < pending.length; i++) {
        const x = pending[i];
        btn.querySelector('.lbl').textContent = pending.length > 1 ? 'מעלה ' + (i + 1) + ' מתוך ' + pending.length + '…' : 'מעלה…';
        x.status = 'up';
        x.error = '';
        renderFiles();
        try {
          const data = await api('upload', Object.assign({
            title: x.title.trim() || baseName(x.file.name),
            auto,
            // את הכותרת מחליפים רק אם השאירו את שם הקובץ כמו שהוא
            autoTitle: auto && (!x.title.trim() || x.title.trim() === baseName(x.file.name)),
            file: { name: x.file.name, type: x.file.type || 'application/octet-stream', data: await readBase64(x.file) },
            thumb: await imageThumb(x.file),
          }, common));
          addedDoc(data.doc);
          x.status = 'ok';
          ok++;
        } catch (err) {
          if (err instanceof AuthError) throw err;
          x.status = 'err';
          x.error = err.message;
        }
        renderFiles();
        render();
      }
      saveCache();
      if (ok) { waitForThumbs(); runAuto(); }
      const failed = files.filter((x) => x.status === 'err').length;
      if (!failed) {
        resetForm();
        dlg.close();
        toast((ok === 1 ? '“' + (pending[0].title.trim() || pending[0].file.name) + '” נוסף למאגר' : ok + ' קבצים נוספו למאגר') + (auto ? '. נותן שם ותוויות…' : ''));
      } else {
        files = files.filter((x) => x.status !== 'ok');
        files.forEach((x) => { x.status = 'err'; });
        renderFiles();
        formMsg((ok ? (ok === 1 ? 'קובץ אחד הועלה. ' : ok + ' קבצים הועלו. ') : '') + (failed === 1 ? 'קובץ אחד לא הועלה' : failed + ' קבצים לא הועלו') + ' – אפשר ללחוץ שוב על "העלאה" כדי לנסות שוב.');
      }
    } catch (err) {
      if (!(err instanceof AuthError)) formMsg(err.message);
    } finally {
      busy(btn, false);
      updateSubmitLabel();
    }
  }

  /* ---------- labels dialog: per document, or manage all ---------- */
  const ldlg = $('labelsDlg');
  const lstate = { mode: 'doc', doc: null, pick: new Set(), add: [], del: new Set() };

  function lblMsg(msg) { const m = $('lblMsg'); m.textContent = msg; m.hidden = !msg; }

  function renderLblChips() {
    const box = $('lblChips');
    box.classList.toggle('manage', lstate.mode === 'manage');
    if (lstate.mode === 'doc' || lstate.mode === 'edit') {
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

  function openEditDoc(d) {
    openDocLabels(d, true);
  }

  function openDocLabels(d, full) {
    lstate.mode = full ? 'edit' : 'doc';
    lstate.doc = d;
    lstate.pick = new Set(d.labels);
    $('lblFields').hidden = !full;
    $('aiSuggest').hidden = !(full && state.aiEnabled && d.kind === 'file');
    $('eTitle').value = d.title;
    $('eDesc').value = d.description || '';
    $('lblTitle').textContent = full ? 'עריכת חומר' : 'תוויות של החומר';
    $('lblIntro').textContent = full ? '' : '“' + d.title + '” – לוחצים על תווית כדי להוסיף או להוריד אותה.';
    $('lblIntro').hidden = !!full;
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
    $('lblFields').hidden = true;
    $('lblIntro').hidden = false;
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
    if (lstate.mode !== 'manage') lstate.pick.add(v);
    else if (!state.labels.includes(v) && !lstate.add.includes(v)) lstate.add.push(v);
    else lstate.del.delete(v);
    renderLblChips();
  }

  // בחלון העריכה: המערכת מציעה שם ותוויות לפי הקובץ; נשמר רק כשלוחצים «שמירה»
  async function aiSuggest() {
    const d = lstate.doc;
    const btn = $('aiSuggest');
    if (!d) return;
    lblMsg('');
    busy(btn, true, 'קורא את הקובץ…');
    try {
      const r = await api('autoTag', { id: d.id, save: false });
      if (lstate.doc !== d) return;
      if (r.pending) return lblMsg('Google Drive עוד מכין תצוגה של הקובץ. אפשר לנסות שוב בעוד דקה.');
      if (r.retry) return lblMsg('משהו התעכב. אפשר לנסות שוב בעוד רגע.');
      if (r.title) $('eTitle').value = r.title;
      r.labels.forEach((l) => {
        if (!state.labels.includes(l)) state.labels.push(l);
        lstate.pick.add(l);
      });
      renderLblChips();
      lblMsg(r.found === false ? 'לא נמצא טקסט בקובץ, אז אין הצעה. אפשר לכתוב שם ולבחור תוויות בעצמך.' : 'זו ההצעה האוטומטית. אפשר לשנות, ואז ללחוץ «שמירה».');
    } catch (err) {
      if (!(err instanceof AuthError)) lblMsg(err.message);
    } finally {
      busy(btn, false, '✨ הצעה אוטומטית לשם ותוויות');
    }
  }

  async function saveLabels(e) {
    e.preventDefault();
    lblAddNew();
    const btn = $('lblSave');
    lblMsg('');
    try {
      if (lstate.mode === 'edit') {
        const title = $('eTitle').value.trim();
        if (!title) return lblMsg('צריך כותרת.');
        if (!lstate.pick.size) return lblMsg('צריך להשאיר לפחות תווית אחת.');
        busy(btn, true, 'שומר…');
        const data = await api('adminUpdateDoc', { id: lstate.doc.id, title, description: $('eDesc').value.trim(), labels: [...lstate.pick] });
        Object.assign(lstate.doc, { title: data.title, description: data.description, labels: data.labels });
        lstate.doc._hay = hay(lstate.doc);
        state.labels = mergeLabels([...state.labels, ...data.labels]);
        toast('החומר עודכן');
      } else if (lstate.mode === 'doc') {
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
      if (!$('admin').hidden) renderAdmin();
    } catch (err) {
      if (!(err instanceof AuthError)) lblMsg(err.message);
    } finally {
      busy(btn, false);
      if (lstate.mode !== 'manage') btn.querySelector('.lbl').textContent = 'שמירה';
    }
  }

  /* ---------- admin panel ---------- */
  let adminTab = 'access';

  function showAdmin(on) {
    $('admin').hidden = !on;
    $('app').hidden = on;
    $('adminBtn').classList.toggle('on', on);
    window.scrollTo(0, 0);
    if (on) {
      renderAdmin();
      loadUsers();
    }
  }

  function setTab(tab) {
    adminTab = tab;
    document.querySelectorAll('.tabs button').forEach((b) => {
      const on = b.dataset.tab === tab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    document.querySelectorAll('.tab-panel').forEach((p) => { p.hidden = p.dataset.panel !== tab; });
    renderAdmin();
  }

  function userMsg(msg, ok) { const m = $('userMsg'); m.textContent = msg; m.hidden = !msg; m.classList.toggle('ok', !!ok); }

  async function loadUsers() {
    try {
      const data = await api('adminUsers');
      state.users = data.users;
      renderUsers();
    } catch (err) {
      if (!(err instanceof AuthError)) userMsg(err.message);
    }
  }

  function renderUsers() {
    $('userCount').textContent = '(' + state.users.length + ')';
    $('userList').replaceChildren(...state.users.map((u) => el('li', null,
      el('div', { class: 'main' },
        el('strong', { dir: 'ltr', style: 'text-align:right' }, u.email),
        el('span', { class: 'sub2' }, [u.owner ? 'בעלת המאגר' : u.name].filter(Boolean).join(' · ') || ' '),
      ),
      u.admin ? el('span', { class: 'badge' }, 'מנהלת') : null,
      u.owner ? null : el('div', { class: 'acts' },
        el('button', {
          type: 'button', class: 'btn ghost sm',
          onclick: (e) => userAction(e.currentTarget, 'adminSetRole', { email: u.email, admin: !u.admin }, u.admin ? 'הרשאת הניהול הוסרה' : 'עכשיו ' + u.email + ' מנהלת'),
        }, el('span', { class: 'lbl' }, u.admin ? 'הסרת ניהול' : 'הפיכה למנהלת')),
        el('button', {
          type: 'button', class: 'btn ghost sm danger',
          onclick: (e) => { const b = e.currentTarget; armed(b, 'בטוח? להסיר', () => userAction(b, 'adminRemoveUser', { email: u.email }, 'הגישה של ' + u.email + ' הוסרה')); },
        }, el('span', { class: 'lbl' }, 'הסרת גישה')),
      ),
    )));
  }

  async function userAction(btn, action, body, doneMsg) {
    btn.disabled = true;
    userMsg('');
    try {
      const data = await api(action, body);
      state.users = data.users;
      renderUsers();
      toast(doneMsg);
    } catch (err) {
      btn.disabled = false;
      if (!(err instanceof AuthError)) userMsg(err.message);
    }
  }

  async function addUser(e) {
    e.preventDefault();
    const email = $('uEmail').value.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return userMsg('צריך כתובת מייל תקינה.');
    const btn = $('addUserBtn');
    busy(btn, true, 'מוסיף…');
    userMsg('');
    try {
      const data = await api('adminAddUser', { email, name: $('uName').value.trim(), admin: $('uAdmin').checked });
      state.users = data.users;
      renderUsers();
      $('uEmail').value = '';
      $('uName').value = '';
      $('uAdmin').checked = false;
      userMsg(email + ' נוספה. אפשר לשלוח לה את כתובת האתר: ' + location.origin + location.pathname, true);
    } catch (err) {
      if (!(err instanceof AuthError)) userMsg(err.message);
    } finally {
      busy(btn, false, 'הוספה');
    }
  }

  function renderAdmin() {
    if (adminTab === 'docs') {
      const words = norm($('adminQ').value).split(' ').filter(Boolean);
      const docs = state.docs.filter((d) => words.every((w) => d._hay.includes(w)));
      $('docRows').replaceChildren(...(docs.length ? docs.map((d) => el('li', null,
        el('div', { class: 'main' },
          el('strong', null, el('a', { href: d.url, target: '_blank', rel: 'noopener', style: 'color:inherit' }, d.title)),
          el('span', { class: 'sub2' }, [d.labels.join(', '), d.uploader, fmtDate(d.date)].filter(Boolean).join(' · ')),
        ),
        el('div', { class: 'acts' },
          el('button', { type: 'button', class: 'btn ghost sm', onclick: () => openEditDoc(d) }, 'עריכה'),
          el('button', {
            type: 'button', class: 'btn ghost sm danger',
            onclick: (e) => { const b = e.currentTarget; armed(b, 'בטוח? למחוק', () => deleteDoc(d, b)); },
          }, el('span', { class: 'lbl' }, 'מחיקה')),
        ),
      )) : [el('li', null, el('span', { class: 'muted' }, 'אין חומרים'))]));
    } else if (adminTab === 'labels') {
      const counts = labelCounts();
      $('adminLabelChips').replaceChildren(...state.labels.map((l) => chip(l, false, null, { count: counts.get(l) || 0 })));
    } else if (adminTab === 'overview') {
      const files = state.docs.filter((d) => d.kind === 'file');
      const bytes = files.reduce((s, d) => s + (d.size || 0), 0);
      const stat = (n, t) => el('div', { class: 'stat' }, el('b', null, n), el('span', null, t));
      $('stats').replaceChildren(
        stat(state.docs.length, 'חומרים'),
        stat(files.length, 'קבצים (' + (fmtSize(bytes) || '0KB') + ')'),
        stat(state.docs.length - files.length, 'קישורים'),
        stat(state.labels.length, 'תוויות'),
        stat(state.users.length || '–', 'בעלות גישה'),
      );
      const L = state.links || {};
      $('adminLinks').replaceChildren(
        ...[[L.folder, 'התיקייה ב-Google Drive (הקבצים עצמם)'], [L.sheet, 'הגיליון (רשימת החומרים, תוויות וגישה)'], [window.CBT_CONFIG.SCRIPT_URL, 'פרויקט Apps Script (השרת)'],
          ['https://github.com/avivitgolan11/cbt-materials', 'קוד האתר ב-GitHub']]
          .filter((x) => x[0]).map(([href, t]) => el('li', null, el('a', { href, target: '_blank', rel: 'noopener' }, t))),
      );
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
  $('adminBtn').addEventListener('click', () => showAdmin($('admin').hidden));
  $('adminBack').addEventListener('click', () => showAdmin(false));
  document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
  $('addUserForm').addEventListener('submit', addUser);
  $('adminQ').addEventListener('input', renderAdmin);
  $('adminManageLabels').addEventListener('click', openManage);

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
  $('aiSuggest').addEventListener('click', aiSuggest);
  $('lblAdd').addEventListener('click', lblAddNew);
  $('lblNew').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); lblAddNew(); } });

  $('fFile').addEventListener('change', () => addFiles([...$('fFile').files]));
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
