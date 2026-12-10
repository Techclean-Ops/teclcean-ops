/**
 * TechClean — WorkflowMax → Schedule import  (v8, 1 Dec 2026 — first live connection fixes)
 *   v8: invoices are read with status=approved only (WorkflowMax has no 'paid' status filter — paid invoices are approved ones);
 *       branch lookups for invoice jobs stop for the run as soon as WorkflowMax rate-limits, and are capped per run,
 *       so a run can't time out — the rest fill in on the next runs (cached 6 h).
 *       Job lists sort by 'updated' (WorkflowMax rejects sort=number).
 *       Invoice branches: bulk job list (last 5 months) instead of one lookup per job.
 *       Category (→ branch) read from jobCategoryUUID via WorkflowMax's job category list.
 *       Job value = the job's own accepted master quote (job lists now include quotes) — before this every job
 *       showed the same old quote ($3,665). No Category → Branch custom field on the accepted quote.
 *       Every night (2am) a full 200-day check runs as well, so nothing the 5-minute runs missed stays open.
 *       Status names compared without punctuation (WorkflowMax's is 'Open Wages.'). Final Invoice closes the schedule job.
 *       Never ADDs a job whose finish date has passed; internal jobs (No job opened, Uncharged time, Waste drop-off) skipped;
 *       no Category / Branch → branch from the site address (postcode, town / suburb); new job with no class → class left blank,
 *       flagged 'class not set' in the schedule (needClass = 'unknown').
 *   v7: every approved/paid invoice of the last 4 months is listed in the WFM_Invoices sheet (one row per job),
 *       which the schedule's Admin → Work vs invoicing report reads. Read-only, as always.
 *       Open WorkflowMax jobs are listed in WFM_Jobs every 6 h, so the report can show jobs in WorkflowMax that
 *       aren't on the schedule (and the reverse).
 *   v6: each job's approved/paid invoices (ex GST, by invoice month) are copied into the schedule as
 *       progress claims, so staged jobs like 320 Remuera show claimed-to-date and what is left to claim.
 * ─────────────────────────────────────────────────────────────────────────────
 * Add this as a SECOND file in the same Apps Script project as the schedule sync
 * (Extensions → Apps Script → ＋ → Script → name it "wfm").
 *
 * What it does (read-only — never writes to WorkflowMax):
 *   • Every 5 minutes asks WorkflowMax for jobs updated recently.
 *   • Dates: WorkflowMax sets them on new jobs and keeps them in step — until someone changes the dates in the
 *     schedule. From then the schedule's dates win; if WorkflowMax's dates later change, the job is flagged
 *     "WFM dates differ" (with WorkflowMax's dates) for a manager to decide. Nothing is overwritten.
 *   • TechClean statuses: Planned (quote approved) → added / updated, tagged "📥 From WorkflowMax —
 *     needs crew"; On Hold → On hold in the schedule; Completed and Open Wages (invoiced, re-opened
 *     only for final wages) → closed ($ Invoiced); Cancelled → taken off the schedule.
 *     Timesheets on Open Wages jobs still count in the monthly actuals.
 *   • Branch comes from the job Category ("Auckland Region" → Auckland, etc.; a "Branch" custom
 *     field is still used if one is added later).
 *   • Class comes from the start of the Description ("Class B - …"), then the Friable (A) /
 *     Non-Friable (B) ticks, then a "Class" custom field. The "Class B - /…/" prefix and slashes
 *     are taken off the scope. The WorkSafe Notification field is carried across for the H&S app.
 *   • Jobs that move to an invoiced / closed status are marked "$ Invoiced" in the schedule.
 *     If WorkflowMax re-opens a job later (payroll), the schedule ignores it.
 *   • Once a day it also totals WorkflowMax ACTUALS per branch per month — approved invoices
 *     (ex GST, by invoice date), timesheet hours and timesheet labour cost (Pro / Advanced plans)
 *     — into a "WFM_Monthly" sheet. The app's
 *     Staff Optimisation → Year trend shows them next to the schedule's figures.
 *   • WorkflowMax owns: job no, site, client, start/due dates, value, class, scope, manager.
 *     The schedule owns: crew, per-day changes, pattern, weekends, assessor, contact, close-out.
 *     If dates change after crew is assigned, the job is flagged "Dates changed in WFM".
 *
 * FIRST RUN: before switching the import on, run  wfmAudit  — a full side-by-side check written to a NEW
 *   spreadsheet in Drive. It changes nothing in the schedule.
 *
 * SAFEGUARDS (v5)
 *   • Backup: a full copy of the schedule Sheet is saved to Drive (folder "TechClean Schedule backups")
 *     before the very first import and then once a day before the first change of the day. Last 14 kept.
 *   • Safe save: rows are written over the old ones — the tab is never cleared first.
 *   • Stop check: if one run would take more than MAX_CANCEL jobs off, close more than MAX_CLOSE jobs, or
 *     leave a branch with fewer live jobs than it had, NOTHING is written. The import pauses, the Log sheet
 *     says why, and an email goes to WFM_ALERT_EMAIL (Script Property, optional). Check it, then run
 *     wfmResume once — the next run is allowed through.
 *   • Duplicates: a WorkflowMax job is matched to the schedule by link, then job number, then job number
 *     ignoring spaces / suffixes, then by SITE ADDRESS (same branch) for hand-typed rows without a proper
 *     job number. If the address matches an open job that has a DIFFERENT job number, the job is still
 *     added but flagged "same address as J0…" so a manager can check it isn't a duplicate.
 *
 * ONE-OFF SETUP
 *  1. Project Settings (⚙) → Script Properties → add:
 *        WFM_CLIENT_ID      = (from developer.workflowmax.com)
 *        WFM_CLIENT_SECRET  = (from developer.workflowmax.com)
 *     Optional: WFM_ACCOUNT_ID (only if the automatic lookup fails)
     Optional: WFM_ALERT_EMAIL  = who gets the email if the stop check pauses the import
     (The first run asks for Google Drive permission — needed for the backup copies.)
 *  2. In the WorkflowMax developer app, set the Redirect URL to this web app's /exec URL
 *     (Deploy → Manage deployments → copy the Web app URL).
 *  3. Deploy a new version, then open:   <web app URL>?action=wfmAuth
 *     Click "Connect WorkflowMax", sign in as a WorkflowMax admin and approve.
 *  4. Back in Apps Script run  wfmInstallTrigger  once (starts the 5-minute import).
 *     Run  wfmTest  any time to see what it would import without writing anything.
 *   • Once a day it also checks timesheets for the last 3 weeks: where a WorkflowMax job had people
 *     timesheeting on a day but NO crew named in the schedule, it fills those names in for that
 *     day (tagged "from timesheets"). It never overwrites crew a manager entered — if the
 *     timesheets show different people it only flags the day. Names are matched to the roster;
 *     unmatched names are listed in Setup → WorkflowMax staff names.
 *  5. Run  wfmMonthlyRebuild  once (fills WFM_Monthly from 1 Jan last year — can take a few
 *     minutes). After that the daily trigger keeps the last two months up to date.
 *     Run  wfmMonthlyTest  to log one invoice + one timesheet as WorkflowMax sends them.
 */

// ── Settings — match these to WorkflowMax (names are not case-sensitive) ────────
const WFM = {
  API:   'https://api.workflowmax.com/v2/',
  AUTH:  'https://oauth.workflowmax.com/oauth/authorize',
  TOKEN: 'https://oauth.workflowmax.com/oauth/token',
  SCOPE: 'openid profile email workflowmax offline_access',

  // TechClean WorkflowMax statuses: Planned · Open Wages · On Hold · Completed · Cancelled
  ADD_CLOSED_FROM: '2026-12-01',   // completed jobs finishing on/after this date are still ADDED (closed off), so same-day jobs aren't missed
  ACTIVE_STATUSES: ['Planned', 'In Progress'],                 // → add / update in schedule ('Planned' = quote approved; can stay Planned while worked)
  HOLD_STATUSES: ['On Hold'],                   // → job shown On hold in the schedule (cleared when it goes back to Planned)
  CLOSED_STATUSES: ['Completed', 'Open Wages'], // → marked $ Invoiced / closed in the schedule. 'Open Wages' = already invoiced,
                                                //   re-opened only so final wages can go in — never brought back into the schedule
  CANCELLED_STATUSES: ['Cancelled'],            // → taken off the schedule (crew freed)

  CF_BRANCH:  'Branch',          // optional custom field — the job Category is used first
  CATEGORY_BRANCH: {             // job Category → branch (lower case; extra names can be added)
    'auckland region': 'Auckland', 'auckland': 'Auckland',
    'wellington region': 'Wellington', 'wellington': 'Wellington',
    'canterbury region': 'Christchurch', 'canterbury': 'Christchurch', 'christchurch region': 'Christchurch', 'christchurch': 'Christchurch',
    'nelson region': 'Christchurch', 'nelson': 'Christchurch'   // Nelson work is run from Christchurch (23 Nov 2026)
  },
  CF_FRIABLE: 'Friable',         // tick box → Class A
  CF_NONFRIABLE: 'Non-Friable',  // tick box → Class B
  CF_TESTING: 'Asbestos/Mould Testing', // tick box → testing job: class picked by hand in the schedule
  CF_RESTORATION: 'Restoration/Other',   // tick box → meth / mould / needle sweep: class left for a manager to pick in the schedule
  CF_WORKSAFE: 'WorkSafe Notification',   // text → sent to the H&S app
  CF_CLASS:   'Class',           // custom field: A / B / Meth / Mould
  CF_ADDRESS: 'Site Address',    // custom field (optional) — falls back to the job name

  VALUE_FIELD: 'budget',         // only used if the job has no accepted quote (TechClean leaves Budget blank)
  // Job value = the job's ACCEPTED (current) quote, amount EXCLUDING GST — e.g. J015688 → Q017482 $9,708 ex GST
  LOOKBACK_DAYS: 1,
  MONTHLY_SHEET: 'WFM_Monthly',  // per-branch, per-month invoiced $ and timesheet hours
  INVOICE_SHEET: 'WFM_Invoices', // every approved/paid invoice, last 4 months — Admin → Work vs invoicing
  INVOICE_MONTHS: 4,
  JOBS_SHEET: 'WFM_Jobs',        // open WorkflowMax jobs (refreshed every 6 h) — check for jobs missing from the schedule
  MONTHLY_REFRESH_MONTHS: 2,     // daily refresh re-totals this month + last month
  FILL_LOOKBACK_DAYS: 21,        // timesheet crew fill-in looks back this many days (to yesterday)              // re-check jobs updated since (last run − this many days)
  BRANCHES: ['Auckland', 'Wellington', 'Christchurch'],
  TZ: 'Pacific/Auckland',

  // safeguards
  MAX_CANCEL: 5,                 // more cancellations than this in one run → stop and alert
  MAX_CLOSE: 40,                 // more jobs closed ($ Invoiced) than this in one run → stop and alert
  BACKUP_FOLDER: 'TechClean Schedule backups',
  BACKUP_KEEP: 14
};

const SCHED_HEADERS = ['ID','Job No','Class','Site','Value','WFM Hrs','Staff','Duration',
  'Start','Finish','Resources','Work Sat','Work Sun','Done','Deleted',
  'Project','Client','Checklist','SchedPattern','DayOverrides','Timestamp'];

// ═════════════════════════════════════════════════════════════════════════════
// OAuth
// ═════════════════════════════════════════════════════════════════════════════
function wfmProps_() { return PropertiesService.getScriptProperties(); }
// v2 tokens: the rotating access / refresh tokens live in User Properties (owner only, not shown on the Script Properties page),
// so saving that page can't write back an old refresh token and break the connection. Script Properties keep client id / secret / account.
const WFM_TOK_KEYS = ['WFM_ACCESS_TOKEN', 'WFM_REFRESH_TOKEN', 'WFM_TOKEN_EXPIRES'];
function wfmTok_() { return PropertiesService.getUserProperties(); }
function wfmTokGet_(k) { const u = wfmTok_().getProperty(k); return u != null ? u : wfmProps_().getProperty(k); }
function wfmTokSet_(k, v) { wfmTok_().setProperty(k, v); try { wfmProps_().deleteProperty(k); } catch (e) {} }
function wfmRedirectUri_() { return ScriptApp.getService().getUrl(); }

/** Called from doGet: ?action=wfmAuth shows the connect link; ?code=… is the OAuth callback. */
function wfmHandleGet(e) {
  const p = (e && e.parameter) || {};
  if (p.code) {
    const ok = wfmExchangeCode_(p.code, p.state);
    return HtmlService.createHtmlOutput(ok
      ? '<h2 style="font-family:sans-serif">✓ WorkflowMax connected</h2><p style="font-family:sans-serif">Close this tab. In Apps Script, run <b>wfmInstallTrigger</b> once if you haven\'t already.</p>'
      : '<h2 style="font-family:sans-serif">✗ Connection failed</h2><p style="font-family:sans-serif">Check the Log sheet / Executions in Apps Script.</p>');
  }
  const id = wfmProps_().getProperty('WFM_CLIENT_ID');
  if (!id) return HtmlService.createHtmlOutput('<p style="font-family:sans-serif">Add WFM_CLIENT_ID and WFM_CLIENT_SECRET to Script Properties first.</p>');
  const state = Utilities.getUuid();
  wfmProps_().setProperty('WFM_OAUTH_STATE', state);
  const url = WFM.AUTH + '?response_type=code&client_id=' + encodeURIComponent(id) +
    '&redirect_uri=' + encodeURIComponent(wfmRedirectUri_()) +
    '&scope=' + encodeURIComponent(WFM.SCOPE) + '&state=' + state + '&prompt=consent';
  return HtmlService.createHtmlOutput(
    '<div style="font-family:sans-serif;padding:30px"><h2>Connect TechClean Schedule to WorkflowMax</h2>' +
    '<p>Read-only access to jobs. Sign in as a WorkflowMax admin and approve.</p>' +
    '<p><a target="_top" href="' + url + '" style="background:#A8C800;color:#111;padding:12px 20px;border-radius:6px;text-decoration:none;font-weight:bold">Connect WorkflowMax</a></p></div>');
}

function wfmExchangeCode_(code, state) {
  const pr = wfmProps_();
  if (state && pr.getProperty('WFM_OAUTH_STATE') && state !== pr.getProperty('WFM_OAUTH_STATE')) { wfmLog_('OAuth state mismatch'); return false; }
  const res = UrlFetchApp.fetch(WFM.TOKEN, {
    method: 'post', muteHttpExceptions: true,
    contentType: 'application/x-www-form-urlencoded',
    payload: { grant_type: 'authorization_code', code: code, redirect_uri: wfmRedirectUri_(),
               client_id: pr.getProperty('WFM_CLIENT_ID'), client_secret: pr.getProperty('WFM_CLIENT_SECRET') }
  });
  if (res.getResponseCode() !== 200) { wfmLog_('Token exchange failed ' + res.getResponseCode() + ' ' + res.getContentText().slice(0, 300)); return false; }
  wfmStoreTokens_(JSON.parse(res.getContentText()));
  wfmLog_('Connected. Account ' + wfmAccountId_());
  return true;
}

function wfmStoreTokens_(t) {
  const pr = wfmProps_();
  wfmTokSet_('WFM_ACCESS_TOKEN', t.access_token);
  if (t.refresh_token) wfmTokSet_('WFM_REFRESH_TOKEN', t.refresh_token);   // keep the newest refresh token
  wfmTokSet_('WFM_TOKEN_EXPIRES', String(Date.now() + ((t.expires_in || 1800) - 120) * 1000));
  // Account / org id from the JWT (claim name isn't documented, so look for an org-like claim)
  if (!pr.getProperty('WFM_ACCOUNT_ID')) {
    try {
      const claims = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(t.access_token.split('.')[1] + '==')).getDataAsString());
      const key = Object.keys(claims).find(k => /org|account|tenant/i.test(k));
      let v = key ? claims[key] : null;
      if (Array.isArray(v)) v = v[0];
      if (v) pr.setProperty('WFM_ACCOUNT_ID', String(v));
      else wfmLog_('No org claim found in token — set WFM_ACCOUNT_ID manually. Claims: ' + Object.keys(claims).join(','));
    } catch (e) { wfmLog_('Could not read token claims: ' + e.message); }
  }
}

function wfmToken_() {
  const pr = wfmProps_();
  if (Number(wfmTokGet_('WFM_TOKEN_EXPIRES') || 0) > Date.now()) return wfmTokGet_('WFM_ACCESS_TOKEN');
  const rt = wfmTokGet_('WFM_REFRESH_TOKEN');
  if (!rt) throw new Error('WorkflowMax not connected — open ?action=wfmAuth');
  const res = UrlFetchApp.fetch(WFM.TOKEN, {
    method: 'post', muteHttpExceptions: true, contentType: 'application/x-www-form-urlencoded',
    payload: { grant_type: 'refresh_token', refresh_token: rt, scope: WFM.SCOPE,
               client_id: pr.getProperty('WFM_CLIENT_ID'), client_secret: pr.getProperty('WFM_CLIENT_SECRET') }
  });
  if (res.getResponseCode() !== 200) throw new Error('Token refresh failed ' + res.getResponseCode() + ' — reconnect via ?action=wfmAuth');
  wfmStoreTokens_(JSON.parse(res.getContentText()));
  return wfmTokGet_('WFM_ACCESS_TOKEN');
}
function wfmAccountId_() { return wfmProps_().getProperty('WFM_ACCOUNT_ID') || ''; }

function wfmGet_(path) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = UrlFetchApp.fetch(WFM.API + path, {
      muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + wfmToken_(), 'account-id': wfmAccountId_(), Accept: 'application/json' }
    });
    const code = res.getResponseCode();
    if (code === 429) { if (_wfmDeadline && Date.now() > _wfmDeadline) throw new Error('GET ' + path + ' rate-limited (time limit)'); Utilities.sleep(Math.min(30, Number(res.getHeaders()['Retry-After'] || 5)) * 1000); continue; }
    if (code === 401 && attempt === 0) { wfmTokSet_('WFM_TOKEN_EXPIRES', '0'); continue; }
    if (code !== 200) throw new Error('GET ' + path + ' → ' + code + ' ' + res.getContentText().slice(0, 200));
    return JSON.parse(res.getContentText());
  }
  throw new Error('GET ' + path + ' rate-limited');
}
/** One GET with no waiting: returns null if WorkflowMax rate-limits (429) instead of sleeping and retrying. */
function wfmGetOnce_(path) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = UrlFetchApp.fetch(WFM.API + path, {
      muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + wfmToken_(), 'account-id': wfmAccountId_(), Accept: 'application/json' }
    });
    const code = res.getResponseCode();
    if (code === 429) return null;
    if (code === 401 && attempt === 0) { wfmTokSet_('WFM_TOKEN_EXPIRES', '0'); continue; }
    if (code !== 200) throw new Error('GET ' + path + ' → ' + code + ' ' + res.getContentText().slice(0, 200));
    return JSON.parse(res.getContentText());
  }
  return null;
}
const wfmList_ = r => (r && (r.data || r.items || r.results)) || (Array.isArray(r) ? r : []);

// ═════════════════════════════════════════════════════════════════════════════
// Lookups (cached)
// ═════════════════════════════════════════════════════════════════════════════
function wfmStatusMap_() {
  const c = CacheService.getScriptCache(), hit = c.get('wfm_status');
  if (hit) return JSON.parse(hit);
  const m = {};
  wfmList_(wfmGet_('job-status')).forEach(s => { m[s.uuid] = s.name; });
  c.put('wfm_status', JSON.stringify(m), 21600);
  return m;
}
let _wfmNamesOff = false;   // set once WorkflowMax rate-limits a name lookup (or the warm-up time is used up): no more lookups this run
function wfmName_(kind, uuid) {
  if (!uuid) return '';
  const c = CacheService.getScriptCache(), key = 'wfm_' + kind + '_' + uuid, hit = c.get(key);
  if (hit !== null) return hit;
  if (_wfmNamesOff) return '';                         // not cached — left blank, filled in on a later run
  let name = '';
  try {
    const r = wfmGetOnce_((kind === 'client' ? 'clients/' : 'staff/') + uuid);   // one try, no waiting
    if (!r) { _wfmNamesOff = true; return ''; }
    const o = r.data || r;
    name = o.name || [o.firstName, o.lastName].filter(Boolean).join(' ') || '';
  } catch (e) { wfmLog_('Lookup ' + kind + ' ' + uuid + ': ' + e.message); return ''; }
  c.put(key, name, 21600);
  return name;
}
function wfmCF_(job, fieldName) {
  const cf = job.customFields || [];
  const f = cf.find(x => String(x.name || '').trim().toLowerCase() === fieldName.toLowerCase());
  if (!f) return '';
  const v = f.value != null ? f.value : (f.text || f.selectedOption || '');
  return typeof v === 'object' ? (v.name || v.value || '') : String(v).trim();
}
const _wfmStNorm = x => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();   // 'Open Wages.' = 'Open Wages'
const wfmIn_ = (name, list) => list.some(s => _wfmStNorm(s) === _wfmStNorm(name));
function wfmDate_(v) { if (!v) return ''; const d = new Date(v); return isNaN(d) ? String(v).slice(0, 10) : Utilities.formatDate(d, WFM.TZ, 'yyyy-MM-dd'); }
function wfmTick_(job, name) {
  const cf = (job.customFields || []).find(x => String(x.name || '').trim().toLowerCase() === name.toLowerCase());
  if (!cf) return false;
  const v = cf.value != null ? cf.value : (cf.boolean != null ? cf.boolean : cf.text);
  return v === true || /^(true|yes|1|y|ticked|checked)$/i.test(String(v || '').trim());
}
/** Job category name — the API may give it as an object, a name, or a UUID to look up. */
/** Job value = the accepted (current) quote's amount EXCLUDING GST. Cached 6 h per job. Falls back to Budget /
 *  Estimated Billings only if no accepted quote is found. Returns { value, source }. */
