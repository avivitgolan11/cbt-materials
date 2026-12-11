/**
 * חומרי CBT – שרת Google Apps Script
 *
 * גישה פרטית: רק כתובות מייל שמופיעות בלשונית "גישה" בגיליון (ובעלת המאגר) יכולות להיכנס.
 * כניסה: מזינים מייל באתר → נשלח למייל קוד חד-פעמי → מזינים את הקוד → האתר זוכר את הכניסה.
 *
 * הקבצים נשמרים בתיקייה ב-Google Drive שמשותפת (צפייה) רק עם הכתובות שברשימה.
 * מוסיפים או מוחקים כתובת בלשונית "גישה" – והשיתוף מתעדכן אוטומטית בבקשה הבאה לאתר.
 */

const DEFAULT_LABELS = ['עיוותי חשיבה', 'ספרים מומלצים', 'שירים', 'משחקים', 'מצגות', 'דיבור חיובי'];
const DOCS_SHEET = 'מסמכים';
const LABELS_SHEET = 'תוויות';
const ACCESS_SHEET = 'גישה';
const HEADERS = ['מזהה', 'תאריך העלאה', 'כותרת', 'תיאור', 'תוויות', 'הועלה ע"י', 'סוג', 'שם קובץ', 'גודל (בתים)', 'קישור', 'מזהה קובץ ב-Drive', 'מייל המעלה', 'תמונה מקדימה', 'ניסיונות תמונה', 'ממתין לשם אוטומטי'];
const MAX_THUMB_CHARS = 45000; // תא בגיליון מוגבל ל-50,000 תווים
const MAX_THUMB_TRIES = 6; // אחרי כמה ניסיונות בלי תמונה מ-Drive מפסיקים לבקש
const ACCESS_HEADERS = ['מייל', 'שם (רשות)', 'הערות', 'מנהלת? (כן)'];
const MAX_BYTES = 30 * 1024 * 1024; // 30MB לקובץ
const MAX_LABELS = 12;
const SESSION_DAYS = 180;
const OTP_MINUTES = 10;
const MAX_OTP_PER_HOUR = 5;
const MAX_OTP_TRIES = 5;
const SITE_NAME = 'חומרי CBT';

/* ---------- נקודות כניסה ---------- */

function doGet() {
  return json_({ ok: true });
}

