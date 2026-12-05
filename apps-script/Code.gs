/**
 * חומרי CBT – שרת Google Apps Script
 *
 * שומר קבצים שהועלו בתיקייה ב-Google Drive ומנהל את רשימת המסמכים והתוויות בגיליון Google Sheets.
 * התיקייה והגיליון נוצרים אוטומטית בהרצה הראשונה (או בהרצת setup מהעורך).
 *
 * קוד הכיתה נשמר ב"מאפייני הסקריפט" (Project Settings → Script properties) בשם CLASS_CODE,
 * כדי שלא יופיע בקוד הציבורי ב-GitHub.
 */

const DEFAULT_LABELS = ['עיוותי חשיבה', 'ספרים מומלצים', 'שירים', 'משחקים', 'מצגות', 'דיבור חיובי'];
const DOCS_SHEET = 'מסמכים';
const LABELS_SHEET = 'תוויות';
const HEADERS = ['מזהה', 'תאריך העלאה', 'כותרת', 'תיאור', 'תוויות', 'הועלה ע"י', 'סוג', 'שם קובץ', 'גודל (בתים)', 'קישור', 'מזהה קובץ ב-Drive'];
const MAX_BYTES = 30 * 1024 * 1024; // 30MB לקובץ
const MAX_LABELS = 12;
const MAX_FAILED_CODES = 25; // ניסיונות קוד שגויים בכל 10 דקות לפני חסימה זמנית

/* ---------- נקודות כניסה ---------- */

function doGet(e) {
  try {
    const action = (e && e.parameter && e.parameter.action) || 'list';
    if (action === 'list') return json_(Object.assign({ ok: true }, listAll_()));
    if (action === 'ping') return json_({ ok: true });
    return json_({ ok: false, error: 'פעולה לא מוכרת' });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

function doPost(e) {
  try {
    let req;
    try {
      req = JSON.parse(e.postData.contents);
    } catch (_) {
      return json_({ ok: false, error: 'בקשה לא תקינה' });
    }
    if (!checkCode_(req.code)) return json_({ ok: false, error: 'קוד הכיתה שגוי', badCode: true });

    if (req.action === 'checkCode') return json_({ ok: true });
    if (req.action === 'upload') return json_(upload_(req));
    return json_({ ok: false, error: 'פעולה לא מוכרת' });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

/** להריץ פעם אחת מהעורך: יוצר תיקייה וגיליון, מאשר הרשאות ומדפיס קישורים. */
function setup() {
  const store = getStore_();
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('CLASS_CODE')) {
    const code = 'cbt-' + Math.random().toString(36).slice(2, 8);
    props.setProperty('CLASS_CODE', code);
    Logger.log('נוצר קוד כיתה: ' + code + ' (אפשר לשנות ב-Project Settings → Script properties)');
  } else {
    Logger.log('קוד כיתה קיים: ' + props.getProperty('CLASS_CODE'));
  }
  Logger.log('תיקייה: ' + store.folder.getUrl());
  Logger.log('גיליון: ' + store.ss.getUrl());
}

/* ---------- לוגיקה ---------- */

function listAll_() {
  const store = getStore_();
  const values = store.docs.getDataRange().getValues();
  const docs = [];
  for (let i = 1; i < values.length; i++) {
    const r = values[i];
    if (!r[0] && !r[2]) continue; // שורה ריקה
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
    });
  }
  docs.sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; });

  const labelSet = {};
  const labels = [];
  store.labels.getRange(1, 1, Math.max(store.labels.getLastRow(), 1), 1).getValues().forEach(function (r) {
    const l = String(r[0] || '').trim();
    if (l && l !== 'תווית' && !labelSet[l]) { labelSet[l] = true; labels.push(l); }
  });
  // תוויות שנמצאות במסמכים אך נמחקו מגיליון התוויות
  docs.forEach(function (d) {
    d.labels.forEach(function (l) { if (!labelSet[l]) { labelSet[l] = true; labels.push(l); } });
  });
  return { docs: docs, labels: labels };
}

function upload_(req) {
  const title = clean_(req.title, 150);
  const description = clean_(req.description, 2000);
  const uploader = clean_(req.uploader, 60);
  const labels = (Array.isArray(req.labels) ? req.labels : [])
    .map(function (l) { return clean_(l, 40).replace(/,/g, ' '); })
    .filter(String)
    .filter(function (l, i, arr) { return arr.indexOf(l) === i; })
    .slice(0, MAX_LABELS);

  if (!labels.length) return { ok: false, error: 'יש לבחור לפחות תווית אחת' };

  let kind, fileName = '', size = 0, url, fileId = '';
  const store = getStore_();

  if (req.file && req.file.data) {
    fileName = clean_(req.file.name, 200) || 'קובץ';
    const bytes = Utilities.base64Decode(String(req.file.data));
    size = bytes.length;
    if (size > MAX_BYTES) return { ok: false, error: 'הקובץ גדול מדי (עד 30MB)' };
    const blob = Utilities.newBlob(bytes, String(req.file.type || 'application/octet-stream'), fileName);
    const file = store.folder.createFile(blob);
    file.setDescription([title, labels.join(', '), uploader].filter(String).join(' | '));
    try {
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    } catch (err) {
      // בחשבונות ארגוניים ייתכן ששיתוף ציבורי חסום – הקובץ עדיין נשמר
    }
    fileId = file.getId();
    url = file.getUrl();
    kind = 'file';
  } else if (req.link) {
    url = String(req.link).trim();
    if (!/^https?:\/\/\S+$/i.test(url) || url.length > 1000) return { ok: false, error: 'הקישור לא תקין' };
    kind = 'link';
  } else {
    return { ok: false, error: 'יש לצרף קובץ או קישור' };
  }

  const doc = {
    id: Utilities.getUuid(),
    date: new Date(),
    title: title || fileName || 'ללא שם',
  };

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    store.docs.appendRow([
      doc.id, doc.date, safe_(doc.title), safe_(description), safe_(labels.join(', ')),
      safe_(uploader), kind, safe_(fileName), size, url, fileId,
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
      labels: labels, uploader: uploader, kind: kind, fileName: fileName, size: size, url: url,
    },
  };
}

/* ---------- עזר ---------- */

function getStore_() {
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
        // להעביר את הגיליון לאותה תיקייה
        try { DriveApp.getFileById(sheetId).moveTo(DriveApp.getFolderById(folderId)); } catch (_) {}
      }
    } finally {
      lock.releaseLock();
    }
  }

  const ss = SpreadsheetApp.openById(sheetId);
  return {
    folder: DriveApp.getFolderById(folderId),
    ss: ss,
    docs: ss.getSheetByName(DOCS_SHEET) || ss.getSheets()[0],
    labels: ss.getSheetByName(LABELS_SHEET) || ss.insertSheet(LABELS_SHEET),
  };
}

function checkCode_(code) {
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('fails') || 0);
  if (fails >= MAX_FAILED_CODES) return false;
  const expected = PropertiesService.getScriptProperties().getProperty('CLASS_CODE');
  if (expected && String(code || '').trim().toLowerCase() === expected.trim().toLowerCase()) return true;
  cache.put('fails', String(fails + 1), 600);
  return false;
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
