const SHEET_ID = '1UOabcy7JwNISvqWqFVVWWfEVHfUOogYqVMRZa8ngBIc';
const MIN_APP_VERSION = 102;   // v61: app v102+ only (each tab tracks its own leave changes — a second tab can't put old leave back) · v60: app v101+ only (leave/sick edits during a sync no longer reverted) · v59: SyncLog sheet (skipped / refused saves) + serverTime for device clock correction · v58: monthly leave & sick email to branch managers (installLeaveMonthly) · v57: absence dates kept as yyyy-mm-dd text (Sheets was turning them into dates) · v56: serves WFM_Invoices + WFM_Jobs to Admin → Work vs invoicing · v55: app v91+ only sends the leave/training/allocation entries it changed — older copies put back stale allocations

// v68 read key: when the Script Property READ_KEY is set, job / staff / money / training data is only served (and syncs only
// accepted) with ?key= (GET) or "key" (POST) matching it. Until READ_KEY is set nothing changes. SDS and assessor feeds stay open.
function keyBad_(given) {
  const k = PropertiesService.getScriptProperties().getProperty('READ_KEY');
  return !!k && String(given || '') !== k;
}
const NEED_KEY = {ok: false, needKey: true, error: 'This device needs the schedule server key — enter it in Setup → Google Sheets connection (Server key).'};

function doPost(e) {
  // One writer at a time — device syncs and the WorkflowMax import share this lock
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(25000);
    const data = JSON.parse(e.postData.contents);
    if (data.action === 'wfmPushDates' && typeof wfmPushDates_ === 'function') return json(wfmPushDates_(data));   // Admin only; push key checked in wfm.gs
    if (data.action === 'arcpRecord') return json(keyBad_(data.key) ? NEED_KEY : arcpRecord_(data));                // ARCP Builder: plan built → log it
    if (data.action === 'docUpload') return json(docUpload_(data));                       // ARCP Builder admin: replace the fixed template (ADMIN_KEY)
    if (data.action === 'sync') {
      if (keyBad_(data.key)) return json(NEED_KEY);
      // v54: out-of-date copies of the app (open in a browser that hasn't been refreshed) are not allowed to save —
      // on 23 Nov 2026 one overwrote 261 jobs with stale data. They get told to refresh instead.
      const ver = parseInt(String(data.ver || '').replace(/^v/i, ''), 10) || 0;
      if (ver < MIN_APP_VERSION) syncLog_([[new Date(), 'refused', String(data.ver || ''), String(data.clientNow || ''), '', '', '', 'old app version — told to update']]);
      if (ver < MIN_APP_VERSION) return json({ ok: false, update: true,
        error: 'This copy of the schedule is out of date — press Ctrl+F5 (or Update now) to load the latest version. Your changes are kept on this device and will save after the update.' });
      return handleSync(data);
    }
    throw new Error('Unknown action');
  } catch(err) { return json({ok:false, error:err.message}); }
  finally { try { lock.releaseLock(); } catch(x) {} }
}

function doGet(e) {
  const p = e.parameter;
  // WorkflowMax connection (only active once the wfm script file is added)
  if (typeof wfmHandleGet === 'function' && (p.code || p.action === 'wfmAuth')) return wfmHandleGet(e);
  if (p.action === 'hsFeed') return handleHsFeed(p);                     // H&S back end only — needs HS_KEY
  if (p.action === 'sds') return json(sdsFeed_());                        // open: hazardous substances register (no personal data)
  if (p.action === 'assessors') return json(assessorsFeed_());            // open: WorkSafe public licence register
  if (keyBad_(p.key)) return json(NEED_KEY);                              // v68: everything below needs the read key once READ_KEY is set
  if (p.action === 'getJobs') return handleGetJobs();
  if (p.job && !p.action) return json(arcpJob_(p.job));                   // ARCP Builder: ?job=J015812
  if (p.action === 'arcpRequest') return json(arcpRequest_(p.job));        // schedule: Create ARCP clicked
  if (p.action === 'arcpLatest') return json(arcpLatest_());               // ARCP Builder on opening
  if (p.action === 'register') return json(registerFeed_());               // ARCP Builder: training register (tickets only)
  if (p.action === 'arcpJobs') return json(arcpJobs_());                   // ARCP Builder: job picker
  if (p.action === 'workDays') return json(workDaysFeed_(p.staff || ''));  // Admin → Site days (licence evidence from timesheets)
  if (p.action === 'jobHours') return json(jobHoursFeed_());               // Admin → Supervisor performance (who worked each job)
  if (p.action === 'jobCosts') return json(jobCostsFeed_());               // Admin → Supervisor performance (WorkflowMax actual cost per job)
  if (p.action === 'arcpLog') return json(arcpLogFeed_());                 // schedule: which jobs have an ARCP, on which template Rev
  if (DOC_FEED[p.action]) return json(docFeed_(p.action));                 // ARCP Builder: approved template / Method Library / blank SWMS
  return json({ok:false, error:'Unknown action'});
}

/** ARCP Builder lookup (v63): one job by job number, under the header names the builder recognises,
 *  dates as dd/mm/yyyy. Read-only. Details kept in the Checklist column (contact, manager, WorkSafe, scope)
 *  are lifted out so the builder sees them as ordinary columns. Returns {} when the job isn't found. */
/** Create ARCP (v63): the schedule records which job was asked for; the builder, on opening, fetches the latest
 *  request made in the last 2 minutes. Kept in the script cache only (gone after 10 minutes), nothing in the sheet. */
const ARCP_FRESH_SEC = 120;
function arcpRequest_(job) {
  job = String(job || '').trim().slice(0, 40);
  if (!/^[A-Za-z0-9\/ _-]+$/.test(job)) return {ok: false, error: 'No job number'};
  CacheService.getScriptCache().put('arcp_latest', JSON.stringify({job: job, at: Date.now()}), 600);
  return {ok: true};
}
function arcpLatest_() {
  let r = null; try { r = JSON.parse(CacheService.getScriptCache().get('arcp_latest') || 'null'); } catch (e) {}
  if (!r || !r.job) return {};
  const age = Math.round((Date.now() - r.at) / 1000);
  if (age > ARCP_FRESH_SEC) return {};
  const out = arcpJob_(r.job);
  if (!out['Job No']) return {};
  out['Requested'] = age + ' seconds ago';
  return out;
}
/** Site supervisor when the job has none set: the one listed site supervisor (Setup → Job lists) on the crew, if exactly one. */
function arcpSup_(ss, branch, crew, cls) {   // v65: "Name (B)" on the list = B Class supervisor only, never picked for Class A
  try {
    const ab = ss.getSheetByName('Absences'); if (!ab) return '';
    const row = ab.getDataRange().getValues().find(r => String(r[0]) === branch && absDate_(r[2]) === '__supervisors');
    const bOnly = x => /\(\s*B[^)]*\)\s*$/i.test(String(x || '')), clean = x => String(x || '').replace(/\s*\(\s*B[^)]*\)\s*$/i, '');
    const list = (row ? JSON.parse(row[3] || '[]') : []).filter(x => !(cls === 'Class A' && bOnly(x))).map(clean);
    const nm = x => String(x || '').toLowerCase().replace(/\s+/g, ' ').trim();
    const on = crew.filter(c => list.some(x => nm(x) === nm(c)));
    return on.length === 1 ? on[0] : '';
  } catch (e) { return ''; }
}
/** One-off, run from the editor: set a branch's site supervisor list (same row the app's Setup → Job lists writes). */
function setSupervisors_(branch, names) {
  const lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    const sh = SpreadsheetApp.openById(SHEET_ID).getSheetByName('Absences'), rows = sh.getDataRange().getValues();
    const i = rows.findIndex((r, k) => k > 0 && String(r[0]) === branch && absDate_(r[2]) === '__supervisors');
    const val = [branch, 'training', '__supervisors', JSON.stringify(names), new Date().toISOString()];
    if (i > 0) { sh.getRange(i + 1, 3).setNumberFormat('@'); sh.getRange(i + 1, 1, 1, 5).setValues([val]); }
    else { sh.getRange(sh.getLastRow() + 1, 3).setNumberFormat('@'); sh.appendRow(val); }
    return branch + ': ' + names.length;
  } finally { lock.releaseLock(); }
}
/** Training register for the ARCP Builder (v64). Read from the 'Training Register' tab of this Sheet.
 *  Only ticket columns are served — medicals, MOJ / MOE checks, driver licences and 'Other' are never read here,
 *  even if pasted into the tab. Same shape as the builder's people.js: n name, b branch, r role, s status,
 *  v values as written, e expiry dates (dd.mm.yyyy, 'BAD' when unreadable), h held (A / B / Supervise removal). */
const REG_COLS = [   // [header on the tab, key in the builder, kind]
  ['Site Safe', 'Site Safe', 'exp'], ['First Aid', 'First aid', 'exp'], ['B Class', 'B Class', 'held'], ['A Class', 'A Class', 'held'],
  ['Supervise', 'Supervise removal', 'held'], ['Face Fit Half', 'Face fit half', 'exp'], ['Face Fit Full', 'Face fit full', 'exp'],
  ['WAH Basic', 'Heights basic', 'exp'], ['WAH Advanced', 'Heights adv.', 'exp'], ['Confined Space', 'Confined space', 'exp'],
  ['MEWP', 'MEWP', 'exp'], ['Permit Receiver', 'Permit receiver', 'exp']];
