/**
 * Flight Log – Google Sheet backend for the GitHub Pages dashboard.
 *
 * Anyone can READ the flight rows (that's what the public page shows).
 * Only someone with the PIN (TOKEN below) can ADD / EDIT / DELETE flights.
 * After 5 wrong PINs, editing locks for 24 hours (run unlock() to clear it sooner).
 * The sheet itself stays private; the page never links to it.
 *
 * SETUP (one time)
 * 1. In your Google Sheet: Extensions → Apps Script. Delete what's there, paste this file.
 * 2. Set TOKEN below to the token shown in the dashboard's "Connect" panel (or use
 *    the panel's "Copy script" button, which fills it in for you). Save.
 * 3. Deploy → New deployment → type "Web app".  Execute as: Me.  Who has access: Anyone.
 *    Approve the permission prompt, then copy the Web app URL (ends in /exec).
 * 4. On the dashboard, paste the URL + token into the Connect panel and press Connect.
 *
 * After changing this code: Deploy → Manage deployments → Edit (pencil) → Version: New version.
 * That keeps the same URL.
 */
var TOKEN = '__TOKEN__';   // your PIN for adding / editing flights
var MAIN = 'Flight Information';
var ALLOWED = [MAIN, 'Coords', 'Ground'];   // Ground = drives, trains, etc. (not flights)
// Your sheet's ID (the long code in its URL). Needed when the script isn't opened from the sheet itself.
var SHEET_ID = '';

function ss_() {
  return SHEET_ID ? SpreadsheetApp.openById(SHEET_ID) : SpreadsheetApp.getActiveSpreadsheet();
}

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.adsb) return send_(adsb_(p), p.callback);
  var out;
  try {
    out = p.range ? { ok: true, values: read_(p.range) }
                  : { ok: true, values: read_("'" + MAIN + "'!A:Z"), coords: read_('Coords!A:C'), ground: readOpt_('Ground!A:O') };
  } catch (err) {
    out = { ok: false, code: 'tool_error', error: String((err && err.message) || err) };
  }
  return send_(out, p.callback);
}

function doPost(e) {
  var body = {};
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || (e && e.parameter && e.parameter.payload) || '{}');
  } catch (x) {}
  var denied = auth_(body.token);
  if (denied) return send_(denied);
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = ss_();
    if (body.action === 'update') {
      var rg = range_(body.range);
      rg.offset(0, 0, body.values.length, body.values[0].length).setValues(body.values);
    } else if (body.action === 'append') {
      var sh = sheet_(String(body.range).split('!')[0]);
      body.values.forEach(function (r) { sh.appendRow(r); });
    } else if (body.action === 'rows') {
      var m = ss.getSheetByName(MAIN);
      (body.ops || []).forEach(function (op) {
        var row = Number(op.row);
        if (!(row >= 2)) throw new Error('Refusing to change the header row');
        if (op.op === 'insert') m.insertRowBefore(row);
        else if (op.op === 'delete') m.deleteRow(row);
        else throw new Error('Unknown row op');
      });
    } else if (body.action === 'multi') {
      (body.data || []).forEach(function (d) {
        range_(d.range).offset(0, 0, d.values.length, d.values[0].length).setValues(d.values);
      });
    } else if (body.action === 'noop') {
      // token check only
    } else {
      throw new Error('Unknown action');
    }
    SpreadsheetApp.flush();
    return send_({ ok: true });
  } catch (err) {
    return send_({ ok: false, code: 'tool_error', error: String((err && err.message) || err) });
  } finally {
    lock.releaseLock();
  }
}

function sheet_(name) {
  name = String(name).replace(/^'|'$/g, '');
  if (ALLOWED.indexOf(name) < 0) throw new Error('Sheet not allowed: ' + name);
  var sh = ss_().getSheetByName(name);
  if (!sh) throw new Error('Missing sheet: ' + name);
  return sh;
}

function range_(a1) {
  var i = String(a1).lastIndexOf('!');
  if (i < 0) throw new Error('Range needs a sheet name');
  return sheet_(a1.slice(0, i)).getRange(a1.slice(i + 1));
}

function read_(a1) {
  var rg = range_(a1);
  var sh = rg.getSheet();
  var last = Math.min(rg.getLastRow(), sh.getLastRow());
  if (last < rg.getRow()) return [];
  var v = sh.getRange(rg.getRow(), rg.getColumn(), last - rg.getRow() + 1, rg.getNumColumns()).getDisplayValues();
  while (v.length && v[v.length - 1].every(function (c) { return c === ''; })) v.pop();
  return v.map(function (r) { while (r.length && r[r.length - 1] === '') r.pop(); return r; });
}

function readOpt_(a1) {
  try { return read_(a1); } catch (e) { return []; }
}