function doPost(e) {
  try {
    let req;
    try {
      req = JSON.parse(e.postData.contents);
    } catch (_) {
      return json_({ ok: false, error: 'בקשה לא תקינה' });
    }

    if (req.action === 'requestLogin') return json_(requestLogin_(req.email));
    if (req.action === 'verifyLogin') return json_(verifyLogin_(req.email, req.otp));

    const email = auth_(req.token);
    if (!email) return json_({ ok: false, authError: true, error: 'צריך להתחבר מחדש' });

    const admin = isAdmin_(email);

    if (req.action === 'list') {
      const out = Object.assign({ ok: true, me: email, isAdmin: admin, aiEnabled: !!aiKey_() }, listAll_(email, admin));
      if (admin) {
        const store = getStore_();
        out.links = { folder: store.folder.getUrl(), sheet: store.ss.getUrl() };
      }
      return json_(out);
    }
    if (req.action === 'upload') return json_(upload_(req, email));
    if (req.action === 'updateLabels') return json_(updateLabels_(req.id, req.labels));
    if (req.action === 'addLabel') return json_(addLabel_(req.label));
    if (req.action === 'deleteDoc') return json_(deleteDoc_(req.id, email, admin));
    if (req.action === 'getThumb') return json_(getThumb_(req.id));
    if (req.action === 'saveThumb') return json_(saveThumb_(req.id, req.thumb));
    if (req.action === 'autoTag') return json_(autoTag_(req.id, !!req.save));

    // פעולות ניהול – רק למנהלות
    if (/^(deleteLabel|admin)/.test(req.action) && !admin) return json_({ ok: false, error: 'הפעולה הזו זמינה רק למנהלות' });
    if (req.action === 'deleteLabel') return json_(deleteLabel_(req.label));
    if (req.action === 'adminUsers') return json_({ ok: true, users: listUsers_() });
    if (req.action === 'adminAddUser') return json_(addUser_(req.email, req.name, !!req.admin));
    if (req.action === 'adminRemoveUser') return json_(removeUser_(req.email));
    if (req.action === 'adminSetRole') return json_(setRole_(req.email, !!req.admin));
    if (req.action === 'adminUpdateDoc') return json_(updateDoc_(req.id, req.title, req.description, req.labels));
    if (req.action === 'logout') {
      PropertiesService.getScriptProperties().deleteProperty('sess_' + req.token);
      return json_({ ok: true });
    }
    return json_({ ok: false, error: 'פעולה לא מוכרת' });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

/** להריץ מהעורך: יוצר/מעדכן תיקייה, גיליון ולשונית "גישה", מאשר הרשאות ומדפיס קישורים. */
function setup() {
  const store = getStore_();
  syncAccess_(allowedEmails_());
  Logger.log('תיקייה: ' + store.folder.getUrl());
  Logger.log('גיליון: ' + store.ss.getUrl());
  Logger.log('מורשים: ' + allowedEmails_().join(', '));
  Logger.log('מכסת מיילים שנותרה היום: ' + MailApp.getRemainingDailyQuota());
}

/* ---------- כניסה ---------- */

function requestLogin_(rawEmail) {
  const email = normEmail_(rawEmail);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: 'כתובת המייל לא תקינה' };

  const allowed = allowedEmails_();
  syncAccess_(allowed);
  if (allowed.indexOf(email) === -1) {
    return { ok: false, notAllowed: true, error: 'הכתובת הזו לא ברשימת המורשים. צריך לבקש מבעלת המאגר להוסיף אותה.' };
  }

  const cache = CacheService.getScriptCache();
  const sentKey = 'otpn_' + email;
  const sent = Number(cache.get(sentKey) || 0);
  if (sent >= MAX_OTP_PER_HOUR) return { ok: false, error: 'נשלחו יותר מדי קודים. אפשר לנסות שוב בעוד שעה.' };

  const code = String(Math.floor(100000 + Math.random() * 900000));
  cache.put('otp_' + email, JSON.stringify({ c: code, n: 0 }), OTP_MINUTES * 60);
  cache.put(sentKey, String(sent + 1), 3600);

  MailApp.sendEmail({
    to: email,
    subject: 'קוד כניסה ל' + SITE_NAME + ': ' + code,
    htmlBody:
      '<div dir="rtl" style="font-family:Arial,sans-serif;font-size:16px;line-height:1.6">' +
      '<p>שלום,</p><p>קוד הכניסה שלך למאגר ' + SITE_NAME + ':</p>' +
      '<p style="font-size:28px;font-weight:bold;letter-spacing:4px;direction:ltr;text-align:right">' + code + '</p>' +
      '<p>הקוד תקף ל-' + OTP_MINUTES + ' דקות. אם לא ביקשת להיכנס, אפשר להתעלם מהמייל.</p></div>',
    body: 'קוד הכניסה שלך ל' + SITE_NAME + ': ' + code + ' (תקף ל-' + OTP_MINUTES + ' דקות)',
    name: SITE_NAME,
  });
  return { ok: true };
}

function verifyLogin_(rawEmail, rawOtp) {
  const email = normEmail_(rawEmail);
  const otp = String(rawOtp || '').replace(/\D/g, '');
  const cache = CacheService.getScriptCache();
  const key = 'otp_' + email;
  const saved = JSON.parse(cache.get(key) || 'null');
  if (!saved) return { ok: false, error: 'הקוד פג תוקף. צריך לבקש קוד חדש.' };
  if (saved.c !== otp) {
    saved.n++;
    if (saved.n >= MAX_OTP_TRIES) cache.remove(key);
    else cache.put(key, JSON.stringify(saved), OTP_MINUTES * 60);
    return { ok: false, error: saved.n >= MAX_OTP_TRIES ? 'יותר מדי ניסיונות. צריך לבקש קוד חדש.' : 'הקוד שגוי' };
  }
  cache.remove(key);
  if (allowedEmails_().indexOf(email) === -1) return { ok: false, error: 'הכתובת כבר לא ברשימת המורשים' };

  const token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  const props = PropertiesService.getScriptProperties();
  props.setProperty('sess_' + token, JSON.stringify({ e: email, x: Date.now() + SESSION_DAYS * 864e5 }));
  cleanSessions_(props);
  return { ok: true, token: token, email: email };
}

/** מחזיר את המייל של המשתמש המחובר, או null. מסיר גישה מיידית למי שנמחק מהרשימה. */
function auth_(token) {
  if (!token || !/^[a-f0-9]{64}$/.test(String(token))) return null;
  const props = PropertiesService.getScriptProperties();
  const sess = JSON.parse(props.getProperty('sess_' + token) || 'null');
  if (!sess) return null;
  const allowed = allowedEmails_();
  if (sess.x < Date.now() || allowed.indexOf(sess.e) === -1) {
    props.deleteProperty('sess_' + token);
    return null;
  }
  syncAccess_(allowed);
  return sess.e;
}

function cleanSessions_(props) {
  const all = props.getProperties();
  const now = Date.now();
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('sess_') !== 0) return;
    try { if (JSON.parse(all[k]).x < now) props.deleteProperty(k); } catch (_) { props.deleteProperty(k); }
  });
}

/* ---------- רשימת גישה ---------- */

function ownerEmail_() {
  return normEmail_(Session.getEffectiveUser().getEmail());
}