const REG_HELD = {'B Class': 'B Class removal', 'A Class': 'A Class removal', 'Supervise removal': 'Supervise removal'};
const REG_SKIP = ['alistair ferens'];   // GM Operations — not removal crew
function registerFeed_() {
  const sh = SpreadsheetApp.openById(SHEET_ID).getSheetByName('Training Register');
  if (!sh) return {ok: false, error: 'No Training Register tab'};
  const rows = sh.getDataRange().getValues(), hdr = rows[0].map(h => String(h).trim()), col = h => hdr.indexOf(h);
  const tz = Session.getScriptTimeZone(), txt = v => v instanceof Date ? Utilities.formatDate(v, tz, 'dd.MM.yyyy') : String(v == null ? '' : v).trim();
  const out = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r], first = txt(row[col('First Name')]), last = txt(row[col('Surname')]);
    const n = (first + ' ' + last).replace(/\s+/g, ' ').trim();
    if (!first || REG_SKIP.indexOf(n.toLowerCase()) >= 0) continue;
    const p = {n: n, b: txt(row[col('Branch')]), r: txt(row[col('Role/Position')]), s: txt(row[col('Employee Status')]), v: {}, e: {}, h: {}};
    REG_COLS.forEach(([head, key, kind]) => {
      const i = col(head); if (i < 0) return;
      const v = txt(row[i]); const blank = !v || v === '.' || /^n\/?a$/i.test(v);
      if (kind === 'held') { if (REG_HELD[key]) p.h[REG_HELD[key]] = !blank; if (!blank) p.v[key] = v; return; }
      if (blank) return;
      p.v[key] = v;
      const m = /\((\d{2}\.\d{2}\.\d{4})\)/.exec(v) || /^(\d{2}\.\d{2}\.\d{4})$/.exec(v);
      p.e[key] = m ? m[1] : 'BAD';
    });
    ['B Class removal', 'A Class removal', 'Supervise removal'].forEach(k => { if (!(k in p.h)) p.h[k] = false; });
    out.push(p);
  }
  return {ok: true, source: 'TCL-404-2-F003 Training Register (tickets only)', updated: new Date().toISOString(), count: out.length, register: out};
}
/** v66: Hazardous Substances Register (TCL-402-9-F001) for the ARCP Builder, read from the 'SDS Register' tab.
 *  p product, x SDS expiry (yyyy-mm-dd), xd expired, f form, un UN class, hsr HSNO approval / group standard,
 *  c HSNO classification, st storage, h handling, ppe PPE. No personal data. */
function sdsFeed_() {
  const sh = SpreadsheetApp.openById(SHEET_ID).getSheetByName('SDS Register');
  if (!sh) return {ok: false, error: 'No SDS Register tab'};
  const rows = sh.getDataRange().getValues(), hdr = rows[0].map(h => String(h).trim()), tz = Session.getScriptTimeZone();
  const col = re => hdr.findIndex(h => re.test(h)), today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  const C = {p: col(/^Product/i), x: col(/Expiry/i), f: col(/^Form/i), v: col(/Volume/i), loc: col(/Location of SDS/i), un: col(/^UN class/i),
    hsr: col(/HSNO approval/i), c: col(/HSNO classification/i), st: col(/Storage location/i), sp: col(/Special storage/i), h: col(/Handling/i), ppe: col(/^PPE/i)};
  const t = (r, i) => { if (i < 0) return ''; const v = r[i]; return v instanceof Date ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : String(v == null ? '' : v).trim(); };
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i], p = t(r, C.p); if (!p) continue;
    const x = t(r, C.x), iso = /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : '';
    out.push({p: p, x: iso || x, xd: !!iso && iso < today, f: t(r, C.f), un: t(r, C.un), hsr: t(r, C.hsr), c: t(r, C.c),
      st: [t(r, C.st), t(r, C.sp)].filter(Boolean).join(' — '), h: t(r, C.h), ppe: t(r, C.ppe)});
  }
  out.sort((a, b) => a.p.localeCompare(b.p));
  return {ok: true, source: 'TCL-402-9-F001 Hazardous Substances Register', updated: new Date().toISOString(), count: out.length,
    expired: out.filter(x => x.xd).length, sds: out};
}
/** v66: jobs for the builder's picker — not done, finishing within the last 14 days or later. Job no, site, client, branch, dates, class. */
function arcpJobs_() {
  const ss = SpreadsheetApp.openById(SHEET_ID), tz = Session.getScriptTimeZone();
  const from = Utilities.formatDate(new Date(Date.now() - 14 * 864e5), tz, 'yyyy-MM-dd'), out = [];
  const d = v => v instanceof Date ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : String(v || '').slice(0, 10);
  for (const branch of ['Auckland', 'Wellington', 'Christchurch']) {
    const sh = ss.getSheetByName(branch); if (!sh) continue;
    sh.getDataRange().getValues().slice(1).forEach(r => {
      if (!r[1] || r[14] === 'Y' || r[13] === true || r[13] === 'Y' || r[13] === 'TRUE') return;
      const st = d(r[8]), fi = d(r[9]) || st; if (!st || fi < from) return;
      out.push({j: String(r[1]), s: String(r[3] || '').split(/\s+-\s+/)[0].trim().replace(/[,\s]+$/, ''), c: String(r[16] || ''), b: branch, d1: st, d2: fi, k: String(r[2] || '')});
    });
  }
  out.sort((a, b) => a.d1 < b.d1 ? -1 : a.d1 > b.d1 ? 1 : a.j.localeCompare(b.j));
  return {ok: true, count: out.length, jobs: out};
}
/** v67: Licensed asbestos assessors (WorkSafe public register, compiled by region), from the 'Assessors' tab.
 *  n name, lic licence no, st status, x expiry yyyy-mm-dd, ok licence current (Active and not past expiry),
 *  co company, ph phone, em email (company / work only — personal webmail never stored), web, rg regions[]. */
function assessorsFeed_() {
  const sh = SpreadsheetApp.openById(SHEET_ID).getSheetByName('Assessors');
  if (!sh) return {ok: false, error: 'No Assessors tab'};
  const tz = Session.getScriptTimeZone(), today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  const rows = sh.getDataRange().getValues(), out = [];
  const t = v => v instanceof Date ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : String(v == null ? '' : v).trim();
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i].map(t); if (!r[0]) continue;
    out.push({n: r[0], lic: r[1], st: r[2], x: r[3], ok: /^active$/i.test(r[2]) && (!r[3] || r[3] >= today), co: r[4], ph: r[5], em: r[6], web: r[7],
      rg: r[8].split(',').map(x => x.trim()).filter(Boolean)});
  }
  out.sort((a, b) => (a.co || '~').localeCompare(b.co || '~') || a.n.localeCompare(b.n));
  return {ok: true, source: 'WorkSafe NZ asbestos assessor licence register (compiled by region)', updated: new Date().toISOString(), count: out.length, assessors: out};
}
function arcpJob_(want) {
  want = String(want || '').trim().toLowerCase();
  if (!want) return {};
  const ss = SpreadsheetApp.openById(SHEET_ID), tz = Session.getScriptTimeZone();
  const nz = v => { if (!v) return ''; const d = v instanceof Date ? v : new Date(String(v).slice(0, 10) + 'T12:00:00');
    return isNaN(d) ? String(v) : Utilities.formatDate(d, tz, 'dd/MM/yyyy'); };
  const cls = c => { c = String(c || '').trim().toUpperCase(); if (!c) return '';
    if (/^A\b|^A\/?B$|^AB$/.test(c)) return 'Class A'; if (/^B\b|^ROOF/.test(c)) return 'Class B'; return 'Non-asbestos'; };
  for (const branch of ['Auckland', 'Wellington', 'Christchurch']) {
    const sh = ss.getSheetByName(branch); if (!sh) continue;
    const rows = sh.getDataRange().getValues();
    for (let r = 1; r < rows.length; r++) {
      const row = rows[r];
      if (String(row[1]).trim().toLowerCase() !== want || row[14] === 'Y') continue;
      let ck = {}, ov = {}; try { ck = JSON.parse(row[17] || '{}'); } catch (e) {} try { ov = JSON.parse(row[19] || '{}'); } catch (e) {}
      const w = ck.wfm || {}, crew = [];
      [String(row[10] || '')].concat(Object.keys(ov).map(k => ov[k])).forEach(s => String(s || '').split(',').forEach(n => {
        n = n.trim(); if (n && n !== '__OFF__' && crew.indexOf(n) < 0) crew.push(n); }));
      const site = String(row[3] || '');
      return {
        'Job No': String(row[1]), 'Site Address': site.split(/\s+-\s+/)[0].trim().replace(/[,\s]+$/, ''), 'Client': String(row[16] || ''), 'Branch': branch,
        'Class of Work': cls(row[2]), 'Client Contact': ck.contact || '', 'Start Date': nz(row[8]), 'Completion Date': nz(row[9] || row[8]),
        'Work Scope': w.scope || '', 'Project Manager': ck.manager || w.manager || '', 'Supervisor': ck.supervisor || arcpSup_(ss, branch, crew, cls(row[2])), 'WorkSafe Ref': ck.worksafe || w.worksafe || '',
        'Assessor': ck.assessor || '', 'Crew': crew.join(', '), 'Folder No': ck.folder_val || '', 'Schedule Class': String(row[2] || '')
      };
    }
  }
  return {};
}