function send_(obj, cb) {
  var json = JSON.stringify(obj);
  if (cb && /^[A-Za-z_$][\w$.]*$/.test(cb)) {
    return ContentService.createTextOutput(cb + '(' + json + ')').setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(json).setMimeType(ContentService.MimeType.JSON);
}

/**
 * NIGHTLY BACKUP
 * Run setupBackup() once (pick it in the toolbar, click Run). After that, every night around 3am
 * a hidden copy of the flight tab is saved as "Backup YYYY-MM-DD". The newest 14 are kept.
 * To restore: right-click the tab bar → View hidden sheets → pick a backup.
 */
var KEEP_BACKUPS = 14;

function setupBackup() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'backupNightly') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('backupNightly').timeBased().everyDays(1).atHour(3).create();
  backupNightly();
}

function backupNightly() {
  var ss = ss_();
  var src = ss.getSheetByName(MAIN);
  var name = 'Backup ' + Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd');
  var old = ss.getSheetByName(name);
  if (old) ss.deleteSheet(old);
  var copy = src.copyTo(ss).setName(name);
  // keep values only, so the backup never changes when formulas recalculate
  var rg = copy.getDataRange();
  rg.setValues(rg.getValues());
  copy.hideSheet();
  var backups = ss.getSheets().filter(function (s) { return /^Backup \d{4}-\d{2}-\d{2}$/.test(s.getName()); })
    .sort(function (a, b) { return a.getName() < b.getName() ? 1 : -1; });
  backups.slice(KEEP_BACKUPS).forEach(function (s) { ss.deleteSheet(s); });
}

/* ---------- Overhead now: live aircraft near a point (browsers can't call these feeds directly) ---------- */
function adsb_(p) {
  var la = Number(p.lat), lo = Number(p.lon), r = Math.min(250, Math.max(1, Math.round(Number(p.r) || 25)));
  if (!isFinite(la) || !isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) return { ok: false, error: 'bad location' };
  la = Math.round(la * 100) / 100; lo = Math.round(lo * 100) / 100;
  var cache = CacheService.getScriptCache(), key = 'adsb_' + la + '_' + lo + '_' + r, hit = cache.get(key);
  if (hit) return JSON.parse(hit);
  var feeds = [
    ['adsb.lol', 'https://api.adsb.lol/v2/point/' + la + '/' + lo + '/' + r],
    ['airplanes.live', 'https://api.airplanes.live/v2/point/' + la + '/' + lo + '/' + r],
    ['adsb.fi', 'https://opendata.adsb.fi/api/v2/lat/' + la + '/lon/' + lo + '/dist/' + r]];
  var last = '';
  for (var i = 0; i < feeds.length; i++) {
    try {
      var res = UrlFetchApp.fetch(feeds[i][1], { muteHttpExceptions: true, headers: { 'User-Agent': 'flight-log-dashboard (personal, non-commercial)' } });
      if (res.getResponseCode() !== 200) { last = feeds[i][0] + ': HTTP ' + res.getResponseCode(); continue; }
      var j = JSON.parse(res.getContentText()), L = j.ac || j.aircraft || [];
      var keep = ['hex', 'flight', 'r', 't', 'desc', 'lat', 'lon', 'alt_baro', 'alt_geom', 'gs', 'track', 'true_heading', 'baro_rate', 'geom_rate', 'squawk'];
      var ac = L.map(function (a) { var o = {}; keep.forEach(function (k) { if (a[k] !== undefined) o[k] = a[k]; }); return o; });
      var out = { ok: true, src: feeds[i][0], ac: ac };
      try { cache.put(key, JSON.stringify(out), 8); } catch (x) {}
      return out;
    } catch (err) { last = feeds[i][0] + ': ' + ((err && err.message) || err); }
  }
  return { ok: false, error: last || 'no feed answered' };
}

/* ---------- PIN check with lockout ---------- */
var MAX_TRIES = 5;
var LOCK_HOURS = 24;

function auth_(pin) {
  if (!TOKEN || TOKEN === '__TOKEN__') return { ok: false, code: 'bad_token', error: 'Set a PIN in the script first' };
  var p = PropertiesService.getScriptProperties();
  var until = Number(p.getProperty('lockUntil') || 0);
  if (Date.now() < until) {
    return { ok: false, code: 'locked', error: 'Too many wrong PINs. Editing is locked until ' + new Date(until).toLocaleString() + '.' };
  }
  if (String(pin) === String(TOKEN)) {
    if (p.getProperty('fails')) p.deleteProperty('fails');
    return null;
  }
  var fails = Number(p.getProperty('fails') || 0) + 1;
  if (fails >= MAX_TRIES) {
    p.setProperty('lockUntil', String(Date.now() + LOCK_HOURS * 3600 * 1000));
    p.deleteProperty('fails');
    return { ok: false, code: 'locked', error: 'Too many wrong PINs. Editing is locked for ' + LOCK_HOURS + ' hours.' };
  }
  p.setProperty('fails', String(fails));
  return { ok: false, code: 'bad_token', error: 'Wrong PIN' };
}

// Run this from the Apps Script editor if you ever lock yourself out.
function unlock() {
  var p = PropertiesService.getScriptProperties();
  p.deleteProperty('lockUntil');
  p.deleteProperty('fails');
}