/** שורות לשונית "גישה": [{row, email, name, admin}] (מחושב פעם אחת לבקשה) */
let ACCESS_ROWS_;
function accessRows_() {
  if (ACCESS_ROWS_) return ACCESS_ROWS_;
  const store = getStore_();
  const rows = [];
  const last = store.access.getLastRow();
  if (last >= 2) {
    store.access.getRange(2, 1, last - 1, 4).getValues().forEach(function (r, i) {
      const e = normEmail_(r[0]);
      if (!validEmail_(e)) return;
      if (rows.some(function (x) { return x.email === e; })) return;
      rows.push({ row: i + 2, email: e, name: String(r[1] || ""), admin: /^(כן|yes|y|true|admin|מנהלת|מנהל|v|✓)$/i.test(String(r[3]).trim()) || r[3] === true });
    });
  }
  ACCESS_ROWS_ = rows;
  return rows;
}

function allowedEmails_() {
  const owner = ownerEmail_();
  return [owner].concat(accessRows_().map(function (r) { return r.email; }).filter(function (e) { return e !== owner; }));
}

function isAdmin_(email) {
  if (email === ownerEmail_()) return true;
  return accessRows_().some(function (r) { return r.email === email && r.admin; });
}

/** משתף את תיקיית הקבצים (צפייה) עם כל המורשים, ומסיר מי שנמחק מהרשימה. */
function syncAccess_(allowed) {
  const props = PropertiesService.getScriptProperties();
  const owner = ownerEmail_();
  const want = allowed.filter(function (e) { return e !== owner; }).sort();
  const prev = (props.getProperty('SHARED_LIST') || '').split(',').filter(String);
  if (want.join(',') === prev.join(',')) return;

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const folder = getStore_().folder;
    want.forEach(function (e) {
      if (prev.indexOf(e) !== -1) return;
      try { folder.addViewer(e); } catch (err) { /* כתובת שאין לה חשבון Google */ }
    });
    prev.forEach(function (e) {
      if (want.indexOf(e) !== -1) return;
      try { folder.removeViewer(e); } catch (err) {}
    });
    // נשמר גם אם שיתוף נכשל (למשל כתובת בלי חשבון Google), כדי לא לנסות שוב בכל בקשה
    props.setProperty('SHARED_LIST', want.join(','));
  } finally {
    lock.releaseLock();
  }
}

/* ---------- חומרים ---------- */

function listAll_(me, admin) {
  const store = getStore_();
  const values = store.docs.getDataRange().getValues();
  const docs = [];
  for (let i = 1; i < values.length; i++) {
    const r = values[i];
    if (!r[0] && !r[2]) continue;
    docs.push({
      id: String(r[0]),
      date: r[1] instanceof Date ? r[1].toISOString() : String(r[1] || ''),
      title: String(r[2] || ''),
      description: String(r[3] || ''),
      labels: String(r[4] || '').split(',').map(function (s) { return s.trim(); }).filter(String),
      uploader: String(r[5] || ''),
      kind: String(r[6] || ''),
      fileName: String(r[7] || ''),
      size: Number(r[8]) || 0,
      url: String(r[9] || ''),
      canDelete: !!admin || (!!me && normEmail_(r[11]) === me),
      thumb: String(r[12] || ''),
      noThumb: !r[12] && (!r[10] || (Number(String(r[13] || '').split('|')[0]) || 0) >= MAX_THUMB_TRIES),
      autoPending: !!r[14],
    });
  }
  docs.sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; });

  const labelSet = {};
  const labels = [];
  store.labels.getRange(1, 1, Math.max(store.labels.getLastRow(), 1), 1).getValues().forEach(function (r) {
    const l = String(r[0] || '').trim();
    if (l && !labelSet[l]) { labelSet[l] = true; labels.push(l); }
  });
  docs.forEach(function (d) {
    d.labels.forEach(function (l) { if (!labelSet[l]) { labelSet[l] = true; labels.push(l); } });
  });
  return { docs: docs, labels: labels };
}