function fmtDate(val) {
  if (!val) return '';
  if (val instanceof Date) {
    return Utilities.formatDate(val, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  }
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  if (!isNaN(d)) return Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  return '';
}

function handleSync(data) {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const headers = [
    'ID','Job No','Class','Site','Value','WFM Hrs','Staff','Duration',
    'Start','Finish','Resources','Work Sat','Work Sun','Done','Deleted',
    'Project','Client','Checklist','SchedPattern','DayOverrides','Timestamp'
  ];
  const incomingJobs = data.jobs || [];
  _skipped = []; _syncVer = String(data.ver||''); _syncNow = String(data.clientNow||'');

  for (const branch of ['Auckland','Wellington','Christchurch']) {
    let sheet = ss.getSheetByName(branch);
    if (!sheet) sheet = ss.insertSheet(branch);

    // Read existing rows keyed by ID
    const existing = {};
    const sheetData = sheet.getDataRange().getValues();
    for (let i = 1; i < sheetData.length; i++) {
      const row = sheetData[i];
      const id = String(row[0]||'').trim();
      if (id) existing[id] = row;
    }

    // Merge incoming jobs for this branch — but only if the incoming copy is
    // newer than (or equal to) what's already on the sheet. This stops a stale
    // device from overwriting a fresher edit (e.g. a per-day staff change).
    const incoming = incomingJobs.filter(j => j.branch === branch);
    for (const j of incoming) {
      const id = String(j.id||j.jobno||'').trim();
      if (!id) continue;
      const prev = existing[id];
      const prevTs = prev ? String(prev[20]||'') : '';   // col 20 = ts
      const incTs  = String(j.ts||'');
      // If we already hold a strictly newer version, keep it — skip this push.
      if (prev && prevTs && incTs && new Date(incTs) < new Date(prevTs)) {
        // only worth logging when the device's copy actually differs (crew / dates / day crew)
        if (String(prev[10]||'') !== String(j.resource||'') || String(prev[19]||'{}') !== JSON.stringify(j.dayOverrides||{}) || fmtDate(prev[8]) !== String(j.start||'') || fmtDate(prev[9]) !== String(j.finish||''))
          _skipped.push({id: id, jobno: String(j.jobno||''), branch: branch, inc: incTs, prev: prevTs});
        continue;
      }
      existing[id] = [
        id,
        j.jobno||'',
        j.jclass||'',
        j.site||'',
        j.val||0,
        j.wfm||0,
        j.staff||0,
        j.dur||0,
        j.start||'',
        j.finish||'',
        j.resource||'',
        j.workSat?'Y':'',
        j.workSun?'Y':'',
        j.done?'Y':'',
        j._del?'Y':'',                              // deletion flag
        j.project||'',                              // project grouping
        j.client||'',                               // client name
        JSON.stringify(j.checklist||{}),            // checklist state
        JSON.stringify(j.schedPattern||{type:'full'}), // schedule pattern
        JSON.stringify(j.dayOverrides||{}),         // per-day overrides
        j.ts||new Date().toISOString()
      ];
    }

    // Write back — exclude deleted jobs from sheet display but keep them briefly
    // Actually filter out deleted so they don't come back on other devices
    // Deleted jobs are kept as tombstones (Deleted = Y) for 60 days so a device holding an
    // older copy can't push them back; handleGetJobs never returns them.
    const _cut = Date.now() - 60*86400000;
    const rows = Object.values(existing).filter(r => r[14] !== 'Y' || new Date(String(r[20]||0)).getTime() > _cut); // col 14 = Deleted, col 20 = ts

    sheet.clearContents();
    sheet.getRange(1,1,1,headers.length).setValues([headers])
         .setFontWeight('bold').setBackground('#2B2D2F').setFontColor('#A8C800');
    if (rows.length > 0) sheet.getRange(2,1,rows.length,headers.length).setValues(rows);
  }

  // Sync staff — v53: changes arrive as add / remove / rename operations, so removals stick.
  // Removed names are kept as "removed" rows (tombstones) so a device with an old list can't add them back.
  if (data.staffOps || data.staff) {
    let staffSheet = ss.getSheetByName('Staff');
    if (!staffSheet) staffSheet = ss.insertSheet('Staff');
    const BRS = ['Auckland','Wellington','Christchurch'];
    const nk = function(n) { return String(n || '').trim().toLowerCase().replace(/\s+/g, ' '); };
    // rows: key "branch|name" → {br, name, removed, changed}
    const rows = {};
    staffSheet.getDataRange().getValues().slice(1).forEach(function(r) {
      const br = String(r[0] || '').trim(), name = String(r[1] || '').trim();
      if (!br || !name || BRS.indexOf(br) < 0) return;
      rows[br + '|' + nk(name)] = {br: br, name: name, removed: String(r[2] || '').toLowerCase() === 'removed', changed: r[3] || ''};
    });
    const now = new Date().toISOString();
    const setActive = function(br, name) { if (BRS.indexOf(br) < 0 || !String(name || '').trim()) return; rows[br + '|' + nk(name)] = {br: br, name: String(name).trim(), removed: false, changed: now}; };
    const setRemoved = function(br, name) { const k = br + '|' + nk(name); if (rows[k]) { rows[k].removed = true; rows[k].changed = now; } else if (BRS.indexOf(br) >= 0 && name) rows[k] = {br: br, name: String(name).trim(), removed: true, changed: now}; };
    if (Array.isArray(data.staffOps) && data.staffOps.length) {
      data.staffOps.forEach(function(o) {
        if (!o || !o.br) return;
        if (o.op === 'add') setActive(o.br, o.name);
        else if (o.op === 'remove') setRemoved(o.br, o.name);
        else if (o.op === 'rename' && o.to) { setRemoved(o.br, o.name); setActive(o.br, o.to); }
        else if (o.op === 'setAll' && Array.isArray(o.list)) {   // admin "force overwrite": this list becomes the branch roster
          const keep = {}; o.list.forEach(function(n) { keep[nk(n)] = 1; setActive(o.br, n); });
          Object.keys(rows).forEach(function(k) { const x = rows[k]; if (x.br === o.br && !x.removed && !keep[nk(x.name)]) setRemoved(x.br, x.name); });
        }
      });
    } else if (data.staff && data.staffEdit) {
      // older app versions send the whole list: add new names only, never revive removed ones
      BRS.forEach(function(br) { (data.staff[br] || []).forEach(function(name) {
        const k = br + '|' + nk(name); if (!rows[k]) setActive(br, name);
      }); });
    }
    const out = Object.keys(rows).map(function(k) { return rows[k]; })
      .sort(function(a, b) { return BRS.indexOf(a.br) - BRS.indexOf(b.br) || (a.removed - b.removed) || a.name.localeCompare(b.name); })
      .map(function(x) { return [x.br, x.name, x.removed ? 'removed' : '', x.changed]; });
    staffSheet.clearContents();
    staffSheet.getRange(1,1,1,4).setValues([['Branch','Name','Status','Changed']])
              .setFontWeight('bold').setBackground('#2B2D2F').setFontColor('#A8C800');
    if (out.length) staffSheet.getRange(2,1,out.length,4).setValues(out);
  }

  // ── Absences (Leave & Training) ──────────────────────────
  if (data.leave || data.training) {
    let absSheet = ss.getSheetByName('Absences');
    if (!absSheet) absSheet = ss.insertSheet('Absences');

    // Read existing absence rows keyed by "branch|type|date"
    const existingAbs = {};
    const absData = absSheet.getDataRange().getValues();
    for (let i = 1; i < absData.length; i++) {
      const row = absData[i];
      const d = absDate_(row[2]);
      const key = String(row[0]||'')+'|'+String(row[1]||'')+'|'+d;
      if (key === '||') continue;
      if (existingAbs[key]) {                       // same day stored twice (date + text) → one row, names combined
        let a = [], b = []; try { a = JSON.parse(existingAbs[key][3] || '[]'); } catch (e) {} try { b = JSON.parse(row[3] || '[]'); } catch (e) {}
        if (Array.isArray(a) && Array.isArray(b)) b.forEach(n => { if (a.indexOf(n) < 0) a.push(n); });
        existingAbs[key] = [row[0], row[1], d, JSON.stringify(a), row[4]];
      } else existingAbs[key] = [row[0], row[1], d, row[3], row[4]];
    }

    // Merge incoming leave and training
    for (const type of ['leave','training']) {
      const incoming = data[type] || {};
      for (const br of ['Auckland','Wellington','Christchurch']) {
        const brData = incoming[br] || {};
        // v62 guard: a device that started empty (cache cleared, storage dropped) can send "everything removed".
        // 8+ dated entries cleared at once AND 60%+ of what the branch has → refuse the clears, keep the rest, log it.
        const _have = Object.keys(existingAbs).filter(k => k.indexOf(br+'|'+type+'|') === 0 && k.split('|')[2].indexOf('__') !== 0).length;
        const _clr = Object.keys(brData).filter(d => !(brData[d] && brData[d].length) && String(d).indexOf('__') !== 0).length;
        const _block = _clr >= 8 && _clr >= _have * 0.6;
        if (_block) { try { let lg = ss.getSheetByName('Log') || ss.insertSheet('Log'); lg.appendRow([new Date(), 'Leave guard', 'Refused clearing '+_clr+' of '+_have+' '+br+' '+type+' days (app '+(data.ver||'?')+')', data.ts||'']); } catch (e) {} }
        for (const [date, staff] of Object.entries(brData)) {
          const key = br+'|'+type+'|'+absDate_(date);
          if (_block && !(staff && staff.length) && String(date).indexOf('__') !== 0) continue;
          if (staff && staff.length > 0) {
            existingAbs[key] = [br, type, absDate_(date), JSON.stringify(staff), new Date().toISOString()];
          } else {
            delete existingAbs[key]; // cleared by device — remove from sheet
          }
        }
      }
    }

    const absHeaders = ['Branch','Type','Date','Staff','Timestamp'];
    absSheet.clearContents();
    absSheet.getRange(1,1,1,5).setValues([absHeaders])
            .setFontWeight('bold').setBackground('#2B2D2F').setFontColor('#A8C800');
    const absRows = Object.values(existingAbs);
    if (absRows.length > 0) { absSheet.getRange(2,3,absRows.length,1).setNumberFormat('@'); absSheet.getRange(2,1,absRows.length,5).setValues(absRows); }
  }

  // Log
  let log = ss.getSheetByName('Log');
  if (!log) log = ss.insertSheet('Log');
  log.appendRow([new Date(), 'Sync', incomingJobs.length+' jobs', data.ts||'']);

  // H&S app feed: crew by day etc., worked out by the schedule app (never stops a sync if it fails)
  try { if (data.hsFeed) hsStoreFeed_(ss, data.hsFeed); } catch (err) { console.error('hsFeed store: ' + err.message); }

  return handleGetJobs();
}

function handleGetJobs() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const allJobs = [];

  for (const branch of ['Auckland','Wellington','Christchurch']) {
    const sheet = ss.getSheetByName(branch);
    if (!sheet) continue;
    const data = sheet.getDataRange().getValues();
    for (let i = 1; i < data.length; i++) {
      const row = data[i];
      if (!row[1]) continue; // skip empty rows
      if (row[14] === 'Y') continue; // deleted (tombstone) — never sent to devices

      // Parse JSON fields safely
      let checklist = {};
      let schedPattern = {type:'full'};
      let dayOverrides = {};
      try { checklist = JSON.parse(row[17]||'{}'); } catch(e) {}
      try { schedPattern = JSON.parse(row[18]||'{"type":"full"}'); } catch(e) {}
      try { dayOverrides = JSON.parse(row[19]||'{}'); } catch(e) {}

      allJobs.push({
        id:          String(row[0]||row[1]),
        jobno:       String(row[1]||''),
        jclass:      String(row[2]||''),
        site:        String(row[3]||''),
        val:         Number(row[4])||0,
        wfm:         Number(row[5])||0,
        staff:       Number(row[6])||0,
        dur:         Number(row[7])||0,
        start:       fmtDate(row[8]),
        finish:      fmtDate(row[9]),
        resource:    String(row[10]||''),
        workSat:     row[11]==='Y',
        workSun:     row[12]==='Y',
        done:        row[13]==='Y',
        // row[14] = Deleted — excluded from results (filtered out above)
        project:     String(row[15]||''),
        client:      String(row[16]||''),
        checklist:   checklist,
        schedPattern: schedPattern,
        dayOverrides: dayOverrides,
        branch:      branch,
        ts:          String(row[20]||'')
      });
    }
  }

  // Staff
  const staff = {Auckland:[], Wellington:[], Christchurch:[]};
  const staffSheet = ss.getSheetByName('Staff');
  if (staffSheet) {
    const staffData = staffSheet.getDataRange().getValues();
    for (let i = 1; i < staffData.length; i++) {
      const br = staffData[i][0];
      const name = String(staffData[i][1]||'').trim();
      const removed = String(staffData[i][2]||'').toLowerCase() === 'removed';
      if (br && name && staff[br] && !removed && staff[br].indexOf(name) < 0) staff[br].push(name);
    }
  }

  // Absences — return leave & training for all branches
  const leave    = {Auckland:{}, Wellington:{}, Christchurch:{}};
  const training = {Auckland:{}, Wellington:{}, Christchurch:{}};
  const absSheet = ss.getSheetByName('Absences');
  if (absSheet) {
    const absData = absSheet.getDataRange().getValues();
    for (let i = 1; i < absData.length; i++) {
      const row   = absData[i];
      const br    = String(row[0]||'').trim();
      const type  = String(row[1]||'').trim();
      const date  = absDate_(row[2]);
      let   names = [];
      try { names = JSON.parse(row[3]||'[]'); } catch(e) {}
      if (br && type && date && names.length) {
        const tgt = type === 'leave' ? leave[br] : type === 'training' ? training[br] : null;
        if (tgt) { if (tgt[date] && Array.isArray(tgt[date]) && Array.isArray(names)) names.forEach(n => { if (tgt[date].indexOf(n) < 0) tgt[date].push(n); }); else tgt[date] = names; }
      }
    }
  }

  // WorkflowMax monthly actuals (filled by the wfm script once it is connected)
  const wfmMonthly = {Auckland:{}, Wellington:{}, Christchurch:{}, Unassigned:{}};
  const wmSheet = ss.getSheetByName('WFM_Monthly');
  if (wmSheet && wmSheet.getLastRow() > 1) {
    const wmCols = Math.max(7, wmSheet.getLastColumn());
    wmSheet.getRange(2, 1, wmSheet.getLastRow() - 1, wmCols).getValues().forEach(function(r) {
      const ym = r[0] instanceof Date ? Utilities.formatDate(r[0], 'Pacific/Auckland', 'yyyy-MM') : String(r[0] || '').slice(0, 7);
      const br = String(r[1] || '').trim();
      const hasCost = wmCols >= 8;   // 'Labour cost' column (wfm v3 with timesheet costs)
      if (ym && wfmMonthly[br]) wfmMonthly[br][ym] = {inv: Number(r[2]) || 0, n: Number(r[3]) || 0, hrs: Number(r[4]) || 0, bill: Number(r[5]) || 0, cost: hasCost ? (Number(r[6]) || 0) : 0};
    });
    wfmMonthly.updated = String(wmSheet.getRange(2, wmCols >= 8 ? 8 : 7).getValue() || '');
  }

  // WorkflowMax invoices, last 4 months (filled by the wfm script v7+) — Admin → Work vs invoicing
  const wfmInvoices = [];
  const ivSheet = ss.getSheetByName('WFM_Invoices');
  if (ivSheet && ivSheet.getLastRow() > 1) ivSheet.getRange(2, 1, ivSheet.getLastRow() - 1, 10).getValues().forEach(function(r) {
    const d = r[1] instanceof Date ? Utilities.formatDate(r[1], 'Pacific/Auckland', 'yyyy-MM-dd') : String(r[1] || '').slice(0, 10);
    if (r[0] && d) wfmInvoices.push({no: String(r[0]), d: d, u: String(r[2] || ''), jn: String(r[3] || ''), nm: String(r[4] || ''), cl: String(r[5] || ''), amt: Number(r[6]) || 0, st: String(r[7] || ''), ty: String(r[8] || ''), br: String(r[9] || '')});
  });

  // Open WorkflowMax jobs (wfm script v7+, every 6 h) — check for jobs missing from the schedule
  const wfmJobs = [];
  const wjSheet = ss.getSheetByName('WFM_Jobs');
  if (wjSheet && wjSheet.getLastRow() > 1) wjSheet.getRange(2, 1, wjSheet.getLastRow() - 1, 10).getValues().forEach(function(r) {
    const f = v => v instanceof Date ? Utilities.formatDate(v, 'Pacific/Auckland', 'yyyy-MM-dd') : String(v || '').slice(0, 10);
    if (r[0]) wfmJobs.push({no: String(r[0]), u: String(r[1] || ''), nm: String(r[2] || ''), st: String(r[3] || ''), br: String(r[4] || ''), s: f(r[6]), d: f(r[7]), cl: String(r[8] || ''), at: r[9] instanceof Date ? r[9].toISOString() : String(r[9] || '')});
  });

  // WorkflowMax timesheet names that didn't match anyone on the roster (Setup → WorkflowMax staff names)
  const wfmUnmatched = [];
  const unSheet = ss.getSheetByName('WFM_Unmatched');
  if (unSheet && unSheet.getLastRow() > 1) unSheet.getRange(2, 1, unSheet.getLastRow() - 1, 3).getValues().forEach(function(r) {
    if (r[0]) wfmUnmatched.push({name: String(r[0]), job: String(r[1] || ''), date: r[2] instanceof Date ? Utilities.formatDate(r[2], 'Pacific/Auckland', 'yyyy-MM-dd') : String(r[2] || '')});
  });

  // H&S status for today (cached every 15 min from the H&S back end by hsStatusRefresh)
  const hsStatus = {};
  const hsSh = ss.getSheetByName('HS_Status');
  if (hsSh && hsSh.getLastRow() > 1) {
    const today = Utilities.formatDate(new Date(), 'Pacific/Auckland', 'yyyy-MM-dd');
    hsSh.getRange(2, 1, hsSh.getLastRow() - 1, 4).getValues().forEach(function(r) {
      const d = r[1] instanceof Date ? Utilities.formatDate(r[1], 'Pacific/Auckland', 'yyyy-MM-dd') : String(r[1] || '');
      if (r[0] && d === today) { try { hsStatus[String(r[0])] = JSON.parse(r[2]); } catch (e) {} }
    });
  }

  if (_skipped.length) syncLog_(_skipped.map(function(x){ return [new Date(), 'kept newer', _syncVer, _syncNow, x.branch, x.jobno || x.id, x.inc, 'server copy ' + x.prev + ' is newer — device change not saved']; }));
  return json({ok:true, serverTime:new Date().toISOString(), skipped:_skipped, jobs:allJobs, staff:staff, leave:leave, training:training, wfmMonthly:wfmMonthly, wfmInvoices:wfmInvoices, wfmJobs:wfmJobs, wfmUnmatched:wfmUnmatched, hsStatus:hsStatus, count:allJobs.length});
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}



