(function () {
  'use strict';

  const API = (window.CBT_CONFIG && window.CBT_CONFIG.API_URL || '').trim();
  const DEFAULT_LABELS = ['עיוותי חשיבה', 'ספרים מומלצים', 'שירים', 'משחקים', 'מצגות', 'דיבור חיובי'];
  const MAX_MB = 30;
  const CACHE_KEY = 'cbt.cache.v1';

  const $ = (id) => document.getElementById(id);
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (_) {} },
    del(k) { try { localStorage.removeItem(k); } catch (_) {} },
  };
  const state = {
    docs: [],
    labels: DEFAULT_LABELS.slice(),
    selected: new Set(),
    matchAll: true,
    q: '',
    loaded: false,
    pick: new Set(),
    src: 'file',
  };

  /* ---------- utils ---------- */
  const norm = (s) => String(s || '').toLowerCase()
    .replace(/[֑-ׇ]/g, '') // ניקוד
    .replace(/[״"׳']/g, '')
    .replace(/\s+/g, ' ').trim();

  function hue(label) {
    let h = 0;
    for (const ch of label) h = (h * 31 + ch.codePointAt(0)) % 360;
    // מרווחי גוונים רכים, נמנעים מאדום-חזק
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

  function typeBadge(doc) {
    if (doc.kind === 'link') {
      if (/youtu\.?be/i.test(doc.url)) return { t: svg('<path d="M4 7.5c0-1.4 1.1-2.5 2.5-2.5h11C18.9 5 20 6.1 20 7.5v9c0 1.4-1.1 2.5-2.5 2.5h-11C5.1 19 4 17.9 4 16.5z"/><path d="m10 9 5 3-5 3z"/>') };
      return { t: svg('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>') };
    }
    const ext = (doc.fileName.split('.').pop() || '').toUpperCase();
    if (ext && ext.length <= 4 && ext !== doc.fileName.toUpperCase()) return { t: ext };
    return { t: svg('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>') };
  }

  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
  }

  /* ---------- data ---------- */
  function mergeLabels(list) {
    const seen = new Set();
    const out = [];
    for (const l of [...DEFAULT_LABELS, ...(list || [])]) {
      const v = String(l || '').trim();
      if (v && !seen.has(v)) { seen.add(v); out.push(v); }
    }
    return out;
  }

  function applyData(data) {
    state.docs = (data.docs || []).map((d) => Object.assign(d, {
      _hay: norm([d.title, d.description, d.uploader, d.fileName, (d.labels || []).join(' ')].join(' ')),
    }));
    state.labels = mergeLabels(data.labels);
    state.loaded = true;
    render();
  }

  async function load() {
    if (!API) {
      showNotice('האתר עוד לא מחובר לשרת. יש להדביק את כתובת ה-Web App של Apps Script בקובץ config.js.');
      state.loaded = true;
      render();
      return;
    }
    try {
      const cached = JSON.parse(store.get(CACHE_KEY) || 'null');
      if (cached && cached.docs) applyData(cached);
    } catch (_) { /* ignore */ }
    if (!state.loaded) renderSkeleton();

    try {
      const res = await fetch(API + (API.includes('?') ? '&' : '?') + 'action=list&t=' + Date.now());
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'שגיאה');
      applyData(data);
      try { store.set(CACHE_KEY, JSON.stringify({ docs: data.docs, labels: data.labels })); } catch (_) {}
      $('notice').hidden = true;
    } catch (err) {
      console.error(err);
      showNotice(state.docs.length
        ? 'לא הצלחנו לרענן את הרשימה – מוצגת הגרסה השמורה האחרונה.'
        : 'לא הצלחנו לטעון את החומרים. כדאי לבדוק את החיבור לאינטרנט ולרענן.');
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
  function chip(label, pressed, onclick, count) {
    return el('button', {
      type: 'button', class: 'chip', 'aria-pressed': pressed ? 'true' : 'false',
      style: '--h:' + hue(label), onclick,
    }, label, count != null ? el('span', { class: 'n' }, count) : null);
  }

  function renderFilters() {
    const counts = labelCounts();
    const box = $('filterChips');
    box.replaceChildren(...state.labels.map((l) => chip(l, state.selected.has(l), () => toggleFilter(l), counts.get(l) || 0)));
    $('clearFilters').hidden = !state.selected.size && !state.q;
    $('modeWrap').hidden = state.selected.size < 2;
    $('modeBtn').textContent = state.matchAll ? 'כל התוויות שנבחרו' : 'לפחות אחת מהתוויות';
  }

  function toggleFilter(l) {
    state.selected.has(l) ? state.selected.delete(l) : state.selected.add(l);
    render();
  }

  function card(d) {
    const b = typeBadge(d);
    const metaBits = [d.uploader && ('הועלה ע"י ' + d.uploader), fmtDate(d.date), fmtSize(d.size)].filter(Boolean);
    const openTxt = d.kind === 'link' ? 'מעבר לקישור' : 'פתיחת הקובץ';
    return el('article', { class: 'card' },
      el('div', { class: 'card-head' },
        el('div', { class: 'ftype' }, b.t),
        el('div', { style: 'min-width:0' },
          el('h3', null, el('a', { href: d.url, target: '_blank', rel: 'noopener' }, d.title)),
          metaBits.length ? el('div', { class: 'meta' }, metaBits.join(' · ')) : null,
        ),
      ),
      d.description ? el('p', { class: 'desc' }, d.description) : null,
      d.labels.length ? el('div', { class: 'chips' }, d.labels.map((l) => chip(l, state.selected.has(l), () => toggleFilter(l)))) : null,
      el('div', { class: 'card-foot' },
        el('a', { class: 'open', href: d.url, target: '_blank', rel: 'noopener' },
          openTxt, svg('<path d="M14 5h5v5M19 5l-8 8M10 5H6a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-4"/>')),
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
    if (!list.length && API) {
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
    if (!API) { toast('האתר עוד לא מחובר לשרת'); return; }
    $('fCode').value = store.get('cbt.code') || '';
    $('fName').value = store.get('cbt.name') || '';
    // תוויות שמסוננות כרגע נבחרות מראש
    state.pick = new Set(state.selected);
    renderPick();
    formMsg('');
    dlg.showModal();
    (($('fCode').value ? $('fTitle') : $('fCode'))).focus({ preventScroll: true });
  }

  function closeUpload() { dlg.close(); }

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
    const v = $('fNewLabel').value.replace(/,/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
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
    const code = $('fCode').value.trim();
    const file = $('fFile').files[0];
    const link = $('fLink').value.trim();
    const title = $('fTitle').value.trim() || (file ? file.name.replace(/\.[^.]+$/, '') : '');

    if (!code) return formMsg('צריך להזין את קוד הכיתה.'), $('fCode').focus();
    if (state.src === 'file' && !file) return formMsg('צריך לבחור קובץ.');
    if (state.src === 'file' && file.size > MAX_MB * 1024 * 1024) return formMsg('הקובץ גדול מ-' + MAX_MB + 'MB. אפשר להעלות אותו ל-Drive ולשתף כקישור.');
    if (state.src === 'link' && !/^https?:\/\/\S+$/i.test(link)) return formMsg('הקישור צריך להתחיל ב-https://');
    if (!title) return formMsg('צריך לתת כותרת.'), $('fTitle').focus();
    if (!state.pick.size) return formMsg('צריך לבחור לפחות תווית אחת.');

    const btn = $('submitBtn');
    btn.disabled = true;
    btn.classList.add('busy');
    btn.querySelector('.lbl').textContent = state.src === 'file' ? 'מעלה…' : 'שומר…';
    formMsg('');

    try {
      const body = {
        action: 'upload', code, title,
        description: $('fDesc').value.trim(),
        uploader: $('fName').value.trim(),
        labels: [...state.pick],
      };
      if (state.src === 'file') body.file = { name: file.name, type: file.type || 'application/octet-stream', data: await readBase64(file) };
      else body.link = link;

      // text/plain כדי להימנע מבקשת preflight שחסומה ב-Apps Script
      const res = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body) });
      const data = await res.json();
      if (!data.ok) {
        if (data.badCode) $('fCode').focus();
        throw new Error(data.error || 'ההעלאה נכשלה');
      }
      store.set('cbt.code', code);
      store.set('cbt.name', body.uploader);
      const d = data.doc;
      d._hay = norm([d.title, d.description, d.uploader, d.fileName, d.labels.join(' ')].join(' '));
      state.docs.unshift(d);
      state.labels = mergeLabels([...state.labels, ...d.labels]);
      try { store.del(CACHE_KEY); } catch (_) {}
      resetForm();
      closeUpload();
      render();
      toast('“' + d.title + '” נוסף למאגר');
    } catch (err) {
      console.error(err);
      formMsg(err.message === 'Failed to fetch' ? 'אין חיבור לשרת. כדאי לנסות שוב.' : err.message);
    } finally {
      btn.disabled = false;
      btn.classList.remove('busy');
      btn.querySelector('.lbl').textContent = 'העלאה';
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

  $('openUpload').addEventListener('click', openUpload);
  $('closeUpload').addEventListener('click', closeUpload);
  $('cancelUpload').addEventListener('click', closeUpload);
  dlg.addEventListener('click', (e) => { if (e.target === dlg) closeUpload(); });
  $('uploadForm').addEventListener('submit', submit);
  $('addLabel').addEventListener('click', addNewLabel);
  $('fNewLabel').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addNewLabel(); } });
  document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => setSrc(b.dataset.src)));

  $('fFile').addEventListener('change', () => {
    const f = $('fFile').files[0];
    $('fileLabel').textContent = f ? f.name + ' (' + fmtSize(f.size) + ')' : 'בחירת קובץ';
    if (f && !$('fTitle').value.trim()) $('fTitle').value = f.name.replace(/\.[^.]+$/, '');
  });
  const drop = $('srcFile');
  ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, () => drop.classList.add('over')));
  ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, () => drop.classList.remove('over')));

  render();
  load();
})();