function upload_(req, email) {
  const title = clean_(req.title, 150);
  const description = clean_(req.description, 2000);
  const uploader = clean_(req.uploader, 60) || email.split('@')[0];
  const labels = (Array.isArray(req.labels) ? req.labels : [])
    .map(function (l) { return clean_(l, 40).replace(/,/g, ' '); })
    .filter(String)
    .filter(function (l, i, arr) { return arr.indexOf(l) === i; })
    .slice(0, MAX_LABELS);

  // עם שם ותוויות אוטומטיים (Claude) אפשר להעלות קובץ גם בלי לבחור תווית
  const auto = !!req.auto && !!(req.file && req.file.data) && !!aiKey_();
  const autoMode = auto ? (req.autoTitle ? 'TL' : 'L') : '';
  if (!labels.length && !auto) return { ok: false, error: 'יש לבחור לפחות תווית אחת' };

  let kind, fileName = '', size = 0, url, fileId = '';
  // תמונה מקדימה שהאתר יצר (לתמונות), אחרת ננסה את זו של Google Drive
  let thumb = validThumb_(req.thumb) ? String(req.thumb) : '';
  const store = getStore_();

  if (req.file && req.file.data) {
    fileName = clean_(req.file.name, 200) || 'קובץ';
    const bytes = Utilities.base64Decode(String(req.file.data));
    size = bytes.length;
    if (size > MAX_BYTES) return { ok: false, error: 'הקובץ גדול מדי (עד 30MB)' };
    const blob = Utilities.newBlob(bytes, String(req.file.type || 'application/octet-stream'), fileName);
    // הקובץ יורש את השיתוף של התיקייה – רק המורשים יכולים לפתוח אותו
    const file = store.folder.createFile(blob);
    file.setDescription([title, labels.join(', '), uploader].filter(String).join(' | '));
    fileId = file.getId();
    url = file.getUrl();
    kind = 'file';
    if (!thumb) thumb = driveThumb_(file);
  } else if (req.link) {
    url = String(req.link).trim();
    if (!/^https?:\/\/\S+$/i.test(url) || url.length > 1000) return { ok: false, error: 'הקישור לא תקין' };
    kind = 'link';
  } else {
    return { ok: false, error: 'יש לצרף קובץ או קישור' };
  }

  const doc = { id: Utilities.getUuid(), date: new Date(), title: title || fileName || 'ללא שם' };

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    store.docs.appendRow([
      doc.id, doc.date, safe_(doc.title), safe_(description), safe_(labels.join(', ')),
      safe_(uploader), kind, safe_(fileName), size, url, fileId, email, thumb, thumb ? '' : '0|' + Date.now(), autoMode,
    ]);
    const existing = store.labels.getRange(1, 1, Math.max(store.labels.getLastRow(), 1), 1).getValues()
      .map(function (r) { return String(r[0]).trim(); });
    labels.forEach(function (l) {
      if (existing.indexOf(l) === -1) { store.labels.appendRow([safe_(l)]); existing.push(l); }
    });
  } finally {
    lock.releaseLock();
  }

  return {
    ok: true,
    doc: {
      id: doc.id, date: doc.date.toISOString(), title: doc.title, description: description,
      labels: labels, uploader: uploader, kind: kind, fileName: fileName, size: size, url: url, canDelete: true, thumb: thumb, autoPending: !!autoMode,
    },
  };
}

/* ---------- אחסון ---------- */

let STORE_;
function getStore_() {
  if (STORE_) return STORE_;
  const props = PropertiesService.getScriptProperties();
  let folderId = props.getProperty('FOLDER_ID');
  let sheetId = props.getProperty('SHEET_ID');

  if (!folderId || !sheetId) {
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      folderId = props.getProperty('FOLDER_ID');
      sheetId = props.getProperty('SHEET_ID');
      if (!folderId) {
        folderId = DriveApp.createFolder('חומרי CBT – קבצים שהועלו').getId();
        props.setProperty('FOLDER_ID', folderId);
      }
      if (!sheetId) {
        const ss = SpreadsheetApp.create('חומרי CBT – רשימת מסמכים');
        const docs = ss.getSheets()[0];
        docs.setName(DOCS_SHEET);
        docs.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]).setFontWeight('bold');
        docs.setFrozenRows(1);
        docs.setRightToLeft(true);
        const labels = ss.insertSheet(LABELS_SHEET);
        labels.getRange(1, 1, DEFAULT_LABELS.length, 1).setValues(DEFAULT_LABELS.map(function (l) { return [l]; }));
        labels.setRightToLeft(true);
        sheetId = ss.getId();
        props.setProperty('SHEET_ID', sheetId);
      }
    } finally {
      lock.releaseLock();
    }
  }

  const ss = SpreadsheetApp.openById(sheetId);
  STORE_ = {
    folder: DriveApp.getFolderById(folderId),
    ss: ss,
    docs: ss.getSheetByName(DOCS_SHEET) || ss.getSheets()[0],
    labels: ss.getSheetByName(LABELS_SHEET) || ss.insertSheet(LABELS_SHEET),
    access: ss.getSheetByName(ACCESS_SHEET),
  };
  if (!STORE_.access || props.getProperty('PRIVATE_V2') !== 'yes') migratePrivate_(STORE_, props);
  if (props.getProperty('THUMB_V4') !== 'yes') {
    STORE_.docs.getRange(1, 13, 1, 2).setValues([[HEADERS[12], HEADERS[13]]]).setFontWeight('bold');
    STORE_.docs.setColumnWidth(13, 120);
    STORE_.docs.getRange('M:M').setWrapStrategy(SpreadsheetApp.WrapStrategy.CLIP);
    props.setProperty('THUMB_V4', 'yes');
  }
  if (props.getProperty('AUTO_V5') !== 'yes') {
    STORE_.docs.getRange(1, 15).setValue(HEADERS[14]).setFontWeight('bold');
    props.setProperty('AUTO_V5', 'yes');
  }
  return STORE_;
}