// ─────────────────────────────────────────────────────────────────────────────
// Daily "no crew" email — jobs starting in the next working days with nobody named.
// Who gets it:
//   • each job's TechClean manager / supervisor — their own jobs only. Emails are entered in the app
//     (Setup → Manager / supervisor emails) and ride the Absences sync (Auckland | training | __mgrEmails).
//   • optional overview of everything: Script Property ALERT_EMAILS = a@x.co.nz, b@x.co.nz
//     (optional per branch: ALERT_EMAILS_AUCKLAND / _WELLINGTON / _CHRISTCHURCH)
// Sent through Microsoft 365 (see m365Send_ below) — nothing goes out until M365_* properties are set.
// Setup (once): run installNoCrewAlert and approve the permissions. noCrewTest = dry run.
// ─────────────────────────────────────────────────────────────────────────────
const ALERT_DAYS = 5;   // working days ahead to check
function installNoCrewAlert() {
  ScriptApp.getProjectTriggers().filter(function(t){ return t.getHandlerFunction() === 'noCrewAlert'; }).forEach(function(t){ ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('noCrewAlert').timeBased().everyDays(1).atHour(6).inTimezone('Pacific/Auckland').create();
}
function noCrewAlert() { return noCrewRun_(false); }
function noCrewTest() { const r = noCrewRun_(true); Logger.log(JSON.stringify(r, null, 2)); return r; }

function noCrewRun_(dryRun) {
  const tz = 'Pacific/Auckland', now = new Date();
  const dow = Number(Utilities.formatDate(now, tz, 'u'));   // 1 = Mon … 7 = Sun
  if (!dryRun && dow > 5) return {skipped: 'weekend'};
  const props = PropertiesService.getScriptProperties();
  const ss = SpreadsheetApp.openById(SHEET_ID);
  // next ALERT_DAYS working days (Mon–Fri) from today
  const days = []; let c = new Date(now.getTime());
  while (days.length < ALERT_DAYS) { const u = Number(Utilities.formatDate(c, tz, 'u')); if (u <= 5) days.push(Utilities.formatDate(c, tz, 'yyyy-MM-dd')); c = new Date(c.getTime() + 86400000); }
  const fmt = function(v){ return v instanceof Date ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : String(v || '').slice(0, 10); };
  const result = {};
  ['Auckland', 'Wellington', 'Christchurch'].forEach(function(br) {
    const sh = ss.getSheetByName(br); if (!sh) return;
    const list = [];
    sh.getDataRange().getValues().slice(1).forEach(function(r) {
      if (!r[0] || r[13] === 'Y' || r[14] === 'Y') return;            // done / deleted
      let ck = {}, ov = {}; try { ck = JSON.parse(r[17] || '{}'); } catch (e) {} try { ov = JSON.parse(r[19] || '{}'); } catch (e) {}
      if (ck.closeout === 'hold' || ck.closeout === 'finished' || ck.closeout === 'invoiced') return;
      const st = fmt(r[8]), fi = fmt(r[9]) || st; if (!st) return;
      const need = Number(r[6]) || 0;
      const whole = String(r[10] || '').split(',').map(function(x){ return x.trim(); }).filter(String);
      const empty = days.filter(function(d) {
        if (d < st || d > fi) return false;
        const o = ov[d]; if (o === '__OFF__') return false;
        const crew = (o != null && String(o).trim() !== '') ? String(o).split(',').filter(function(x){ return x.trim(); }) : whole;
        return crew.length === 0 || (need && crew.length < need);
      });
      if (empty.length) list.push({job: String(r[1] || ''), site: String(r[3] || ''), first: empty[0], days: empty.length, mgr: String(ck.manager || '').trim(),
        none: empty.some(function(d){ const o = ov[d]; const crew = (o != null && String(o).trim() !== '') ? String(o).split(',').filter(function(x){ return x.trim(); }) : whole; return !crew.length; })});
    });
    if (list.length) result[br] = list.sort(function(a, b){ return a.first.localeCompare(b.first); });
  });
  // manager / supervisor emails from the app (Setup)
  const mgrEmail = {};
  const ab = ss.getSheetByName('Absences');
  if (ab) ab.getDataRange().getValues().slice(1).forEach(function(r) {
    if (String(r[2]) !== '__mgrEmails') return;
    try { (JSON.parse(r[3] || '[]') || []).forEach(function(m){ if (m && m.name && m.email) mgrEmail[String(m.name).trim().toLowerCase()] = String(m.email).trim(); }); } catch (e) {}
  });
  const byMgr = {};
  Object.keys(result).forEach(function(br){ result[br].forEach(function(x){
    const e = mgrEmail[x.mgr.toLowerCase()]; if (!e) return;
    const o = byMgr[e] || (byMgr[e] = {name: x.mgr, items: {}}); (o.items[br] = o.items[br] || []).push(x); }); });
  if (dryRun) return {jobs: result, managers: Object.keys(byMgr).map(function(e){ return e + ' (' + byMgr[e].name + '): ' + Object.keys(byMgr[e].items).map(function(b){ return byMgr[e].items[b].map(function(x){ return x.job; }).join(', '); }).join(', '); })};
  if (!Object.keys(result).length) return result;
  const nice = function(d){ return Utilities.formatDate(new Date(d + 'T12:00:00'), tz, 'EEE d MMM'); };
  const block = function(br, src){ src = src || result; return '<h3 style="font-family:Arial;color:#E8192C;margin:18px 0 6px">' + br + '</h3><table style="font-family:Arial;font-size:13px;border-collapse:collapse">' +
    src[br].map(function(x){ return '<tr><td style="padding:3px 12px 3px 0"><b>' + x.site + '</b> ' + x.job + '</td><td style="padding:3px 12px 3px 0">' + (x.none ? '<span style="color:#C000C0">no crew</span>' : 'short of crew') + '</td><td style="padding:3px 12px 3px 0">from ' + nice(x.first) + ' · ' + x.days + ' day' + (x.days !== 1 ? 's' : '') + '</td><td style="color:#777">' + (x.mgr || '') + '</td></tr>'; }).join('') + '</table>'; };
  const send = function(to, brs) {
    if (!to || !brs.length) return;
    const n = brs.reduce(function(a, b){ return a + result[b].length; }, 0);
    m365Send_({to: to, subject: 'Schedule: ' + n + ' job' + (n !== 1 ? 's' : '') + ' need crew in the next ' + ALERT_DAYS + ' working days',
      htmlBody: '<p style="font-family:Arial">These jobs have days with no crew (or fewer than needed) named in the Operations Schedule. Please allocate crew in Resources.</p>' + brs.map(block).join('') +
        '<p style="font-family:Arial;font-size:12px;color:#777;margin-top:18px">Sent daily at 6am on weekdays by the TechClean Operations Schedule.</p>'});
  };
  const all = Object.keys(result);
  // each manager / supervisor: their own jobs
  Object.keys(byMgr).forEach(function(e) {
    const o = byMgr[e], brs = Object.keys(o.items), n = brs.reduce(function(a, b){ return a + o.items[b].length; }, 0);
    m365Send_({to: e, subject: 'Schedule: ' + (n === 1 ? '1 of your jobs needs' : n + ' of your jobs need') + ' crew in the next ' + ALERT_DAYS + ' working days',
      htmlBody: '<p style="font-family:Arial">Hi ' + o.name.split(' ')[0] + ', these jobs you look after have days with no crew (or fewer than needed) in the Operations Schedule. Please allocate crew in Resources.</p>' +
        brs.map(function(b){ return block(b, o.items); }).join('') +
        '<p style="font-family:Arial;font-size:12px;color:#777;margin-top:18px">Sent daily at 6am on weekdays by the TechClean Operations Schedule.</p>'});
  });
  // overview recipients: everything
  send(props.getProperty('ALERT_EMAILS'), all);
  all.forEach(function(br){ send(props.getProperty('ALERT_EMAILS_' + br.toUpperCase()), [br]); });
  return result;
}


// ─────────────────────────────────────────────────────────────────────────────
// H&S APP LINK
//   Schedule → H&S:  GET ?action=hsFeed&key=HS_KEY&from=yyyy-MM-dd&to=yyyy-MM-dd
//                    (crew by day, status, managers — published by the schedule app on every sync)
//   H&S → schedule:  hsStatusRefresh (every 15 min) calls the H&S back end's jobHsStatus for
//                    today's jobs and caches it; the app shows it in job hover cards (testing).
// Setup (Project Settings → Script Properties):
//   HS_KEY = a long random secret, the same value in the H&S back end's Script Properties
//   HS_URL = the H&S back end web app URL (…/exec)  — needed for hsStatusRefresh only
//   then run installHsStatusTrigger once.
// ─────────────────────────────────────────────────────────────────────────────
const HS_FEED_HEADERS = ['ID', 'JobKey', 'Branch', 'Start', 'Finish', 'UpdatedAt', 'JSON', 'StoredAt'];

function hsStoreFeed_(ss, feed) {
  if (!feed || !Array.isArray(feed.jobs)) return;
  const sh = ss.getSheetByName('HS_Feed') || ss.insertSheet('HS_Feed');
  const rows = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, HS_FEED_HEADERS.length).getValues() : [];
  const byId = {}; rows.forEach(function(r, i) { if (r[0]) byId[String(r[0])] = i; });
  const now = new Date().toISOString();
  feed.jobs.forEach(function(j) {
    if (!j || !j.id) return;
    const row = [j.id, j.jobKey || j.id, j.branch || '', j.start || '', j.finish || '', j.updatedAt || '', JSON.stringify(j), now];
    const i = byId[j.id];
    if (i == null) { byId[j.id] = rows.length; rows.push(row); return; }
    // keep the newer job version; same version → take the latest crew (leave / allocation changes don't touch the job timestamp)
    if (String(j.updatedAt || '') >= String(rows[i][5] || '')) rows[i] = row;
  });
  // staff list in one row
  if (Array.isArray(feed.staff)) {
    const st = ['__staff', '', '', '', '', now, JSON.stringify(feed.staff), now];
    if (byId['__staff'] != null) rows[byId['__staff']] = st; else rows.push(st);
  }
  // drop jobs not touched for 120 days
  const cutoff = new Date(Date.now() - 120 * 86400000).toISOString();
  const keep = rows.filter(function(r) { return r[0] === '__staff' || String(r[7] || '') >= cutoff; });
  sh.clearContents();
  sh.getRange(1, 1, 1, HS_FEED_HEADERS.length).setValues([HS_FEED_HEADERS]).setFontWeight('bold');
  if (keep.length) {
    sh.getRange(2, 1, keep.length, HS_FEED_HEADERS.length).setNumberFormat('@');
    sh.getRange(2, 1, keep.length, HS_FEED_HEADERS.length).setValues(keep);
  }
}

function handleHsFeed(p) {
  const key = PropertiesService.getScriptProperties().getProperty('HS_KEY');
  if (!key) return json({ok: false, error: 'HS_KEY not set in the schedule script'});
  if (String(p.key || '') !== key) return json({ok: false, error: 'Not authorised'});
  const tz = 'Pacific/Auckland', now = new Date();
  const from = p.from || Utilities.formatDate(new Date(now.getTime() - 14 * 86400000), tz, 'yyyy-MM-dd');
  const to = p.to || Utilities.formatDate(new Date(now.getTime() + 60 * 86400000), tz, 'yyyy-MM-dd');
  const sh = SpreadsheetApp.openById(SHEET_ID).getSheetByName('HS_Feed');
  const jobs = []; let staff = []; let generated = '';
  if (sh && sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, HS_FEED_HEADERS.length).getValues().forEach(function(r) {
    if (r[0] === '__staff') { try { staff = JSON.parse(r[6]); } catch (e) {} return; }
    let j; try { j = JSON.parse(r[6]); } catch (e) { return; }
    if (String(r[7] || '') > generated) generated = String(r[7]);
    const open = j.status === 'scheduled' || j.status === 'in_progress' || j.status === 'on_hold';
    const overlaps = !j.start || !j.finish || (j.start <= to && j.finish >= from);
    // closed / deleted jobs stay in the feed for 45 days after their status changed, so the H&S app can close them out
    const recentClose = !open && String(j.statusChangedAt || j.updatedAt || r[7] || '').slice(0, 10) >= Utilities.formatDate(new Date(now.getTime() - 45 * 86400000), tz, 'yyyy-MM-dd');
    if (!(overlaps || recentClose)) return;
    j.days = (j.days || []).filter(function(d) { return d.date >= from && d.date <= to; });
    jobs.push(j);
  });
  return json({ok: true, generated: generated, from: from, to: to, jobs: jobs, staff: staff});
}

function installHsStatusTrigger() {
  ScriptApp.getProjectTriggers().filter(function(t) { return t.getHandlerFunction() === 'hsStatusRefresh'; }).forEach(function(t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('hsStatusRefresh').timeBased().everyMinutes(15).create();
}

function hsStatusRefresh() {
  const props = PropertiesService.getScriptProperties();
  const url = props.getProperty('HS_URL'), key = props.getProperty('HS_KEY');
  if (!url || !key) return {skipped: 'HS_URL / HS_KEY not set'};
  const tz = 'Pacific/Auckland', today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  const ss = SpreadsheetApp.openById(SHEET_ID), fsh = ss.getSheetByName('HS_Feed');
  if (!fsh || fsh.getLastRow() < 2) return {skipped: 'no feed yet'};
  // jobs with crew today
  const keys = [];
  fsh.getRange(2, 1, fsh.getLastRow() - 1, HS_FEED_HEADERS.length).getValues().forEach(function(r) {
    if (r[0] === '__staff') return;
    let j; try { j = JSON.parse(r[6]); } catch (e) { return; }
    if (j.status !== 'in_progress' && j.status !== 'scheduled') return;
    if ((j.days || []).some(function(d) { return d.date === today && d.crew && d.crew.length; })) keys.push(j.jobKey);
  });
  const reqs = keys.map(function(k) { return {url: url + (url.indexOf('?') < 0 ? '?' : '&') + 'action=jobHsStatus&key=' + encodeURIComponent(key) + '&jobKey=' + encodeURIComponent(k) + '&date=' + today, muteHttpExceptions: true}; });
  const out = [];
  for (let i = 0; i < reqs.length; i += 20) {
    UrlFetchApp.fetchAll(reqs.slice(i, i + 20)).forEach(function(res, n) {
      try { const d = JSON.parse(res.getContentText()); if (d && d.ok !== false) out.push([keys[i + n], today, JSON.stringify(d), new Date()]); } catch (e) {}
    });
  }
  const sh = ss.getSheetByName('HS_Status') || ss.insertSheet('HS_Status');
  sh.clearContents();
  sh.getRange(1, 1, 1, 4).setValues([['JobKey', 'Date', 'JSON', 'Fetched']]).setFontWeight('bold');
  if (out.length) { sh.getRange(2, 1, out.length, 2).setNumberFormat('@'); sh.getRange(2, 1, out.length, 4).setValues(out); }
  return {jobs: keys.length, cached: out.length};
}


// ─────────────────────────────────────────────────────────────────────────────
// MICROSOFT 365 EMAIL — all schedule email goes out through TechClean's Microsoft 365
// (Microsoft Graph, app-only). IT registers one app in Microsoft Entra ID with the
// Mail.Send application permission, limited to the sending mailbox only.
// Script Properties:
//   M365_TENANT_ID   — Directory (tenant) ID
//   M365_CLIENT_ID   — Application (client) ID
//   M365_SECRET      — client secret value
//   M365_FROM        — sending mailbox, e.g. schedule@techclean.co.nz
// Run m365Test once to send a test email to M365_FROM.
// ─────────────────────────────────────────────────────────────────────────────
function m365Token_() {
  const cache = CacheService.getScriptCache(), hit = cache.get('m365_token');
  if (hit) return hit;
  const p = PropertiesService.getScriptProperties();
  const tenant = p.getProperty('M365_TENANT_ID'), id = p.getProperty('M365_CLIENT_ID'), secret = p.getProperty('M365_SECRET');
  if (!tenant || !id || !secret) throw new Error('Microsoft 365 not set up — add M365_TENANT_ID, M365_CLIENT_ID, M365_SECRET, M365_FROM in Script Properties');
  const res = UrlFetchApp.fetch('https://login.microsoftonline.com/' + encodeURIComponent(tenant) + '/oauth2/v2.0/token', {
    method: 'post', muteHttpExceptions: true,
    payload: {grant_type: 'client_credentials', client_id: id, client_secret: secret, scope: 'https://graph.microsoft.com/.default'}
  });
  const d = JSON.parse(res.getContentText() || '{}');
  if (!d.access_token) throw new Error('Microsoft 365 sign-in failed: ' + (d.error_description || d.error || res.getResponseCode()));
  cache.put('m365_token', d.access_token, Math.max(60, Math.min(3000, (Number(d.expires_in) || 3600) - 300)));
  return d.access_token;
}

/** Send one email through Microsoft 365. o = {to: 'a@x, b@y', subject, htmlBody}. Returns true if accepted. */
function m365Send_(o) {
  const from = PropertiesService.getScriptProperties().getProperty('M365_FROM');
  if (!from) { console.error('M365_FROM not set — email not sent: ' + o.subject); return false; }
  const to = String(o.to || '').split(/[,;]/).map(function(x) { return x.trim(); }).filter(String);
  if (!to.length) return false;
  const body = {message: {subject: o.subject, body: {contentType: 'HTML', content: o.htmlBody || ''},
    toRecipients: to.map(function(a) { return {emailAddress: {address: a}}; })}, saveToSentItems: true};
  let res;
  for (let attempt = 0; attempt < 2; attempt++) {
    res = UrlFetchApp.fetch('https://graph.microsoft.com/v1.0/users/' + encodeURIComponent(from) + '/sendMail', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: {Authorization: 'Bearer ' + m365Token_()}, payload: JSON.stringify(body)
    });
    const c = res.getResponseCode();
    if (c === 202) return true;
    if (c === 401 && attempt === 0) { CacheService.getScriptCache().remove('m365_token'); continue; }   // token expired — retry once
    if (c === 429 || c >= 500) { Utilities.sleep(2000); continue; }                                    // busy — retry once
    break;
  }
  console.error('Microsoft 365 send failed (' + res.getResponseCode() + '): ' + res.getContentText().slice(0, 300));
  return false;
}

function m365Test() {
  const from = PropertiesService.getScriptProperties().getProperty('M365_FROM');
  const ok = m365Send_({to: from, subject: 'TechClean schedule — Microsoft 365 test', htmlBody: '<p style="font-family:Arial">If you can read this, the schedule can send email through Microsoft 365. ✓</p>'});
  Logger.log(ok ? 'Sent ✓ — check the ' + from + ' inbox and Sent Items' : 'Not sent — see the error above');
}

/** Absence date key → 'yyyy-MM-dd' (Sheets may have stored it as a date, or as 'Mon Dec 01 2026 00:00:00 GMT…').
 *  Special keys such as '__secondments' / '__mgrEmails' pass through unchanged. */
function absDate_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, 'Pacific/Auckland', 'yyyy-MM-dd');
  const s = String(v || '').trim();
  if (!s || s.indexOf('__') === 0 || /^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s.replace(/\s*\(.*\)\s*$/, ''));
  return isNaN(d) ? s : Utilities.formatDate(d, 'Pacific/Auckland', 'yyyy-MM-dd');
}