let _wfmDeadline = 0;   // set by long runs (audit): after this time, no new WorkflowMax quote lookups — cached values only
function wfmJobValue_(j) {
  const num = v => { const n = Number(String(v == null ? '' : v).replace(/[^0-9.\-]/g, '')); return isFinite(n) ? n : 0; };
  const exTax = q => { for (const k of ['amountExcludingTax', 'amountExTax', 'amountExcludingGST', 'totalExcludingTax', 'subTotal', 'subtotal', 'amount', 'total']) { const n = num(q[k]); if (n > 0) return n; } return 0; };
  // 1) quote details on the job itself, if the API includes them
  const own = j.quotes || j.quote || (j.currentQuote ? [j.currentQuote] : null);
  const cache = CacheService.getScriptCache(), key = 'wfm_qv2_' + j.uuid;   // v2: old cache held a wrong (same-for-every-job) value
  let quotes = Array.isArray(own) ? own : own ? [own] : null;
  if (!quotes) {
    const hit = cache.get(key); if (hit) { try { return JSON.parse(hit); } catch (e) {} }
    if (_wfmDeadline && Date.now() > _wfmDeadline) return { value: 0, source: 'not looked up yet', quote: '', later: true };
    quotes = [];
    try { const r = wfmGet_('jobs/' + j.uuid + '?includes=quotes'); quotes = ((r && (r.data || r)) || {}).quotes || []; } catch (e) { /* no quotes */ }
  }
  const st = q => String((q.status && (q.status.name || q.status)) || q.quoteStatus || q.state || '').toLowerCase();
  const jobOf = q => (q.job && q.job.uuid) || q.jobUUID || '';
  const acc = quotes.filter(q => (!jobOf(q) || jobOf(q) === j.uuid) && /accept/.test(st(q)));
  const cur = acc.find(q => q.masterQuote || q.isCurrent || q.current) || acc.sort((a, b) => String(b.date || b.createdDate || '').localeCompare(String(a.date || a.createdDate || '')))[0];
  let out;
  if (cur && exTax(cur) > 0) out = { value: Math.round(exTax(cur) * 100) / 100, source: 'accepted quote', quote: cur.quoteNumber || cur.number || '' };
  else { const fb = [j[WFM.VALUE_FIELD], j.budget, j.estimatedBillings].map(num).find(n => n > 0) || 0; out = { value: fb, source: fb ? 'Budget / Estimated Billings' : 'none' }; }
  try { cache.put(key, JSON.stringify(out), 21600); } catch (e) {}
  return out;
}
/** Progress claims: every approved or paid invoice (ex GST) per job, by invoice month 'yyyy-MM'.
 *  One pull per run (invoices created in the last 18 months), cached 30 min. Read-only.
 *  Returns { jobUUID: { 'yyyy-MM': amount } }. A multi-job invoice is split evenly across its jobs. */
let _wfmFinals = null;   // { finals: { jobUUID: [{no, d, amt}] }, byNo: { 'J015679': jobUUID } } — final invoices, from the same invoice pull
function wfmClaimsMap_() {
  const cache = CacheService.getScriptCache(), hit = cache.get('wfm_claims'), fh = cache.get('wfm_finals');
  if (hit && fh) { try { _wfmFinals = JSON.parse(fh); return JSON.parse(hit); } catch (e) {} }
  const finals = {}, byNo = {};
  const cf = Utilities.formatDate(new Date(Date.now() - 548 * 86400000), WFM.TZ, 'yyyy-MM-dd');
  const map = {}, seen = {}, rows = [];
  const keepFrom = (() => { const n = new Date(); return Utilities.formatDate(new Date(n.getFullYear(), n.getMonth() - (WFM.INVOICE_MONTHS - 1), 1), WFM.TZ, 'yyyy-MM-dd'); })();
  const take = iv => {
    const id = iv.uuid || iv.invoiceNumber || iv.id; if (id && seen[id]) return; if (id) seen[id] = 1;
    const st = String((iv.status && (iv.status.name || iv.status)) || '').toLowerCase();
    if (st && !/approv|paid/.test(st)) return;                      // drafts and cancelled invoices don't count
    const d = String(iv.date || '').slice(0, 10); if (!d) return;
    const amt = Number(iv.amountExTax != null ? iv.amountExTax : iv.amountExcludingTax) || 0; if (!amt) return;
    const jobs = (iv.jobs || (iv.job ? [iv.job] : [])).filter(j => j && j.uuid); if (!jobs.length) return;
    const ym = d.slice(0, 7);
    jobs.forEach(j => { const m = map[j.uuid] || (map[j.uuid] = {}); m[ym] = Math.round(((m[ym] || 0) + amt / jobs.length) * 100) / 100; });
    jobs.forEach(j => { const n = String(j.jobNumber || j.number || '').trim().toUpperCase(); if (n) byNo[n] = j.uuid;
      if (/final/i.test(String(iv.type || iv.billingType || ''))) (finals[j.uuid] = finals[j.uuid] || []).push({ no: String(iv.invoiceNumber || iv.number || ''), d: d, amt: Math.round(amt / jobs.length * 100) / 100 }); });
    if (d >= keepFrom) jobs.forEach(j => rows.push([
      String(iv.invoiceNumber || iv.number || iv.id || ''), d, j.uuid, String(j.jobNumber || j.number || ''), String(j.name || ''),
      String((iv.client && (iv.client.name || iv.client)) || iv.clientName || ''), Math.round(amt / jobs.length * 100) / 100,
      st.indexOf('paid') >= 0 ? 'Paid' : 'Approved', String(iv.type || iv.billingType || '')]));
  };
  ['approved'].forEach(stat => {                                     // WorkflowMax rejects status=paid; paid invoices are approved
    for (let page = 1; page <= 50; page++) {
      let list; try { list = wfmList_(wfmGet_('invoices?status=' + stat + '&includes=jobs&createdFrom=' + cf + '&pagesize=1000&page=' + page)); }
      catch (e) { wfmLog_('Claims (' + stat + ' invoices): ' + e.message); break; }
      list.forEach(take); if (list.length < 1000) break;
    }
  });
  try { cache.put('wfm_claims', JSON.stringify(map), 1800); } catch (e) { /* too big to cache — fine */ }
  _wfmFinals = { finals: finals, byNo: byNo };
  try { cache.put('wfm_finals', JSON.stringify(_wfmFinals), 1800); } catch (e) {}
  try { wfmWriteInvoices_(rows, _wfmInvMax || 40); } catch (e) { wfmLog_('Invoice list: ' + e.message); }
  return map;
}
/** Writes the WFM_Invoices sheet: Invoice | Date | Job UUID | Job no | Job name | Client | Ex GST | Status | Type | Branch | Updated.
 *  Branch comes from the schedule (linked jobs) or the WorkflowMax job's Category. Rows sorted newest first. */