/** מעבר חד-פעמי לגישה פרטית: לשונית "גישה", הוצאת הגיליון מהתיקייה המשותפת, ביטול שיתוף ציבורי. */
function migratePrivate_(store, props) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (!store.access) {
      const sh = store.ss.insertSheet(ACCESS_SHEET, 0);
      sh.getRange(1, 1, 1, ACCESS_HEADERS.length).setValues([ACCESS_HEADERS]).setFontWeight('bold');
      sh.getRange(2, 3).setValue('כאן מוסיפים כתובות מייל (אחת בכל שורה בעמודה A). בעלת המאגר מורשית תמיד.');
      sh.setFrozenRows(1);
      sh.setColumnWidth(1, 260);
      sh.setColumnWidth(3, 420);
      sh.setRightToLeft(true);
      store.access = sh;
    }
    if (props.getProperty('PRIVATE_V2') === 'yes') return;

    store.docs.getRange(1, HEADERS.length).setValue(HEADERS[HEADERS.length - 1]).setFontWeight('bold');

    // הגיליון לא נשאר בתיקייה המשותפת, כדי שהמורשים לא יראו את רשימת הגישה
    const sheetFile = DriveApp.getFileById(store.ss.getId());
    const parents = sheetFile.getParents();
    while (parents.hasNext()) {
      if (parents.next().getId() === store.folder.getId()) {
        sheetFile.moveTo(DriveApp.getRootFolder());
        break;
      }
    }
    try { sheetFile.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE); } catch (_) {}

    store.folder.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
    const files = store.folder.getFiles();
    while (files.hasNext()) {
      try { files.next().setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE); } catch (_) {}
    }
    props.deleteProperty('CLASS_CODE');
    props.setProperty('PRIVATE_V2', 'yes');
  } finally {
    lock.releaseLock();
  }
}

/* ---------- עזר ---------- */

function normEmail_(v) {
  return String(v == null ? '' : v).trim().toLowerCase();
}

function clean_(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, max);
}

/** מונע מטקסט של משתמש להתפרש כנוסחה בגיליון */
function safe_(v) {
  v = String(v == null ? '' : v);
  return /^[=+\-@]/.test(v) ? "'" + v : v;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------- ניהול תוויות ---------- */

function cleanLabels_(arr) {
  return (Array.isArray(arr) ? arr : [])
    .map(function (l) { return clean_(l, 40).replace(/,/g, ' ').replace(/\s+/g, ' ').trim(); })
    .filter(String)
    .filter(function (l, i, a) { return a.indexOf(l) === i; })
    .slice(0, MAX_LABELS);
}

function ensureLabels_(store, labels) {
  const existing = store.labels.getRange(1, 1, Math.max(store.labels.getLastRow(), 1), 1).getValues()
    .map(function (r) { return String(r[0]).trim(); });
  labels.forEach(function (l) {
    if (existing.indexOf(l) === -1) { store.labels.appendRow([safe_(l)]); existing.push(l); }
  });
}

/** החלפת התוויות של מסמך קיים */
function updateLabels_(id, rawLabels) {
  const labels = cleanLabels_(rawLabels);
  if (!labels.length) return { ok: false, error: 'צריך להשאיר לפחות תווית אחת' };
  const store = getStore_();
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ids = store.docs.getRange(1, 1, Math.max(store.docs.getLastRow(), 1), 1).getValues();
    for (let i = 1; i < ids.length; i++) {
      if (String(ids[i][0]) === String(id)) {
        store.docs.getRange(i + 1, 5).setValue(safe_(labels.join(', ')));
        ensureLabels_(store, labels);
        return { ok: true, labels: labels };
      }
    }
    return { ok: false, error: 'החומר לא נמצא (אולי נמחק)' };
  } finally {
    lock.releaseLock();
  }
}

function addLabel_(raw) {
  const labels = cleanLabels_([raw]);
  if (!labels.length) return { ok: false, error: 'צריך לכתוב שם לתווית' };
  const store = getStore_();
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { ensureLabels_(store, labels); } finally { lock.releaseLock(); }
  return { ok: true, label: labels[0] };
}

/** מחיקת תווית מהרשימה ומכל המסמכים */
function deleteLabel_(raw) {
  const label = clean_(raw, 40);
  if (!label) return { ok: false, error: 'לא נבחרה תווית' };
  const store = getStore_();
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const last = store.labels.getLastRow();
    for (let r = last; r >= 1; r--) {
      if (String(store.labels.getRange(r, 1).getValue()).trim() === label) store.labels.deleteRow(r);
    }
    const n = store.docs.getLastRow();
    if (n >= 2) {
      const range = store.docs.getRange(2, 5, n - 1, 1);
      const vals = range.getValues().map(function (row) {
        const ls = String(row[0] || '').split(',').map(function (s) { return s.trim(); }).filter(String);
        return [safe_(ls.filter(function (l) { return l !== label; }).join(', '))];
      });
      range.setValues(vals);
    }
  } finally {
    lock.releaseLock();
  }
  return { ok: true };
}