// ─────────────────────────────────────────────────────────────────────────────
// Monthly leave & sick email (v58) — on the 1st at 7am, each branch's managers get last month's summary:
// annual leave / sick / training days per person, branch totals, and leave already booked ahead.
// Who gets it: the branch's Managers list in the app (Setup → Job lists → Managers) matched to the
// Manager / supervisor emails (Setup). Optional extra recipients: Script Property LEAVE_EMAILS (all branches)
// or LEAVE_EMAILS_AUCKLAND / _WELLINGTON / _CHRISTCHURCH. Sent through Microsoft 365 (m365Send_).
// Setup (once): run installLeaveMonthly. leaveMonthlyTest = dry run (logs who would get what, sends nothing).
// ─────────────────────────────────────────────────────────────────────────────
function installLeaveMonthly() {
  ScriptApp.getProjectTriggers().filter(function(t){ return t.getHandlerFunction() === 'leaveMonthly'; }).forEach(function(t){ ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('leaveMonthly').timeBased().onMonthDay(1).atHour(7).inTimezone('Pacific/Auckland').create();
  return 'Monthly leave email set: 1st of each month, 7am';
}
function leaveMonthly() { return leaveMonthlyRun_(false); }
function leaveMonthlyTest() { const r = leaveMonthlyRun_(true); Logger.log(JSON.stringify(r, null, 2)); return r; }

function leaveMonthlyRun_(dryRun) {
  const tz = 'Pacific/Auckland', now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth() - 1, 1), last = new Date(now.getFullYear(), now.getMonth(), 0);
  const from = Utilities.formatDate(first, tz, 'yyyy-MM-dd'), to = Utilities.formatDate(last, tz, 'yyyy-MM-dd'), today = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
  const label = Utilities.formatDate(first, tz, 'MMMM yyyy');
  const BR = ['Auckland', 'Wellington', 'Christchurch'];
  const ss = SpreadsheetApp.openById(SHEET_ID), ab = ss.getSheetByName('Absences');
  const rows = ab ? ab.getDataRange().getValues().slice(1) : [];
  const special = {}, leave = {}, train = {};
  BR.forEach(function(b){ leave[b] = {}; train[b] = {}; special[b] = {}; });
  rows.forEach(function(r) {
    const b = String(r[0] || '').trim(), t = String(r[1] || '').trim(), d = absDate_(r[2]); if (!special[b]) return;
    let v = []; try { v = JSON.parse(r[3] || '[]'); } catch (e) {}
    if (String(d).indexOf('__') === 0) { special[b][d] = v; return; }
    if (t === 'leave') leave[b][d] = v; else if (t === 'training') train[b][d] = v;
  });
  // rosters → home branch
  const home = {}, roster = {};
  const st = ss.getSheetByName('Staff');
  BR.forEach(function(b){ roster[b] = []; });
  if (st) st.getDataRange().getValues().slice(1).forEach(function(r){ const b = String(r[0] || '').trim(), n = String(r[1] || '').trim(); if (String(r[2] || '').toLowerCase() === 'removed') return; if (roster[b] && n) { roster[b].push(n); home[n.toLowerCase()] = b; } });
  const sick = {};
  BR.forEach(function(b){ (special[b].__sick || []).forEach(function(x){ sick[String(x).toLowerCase()] = 1; }); });
  const isSick = function(d, n){ return !!sick[(d + '|' + n).toLowerCase()]; };
  const P = {};
  const who = function(n, b){ const k = n.toLowerCase(); return P[k] || (P[k] = {name: n, br: home[k] || b, leave: 0, sick: 0, train: 0, ahead: 0}); };
  BR.forEach(function(b) {
    Object.keys(leave[b]).forEach(function(d){ (leave[b][d] || []).forEach(function(n){ if (typeof n !== 'string' || !n.trim()) return; const p = who(n, b);
      if (d >= from && d <= to) { if (isSick(d, n)) p.sick++; else p.leave++; } else if (d > today && !isSick(d, n)) p.ahead++; }); });
    Object.keys(train[b]).forEach(function(d){ (train[b][d] || []).forEach(function(n){ if (typeof n !== 'string' || !n.trim()) return; if (d >= from && d <= to) who(n, b).train++; }); });
    roster[b].forEach(function(n){ who(n, b); });
  });
  // recipients: branch Managers list × manager emails (+ optional script properties)
  const mgrEmail = {};
  rows.forEach(function(r){ if (String(r[2]) !== '__mgrEmails') return; try { (JSON.parse(r[3] || '[]') || []).forEach(function(m){ if (m && m.name && m.email) mgrEmail[String(m.name).trim().toLowerCase()] = String(m.email).trim(); }); } catch (e) {} });
  const props = PropertiesService.getScriptProperties(), out = {};
  BR.forEach(function(b) {
    const ppl = Object.keys(P).map(function(k){ return P[k]; }).filter(function(p){ return p.br === b; })
      .sort(function(x, y){ return (y.leave + y.sick + y.train) - (x.leave + x.sick + x.train) || x.name.localeCompare(y.name); });
    const tot = function(k){ return ppl.reduce(function(a, p){ return a + p[k]; }, 0); };
    const mgrs = (special[b].__managers || []).map(function(n){ return {name: String(n), email: mgrEmail[String(n).trim().toLowerCase()]}; }).filter(function(m){ return m.email; });
    const extra = [props.getProperty('LEAVE_EMAILS'), props.getProperty('LEAVE_EMAILS_' + b.toUpperCase())].filter(String).join(',');
    const to = mgrs.map(function(m){ return m.email; }).concat(extra ? extra.split(/[,;]/) : []).map(function(x){ return x.trim(); }).filter(String)
      .filter(function(x, i, a){ return a.indexOf(x) === i; });
    out[b] = {to: to, leave: tot('leave'), sick: tot('sick'), train: tot('train'), people: ppl.filter(function(p){ return p.leave + p.sick + p.train; }).length};
    if (dryRun || !to.length) return;
    const td = 'padding:3px 10px;border-bottom:1px solid #eee;font-family:Arial;font-size:13px';
    const html = '<p style="font-family:Arial">Hi ' + (mgrs.map(function(m){ return m.name.split(' ')[0]; }).join(' / ') || 'team') + ',</p>' +
      '<p style="font-family:Arial">Here is the ' + b + ' leave summary for <b>' + label + '</b> from the Operations Schedule.</p>' +
      '<p style="font-family:Arial;font-size:15px"><b>' + tot('leave') + '</b> days annual leave · <b>' + tot('sick') + '</b> days sick · <b>' + tot('train') + '</b> days training · <b>' + (tot('leave') + tot('sick') + tot('train')) + '</b> days off in total</p>' +
      '<table style="border-collapse:collapse"><tr><th style="' + td + ';text-align:left">Name</th><th style="' + td + '">Annual leave</th><th style="' + td + '">Sick</th><th style="' + td + '">Training</th><th style="' + td + '">Total</th><th style="' + td + '">Leave booked ahead</th></tr>' +
      ppl.map(function(p){ return '<tr><td style="' + td + '">' + p.name + '</td><td style="' + td + ';text-align:center">' + (p.leave || '') + '</td><td style="' + td + ';text-align:center' + (p.sick >= 3 ? ';color:#C00000;font-weight:700' : '') + '">' + (p.sick || '') + '</td><td style="' + td + ';text-align:center">' + (p.train || '') + '</td><td style="' + td + ';text-align:center"><b>' + ((p.leave + p.sick + p.train) || '') + '</b></td><td style="' + td + ';text-align:center">' + (p.ahead || '') + '</td></tr>'; }).join('') + '</table>' +
      '<p style="font-family:Arial">Please check it matches what you know — sick days booked as plain leave, or missing days, can be fixed in the schedule (Resources → click the day). Full detail: Admin → Leave &amp; sick.</p>' +
      '<p style="font-family:Arial;font-size:12px;color:#777">Sent on the 1st of each month by the TechClean Operations Schedule.</p>';
    m365Send_({to: to.join(','), subject: b + ' — leave & sick summary, ' + label, htmlBody: html});
  });
  return {month: label, branches: out, emailReady: !!PropertiesService.getScriptProperties().getProperty('M365_FROM')};
}

var _skipped = [], _syncVer = '', _syncNow = '';   // jobs whose save was kept-newer this sync (set in handleSync, read when building the reply)
// SyncLog sheet (v59): saves the server refused (old app) or kept its own newer copy for — to diagnose
// "my changes didn't stick". Columns: Time | What | App version | Device clock | Branch | Job | Device's copy | Note. Last 1000 rows kept.
function syncLog_(rows) {
  try {
    const ss = SpreadsheetApp.openById(SHEET_ID);
    const sh = ss.getSheetByName('SyncLog') || ss.insertSheet('SyncLog');
    if (sh.getLastRow() === 0) sh.appendRow(['Time', 'What', 'App version', 'Device clock', 'Branch', 'Job', "Device's copy", 'Note']);
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, 8).setValues(rows);
    const extra = sh.getLastRow() - 1001; if (extra > 0) sh.deleteRows(2, extra);
  } catch (e) {}
}