const WFM_INVOICE_HEADERS = ['Invoice', 'Date', 'Job UUID', 'Job no', 'Job name', 'Client', 'Ex GST', 'Status', 'Type', 'Branch', 'Updated'];
function wfmWriteInvoices_(rows, maxCalls) {
  if (!rows || !rows.length) return;
  const branchOf = wfmJobBranchMap_(maxCalls), now = new Date();
  const out = rows.map(r => r.concat([branchOf(r[2]) || 'Unassigned', now])).sort((a, b) => String(b[1]).localeCompare(String(a[1])) || String(b[0]).localeCompare(String(a[0])));
  const sh = SpreadsheetApp.openById(SHEET_ID).getSheetByName(WFM.INVOICE_SHEET) || SpreadsheetApp.openById(SHEET_ID).insertSheet(WFM.INVOICE_SHEET);
  sh.clearContents();
  sh.getRange(1, 1, 1, WFM_INVOICE_HEADERS.length).setValues([WFM_INVOICE_HEADERS]).setFontWeight('bold');
  sh.getRange(2, 2, out.length, 1).setNumberFormat('@');            // keep dates as yyyy-MM-dd text
  sh.getRange(2, 1, out.length, WFM_INVOICE_HEADERS.length).setValues(out);
}
/** Run by hand to (re)build the invoice list now. */
function wfmInvoicesNow() { CacheService.getScriptCache().remove('wfm_claims'); _wfmInvMax = 400; const m = wfmClaimsMap_(); Logger.log('Jobs with invoices: ' + Object.keys(m).length); }
let _wfmInvMax = 0;   // run by hand: look up every invoice job's branch (until WorkflowMax rate-limits)
/** Copies a job's claims onto its schedule record (ck.wfm.claims). Returns true if they changed. */
function wfmSetClaims_(w, claims) {
  const a = JSON.stringify(w.claims || {}), b = JSON.stringify(claims || {});
  if (a === b) return false;
  if (claims && Object.keys(claims).length) w.claims = claims; else delete w.claims;
  return true;
}
let _wfmCatMap = null;
/** WorkflowMax job categories, uuid → name (one list call, cached 6 h). */
function wfmCategoryMap_() {
  if (_wfmCatMap) return _wfmCatMap;
  const cache = CacheService.getScriptCache(), hit = cache.get('wfm_catmap');
  if (hit) { try { return (_wfmCatMap = JSON.parse(hit)); } catch (e) {} }
  const m = {};
  for (const q of ['job-categories', 'categories', 'job-category']) {
    try { const l = wfmList_(wfmGet_(q)); if (l.length) { l.forEach(c => { if (c && c.uuid) m[c.uuid] = String(c.name || '').trim(); }); break; } }
    catch (e) { /* try the next name */ }
  }
  if (Object.keys(m).length) cache.put('wfm_catmap', JSON.stringify(m), 21600);
  else wfmLog_('Job categories: no category list from WorkflowMax');
  return (_wfmCatMap = m);
}
function wfmCategory_(job) {
  const c = job.category || job.jobCategory;
  if (c && typeof c === 'object') return String(c.name || '').trim();
  if (c) return String(c).trim();
  if (job.categoryName || job.jobCategoryName) return String(job.categoryName || job.jobCategoryName).trim();
  const id = job.jobCategoryUUID || job.categoryUUID;     // WorkflowMax sends jobCategoryUUID
  if (id) {
    const m = wfmCategoryMap_(); if (m[id] !== undefined) return m[id];
    const cache = CacheService.getScriptCache(), key = 'wfm_cat_' + id, hit = cache.get(key);
    if (hit !== null) return hit;
    let name = '';
    for (const q of ['job-categories/', 'categories/']) {
      try { const r = wfmGet_(q + id); name = String((r.data || r).name || ''); if (name) break; } catch (e) { /* try the next name */ }
    }
    if (!name) wfmLog_('Category lookup failed for ' + id);
    cache.put(key, name, 21600); return name;
  }
  return '';
}
/** No Category and no Branch field: work the branch out from the site address (NZ postcode, then town / suburb names). */
const WFM_PLACES = {
  Auckland: ['auckland','manukau','papatoetoe','otahuhu','onehunga','remuera','epsom','ponsonby','grey lynn','mt eden','mount eden','mt albert','mount albert',
    'mt roskill','mount roskill','glendowie','st heliers','howick','pakuranga','botany','flat bush','takanini','papakura','pukekohe','drury','manurewa','mangere',
    'henderson','glen eden','titirangi','new lynn','avondale','point chevalier','pt chevalier','westmere','herne bay','devonport','takapuna','northcote','glenfield',
    'albany','browns bay','orewa','silverdale','whangaparaoa','warkworth','kumeu','hobsonville','west harbour','massey','te atatu','lynfield','blockhouse bay',
    'hillsborough','three kings','ellerslie','penrose','mt wellington','mount wellington','panmure','glen innes','st johns','kohimarama','mission bay','parnell',
    'newmarket','grafton','freemans bay','east tamaki','bucklands beach','half moon bay','beachlands','waiheke','birkenhead','milford','mairangi bay','torbay',
    'sunnynook','forrest hill','beach haven','otara','wiri','sandringham','kingsland','onehunga','royal oak','greenlane','meadowbank','orakei','st marys bay',
    'helensville','wellsford','waiuku','clevedon','karaka','red beach','stanmore bay','gulf harbour','swanson','ranui','sunnyvale','oratia','waterview','mt albert'],
  Wellington: ['wellington','lower hutt','upper hutt','petone','porirua','titahi bay','tawa','johnsonville','karori','kelburn','miramar','kilbirnie','newtown',
    'island bay','lyall bay','evans bay','seatoun','khandallah','ngaio','wadestown','thorndon','te aro','brooklyn','paraparaumu','waikanae','kapiti','plimmerton',
    'whitby','eastbourne','wainuiomata','stokes valley','naenae','taita','masterton','featherston','martinborough','carterton','otaki','raumati','pukerua bay',
    'churton park','newlands','strathmore','hataitai','roseneath','mt victoria','mount victoria','oriental bay','berhampore','vogeltown','crofton downs','tawa','epuni','waterloo','alicetown','moera','avalon','trentham','heretaunga','silverstream'],
  Christchurch: ['christchurch','canterbury','rolleston','burnham','lincoln','prebbleton','rangiora','kaiapoi','woodend','ashburton','timaru','riccarton','sumner',
    'papanui','hornby','halswell','cashmere','addington','sydenham','linwood','shirley','avonhead','ilam','fendalton','merivale','st albans','redwood','belfast',
    'akaroa','darfield','oxford','amberley','nelson','richmond','motueka','stoke','tahunanui','blenheim','picton','wigram','spreydon','beckenham','opawa','woolston',
    'ferrymead','new brighton','parklands','aranui','bryndwr','burnside','harewood','bishopdale','northwood','westmorland','hoon hay','aidanfield','west melton',
    'leeston','southbridge','pegasus','temuka','geraldine','methven','kaikoura','hanmer','mapua','wakefield','brightwater','takaka','golden bay']
};
function wfmBranchFromAddress_(text) {
  const t = ' ' + String(text || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ') + ' ';
  const pc = (t.match(/ (\d{4}) /g) || []).map(x => Number(x.trim())).filter(n => n >= 100 && n <= 9999).pop();
  if (pc) { if (pc >= 600 && pc <= 2699) return 'Auckland'; if (pc >= 5000 && pc <= 6999) return 'Wellington'; if (pc >= 7000 && pc <= 8999) return 'Christchurch'; }
  for (const b of WFM.BRANCHES) for (const w of (WFM_PLACES[b] || [])) if (t.indexOf(' ' + w + ' ') >= 0) return b;
  return '';
}
/** Internal WorkflowMax jobs (admin time, drop-off service…) — never put on the schedule. */
function wfmInternalJob_(j) { return /no job opened|uncharged time|waste drop.?off service|^internal|^admin|annual leave|sick leave|staff training/i.test(String(j.name || '')); }
/** Branch: job Category first ("Auckland Region"), then a Branch custom field, the quote's Branch field, then the address. */
function wfmBranch_(job) {
  const cat = wfmCategory_(job).toLowerCase();
  if (cat) {
    if (WFM.CATEGORY_BRANCH[cat]) return WFM.CATEGORY_BRANCH[cat];
    const hit = WFM.BRANCHES.find(b => cat.indexOf(b.toLowerCase()) >= 0); if (hit) return hit;
    if (cat.indexOf('canterbury') >= 0) return 'Christchurch';
  }
  const v = wfmCF_(job, WFM.CF_BRANCH);
  let b = WFM.BRANCHES.find(x => x.toLowerCase() === String(v).toLowerCase()) || '';
  if (!b && Array.isArray(job.quotes)) {               // no Category: use the Branch field on the job's accepted / master quote
    const qs = job.quotes.slice().sort((a, c) => (c.masterQuote ? 1 : 0) - (a.masterQuote ? 1 : 0) || (/accept/i.test(c.state || '') ? 1 : 0) - (/accept/i.test(a.state || '') ? 1 : 0));
    for (const q of qs) { const f = (q.customFields || []).find(x => String(x.name).toLowerCase() === 'branch'); const n = f && String(f.value || '').toLowerCase();
      const hit = n && (WFM.BRANCHES.find(x => n.indexOf(x.toLowerCase()) >= 0) || (/canterbury|nelson/.test(n) ? 'Christchurch' : '')); if (hit) { b = hit; break; } }
  }
  if (!b && !wfmInternalJob_(job)) b = wfmBranchFromAddress_([wfmCF_(job, WFM.CF_ADDRESS), job.name, job.description].join(' '));
  return b;
}
/** Class: "Class B - …" at the start of the description, then Friable / Non-Friable ticks, then a Class custom field. */
function wfmJobClass_(job) {
  const d = String(job.description || '');
  if (wfmTick_(job, WFM.CF_TESTING)) return '';      // asbestos / mould testing — class picked by hand in the schedule
  if (wfmTick_(job, WFM.CF_RESTORATION)) {          // meth / mould — picked by hand in the schedule
    if (/^\s*\/?\s*(meth)/i.test(d)) return 'Meth';
    if (/^\s*\/?\s*(mou?ld)/i.test(d)) return 'Mould';
    if (/^\s*\/?\s*(needle)/i.test(d)) return 'Needle';
    if (/^\s*\/?\s*(fire)/i.test(d)) return 'Fire';
    return '';
  }
  if (/^\s*\/?\s*fire\s*(strip|remed|damage)/i.test(d)) return 'Fire';           // "Fire strip / remediation …"
  if (/^\s*\/?\s*class\s*a\s*(&|and|\/|\+)\s*(class\s*)?b\b/i.test(d)) return 'AB';   // "Class A & B" — both classes on one job
  const m = /^\s*\/?\s*class\s*([ab])\b/i.exec(d);
  if (m) return m[1].toUpperCase();
  if (/^\s*\/?\s*(meth)/i.test(d)) return 'Meth';
  if (/^\s*\/?\s*(mou?ld)/i.test(d)) return 'Mould';
  if (wfmTick_(job, WFM.CF_FRIABLE) && wfmTick_(job, WFM.CF_NONFRIABLE)) return 'AB';
  if (wfmTick_(job, WFM.CF_FRIABLE)) return 'A';
  if (wfmTick_(job, WFM.CF_NONFRIABLE)) return 'B';
  return wfmClass_(wfmCF_(job, WFM.CF_CLASS));
}
/** Scope from the description, without the "Class B - /…/" wrapper. */
function wfmScope_(desc) {
  return String(desc || '').trim()
    .replace(/^\/?\s*class\s*[ab]\b\s*[-–:]*\s*/i, '')
    .replace(/^\/+\s*/, '').replace(/\s*\/+\s*$/, '').trim();
}
function wfmClass_(v) {
  const s = String(v || '').trim().toLowerCase();
  if (!s) return '';
  if (/meth/.test(s)) return 'Meth';
  if (/mou?ld/.test(s)) return 'Mould';
  if (/roof/.test(s)) return 'Roof';
  if (/\bb\b|class b/.test(s)) return 'B';
  if (/\ba\b|class a/.test(s)) return 'A';
  return '';
}

// ═════════════════════════════════════════════════════════════════════════════
// Import
// ═════════════════════════════════════════════════════════════════════════════
/** Main entry — run by the 5-minute trigger. */
function wfmImport() {
  const r = wfmRun_(false);
  try { wfmQuotedHours(8, 20000); } catch (e) { wfmLog_('Quoted hours: ' + e.message); }   // a few jobs each run → new jobs get their hours within minutes
  try { const pr = wfmProps_(), last = Number(pr.getProperty('WFM_JOBS_LIST') || 0);
        if (Date.now() - last > 6 * 3600000) { wfmJobsList(); pr.setProperty('WFM_JOBS_LIST', String(Date.now())); } }
  catch (e) { wfmLog_('Jobs list: ' + e.message); }
  return r;
}
/** WFM_Jobs sheet: every open WorkflowMax job (standard jobs) — Job no | UUID | Name | Status | Branch | Category | Start | Due | Client | Updated.
 *  Read-only. Run by hand any time; the import refreshes it every 6 hours. */
function wfmJobsList() {
  const statuses = wfmStatusMap_(), out = [], now = new Date();
  for (let page = 1; page <= 50; page++) {
    const l = wfmList_(wfmGet_('jobs?status=standard&includes=quotes,custom-fields&sort=updated&order=asc&pageSize=100&page=' + page));
    l.forEach(j => {
      const no = String(j.jobNumber || '').trim(); if (!no) return;
      const st = statuses[j.jobStatusUUID] || '';
      if (wfmIn_(st, WFM.CANCELLED_STATUSES)) return;
      out.push([no, j.uuid, wfmCF_(j, WFM.CF_ADDRESS) || j.name || '', st, wfmBranch_(j) || 'Unassigned', wfmCategory_(j),
                wfmDate_(j.startDate) || '', wfmDate_(j.dueDate) || '', wfmName_('client', j.clientUUID) || '', now]);
    });
    if (l.length < 100) break;
  }
  const ss = SpreadsheetApp.openById(SHEET_ID), sh = ss.getSheetByName(WFM.JOBS_SHEET) || ss.insertSheet(WFM.JOBS_SHEET);
  sh.clearContents();
  sh.getRange(1, 1, 1, 10).setValues([['Job no', 'UUID', 'Name / site', 'Status', 'Branch', 'Category', 'Start', 'Due', 'Client', 'Updated']]).setFontWeight('bold');
  if (out.length) { sh.getRange(2, 7, out.length, 2).setNumberFormat('@'); sh.getRange(2, 1, out.length, 10).setValues(out); }
  wfmLog_('Jobs list: ' + out.length + ' open WorkflowMax jobs');
  return out.length;
}
/** Dry run — logs what would change, writes nothing. */
function wfmTest() { const r = wfmRun_(true); Logger.log(JSON.stringify(r, null, 2)); return r; }

/**
 * FULL CHECK — run once before switching the import on (and any time after). Writes NOTHING to the schedule.
 * Reads every open WorkflowMax job (+ jobs completed in the last 60 days), compares each with the schedule and
 * writes the result to a NEW spreadsheet in your Drive ("WorkflowMax check <date>"):
 *   • WorkflowMax jobs — what the import would do with each one, and any problems (no category, no dates,
 *     finish before start, no value, class unknown, branch / dates / value / status different, possible duplicate)
 *   • Schedule only   — open schedule jobs that WorkflowMax doesn't have as open (finished? typo in job number?)
 *   • Summary
 * Returns (and logs) the link to the new spreadsheet.
 */
function wfmAudit() {
  _wfmDeadline = Date.now() + 4 * 60000;   // Google stops a run at 6 min — leave time to write the report; quote values fill in over re-runs (cached 6 h)
  const statuses = wfmStatusMap_();
  const pull = q => { const out = []; for (let page = 1; page <= 50; page++) { const l = wfmList_(wfmGet_(q + '&pageSize=100&page=' + page)); out.push.apply(out, l); if (l.length < 100) break; } return out; };
  const claimsMap = wfmClaimsMap_();
  const open = pull('jobs?status=standard&includes=quotes,custom-fields&sort=updated&order=asc');
  const since = Utilities.formatDate(new Date(Date.now() - 60 * 86400000), WFM.TZ, 'yyyy-MM-dd');
  const done = pull('jobs?status=completed&updatedSince=' + since + '&includes=quotes,custom-fields&sort=updated&order=asc');
  const seen = {}; const jobs = open.concat(done).filter(j => { if (seen[j.uuid]) return false; seen[j.uuid] = 1; return true; });

  const ss = SpreadsheetApp.openById(SHEET_ID);
  const book = wfmReadBook_(ss);                      // read only
  const fmt = d => d ? Utilities.formatDate(new Date(d + 'T12:00:00'), WFM.TZ, 'dd/MM/yyyy') : '';
  const rows = [], wfmNos = {}, wfmDoneNos = {}, matchedIds = {};
  const tally = { add: 0, update: 0, close: 0, hold: 0, cancel: 0, none: 0, notReady: 0, problems: 0 };

  jobs.forEach(j => {
    const no = String(j.jobNumber || '').trim(); if (!no) return;
    const status = statuses[j.jobStatusUUID] || '';
    const active = wfmIn_(status, WFM.ACTIVE_STATUSES), onHold = wfmIn_(status, WFM.HOLD_STATUSES);
    const cancelled = wfmIn_(status, WFM.CANCELLED_STATUSES);
    const closed = wfmIn_(status, WFM.CLOSED_STATUSES) || (!!j.completedDate && !cancelled);
    if (active || onHold) wfmNos[no.toUpperCase()] = 1; else if (closed) wfmDoneNos[no.toUpperCase()] = 1;
    const site = wfmCF_(j, WFM.CF_ADDRESS) || j.name || '';
    const br = wfmBranch_(j), cls = wfmJobClass_(j);
    const start = wfmDate_(j.startDate), finish = wfmDate_(j.dueDate) || start;
    const jv = wfmJobValue_(j), value = jv.value;
    const f = wfmFind_(book, j.uuid, no, site, br);
    const r = f ? book[f.branch].rows[f.idx] : null; if (r) matchedIds[String(r[0])] = 1;
    let ck = {}; if (r) { try { ck = JSON.parse(r[17] || '{}'); } catch (e) {} }
    const sDone = r && (String(r[13]) === 'Y' || ck.closeout === 'invoiced'), sDel = r && String(r[14]) === 'Y';
    const issues = [];
    if (!br && !wfmInternalJob_(j)) issues.push('Category "' + (wfmCategory_(j) || 'blank') + '" is not a branch — no branch found from the address either');
    else if (br && !wfmCategory_(j) && active) issues.push('No Category in WorkflowMax — branch worked out as ' + br + ' (quote Branch field / address)');
    if (active && !start) issues.push('No start date');
    if (active && !j.dueDate) issues.push('No due date');
    if (start && finish && finish < start) issues.push('Due date before start date');
    if (jv.later) tally.later = (tally.later || 0) + 1;
    else if (active && !value) issues.push('No accepted quote / value');
    if (!jv.later && active && value && jv.source !== 'accepted quote') issues.push('Value from ' + jv.source + ' (no accepted quote found)');
    if (active && !cls && wfmTick_(j, WFM.CF_TESTING)) issues.push('Asbestos/Mould Testing — pick the class in the schedule');
    else if (active && !cls && wfmTick_(j, WFM.CF_RESTORATION)) issues.push('Restoration/Other — pick Meth, Mould or Needle sweep in the schedule');
    else if (active && !cls) issues.push('Class unknown (Description / Friable ticks)');
    if (r) {
      if (br && f.branch !== br) issues.push('Branch differs: schedule ' + f.branch + ', WFM ' + br);
      if (active && start && String(r[8]) && String(r[8]) !== start) issues.push('Start differs: schedule ' + fmt(String(r[8])) + ', WFM ' + fmt(start));
      if (active && finish && String(r[9]) && String(r[9]) !== finish) issues.push('Finish differs: schedule ' + fmt(String(r[9])) + ', WFM ' + fmt(finish));
      if (!jv.later && active && value && Math.abs((Number(r[4]) || 0) - value) > 1) issues.push('Value differs: schedule $' + Math.round(Number(r[4]) || 0) + ', WFM $' + Math.round(value));
      if (active && sDone) issues.push('Closed in schedule but ' + status + ' in WFM');
      if (f.how === 'address') issues.push('Matched by ADDRESS to schedule job "' + (r[1] || 'no job no') + '" — check it is the same job');
    } else if (active && br) {
      const twin = wfmAddressTwin_(book, br, site, no, start, finish);
      if (twin) issues.push('Possible duplicate: same address as ' + twin.no + ' ' + twin.site);
    }
    let action;
    if (cancelled) action = r && !sDel ? 'Take off schedule (cancelled)' : 'Nothing';
    else if (onHold) action = r && !ck.closeout ? 'Set On hold' : (r ? 'Nothing' : 'Nothing (not on schedule)');
    else if (closed && !active) action = r && !sDone ? 'Mark $ Invoiced' : 'Nothing';
    else if (!active) action = 'Nothing (' + (status || 'no status') + ')';
    else if (wfmInternalJob_(j)) action = 'Nothing (internal WorkflowMax job)';
    else if (!br) action = 'Skip — no branch';
    else if (!r && finish && finish < Utilities.formatDate(new Date(), WFM.TZ, 'yyyy-MM-dd')) action = 'Nothing (finish date passed — not added)';
    else if (!r) action = 'ADD to ' + br + (cls ? '' : ' (class left blank — flagged)');
    else action = sDone ? 'Nothing (re-opened for wages)' : 'Link / keep schedule dates';
    const key = action.startsWith('ADD') ? 'add' : action.startsWith('Mark') ? 'close' : action.startsWith('Set On') ? 'hold' : action.startsWith('Take') ? 'cancel' : action.startsWith('Link') ? 'update' : action.startsWith('Nothing (') && !r ? 'notReady' : 'none';
    tally[key]++; if (issues.length) tally.problems++;
    rows.push([no, status, wfmCategory_(j), br || '', site, fmt(start), fmt(finish), Math.round(value), cls,
               r ? f.branch : '', r ? String(r[1] || '') : '', r ? String(r[3] || '') : '', r ? fmt(String(r[8] || '')) : '', r ? fmt(String(r[9] || '')) : '',
               r ? Math.round(Number(r[4]) || 0) : '', r ? (sDel ? 'deleted' : sDone ? 'closed' : ck.closeout || 'open') : '', r ? String(r[10] || '') : '',
               action, issues.join(' · '), jv.source + (jv.quote ? ' ' + jv.quote : ''),
               (() => { const c = claimsMap[j.uuid] || {}; const t = Object.keys(c).reduce((a, k) => a + c[k], 0); return t ? Math.round(t) : ''; })(),
               (() => { const c = claimsMap[j.uuid] || {}; return Object.keys(c).sort().map(k => k + ' $' + Math.round(c[k]).toLocaleString()).join(' · '); })()]);
  });

  // schedule jobs WorkflowMax doesn't have open
  const onlyRows = [];
  WFM.BRANCHES.forEach(b => book[b].rows.forEach(r => {
    if (String(r[13]) === 'Y' || String(r[14]) === 'Y') return;
    let ck = {}; try { ck = JSON.parse(r[17] || '{}'); } catch (e) {}
    if (ck.closeout === 'invoiced') return;
    const no = String(r[1] || '').trim().toUpperCase();
    if (wfmInternal_(no)) return;
    if (no && wfmNos[no]) return;
    if (matchedIds[String(r[0])] && !(no && wfmDoneNos[no])) return;   // matched to a WFM job (e.g. by address) — shown on the first tab
    onlyRows.push([b, String(r[1] || ''), String(r[3] || ''), fmt(String(r[8] || '')), fmt(String(r[9] || '')), Math.round(Number(r[4]) || 0), String(r[10] || ''),
      wfmDoneNos[no] ? 'Completed in WorkflowMax — the import will mark it $ Invoiced' : !no ? 'No job number' : !/^J\d{5,7}$/i.test(no) ? 'Job number not in WFM format' : 'Not open in WorkflowMax — finished, on another status, or job number typo?']);
  }));

  // write the report to a NEW spreadsheet (never the schedule)
  const out = SpreadsheetApp.create('WorkflowMax check ' + Utilities.formatDate(new Date(), WFM.TZ, 'yyyy-MM-dd HHmm'));
  const head = (sh, h) => { sh.getRange(1, 1, 1, h.length).setValues([h]).setFontWeight('bold').setBackground('#2B2D2F').setFontColor('#A8C800'); sh.setFrozenRows(1); };
  const s1 = out.getSheets()[0]; s1.setName('WorkflowMax jobs');
  const h1 = ['WFM job no', 'WFM status', 'Category', 'Branch', 'Site', 'WFM start', 'WFM due', 'WFM value', 'Class', 'Sched branch', 'Sched job no', 'Sched site', 'Sched start', 'Sched finish', 'Sched value', 'Sched state', 'Crew', 'What the import would do', 'Problems to check', 'Value from', 'Claimed to date (ex GST)', 'Claims by month'];
  head(s1, h1); if (rows.length) s1.getRange(2, 1, rows.length, h1.length).setValues(rows);
  const s2 = out.insertSheet('Schedule only');
  const h2 = ['Branch', 'Job no', 'Site', 'Start', 'Finish', 'Value', 'Crew', 'Why it is listed'];
  head(s2, h2); if (onlyRows.length) s2.getRange(2, 1, onlyRows.length, h2.length).setValues(onlyRows);
  const s3 = out.insertSheet('Summary');
  s3.getRange(1, 1, 11, 2).setValues([
    ['WorkflowMax check — nothing in the schedule was changed', ''],
    ['Checked', new Date()], ['WorkflowMax jobs read', rows.length],
    ['Would ADD to the schedule', tally.add], ['Would link to an existing schedule job', tally.update],
    ['Would mark $ Invoiced', tally.close], ['Would set On hold', tally.hold], ['Would take off (cancelled)', tally.cancel],
    ['WorkflowMax jobs with a problem to check', tally.problems], ['Open schedule jobs not open in WorkflowMax', onlyRows.length],
    ['Report', out.getUrl()]]);
  if (tally.later) s3.getRange(13, 1, 1, 2).setValues([['Job values not looked up yet (WorkflowMax speed limit) — run wfmAudit again for a complete report', tally.later]]).setFontColor('#B45309');
  s3.getRange(1, 1).setFontWeight('bold');
  [s1, s2, s3].forEach(sh => sh.autoResizeColumns(1, sh.getLastColumn()));
  wfmLog_('Full check run — report: ' + out.getUrl() + ' (nothing changed)');
  Logger.log('WorkflowMax check report: ' + out.getUrl() + (tally.later ? '  — ' + tally.later + ' job values not looked up yet: run wfmAudit again' : '  — complete'));
  return out.getUrl();
}


let _wfmSinceDays = 0;   // set by the full checks below: look back this many days instead of since the last run
function wfmRun_(dryRun) {
  // The schedule's sheet lock is shared with staff saves (doPost waits up to 25 s), so it is only taken for the short
  // read-compare-write step — every WorkflowMax call (the slow part) happens before it.
  const lock = LockService.getScriptLock();
  try {
    const pr = wfmProps_();
    const paused = pr.getProperty('WFM_PAUSED');
    if (paused && !dryRun) { console.log('Import paused: ' + paused); return { paused: paused }; }
    const last = pr.getProperty('WFM_LAST_RUN');
    const since = _wfmSinceDays ? new Date(Date.now() - _wfmSinceDays * 86400000) : last ? new Date(Number(last) - WFM.LOOKBACK_DAYS * 86400000) : new Date(Date.now() - 30 * 86400000);
    const sinceStr = Utilities.formatDate(since, WFM.TZ, 'yyyy-MM-dd');
    const statuses = wfmStatusMap_();
    const claimsMap = wfmClaimsMap_();

    // pull changed jobs (standard + completed types), page through
    const jobs = [];
    for (let page = 1; page <= 20; page++) {
      const r = wfmGet_('jobs?status=standard,completed&updatedSince=' + sinceStr +
                        '&includes=quotes,custom-fields&sort=updated&order=asc&pageSize=100&page=' + page);
      const list = wfmList_(r);
      jobs.push.apply(jobs, list);
      if (list.length < 100) break;
    }
    // warm the client / manager name cache now (WorkflowMax calls) so nothing slow runs while the sheet is locked
    _wfmNamesOff = false; const namesEnd = Date.now() + 90000;   // at most 90 s on names, so a 200-day check can't run out of time
    jobs.forEach(j => { if (Date.now() > namesEnd) _wfmNamesOff = true; try { wfmName_('client', j.clientUUID); wfmName_('staff', j.jobManagerUUID); } catch (e) {} });

    if (!lock.tryLock(30000)) return { skipped: 'busy' };
    const ss = SpreadsheetApp.openById(SHEET_ID);
    const book = wfmReadBook_(ss);                    // { branch: {rows:[], byNo:{}, byWfm:{}} }
    const now = new Date().toISOString();
    const summary = { checked: jobs.length, added: [], updated: [], closed: [], skipped: [], linked: [], possibleDup: [], cancelled: 0, cancelledBy: {}, movedOut: {} };
    const liveBefore = wfmLiveCounts_(book);

    for (const j of jobs) {
      const status = statuses[j.jobStatusUUID] || '';
      const active = wfmIn_(status, WFM.ACTIVE_STATUSES);
      const closed = wfmIn_(status, WFM.CLOSED_STATUSES) || (!!j.completedDate && !wfmIn_(status, WFM.CANCELLED_STATUSES));
      const onHold = wfmIn_(status, WFM.HOLD_STATUSES);
      const cancelled = wfmIn_(status, WFM.CANCELLED_STATUSES);
      const jobNo = String(j.jobNumber || '').trim();
      if (!jobNo) continue;
      if (wfmInternalJob_(j)) { summary.skipped.push(jobNo + ' (internal WorkflowMax job)'); continue; }

      const found = wfmFind_(book, j.uuid, jobNo, wfmCF_(j, WFM.CF_ADDRESS) || j.name || '', wfmBranch_(j));   // { branch, idx, how } or null
      if (found && found.how === 'address') summary.linked.push(jobNo + ' → matched by address to "' + (book[found.branch].rows[found.idx][1] || 'no job no') + '" ' + book[found.branch].rows[found.idx][3]);
      // a job set up and completed between imports (e.g. a same-day pick-up) is added already closed off,
      // if it finished on/after ADD_CLOSED_FROM — so it counts in the numbers but books no crew
      let addClosed = false;
      if (!found && closed && !cancelled) { const fd = wfmDate_(j.completedDate) || wfmDate_(j.dueDate) || wfmDate_(j.startDate);
        if (fd && fd >= WFM.ADD_CLOSED_FROM) addClosed = true; }
      if (!found && !active && !addClosed) { summary.skipped.push(jobNo + ' (' + (status || 'no status') + ')'); continue; }

      // never ADD a job whose finish date has already passed (old jobs left open in WorkflowMax)
      if (!found && active) { const fin = wfmDate_(j.dueDate) || wfmDate_(j.startDate); const today = Utilities.formatDate(new Date(), WFM.TZ, 'yyyy-MM-dd');
        if (fin && fin < today) { summary.skipped.push(jobNo + ' (finished ' + fin + ' — not added)'); continue; } }
      let branch = wfmBranch_(j) || (found ? found.branch : '');
      if (!branch) { summary.skipped.push(jobNo + ' (category "' + wfmCategory_(j) + '" is not a branch)'); continue; }

      const prev = found ? book[found.branch].rows[found.idx].slice() : null;
      const row = prev ? prev.slice() : ['wfm-' + j.uuid, '', '', '', 0, 0, 0, 0, '', '', '', '', '', '', '', '', '', '{}', '{"type":"full"}', '{}', now];
      let ck = {}; try { ck = JSON.parse(row[17] || '{}'); } catch (e) {}
      const w = ck.wfm || {};
      const changes = [];
      const set = (i, v, label) => { if (v !== '' && v != null && String(row[i]) !== String(v)) { row[i] = v; changes.push(label); } };

      // ── cancelled in WorkflowMax → off the schedule (row kept, marked deleted)
      if (cancelled) {
        if (prev && String(row[14]) !== 'Y') {
          row[14] = 'Y'; ck.wfm = Object.assign(w, { uuid: j.uuid, status: status, syncedAt: now, flag: 'cancelled' });
          row[17] = JSON.stringify(ck); row[20] = now; summary.updated.push(jobNo + ' (cancelled — removed)'); summary.cancelled++; summary.cancelledBy[found.branch] = (summary.cancelledBy[found.branch] || 0) + 1;
          if (!dryRun) book[found.branch].rows[found.idx] = row;
        }
        continue;
      }
      // ── on hold in WorkflowMax → On hold in the schedule
      if (onHold) {
        if (prev && !ck.closeout) {
          ck.closeout = 'hold'; ck.wfmHold = true; ck.wfm = Object.assign(w, { uuid: j.uuid, status: status, syncedAt: now });
          row[17] = JSON.stringify(ck); row[20] = now; summary.updated.push(jobNo + ' (on hold)');
          if (!dryRun) book[found.branch].rows[found.idx] = row;
        }
        continue;
      }

      // ── closed / invoiced in WorkflowMax
      if (closed && !active && !addClosed) {
        if (prev && ck.closeout !== 'invoiced') {
          ck.closeout = 'invoiced'; ck.closedAt = now; row[13] = 'Y';
          wfmSetClaims_(w, claimsMap[j.uuid]);
          ck.wfm = Object.assign(w, { uuid: j.uuid, status: status, syncedAt: now });
          row[17] = JSON.stringify(ck); row[20] = now;
          if (found.branch !== branch) branch = found.branch;
          summary.closed.push(jobNo);
          if (!dryRun) book[found.branch].rows[found.idx] = row;
        }
        else if (prev && wfmSetClaims_(w, claimsMap[j.uuid])) {   // a late invoice on a job already closed
          ck.wfm = Object.assign(w, { syncedAt: now }); row[17] = JSON.stringify(ck); row[20] = now;
          summary.updated.push(jobNo + ' (claims)'); if (!dryRun) book[found.branch].rows[found.idx] = row;
        }
        continue;
      }
      if (ck.wfmHold && ck.closeout === 'hold') { delete ck.closeout; delete ck.wfmHold; changes.push('off hold'); }
      if (prev && String(row[14]) === 'Y' && w.flag === 'cancelled') { row[14] = ''; delete w.flag; changes.push('un-cancelled'); }
      // invoiced in the schedule but re-opened in WorkflowMax (payroll) → ignore
      if (prev && ck.closeout === 'invoiced') { summary.skipped.push(jobNo + ' (re-opened in WFM — ignored)'); continue; }
      if (!active && !addClosed) continue;   // e.g. Planned — not ready to schedule yet

      // ── WorkflowMax-owned fields
      const site = wfmCF_(j, WFM.CF_ADDRESS) || j.name || '';
      const cls = wfmJobClass_(j);
      const start = wfmDate_(j.startDate), finish = wfmDate_(j.dueDate) || start;
      const value = wfmJobValue_(j).value;   // accepted quote ex GST (Budget / Estimated Billings only as a fallback)
      const oldStart = String(row[8] || ''), oldFinish = String(row[9] || '');

      set(1, jobNo, 'job no');
      const handPicked = ['Roof', 'Meth', 'Mould', 'Needle', 'Fire', 'AB'].indexOf(String(row[2])) >= 0 && prev;   // classes set in the schedule stay
      if (cls && !handPicked) set(2, cls, 'class');
      if (!prev && !cls) w.needClass = wfmTick_(j, WFM.CF_TESTING) ? 'testing' : wfmTick_(j, WFM.CF_RESTORATION) ? 'restoration' : 'unknown';   // new job only: class left blank, flagged in the schedule until someone picks it
      set(3, site, 'site');
      set(4, value || '', 'value');
      // ── dates: the schedule wins once someone has set them by hand.
      // w.start / w.finish = the dates WorkflowMax last sent. If the schedule still shows those (or nothing),
      // follow WorkflowMax; if a person has changed them in the schedule, keep the schedule's dates and flag
      // the difference ('wfmdiff') — only when WorkflowMax's own dates change, so a manager isn't nagged twice.
      const wfmMoved = (w.start || '') !== start || (w.finish || '') !== finish;
      const manual = prev && !!oldStart && (w.start == null ? true : (oldStart !== w.start || oldFinish !== (w.finish || '')));
      if (!manual) { set(8, start, 'start'); set(9, finish, 'finish'); }
      else if (wfmMoved && start && (start !== oldStart || finish !== oldFinish)) {
        w.flag = 'wfmdiff'; w.wfmStart = start; w.wfmFinish = finish; changes.push('WFM dates differ (kept schedule dates)');
      } else if (w.flag === 'wfmdiff' && start === oldStart && finish === oldFinish) { delete w.flag; delete w.wfmStart; delete w.wfmFinish; changes.push('dates agree'); }
      if (wfmMoved && start) { w.start = start; w.finish = finish; if (!changes.length) changes.push('WFM dates noted'); }
      set(16, wfmName_('client', j.clientUUID), 'client');
      if (wfmSetClaims_(w, claimsMap[j.uuid])) changes.push('progress claims');

      // scope / manager: fill from WFM unless someone changed them in the schedule
      const desc = wfmScope_(j.description);
      const ws = wfmCF_(j, WFM.CF_WORKSAFE);
      if (ws && ck.worksafe !== ws) { ck.worksafe = ws; changes.push('WorkSafe no'); }
      if (desc && (!ck.scope || ck.scope === w.scope)) { if (ck.scope !== desc) { ck.scope = desc; changes.push('scope'); } w.scope = desc; }
      const mgr = wfmName_('staff', j.jobManagerUUID);
      if (mgr && (!ck.manager || ck.manager === w.manager)) { if (ck.manager !== mgr) { ck.manager = mgr; changes.push('manager'); } w.manager = mgr; }

      // flags for the app
      const hasCrew = String(row[10] || '').trim() !== '' || Object.keys(JSON.parse(row[19] || '{}')).length > 0;
      if (!prev) {
        w.flag = 'new';
        const twin = wfmAddressTwin_(book, branch, site, jobNo, start, finish);
        if (twin) { w.flag = 'dupaddr'; w.dupOf = twin.no; w.dupSite = twin.site; summary.possibleDup.push(jobNo + ' — same address as ' + twin.no + ' ' + twin.site); }
      }
      else if (!manual && ((oldStart && start && oldStart !== start) || (oldFinish && finish && oldFinish !== finish))) {
        if (hasCrew) { w.flag = 'dates'; w.oldStart = oldStart; w.oldFinish = oldFinish; }
      }
      w.uuid = j.uuid; w.status = status; w.syncedAt = now;
      if (addClosed) {   // already finished in WorkflowMax: closed off on arrival (Open Wages = invoiced; Completed = finished, the final invoice sweep marks it $ Invoiced)
        ck.closeout = wfmIn_(status, ['Open Wages']) ? 'invoiced' : 'finished'; ck.closedAt = now; row[13] = 'Y'; w.flag = 'addedclosed';
      }
      ck.wfm = w;
      row[17] = JSON.stringify(ck);

      if (!prev) { row[20] = now; summary.added.push(jobNo + ' → ' + branch + (addClosed ? ' (already completed — added closed)' : '')); }
      else if (changes.length) { row[20] = now; summary.updated.push(jobNo + ': ' + changes.join(', ')); }
      else continue;   // nothing changed

      if (!dryRun) {
        if (found && found.branch !== branch) {           // branch changed in WFM → move the row
          book[found.branch].rows.splice(found.idx, 1); wfmIndex_(book, found.branch); summary.movedOut[found.branch] = (summary.movedOut[found.branch] || 0) + 1;
          book[branch].rows.push(row); wfmIndex_(book, branch);
        } else if (found) book[found.branch].rows[found.idx] = row;
        else { book[branch].rows.push(row); wfmIndex_(book, branch); }
      }
    }

    // ── claims sweep: an invoice doesn't always touch the job's "updated" date, so check every linked job
    const doneUuid = {}; jobs.forEach(j => { doneUuid[j.uuid] = 1; });
    WFM.BRANCHES.forEach(b => (book[b] ? book[b].rows : []).forEach((r, i) => {
      let ck; try { ck = JSON.parse(r[17] || '{}'); } catch (e) { return; }
      const w = ck.wfm; if (!w || !w.uuid || doneUuid[w.uuid] || String(r[14]) === 'Y') return;
      if (!wfmSetClaims_(w, claimsMap[w.uuid])) return;
      const row = r.slice(); row[17] = JSON.stringify(ck); row[20] = now;
      summary.updated.push(String(r[1] || w.uuid) + ' (claims)');
      if (!dryRun) book[b].rows[i] = row;
    }));

    // ── final-invoice sweep: a Final Invoice in WorkflowMax closes the schedule job ($ Invoiced) even if nobody changed
    //    the WorkflowMax status to Completed. Matched by the linked WorkflowMax job, else by job number; only invoices
    //    dated on/after the schedule job's start count (so an old job with the same number can't close a new one).
    const F = _wfmFinals || { finals: {}, byNo: {} };
    WFM.BRANCHES.forEach(b => (book[b] ? book[b].rows : []).forEach((r, i) => {
      if (String(r[13]) === 'Y' || String(r[14]) === 'Y') return;
      let ck; try { ck = JSON.parse(r[17] || '{}'); } catch (e) { return; }
      if (ck.closeout === 'invoiced') return;
      const no = String(r[1] || '').trim().toUpperCase(), w = ck.wfm || {};
      const uuid = w.uuid || F.byNo[no]; if (!uuid) return;
      const st = String(r[8] || '').slice(0, 10);
      const fin = (F.finals[uuid] || []).filter(x => !st || x.d >= st); if (!fin.length) return;
      const row = r.slice();
      ck.closeout = 'invoiced'; ck.closedAt = now; row[13] = 'Y';
      ck.wfm = Object.assign(w, { uuid: uuid, finalInvoice: fin.map(x => x.no + ' ' + x.d).join(', '), syncedAt: now });
      row[17] = JSON.stringify(ck); row[20] = now;
      summary.closed.push(no + ' (final invoice ' + fin.map(x => x.no).join(', ') + ')');
      if (!dryRun) book[b].rows[i] = row;
    }));

    // ── stop check: never write a run that looks like it would wipe or mass-close the schedule
    const liveAfter = wfmLiveCounts_(book);
    const problems = [];
    if (summary.cancelled > WFM.MAX_CANCEL) problems.push(summary.cancelled + ' jobs would be cancelled (limit ' + WFM.MAX_CANCEL + ')');
    if (summary.closed.length > WFM.MAX_CLOSE) problems.push(summary.closed.length + ' jobs would be closed (limit ' + WFM.MAX_CLOSE + ')');
    WFM.BRANCHES.forEach(b => { const lost = liveBefore[b] - liveAfter[b] - (summary.cancelledBy[b] || 0) - (summary.movedOut[b] || 0); if (lost > 0) problems.push(b + ' would lose ' + lost + ' live job(s)'); });
    const allowOnce = pr.getProperty('WFM_ALLOW_ONCE') === 'Y';
    if (problems.length && !allowOnce) {
      summary.stopped = problems;
      if (!dryRun) {
        const why = problems.join('; ');
        pr.setProperty('WFM_PAUSED', new Date().toISOString() + ' — ' + why);
        wfmLog_('IMPORT STOPPED — nothing written. ' + why + '. Check WorkflowMax, then run wfmResume.');
        wfmAlert_('WorkflowMax import stopped — nothing was changed',
          'The WorkflowMax → Schedule import stopped itself before writing anything:\n\n  ' + problems.join('\n  ') +
          '\n\nNothing in the schedule was changed. Check WorkflowMax (e.g. a bulk status change), then in Apps Script run wfmTest to see what it would do, and wfmResume to let the next run through.');
      }
      return summary;
    }

    if (!dryRun) {
      if (summary.added.length || summary.updated.length || summary.closed.length) {
        wfmBackup_(last ? 'daily' : 'before first import');
        wfmWriteBook_(ss, book);
        if (allowOnce) pr.deleteProperty('WFM_ALLOW_ONCE');
      }
      pr.setProperty('WFM_LAST_RUN', String(Date.now()));
      if (summary.added.length || summary.updated.length || summary.closed.length)
        wfmLog_('Import: +' + summary.added.length + ' new, ' + summary.updated.length + ' updated, ' + summary.closed.length + ' invoiced' +
          (summary.linked.length ? ', ' + summary.linked.length + ' matched by address' : '') + (summary.possibleDup.length ? ', ' + summary.possibleDup.length + ' possible duplicate(s) flagged' : ''));
    }
    return summary;
  } catch (e) {
    wfmLog_('Import error: ' + e.message);
    throw e;
  } finally { try { lock.releaseLock(); } catch (e) {} }
}

function wfmReadBook_(ss) {
  const book = {};
  WFM.BRANCHES.forEach(b => {
    const sh = ss.getSheetByName(b) || ss.insertSheet(b);
    const v = sh.getDataRange().getValues();
    const rows = v.slice(1).filter(r => String(r[0] || '').trim()).map(r => {
      const o = r.slice(0, 21); while (o.length < 21) o.push('');
      [8, 9].forEach(i => { if (o[i] instanceof Date) o[i] = Utilities.formatDate(o[i], WFM.TZ, 'yyyy-MM-dd'); });
      return o;
    });
    book[b] = { rows: rows };
    wfmIndex_(book, b);
  });
  return book;
}
function wfmIndex_(book, b) {
  book[b].byNo = {}; book[b].byWfm = {};
  book[b].rows.forEach((r, i) => {
    const no = String(r[1] || '').trim().toUpperCase();
    if (no && String(r[14]) !== 'Y') {   // two live rows with one job no (e.g. a $0 night-shift entry) → link the main one: open first, then biggest value
      const j0 = book[b].byNo[no], o = j0 != null ? book[b].rows[j0] : null;
      const better = !o || String(o[14]) === 'Y' || (String(o[13]) === 'Y' && String(r[13]) !== 'Y') || (String(o[13]) === String(r[13]) && (Number(r[4]) || 0) > (Number(o[4]) || 0));
      if (better) book[b].byNo[no] = i;
    }
    else if (no && book[b].byNo[no] == null) book[b].byNo[no] = i;   // only a deleted row has it → keep it deleted (a job removed by hand isn't re-added)
    try { const w = (JSON.parse(r[17] || '{}').wfm || {}); if (w.uuid) book[b].byWfm[w.uuid] = i; } catch (e) {}
    if (String(r[0]).indexOf('wfm-') === 0) book[b].byWfm[String(r[0]).slice(4)] = i;
  });
}
function wfmFind_(book, uuid, jobNo, site, branch) {
  for (const b of WFM.BRANCHES) if (book[b].byWfm[uuid] != null) return { branch: b, idx: book[b].byWfm[uuid], how: 'link' };
  const no = jobNo.toUpperCase();
  for (const b of WFM.BRANCHES) if (book[b].byNo[no] != null) return { branch: b, idx: book[b].byNo[no], how: 'jobno' };   // job typed in by hand before the link
  // job number typed with spaces / a suffix ("J015664 - 2", "j015664") — only if exactly one live row fits
  const tight = no.replace(/[^A-Z0-9]/g, '');
  const loose = [];
  WFM.BRANCHES.forEach(b => book[b].rows.forEach((r, i) => {
    if (String(r[14]) === 'Y' || wfmRowLinked_(r) || wfmInternal_(r[1])) return;
    const n = String(r[1] || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (n === tight) loose.push({ branch: b, idx: i, how: 'jobno' });
  }));
  if (loose.length === 1) return loose[0];
  // hand-typed row with no proper job number at the same address (same branch) → adopt it instead of adding a duplicate
  const key = wfmAddrKey_(site); if (!key) return null;
  const cands = [];
  (branch ? [branch] : WFM.BRANCHES).forEach(b => book[b].rows.forEach((r, i) => {
    if (String(r[14]) === 'Y' || String(r[13]) === 'Y' || wfmRowLinked_(r)) return;
    if (/^J\d{5,7}$/i.test(String(r[1] || '').trim())) return;          // has its own proper job number → a different job
    if (wfmInternal_(r[1])) return;                                     // internal / personal entry (e.g. "J tom") — never touched
    if (wfmAddrKey_(r[3]) === key) cands.push({ branch: b, idx: i, how: 'address' });
  }));
  return cands.length === 1 ? cands[0] : null;
}
/** A word as the job no (e.g. "J tom" — the director's) = internal entry: never matched, adopted or flagged. */
function wfmInternal_(n) { const t = String(n || '').trim(); return /[a-z]{2,}/i.test(t.replace(/^J/i, '')) && !/\d/.test(t); }
function wfmRowLinked_(r) { if (String(r[0]).indexOf('wfm-') === 0) return true; try { return !!((JSON.parse(r[17] || '{}').wfm || {}).uuid); } catch (e) { return false; } }
/** "23 Wedding Place, Takanini_Stage II" → "23 wedding pl". Street number + first street word(s). */
function wfmAddrKey_(s) {
  let n = String(s || '').toLowerCase().replace(/\(.*?\)/g, ' ')
    .replace(/\broad\b/g, 'rd').replace(/\bstreet\b/g, 'st').replace(/\bavenue\b/g, 'ave').replace(/\bplace\b/g, 'pl')
    .replace(/\bdrive\b/g, 'dr').replace(/\bcrescent\b/g, 'cres').replace(/\bterrace\b/g, 'tce').replace(/\bgrove\b/g, 'gr')
    .replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  const m = n.match(/^(\d+[a-z]?(?: \d+[a-z]?)?) ([a-z]+(?: (?:rd|st|ave|pl|dr|cres|tce|gr|lane|way|close|grv))?)/);
  if (m) return m[1] + ' ' + m[2];
  const w = n.split(' ').slice(0, 3).join(' ');
  return w.length >= 6 ? w : '';
}
/** An open schedule job at the same address with a different job number, overlapping (or undated). */
function wfmAddressTwin_(book, branch, site, jobNo, start, finish) {
  const key = wfmAddrKey_(site); if (!key || !book[branch]) return null;
  for (const r of book[branch].rows) {
    if (String(r[14]) === 'Y' || String(r[13]) === 'Y') continue;
    if (String(r[1] || '').toUpperCase() === jobNo.toUpperCase() || wfmInternal_(r[1])) continue;
    if (wfmAddrKey_(r[3]) !== key) continue;
    const s = String(r[8] || ''), f = String(r[9] || s);
    if (!s || !start || (s <= (finish || start) && f >= start)) return { no: String(r[1] || 'no job no'), site: String(r[3] || '') };
  }
  return null;
}
function wfmLiveCounts_(book) { const o = {}; WFM.BRANCHES.forEach(b => { o[b] = book[b].rows.filter(r => String(r[14]) !== 'Y').length; }); return o; }
function wfmWriteBook_(ss, book) {
  WFM.BRANCHES.forEach(b => {
    const sh = ss.getSheetByName(b);
    const cut = Date.now() - 60 * 86400000;   // keep deleted-job tombstones 60 days, same as the sync script
    const rows = book[b].rows.filter(r => r[14] !== 'Y' || new Date(String(r[20] || 0)).getTime() > cut);
    // safe save: write over the existing rows (never clear the tab first), then blank only the left-over rows below
    const oldLast = sh.getLastRow();
    sh.getRange(1, 1, 1, SCHED_HEADERS.length).setValues([SCHED_HEADERS]).setFontWeight('bold').setBackground('#2B2D2F').setFontColor('#A8C800');
    if (rows.length) sh.getRange(2, 1, rows.length, SCHED_HEADERS.length).setValues(rows);
    const extra = oldLast - 1 - rows.length;
    if (extra > 0) sh.getRange(rows.length + 2, 1, extra, SCHED_HEADERS.length).clearContent();
  });
  SpreadsheetApp.flush();
}

// ── Safeguards ───────────────────────────────────────────────────────────────
/** Copy of the whole schedule Sheet to Drive — before the first import, then once a day. Keeps the last BACKUP_KEEP. */
function wfmBackup_(reason, force) {
  const pr = wfmProps_(), day = Utilities.formatDate(new Date(), WFM.TZ, 'yyyy-MM-dd');
  if (!force && pr.getProperty('WFM_LAST_BACKUP') === day) return;
  try {
    const it = DriveApp.getFoldersByName(WFM.BACKUP_FOLDER);
    const folder = it.hasNext() ? it.next() : DriveApp.createFolder(WFM.BACKUP_FOLDER);
    const name = 'Schedule backup ' + Utilities.formatDate(new Date(), WFM.TZ, 'yyyy-MM-dd HHmm') + ' (' + reason + ')';
    DriveApp.getFileById(SHEET_ID).makeCopy(name, folder);
    pr.setProperty('WFM_LAST_BACKUP', day);
    const files = []; const fi = folder.getFiles(); while (fi.hasNext()) files.push(fi.next());
    files.sort((a, b) => b.getDateCreated() - a.getDateCreated()).slice(WFM.BACKUP_KEEP).forEach(f => f.setTrashed(true));
    wfmLog_('Backup saved: ' + name);
  } catch (e) {
    wfmLog_('Backup FAILED: ' + e.message + ' — import continues (safe save + stop check still on)');
  }
}
/** Run by hand any time — e.g. just before switching the import on. */
function wfmBackupNow() { wfmBackup_('manual', true); }
function wfmAlert_(subject, body) {
  const to = wfmProps_().getProperty('WFM_ALERT_EMAIL');
  if (!to) return;
  try { MailApp.sendEmail(to, subject, body); } catch (e) { console.log('Alert email failed: ' + e.message); }
}
/** After a stop: un-pause and let the next run through once, even if it trips the limits again. */
function wfmResume() {
  const pr = wfmProps_(); pr.deleteProperty('WFM_PAUSED'); pr.setProperty('WFM_ALLOW_ONCE', 'Y');
  wfmLog_('Import resumed by hand — next run allowed through once.');
}
/** Pause the import by hand (e.g. while Finance tidies WorkflowMax). */
function wfmPause() { wfmProps_().setProperty('WFM_PAUSED', new Date().toISOString() + ' — paused by hand'); wfmLog_('Import paused by hand.'); }
function wfmLog_(msg) {
  try {
    const ss = SpreadsheetApp.openById(SHEET_ID);
    (ss.getSheetByName('Log') || ss.insertSheet('Log')).appendRow([new Date(), 'WFM', msg, '']);
  } catch (e) {}
  console.log(msg);
}

// ═════════════════════════════════════════════════════════════════════════════
// Monthly actuals — invoiced (ex GST) and timesheet hours per branch per month
// Read-only. Writes the WFM_Monthly sheet; the sync script sends it to the app.
// ═════════════════════════════════════════════════════════════════════════════
const WFM_MONTHLY_HEADERS = ['Month', 'Branch', 'Invoiced ex GST', 'Invoices', 'Timesheet hrs', 'Billable hrs', 'Labour cost', 'Updated'];

/** Daily: re-total this month and last month. */
function wfmMonthly() {
  const now = new Date(), from = new Date(now.getFullYear(), now.getMonth() - (WFM.MONTHLY_REFRESH_MONTHS - 1), 1);
  return wfmMonthlyRun_(from, now, false);
}
/** Once, after connecting: re-total everything from 1 January last year. */
function wfmMonthlyRebuild() {
  const now = new Date();
  return wfmMonthlyRun_(new Date(now.getFullYear() - 1, 0, 1), now, false);
}
/** History in small pieces (3 months a run) so a run never hits Google's 6-minute limit.
 *  Run by hand until the log says done; the nightly check also does one piece while any remain. */
function wfmMonthlyBackfill() {
  const pr = wfmProps_(), next = pr.getProperty('WFM_BACKFILL_NEXT') || '2025-12', now = new Date();
  if (next === 'done') { Logger.log('Monthly history already complete'); return 'done'; }
  const from = new Date(Number(next.slice(0, 4)), Number(next.slice(5, 7)) - 1, 1);
  const lastFull = new Date(now.getFullYear(), now.getMonth(), 0);           // end of last month (this month is kept fresh daily)
  if (from > lastFull) { pr.setProperty('WFM_BACKFILL_NEXT', 'done'); wfmLog_('Monthly history: done'); return 'done'; }
  let to = new Date(from.getFullYear(), from.getMonth() + 3, 0); if (to > lastFull) to = lastFull;
  const r = wfmMonthlyRun_(from, to, false);
  if (r && r.skipped) { wfmLog_('Monthly history: sheet busy — try again'); return 'busy'; }
  const nx = new Date(to.getFullYear(), to.getMonth() + 1, 1), nk = Utilities.formatDate(nx, WFM.TZ, 'yyyy-MM');
  const done = nx > lastFull; pr.setProperty('WFM_BACKFILL_NEXT', done ? 'done' : nk);
  wfmLog_('Monthly history: ' + next + ' → ' + Utilities.formatDate(to, WFM.TZ, 'yyyy-MM') + (done ? ' — all history in' : ' — next ' + nk));
  return done ? 'done' : 'next ' + nk;
}
/** Re-totals the last 12 months from the start (e.g. after the cost method changed); then run wfmMonthlyBackfill until done (nightly also continues). */
function wfmMonthlyRedo() { wfmProps_().setProperty('WFM_BACKFILL_NEXT', '2025-12'); CacheService.getScriptCache().remove('wfm_rates'); return wfmMonthlyBackfill(); }
/** Logs one raw invoice and one raw timesheet so the field names can be checked. */
function wfmMonthlyTest() {
  const d = Utilities.formatDate(new Date(Date.now() - 45 * 86400000), WFM.TZ, 'yyyy-MM-dd');
  const inv = wfmList_(wfmGet_('invoices?status=approved&includes=jobs&updatedSince=' + d + '&pagesize=1'));
  let ts; try { ts = wfmList_(wfmGet_('timesheets?dateFrom=' + d + '&pageSize=1&includes=wip')); Logger.log('Timesheet cost (wip): available'); }
  catch (e) { Logger.log('Timesheet cost (wip): NOT available — ' + e.message); ts = wfmList_(wfmGet_('timesheets?dateFrom=' + d + '&pageSize=1')); }
  Logger.log('Invoice: ' + JSON.stringify(inv[0] || null, null, 2));
  Logger.log('Timesheet: ' + JSON.stringify(ts[0] || null, null, 2));
  const now = new Date();
  Logger.log('This month would be: ' + JSON.stringify(wfmMonthlyRun_(new Date(now.getFullYear(), now.getMonth(), 1), now, true), null, 2));
}

function wfmMonthlyRun_(from, to, dryRun) {
  const lock = LockService.getScriptLock();   // taken only while the sheet is written, so schedule saves aren't held up
  try {
    const f = Utilities.formatDate(from, WFM.TZ, 'yyyy-MM-dd'), t = Utilities.formatDate(to, WFM.TZ, 'yyyy-MM-dd');
    const months = {};                      // 'yyyy-MM|Branch' → totals
    const add = (ym, br, k, v) => { const key = ym + '|' + br; const o = months[key] || (months[key] = { inv: 0, n: 0, hrs: 0, bill: 0, cost: 0 }); o[k] += v; };
    const branchOf = wfmJobBranchMap_(40, new Date(from.getTime() - 120 * 86400000));   // jobs updated since well before the window, so older months get their branch

    // Invoices: approved, by invoice date. Created-date window is widened because an invoice can be
    // created before its invoice date; anything outside from..to by invoice date is ignored.
    const cf = Utilities.formatDate(new Date(from.getTime() - 60 * 86400000), WFM.TZ, 'yyyy-MM-dd');
    for (let page = 1; page <= 50; page++) {
      const list = wfmList_(wfmGet_('invoices?status=approved&includes=jobs&createdFrom=' + cf + '&pagesize=1000&page=' + page));
      list.forEach(iv => {
        const d = String(iv.date || '').slice(0, 10); if (!d || d < f || d > t) return;
        const amt = Number(iv.amountExTax) || 0; if (!amt) return;
        const jobs = (iv.jobs || []).filter(j => j && j.uuid);
        const brs = jobs.map(j => branchOf(j.uuid)).filter(Boolean);
        const ym = d.slice(0, 7);
        if (!brs.length) { add(ym, 'Unassigned', 'inv', amt); add(ym, 'Unassigned', 'n', 1); return; }
        brs.forEach(b => add(ym, b, 'inv', amt / brs.length));       // multi-job invoice: split evenly
        add(ym, brs[0], 'n', 1);
      });
      if (list.length < 1000) break;
    }

    // Timesheets: hours by entry date, branch from the job's Branch custom field.
    // includes=wip adds each entry's actual cost (staff cost rate × time) — Pro / Advanced plans only;
    // if WorkflowMax refuses it, carry on without (the app then estimates cost from the labour rate).
    // After a plan upgrade, delete the WFM_NO_WIP script property to try again.
    let wip = wfmProps_().getProperty('WFM_NO_WIP') !== '1', rates = null;
    for (let page = 1; page <= 100; page++) {
      const q = 'timesheets?dateFrom=' + f + '&dateTo=' + t + '&pageSize=1000&page=' + page;
      let list;
      if (wip) {
        try { list = wfmList_(wfmGet_(q + '&includes=wip')); }
        catch (e) { wip = false; wfmProps_().setProperty('WFM_NO_WIP', '1'); wfmLog_('Timesheet cost (wip) not available on this plan — using hours only. ' + e.message); }
      }
      if (!wip) list = wfmList_(wfmGet_(q));
      if (!wip && !rates) rates = wfmStaffRates_();
      list.forEach(ts => {
        const d = String(ts.date || '').slice(0, 10); if (!d) return;
        const hrs = (Number(ts.time) || 0) / 60; if (!hrs) return;
        const b = (ts.job && ts.job.uuid && branchOf(ts.job.uuid)) || 'Unassigned';
        add(d.slice(0, 7), b, 'hrs', hrs);
        if (ts.billable) add(d.slice(0, 7), b, 'bill', hrs);
        if (ts.wip) add(d.slice(0, 7), b, 'cost', Number(ts.wip.costAmount) || 0);
        else if (rates) add(d.slice(0, 7), b, 'cost', hrs * (rates[(ts.staff || {}).uuid] || 0));   // base pay rate × hours (app adds on-costs)
      });
      if (list.length < 1000) break;
    }

    // every month in the window gets a row for every branch (so a month with nothing clears old totals)
    const yms = [];
    for (let c = new Date(from.getFullYear(), from.getMonth(), 1); c <= to; c = new Date(c.getFullYear(), c.getMonth() + 1, 1))
      yms.push(Utilities.formatDate(c, WFM.TZ, 'yyyy-MM'));
    const now = new Date();
    const fresh = [];
    yms.forEach(ym => WFM.BRANCHES.concat(['Unassigned']).forEach(b => {
      const o = months[ym + '|' + b] || { inv: 0, n: 0, hrs: 0, bill: 0, cost: 0 };
      if (b === 'Unassigned' && !o.inv && !o.hrs) return;
      fresh.push([ym, b, Math.round(o.inv * 100) / 100, o.n, Math.round(o.hrs * 10) / 10, Math.round(o.bill * 10) / 10, Math.round(o.cost * 100) / 100, now]);
    }));
    if (dryRun) return fresh;

    if (!lock.tryLock(60000)) return { skipped: 'busy' };
    const ss = SpreadsheetApp.openById(SHEET_ID);
    const sh = ss.getSheetByName(WFM.MONTHLY_SHEET) || ss.insertSheet(WFM.MONTHLY_SHEET);
    const keep = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, WFM_MONTHLY_HEADERS.length).getValues()
      .map(r => { if (r[0] instanceof Date) r[0] = Utilities.formatDate(r[0], WFM.TZ, 'yyyy-MM'); return r; })
      .filter(r => r[0] && yms.indexOf(String(r[0])) < 0) : [];
    keep.forEach(r => { if (r[7] === '' && r[6] instanceof Date) { r[7] = r[6]; r[6] = 0; } });   // rows written before the Labour cost column
    const rows = keep.concat(fresh).sort((a, b) => String(a[0]).localeCompare(String(b[0])) || String(a[1]).localeCompare(String(b[1])));
    sh.clearContents();
    sh.getRange(1, 1, 1, WFM_MONTHLY_HEADERS.length).setValues([WFM_MONTHLY_HEADERS]).setFontWeight('bold').setBackground('#2B2D2F').setFontColor('#A8C800');
    if (rows.length) {
      sh.getRange(2, 1, rows.length, 1).setNumberFormat('@');          // keep 'yyyy-MM' as text
      sh.getRange(2, 1, rows.length, WFM_MONTHLY_HEADERS.length).setValues(rows);
    }
    wfmLog_('Monthly actuals: ' + yms[0] + ' → ' + yms[yms.length - 1] + ' updated');
    return { months: yms.length, rows: fresh.length };
  } catch (e) {
    wfmLog_('Monthly actuals error: ' + e.message);
    throw e;
  } finally { try { if (lock.hasLock()) lock.releaseLock(); } catch (e) {} }
}

/** job UUID → branch. Uses jobs already in the schedule first, then the job's Branch custom field (cached). */
function wfmJobBranchMap_(maxCalls, sinceDate) {
  const known = {};
  try {
    const book = wfmReadBook_(SpreadsheetApp.openById(SHEET_ID));
    WFM.BRANCHES.forEach(b => Object.keys(book[b].byWfm).forEach(u => { known[u] = b; }));
  } catch (e) {}
  const cache = CacheService.getScriptCache();
  // bulk: every job updated in the last 5 months (open + completed), 100 per call — far fewer calls than one per job
  try {
    const since = Utilities.formatDate(sinceDate || new Date(Date.now() - 155 * 86400000), WFM.TZ, 'yyyy-MM-dd');
    for (let page = 1; page <= 80; page++) {
      const l = wfmList_(wfmGet_('jobs?status=standard,completed&updatedSince=' + since + '&includes=quotes,custom-fields&sort=updated&order=asc&pageSize=100&page=' + page));
      l.forEach(j => { if (j.uuid && known[j.uuid] === undefined) { const b = wfmBranch_(j); if (b) known[j.uuid] = b; } });
      if (l.length < 100) break;
    }
  } catch (e) { wfmLog_('Branch list: ' + e.message); }
  let calls = 0, stop = false;                                       // cap lookups per run; stop for the run once rate-limited
  return function (uuid) {
    if (known[uuid] !== undefined) return known[uuid];
    const hit = cache.get('wfm_jb2_' + uuid);
    if (hit !== null) return (known[uuid] = hit);
    if (stop || calls >= (maxCalls || 40)) return '';                              // not cached — picked up on a later run
    calls++;
    let b = '';
    try {
      const r = wfmGetOnce_('jobs/' + uuid + '?includes=quotes,custom-fields');
      if (r === null) { stop = true; wfmLog_('Branch lookups paused for this run (WorkflowMax rate limit) — the rest fill in on the next runs.'); return ''; }
      b = wfmBranch_(r.data || r);
    } catch (e) { wfmLog_('Branch lookup ' + uuid + ': ' + e.message); return ''; }
    if (b) cache.put('wfm_jb2_' + uuid, b, 21600);
    return (known[uuid] = b);
  };
}

// ═════════════════════════════════════════════════════════════════════════════
// Crew fill-in from timesheets (past days only)
// Empty day in the schedule + timesheets on that job/day → crew filled in, tagged ck.tsFill[d].
// Crew already named and different from the timesheets → ck.tsDiff[d] = timesheet names (flag only).
// ═════════════════════════════════════════════════════════════════════════════
function wfmFillCrew() { return wfmFillRun_(false); }
function wfmFillTest() { const r = wfmFillRun_(true); Logger.log(JSON.stringify(r, null, 2)); return r; }

const wfmNorm_ = n => String(n || '').toLowerCase().replace(/[^a-zÀ-ɏĀ-ſ' -]/g, '').replace(/\s+/g, ' ').trim();

/** Roster (Staff sheet) + Setup name map (Absences: Auckland | training | __staffmap) → matcher. */
function wfmNameMatcher_(ss) {
  const roster = [];
  const st = ss.getSheetByName('Staff');
  if (st) st.getDataRange().getValues().slice(1).forEach(r => { const n = String(r[1] || '').trim(); if (n && String(r[2] || '').toLowerCase() !== 'removed') roster.push(n); });
  const map = {};
  const ab = ss.getSheetByName('Absences');
  if (ab) ab.getDataRange().getValues().slice(1).forEach(r => {
    if (String(r[2]) !== '__staffmap') return;
    try { (JSON.parse(r[3] || '[]') || []).forEach(m => { if (m && m.wfm && m.name) map[wfmNorm_(m.wfm)] = m.name; }); } catch (e) {}
  });
  const byNorm = {}; roster.forEach(n => { byNorm[wfmNorm_(n)] = n; });
  return function (first, last) {
    const full = wfmNorm_([first, last].filter(Boolean).join(' '));
    if (!full) return '';
    if (map[full]) return map[full];
    if (byNorm[full]) return byNorm[full];
    // same surname and one first name starts with the other (Chris / Christopher) — only if unique
    const fn = wfmNorm_(first), ln = wfmNorm_(last);
    const c = roster.filter(n => { const p = wfmNorm_(n).split(' '), rf = p[0] || '', rl = p.slice(1).join(' ');
      return ln && rl === ln && fn && (rf.indexOf(fn) === 0 || fn.indexOf(rf) === 0); });
    return c.length === 1 ? c[0] : '';
  };
}

function wfmFillRun_(dryRun) {
  const lock = LockService.getScriptLock();
  if (!dryRun && !lock.tryLock(60000)) return { skipped: 'busy' };
  try {
    const ss = SpreadsheetApp.openById(SHEET_ID);
    const today = Utilities.formatDate(new Date(), WFM.TZ, 'yyyy-MM-dd');
    const to = Utilities.formatDate(new Date(Date.now() - 86400000), WFM.TZ, 'yyyy-MM-dd');
    const from = Utilities.formatDate(new Date(Date.now() - WFM.FILL_LOOKBACK_DAYS * 86400000), WFM.TZ, 'yyyy-MM-dd');
    const match = wfmNameMatcher_(ss);

    // job uuid → date → [names]; unmatched names collected for Setup
    const byJob = {}, unmatched = {};
    for (let page = 1; page <= 50; page++) {
      const list = wfmList_(wfmGet_('timesheets?dateFrom=' + from + '&dateTo=' + to + '&pageSize=1000&page=' + page));
      list.forEach(t => {
        const u = t.job && t.job.uuid, d = String(t.date || '').slice(0, 10), sf = t.staff || {};
        if (!u || !d || d >= today || !(Number(t.time) > 0)) return;
        const raw = [sf.firstName, sf.lastName].filter(Boolean).join(' ').trim();
        if (!raw) return;
        const nm = match(sf.firstName, sf.lastName);
        if (!nm) { unmatched[raw] = { name: raw, job: (t.job.jobNumber || ''), date: d }; return; }
        const day = (byJob[u] = byJob[u] || {}); (day[d] = day[d] || []);
        if (day[d].indexOf(nm) < 0) day[d].push(nm);
      });
      if (list.length < 1000) break;
    }

    const book = wfmReadBook_(ss), now = new Date().toISOString();
    const out = { filled: [], flagged: [], unmatched: Object.keys(unmatched) };
    let changed = false;
    WFM.BRANCHES.forEach(b => Object.keys(book[b].byWfm).forEach(u => {
      if (!byJob[u]) return;
      const idx = book[b].byWfm[u], row = book[b].rows[idx];
      if (row[14] === 'Y') return;                                   // deleted
      let ck = {}, ov = {}; try { ck = JSON.parse(row[17] || '{}'); } catch (e) {} try { ov = JSON.parse(row[19] || '{}'); } catch (e) {}
      if (ck.closeout === 'hold') return;
      const start = String(row[8] || ''), finish = String(row[9] || '');
      const whole = String(row[10] || '').split(',').map(x => x.trim()).filter(Boolean);
      ck.tsFill = ck.tsFill || {}; ck.tsDiff = ck.tsDiff || {};
      let rowChanged = false;
      Object.keys(byJob[u]).sort().forEach(d => {
        const ts = byJob[u][d].slice().sort();
        const o = ov[d];
        let sched;
        if (o === '__OFF__') sched = [];
        else if (o != null && String(o).trim() !== '') sched = String(o).split(',').map(x => x.trim()).filter(Boolean);
        else sched = (start && finish && d >= start && d <= finish) ? whole : [];
        const filledBefore = ck.tsFill[d];
        if (!sched.length || (filledBefore && String(o || '') === filledBefore.join(', '))) {
          // empty (or still exactly what we filled last time) → fill / refresh from timesheets
          if (String(o || '') !== ts.join(', ')) { ov[d] = ts.join(', '); rowChanged = true; out.filled.push(b + ' ' + row[1] + ' ' + d + ': ' + ts.join(', ')); }
          if (!filledBefore || filledBefore.join(', ') !== ts.join(', ')) { ck.tsFill[d] = ts; rowChanged = true; }
          if (ck.tsDiff[d]) { delete ck.tsDiff[d]; rowChanged = true; }
        } else {
          if (filledBefore) { delete ck.tsFill[d]; rowChanged = true; }   // a manager has since set the crew
          const same = sched.map(wfmNorm_).sort().join('|') === ts.map(wfmNorm_).sort().join('|');
          if (!same && (!ck.tsDiff[d] || ck.tsDiff[d].join(', ') !== ts.join(', ')) && !(ck.tsOk && ck.tsOk[d])) {
            ck.tsDiff[d] = ts; rowChanged = true; out.flagged.push(b + ' ' + row[1] + ' ' + d + ': schedule ' + sched.join(', ') + ' / timesheets ' + ts.join(', '));
          }
          if (same && ck.tsDiff[d]) { delete ck.tsDiff[d]; rowChanged = true; }
        }
      });
      if (!Object.keys(ck.tsFill).length) delete ck.tsFill;
      if (!Object.keys(ck.tsDiff).length) delete ck.tsDiff;
      if (rowChanged) { row[17] = JSON.stringify(ck); row[19] = JSON.stringify(ov); row[20] = now; changed = true; }
    }));
    if (dryRun) return out;
    if (changed) wfmWriteBook_(ss, book);

    // unmatched names → sheet the app reads (Setup → WorkflowMax staff names)
    const sh = ss.getSheetByName('WFM_Unmatched') || ss.insertSheet('WFM_Unmatched');
    const prev = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, 3).getValues() : [];
    const keep = {}; prev.forEach(r => { if (r[0]) keep[String(r[0])] = r; });
    Object.keys(unmatched).forEach(n => { keep[n] = [n, unmatched[n].job, unmatched[n].date]; });
    const stillUnmatched = Object.keys(keep).filter(n => { const p = n.split(' '); return !match(p[0], p.slice(1).join(' ')); });
    sh.clearContents();
    sh.getRange(1, 1, 1, 3).setValues([['WorkflowMax name', 'Last job', 'Last date']]).setFontWeight('bold').setBackground('#2B2D2F').setFontColor('#A8C800');
    if (stillUnmatched.length) sh.getRange(2, 1, stillUnmatched.length, 3).setValues(stillUnmatched.map(n => keep[n]));
    if (out.filled.length || out.flagged.length) wfmLog_('Timesheet crew: ' + out.filled.length + ' day(s) filled, ' + out.flagged.length + ' flagged, ' + stillUnmatched.length + ' unmatched name(s)');
    return out;
  } catch (e) {
    wfmLog_('Timesheet crew error: ' + e.message);
    throw e;
  } finally { if (!dryRun) lock.releaseLock(); }
}

/** staff uuid → base pay rate ($/h) from WorkflowMax staff records (cached 6 h). Salaried staff with no rate → 0. */
function wfmStaffRates_() {
  const c = CacheService.getScriptCache(), hit = c.get('wfm_rates');
  if (hit) { try { return JSON.parse(hit); } catch (e) {} }
  const m = {};
  for (let page = 1; page <= 5; page++) {
    const l = wfmList_(wfmGet_('staff?pageSize=200&page=' + page));
    l.forEach(x => { if (x.uuid) m[x.uuid] = Number(x.baseRate) || 0; });
    if (l.length < 200) break;
  }
  try { c.put('wfm_rates', JSON.stringify(m), 21600); } catch (e) {}
  return m;
}

/** Actual hours per job from WorkflowMax timesheets (last 365 days), saved on each linked schedule job
 *  (checklist.wfm.actHrs / actDays / actFrom / actTo) for Admin → Staff optimisation. Read-only on WorkflowMax.
 *  Runs nightly; run by hand any time. Pulls timesheets without holding the lock; locks only to write. */
function wfmJobActuals() {
  const t0 = Date.now(), today = Utilities.formatDate(new Date(), WFM.TZ, 'yyyy-MM-dd');
  const from = Utilities.formatDate(new Date(Date.now() - 365 * 86400000), WFM.TZ, 'yyyy-MM-dd');
  const byJob = {};   // uuid → {h, c, days:{}, f, t}
  let complete = true; const rates = wfmStaffRates_();
  for (let page = 1; page <= 120; page++) {
    if (Date.now() - t0 > 240000) { complete = false; break; }       // keep well inside Google's 6-minute limit
    const list = wfmList_(wfmGet_('timesheets?dateFrom=' + from + '&dateTo=' + today + '&pageSize=1000&page=' + page));
    list.forEach(ts => {
      const u = ts.job && ts.job.uuid, d = String(ts.date || '').slice(0, 10), h = (Number(ts.time) || 0) / 60;
      if (!u || !d || !h) return;
      const o = byJob[u] || (byJob[u] = { h: 0, c: 0, days: {}, f: d, t: d });
      o.h += h; o.c += h * (rates[(ts.staff || {}).uuid] || 0); o.days[d] = 1; if (d < o.f) o.f = d; if (d > o.t) o.t = d;
    });
    if (list.length < 1000) break;
  }
  if (!complete) { wfmLog_('Job actual hours: ran out of time reading timesheets — nothing saved'); return 'incomplete'; }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(60000)) { wfmLog_('Job actual hours: sheet busy — try again'); return 'busy'; }
  try {
    const ss = SpreadsheetApp.openById(SHEET_ID), book = wfmReadBook_(ss);
    let n = 0, changed = false;
    WFM.BRANCHES.forEach(b => Object.keys(book[b].byWfm).forEach(u => {
      const o = byJob[u]; if (!o) return;
      const row = book[b].rows[book[b].byWfm[u]]; if (row[14] === 'Y') return;
      let ck = {}; try { ck = JSON.parse(row[17] || '{}'); } catch (e) {}
      const w = ck.wfm || {}, h = Math.round(o.h * 10) / 10, nd = Object.keys(o.days).length, cst = Math.round(o.c);
      if (w.actHrs === h && w.actDays === nd && w.actTo === o.t && w.actCost === cst) return;
      w.actHrs = h; w.actCost = cst; w.actDays = nd; w.actFrom = o.f; w.actTo = o.t; ck.wfm = w;
      row[17] = JSON.stringify(ck); row[20] = new Date().toISOString(); changed = true; n++;
    }));
    if (changed) wfmWriteBook_(ss, book);
    wfmLog_('Job actual hours: ' + Object.keys(byJob).length + ' WorkflowMax jobs with timesheets, ' + n + ' schedule jobs updated');
    return n;
  } finally { lock.releaseLock(); }
}

/** Quoted hours (v9): total estimated time on the WorkflowMax job's tasks (from the accepted quote) → the schedule's
 *  "WFM Hours" field. Fills it when empty, or when it still holds what this import put there last time (ck.wfm.qHrs) —
 *  hours typed in by hand are never overwritten. Read-only on WorkflowMax. Live jobs first, least recently checked first.
 *  wfmQuotedHours()            → every linked job (run by hand / nightly; stops at the time limit and carries on next run)
 *  wfmQuotedHours(8, 20000)    → a few jobs (the 5-minute import) */
function wfmQuotedHours(maxJobs, budgetMs) {
  const t0 = Date.now(), budget = budgetMs || 240000, cache = CacheService.getScriptCache();
  const ss = SpreadsheetApp.openById(SHEET_ID); let book = wfmReadBook_(ss);
  const today = Utilities.formatDate(new Date(), WFM.TZ, 'yyyy-MM-dd'), cut = Utilities.formatDate(new Date(Date.now() - 60 * 86400000), WFM.TZ, 'yyyy-MM-dd');
  const todo = [];
  WFM.BRANCHES.forEach(b => Object.keys(book[b].byWfm).forEach(u => { const r = book[b].rows[book[b].byWfm[u]];
    if (String(r[14]) === 'Y' || String(r[9] || r[8] || '') < cut) return;
    if (cache.get('wfm_qh_' + u)) return;
    let ck = {}; try { ck = JSON.parse(r[17] || '{}'); } catch (e) {}
    const w = ck.wfm || {}, cur = Number(r[5]) || 0;
    if (cur && cur !== Number(w.qHrs)) return;                               // typed in by hand → leave it
    todo.push({u: u, live: String(r[13]) !== 'Y', at: w.qAt || ''}); }));
  todo.sort((a, b) => (b.live - a.live) || a.at.localeCompare(b.at));
  const found = {}; let looked = 0;
  for (const t of todo) {
    if ((maxJobs && looked >= maxJobs) || Date.now() - t0 > budget) break;
    let j; try { const r = wfmGet_('jobs/' + t.u + '?includes=tasks'); j = (r && (r.data || r)) || {}; } catch (e) { if (/rate-limited|429/.test(e.message)) break; continue; }
    looked++;
    const mins = (j.tasks || []).reduce((a, k) => a + (Number(k.estimatedMinutes) || 0), 0);
    found[t.u] = Math.round(mins / 60 * 10) / 10;
    try { cache.put('wfm_qh_' + t.u, '1', 6 * 3600); } catch (e) {}
  }
  if (!Object.keys(found).length) return 0;
  const lock = LockService.getScriptLock(); if (!lock.tryLock(30000)) { wfmLog_('Quoted hours: sheet busy — next run'); return 0; }
  try {
    book = wfmReadBook_(ss); let n = 0, changed = false;
    WFM.BRANCHES.forEach(b => Object.keys(found).forEach(u => { const i = book[b].byWfm[u]; if (i == null) return; const r = book[b].rows[i];
      let ck = {}; try { ck = JSON.parse(r[17] || '{}'); } catch (e) {}
      const w = ck.wfm || {}, cur = Number(r[5]) || 0, q = found[u];
      if (cur && cur !== Number(w.qHrs)) return;                             // edited by hand since we looked
      w.qAt = new Date().toISOString();
      if (q > 0 && cur !== q) { r[5] = q; w.qHrs = q; n++; r[20] = new Date().toISOString(); }
      ck.wfm = w; r[17] = JSON.stringify(ck); changed = true; }));
    if (changed) wfmWriteBook_(ss, book);
    if (n || !maxJobs) wfmLog_('Quoted hours: ' + Object.keys(found).length + ' WorkflowMax jobs checked, ' + n + ' schedule jobs filled' + (todo.length > Object.keys(found).length ? ' (' + (todo.length - Object.keys(found).length) + ' left for the next run)' : ''));
    return n;
  } finally { lock.releaseLock(); }
}

/** Adds only the 4am job-actual-hours trigger (leaves the import triggers alone). Run once. */
function wfmInstallActualsTrigger() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'wfmJobActuals').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('wfmJobActuals').timeBased().everyDays(1).atHour(4).inTimezone(WFM.TZ).create();
  ScriptApp.newTrigger('wfmWorkDays').timeBased().everyDays(1).atHour(3).inTimezone(WFM.TZ).create();
  wfmLog_('Job actual hours: nightly 4am run switched ON');
}