function validEmail_(e) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e || ''));
}

/* ---------- ניהול (מנהלות) ---------- */

function ensureAccessHeader_() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('ACCESS_V3') === 'yes') return;
  const sh = getStore_().access;
  sh.getRange(1, 1, 1, ACCESS_HEADERS.length).setValues([ACCESS_HEADERS]).setFontWeight('bold');
  sh.getRange(2, 3).getValue() && String(sh.getRange(2, 1).getValue()).trim() === '' &&
    sh.getRange(2, 3).setValue('כאן מוסיפים כתובות מייל (עמודה A). בעמודה D כותבים "כן" כדי לתת הרשאת ניהול. אפשר לנהל גם מפאנל הניהול באתר.');
  props.setProperty('ACCESS_V3', 'yes');
}

function listUsers_() {
  ensureAccessHeader_();
  const owner = ownerEmail_();
  const users = [{ email: owner, name: 'בעלת המאגר', admin: true, owner: true }];
  accessRows_().forEach(function (r) {
    if (r.email !== owner) users.push({ email: r.email, name: r.name, admin: r.admin, owner: false });
  });
  return users;
}

function addUser_(rawEmail, rawName, admin) {
  ensureAccessHeader_();
  const email = normEmail_(rawEmail);
  if (!validEmail_(email)) return { ok: false, error: 'כתובת המייל לא תקינה' };
  if (email === ownerEmail_() || accessRows_().some(function (r) { return r.email === email; })) {
    return { ok: false, error: 'הכתובת כבר ברשימה' };
  }
  const store = getStore_();
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    store.access.appendRow([email, safe_(clean_(rawName, 60)), '', admin ? 'כן' : '']);
  } finally {
    lock.releaseLock();
  }
  ACCESS_ROWS_ = null;
  syncAccess_(allowedEmails_());
  return { ok: true, users: listUsers_() };
}

function removeUser_(rawEmail) {
  const email = normEmail_(rawEmail);
  if (email === ownerEmail_()) return { ok: false, error: 'אי אפשר להסיר את בעלת המאגר' };
  const store = getStore_();
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    // מוחקים מהסוף להתחלה כדי שמספרי השורות לא יזוזו
    accessRows_().filter(function (r) { return r.email === email; })
      .sort(function (a, b) { return b.row - a.row; })
      .forEach(function (r) { store.access.deleteRow(r.row); });
  } finally {
    lock.releaseLock();
  }
  ACCESS_ROWS_ = null;
  syncAccess_(allowedEmails_());
  // ניתוק מיידי של כניסות פעילות של הכתובת
  const props = PropertiesService.getScriptProperties();
  const all = props.getProperties();
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('sess_') !== 0) return;
    try { if (JSON.parse(all[k]).e === email) props.deleteProperty(k); } catch (_) {}
  });
  return { ok: true, users: listUsers_() };
}

function setRole_(rawEmail, admin) {
  ensureAccessHeader_();
  const email = normEmail_(rawEmail);
  if (email === ownerEmail_()) return { ok: false, error: 'בעלת המאגר תמיד מנהלת' };
  const row = accessRows_().filter(function (r) { return r.email === email; })[0];
  if (!row) return { ok: false, error: 'הכתובת לא ברשימה' };
  getStore_().access.getRange(row.row, 4).setValue(admin ? 'כן' : '');
  ACCESS_ROWS_ = null;
  return { ok: true, users: listUsers_() };
}

function findDocRow_(store, id) {
  const ids = store.docs.getRange(1, 1, Math.max(store.docs.getLastRow(), 1), 1).getValues();
  for (let i = 1; i < ids.length; i++) if (String(ids[i][0]) === String(id)) return i + 1;
  return 0;
}

function updateDoc_(id, rawTitle, rawDesc, rawLabels) {
  const title = clean_(rawTitle, 150);
  const description = clean_(rawDesc, 2000);
  const labels = cleanLabels_(rawLabels);
  if (!title) return { ok: false, error: 'צריך כותרת' };
  if (!labels.length) return { ok: false, error: 'צריך להשאיר לפחות תווית אחת' };
  const store = getStore_();
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const row = findDocRow_(store, id);
    if (!row) return { ok: false, error: 'החומר לא נמצא (אולי נמחק)' };
    store.docs.getRange(row, 3, 1, 3).setValues([[safe_(title), safe_(description), safe_(labels.join(', '))]]);
    ensureLabels_(store, labels);
  } finally {
    lock.releaseLock();
  }
  return { ok: true, title: title, description: description, labels: labels };
}

