#!/usr/bin/env node
// stuntman mock server: a generic mock API driven by endpoints.json. No dependencies (Node 18+).
// Usage: node server.js <endpoints.json> --port N [--seed persons.json] [--count 25]
const http = require('http');
const fs = require('fs');
const crypto = require('crypto');

const VERSION = (() => { try { return require('fs').readFileSync(require('path').join(__dirname, 'VERSION'), 'utf8').trim(); } catch { return ''; } })();
const DEFAULT_SEED = require('path').join(__dirname, 'data', 'persons.json');
const BRAND = /^(logo-96\.png|favicon\.ico|favicon-32\.png|apple-touch-icon\.png)$/; // brand images live in the skill root, shared with the dashboard
const SORT_KEYS = ['sort', 'sortBy', 'sort_by', 'orderBy', 'order_by'], DIR_KEYS = ['order', 'sortOrder', 'sort_order', 'direction'], SEARCH_KEYS = ['q', 'search', 'query'], FIELD_KEYS = ['fields', 'select'];
const PAGING = new Set(['limit', 'offset', 'page', 'pageSize', 'startIndex', 'count', 'filter', ...SORT_KEYS, ...DIR_KEYS, ...SEARCH_KEYS, ...FIELD_KEYS]); // parameters the mock itself understands
const OPS_SUFFIX = /^(.+?)__(contains|startswith|endswith|gt|gte|lt|lte|ne)$/; // ?userName__startswith=ja
const dig = (o, p) => p.split('.').reduce((a, k) => (a == null ? a : a[k]), o);
const fld = (o, k) => Object.keys(o).find((x) => x.toLowerCase() === k.toLowerCase());
const get = (o, f) => { const k = fld(o, f); return k != null ? o[k] : f.includes('.') ? dig(o, f) : undefined; }; // a field by name, any case, or a.b
const numOf = (v) => (v !== '' && v != null && !isNaN(v) ? Number(v) : null);
const cmp = (a, b) => { const x = numOf(a), y = numOf(b); return x != null && y != null ? x - y : String(a ?? '').localeCompare(String(b ?? ''), undefined, { sensitivity: 'base', numeric: true }); };
function test(val, op, want) { // one comparison: eq ne co sw ew gt ge lt le pr (SCIM) and the __suffix names
  const v = val == null ? '' : typeof val === 'object' ? JSON.stringify(val) : String(val), w = String(want ?? ''), lv = v.toLowerCase(), lw = w.toLowerCase();
  switch (op) {
    case 'eq': return lv === lw; case 'ne': return lv !== lw; case 'co': case 'contains': return lv.includes(lw);
    case 'sw': case 'startswith': return lv.startsWith(lw); case 'ew': case 'endswith': return lv.endsWith(lw);
    case 'gt': return cmp(v, w) > 0; case 'ge': case 'gte': return cmp(v, w) >= 0; case 'lt': return cmp(v, w) < 0; case 'le': case 'lte': return cmp(v, w) <= 0;
    case 'pr': return val != null && v !== ''; default: return true;
  }
}
function scimFilter(expr) { // 'a eq "x" and b co "y" or c pr' -> a function on a row, or null when it cannot be read
  const clause = (s) => { const m = /^\s*\(?\s*([\w.]+)\s+(eq|ne|co|sw|ew|gt|ge|lt|le|pr)\b\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([^\s)]+))?\s*\)?\s*$/i.exec(s); return m && { f: m[1], op: m[2].toLowerCase(), v: m[3] ?? m[4] ?? m[5] }; };
  const ors = String(expr).split(/\s+or\s+/i).map((g) => g.split(/\s+and\s+/i).map(clause));
  if (ors.some((g) => g.some((c) => !c))) return null;
  return (o) => ors.some((g) => g.every((c) => test(get(o, c.f), c.op, c.v)));
}