/** Daily job (2am): monthly actuals, then crew fill-in. */
function wfmDaily() {
  // full 200-day check against WorkflowMax every night: status changes (Completed / Open Wages / On hold / Cancelled) and
  // Final Invoices on any schedule job, even ones the 5-minute run didn't see change — same rules and safety limits
  try { CacheService.getScriptCache().remove('wfm_claims'); _wfmSinceDays = 200; const r = wfmRun_(false); _wfmSinceDays = 0;
        wfmLog_('Daily full check: ' + (r.closed || []).length + ' closed, ' + (r.added || []).length + ' added' + (r.stopped ? ' — STOPPED: ' + r.stopped.join('; ') : '')); }
  catch (e) { _wfmSinceDays = 0; wfmLog_('Daily full check: ' + e.message); }
  try { wfmMonthly(); } catch (e) {} try { wfmFillCrew(); } catch (e) {}
  try { wfmQuotedHours(0, 120000); } catch (e) { wfmLog_('Quoted hours: ' + e.message); }
  try { if (wfmProps_().getProperty('WFM_BACKFILL_NEXT') !== 'done') wfmMonthlyBackfill(); } catch (e) {}   // one piece of history a night until done
}

// ═════════════════════════════════════════════════════════════════════════════
// Trigger management
// ═════════════════════════════════════════════════════════════════════════════
function wfmInstallTrigger() {
  wfmRemoveTrigger();
  ScriptApp.newTrigger('wfmImport').timeBased().everyMinutes(5).create();
  ScriptApp.newTrigger('wfmDaily').timeBased().everyDays(1).atHour(2).inTimezone(WFM.TZ).create();
  ScriptApp.newTrigger('wfmJobActuals').timeBased().everyDays(1).atHour(4).inTimezone(WFM.TZ).create();
  ScriptApp.newTrigger('wfmWorkDays').timeBased().everyDays(1).atHour(3).inTimezone(WFM.TZ).create();
  wfmLog_('5-minute WorkflowMax import + daily monthly actuals and timesheet crew fill-in (2am) switched ON');
}
function wfmRemoveTrigger() {
  ScriptApp.getProjectTriggers().filter(t => ['wfmImport', 'wfmMonthly', 'wfmDaily', 'wfmJobActuals', 'wfmWorkDays'].indexOf(t.getHandlerFunction()) >= 0).forEach(t => ScriptApp.deleteTrigger(t));
}
/** Lists WorkflowMax job statuses, custom-field names and one recent job's fields — run once to check the names in WFM settings above. */
function wfmShowSettings() {
  try {
    const j = wfmList_(wfmGet_('jobs?includes=quotes,custom-fields&sort=updated&order=desc&pageSize=1'))[0];
    if (j) Logger.log('Sample job ' + j.jobNumber + ': fields ' + JSON.stringify(Object.keys(j)) + ' · category "' + wfmCategory_(j) + '" → branch "' + wfmBranch_(j) + '" · class "' + wfmJobClass_(j) + '" · custom ' + JSON.stringify((j.customFields || []).map(f => f.name + '=' + JSON.stringify(f.value))));
  } catch (e) { Logger.log('Sample job: ' + e.message); }
  Logger.log('Statuses: ' + JSON.stringify(wfmList_(wfmGet_('job-status')).map(s => s.name)));
  try { Logger.log('Custom fields: ' + JSON.stringify(wfmList_(wfmGet_('custom-fields')).map(f => f.name))); } catch (e) { Logger.log(e.message); }
  Logger.log('Job categories: ' + JSON.stringify(Object.values(wfmCategoryMap_())));
}