/** מחיקת חומר: מנהלות – כל חומר; משתמשות – רק מה שהן העלו. הקובץ עובר לאשפה ב-Drive (אפשר לשחזר 30 יום). */
function deleteDoc_(id, email, admin) {
  const store = getStore_();
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const row = findDocRow_(store, id);
    if (!row) return { ok: false, error: 'החומר לא נמצא (אולי כבר נמחק)' };
    const r = store.docs.getRange(row, 1, 1, HEADERS.length).getValues()[0];
    if (!admin && normEmail_(r[11]) !== email) return { ok: false, error: 'אפשר למחוק רק חומרים שהעלית בעצמך' };
    const fileId = String(r[10] || '');
    if (fileId) {
      try { DriveApp.getFileById(fileId).setTrashed(true); } catch (_) { /* הקובץ כבר נמחק */ }
    }
    store.docs.deleteRow(row);
  } finally {
    lock.releaseLock();
  }
  return { ok: true };
}

/* ---------- תמונות מקדימות ---------- */
// Google Drive יוצר תמונה מקדימה לכל קובץ (PDF, מצגות, וורד, תמונות). היא לרוב גדולה מדי לתא בגיליון,
// לכן האתר מבקש אותה (getThumb), מקטין אותה בדפדפן, ושולח בחזרה גרסה קטנה לשמירה (saveThumb).

function validThumb_(v) {
  v = String(v || '');
  return v.length <= MAX_THUMB_CHARS && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/.test(v);
}

/** התמונה המקדימה של Drive כ-data URL. בלי הגבלת גודל אם big, אחרת רק אם נכנסת לתא. */
function driveThumb_(file, big) {
  try {
    const blob = file.getThumbnail();
    if (!blob) return '';
    const bytes = blob.getBytes();
    if (!bytes.length || bytes.length > 4 * 1024 * 1024) return '';
    const url = 'data:' + (blob.getContentType() || 'image/png') + ';base64,' + Utilities.base64Encode(bytes);
    return big || validThumb_(url) ? url : '';
  } catch (_) {
    return '';
  }
}

function getThumb_(id) {
  const store = getStore_();
  const row = findDocRow_(store, id);
  if (!row) return { ok: false, error: 'החומר לא נמצא' };
  const r = store.docs.getRange(row, 11, 1, 4).getValues()[0]; // K..N
  if (r[2]) return { ok: true, data: '', has: true };
  if (!r[0]) return { ok: true, data: '' };
  let data = '';
  try { data = driveThumb_(DriveApp.getFileById(String(r[0])), true); } catch (_) {}
  if (!data) {
    const count = (Number(String(r[3] || '').split('|')[0]) || 0) + 1;
    store.docs.getRange(row, 14).setValue(count + '|' + Date.now());
    return { ok: true, data: '', giveUp: count >= MAX_THUMB_TRIES };
  }
  return { ok: true, data: data };
}

function saveThumb_(id, thumb) {
  if (!validThumb_(thumb)) return { ok: false, error: 'התמונה לא תקינה' };
  const store = getStore_();
  const row = findDocRow_(store, id);
  if (!row) return { ok: false, error: 'החומר לא נמצא' };
  store.docs.getRange(row, 13, 1, 2).setValues([[String(thumb), '']]);
  return { ok: true };
}

/* ---------- שם ותוויות אוטומטיים (Claude) ---------- */
// מפעילים כך: Apps Script ← הגדרות הפרויקט ← מאפייני סקריפט ← ANTHROPIC_API_KEY = המפתח מ-console.anthropic.com
// Claude מקבל את התמונה המקדימה של הקובץ (העמוד הראשון / התמונה עצמה) ואת רשימת התוויות, ומחזיר כותרת ותוויות.

const AI_MODEL = 'claude-opus-5-5';

function aiKey_() {
  return PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY') || '';
}

function labelList_(store) {
  const seen = {};
  return store.labels.getRange(1, 1, Math.max(store.labels.getLastRow(), 1), 1).getValues()
    .map(function (r) { return String(r[0] || '').trim(); })
    .filter(function (l) { if (!l || seen[l]) return false; seen[l] = true; return true; });
}

