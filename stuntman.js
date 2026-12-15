#!/usr/bin/env node
// stuntman: API spec (OpenAPI/Swagger JSON or YAML, or a catalog.json) -> pick endpoints -> endpoints.json -> mock server.
// Usage: node stuntman.js parse|build|pick|serve <file> [options]   (see SKILL.md). Node 18+, one vendored dependency (js-yaml).
const fs = require('fs');
const path = require('path');
const http = require('http');
const yaml = require('./vendor/js-yaml.min.js');

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const key = (o) => o.method + ' ' + o.path;

// ---------- spec -> catalog ----------
function load(file) {
  const t = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  return /\.ya?ml$/i.test(file) ? yaml.load(t) : JSON.parse(t);
}

function deref(s, root, hops = 0) {
  if (!s || typeof s !== 'object') return s;
  if (Array.isArray(s)) return s.map((x) => deref(x, root, hops));
  if (s.$ref) {
    if (hops > 4) return {}; // shortcut: recursive schemas stop after 4 hops, raise if a spec needs deeper nesting
    const t = String(s.$ref).replace(/^#\//, '').split('/').reduce((a, k) => a?.[k.replace(/~1/g, '/').replace(/~0/g, '~')], root);
    return deref(t, root, hops + 1);
  }
  const o = {};
  for (const k of Object.keys(s)) o[k] = deref(s[k], root, hops);
  return o;
}

const jsonSchema = (r) => r?.content ? (r.content['application/json'] || Object.values(r.content)[0])?.schema : r?.schema;

function authOf(spec, basePath, notes) {
  const defs = spec.components?.securitySchemes || spec.securityDefinitions || {};
  const wanted = Object.keys(spec.security?.[0] || {})[0];
  const name = defs[wanted] ? wanted : Object.keys(defs)[0];
  const d = deref(defs[name], spec);
  if (!d) return { type: 'none' };
  if (d.type === 'basic' || (d.type === 'http' && /basic/i.test(d.scheme))) return { type: 'basic', username: 'stuntman', password: 'stuntman-secret' };
  if (d.type === 'http' && /bearer/i.test(d.scheme)) return { type: 'bearer', token: 'stuntman-token' };
  if (d.type === 'apiKey' && d.in === 'header') return { type: 'apikey', header: d.name, key: 'stuntman-key' };
  if (d.type === 'oauth2') {
    const f = d.flows ? d.flows.clientCredentials || d.flows.password : d;
    let tp = '/oauth/token';
    try { tp = new URL(f.tokenUrl || f.tokenurl, 'http://x').pathname; } catch { notes.push('oauth2 tokenUrl unreadable, using /oauth/token'); }
    if (basePath && tp.startsWith(basePath + '/')) tp = tp.slice(basePath.length);
    else if (basePath) notes.push(`token URL ${tp} is outside basePath ${basePath}; the mock serves it at ${basePath}${tp}`);
    return { type: 'oauth2', tokenPath: tp, clientId: 'stuntman', clientSecret: 'stuntman-secret' };
  }
  notes.push(`security scheme "${name}" (${d.type}${d.in ? ' in ' + d.in : ''}) cannot be mocked, auth set to none`);
  return { type: 'none' };
}

function parse(file) {
  const spec = load(file);
  if (Array.isArray(spec.operations)) return spec; // already a catalog (for example written from a PDF)
  if (!spec.paths) throw new Error('not an OpenAPI/Swagger spec or a catalog: no "paths" or "operations"');
  const notes = [];
  let basePath = spec.basePath || '';
  const srv = spec.servers?.[0]?.url;
  if (srv) try { basePath = new URL(srv, 'http://x').pathname.replace(/\/$/, ''); } catch { /* keep */ }
  if (basePath === '/') basePath = '';
  const operations = [];
  for (const [p, item] of Object.entries(spec.paths)) {
    for (const m of METHODS) {
      if (!item?.[m]) continue;
      const op = deref(item[m], spec), params = [...deref(item.parameters || [], spec), ...(op.parameters || [])];
      const codes = Object.keys(op.responses || {}).filter((c) => /^2\d\d$/.test(c)).sort();
      operations.push({
        method: m.toUpperCase(), path: p, tag: op.tags?.[0], summary: op.summary || op.operationId,
        query: params.filter((x) => x.in === 'query').map((x) => ({ name: x.name, default: x.schema?.default ?? x.default, ...(x.required && { required: true }), ...((x.schema?.type || x.type) && { type: x.schema?.type || x.type }), ...((x.schema?.enum || x.enum) && { enum: x.schema?.enum || x.enum }), ...(x.description && { description: String(x.description).slice(0, 200) }) })),
        requestSchema: jsonSchema(op.requestBody) ?? params.find((x) => x.in === 'body')?.schema,
        responseSchema: codes.length ? jsonSchema(op.responses[codes[0]]) : undefined,
        successStatus: codes.length ? +codes[0] : undefined,
      });
    }
  }
  let auth = authOf(spec, basePath, notes);
  const tok = auth.type === 'none' && operations.find((o) => o.method === 'POST' && /\/oauth2?\/token$|\/token$/.test(o.path)); // no security scheme, but a token endpoint
  if (tok) { auth = { type: 'oauth2', tokenPath: tok.path, clientId: 'stuntman', clientSecret: 'stuntman-secret' }; notes.push(`no security scheme in the spec: OAuth2 assumed from ${tok.path}`); }
  return { title: spec.info?.title || path.basename(file), basePath, auth, notes, operations };
}

// ---------- classify: which operations fit the mock's resource model ----------
const listInfo = (s) => {
  if (!s) return {}; // no schema: treat as a bare list, items come from a sibling
  if (s.type === 'array' || s.items) return { item: s.items };
  const arr = Object.entries(s.properties || {}).filter(([, v]) => v?.type === 'array' || v?.items);
  if (arr.length !== 1) return null;
  const total = Object.keys(s.properties).find((k) => /^(total|totalCount|total_count|count|totalResults)$/.test(k));
  return { listKey: arr[0][0], item: arr[0][1].items, totalKey: total };
};

// {data: {...item}, message, status}: the item is one object property named like a payload, the rest is envelope metadata
const wrapOf = (s) => {
  if (!s?.properties) return null;
  const e = Object.entries(s.properties), objs = e.filter(([, v]) => v?.type === 'object' || v?.properties);
  return objs.length === 1 && /^(data|result|results|item|payload|response)$/i.test(objs[0][0]) ? { key: objs[0][0], inner: objs[0][1], rest: e.filter(([k]) => k !== objs[0][0]) } : null;
};

function classify(ops, auth) {
  const out = new Map();
  for (const o of ops) {
    const segs = o.path.split('/').filter(Boolean), last = segs.at(-1) || '';
    const m = /^\{(\w+)\}$/.exec(last), item = !!m;
    const coll = '/' + (item ? segs.slice(0, -1) : segs).join('/');
    const lit = segs.filter((s) => !s.startsWith('{'));
    const parentColl = '/' + segs.slice(0, -2).join('/'), has = (p) => ops.some((x) => x.path === p || x.path.startsWith(p + '/{'));
    const lookup = item && segs.length >= 3 && !segs.at(-2).startsWith('{') && o.method === 'GET' && has(parentColl); // /users/employeeid/{employeeid}: the main resource, found by another field
    const sub = !item && /^\{\w+\}$/.test(segs.at(-2) || '') && /^(PATCH|PUT)$/.test(o.method) && has('/' + segs.slice(0, -2).join('/')); // /employees/{id}/businessemail: a partial update of the employee
    let kind = item ? { GET: 'get', PUT: 'update', PATCH: 'update', DELETE: 'delete' }[o.method] : { GET: 'list', POST: 'create' }[o.method];
    let reason;
    if (lookup) { const arr = o.responseSchema?.type === 'array' || listInfo(o.responseSchema)?.listKey; out.set(key(o), { kind: arr ? 'list' : 'get', coll: parentColl }); continue; }
    if (sub) { out.set(key(o), { kind: 'update', coll: '/' + segs.slice(0, -2).join('/'), idParam: /^\{(\w+)\}$/.exec(segs.at(-2))[1] }); continue; }
    if (auth?.type === 'oauth2' && o.method === 'POST' && o.path === auth.tokenPath) reason = 'served by the built-in OAuth2 token endpoint';
    else if (!lit.length || (!item && last.startsWith('{'))) reason = 'path has no named collection';
    else if (!item && /^\{/.test(segs.at(-2) || '') && !ops.some((x) => x.path === o.path && x.method === 'GET' || x.path.startsWith(o.path + '/{'))) reason = 'action on an item (no list or item endpoints next to it)';
    else if (!kind) reason = `${o.method} on ${item ? 'an item' : 'a collection'} is not a create/read/update/delete pattern`;
    else if (kind === 'list' && !listInfo(o.responseSchema)) reason = 'single-object response (not a list)';
    out.set(key(o), reason ? { reason } : { kind, coll, idParam: m?.[1] });
  }
  return out;
}

// ---------- deterministic seed data from a schema ----------
const { person, personField } = require('./person.js');
const PEOPLE = /user|person|employee|customer|contact|member|account|worker|student|owner|author|people/i;

const ROLES = ['Administrator', 'Manager', 'Employee', 'Helpdesk', 'Auditor'], GROUPS = ['Finance', 'HR', 'IT', 'Sales', 'Management'], CONTRACTS = ['Permanent', 'Fixed term', 'Temporary'];
// a plain "name" of something that is not a person: what it names follows from the owner (resource or parent property)
const namedBy = (owner, i) => /role/i.test(owner) ? ROLES[i % ROLES.length] : /group|team/i.test(owner) ? GROUPS[i % GROUPS.length] : /depart|afdeling/i.test(owner) ? person(i).dept
  : /job|title|function|position/i.test(owner) ? person(i).title : /contract/i.test(owner) ? CONTRACTS[i % CONTRACTS.length] : /cost/i.test(owner) ? `Cost center ${1000 + i}` : `${owner.replace(/s$/, '')} ${i + 1}`;
const day = (i, extra = 0) => new Date(Date.UTC(2024, 0, 1 + i * 7 + extra)).toISOString();

function gen(s, i, name, rname, depth = 0) {
  if (!s || depth > 5) return null;
  if (s.allOf) return gen(Object.assign({}, ...s.allOf.map((x) => x || {}), { allOf: undefined }), i, name, rname, depth);
  if (s.oneOf || s.anyOf) return gen((s.oneOf || s.anyOf)[0], i, name, rname, depth);
  const n = name || '', ofPerson = PEOPLE.test(rname.split('-').pop()), pf = personField(n, ofPerson, person(i));
  if (i === 0 && s.example !== undefined && pf === undefined) return s.example; // a spec example never replaces a personal value: "John Doe" would be the only odd row
  if (s.enum) return s.enum[i % s.enum.length];
  if (s.const !== undefined) return s.const;
  const type = s.type || (s.properties ? 'object' : s.items ? 'array' : 'string');
  switch (type) {
    case 'object': return Object.fromEntries(Object.entries(s.properties || {}).filter(([, v]) => !v?.writeOnly).map(([k, v]) => [k, gen(v, i, k, v?.type === 'object' || v?.properties || v?.items ? k : rname, depth + 1)]));
    case 'array': return [gen(s.items, i, n, rname, depth + 1), ...(i % 2 ? [gen(s.items, i + 1, n, rname, depth + 1)] : [])];
    case 'integer': return /id$/i.test(n) ? i + 1 : /hours/i.test(n) ? [40, 36, 32, 24][i % 4] : /sequence/i.test(n) ? 1 : 10 + i * 3;
    case 'number': return /percent/i.test(n) ? [100, 90, 80, 60][i % 4] : 10.5 + i;
    case 'boolean': return i % 5 !== 4; // most are active
    default: {
      let v;
      if (/birth|dob/i.test(n) && pf) v = s.format === 'date-time' ? pf + 'T00:00:00Z' : pf;
      else if (pf !== undefined && !['date', 'date-time', 'uuid', 'uri'].includes(s.format)) v = pf;
      else if (s.format === 'date-time') v = day(i, /end/i.test(n) ? 365 : 0);
      else if (s.format === 'date') v = day(i, /end/i.test(n) ? 365 : 0).slice(0, 10);
      else if (s.format === 'uuid') v = `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
      else if (s.format === 'email') v = person(i).email;
      else if (s.format === 'uri' || /url|link/i.test(n)) v = `https://example.com/${rname}/${i + 1}`;
      else if (/^(display)?name$/i.test(n)) v = namedBy(rname, i);
      else if (/^code$/i.test(n)) v = `${(rname || 'x').slice(0, 2).toUpperCase()}${100 + i}`;
      else if (/id$/i.test(n)) v = String(100000 + i);
      else v = `${n || 'value'}-${i + 1}`;
      return s.maxLength ? String(v).slice(0, s.maxLength) : v;
    }
  }
}

// ---------- catalog + selection -> endpoints.json ----------
function build(cat, { select = () => true, port, rows = 20 } = {}) {
  const cls = classify(cat.operations, cat.auth);
  const groups = new Map(), unsupported = [];
  for (const o of cat.operations) {
    if (!select(o)) continue;
    const c = cls.get(key(o));
    if (c.reason) { unsupported.push({ op: key(o), reason: c.reason }); continue; }
    if (!groups.has(c.coll)) groups.set(c.coll, { coll: c.coll, ops: [] });
    const g = groups.get(c.coll);
    g.ops.push({ ...o, kind: c.kind });
    if (c.idParam) g.idParam = c.idParam;
  }
  if (!groups.size) throw new Error('no selected operation fits the mock (nothing to build)');

  const names = new Set(), cfgs = new Map();
  for (const g of groups.values()) {
    const lits = g.coll.split('/').filter((s) => s && !s.startsWith('{'));
    let nm = g.coll.includes('{') ? lits.join('-') : lits.at(-1); if (names.has(nm)) nm = lits.join('-');
    names.add(nm); g.name = nm;
  }
  const primary = [...groups.values()].reduce((a, b) => (b.ops.length > a.ops.length ? b : a));
  for (const g of groups.values()) {
    const by = (k) => g.ops.find((o) => o.kind === k);
    const li = by('list') && listInfo(by('list').responseSchema) || {};
    const one = by('get')?.responseSchema || by('create')?.responseSchema, w = wrapOf(one);
    const item = (w ? w.inner : by('get')?.responseSchema) || li.item || (w ? null : one) || by('create')?.requestSchema || {};
    const props = Object.keys(item.properties || {});
    const ci = (x) => props.find((p) => p.toLowerCase() === String(x).toLowerCase());
    const idField = ci(g.idParam) || ci('id') || 'id'; // no id property in the schema: the mock adds one
    const q = by('list')?.query || [], has = (n) => q.find((x) => x.name === n);
    const pagination = has('offset') ? { type: 'offset', defaultLimit: has('limit')?.default || 100 }
      : has('page') ? { type: 'page', defaultLimit: (has('pageSize') || has('limit') || has('per_page'))?.default || 100 } : { type: 'none' };
    const n = g === primary ? rows : 3, seedRows = [];
    for (let i = 0; i < n; i++) {
      const r = gen(item, i, '', g.name) || {};
      if (typeof r !== 'object' || Array.isArray(r)) break;
      r[idField] ??= i + 1; seedRows.push(r);
    }
    cfgs.set(g, {
      name: g.name.replace(/s$/, ''), idField, ...(g.idParam && g.idParam !== 'id' && { idParam: g.idParam }),
      ...(li.listKey && { listKey: li.listKey, totalKey: li.totalKey || 'total' }), pagination,
      required: (by('create')?.requestSchema?.required) || [], seedRows,
      ...(w && { envelope: { dataKey: w.key, extra: Object.fromEntries(w.rest.map(([k, v]) => [k, gen(v, 0, k, g.name)])) } }),
    });
    g.bareList = !!w; // a list is already shaped by its own schema, so the single-item envelope must not wrap it again
  }
  const endpoints = [];
  for (const g of groups.values()) for (const o of g.ops) endpoints.push({
    action: `${g.name}: ${o.kind}`, method: o.method, path: o.path, op: o.kind, status: 'confirmed',
    ...(o.successStatus && { successStatus: o.successStatus }), ...(o.query?.length && { query: o.query }), ...(g !== primary && { resource: g.name }), ...(g.bareList && o.kind === 'list' && { bare: true }),
  });
  const cfg = {
    port, target: cat.title, basePath: cat.basePath || '', auth: cat.auth || { type: 'none' },
    resource: cfgs.get(primary), resources: Object.fromEntries([...groups.values()].filter((g) => g !== primary).map((g) => [g.name, cfgs.get(g)])), endpoints,
  };
  return { cfg, unsupported, primary: primary.name };
}

// ---------- CLI ----------
const slug = (s) => String(s).replace(/[^\w.-]+/g, '_');
function writeMock(cat, opts, outDir) {
  const r = build(cat, opts);
  const dir = outDir || path.join(__dirname, 'mocks', slug(cat.title));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'endpoints.json');
  fs.writeFileSync(file, JSON.stringify(r.cfg, null, 2));
  fs.writeFileSync(path.join(dir, 'catalog.json'), JSON.stringify(cat, null, 2)); // lets the edit view add endpoints later
  return { ...r, file };
}
const report = (r) => {
  console.log(`wrote ${r.file}: ${r.cfg.endpoints.length} endpoints, ${1 + Object.keys(r.cfg.resources).length} resources (main: ${r.primary}), auth ${r.cfg.auth.type}`);
  for (const u of r.unsupported) console.log(`  skipped ${u.op}: ${u.reason}`);
};

// a hand-edited endpoints.json must still be one the server can run
const OPS = ['list', 'get', 'create', 'update', 'setField', 'delete'];
function validate(cfg) {
  if (!cfg || typeof cfg !== 'object') return 'not a JSON object';
  if (!Array.isArray(cfg.endpoints) || !cfg.endpoints.length) return 'endpoints must be a non-empty array';
  if (!cfg.resource || typeof cfg.resource !== 'object') return 'resource (the main resource) is missing';
  if (cfg.port != null && !(Number.isInteger(cfg.port) && cfg.port > 0 && cfg.port < 65536)) return 'port must be a number between 1 and 65535';
  if (!['none', 'apikey', 'basic', 'bearer', 'oauth2'].includes((cfg.auth || { type: 'none' }).type)) return 'auth.type must be none, apikey, basic, bearer or oauth2';
  for (const [i, e] of cfg.endpoints.entries()) {
    const at = `endpoints[${i}]`;
    if (!/^(GET|POST|PUT|PATCH|DELETE)$/.test(e.method)) return at + ': method must be GET, POST, PUT, PATCH or DELETE';
    if (typeof e.path !== 'string' || !e.path.startsWith('/')) return at + ': path must start with /';
    if (!OPS.includes(e.op)) return at + ': op must be one of ' + OPS.join(', ');
    if (e.resource && !(cfg.resources || {})[e.resource]) return at + ': resource "' + e.resource + '" is not in resources';
  }
  try { require('./server.js').createMock(cfg); } catch (x) { return 'the server cannot load it: ' + x.message; }
  return null;
}

// Apply the edit view's endpoint selection to the edited config. Removing needs nothing; adding rebuilds from the catalog but keeps every
// resource (with its edited seed rows) that already exists, and the status and successStatus edits of endpoints that stay.
const inferMain = (cfg) => cfg.endpoints.find((e) => !e.resource)?.action?.split(':')[0];
function applySelection(cfg, keys, cat) {
  const have = new Map(cfg.endpoints.map((e) => [key(e), e]));
  if (![...keys].some((k) => !have.has(k))) return { ...cfg, endpoints: cfg.endpoints.filter((e) => keys.has(key(e))) };
  if (!cat) throw new Error('adding endpoints needs the spec: use "Load spec" on the Endpoints tab');
  const inCat = new Set(cat.operations.map(key)), fresh = build(cat, { select: (o) => keys.has(key(o)), port: cfg.port }).cfg;
  const oldMain = inferMain(cfg), old = { ...cfg.resources, ...(oldMain && { [oldMain]: cfg.resource }) }, keep = (n, c) => old[n] || c;
  const extras = cfg.endpoints.filter((e) => keys.has(key(e)) && !inCat.has(key(e))); // hand-added endpoints stay as they are
  return {
    ...cfg, resource: keep(inferMain(fresh), fresh.resource),
    resources: { ...Object.fromEntries(Object.entries(fresh.resources).map(([n, c]) => [n, keep(n, c)])), ...Object.fromEntries(extras.filter((e) => old[e.resource]).map((e) => [e.resource, old[e.resource]])) },
    endpoints: [...fresh.endpoints.map((e) => { const o = have.get(key(e)); return o ? { ...e, successStatus: o.successStatus ?? e.successStatus, status: o.status ?? e.status } : e; }), ...extras],
  };
}

// settings.json next to this file: the dashboard port, the address shown in links, and whether the animations are on
const SETTINGS_FILE = path.join(__dirname, 'settings.json');
const VERSION = (() => { try { return fs.readFileSync(path.join(__dirname, 'VERSION'), 'utf8').trim(); } catch { return ''; } })(); // shown in both UIs
const readSettings = () => { let s = {}; try { s = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); } catch { /* none yet: defaults */ } return { dashPort: +s.dashPort || 5099, host: s.host || 'localhost', fx: s.fx !== false }; };
const validSettings = (s) => !(Number.isInteger(s.dashPort) && s.dashPort >= 1024 && s.dashPort <= 65535) ? 'the port must be a whole number from 1024 to 65535' : !/^[A-Za-z0-9.-]+$/.test(s.host) ? 'the address may only hold letters, digits, dots and dashes' : typeof s.fx !== 'boolean' ? 'fx must be on or off' : null;
const portFree = (port) => new Promise((res) => { const s = require('net').createServer(); s.once('error', () => res(false)); s.listen(port, '127.0.0.1', () => s.close(() => res(true))); });
const pidFile = (f) => path.join(path.dirname(f), 'mock.pid'), logFile = (f) => path.join(path.dirname(f), 'mock.log');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function localSpec(p) { // a spec given as a URL is downloaded to a temp file first; a path is used as is
  p = String(p || '').trim().replace(/^"|"$/g, '');
  if (!/^https?:\/\//i.test(p)) return p;
  const sh = /^https?:\/\/app\.swaggerhub\.com\/apis(?:-docs)?\/([^/]+\/[^/]+\/[^/?#]+)/i.exec(p); // a SwaggerHub page link -> its API download
  const url = sh ? 'https://api.swaggerhub.com/apis/' + sh[1] : p;
  let res; try { res = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { accept: 'application/json, application/yaml, */*' } }); } catch (x) { throw new Error('could not download ' + url + ': ' + (x.cause?.code || x.message)); }
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  const text = await res.text(); if (text.length > 20e6) throw new Error('that file is over 20 MB');
  const dir = path.join(require('os').tmpdir(), 'stuntman-specs'); fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, slug(new URL(url).pathname.replace(/\.(json|ya?ml)$/i, '') || 'spec') + (/^\s*[{[]/.test(text) ? '.json' : '.yaml'));
  fs.writeFileSync(f, text); return f;
}

// start a mock as its own background process (so it keeps running when the caller exits); resolves once it answers
async function launch(f, port) {
  const out = fs.openSync(logFile(f), 'w');
  const child = require('child_process').spawn(process.execPath, [path.join(__dirname, 'stuntman.js'), 'serve', f, '--port', String(port)], { detached: true, stdio: ['ignore', out, out], windowsHide: true });
  child.unref(); fs.closeSync(out);
  fs.writeFileSync(pidFile(f), JSON.stringify({ pid: child.pid, port }));
  for (let t = 0; t < 50 && alive(child.pid); t++) { // wait until it answers
    await sleep(100);
    try { if ((await fetch(`http://127.0.0.1:${port}/_stuntman/state`, { signal: AbortSignal.timeout(500) })).ok) return; } catch { /* not yet */ }
  }
  try { process.kill(child.pid); } catch { /* already gone */ }
  fs.rmSync(pidFile(f), { force: true });
  const why = fs.readFileSync(logFile(f), 'utf8').trim().split('\n').slice(-2).join(' ');
  throw new Error('did not start: ' + (why || 'no answer on port ' + port));
}
// "up": build a mock from a spec (path or URL) with every endpoint, start it in the background, say how to reach it
async function up(o) {
  const cat = parse(await localSpec(o.spec)); if (o.title) cat.title = o.title; if (/^https?:\/\//i.test(o.spec)) cat.sourceUrl = o.spec; // remembered for "update from URL"
  const dir = path.join(o.root, 'mocks', slug(o.name || cat.title)), file = path.join(dir, 'endpoints.json');
  if (fs.existsSync(file) && !o.force) throw new Error(dir + ' already has a mock: add --force to replace it');
  try { const old = JSON.parse(fs.readFileSync(pidFile(file), 'utf8')); if (alive(old.pid)) process.kill(old.pid); } catch { /* none running */ }
  const used = new Set(); // ports the other mocks here are configured for
  for (const e of fs.existsSync(path.join(o.root, 'mocks')) ? fs.readdirSync(path.join(o.root, 'mocks')) : []) try { if (path.join(o.root, 'mocks', e) !== dir) used.add(JSON.parse(fs.readFileSync(path.join(o.root, 'mocks', e, 'endpoints.json'), 'utf8')).port); } catch { /* not a mock */ }
  let port = o.port || 5101; while (!o.port && used.has(port)) port++;
  const r = writeMock(cat, { port, rows: o.rows, select: () => true }, dir); report(r);
  await sleep(300); await launch(file, port);
  const a = r.cfg.auth, base = 'http://' + readSettings().host + ':' + port + (r.cfg.basePath || '');
  console.log(`running: ${base}   UI: http://${readSettings().host}:${port}/_stuntman`);
  console.log('auth: ' + ({ none: 'none', apikey: `header ${a.header || 'x-api-key'}: ${a.key}`, basic: `${a.username} / ${a.password}`, bearer: 'Bearer ' + a.token, oauth2: `token URL ${base}${a.tokenPath || '/oauth/token'}, client ${a.clientId} / ${a.clientSecret}` }[a.type]));
  console.log('stop it from the dashboard (node stuntman.js dash); it keeps running until then');
}

// ---------- dashboard: cards for the mocks under the root folder(s). Each mock runs as its own background process (pid file in its folder),
// so mocks keep running when the dashboard is closed and are found again when it is reopened. ----------
function dash(o) {
  const roots = o.roots;
  const DEFAULTS = new Set(['Basic-Example-Target-API', 'Basic-Example-Source-API']); // ship with the tool: cannot be deleted here
  const idOf = (f) => Buffer.from(f).toString('base64url');
  const scan = () => {
    const out = [];
    for (const r of roots) for (const d of [r, path.join(r, 'mocks')]) {
      let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
      for (const e of ents) { const f = path.join(d, e.name, 'endpoints.json'); if (e.isDirectory() && fs.existsSync(f)) out.push(path.resolve(f)); }
    }
    return [...new Set(out)];
  };
  const find = (id) => { const f = scan().find((x) => idOf(x) === id); if (!f) throw new Error('unknown mock'); return f; }; // only files the scan found, never an arbitrary path
  const readCfg = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
  const saveCfg = (f, cfg) => fs.writeFileSync(f, JSON.stringify(cfg, null, 2));
  const nameOf = (f) => path.basename(path.dirname(f));
  const catOf = (f) => { try { return JSON.parse(fs.readFileSync(path.join(path.dirname(f), 'catalog.json'), 'utf8')); } catch { return null; } };
  const mockFiles = ['endpoints.json', 'endpoints.json.bak', 'catalog.json', 'mock.pid', 'mock.log'];

  // --- processes ---
  const runInfo = (f) => { // { pid, port } while the mock's process lives
    try { const r = JSON.parse(fs.readFileSync(pidFile(f), 'utf8')); if (alive(r.pid)) return r; } catch { /* no pid file */ }
    fs.rmSync(pidFile(f), { force: true }); return null;
  };
  const mockUrl = (f, p) => `http://127.0.0.1:${runInfo(f).port}${p}`;
  const ask = async (f, p, init) => { const r = await fetch(mockUrl(f, p), { ...init, signal: AbortSignal.timeout(2000) }); return r.json(); };
  async function start(f, port) {
    if (runInfo(f)) throw new Error('already running');
    const cfg = readCfg(f); port = +port || cfg.port;
    if (!port) throw new Error('no port');
    const bad = validate(cfg); if (bad) throw new Error(bad);
    for (const x of scan()) { const r = x !== f && runInfo(x); if (r && r.port === port) throw new Error(`port ${port} is used by ${nameOf(x)}`); }
    await launch(f, port); if (port !== cfg.port) saveCfg(f, { ...cfg, port });
  }
  async function stop(f) {
    const r = runInfo(f); if (!r) return;
    try { process.kill(r.pid); } catch { /* gone */ }
    fs.rmSync(pidFile(f), { force: true });
    for (let t = 0; t < 20 && alive(r.pid); t++) await sleep(50);
  }

  async function list() {
    const all = scan(), ports = {};
    for (const f of all) try { const p = runInfo(f)?.port || readCfg(f).port; (ports[p] ||= []).push(f); } catch { /* shown as an error card */ }
    return Promise.all(all.map(async (f) => {
      const base = { id: idOf(f), name: nameOf(f), file: f, protected: DEFAULTS.has(nameOf(f)) };
      let cfg; try { cfg = readCfg(f); } catch { return { ...base, error: 'endpoints.json is not valid JSON' }; }
      const run = runInfo(f); let st, last, ok = true;
      if (run) try {
        st = await ask(f, '/_stuntman/state'); const lg = await ask(f, '/_stuntman/log'); last = lg.at(-1);
      } catch { ok = false; }
      const port = run?.port || cfg.port;
      return { ...base, target: cfg.target, port, basePath: cfg.basePath || '', auth: cfg.auth?.type || 'none', endpoints: cfg.endpoints.length, autostart: !!cfg.autostart,
        resources: 1 + Object.keys(cfg.resources || {}).length, running: !!run, responding: ok, clash: (ports[port] || []).length > 1, counts: st?.counts,
        calls: st && st.endpoints.reduce((a, e) => a + e.hits, 0), last: last && { method: last.method, path: last.path, status: last.status } };
    }));
  }
  const freePort = () => { const used = new Set(scan().map((f) => { try { return runInfo(f)?.port || readCfg(f).port; } catch { return 0; } })); let p = 5101; while (used.has(p)) p++; return p; };
  const uniqueDir = (base) => { let n = slug(base), i = 2; const dir = (x) => path.join(roots[0], 'mocks', x); while (fs.existsSync(dir(n))) n = slug(base) + '-' + i++; return dir(n); };
  const specDiff = (a, b) => { // what a newer spec changed: operations added, removed, or with another response/request shape
    const m = (c) => new Map(c.operations.map((x) => [key(x), JSON.stringify([x.requestSchema, x.responseSchema, x.successStatus])]));
    const A = m(a), B = m(b);
    return { added: [...B.keys()].filter((k) => !A.has(k)), removed: [...A.keys()].filter((k) => !B.has(k)), changed: [...B.keys()].filter((k) => A.has(k) && A.get(k) !== B.get(k)) };
  };
  const sample = (cfg, port) => { // a PowerShell call that works against this mock
    const base = `http://${readSettings().host}:${port}${cfg.basePath || ''}`, a = cfg.auth || { type: 'none' };
    const ep = cfg.endpoints.find((e) => e.op === 'list' && !e.path.includes('{')) || cfg.endpoints.find((e) => e.method === 'GET') || cfg.endpoints[0], url = base + ep.path;
    const call = (h) => `Invoke-RestMethod '${url}'${h ? ' -Headers ' + h : ''}`;
    if (a.type === 'apikey') return call(`@{ '${a.header || 'x-api-key'}' = '${a.key}' }`);
    if (a.type === 'basic') return `$h = @{ Authorization = 'Basic ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('${a.username}:${a.password}')) }\n` + call('$h');
    if (a.type === 'bearer') return call(`@{ Authorization = 'Bearer ${a.token}' }`);
    if (a.type === 'oauth2') return `$t = (Invoke-RestMethod -Method Post -Uri '${base}${a.tokenPath || '/oauth/token'}' -Body @{ client_id = '${a.clientId}'; client_secret = '${a.clientSecret}' }).access_token\n` + call('@{ Authorization = "Bearer $t" }');
    return call();
  };

  const json = (rs, s, b) => { rs.writeHead(s, { 'content-type': 'application/json' }); rs.end(JSON.stringify(b)); };
  const srv = http.createServer((req, rs) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', async () => {
      try {
        const u = new URL(req.url, 'http://x'), p = u.pathname, body = b ? JSON.parse(b) : {};
        if (req.method === 'GET' && p === '/') return (rs.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }), rs.end(fs.readFileSync(path.join(__dirname, 'dash.html'))));
        if (req.method === 'GET' && /^\/(logo-96\.png|favicon\.ico|favicon-32\.png|apple-touch-icon\.png)$/.test(p)) return (rs.writeHead(200, { 'content-type': p.endsWith('.ico') ? 'image/x-icon' : 'image/png', 'cache-control': 'max-age=3600' }), rs.end(fs.readFileSync(path.join(__dirname, p.slice(1)))));
        if (req.method === 'GET' && p === '/api/mocks') return json(rs, 200, { roots, port: o.port, spec: o.spec || null, host: readSettings().host, fx: readSettings().fx, version: VERSION, mocks: await list() });
        if (req.method === 'POST' && (p === '/api/startall' || p === '/api/stopall')) {
          const failed = [];
          for (const f of scan()) try { if (p === '/api/startall') { if (!runInfo(f)) await start(f); } else await stop(f); } catch (x) { failed.push({ name: nameOf(f), error: x.message }); }
          return json(rs, 200, { failed });
        }
        if (req.method === 'POST' && p === '/api/import') { // a mock exported from another dashboard: { stuntman, name, endpoints, catalog }
          const d = body.data || {}, bad = validate(d.endpoints); if (bad) return json(rs, 400, { error: 'not a Stuntman export: ' + bad });
          const dir = path.join(roots[0], 'mocks', slug(body.name || d.name || d.endpoints.target)), f = path.resolve(dir, 'endpoints.json');
          if (fs.existsSync(f) && !body.overwrite) return json(rs, 409, { error: `${nameOf(f)} already exists` });
          await stop(f); fs.mkdirSync(dir, { recursive: true });
          const cfg = { ...d.endpoints }; delete cfg.autostart;
          if (scan().some((x) => x !== f && (runInfo(x)?.port || readCfg(x).port) === cfg.port)) cfg.port = freePort();
          saveCfg(f, cfg); if (d.catalog) fs.writeFileSync(path.join(dir, 'catalog.json'), JSON.stringify(d.catalog, null, 2));
          return json(rs, 200, { ok: true });
        }
        if (p === '/api/readme' && req.method === 'GET') return json(rs, 200, { readme: fs.readFileSync(path.join(__dirname, 'README.md'), 'utf8'), changelog: fs.readFileSync(path.join(__dirname, 'CHANGELOG.md'), 'utf8'), version: VERSION });
        if (p === '/api/settings' && req.method === 'GET') return json(rs, 200, { settings: readSettings(), port: o.port });
        if (p === '/api/settings' && req.method === 'POST') { // the dashboard moves to a new port by itself
          const next = { ...readSettings(), ...body }, bad = validSettings(next); if (bad) return json(rs, 400, { error: bad });
          const moved = next.dashPort !== o.port; if (moved && !(await portFree(next.dashPort))) return json(rs, 400, { error: `port ${next.dashPort} is in use` });
          fs.writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2)); json(rs, 200, { ok: true, settings: next, moved });
          if (moved) { o.port = next.dashPort; srv.close(() => srv.listen(o.port, '127.0.0.1')); }
          return;
        }
        let m = /^\/api\/mocks\/([\w-]+)$/.exec(p);
        if (req.method === 'DELETE' && m) { // remove only the files a mock consists of, then the folder if that leaves it empty
          const f = find(m[1]), dir = path.dirname(f);
          if (DEFAULTS.has(nameOf(f))) return json(rs, 403, { error: 'the default mocks cannot be deleted' });
          await stop(f);
          for (const n of mockFiles) fs.rmSync(path.join(dir, n), { force: true });
          try { fs.rmdirSync(dir); } catch { /* other files in it: leave the folder */ }
          return json(rs, 200, { ok: true });
        }
        m = /^\/api\/mocks\/([\w-]+)\/(start|stop|reset|autostart|duplicate|export|log|fault|clearfaults|connect)$/.exec(p);
        if (m) {
          const f = find(m[1]), act = m[2];
          if (act === 'start') await start(f, body.port);
          else if (act === 'stop') await stop(f);
          else if (act === 'reset') { if (runInfo(f)) await ask(f, '/_stuntman/reset', { method: 'POST', body: '{}' }); }
          else if (act === 'autostart') { const cfg = readCfg(f); if (body.on) cfg.autostart = true; else delete cfg.autostart; saveCfg(f, cfg); }
          else if (act === 'duplicate') {
            const cfg = readCfg(f), dir = uniqueDir(nameOf(f) + '-copy'); fs.mkdirSync(dir, { recursive: true });
            delete cfg.autostart; cfg.port = freePort(); cfg.target = cfg.target + ' (copy)'; saveCfg(path.join(dir, 'endpoints.json'), cfg);
            if (catOf(f)) fs.copyFileSync(path.join(path.dirname(f), 'catalog.json'), path.join(dir, 'catalog.json'));
          } else if (act === 'export') {
            rs.writeHead(200, { 'content-type': 'application/json', 'content-disposition': `attachment; filename="${nameOf(f)}.stuntman.json"` });
            return rs.end(JSON.stringify({ stuntman: 1, name: nameOf(f), endpoints: readCfg(f), catalog: catOf(f) }, null, 2));
          } else if (act === 'log') return json(rs, 200, runInfo(f) ? await ask(f, '/_stuntman/log') : []);
          else if (act === 'fault') await ask(f, '/_stuntman/fault', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
          else if (act === 'clearfaults') await ask(f, '/_stuntman/faults', { method: 'DELETE' });
          else if (act === 'connect') {
            const cfg = readCfg(f), port = runInfo(f)?.port || cfg.port, a = cfg.auth || { type: 'none' }, base = `http://${readSettings().host}:${port}${cfg.basePath || ''}`;
            const rows = [['Base URL', base]];
            if (a.type === 'oauth2') rows.push(['Token URL', base + (a.tokenPath || '/oauth/token')], ['Client id', a.clientId], ['Client secret', a.clientSecret]);
            if (a.type === 'basic') rows.push(['Username', a.username], ['Password', a.password]);
            if (a.type === 'bearer') rows.push(['Bearer token', a.token]);
            if (a.type === 'apikey') rows.push(['Header', a.header || 'x-api-key'], ['API key', a.key]);
            return json(rs, 200, { auth: a.type, rows, sample: sample(cfg, port) });
          }
          return json(rs, 200, { ok: true });
        }
        const editData = (f) => { // the config plus every operation of the spec (when its catalog was kept), for the edit view
          const cfg = readCfg(f), cat = catOf(f), cls = cat && classify(cat.operations, cat.auth);
          const ops = (cat?.operations || []).map((x) => ({ key: key(x), method: x.method, path: x.path, tag: x.tag || x.path.split('/').filter(Boolean)[0] || '/', summary: x.summary, status: x.successStatus, reason: cls.get(key(x)).reason }));
          return { cfg, ops, hasSpec: !!cat, sourceUrl: cat?.sourceUrl };
        };
        m = /^\/api\/mocks\/([\w-]+)\/(edit|config|catalog)$/.exec(p);
        if (m && m[2] === 'edit' && req.method === 'GET') return json(rs, 200, editData(find(m[1])));
        if (m && m[2] === 'catalog' && req.method === 'POST') { // attach (or replace) the spec of an existing mock, and say what a replacement changed
          const f = find(m[1]), old = catOf(f), cat = parse(await localSpec(body.path)); if (/^https?:\/\//i.test(String(body.path).trim())) cat.sourceUrl = String(body.path).trim();
          fs.writeFileSync(path.join(path.dirname(f), 'catalog.json'), JSON.stringify(cat, null, 2));
          return json(rs, 200, { ...editData(f), diff: old ? specDiff(old, cat) : null });
        }
        if (m && m[2] === 'config' && req.method === 'POST') { // edit endpoints.json: validate, keep the previous version as .bak, restart a running mock on the new file
          const f = find(m[1]); let cfg;
          if (body.cfg) cfg = applySelection(body.cfg, new Set(body.keys), catOf(f));
          else try { cfg = JSON.parse(body.text); } catch (x) { return json(rs, 400, { error: 'invalid JSON: ' + x.message }); }
          const bad = validate(cfg); if (bad) return json(rs, 400, { error: bad });
          const was = runInfo(f); await stop(f);
          fs.copyFileSync(f, f + '.bak'); saveCfg(f, cfg);
          if (was) try { await start(f); } catch (x) { return json(rs, 400, { error: 'saved, but the mock did not restart: ' + x.message }); }
          return json(rs, 200, { ok: true, restarted: !!was });
        }
        if (req.method === 'POST' && p === '/api/upload') { // a spec picked with the browser's file dialog: keep a copy, the page then loads it by that path
          const name = path.basename(String(body.name || '')), dir = path.join(require('os').tmpdir(), 'stuntman-specs');
          if (/\.(pdf|docx?)$/i.test(name)) return json(rs, 400, { error: 'PDF and Word need a catalog.json first: ask Claude (/stuntman) to extract one, then load that file.' });
          if (!/\.(json|ya?ml)$/i.test(name)) return json(rs, 400, { error: 'pick a .json, .yaml or .yml file' });
          fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, name); fs.writeFileSync(f, String(body.text));
          return json(rs, 200, { path: f });
        }
        if (req.method === 'POST' && p === '/api/spec') { // load a spec from a path on this machine
          if (/\.(pdf|docx?)$/i.test(body.path || '')) return json(rs, 400, { error: 'PDF and Word need a catalog.json first: ask Claude (/stuntman) to extract one, then load that file.' });
          const cat = parse(await localSpec(body.path)), cls = classify(cat.operations, cat.auth);
          return json(rs, 200, { title: cat.title, basePath: cat.basePath, auth: cat.auth?.type, notes: cat.notes || [], operations: cat.operations.map((x) => ({
            key: key(x), method: x.method, path: x.path, tag: x.tag || x.path.split('/').filter(Boolean)[0] || '/', summary: x.summary, reason: cls.get(key(x)).reason })) });
        }
        if (req.method === 'POST' && p === '/api/build') {
          const cat = parse(await localSpec(body.path)), keys = new Set(body.keys); if (/^https?:\/\//i.test(String(body.path).trim())) cat.sourceUrl = String(body.path).trim();
          const dir = path.join(roots[0], 'mocks', slug(body.name || cat.title)), f = path.resolve(dir, 'endpoints.json');
          if (fs.existsSync(f) && !body.overwrite) return json(rs, 409, { error: `${dir} already has a mock` });
          await stop(f);
          const r = writeMock(cat, { select: (x) => keys.has(key(x)), port: +body.port, rows: o.rows }, dir);
          if (body.start) await start(f);
          return json(rs, 200, { endpoints: r.cfg.endpoints.length, unsupported: r.unsupported });
        }
        json(rs, 404, { error: 'not found' });
      } catch (e) { json(rs, 400, { error: e.message }); }
    });
  });
  srv.listen(o.port, '127.0.0.1', () => { // the dashboard itself is local only
    const url = `http://localhost:${o.port}/`;
    console.log(`stuntman dashboard on ${url}  (roots: ${roots.join(', ')}; mocks run on their own and keep running when this stops)`);
    for (const f of scan()) try { if (readCfg(f).autostart && !runInfo(f)) start(f).catch((x) => console.log(`autostart ${nameOf(f)}: ${x.message}`)); } catch { /* shown as an error card */ }
    const { exec } = require('child_process');
    if (!o.noOpen) exec(process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`);
  });
}

function main(argv) {
  const [cmd, file, ...rest0] = argv;
  const rest = cmd === 'dash' ? argv.slice(1) : rest0; // dash has no file argument
  const opt = (n) => { const i = rest.indexOf('--' + n); return i >= 0 ? rest[i + 1] : undefined; };
  const many = (n) => rest.flatMap((a, i) => (a === '--' + n ? [rest[i + 1]] : []));
  if (!['parse', 'build', 'dash', 'serve', 'up'].includes(cmd) || (cmd !== 'dash' && !file)) {
    console.error('usage: stuntman up <spec or URL> [--port N] [--name n] [--title t] [--rows N] [--root dir] [--force]   (build with every endpoint and start in the background)\n     stuntman dash   [--root dir]... (default: this skill folder, mocks live in its mocks/) [--dash-port 5099] [--spec <spec>] [--no-open]   (cards for every <root>/mocks/*/endpoints.json, start/stop, new mock from a spec)\n       stuntman parse  <spec> [--out catalog.json]\n       stuntman build  <spec|catalog> --port N [--out dir] [--title name] [--include re]... [--exclude re]... [--rows 20]\n       stuntman serve  <endpoints.json> [--port N]\n(re = regex tested on "METHOD /path")');
    process.exit(1);
  }
  if (cmd === 'dash') return dash({ roots: (many('root').length ? many('root') : [__dirname]).map((r) => path.resolve(r)), port: +opt('dash-port') || readSettings().dashPort, spec: opt('spec') && path.resolve(opt('spec')), rows: +opt('rows') || 20, noOpen: rest.includes('--no-open') });
  if (cmd === 'up') return up({ spec: file, root: path.resolve(opt('root') || __dirname), port: +opt('port') || 0, rows: +opt('rows') || 20, title: opt('title'), name: opt('name'), force: rest.includes('--force') }).catch((e) => { console.error('stuntman: ' + e.message); process.exit(1); });
  if (cmd === 'serve') {
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8')), port = +opt('port') || cfg.port;
    if (!port) { console.error('no port: pass --port N'); process.exit(1); }
    return require('./server.js').createMock(cfg, { file: path.resolve(file) }).server.listen(port, () => console.log(`stuntman: ${cfg.target} on http://localhost:${port}${cfg.basePath || ''}  (UI: /_stuntman)`));
  }
  const cat = parse(file);
  if (opt('title')) cat.title = opt('title'); // the name shown on the card
  const common = { port: +opt('port') || undefined, rows: +opt('rows') || 20 };
  if (cmd === 'parse') {
    const out = opt('out');
    if (out) fs.writeFileSync(out, JSON.stringify(cat, null, 2)); else console.log(JSON.stringify(cat, null, 2));
    return;
  }
  if (!common.port) { console.error('--port N is required (the port the mock will listen on)'); process.exit(1); }
  const rx = (n) => many(n).map((r) => new RegExp(r, 'i')), inc = rx('include'), exc = rx('exclude');
  const select = (o) => (!inc.length || inc.some((r) => r.test(key(o)))) && !exc.some((r) => r.test(key(o)));
  report(writeMock(cat, { ...common, select }, opt('out')));
}

module.exports = { parse, classify, build, gen, validate, readSettings, validSettings };
if (require.main === module) try { main(process.argv.slice(2)); } catch (e) { console.error('stuntman: ' + e.message); process.exit(1); }