/** Read-only: shows what WorkflowMax sends for quotes, so job values can be matched to the right job. */
function wfmQuoteCheck() {
  for (const inc of ['custom-fields,quotes', 'quotes,custom-fields', 'quotes']) {
    try {
      const l = wfmList_(wfmGet_('jobs?status=standard&includes=' + inc + '&sort=updated&order=desc&pageSize=3'));
      Logger.log('list includes=' + inc + ' → ' + l.length + ' jobs; first job keys ' + JSON.stringify(Object.keys(l[0] || {})) +
        '; first job category ' + JSON.stringify(l[0] && (l[0].jobCategory || l[0].jobCategoryUUID)) +
        '; quotes ' + JSON.stringify((l[0] && l[0].quotes) || null).slice(0, 700) + '; custom fields ' + (l[0] && l[0].customFields ? l[0].customFields.length : 'none'));
    } catch (e) { Logger.log('list includes=' + inc + ' → ' + e.message); }
  }
}

/** Read-only: lists the schedule jobs the next import would mark $ Invoiced (Completed / Open Wages in WorkflowMax). */
function wfmCloseList() {
  _wfmSinceDays = 200;   // full look-back (dry run — writes nothing)
  const r = wfmRun_(true);
  Logger.log('Would mark $ Invoiced (' + (r.closed || []).length + '): ' + (r.closed || []).join(', '));
  Logger.log('Would add (' + (r.added || []).length + '): ' + (r.added || []).join(', '));
  Logger.log('Stopped: ' + JSON.stringify(r.stopped || null));
}