/** save=true: שומר בגיליון (אחרי העלאה). save=false: רק מחזיר הצעה (לחלון העריכה). */
function autoTag_(id, save) {
  const key = aiKey_();
  if (!key) return { ok: false, error: 'השם האוטומטי עוד לא הופעל: חסר מפתח של Claude בהגדרות הסקריפט.' };
  const store = getStore_();
  let row = findDocRow_(store, id);
  if (!row) return { ok: false, error: 'החומר לא נמצא' };
  const r = store.docs.getRange(row, 1, 1, 15).getValues()[0];

  let img = '';
  if (r[10]) { try { img = driveThumb_(DriveApp.getFileById(String(r[10])), true); } catch (_) {} }
  if (!img || img.length > 6500000) img = String(r[12] || '');
  if (!img) return { ok: true, pending: true }; // Google Drive עוד מכין את התמונה המקדימה

  const labels = labelList_(store);
  const s = askClaude_(key, img, String(r[7] || r[2] || ''), labels);
  if (!s.ok) return s;
  if (s.retry) return { ok: true, retry: true }; // Claude עמוס – האתר ינסה שוב
  if (!save) return { ok: true, title: s.title, labels: s.labels };

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    row = findDocRow_(store, id); // ייתכן שהשורה זזה בזמן שחיכינו ל-Claude
    if (!row) return { ok: false, error: 'החומר לא נמצא' };
    const cur = store.docs.getRange(row, 1, 1, 15).getValues()[0];
    const mode = String(cur[14] || '');
    const title = mode.indexOf('T') >= 0 && s.title ? s.title : String(cur[2] || '');
    const merged = cleanLabels_(String(cur[4] || '').split(',').concat(s.labels));
    store.docs.getRange(row, 3).setValue(safe_(title));
    store.docs.getRange(row, 5).setValue(safe_(merged.join(', ')));
    store.docs.getRange(row, 15).setValue('');
    ensureLabels_(store, merged);
    return { ok: true, title: title, labels: merged, saved: true };
  } finally {
    lock.releaseLock();
  }
}

function askClaude_(key, dataUrl, fileName, labels) {
  const m = String(dataUrl).match(/^data:(image\/(?:jpeg|png|gif|webp));base64,(.+)$/);
  if (!m) return { ok: false, error: 'אין תמונה מקדימה מתאימה לקובץ הזה' };

  const prompt = [
    'This image is a preview (the first page, or the picture itself) of a file uploaded to a private library of CBT',
    '(cognitive behavioral therapy) materials used by Israeli educators and therapists, mostly with children.',
    'Original file name: "' + fileName + '" (often meaningless, like "222" or "WhatsApp Image ...").',
    '',
    'Return:',
    '- title: a short, clear Hebrew title (2-7 words) saying what this material is. If a title is printed on it, use it.',
    '  For a book cover, use the book\'s name. Do not include the file name, dates or file type.',
    '- labels: 1-3 labels that fit, copied exactly from this list: ' + JSON.stringify(labels) + '.',
    '  Only if none of them fits, you may add one new short Hebrew label (1-3 words).',
  ].join('\n');

  const body = {
    model: AI_MODEL,
    max_tokens: 4000,
    output_config: {
      effort: 'low',
      format: {
        type: 'json_schema',
        schema: {
          type: 'object',
          properties: { title: { type: 'string' }, labels: { type: 'array', items: { type: 'string' } } },
          required: ['title', 'labels'],
          additionalProperties: false,
        },
      },
    },
    fallbacks: 'default',
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } },
        { type: 'text', text: prompt },
      ],
    }],
  };

  let res;
  try {
    res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
      method: 'post',
      contentType: 'application/json',
      headers: {
        'x-api-key': key,
        'anthropic-version': '2026-10-21',
        'anthropic-beta': 'server-side-fallback-2026-07-01',
      },
      payload: JSON.stringify(body),
      muteHttpExceptions: true,
    });
  } catch (err) {
    return { ok: false, error: 'לא הצלחנו להגיע ל-Claude: ' + err.message };
  }

  const code = res.getResponseCode();
  let j = {};
  try { j = JSON.parse(res.getContentText()); } catch (_) {}
  if (code === 401) return { ok: false, error: 'המפתח של Claude לא תקין. כדאי לבדוק את ANTHROPIC_API_KEY בהגדרות הסקריפט.' };
  if (code === 402 || (j.error && /credit|billing/i.test(j.error.message || ''))) return { ok: false, error: 'נגמרה היתרה בחשבון של Claude (console.anthropic.com).' };
  if (code === 429 || code >= 500) return { ok: true, retry: true };
  if (code !== 200) return { ok: false, error: 'Claude החזיר שגיאה (' + code + '): ' + ((j.error && j.error.message) || '') };
  if (j.stop_reason === 'refusal') return { ok: false, error: 'Claude לא הצליח לתת שם לקובץ הזה.' };

  const textBlock = (j.content || []).filter(function (b) { return b.type === 'text'; }).pop();
  let out;
  try { out = JSON.parse(textBlock.text); } catch (_) { return { ok: false, error: 'התשובה של Claude לא הייתה בפורמט הנכון.' }; }

  const title = clean_(out.title, 80);
  let fresh = 0;
  const picked = cleanLabels_(out.labels).filter(function (l) {
    if (labels.indexOf(l) >= 0) return true;
    if (fresh < 1 && l.length <= 30) { fresh++; return true; }
    return false;
  }).slice(0, 3);
  return { ok: true, title: title, labels: picked };
}