/** Approved source documents for the ARCP Builder (v69, v70 multi-file Method Library).
 *  The builder holds a fixed template; the admin replaces it from the schedule (Admin → ARCP documents).
 *  Files are kept inside the schedule's own Sheet, tab "Source Docs" (one row per file, base64 split across
 *  cells), so there is no folder anyone else can drop files into.
 *  The Method Library may be one combined TC-METH-LIB-001 file or the set of single-method files (TC-METH-A01 …);
 *  publishing replaces the whole set. Reading needs the read key (doGet). Replacing needs ADMIN_KEY, a Script
 *  Property only the admin knows. Names containing TRIAL are refused. */
const DOC_TAB = 'Source Docs', DOC_CHUNK = 45000;
const DOC_FEED = { template: /TC-ARCP-SSSP-001/i, methodlib: /TC-METH-(LIB-001|[AB]\d\d)/i, swmsblank: /TC-SWMS-BLANK/i };
function docSheet_() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  let sh = ss.getSheetByName(DOC_TAB);
  if (!sh) { sh = ss.insertSheet(DOC_TAB); sh.getRange(1, 1, 1, 6).setValues([['Kind', 'Name', 'Rev', 'Updated', 'Chunks', 'Data →']]); sh.hideSheet(); }
  return sh;
}
function docFeed_(kind) {
  const rows = docSheet_().getDataRange().getValues().slice(1).filter(r => r[0] === kind);
  if (!rows.length) return {ok: false, error: 'not published yet'};
  const files = rows.map(r => ({name: String(r[1]), b64: r.slice(5, 5 + (Number(r[4]) || 0)).join('')}));
  const revs = rows.map(r => String(r[2])).filter((v, i, a) => v && a.indexOf(v) === i);
  const out = {ok: true, name: files.length === 1 ? files[0].name : DOC_LABEL_[kind] + ' (' + files.length + ' files)',
    rev: revs.length === 1 ? revs[0] : revs.join(', '), updated: (rows[0][3] instanceof Date ? Utilities.formatDate(rows[0][3], Session.getScriptTimeZone(), "yyyy-MM-dd'T'HH:mm") : String(rows[0][3])), count: files.length, files: files};
  if (files.length === 1) out.b64 = files[0].b64;
  return out;
}
const DOC_LABEL_ = {template: 'ARCP and SSSP template', methodlib: 'Method Library', swmsblank: 'Blank SWMS'};
function docUpload_(d) {
  const ak = PropertiesService.getScriptProperties().getProperty('ADMIN_KEY');
  if (!ak || String(d.adminKey || '') !== ak) return {ok: false, error: 'Admin key not accepted.'};
  const kind = String(d.kind || '');
  if (!DOC_FEED[kind]) return {ok: false, error: 'Unknown document type.'};
  const list = Array.isArray(d.files) ? d.files : [{name: d.name, b64: d.b64}];
  if (!list.length) return {ok: false, error: 'No file.'};
  if (kind !== 'methodlib' && list.length > 1) return {ok: false, error: 'Only one file for this document.'};
  const updated = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd'T'HH:mm");
  const out = [];
  for (const f of list) {
    const name = String(f.name || '').trim(), b64 = String(f.b64 || '').replace(/^data:[^,]*,/, '');
    if (!DOC_FEED[kind].test(name)) return {ok: false, error: name + ': the file name must contain the document code (' + String(DOC_FEED[kind]).replace(/^\/|\/i$/g, '') + ').'};
    if (/trial/i.test(name)) return {ok: false, error: name + ': a TRIAL file cannot be published.'};
    if (!/\.docx$/i.test(name) || b64.length < 1000 || b64.slice(0, 4) !== 'UEsD') return {ok: false, error: name + ' is not a .docx file.'};
    const m = /Rev\s*\.?\s*(\d+(?:\.\d+)*)/i.exec(name);
    const chunks = []; for (let i = 0; i < b64.length; i += DOC_CHUNK) chunks.push(b64.slice(i, i + DOC_CHUNK));
    out.push([kind, name, m ? m[1] : '', updated, chunks.length].concat(chunks));
  }
  const sh = docSheet_(), rows = sh.getDataRange().getValues();
  for (let r = rows.length - 1; r >= 1; r--) if (rows[r][0] === kind) sh.deleteRow(r + 1);   // publishing replaces the whole set
  const width = Math.max.apply(null, out.map(r => r.length));
  if (sh.getMaxColumns() < width) sh.insertColumnsAfter(sh.getMaxColumns(), width - sh.getMaxColumns());
  const start = sh.getLastRow() + 1;
  sh.getRange(start, 1, out.length, width).setValues(out.map(r => r.concat(Array(width - r.length).fill(''))));
  return {ok: true, kind: kind, count: out.length, name: out.length === 1 ? out[0][1] : DOC_LABEL_[kind] + ' (' + out.length + ' files)',
    rev: out.map(r => r[2]).filter((v, i, a) => v && a.indexOf(v) === i).join(', '), updated: updated};
}