/** Read-only: WorkflowMax status + invoices for the given schedule job numbers (default: the Nov "not invoiced" list). */
function wfmJobCheck(nos) {
  nos = nos || ['J015666', 'J015753', 'J015738', 'J015610', 'J015741', 'J015679', 'J015739', 'J015454', 'J015452', 'J015631'];
  const statuses = wfmStatusMap_(); CacheService.getScriptCache().remove('wfm_claims'); wfmClaimsMap_();
  const F = _wfmFinals || { finals: {}, byNo: {} }, want = {}; nos.forEach(n => want[String(n).toUpperCase()] = 1);
  const since = Utilities.formatDate(new Date(Date.now() - 200 * 86400000), WFM.TZ, 'yyyy-MM-dd'), found = {};
  for (let page = 1; page <= 40; page++) {
    const l = wfmList_(wfmGet_('jobs?status=standard,completed&updatedSince=' + since + '&includes=quotes,custom-fields&sort=updated&order=asc&pageSize=100&page=' + page));
    l.forEach(j => { const n = String(j.jobNumber || '').toUpperCase(); if (want[n]) found[n] = j; }); if (l.length < 100) break;
  }
  const inv = {}; try { const sh = SpreadsheetApp.openById(SHEET_ID).getSheetByName(WFM.INVOICE_SHEET); sh.getDataRange().getValues().slice(1).forEach(r => { const n = String(r[3] || '').toUpperCase(); if (want[n]) (inv[n] = inv[n] || []).push(r[0] + ' ' + r[1] + ' $' + r[6] + ' ' + r[8]); }); } catch (e) {}
  nos.forEach(n => { n = String(n).toUpperCase(); const j = found[n];
    Logger.log(n + ' | ' + (j ? (statuses[j.jobStatusUUID] || '?') + ' | ' + (j.name || '') + ' | start ' + wfmDate_(j.startDate) + ' due ' + wfmDate_(j.dueDate) + ' | value $' + wfmJobValue_(j).value : 'not found in WorkflowMax (last 200 days)') +
      ' | invoices: ' + ((inv[n] || []).join('; ') || 'none') + ' | final: ' + (((F.finals[(j && j.uuid) || F.byNo[n]] || []).map(x => x.no).join(', ')) || 'no')); });
}

// ═════════════════════════════════════════════════════════════════
// Send dates to WorkflowMax (Admin only) — the ONE thing the schedule writes to WorkflowMax.
// Only a linked job's start date and due date. Needs the push key: Script Property WFM_PUSH_KEY must match the key
// entered on the Admin's device (Admin → Setup). Reads the full job, changes only the two dates, sends it back,
// re-reads it and checks nothing else changed — if anything else did, the original job is put straight back.
// Every attempt is logged in the WFM_Pushes sheet. Called from doPost (which already holds the script lock).
// ═════════════════════════════════════════════════════════════════
function wfmPut_(path, body) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = UrlFetchApp.fetch(WFM.API + path, { method: 'put', muteHttpExceptions: true, contentType: 'application/json', payload: JSON.stringify(body),
      headers: { Authorization: 'Bearer ' + wfmToken_(), 'account-id': wfmAccountId_(), Accept: 'application/json' } });
    const code = res.getResponseCode();
    if (code === 401 && attempt === 0) { wfmTokSet_('WFM_TOKEN_EXPIRES', '0'); continue; }
    if (code < 200 || code >= 300) throw new Error('PUT ' + path + ' → ' + code + ' ' + res.getContentText().slice(0, 300));
    return res.getContentText();
  }
  throw new Error('PUT ' + path + ' not authorised');
}
function wfmPushDates_(data) {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const log = (r) => { try { const sh = ss.getSheetByName('WFM_Pushes') || ss.insertSheet('WFM_Pushes');
      if (sh.getLastRow() === 0) sh.appendRow(['When', 'Who', 'Job', 'WorkflowMax start', 'WorkflowMax due', 'New start', 'New due', 'Result']);
      sh.appendRow([new Date(), String(data.who || '').slice(0, 60), String(data.jobno || ''), r.oldS || '', r.oldD || '', data.start || '', data.finish || '', r.msg]); } catch (e) {} };
  const key = wfmProps_().getProperty('WFM_PUSH_KEY');
  if (!key) return { ok: false, error: 'Sending dates to WorkflowMax is switched off (no WFM_PUSH_KEY in Script Properties).' };
  if (String(data.key || '') !== key) { log({ msg: 'REFUSED — wrong push key' }); return { ok: false, error: 'Push key not accepted — check Admin → Setup on this device.' }; }
  const uuid = String(data.uuid || ''), st = String(data.start || ''), fi = String(data.finish || '');
  if (!/^[0-9a-f-]{36}$/i.test(uuid) || !/^\d{4}-\d{2}-\d{2}$/.test(st) || !/^\d{4}-\d{2}-\d{2}$/.test(fi) || fi < st) return { ok: false, error: 'Bad job or dates.' };
  // must be a job on the schedule linked to this WorkflowMax job
  const book = wfmReadBook_(ss); let hit = null;
  WFM.BRANCHES.forEach(b => { if (book[b].byWfm[uuid] !== undefined) hit = { b: b, idx: book[b].byWfm[uuid] }; });
  if (!hit) return { ok: false, error: 'This job is not linked to WorkflowMax on the schedule.' };
  const before = wfmGet_('jobs/' + uuid), job = before.data || before;
  const oldS = String(job.startDate || ''), oldD = String(job.dueDate || '');
  const fmt = (old, d) => /T/.test(old) ? d + old.slice(10) : d;          // keep WorkflowMax's own date format
  if (oldS.slice(0, 10) === st && oldD.slice(0, 10) === fi) { log({ oldS, oldD, msg: 'no change needed' }); return { ok: true, unchanged: true }; }
  const body = JSON.parse(JSON.stringify(job)); body.startDate = fmt(oldS, st); body.dueDate = fmt(oldD, fi);
  try { wfmPut_('jobs/' + uuid, body); }
  catch (e) { log({ oldS, oldD, msg: 'FAILED — ' + e.message.slice(0, 200) }); return { ok: false, error: 'WorkflowMax refused the change: ' + e.message.slice(0, 200) }; }
  // check: only the dates changed
  const after = (r => r.data || r)(wfmGet_('jobs/' + uuid));
  const keys = ['name', 'description', 'clientUUID', 'jobStatusUUID', 'jobCategoryUUID', 'jobManagerUUID', 'clientOrderNumber', 'priority'];
  const changed = keys.filter(k => JSON.stringify(job[k]) !== JSON.stringify(after[k]));
  if (changed.length) {
    try { wfmPut_('jobs/' + uuid, job); } catch (e) {}
    log({ oldS, oldD, msg: 'UNDONE — WorkflowMax also changed ' + changed.join(', ') + '; original put back' });
    wfmAlert_('Schedule → WorkflowMax date push undone', 'Job ' + (data.jobno || uuid) + ': WorkflowMax also changed ' + changed.join(', ') + '. The original job was put back.');
    return { ok: false, error: 'WorkflowMax changed more than the dates (' + changed.join(', ') + '), so the original job was put back. Nothing changed.' };
  }
  if (String(after.startDate || '').slice(0, 10) !== st || String(after.dueDate || '').slice(0, 10) !== fi) {
    log({ oldS, oldD, msg: 'FAILED — dates did not take (' + after.startDate + ' / ' + after.dueDate + ')' });
    return { ok: false, error: 'WorkflowMax did not take the new dates.' };
  }
  // schedule side: WorkflowMax now matches — clear any "dates differ" flag
  const row = book[hit.b].rows[hit.idx]; let ck = {}; try { ck = JSON.parse(row[17] || '{}'); } catch (e) {}
  const w = ck.wfm || {}; w.start = st; w.finish = fi; w.wfmStart = st; w.wfmFinish = fi; if (w.flag === 'wfmdiff') delete w.flag; w.pushedAt = new Date().toISOString(); ck.wfm = w;
  row[17] = JSON.stringify(ck); row[20] = new Date().toISOString(); wfmWriteBook_(ss, book);
  log({ oldS, oldD, msg: 'OK' });
  wfmLog_('Dates sent to WorkflowMax: ' + (data.jobno || uuid) + ' ' + oldS.slice(0, 10) + '–' + oldD.slice(0, 10) + ' → ' + st + '–' + fi + ' (' + (data.who || '') + ')');
  return { ok: true, start: st, finish: fi, oldStart: oldS.slice(0, 10), oldDue: oldD.slice(0, 10) };
}

/** Read-only: shows which fields WorkflowMax staff records carry (looking for a cost rate per person). */
function wfmStaffProbe() {
  const l = wfmList_(wfmGet_('staff?pageSize=200'));
  Logger.log(l.length + ' staff. Fields: ' + JSON.stringify(Object.keys(l[0] || {})));
  l.slice(0, 3).forEach(x => { const o = {}; Object.keys(x).forEach(k => { if (!/email|phone|mobile|address/i.test(k)) o[k] = x[k]; }); Logger.log(JSON.stringify(o).slice(0, 1500)); });
  try { const one = wfmGet_('staff/' + l[0].uuid); Logger.log('One record: ' + JSON.stringify(Object.keys(one.data || one))); const d = one.data || one; ['costRate','rates','rate','cost','chargeRate','billableRate','defaultRates'].forEach(k => { if (d[k] !== undefined) Logger.log(k + ' = ' + JSON.stringify(d[k]).slice(0, 300)); }); } catch (e) { Logger.log('Single staff: ' + e.message); }
  try { const ts = wfmList_(wfmGet_('timesheets?dateFrom=' + Utilities.formatDate(new Date(Date.now() - 3 * 864e5), WFM.TZ, 'yyyy-MM-dd') + '&pageSize=1')); Logger.log('Timesheet fields: ' + JSON.stringify(ts[0] || {}).slice(0, 1200)); } catch (e) { Logger.log('Timesheet: ' + e.message); }
}

/** Read-only: explains what the import does with these WorkflowMax job numbers (edit the list, then Run). */
function wfmExplain(nos) {
  nos = nos || ['J015811'];
  const statuses = wfmStatusMap_(), want = {}; nos.forEach(n => want[String(n).toUpperCase()] = 1);
  const since = Utilities.formatDate(new Date(Date.now() - 200 * 86400000), WFM.TZ, 'yyyy-MM-dd'), found = {};
  for (let page = 1; page <= 40; page++) {
    const l = wfmList_(wfmGet_('jobs?status=standard,completed&updatedSince=' + since + '&includes=quotes,custom-fields&sort=updated&order=asc&pageSize=100&page=' + page));
    l.forEach(j => { const n = String(j.jobNumber || '').toUpperCase(); if (want[n]) found[n] = j; }); if (l.length < 100) break;
  }
  const book = wfmReadBook_(SpreadsheetApp.openById(SHEET_ID));
  nos.forEach(n => { n = String(n).toUpperCase(); const j = found[n];
    if (!j) { Logger.log(n + ': not in WorkflowMax jobs updated in the last 200 days'); return; }
    const st = statuses[j.jobStatusUUID] || '?', f = wfmFind_(book, j.uuid, n, wfmCF_(j, WFM.CF_ADDRESS) || j.name || '', wfmBranch_(j));
    Logger.log(n + ' | status ' + st + ' | completed ' + wfmDate_(j.completedDate) + ' | start ' + wfmDate_(j.startDate) + ' due ' + wfmDate_(j.dueDate) +
      ' | category "' + wfmCategory_(j) + '" → branch ' + (wfmBranch_(j) || 'NONE') + ' | internal ' + wfmInternalJob_(j) + ' | class ' + (wfmJobClass_(j) || 'none') +
      ' | on schedule: ' + (f ? f.branch + ' row ' + f.idx + ' (matched by ' + f.how + ': ' + book[f.branch].rows[f.idx][1] + ' ' + book[f.branch].rows[f.idx][3] + ', deleted=' + book[f.branch].rows[f.idx][14] + ', done=' + book[f.branch].rows[f.idx][13] + ')' : 'no'));
  });
}

/** Writes the full 200-day check (same rules as the 5-minute import, incl. the safety limits). Run wfmCloseList first. */
function wfmFullRun() { _wfmSinceDays = 200; const r = wfmRun_(false); Logger.log(JSON.stringify({ closed: r.closed, added: r.added, stopped: r.stopped || null, paused: r.paused || null })); }

/** Run once by hand: asks Google for the Google Drive permission the daily schedule backup needs
 *  (it was left unticked when the script was first approved). Tick "Google Drive" and click Allow. */
function wfmAllowDrive() {
  ScriptApp.requireScopes(ScriptApp.AuthMode.FULL, ['https://www.googleapis.com/auth/drive']);
  Logger.log('Drive permission OK — backups can run. Folder: ' + (DriveApp.getFoldersByName(WFM.BACKUP_FOLDER).hasNext() ? WFM.BACKUP_FOLDER + ' (exists)' : WFM.BACKUP_FOLDER + ' (created on the first backup)'));
}

// ═════════════════════════════════════════════════════════════════════════════
// WEEKLY NEEDS EMAIL (v9) — Fridays 1pm, one email per branch for NEXT week (Mon–Fri).
// Read-only: reads the schedule sheets, changes nothing.
//   1. Crew: people needed vs people available each day (roster − leave/training ± secondments) → short / spare.
//   2. Jobs next week that need something: crew short, no crew number, no value, no job manager,
//      not linked to WorkflowMax, a named person on leave that day, a person booked on two jobs.
//   3. Schedule check (next 6 weeks): jobs whose days × crew don't fit the value —
//      estimated labour over NEEDS.HI % of value (too many days / crew, e.g. 5 days for $1,500),
//      under NEEDS.LO % on jobs over $5k (looks short), or dated much longer / shorter than its Duration.
//      Estimated labour = active days × crew × 8 h × average WorkflowMax pay rate × (1 + 22% on-costs).
// Who gets it: the branch's Managers (Setup → Job lists → Managers, matched to Manager / supervisor emails)
//   + Script Property NEEDS_EMAILS (every branch — e.g. GM) + NEEDS_EMAILS_AUCKLAND / _WELLINGTON / _CHRISTCHURCH.
//   If NEEDS_EMAILS is not set, ALERT_EMAILS is used.
// Setup (once): run installNeedsWeekly.  needsWeeklyDry = log only.  needsWeeklyTest = all 3 branches to NEEDS_EMAILS only.
// ═════════════════════════════════════════════════════════════════════════════
const NEEDS = { HI: 60, LO: 15, LO_MIN_VALUE: 5000, HPD: 8, ONCOST: 22, AHEAD_DAYS: 42, BRANCHES: ['Auckland', 'Wellington', 'Christchurch'] };
const NEEDS_HOL = {'2026-01-01':1,'2026-01-02':1,'2026-02-06':1,'2026-04-03':1,'2026-04-06':1,'2026-04-25':1,'2026-04-27':1,'2026-06-01':1,'2026-07-10':1,'2026-10-26':1,'2026-12-25':1,'2026-12-26':1,'2026-12-28':1,
  '2027-01-01':1,'2027-01-02':1,'2027-01-04':1,'2027-02-06':1,'2027-02-08':1,'2027-03-26':1,'2027-03-29':1,'2027-04-25':1,'2027-04-26':1,'2027-06-07':1,'2027-06-25':1,'2027-10-25':1,'2027-12-25':1,'2027-12-26':1,'2027-12-27':1,'2027-12-28':1};
const NEEDS_HOL_REG = { Auckland: {'2026-01-26':1,'2027-02-01':1}, Wellington: {'2026-01-19':1,'2027-01-25':1}, Christchurch: {'2026-11-13':1,'2027-11-12':1} };

function installNeedsWeekly() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'needsWeekly').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('needsWeekly').timeBased().onWeekDay(ScriptApp.WeekDay.FRIDAY).atHour(13).inTimezone('Pacific/Auckland').create();
  Logger.log('Weekly needs email set: Fridays about 1pm (covers the following Mon–Fri)');
}
function needsWeekly() { return needsRun_('send'); }
function needsWeeklyTest() { const r = needsRun_('test'); Logger.log(JSON.stringify(r.summary, null, 2)); return r.summary; }
function needsWeeklyDry() { const r = needsRun_('dry'); Logger.log(JSON.stringify(r.summary, null, 2)); return r.summary; }