function createMock(cfg, opts = {}) {
  const res = cfg.resource;
  const idf = res.idField || 'id';
  const base = cfg.basePath || '';
  const auth = cfg.auth || { type: 'none' };
  const routes = cfg.endpoints.map((e) => ({
    e,
    re: new RegExp('^' + base + e.path.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{(\w+)\}/g, '(?<$1>[^/]+)') + '$'),
  }));

  // optional extra resources (cfg.resources: name -> same shape as resource, plus seedRows); an endpoint picks one with "resource"
  const resources = { _main: res, ...(cfg.resources || {}) };
  let R, store, log, hits, faults, latency, tokens, window, tokenTtl = +auth.tokenTtlSec || 0, baseline, baselineAt, expectList = [...(cfg.expect || [])]; // tokens: token -> expiry time; tokenTtl in seconds, 0 = never
  const reset = () => {
    R = {};
    for (const [n, c] of Object.entries(resources)) R[n] = { c, idf: c.idField || 'id', store: new Map(), nextId: c.idStart || 1000 };
    store = R._main.store; let nextId = R._main.nextId; log = []; hits = {}; faults = []; latency = 0; tokens = new Map(); window = { start: Date.now(), n: 0 };
    let people = [];
    if (res.seedMap) try { people = JSON.parse(fs.readFileSync(opts.seed || cfg.seed || DEFAULT_SEED, 'utf8')); }
    catch (err) { console.warn('stuntman: no seed data (' + err.message + ')'); }
    for (const rec of people.slice(0, opts.count || cfg.seedCount || 25)) {
      const row = { ...(res.defaults || {}) };
      for (const [field, src] of Object.entries(res.seedMap || {})) row[field] = dig(rec, src);
      row[idf] = row[idf] != null ? String(row[idf]) : String(nextId++);
      store.set(row[idf], row);
    }
    R._main.nextId = nextId;
    for (const [n, r] of Object.entries(R)) for (const row of r.c.seedRows || []) {
      const o = { ...(r.c.defaults || {}), ...row }; o[r.idf] = o[r.idf] != null ? String(o[r.idf]) : String(r.nextId++); r.store.set(o[r.idf], o);
    }
    baseline = snap(); baselineAt = new Date().toISOString().slice(11, 19); // what "changes" compares with
  };
  reset();

  const unique = (r, row, selfId) => (r.c.uniqueFields || []).find((f) =>
    [...r.store.values()].some((o) => o[r.idf] !== selfId && o[f] != null && String(o[f]).toLowerCase() === String(row[f]).toLowerCase()));

  function authorized(req, u) {
    const h = req.headers;
    switch (auth.type) {
      case 'none': return true;
      case 'apikey': return h[(auth.header || 'x-api-key').toLowerCase()] === auth.key;
      case 'basic': return h.authorization === 'Basic ' + Buffer.from(`${auth.username}:${auth.password}`).toString('base64');
      case 'bearer': return h.authorization === 'Bearer ' + auth.token;
      case 'oauth2': return (tokens.get((h.authorization || '').replace(/^Bearer /, '')) ?? 0) > Date.now();
      default: return false;
    }
  }

  const err = (s, msg, errors) => [s, { [res.errorKey || 'error']: msg, ...(errors && { errors }) }];

  function list(r, q, by, e) { // by = [field, value] from a path placeholder, e.g. /authorizations/user/{userId}
    const res = r.c, all = [...r.store.values()];
    let items = all;
    if (by) items = items.filter((o) => String(o[by[0]]) === by[1]);
    if (q.filter) { const pred = scimFilter(q.filter); if (pred) items = items.filter(pred); }
    for (const [k, v] of Object.entries(q)) { const d = /^filter\[([\w.]+)\]\[_eq\]$/.exec(k); if (d) items = items.filter((o) => test(get(o, d[1]), 'eq', v)); }
    for (const [k, v] of Object.entries(q)) { // ?field=value, or ?field__contains=value and the like: only for fields the rows have
      if (PAGING.has(k) || k.startsWith('filter[')) continue;
      const m = OPS_SUFFIX.exec(k), name = m ? m[1] : k;
      if (all.some((o) => get(o, name) !== undefined)) items = items.filter((o) => test(get(o, name), m ? m[2] : 'eq', v));
    }
    const term = SEARCH_KEYS.map((k) => q[k]).find((v) => v);
    if (term) items = items.filter((o) => JSON.stringify(o).toLowerCase().includes(String(term).toLowerCase()));
    const sk = SORT_KEYS.find((k) => q[k]);
    if (sk) { // sort=name, sort=-name, sort=name:desc, sort=name desc, sort=a,-b ; plus order=desc
      const dir = String(DIR_KEYS.map((k) => q[k]).find((v) => v) || '').toLowerCase();
      const parts = String(q[sk]).split(','), single = parts.length === 1, specs = parts.map((s) => { const m = /^\s*([+-]?)([\w.]+)(?:[: ]\s*(asc|desc))?\s*$/i.exec(s); return m && { f: m[2], d: (m[1] === '-' || (m[3] || (single ? dir : '')).toLowerCase() === 'desc') ? -1 : 1 }; }).filter(Boolean);
      items = [...items].sort((a, b) => { for (const s of specs) { const c = cmp(get(a, s.f), get(b, s.f)); if (c) return s.d * c; } return 0; });
    }
    const pg = res.pagination || { type: 'none' };
    const total = items.length;
    if (q.startIndex != null || q.count != null) { const s = Math.max(1, +q.startIndex || 1), c = q.count != null ? Math.max(0, +q.count || 0) : pg.defaultLimit || 100; items = items.slice(s - 1, s - 1 + c); } // SCIM paging, 1-based
    else if (pg.type === 'offset') { const l = +q.limit || pg.defaultLimit || 10, o = +q.offset || 0; items = items.slice(o, o + l); }
    else if (pg.type === 'page') { const l = +q.pageSize || +q.limit || pg.defaultLimit || 10, p = +q.page || 1; items = items.slice((p - 1) * l, p * l); }
    const fs_ = FIELD_KEYS.map((k) => q[k]).find((v) => v);
    // a spec that declares fields means 'optional fields to add': nothing to cut then
    if (fs_ && !e?.query?.some((x) => FIELD_KEYS.includes(x.name))) { const want = String(fs_).split(',').map((s) => s.trim()).filter(Boolean); items = items.map((o) => Object.fromEntries(want.map((w) => { const k = fld(o, w); return k != null ? [k, o[k]] : null; }).filter(Boolean))); }
    return res.listKey ? { [res.listKey]: items, [res.totalKey || 'total']: total } : items;
  }

  function checkQuery(e, q, r) { // strict mode: only parameters the spec or the mock knows
    const declared = new Map((e.query || []).map((x) => [x.name, x])), names = new Set([...r.store.values()].slice(0, 50).flatMap((o) => Object.keys(o).map((k) => k.toLowerCase())));
    if (q.filter && !scimFilter(q.filter)) return 'cannot read filter: ' + q.filter;
    const unknown = Object.keys(q).filter((k) => { const base = (/^filter\[([\w.]+)\]/.exec(k)?.[1] ?? OPS_SUFFIX.exec(k)?.[1] ?? k).toLowerCase(); return !declared.has(k) && !PAGING.has(k) && !names.has(base); });
    if (unknown.length) return 'unknown query parameter' + (unknown.length > 1 ? 's' : '') + ': ' + unknown.join(', ');
    for (const x of declared.values()) {
      if (x.required && q[x.name] == null) return 'missing required query parameter: ' + x.name;
      if (x.enum && q[x.name] != null && !x.enum.map(String).includes(q[x.name])) return `query parameter ${x.name} must be one of ${x.enum.join(', ')}`;
    }
    return null;
  }

  // returns [status, body] for a matched endpoint
  function run(e, params, q, body) {
    const r = R[e.resource || '_main'], res = r.c, idf = r.idf, store = r.store;
    const idp = res.idParam || 'id', pid = params[idp];
    // A placeholder other than the id (/users/employeeid/{employeeid}, /authorizations/user/{userId}) names a field, matched ignoring case. e.by names the field when the two differ.
    const extra = Object.entries(params).find(([k]) => k !== idp);
    const known = [...new Set([...(schema()[rname(e.resource || '_main')] || []), ...[...store.values()].slice(0, 50).flatMap(Object.keys)])];
    const field = extra && (e.by || known.find((f) => f.toLowerCase() === extra[0].toLowerCase()));
    const by = field ? [field, extra[1]] : null;
    const rec = pid != null ? store.get(pid) : by ? [...store.values()].find((o) => String(o[by[0]]) === by[1]) : null;
    const missing = () => err(404, `${res.name || 'item'} ${pid ?? extra?.[1]} not found`);
    switch (e.op) {
      case 'list': { const bad = cfg.strictQuery && checkQuery(e, q, r); return bad ? err(400, bad) : [200, list(r, q, by, e)]; }
      case 'get': return rec ? [200, rec] : missing();
      case 'create': {
        const batch = Array.isArray(body), rows = batch ? body : [body], made = [], ids = new Set();
        for (const b of rows) {
          const miss = (res.required || []).filter((f) => b[f] == null || b[f] === '');
          if (miss.length) return err(res.validationStatus || 400, 'missing required field(s): ' + miss.join(', '), Object.fromEntries(miss.map((f) => [f, ['The ' + f + ' field is required.']])));
          const id = b[idf] != null ? String(b[idf]) : String(r.nextId++);
          const dup = store.has(id) || ids.has(id) ? idf : unique(r, b, null);
          if (dup) return err(res.conflictStatus || 409, `${dup} already exists`);
          ids.add(id); made.push({ ...(res.defaults || {}), ...b, [idf]: id });
        }
        for (const row of made) store.set(row[idf], row); // atomic: all validated before any insert
        return [e.successStatus || 201, batch ? made : made[0]];
      }
      case 'update': {
        if (!rec) return missing();
        const ops = Array.isArray(body) ? body : Array.isArray(body.Operations) ? body.Operations : null; // JSON Patch: [{op, path, value}]
        const coerce = (old, v) => (typeof old === 'boolean' ? v === true || String(v).toLowerCase() === 'true' : typeof old === 'number' ? Number(v) : v);
        let next;
        if (ops) {
          next = { ...rec };
          for (const o of ops) {
            const p = String(o.path || '').replace(/^\//, ''), f = Object.keys(next).find((k) => k.toLowerCase() === p.toLowerCase()) || p;
            if (/^(replace|add)$/i.test(o.op)) next[f] = coerce(next[f], o.value); else if (/^remove$/i.test(o.op)) delete next[f];
          }
          next[idf] = rec[idf];
        } else next = e.method === 'PUT' ? { ...body, [idf]: rec[idf] } : { ...rec, ...body, [idf]: rec[idf] };
        const dup = unique(r, next, rec[idf]);
        if (dup) return err(res.conflictStatus || 409, `${dup} already exists`);
        store.set(rec[idf], next);
        return [e.successStatus || 200, next];
      }
      case 'setField': if (!rec) return missing(); Object.assign(rec, e.set); return [e.successStatus || 200, rec];
      case 'delete': if (!rec) return missing(); store.delete(rec[idf]); return [e.successStatus || 204, null];
      default: return [501, { error: 'unknown op ' + e.op }];
    }
  }

  const rname = (n) => (n === '_main' ? res.name || 'user' : n); // the primary resource is shown under its own name
  // Rows that share a method and path are one route (the server serves the first), so state shows them once: actions joined, hits counted once.
  function routes4ui() {
    const out = [];
    for (const e of cfg.endpoints) {
      const k = e.method + ' ' + e.path, m = out.find((x) => x.key === k);
      if (!m) out.push({ key: k, action: e.action, method: e.method, path: e.path, op: e.op, resource: e.resource || res.name || 'user', status: e.status || 'confirmed', hits: hits[k] || 0, ...(e.query?.length && { query: e.query }) });
      else { if (!m.action.split(' · ').includes(e.action)) m.action += ' · ' + e.action; if ((e.status || 'confirmed') !== 'assumed') m.status = 'confirmed'; }
    }
    return out;
  }
  // field names a resource is known to have, even with no rows: lets the UI see relations between resources
  const schema = () => Object.fromEntries(Object.entries(R).map(([n, r]) => [rname(n), [...new Set([r.idf, ...(r.c.required || []), ...Object.keys(r.c.defaults || {}), ...Object.keys(r.c.seedMap || {}), ...(r.c.seedRows || []).flatMap(Object.keys)])]]));

  function snap() { return JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(R).map(([n, r]) => [n, Object.fromEntries(r.store)])))); }
  const diffFields = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).map((k) => ({ field: k, before: a[k], after: b[k] }));
  function changes() { // created, updated and deleted records since the baseline
    const resources = {}; let count = 0;
    for (const [n, r] of Object.entries(R)) {
      const b = baseline[n] || {}, cur = Object.fromEntries(r.store), o = { idField: r.idf, created: [], updated: [], deleted: [] };
      for (const [id, row] of Object.entries(cur)) { if (!(id in b)) o.created.push(row); else if (JSON.stringify(row) !== JSON.stringify(b[id])) o.updated.push({ id, fields: diffFields(b[id], row) }); }
      for (const [id, row] of Object.entries(b)) if (!(id in cur)) o.deleted.push(row);
      count += o.created.length + o.updated.length + o.deleted.length; resources[rname(n)] = o;
    }
    return { count, since: baselineAt, resources };
  }
  const expectState = () => expectList.map((x) => { const count = hits[x.key] || 0; return { ...x, count, ok: (x.min == null || count >= x.min) && (x.max == null || count <= x.max) }; });
  const persist = (fn) => { if (!opts.file) return; try { const c = JSON.parse(fs.readFileSync(opts.file, 'utf8')); fn(c); fs.writeFileSync(opts.file, JSON.stringify(c, null, 2)); } catch { /* stays in memory only */ } }; // keep a change made in the UI across restarts
  function control(req, p, body, q) {
    if (p === '/_stuntman/state') return [200, {
      version: VERSION, target: cfg.target, strictQuery: !!cfg.strictQuery, idField: res.idField || 'id', users: R._main.store.size, counts: Object.fromEntries(Object.entries(R).map(([n, r]) => [rname(n), r.store.size])), idFields: Object.fromEntries(Object.entries(R).map(([n, r]) => [rname(n), r.idf])), schema: schema(), auth: { ...auth }, faults, latency, tokenTtl, expect: expectState(), changed: changes().count, rateLimit: cfg.rateLimit || null, paging: Object.fromEntries(Object.entries(R).map(([n, r]) => [rname(n), r.c.pagination || { type: 'none' }])), fx: (() => { try { return JSON.parse(fs.readFileSync(require('path').join(__dirname, 'settings.json'), 'utf8')).fx !== false; } catch { return true; } })(), tokens: [...tokens].filter(([k, e]) => k !== 'stuntman-ui' && e > Date.now()).length,
      basePath: base, endpoints: routes4ui().map(({ key, ...e }) => e),
    }];
    if (p === '/_stuntman/stores') return [200, Object.fromEntries(Object.entries(R).map(([n, r]) => [rname(n), [...r.store.values()]]))];
    if (p === '/_stuntman/log') return [200, log];
    if (p === '/_stuntman/store') return R[q.resource || '_main'] ? [200, [...R[q.resource || '_main'].store.values()]] : [404, { error: 'unknown resource' }];
    if (p === '/_stuntman/reset' && req.method === 'POST') { reset(); return [200, { ok: true }]; }
    if (p === '/_stuntman/fault' && req.method === 'POST') { faults.push({ times: 1, ...body }); return [200, faults]; }
    if (p === '/_stuntman/fault' && req.method === 'DELETE') { faults.splice(+q.i, 1); return [200, faults]; } // one fault, by its position
    if (p === '/_stuntman/changes') return [200, changes()];
    if (p === '/_stuntman/baseline' && req.method === 'POST') { baseline = snap(); baselineAt = new Date().toISOString().slice(11, 19); return [200, { ok: true }]; }
    if (p === '/_stuntman/expect') {
      if (req.method === 'POST') {
        const num = (v) => (v == null || v === '' ? null : Math.max(0, Math.floor(+v) || 0));
        expectList = (Array.isArray(body.list) ? body.list : []).filter((x) => typeof x.key === 'string' && (x.min != null || x.max != null)).map((x) => ({ key: x.key, min: num(x.min), max: num(x.max) }));
        persist((c) => { if (expectList.length) c.expect = expectList; else delete c.expect; });
      }
      return [200, expectState()];
    }
    if (p === '/_stuntman/limits' && req.method === 'POST') { // rate limit and paging, live
      if ('rateLimit' in body) {
        const x = body.rateLimit;
        if (x) { const limit = Math.floor(+x.limit); if (!(limit >= 1)) return err(400, 'the rate limit must be 1 call or more'); cfg.rateLimit = { limit, windowSec: Math.floor(+x.windowSec) || 60, retryAfterSec: Math.floor(+x.retryAfterSec) || 1 }; window = { start: Date.now(), n: 0 }; } else delete cfg.rateLimit;
        persist((c) => { if (cfg.rateLimit) c.rateLimit = cfg.rateLimit; else delete c.rateLimit; });
      }
      if ('strictQuery' in body) { cfg.strictQuery = !!body.strictQuery; persist((c) => { if (cfg.strictQuery) c.strictQuery = true; else delete c.strictQuery; }); }
      if (body.paging) {
        const k = Object.keys(R).find((n) => rname(n) === body.paging.resource), type = body.paging.type, size = Math.floor(+body.paging.defaultLimit) || 10;
        if (!k) return err(404, 'unknown resource'); if (!['none', 'offset', 'page'].includes(type)) return err(400, 'paging must be none, offset or page'); if (size < 1 || size > 1000) return err(400, 'page size must be 1 to 1000');
        R[k].c.pagination = { type, defaultLimit: size };
        persist((c) => { (k === '_main' ? c.resource : c.resources[k]).pagination = { type, defaultLimit: size }; });
      }
      return [200, { rateLimit: cfg.rateLimit || null, strictQuery: !!cfg.strictQuery }];
    }
    if (p === '/_stuntman/row') { // change data directly: for resources whose API has no create, update or delete
      const k = Object.keys(R).find((n) => rname(n) === q.resource); if (!k) return [404, { error: 'unknown resource' }];
      const r = R[k];
      if (req.method === 'DELETE') return r.store.delete(String(q.id)) ? [200, { ok: true }] : [404, { error: 'no such record' }];
      if (req.method === 'POST' && body.row && typeof body.row === 'object') {
        const o = { ...body.row }; let id = o[r.idf]; if (id == null) { do id = r.nextId++; while (r.store.has(String(id))); }
        o[r.idf] = String(id); r.store.set(o[r.idf], o); return [200, o];
      }
      return [400, { error: 'POST {row}, or DELETE with ?id=' }];
    }
    if (p === '/_stuntman/tokens' && req.method === 'POST') { if (body.ttl != null) tokenTtl = Math.max(0, +body.ttl || 0); if (body.revoke) tokens.clear(); return [200, { tokenTtl }]; }
    if (p === '/_stuntman/latency' && req.method === 'POST') { latency = Math.max(0, Math.min(10000, +body.ms || 0)); return [200, { latency }]; }
    if (p === '/_stuntman/faults' && req.method === 'DELETE') { faults = []; return [200, []]; }
    return [404, { error: 'unknown control path' }];
  }

  const server = http.createServer((req, rs) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const t0 = Date.now();
      const u = new URL(req.url, 'http://stuntman');
      const p = u.pathname;
      const q = Object.fromEntries(u.searchParams);
      const txt = Buffer.concat(chunks).toString();
      let body = {};
      let hit = null, fault = null;
      const finish = (status, obj, hdr = {}) => {
        rs.writeHead(status, { 'content-type': 'application/json', ...hdr });
        rs.end(obj == null ? undefined : JSON.stringify(obj));
        if (!p.startsWith('/_stuntman/')) {
          log.push({ n: (log.at(-1)?.n || 0) + 1, t: new Date().toISOString().slice(11, 19), method: req.method, path: u.pathname + u.search, status, assumed: hit?.e.status === 'assumed', fault: !!fault, ms: Date.now() - t0, req: txt.slice(0, 1000), res: obj == null ? '' : JSON.stringify(obj).slice(0, 1000) }); // bodies truncated; mock data only
          if (log.length > 200) log.shift();
        }
      };
      try { body = !txt ? {} : /x-www-form-urlencoded/.test(req.headers['content-type'] || '') ? Object.fromEntries(new URLSearchParams(txt)) : JSON.parse(txt); }
      catch { return finish(400, { error: 'invalid JSON body' }); }

      if (req.method === 'GET' && (p === '/_stuntman' || p === '/_stuntman/' || p === '/_stuntman/ui' || p === '/_stuntman/ui/')) { // the single-page UI
        rs.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        const ui = (f) => require('path').join(__dirname, 'ui', f), v = Math.max(...['stuntman.css', 'viewer.css', 'index.html'].map((f) => fs.statSync(ui(f)).mtimeMs)); // a changed stylesheet gets a new address, so no browser keeps the old one
        return rs.end(fs.readFileSync(ui('index.html'), 'utf8').replace(/(assets\/(?:stuntman|viewer)\.css)/g, '$1?v=' + Math.round(v)));
      }
      if (req.method === 'GET' && p === '/favicon.ico') { rs.writeHead(200, { 'content-type': 'image/x-icon', 'cache-control': 'max-age=3600' }); return rs.end(fs.readFileSync(require('path').join(__dirname, 'favicon.ico'))); } // browsers ask for it at the root
      if (req.method === 'GET' && p.startsWith('/_stuntman/assets/')) { // its stylesheet and logo, so the page works offline
        const name = require('path').basename(p), type = { '.css': 'text/css', '.png': 'image/png', '.ico': 'image/x-icon' }[require('path').extname(name)];
        const file = BRAND.test(name) ? require('path').join(__dirname, name) : require('path').join(__dirname, 'ui', name); // the brand logo lives in the skill root
        if (!type || !fs.existsSync(file)) return finish(404, { error: 'no such asset' });
        rs.writeHead(200, { 'content-type': type, 'cache-control': type === 'text/css' ? 'no-cache' : 'max-age=3600' }); // the stylesheet changes with the tool, images do not
        return rs.end(fs.readFileSync(file));
      }
      if (p === '/_stuntman/call' && req.method === 'POST') { // the UI sends a call through the real routes, with valid auth added
        if (typeof body.path !== 'string' || !body.path.startsWith('/') || body.path.startsWith('/_stuntman')) return finish(400, { error: 'path must start with / and not be a /_stuntman path' });
        const hdr = { 'content-type': 'application/json' };
        const mode = body.credentials || 'valid'; // 'none' and 'wrong' let the UI test a failed login
        if (mode !== 'none') {
          const ok = mode === 'valid';
          if (auth.type === 'apikey') hdr[(auth.header || 'x-api-key').toLowerCase()] = ok ? auth.key : 'wrong';
          else if (auth.type === 'basic') hdr.authorization = 'Basic ' + Buffer.from(ok ? `${auth.username}:${auth.password}` : 'wrong:wrong').toString('base64');
          else if (auth.type === 'bearer') hdr.authorization = 'Bearer ' + (ok ? auth.token : 'wrong');
          else if (auth.type === 'oauth2') { if (ok) tokens.set('stuntman-ui', Infinity); hdr.authorization = 'Bearer ' + (ok ? 'stuntman-ui' : 'wrong'); }
        }
        const t1 = Date.now();
        try {
          const r = await fetch(`http://127.0.0.1:${req.socket.localPort}${body.path}`, { method: body.method || 'GET', headers: hdr, body: body.body == null ? undefined : typeof body.body === 'string' ? body.body : JSON.stringify(body.body) });
          return finish(200, { status: r.status, ms: Date.now() - t1, body: await r.text() });
        } catch (e) { return finish(502, { error: String(e.message || e) }); }
      }
      if (p.startsWith('/_stuntman/')) { const [s, o] = control(req, p, body, q); return finish(s, o); }

      if (auth.type === 'oauth2' && req.method === 'POST' && p === base + (auth.tokenPath || '/oauth/token')) {
        const basic = /^Basic (.+)$/.exec(req.headers.authorization || '');
        const [cid, sec] = basic ? Buffer.from(basic[1], 'base64').toString().split(':') : [body.client_id, body.client_secret];
        if (cid !== auth.clientId || sec !== auth.clientSecret) return finish(401, { error: 'invalid_client' });
        const tok = crypto.randomUUID(); tokens.set(tok, tokenTtl ? Date.now() + tokenTtl * 1000 : Infinity);
        hits['POST ' + (auth.tokenPath || '/oauth/token')] = (hits['POST ' + (auth.tokenPath || '/oauth/token')] || 0) + 1;
        return finish(200, { access_token: tok, token_type: 'Bearer', expires_in: tokenTtl || 3600 });
      }

      let params = {};
      for (const r of routes) {
        const m = r.re.exec(p);
        if (m && r.e.method === req.method) { hit = r; params = { ...m.groups }; break; }
      }
      if (!hit) return finish(404, { error: `no route for ${req.method} ${p}` });
      hits[hit.e.method + ' ' + hit.e.path] = (hits[hit.e.method + ' ' + hit.e.path] || 0) + 1;

      if (!authorized(req, u)) return finish(401, { error: 'unauthorized' });

      const rl = cfg.rateLimit;
      if (rl) {
        if (Date.now() - window.start > (rl.windowSec || 60) * 1000) window = { start: Date.now(), n: 0 };
        if (++window.n > rl.limit) return finish(429, { error: 'rate limit exceeded' }, { 'retry-after': String(rl.retryAfterSec || 1) });
      }

      if (latency) await new Promise((r) => setTimeout(r, latency));
      const i = faults.findIndex((f) => (!f.method || f.method === req.method) && (!f.path || p.includes(f.path)) && (!f.rate || Math.random() < f.rate)); // rate: chance 0..1
      if (i >= 0) {
        fault = faults[i];
        if (fault.times != null && --fault.times <= 0) faults.splice(i, 1); // times null: until cleared
        if (fault.delayMs) await new Promise((r) => setTimeout(r, fault.delayMs));
        if (fault.status) return finish(fault.status, fault.body || { [res.errorKey || 'error']: 'injected fault ' + fault.status }, fault.status === 429 ? { 'retry-after': '1' } : {});
      }

      let [s, o] = run(hit.e, params, q, body);
      const env = R[hit.e.resource || '_main'].c.envelope;
      if (s < 300 && o != null && env && !hit.e.bare) o = { ...env.extra, [env.dataKey || 'data']: o };
      finish(s, o);
    });
  });

  return { server, reset, store: (n = '_main') => [...R[n].store.values()] };
}

module.exports = { createMock };

if (require.main === module) {
  const args = process.argv.slice(2);
  const opt = (n) => { const i = args.indexOf('--' + n); return i >= 0 ? args[i + 1] : undefined; };
  if (!args[0] || args[0].startsWith('--')) { console.error('usage: node server.js <endpoints.json> --port N [--seed file] [--count N]'); process.exit(1); }
  const cfg = JSON.parse(fs.readFileSync(args[0], 'utf8'));
  const port = +opt('port') || cfg.port;
  if (!port) { console.error('no port: pass --port N or set "port" in endpoints.json'); process.exit(1); }
  createMock(cfg, { seed: opt('seed'), count: +opt('count') || undefined }).server.listen(port, () => console.log(`stuntman: ${cfg.target} mock on http://localhost:${port}${cfg.basePath || ''}`));
}