/** ARCP issue log (v71). When a PM builds an ARCP, the builder posts a short record — job, template and Method
 *  Library revision, class, methods, who prepared it — never the plan itself. The schedule shows it on the job,
 *  flags asbestos jobs starting within 5 days with no record, and lists them in Admin → ARCPs. */
const ARCP_LOG_TAB = 'ARCP Log';
const ARCP_LOG_HEAD = ['When', 'Job', 'Site', 'Class', 'Template', 'Template Rev', 'Method Library Rev', 'Methods', 'Prepared by', 'Builder', 'File'];
function arcpLogSheet_() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  let sh = ss.getSheetByName(ARCP_LOG_TAB);
  if (!sh) { sh = ss.insertSheet(ARCP_LOG_TAB); sh.getRange(1, 1, 1, ARCP_LOG_HEAD.length).setValues([ARCP_LOG_HEAD]).setFontWeight('bold'); sh.setFrozenRows(1); }
  return sh;
}
function arcpRecord_(d) {
  const job = String(d.job || '').trim().toUpperCase();
  if (!/^J\d{3,}$/.test(job)) return {ok: false, error: 'No job number on the plan, so it was not recorded.'};
  const t = (v, n) => { let x = String(Array.isArray(v) ? v.join(', ') : (v == null ? '' : v)).slice(0, n); return /^[=+\-@]/.test(x) ? "'" + x : x; };
  arcpLogSheet_().appendRow([new Date(), job, t(d.site, 200), t(d.cls, 30), t(d.tpl, 200), t(d.tplRev, 20), t(d.libRev, 40),
    t(d.methods, 600), t(d.prep, 80), t(d.builder, 40), t(d.file, 200)]);
  return {ok: true, job: job};
}
function arcpLogFeed_() {
  const sh = arcpLogSheet_(), tz = Session.getScriptTimeZone(), n = sh.getLastRow() - 1;
  const rows = n > 0 ? sh.getRange(2, 1, n, ARCP_LOG_HEAD.length).getValues() : [];
  const list = rows.slice(-3000).map(r => ({when: r[0] instanceof Date ? Utilities.formatDate(r[0], tz, "yyyy-MM-dd'T'HH:mm") : String(r[0]),
    job: String(r[1]), site: String(r[2]), cls: String(r[3]), tpl: String(r[4]), tplRev: String(r[5]), libRev: String(r[6]),
    methods: String(r[7]), prep: String(r[8]), builder: String(r[9]), file: String(r[10])}));
  let cur = {};
  const ds = SpreadsheetApp.openById(SHEET_ID).getSheetByName(DOC_TAB);
  if (ds && ds.getLastRow() > 1) ds.getRange(2, 1, ds.getLastRow() - 1, 3).getValues().forEach(r => { if (!cur[r[0]] && r[2]) cur[r[0]] = String(r[2]); });
  return {ok: true, current: {template: cur.template || '', methodlib: cur.methodlib || ''}, list: list};
}