function needsDs_(dt) { return Utilities.formatDate(dt, 'UTC', 'yyyy-MM-dd'); }
function needsD_(s) { return new Date(s + 'T00:00:00Z'); }
function needsAdd_(s, n) { return needsDs_(new Date(needsD_(s).getTime() + n * 86400000)); }
function needsDow_(s) { return needsD_(s).getUTCDay(); }   // 0 Sun … 6 Sat
function needsHol_(s, br) { return !!(NEEDS_HOL[s] || (NEEDS_HOL_REG[br] || {})[s]); }
function needsNice_(s) { return Utilities.formatDate(new Date(s + 'T12:00:00Z'), 'UTC', 'EEE d MMM'); }
function needsMoney_(v) { return '$' + Math.round(Number(v) || 0).toLocaleString('en-NZ'); }
function needsEsc_(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function needsNm_(s) { return String(s || '').trim().toLowerCase().replace(/\s+/g, ' '); }

/** Same rules as the app (jobActiveOnDay): day overrides, holidays, weekends, split / alternate-day patterns. */
function needsActive_(j, d) {
  if (d < j.start || d > j.finish) return false;
  const o = j.ov[d];
  if (o !== undefined) return o !== '__OFF__';
  if (needsHol_(d, j.branch)) return false;
  const w = needsDow_(d), end = d === j.start || d === j.finish;
  if (w === 6 && !j.sat && !end) return false;
  if (w === 0 && !j.sun && !end) return false;
  const sp = j.sp || {type: 'full'};
  if (sp.type === 'split') return (sp.ranges || []).some(r => r.start && r.end && d >= r.start && d <= r.end);
  if (sp.type === 'alt') {
    let i = 0; for (let c = j.start; c < d; c = needsAdd_(c, 1)) { const k = needsDow_(c); if (k && k < 6 && !needsHol_(c, j.branch)) i++; }
    return i % 2 === 0;
  }
  return true;
}
function needsCrew_(j, d) {
  const o = j.ov[d];
  const raw = (o !== undefined && o !== '__OFF__' && String(o).trim() !== '') ? o : j.resource;
  const seen = {}; return String(raw || '').split(',').map(x => x.trim()).filter(x => x && !seen[needsNm_(x)] && (seen[needsNm_(x)] = 1));
}

/** Average WorkflowMax pay rate (base, before on-costs). Script Property NEEDS_RATE overrides (an hourly cost incl. on-costs). */
function needsRate_() {
  const p = Number(wfmProps_().getProperty('NEEDS_RATE'));
  if (p > 0) return {rate: p, basis: '$' + p + '/h (NEEDS_RATE)'};
  try {
    const r = wfmStaffRates_(), v = Object.keys(r).map(k => r[k]).filter(x => x > 10 && x < 200);
    if (v.length) { const avg = v.reduce((a, b) => a + b, 0) / v.length, rate = avg * (1 + NEEDS.ONCOST / 100);
      return {rate: rate, basis: 'average WorkflowMax pay rate $' + avg.toFixed(2) + '/h + ' + NEEDS.ONCOST + '% on-costs = $' + rate.toFixed(2) + '/h'}; }
  } catch (e) { console.log('Pay rates not read: ' + e.message); }
  return {rate: 50, basis: '$50/h (WorkflowMax pay rates not available)'};
}

function needsRun_(mode) {
  const tz = 'Pacific/Auckland', ss = SpreadsheetApp.openById(SHEET_ID);
  const today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  let mon = today; while (needsDow_(mon) !== 1) mon = needsAdd_(mon, 1);   // next Monday (today if Monday)
  const week = [0, 1, 2, 3, 4].map(i => needsAdd_(mon, i)), week2 = [7, 8, 9, 10, 11].map(i => needsAdd_(mon, i));
  const horizon = needsAdd_(today, NEEDS.AHEAD_DAYS);
  const fmt = v => v instanceof Date ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : String(v || '').slice(0, 10);
  const R = needsRate_(), costOf = (crewDays) => crewDays * NEEDS.HPD * R.rate;

  // roster, absences, secondments, managers
  const roster = {}; NEEDS.BRANCHES.forEach(b => roster[b] = []);
  const st = ss.getSheetByName('Staff');
  if (st) st.getDataRange().getValues().slice(1).forEach(r => { const b = String(r[0] || '').trim(), n = String(r[1] || '').trim();
    if (roster[b] && n && String(r[2] || '').toLowerCase() !== 'removed' && !roster[b].some(x => needsNm_(x) === needsNm_(n))) roster[b].push(n); });
  const away = {}, special = {}, mgrEmail = {}; NEEDS.BRANCHES.forEach(b => special[b] = {});
  const ab = ss.getSheetByName('Absences');
  if (ab) ab.getDataRange().getValues().slice(1).forEach(r => {
    const b = String(r[0] || '').trim(), t = String(r[1] || '').trim(), d = absDate_(r[2]); let v = []; try { v = JSON.parse(r[3] || '[]'); } catch (e) {}
    if (d === '__mgrEmails') { (v || []).forEach(m => { if (m && m.name && m.email) mgrEmail[needsNm_(m.name)] = String(m.email).trim(); }); return; }
    if (!special[b]) return;
    if (String(d).indexOf('__') === 0) { special[b][d] = v; return; }
    if ((t === 'leave' || t === 'training') && Array.isArray(v)) v.forEach(n => { if (typeof n === 'string' && n.trim()) away[d + '|' + needsNm_(n)] = t; });
  });
  const sick = {}; NEEDS.BRANCHES.forEach(b => (special[b].__sick || []).forEach(x => sick[needsNm_(x)] = 1));
  const awayOf = (n, d) => { const t = away[d + '|' + needsNm_(n)]; return t ? (t === 'leave' && sick[needsNm_(d + '|' + n)] ? 'sick' : t) : ''; };
  const secs = []; NEEDS.BRANCHES.forEach(b => (special[b].__secondments || []).forEach(x => { if (x && x.name) secs.push({name: x.name, start: x.start, end: x.end, to: b}); }));
  const secOn = (n, d) => secs.find(x => needsNm_(x.name) === needsNm_(n) && d >= x.start && d <= x.end) || null;
  const rosterOn = (b, d) => { const own = roster[b].filter(n => { const x = secOn(n, d); return !x || x.to === b; });
    return own.concat(secs.filter(x => x.to === b && d >= x.start && d <= x.end && !own.some(o => needsNm_(o) === needsNm_(x.name))).map(x => x.name)); };

  // jobs
  const jobs = {}; NEEDS.BRANCHES.forEach(b => {
    jobs[b] = []; const sh = ss.getSheetByName(b); if (!sh) return;
    sh.getDataRange().getValues().slice(1).forEach(r => {
      if (!r[1] || r[13] === 'Y' || r[14] === 'Y') return;
      let ck = {}, sp = {type: 'full'}, ov = {}; try { ck = JSON.parse(r[17] || '{}'); } catch (e) {} try { sp = JSON.parse(r[18] || '{"type":"full"}'); } catch (e) {} try { ov = JSON.parse(r[19] || '{}'); } catch (e) {}
      if (ck.closeout === 'finished' || ck.closeout === 'invoiced') return;
      const j = {branch: b, no: String(r[1] || ''), cls: String(r[2] || ''), site: String(r[3] || ''), val: Number(r[4]) || 0, staff: Number(r[6]) || 0, dur: Number(r[7]) || 0,
        start: fmt(r[8]), finish: fmt(r[9]) || fmt(r[8]), resource: String(r[10] || ''), sat: r[11] === 'Y', sun: r[12] === 'Y', client: String(r[16] || ''),
        ck: ck, sp: sp, ov: ov || {}, hold: ck.closeout === 'hold', mgr: String(ck.manager || '').trim(), linked: !!((ck.wfm || {}).uuid) || String(r[0]).indexOf('wfm-') === 0};
      jobs[b].push(j);
    });
  });

  // two WorkflowMax jobs at one address often share one crew → a job with nobody named is covered by a same-address job with crew
  const addr = j => String(j.site || '').toLowerCase().split(/\s+-\s+|,/)[0].replace(/[^a-z0-9]/g, '');
  const coverOf = (j, d) => { const a = addr(j), dup = (j.ck.wfm || {}).dupOf || '';
    return jobs[j.branch].find(o => o !== j && !o.hold && o.start && ((a && addr(o) === a) || (dup && o.no === dup)) && needsActive_(o, d) && needsCrew_(o, d).length) || null; };
  const out = {}, summary = {rate: R.basis, week: week[0] + ' to ' + week[4], branches: {}};
  NEEDS.BRANCHES.forEach(b => {
    const live = jobs[b].filter(j => !j.hold && j.start);
    // 1. crew by day
    const crewWeek = days => days.map(d => {
      if (needsHol_(d, b)) return {d: d, hol: true};
      const ppl = rosterOn(b, d), avail = ppl.filter(n => !awayOf(n, d)), off = ppl.length - avail.length;
      let need = 0; const named = {}, onJobs = {};
      live.forEach(j => { if (!needsActive_(j, d)) return; const c = needsCrew_(j, d); need += c.length || (coverOf(j, d) ? 0 : j.staff);
        c.forEach(n => { const k = needsNm_(n); named[k] = 1; (onJobs[k] = onJobs[k] || []).push(j.no); }); });
      const free = avail.filter(n => !named[needsNm_(n)]);
      return {d: d, need: need, avail: avail.length, off: off, gap: need - avail.length, free: free, dbl: Object.keys(onJobs).filter(k => onJobs[k].length > 1).map(k => ({k: k, jobs: onJobs[k]}))};
    });
    const w1 = crewWeek(week), w2 = crewWeek(week2);
    const tot = w => w.filter(x => !x.hol).reduce((a, x) => ({need: a.need + x.need, avail: a.avail + x.avail}), {need: 0, avail: 0});

    // 2. jobs next week needing something
    const nextWk = live.filter(j => week.some(d => needsActive_(j, d)));
    const issues = [];
    nextWk.forEach(j => {
      const act = week.filter(d => needsActive_(j, d)), it = [];
      const none = act.filter(d => !needsCrew_(j, d).length && !coverOf(j, d));   // not resourced = nobody named that day
      if (none.length) it.push('no crew named — ' + none.map(d => needsNice_(d).slice(0, 3)).join(', '));
      const onLeave = []; act.forEach(d => needsCrew_(j, d).forEach(n => { const a = awayOf(n, d); if (a) onLeave.push(n + ' (' + a + ' ' + needsNice_(d).slice(0, 3) + ')'); }));
      if (onLeave.length) it.push('named but away: ' + onLeave.slice(0, 4).join(', ') + (onLeave.length > 4 ? '…' : ''));
      if (!j.staff && none.length) it.push('no crew number set');
      if (!j.val) it.push('no value');
      if (!j.mgr) it.push('no job manager');
      if (!j.linked) it.push('not linked to WorkflowMax');
      if (it.length) issues.push({j: j, first: act[0], items: it});
    });
    issues.sort((x, y) => x.first.localeCompare(y.first));
    const dbl = {}; w1.forEach(x => (x.dbl || []).forEach(z => { (dbl[z.k] = dbl[z.k] || {name: z.k, days: []}).days.push(needsNice_(x.d).slice(0, 3) + ' ' + z.jobs.join(' + ')); }));

    // 3. schedule check: value vs days
    const checks = [];
    live.filter(j => j.finish >= today && j.start <= horizon).forEach(j => {
      const act = []; for (let d = j.start, n = 0; d <= j.finish && n < 400; d = needsAdd_(d, 1), n++) if (needsActive_(j, d)) act.push(d);
      if (!act.length) return;
      const crewDays = act.reduce((a, d) => a + (needsCrew_(j, d).length || j.staff), 0);
      const cost = costOf(crewDays), pct = j.val ? cost / j.val * 100 : null, why = [];
      if (pct != null && pct > NEEDS.HI && crewDays >= 2) why.push('too many days / crew for the value');
      if (pct != null && pct < NEEDS.LO && j.val >= NEEDS.LO_MIN_VALUE && crewDays > 0) why.push('looks short of days / crew for the value');
      if (j.dur && act.length >= j.dur * 2 && act.length - j.dur >= 2) why.push('dated ' + act.length + ' days, Duration says ' + j.dur);
      if (j.dur && act.length * 2 <= j.dur && j.dur - act.length >= 2) why.push('dated ' + act.length + ' day' + (act.length > 1 ? 's' : '') + ', Duration says ' + j.dur);
      if (why.length) checks.push({j: j, days: act.length, crew: Math.round(crewDays / act.length * 10) / 10, crewDays: crewDays, cost: cost, pct: pct, why: why});
    });
    checks.sort((x, y) => (y.pct || 0) - (x.pct || 0));

    const t1 = tot(w1), t2 = tot(w2);
    summary.branches[b] = {jobsNextWeek: nextWk.length, valueNextWeek: Math.round(nextWk.reduce((a, j) => a + j.val, 0)),
      crewDaysNeeded: t1.need, crewDaysAvailable: t1.avail, shortDays: w1.filter(x => !x.hol && x.gap > 0).map(x => x.d + ' short ' + x.gap),
      jobsNeedingAttention: issues.map(x => x.j.no + ': ' + x.items.join('; ')), doubleBooked: Object.keys(dbl).map(k => dbl[k].name + ' ' + dbl[k].days.join(', ')),
      scheduleCheck: checks.map(c => c.j.no + ' ' + needsMoney_(c.j.val) + ' ' + c.days + 'd × ' + c.crew + ' = ' + (c.pct == null ? '—' : Math.round(c.pct) + '%') + ' · ' + c.why.join('; '))};
    out[b] = {w1: w1, w2: w2, t1: t1, t2: t2, nextWk: nextWk, issues: issues, dbl: dbl, checks: checks};
  });
  if (mode === 'dry') return {summary: summary};

  // ── email
  const props = wfmProps_();
  const all = String(props.getProperty('NEEDS_EMAILS') || props.getProperty('ALERT_EMAILS') || '').split(/[,;]/).map(x => x.trim()).filter(String);
  const F = 'font-family:Arial,Helvetica,sans-serif', td = 'padding:4px 8px;border-bottom:1px solid #e6e6e6;' + F + ';font-size:13px;vertical-align:top';
  const th = td + ';background:#2B2D2F;color:#fff;font-weight:bold;text-align:left';
  const sent = [];
  NEEDS.BRANCHES.forEach(b => {
    const o = out[b];
    const mgrs = (special[b].__managers || []).map(n => ({name: String(n), email: mgrEmail[needsNm_(n)]})).filter(m => m.email);
    let to = mgrs.map(m => m.email).concat(all, String(props.getProperty('NEEDS_EMAILS_' + b.toUpperCase()) || '').split(/[,;]/));
    if (mode === 'test') to = all.length ? all : [props.getProperty('M365_FROM')];
    to = to.map(x => String(x || '').trim()).filter((x, i, a) => x && a.indexOf(x) === i);
    if (!to.length) { summary.branches[b].sentTo = 'nobody (no managers with emails and no NEEDS_EMAILS)'; return; }
    const dayRow = x => x.hol ? '<td style="' + td + ';color:#999;text-align:center" colspan="1">holiday</td>' :
      '<td style="' + td + ';text-align:center;' + (x.gap > 0 ? 'background:#FDE2E4;color:#B00020;font-weight:bold' : x.gap < -1 ? 'background:#EEF6D6' : '') + '">' +
      x.need + ' / ' + x.avail + '<br><span style="font-size:11px">' + (x.gap > 0 ? x.gap + ' short' : x.gap < 0 ? (-x.gap) + ' spare' : 'even') + '</span></td>';
    const v1 = o.nextWk.reduce((a, j) => a + j.val, 0), vw = o.nextWk.reduce((a, j) => { let all = 0, n = 0;
      for (let d = j.start, k = 0; d <= j.finish && k < 400; d = needsAdd_(d, 1), k++) if (needsActive_(j, d)) { all++; if (week.indexOf(d) >= 0) n++; }
      return a + (all ? j.val * n / all : 0); }, 0);
    let h = '<div style="' + F + ';max-width:900px">' +
      '<p style="' + F + '">Hi ' + (mgrs.map(m => m.name.split(' ')[0]).join(' / ') || 'team') + ',</p>' +
      '<p style="' + F + '">Here is what <b>' + b + '</b> needs for the week of <b>' + needsNice_(week[0]) + '</b>, from the Operations Schedule. Please sort the red items before Monday.</p>' +
      '<p style="' + F + ';font-size:15px"><b>' + o.nextWk.length + '</b> jobs on next week · <b>' + needsMoney_(vw) + '</b> work value this week (' + needsMoney_(v1) + ' full value of these jobs) · <b>' + o.t1.need + '</b> crew-days needed vs <b>' + o.t1.avail + '</b> available' +
      (o.t1.need > o.t1.avail ? ' · <span style="color:#B00020"><b>' + (o.t1.need - o.t1.avail) + ' crew-days short</b> — labour hire or borrow from another branch</span>' : '') + '</p>' +
      '<h3 style="' + F + ';margin:16px 0 6px">1. Crew needed / available</h3>' +
      '<table style="border-collapse:collapse"><tr><th style="' + th + '"></th>' + week.map(d => '<th style="' + th + ';text-align:center">' + needsNice_(d) + '</th>').join('') + '<th style="' + th + ';text-align:center">Week</th></tr>' +
      '<tr><td style="' + td + '"><b>Next week</b></td>' + o.w1.map(dayRow).join('') + '<td style="' + td + ';text-align:center"><b>' + o.t1.need + ' / ' + o.t1.avail + '</b></td></tr>' +
      '<tr><td style="' + td + ';color:#666">Week after</td>' + o.w2.map(dayRow).join('') + '<td style="' + td + ';text-align:center;color:#666">' + o.t2.need + ' / ' + o.t2.avail + '</td></tr></table>' +
      '<p style="' + F + ';font-size:12px;color:#666;margin:4px 0">Needed = the people named on each job on the days it runs (its crew number where nobody is named yet). Available = ' + b + ' roster on the day, less leave, sick and training, plus anyone seconded in.' +
      (o.w1.some(x => !x.hol && x.free.length) ? ' Not on a job yet: ' + o.w1.filter(x => !x.hol && x.free.length).map(x => needsNice_(x.d).slice(0, 3) + ' ' + x.free.map(n => n.split(' ')[0]).join(', ')).join(' · ') : '') + '</p>';
    h += '<h3 style="' + F + ';margin:18px 0 6px">2. Jobs next week that need something (' + o.issues.length + ')</h3>' + (o.issues.length ?
      '<table style="border-collapse:collapse"><tr><th style="' + th + '">Job</th><th style="' + th + '">Starts / on</th><th style="' + th + '">Manager</th><th style="' + th + '">Needs</th></tr>' +
      o.issues.map(x => '<tr><td style="' + td + '"><b>' + needsEsc_(x.j.no) + '</b> ' + needsEsc_(x.j.site) + '</td><td style="' + td + ';white-space:nowrap">' + needsNice_(x.first) + '</td><td style="' + td + '">' + needsEsc_(x.j.mgr || '—') +
        '</td><td style="' + td + '">' + x.items.map(s => '<span style="' + (/no crew|short|away/.test(s) ? 'color:#B00020' : '') + '">' + needsEsc_(s) + '</span>').join('<br>') + '</td></tr>').join('') + '</table>'
      : '<p style="' + F + ';color:#4A7A00">Nothing missing ✓</p>') +
      (Object.keys(o.dbl).length ? '<p style="' + F + ';font-size:13px;color:#B00020"><b>Booked on two jobs the same day:</b> ' + Object.keys(o.dbl).map(k => needsEsc_(o.dbl[k].name.replace(/\b\w/g, c => c.toUpperCase())) + ' — ' + needsEsc_(o.dbl[k].days.join(', '))).join(' · ') + '</p>' : '');
    h += '<h3 style="' + F + ';margin:18px 0 6px">3. Schedule check — days and crew vs value (next 6 weeks) (' + o.checks.length + ')</h3>' + (o.checks.length ?
      '<table style="border-collapse:collapse"><tr><th style="' + th + '">Job</th><th style="' + th + '">Dates</th><th style="' + th + ';text-align:right">Value</th><th style="' + th + ';text-align:center">Days × crew</th><th style="' + th + ';text-align:right">Est. labour</th><th style="' + th + ';text-align:center">Labour %</th><th style="' + th + '">Check</th></tr>' +
      o.checks.map(c => '<tr><td style="' + td + '"><b>' + needsEsc_(c.j.no) + '</b> ' + needsEsc_(c.j.site) + (c.j.cls ? ' <span style="color:#888">(' + needsEsc_(c.j.cls) + ')</span>' : '') + '</td><td style="' + td + ';white-space:nowrap">' + needsNice_(c.j.start) + (c.j.finish !== c.j.start ? ' – ' + needsNice_(c.j.finish) : '') +
        '</td><td style="' + td + ';text-align:right">' + needsMoney_(c.j.val) + '</td><td style="' + td + ';text-align:center">' + c.days + ' × ' + c.crew + '</td><td style="' + td + ';text-align:right">' + needsMoney_(c.cost) +
        '</td><td style="' + td + ';text-align:center;font-weight:bold;color:' + (c.pct > NEEDS.HI ? '#B00020' : c.pct != null && c.pct < NEEDS.LO ? '#B26A00' : '#333') + '">' + (c.pct == null ? '—' : Math.round(c.pct) + '%') + '</td><td style="' + td + '">' + needsEsc_(c.why.join('; ')) + '</td></tr>').join('') + '</table>' +
      '<p style="' + F + ';font-size:12px;color:#666;margin:4px 0">Target labour is 30–35% of value. Estimated labour = days × crew × ' + NEEDS.HPD + ' h × ' + needsEsc_(R.basis) + '. Red = over ' + NEEDS.HI + '% (check the dates, the crew number, or the value). Amber = under ' + NEEDS.LO + '% on jobs over ' + needsMoney_(NEEDS.LO_MIN_VALUE) + ' (check it isn\'t short of time). If a job is right as it is (e.g. a long programme with a small crew on site), leave it.</p>'
      : '<p style="' + F + ';color:#4A7A00">All scheduled jobs look in line with their value ✓</p>') +
      '<p style="' + F + ';font-size:12px;color:#777;margin-top:18px">Sent on Fridays by the TechClean Operations Schedule. Fix things in the schedule (Board / Resources) — nothing here changes WorkflowMax.</p></div>';
    const subj = (mode === 'test' ? '[TEST] ' : '') + b + ' — needs for week of ' + needsNice_(week[0]) + ': ' + o.t1.need + '/' + o.t1.avail + ' crew-days, ' + o.issues.length + ' job' + (o.issues.length === 1 ? '' : 's') + ' to sort, ' + o.checks.length + ' to check';
    const ok = m365Send_({to: to.join(','), subject: subj, htmlBody: h});
    summary.branches[b].sentTo = (ok ? '' : 'NOT SENT → ') + to.join(', ');
    sent.push(b);
  });
  return {summary: summary, sent: sent};
}

// ═════ Leave restore (4 Dec 2026 wipe) — merges the Absences tab of a backup into the live one.
// Every backup row comes back; rows entered since are kept (same day → names combined; settings keys → live copy wins).
function restoreLeaveFromBackup() { return absRestore_('1ZKduXzFrL2nGI2fP6x94wRmWr1OmU-rClleMl274Vx4'); }   // Schedule backup 2026-12-04 0254
function absRestore_(backupId) {
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const live = SpreadsheetApp.openById(SHEET_ID).getSheetByName('Absences'), bak = SpreadsheetApp.openById(backupId).getSheetByName('Absences');
    const rows = {}, add = (r, src) => { const d = absDate_(r[2]), k = String(r[0]) + '|' + String(r[1]) + '|' + d; if (!r[0] || !r[1] || !d) return;
      let v = []; try { v = JSON.parse(r[3] || '[]'); } catch (e) { return; }
      if (!rows[k]) { rows[k] = [r[0], r[1], d, v, r[4], src]; return; }
      if (d.indexOf('__') === 0) { if (src === 'live') rows[k] = [r[0], r[1], d, v, r[4], src]; return; }
      const cur = rows[k][3]; if (Array.isArray(cur) && Array.isArray(v)) v.forEach(n => { if (cur.indexOf(n) < 0) cur.push(n); }); };
    bak.getDataRange().getValues().slice(1).forEach(r => add(r, 'backup'));
    const before = live.getLastRow() - 1;
    live.getDataRange().getValues().slice(1).forEach(r => add(r, 'live'));
    const out = Object.keys(rows).map(k => { const x = rows[k]; return [x[0], x[1], x[2], JSON.stringify(x[3]), x[4]]; });
    live.clearContents();
    live.getRange(1, 1, 1, 5).setValues([['Branch', 'Type', 'Date', 'Staff', 'Timestamp']]).setFontWeight('bold').setBackground('#2B2D2F').setFontColor('#A8C800');
    if (out.length) { live.getRange(2, 3, out.length, 1).setNumberFormat('@'); live.getRange(2, 1, out.length, 5).setValues(out); }
    const msg = 'Leave restored from backup: ' + before + ' rows before → ' + out.length + ' rows now';
    try { SpreadsheetApp.openById(SHEET_ID).getSheetByName('Log').appendRow([new Date(), 'Leave restore', msg, '']); } catch (e) {}
    Logger.log(msg); return msg;
  } finally { lock.releaseLock(); }
}

/** Read-only check: timesheet hours in WorkflowMax per day for the last 14 days (and how many pages the year read takes). */
function wfmTsProbe() {
  const today = Utilities.formatDate(new Date(), WFM.TZ, 'yyyy-MM-dd'), from = Utilities.formatDate(new Date(Date.now() - 14 * 86400000), WFM.TZ, 'yyyy-MM-dd');
  const byDay = {}; let n = 0, pages = 0;
  for (let page = 1; page <= 20; page++) {
    const list = wfmList_(wfmGet_('timesheets?dateFrom=' + from + '&dateTo=' + today + '&pageSize=1000&page=' + page)); pages++;
    list.forEach(ts => { const d = String(ts.date || '').slice(0, 10); byDay[d] = (byDay[d] || 0) + (Number(ts.time) || 0) / 60; n++; });
    if (list.length < 1000) break;
  }
  const yfrom = Utilities.formatDate(new Date(Date.now() - 365 * 86400000), WFM.TZ, 'yyyy-MM-dd');
  const p1 = wfmList_(wfmGet_('timesheets?dateFrom=' + yfrom + '&dateTo=' + today + '&pageSize=1000&page=1'));
  const msg = 'Timesheets ' + from + '→' + today + ': ' + n + ' entries in ' + pages + ' page(s). Hours by day: ' + Object.keys(byDay).sort().map(d => d.slice(5) + ' ' + Math.round(byDay[d])).join(', ') +
    ' | year read page 1: ' + p1.length + ' rows, dates ' + (p1.length ? String(p1[0].date).slice(0, 10) + ' … ' + String(p1[p1.length - 1].date).slice(0, 10) : '-');
  Logger.log(msg); return msg;
}

/** Read-only check: where WorkflowMax keeps quoted / estimated hours for a job (tasks, quote tasks). */
function wfmHoursProbe() {
  const out = [];
  ['a32db67d-c1e3-45b3-9bf1-771d47600387'].forEach(u => {
    const j = ((r => (r && (r.data || r)) || {})(wfmGet_('jobs/' + u + '?includes=tasks,quotes')));
    (j.tasks || []).forEach(t => { const o = {}; Object.keys(t).forEach(k => { if (k !== 'description') o[k] = t[k]; }); out.push('TASK ' + JSON.stringify(o).slice(0, 700)); });
    const q = (j.quotes || [])[0];
    if (q) {
      out.push('QUOTE ' + JSON.stringify(q).slice(0, 500));
      ['', '?includes=items', '?includes=lineItems', '?includes=costs', '?includes=options'].forEach(x => {
        try { const qd = ((r => (r && (r.data || r)) || {})(wfmGet_('quotes/' + q.uuid + x)));
          out.push('Q' + x + ' keys: ' + Object.keys(qd).join(',') + ' :: ' + JSON.stringify(qd).replace(/"description":"[^"]*"/g, '').slice(0, 900)); }
        catch (e) { out.push('Q' + x + ' ERR ' + String(e.message).slice(0, 160)); }
      });
    }
  });
  const msg = out.join('\n'); Logger.log(msg); return msg;
}

// ═════════════════════════════════════════════════════════════════════════════
// Work days (v3): who worked on which job each day, from WorkflowMax timesheets — for supervisor licence evidence.
// 'Work Days' tab: one row per person · date · job (hours summed). Class from the schedule; jobs older than the
// schedule get it from WorkflowMax (description / Friable ticks / Class field), cached in 'WFM_JobClass'.
// Daily: re-reads the last 21 days, then backfills older months (newest first) back to WD.FROM, within a time budget.
// ═════════════════════════════════════════════════════════════════════════════
const WD = { SHEET: 'Work Days', CLASS_SHEET: 'WFM_JobClass', FROM: '2022-01-01', REFRESH_DAYS: 21 };
const WD_HEAD = ['Date', 'Staff', 'WFM name', 'Job No', 'Branch', 'Class', 'Hours', 'Job UUID', 'Site'];

function wfmWorkDays() { return wfmWdRun_(240000); }            // daily (from wfmDaily) — up to 4 min
function wfmWorkDaysBackfill() { return wfmWdRun_(330000); }    // run by hand to speed up history — up to 5.5 min
function wfmWorkDaysRedo() { wfmProps_().deleteProperty('WFM_WD_NEXT'); return wfmWdRun_(330000); }   // start history again

function wfmWdRun_(budgetMs) {
  const end = Date.now() + budgetMs, out = { refreshed: '', months: [], rows: 0, lookups: 0, unmatched: 0 };
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const today = Utilities.formatDate(new Date(), WFM.TZ, 'yyyy-MM-dd');
  const recentFrom = Utilities.formatDate(new Date(Date.now() - WD.REFRESH_DAYS * 864e5), WFM.TZ, 'yyyy-MM-dd');
  const ctx = wfmWdContext_(ss);
  // 1. recent days (timesheets still being entered / corrected)
  const r = wfmWdFetch_(ctx, recentFrom, today, end);
  if (r.complete) { wfmWdWrite_(ss, recentFrom, today, r.rows); out.refreshed = recentFrom + '→' + today + ' (' + r.rows.length + ')'; out.rows += r.rows.length; }
  // 2. history, a month at a time, newest first
  const pr = wfmProps_();
  let next = pr.getProperty('WFM_WD_NEXT') || recentFrom.slice(0, 7);
  while (next !== 'done' && Date.now() < end - 45000) {
    const f = next + '-01', lastDay = Utilities.formatDate(new Date(Number(next.slice(0, 4)), Number(next.slice(5, 7)), 0), WFM.TZ, 'yyyy-MM-dd');
    const t = lastDay < recentFrom ? lastDay : Utilities.formatDate(new Date(new Date(recentFrom + 'T12:00:00').getTime() - 864e5), WFM.TZ, 'yyyy-MM-dd');
    const m = wfmWdFetch_(ctx, f, t, end);
    if (!m.complete) break;                                       // ran out of time — same month next run
    wfmWdWrite_(ss, f, t, m.rows); out.months.push(next + ' (' + m.rows.length + ')'); out.rows += m.rows.length;
    try { wfmWdSaveClasses_(ss, ctx); } catch (e) {}
    const prev = new Date(Number(next.slice(0, 4)), Number(next.slice(5, 7)) - 2, 1);
    next = Utilities.formatDate(prev, WFM.TZ, 'yyyy-MM-dd') < WD.FROM ? 'done' : Utilities.formatDate(prev, WFM.TZ, 'yyyy-MM');
    pr.setProperty('WFM_WD_NEXT', next);
  }
  try { wfmWdSaveClasses_(ss, ctx); } catch (e) { wfmLog_('Work days: class cache not saved — ' + e.message); }
  out.lookups = ctx.lookups; out.unmatched = Object.keys(ctx.unmatched).length; out.next = next;
  wfmLog_('Work days: ' + (out.refreshed || 'recent not finished') + (out.months.length ? ' · history ' + out.months.join(', ') : '') + ' · next ' + next);
  return out;
}

/** Everything needed to turn a timesheet entry into a row: name matcher, schedule jobs by uuid / job no, class cache. */
function wfmWdContext_(ss) {
  const book = wfmReadBook_(ss), byU = {}, byNo = {};
  WFM.BRANCHES.forEach(b => book[b].rows.forEach(r => {
    const o = { no: String(r[1] || '').trim(), cls: String(r[2] || '').trim(), branch: b, site: String(r[3] || '').split(/\s+-\s+/)[0].trim().replace(/[,\s]+$/, '') };
    let u = ''; try { u = (JSON.parse(r[17] || '{}').wfm || {}).uuid || ''; } catch (e) {}
    if (!u && String(r[0]).indexOf('wfm-') === 0) u = String(r[0]).slice(4);
    if (u && (!byU[u] || String(r[14]) !== 'Y')) byU[u] = o;
    if (o.no && (!byNo[o.no.toUpperCase()] || String(r[14]) !== 'Y')) byNo[o.no.toUpperCase()] = o;
  }));
  const cache = {}, sh = ss.getSheetByName(WD.CLASS_SHEET);
  if (sh) sh.getDataRange().getValues().slice(1).forEach(r => { if (r[0]) cache[r[0]] = { no: String(r[1] || ''), cls: String(r[2] || ''), branch: String(r[3] || ''), site: String(r[4] || ''), name: String(r[5] || '') }; });
  return { match: wfmNameMatcher_(ss), byU: byU, byNo: byNo, cache: cache, added: {}, lookups: 0, unmatched: {} };
}

/** Job facts for a timesheet's job: schedule first, then the class cache, then one WorkflowMax job lookup (cached). */
function wfmWdJob_(ctx, u, no, end) {
  if (u && ctx.byU[u]) return ctx.byU[u];
  if (no && ctx.byNo[String(no).toUpperCase()]) return ctx.byNo[String(no).toUpperCase()];
  if (u && ctx.cache[u]) return ctx.cache[u];
  if (!u || Date.now() > end - 60000) return null;
  try {
    const r = wfmGetOnce_('jobs/' + u + '?includes=quotes,custom-fields'); const j = (r && (r.data || r)) || {}; ctx.lookups++;
    const o = { no: String(j.jobNumber || j.number || no || ''), cls: wfmInternalJob_(j) ? 'Internal' : wfmJobClass_(j), branch: wfmInternalJob_(j) ? '' : wfmBranch_(j),
      site: String(wfmCF_(j, WFM.CF_ADDRESS) || j.name || '').split(/\s+-\s+/)[0].trim(), name: String(j.name || '') };
    ctx.cache[u] = o; ctx.added[u] = o; return o;
  } catch (e) { return null; }
}

/** Timesheets for [from, to] → rows (person · date · job, hours summed). complete=false if time ran out. */
function wfmWdFetch_(ctx, from, to, end) {
  const agg = {};
  for (let page = 1; page <= 60; page++) {
    if (Date.now() > end - 30000) return { complete: false, rows: [] };
    const list = wfmList_(wfmGet_('timesheets?dateFrom=' + from + '&dateTo=' + to + '&pageSize=1000&page=' + page));
    list.forEach(t => {
      const d = String(t.date || '').slice(0, 10), mins = Number(t.time) || 0, sf = t.staff || {}, jb = t.job || {};
      if (!d || mins <= 0) return;
      const raw = [sf.firstName, sf.lastName].filter(Boolean).join(' ').trim(); if (!raw) return;
      const nm = ctx.match(sf.firstName, sf.lastName); if (!nm) ctx.unmatched[raw] = 1;
      const key = d + '|' + (nm || raw) + '|' + (jb.uuid || jb.jobNumber || '');
      const a = agg[key] || (agg[key] = { d: d, staff: nm || '', raw: raw, u: jb.uuid || '', no: jb.jobNumber || jb.number || '', mins: 0 });
      a.mins += mins;
    });
    if (list.length < 1000) break;
  }
  const rows = Object.keys(agg).sort().map(k => {
    const a = agg[k], j = wfmWdJob_(ctx, a.u, a.no, end) || {};
    return [a.d, a.staff, a.raw, j.no || a.no, j.branch || '', j.cls || '', Math.round(a.mins / 6) / 10, a.u, j.site || ''];
  });
  return { complete: true, rows: rows };
}

/** Replace the rows for [from, to] in the Work Days tab. The tab is kept in date order, so that range is one block:
 *  delete it and write the new rows in its place (reads only the Date column — fast however big the tab gets). */
function wfmWdWrite_(ss, from, to, rows) {
  let sh = ss.getSheetByName(WD.SHEET);
  if (!sh) { sh = ss.insertSheet(WD.SHEET); }
  if (sh.getLastRow() < 1 || sh.getRange(1, 1).getValue() !== 'Date') { sh.clearContents(); sh.getRange(1, 1, 1, WD_HEAD.length).setValues([WD_HEAD]).setFontWeight('bold'); sh.setFrozenRows(1); }
  const n = sh.getLastRow() - 1;
  const dates = n > 0 ? sh.getRange(2, 1, n, 1).getValues().map(r => r[0] instanceof Date ? Utilities.formatDate(r[0], WFM.TZ, 'yyyy-MM-dd') : String(r[0]).slice(0, 10)) : [];
  let a = dates.findIndex(d => d >= from); if (a < 0) a = dates.length;          // first row on/after 'from'
  let b = a; while (b < dates.length && dates[b] <= to) b++;                      // rows a..b-1 are inside the range
  if (b > a) sh.deleteRows(a + 2, b - a);
  if (rows.length) {
    if (a < dates.length - (b - a)) sh.insertRowsBefore(a + 2, rows.length);
    else { const need = a + 1 + rows.length - sh.getMaxRows(); if (need > 0) sh.insertRowsAfter(sh.getMaxRows(), need); }
    const rg = sh.getRange(a + 2, 1, rows.length, WD_HEAD.length);
    sh.getRange(a + 2, 1, rows.length, 1).setNumberFormat('@'); rg.setValues(rows);
  }
}
function wfmWdSaveClasses_(ss, ctx) {
  const add = Object.keys(ctx.added); if (!add.length) return; const rowsA = add.map(u => ctx.added[u]); ctx.added = {};
  const sh = ss.getSheetByName(WD.CLASS_SHEET) || ss.insertSheet(WD.CLASS_SHEET);
  if (sh.getLastRow() < 1) sh.getRange(1, 1, 1, 6).setValues([['Job UUID', 'Job No', 'Class', 'Branch', 'Site', 'WFM job name']]).setFontWeight('bold');
  sh.getRange(sh.getLastRow() + 1, 1, add.length, 6).setValues(add.map((u, k) => { const o = rowsA[k]; return [u, o.no, o.cls, o.branch, o.site, o.name]; }));
}

/** Adds only the nightly Work Days trigger (3am) — leaves the other WorkflowMax triggers alone. */
function wfmInstallWorkDaysTrigger() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'wfmWorkDays').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('wfmWorkDays').timeBased().everyDays(1).atHour(3).inTimezone(WFM.TZ).create();
  return 'Work days trigger on (3am daily)';
}

/** Feed for Admin → Site days. Day class: A if any job that day is Class A (A, A/B, AB); else B if any is B or Roof; else other.
 *  No staff param → summary per person. staff=Name → that person's day-by-day evidence. */
function workDaysFeed_(staff) {
  const sh = SpreadsheetApp.openById(SHEET_ID).getSheetByName(WD.SHEET);
  if (!sh) return { ok: false, error: 'No Work Days yet — run wfmWorkDaysBackfill' };
  const v = sh.getDataRange().getValues().slice(1), tz = WFM.TZ;
  const isA = c => /^(a|ab|a\/b|a&b)$/i.test(String(c).replace(/\s+/g, '')), isB = c => /^(b|roof)$/i.test(String(c).trim());
  const rows = v.filter(r => r[0]).map(r => ({ d: r[0] instanceof Date ? Utilities.formatDate(r[0], tz, 'yyyy-MM-dd') : String(r[0]).slice(0, 10),
    p: String(r[1] || r[2] || '').trim(), m: !!r[1], no: String(r[3] || ''), b: String(r[4] || ''), c: String(r[5] || ''), h: Number(r[6]) || 0, s: String(r[8] || '') }));
  const prog = (wfmProps_().getProperty('WFM_WD_NEXT') || '');
  const first = rows.length ? rows[0].d : '';
  if (staff) {
    const mine = rows.filter(r => r.p === staff), days = {};
    mine.forEach(r => { const x = days[r.d] || (days[r.d] = { d: r.d, k: 'O', jobs: [], h: 0 }); x.jobs.push({ no: r.no, c: r.c, b: r.b, s: r.s, h: r.h }); x.h += r.h;
      if (isA(r.c)) x.k = 'A'; else if (isB(r.c) && x.k !== 'A') x.k = 'B'; });
    return { ok: true, staff: staff, days: Object.keys(days).sort().map(k => days[k]) };
  }
  const yr = Utilities.formatDate(new Date(Date.now() - 365 * 864e5), tz, 'yyyy-MM-dd');
  const per = {};
  rows.forEach(r => { if (!r.p) return; const o = per[r.p] || (per[r.p] = { n: r.p, m: r.m, br: {}, days: {} });
    o.br[r.b] = (o.br[r.b] || 0) + 1; const k = o.days[r.d] || 'O';
    o.days[r.d] = isA(r.c) ? 'A' : (isB(r.c) && k !== 'A' ? 'B' : k); });
  const people = Object.keys(per).map(n => { const o = per[n], ds = Object.keys(o.days).sort();
    const cnt = (k, since) => ds.filter(d => o.days[d] === k && (!since || d >= since)).length;
    const br = Object.keys(o.br).filter(Boolean).sort((a, b) => o.br[b] - o.br[a])[0] || '';
    const lastOf = k => { for (let i = ds.length - 1; i >= 0; i--) if (o.days[ds[i]] === k) return ds[i]; return ''; };
    return { n: n, matched: o.m, branch: br, a: cnt('A'), b: cnt('B'), o: cnt('O'), a12: cnt('A', yr), b12: cnt('B', yr), first: ds[0] || '', last: ds[ds.length - 1] || '', lastA: lastOf('A'), lastB: lastOf('B') }; })
    .sort((x, y) => y.a - x.a || y.b - x.b || x.n.localeCompare(y.n));
  return { ok: true, updated: new Date().toISOString(), from: first, historyDone: prog === 'done', historyNext: prog, rows: rows.length, people: people };
}

/** Feed for Admin → Supervisor performance: hours and days per person per job, from the Work Days tab.
 *  { jobs: { "J015812": { "Meliton De Castro": [hours, days], … } } } — last 18 months. */
function jobHoursFeed_() {
  const sh = SpreadsheetApp.openById(SHEET_ID).getSheetByName(WD.SHEET);
  if (!sh) return { ok: false, error: 'No Work Days yet' };
  const from = Utilities.formatDate(new Date(Date.now() - 548 * 864e5), WFM.TZ, 'yyyy-MM-dd'), out = {};
  sh.getDataRange().getValues().slice(1).forEach(r => {
    const d = r[0] instanceof Date ? Utilities.formatDate(r[0], WFM.TZ, 'yyyy-MM-dd') : String(r[0]).slice(0, 10);
    const no = String(r[3] || '').trim().toUpperCase(), p = String(r[1] || r[2] || '').trim(), h = Number(r[6]) || 0;
    if (!no || !p || d < from) return;
    const j = out[no] || (out[no] = {}), x = j[p] || (j[p] = [0, 0]); x[0] = Math.round((x[0] + h) * 10) / 10; x[1]++;
  });
  return { ok: true, from: from, jobs: out };
}

// ═════════════════════════════════════════════════════════════════════════════
// Job costs (v4) for Admin → Supervisor performance: WorkflowMax ACTUAL cost per job =
//   labour (every timesheet on the job × that person's WorkflowMax cost rate) + job costs (disposal, materials, hire… from jobs/{uuid}/costs).
// Jobs = any job with a timesheet since JC.FROM; each job's labour is totalled over its whole life (timesheets back to JC.LIFE).
// Saved to the 'Job Costs' tab; served by ?action=jobCosts. Nightly 4:30am (wfmInstallJobCostsTrigger) and on demand (wfmJobCosts).
// ═════════════════════════════════════════════════════════════════════════════
const JC = { SHEET: 'Job Costs', FROM: '2026-11-01', LIFE: '2025-06-01' };
const JC_HEAD = ['Job No', 'Job UUID', 'Branch', 'Class', 'Labour hrs', 'Labour cost', 'Other costs', 'Actual cost', 'First day', 'Last day', 'Cost lines', 'Updated'];

function wfmJobCosts() {
  const t0 = Date.now(), end = t0 + 240000, today = Utilities.formatDate(new Date(), WFM.TZ, 'yyyy-MM-dd');   // stays well inside 6 minutes incl. waiting for the lock
  const rates = wfmStaffRates_(), jobs = {};
  for (let page = 1; page <= 150; page++) {                         // all timesheets back to JC.LIFE
    if (Date.now() > end - 90000) { wfmLog_('Job costs: ran out of time reading timesheets — nothing saved'); return 'incomplete'; }
    const list = wfmList_(wfmGet_('timesheets?dateFrom=' + JC.LIFE + '&dateTo=' + today + '&pageSize=1000&page=' + page));
    list.forEach(ts => {
      const jb = ts.job || {}, u = jb.uuid, d = String(ts.date || '').slice(0, 10), h = (Number(ts.time) || 0) / 60;
      if (!u || !d || !h) return;
      const o = jobs[u] || (jobs[u] = { no: String(jb.jobNumber || ''), h: 0, c: 0, f: d, t: d });
      o.h += h; o.c += h * (rates[(ts.staff || {}).uuid] || 0); if (d < o.f) o.f = d; if (d > o.t) o.t = d;
    });
    if (list.length < 1000) break;
  }
  const ss = SpreadsheetApp.openById(SHEET_ID), ctx = wfmWdContext_(ss), rows = [];
  const want = Object.keys(jobs).filter(u => jobs[u].t >= JC.FROM);
  const prevOther = {};   // job costs from the last run — kept for any job this run has no time to re-read
  try { const ps = ss.getSheetByName(JC.SHEET); if (ps) ps.getDataRange().getValues().slice(1).forEach(r => { if (r[1]) prevOther[r[1]] = [Number(r[6]) || 0, Number(r[10]) || 0]; }); } catch (e) {}
  want.sort((a, b) => (prevOther[a] ? 1 : 0) - (prevOther[b] ? 1 : 0) || jobs[b].t.localeCompare(jobs[a].t));   // new jobs first, then most recent
  let costCalls = 0, skipped = 0;
  want.forEach(u => {
    const o = jobs[u], jf = wfmWdJob_(ctx, u, o.no, end) || {};
    let other = 0, lines = 0;
    if (Date.now() < end - 20000) {
      try {
        const r = wfmGetOnce_('jobs/' + u + '/costs'); costCalls++;
        wfmList_(r).forEach(c => { const q = Number(c.quantity) || 0, uc = Number(c.unitCost) || 0; if (c.actual === false) return; other += q * uc; lines++; });
      } catch (e) { skipped++; }
    } else { skipped++; if (prevOther[u]) { other = prevOther[u][0]; lines = prevOther[u][1]; } }
    rows.push([jf.no || o.no, u, jf.branch || '', jf.cls || '', Math.round(o.h * 10) / 10, Math.round(o.c), Math.round(other), Math.round(o.c + other), o.f, o.t, lines, new Date().toISOString()]);
  });
  try { wfmWdSaveClasses_(ss, ctx); } catch (e) {}
  rows.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  // save: wait for the WorkflowMax import / syncs to finish with the sheet (same lock), and retry if Sheets is slow
  const lock = LockService.getScriptLock(); lock.waitLock(60000);
  try {
    for (let a = 0; ; a++) {
      try {
        const sh = ss.getSheetByName(JC.SHEET) || ss.insertSheet(JC.SHEET);
        sh.clearContents(); sh.getRange(1, 1, 1, JC_HEAD.length).setValues([JC_HEAD]).setFontWeight('bold'); sh.setFrozenRows(1);
        if (rows.length) { sh.getRange(2, 9, rows.length, 2).setNumberFormat('@'); sh.getRange(2, 1, rows.length, JC_HEAD.length).setValues(rows); }
        SpreadsheetApp.flush(); break;
      } catch (e) { if (a >= 2) throw e; Utilities.sleep(8000 * (a + 1)); }
    }
  } finally { lock.releaseLock(); }
  wfmLog_('Job costs: ' + rows.length + ' jobs with work since ' + JC.FROM + ' (' + costCalls + ' cost lists read' + (skipped ? ', ' + skipped + ' skipped' : '') + ')');
  return { jobs: rows.length, costCalls: costCalls, skipped: skipped, secs: Math.round((Date.now() - t0) / 1000) };
}
function wfmInstallJobCostsTrigger() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'wfmJobCosts').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('wfmJobCosts').timeBased().everyDays(1).atHour(4).nearMinute(30).inTimezone(WFM.TZ).create();
  return 'Job costs trigger on (about 4:30am daily)';
}
function jobCostsFeed_() {
  const sh = SpreadsheetApp.openById(SHEET_ID).getSheetByName(JC.SHEET);
  if (!sh) return { ok: false, error: 'No Job Costs yet — run wfmJobCosts' };
  const v = sh.getDataRange().getValues(), out = {};
  let updated = '';
  v.slice(1).forEach(r => { if (!r[0]) return; out[String(r[0]).toUpperCase()] = { b: r[2], c: r[3], h: Number(r[4]) || 0, lab: Number(r[5]) || 0, oth: Number(r[6]) || 0, tot: Number(r[7]) || 0,
    f: String(r[8]).slice(0, 10), t: String(r[9]).slice(0, 10), n: Number(r[10]) || 0 }; if (String(r[11]) > updated) updated = String(r[11]); });
  return { ok: true, from: JC.FROM, updated: updated, jobs: out };
}
