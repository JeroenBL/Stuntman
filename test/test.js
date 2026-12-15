// self-check: node test/test.js  (builds a mock from sample.yaml, boots it, calls it)
const assert = require('assert'), path = require('path');
const { parse, build } = require('../stuntman.js');
const { createMock } = require('../server.js');
(async () => {
  const cat = parse(path.join(__dirname, 'sample.yaml'));
  assert.equal(cat.basePath, '/v2'); assert.equal(cat.auth.type, 'oauth2'); assert.equal(cat.auth.tokenPath, '/oauth/token');
  const { cfg, unsupported, primary } = build(cat, { port: 0, select: (o) => o.path !== '/roles' || o.method === 'GET' });
  assert.equal(primary, 'users'); assert.equal(cfg.resource.listKey, 'items'); assert.equal(cfg.resource.pagination.type, 'offset');
  assert.equal(cfg.resource.idParam, 'userId'); assert.deepEqual(cfg.resource.required, ['userName']);
  assert.equal(cfg.resource.seedRows.length, 20); assert.equal(cfg.resources.roles.seedRows.length, 3);
  assert.deepEqual(unsupported.map((u) => u.op), ['POST /users/{userId}/enable']);
  const d = createMock(cfg); await new Promise((r) => d.server.listen(0, r));
  const b = `http://127.0.0.1:${d.server.address().port}/v2`;
  assert.equal((await fetch(b + '/users')).status, 401);
  const tok = (await (await fetch(b + '/oauth/token', { method: 'POST', headers: { authorization: 'Basic ' + Buffer.from('stuntman:stuntman-secret').toString('base64') } })).json()).access_token;
  const h = { authorization: 'Bearer ' + tok, 'content-type': 'application/json' };
  const l = await (await fetch(b + '/users?limit=5', { headers: h })).json(); assert.equal(l.items.length, 5); assert.equal(l.total, 20);
  assert.equal((await fetch(b + '/users/3', { headers: h })).status, 200);
  const q = async (qs) => (await (await fetch(b + '/users?' + qs, { headers: h })).json()).items; // query parameters
  const all = await q(''), srt = await q('sort=-userName&limit=3'); assert.equal(srt.length, 3); assert.ok(srt[0].userName >= srt[1].userName);
  assert.equal((await q('filter=' + encodeURIComponent('userName sw "' + all[0].userName.slice(0, 3) + '" and userName pr'))).every((u) => u.userName.startsWith(all[0].userName.slice(0, 3))), true);
  assert.equal((await q('userName__contains=' + all[1].userName.slice(2, 6))).some((u) => u.userName === all[1].userName), true);
  assert.equal((await q('startIndex=2&count=2')).length, 2); assert.deepEqual(Object.keys((await q('fields=userName&limit=1'))[0]), ['userName']);
  assert.equal((await fetch(b + '/users', { method: 'POST', headers: h, body: '{}' })).status, 400);
  const c = await fetch(b + '/users', { method: 'POST', headers: h, body: '{"userName":"x"}' }); assert.equal(c.status, 201);
  assert.equal((await (await fetch(b + '/roles', { headers: h })).json()).length, 3);
  // failures: always-on (times null), by method, a chance, removal by position, and latency
  const ctl = (m, p, body) => fetch(b.replace(/\/v2$/, '') + '/_stuntman/' + p, { method: m, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  await ctl('POST', 'fault', { status: 503, method: 'GET', path: '/roles', times: null });
  for (let k = 0; k < 3; k++) assert.equal((await fetch(b + '/roles', { headers: h })).status, 503);
  assert.equal((await fetch(b + '/users/3', { headers: h })).status, 200, 'other paths are not hit');
  await ctl('DELETE', 'fault?i=0'); assert.equal((await fetch(b + '/roles', { headers: h })).status, 200);
  await ctl('POST', 'fault', { status: 500, rate: 0.0001, times: null }); // practically never
  assert.equal((await fetch(b + '/roles', { headers: h })).status, 200); await ctl('DELETE', 'faults');
  await ctl('POST', 'latency', { ms: 150 }); const t0 = Date.now(); await fetch(b + '/roles', { headers: h }); assert.ok(Date.now() - t0 >= 140, 'latency applies');
  await ctl('POST', 'latency', { ms: 0 });
  // data edited directly: upsert and delete a record
  const up = await (await ctl('POST', 'row?resource=roles', { row: { name: 'Direct role' } })).json(); assert.ok(up.id, 'new id'); assert.equal(up.name, 'Direct role');
  assert.equal((await (await fetch(b + '/roles', { headers: h })).json()).length, 4);
  await ctl('POST', 'row?resource=roles', { row: { ...up, name: 'Renamed' } });
  assert.ok((await (await fetch(b + '/roles', { headers: h })).json()).some((r) => r.name === 'Renamed'));
  assert.equal((await ctl('DELETE', 'row?resource=roles&id=' + up.id)).status, 200); assert.equal((await ctl('DELETE', 'row?resource=roles&id=' + up.id)).status, 404);
  assert.equal((await (await fetch(b + '/roles', { headers: h })).json()).length, 3);
  // changes since the baseline: created, updated and deleted records
  await ctl('POST', 'baseline'); assert.equal((await (await ctl('GET', 'changes')).json()).count, 0);
  await fetch(b + '/users', { method: 'POST', headers: h, body: '{"userName":"chg1"}' }); await fetch(b + '/users/3', { method: 'DELETE', headers: h });
  const rl0 = (await (await fetch(b + '/roles', { headers: h })).json())[0]; await ctl('POST', 'row?resource=roles', { row: { ...rl0, name: 'Zed' } });
  const ch = await (await ctl('GET', 'changes')).json(), mainCh = Object.values(ch.resources).find((o) => o.created.length);
  assert.equal(mainCh.created.length, 1); assert.equal(mainCh.deleted.length, 1);
  assert.deepEqual(ch.resources.roles.updated[0].fields.map((f) => [f.field, f.after]), [['name', 'Zed']]); assert.equal(ch.count, 3);
  // expected calls
  await ctl('POST', 'expect', { list: [{ key: 'GET /roles', min: 1 }, { key: 'GET /users', max: 0 }] });
  assert.deepEqual((await (await ctl('GET', 'expect')).json()).map((x) => x.ok), [true, false]);
  // rate limit and paging, live
  await ctl('POST', 'limits', { rateLimit: { limit: 2, windowSec: 60 } });
  assert.deepEqual([1, 2, 3].map(() => 0) && (await Promise.all([1, 2, 3].map(async () => (await fetch(b + '/roles', { headers: h })).status))).sort(), [200, 200, 429]);
  await ctl('POST', 'limits', { rateLimit: null }); assert.equal((await fetch(b + '/roles', { headers: h })).status, 200);
  await ctl('POST', 'limits', { paging: { resource: 'roles', type: 'offset', defaultLimit: 2 } }); assert.equal((await (await fetch(b + '/roles', { headers: h })).json()).length, 2);
  assert.equal((await ctl('POST', 'limits', { paging: { resource: 'roles', type: 'weird' } })).status, 400);
  await ctl('POST', 'limits', { paging: { resource: 'roles', type: 'none', defaultLimit: 10 } });
  // token expiry: a token lives ttl seconds; revoke ends all of them
  const login = async () => (await (await fetch(b + '/oauth/token', { method: 'POST', headers: { authorization: 'Basic ' + Buffer.from('stuntman:stuntman-secret').toString('base64') } })).json());
  await ctl('POST', 'tokens', { ttl: 1 }); const tk = await login(); assert.equal(tk.expires_in, 1);
  const hh = { authorization: 'Bearer ' + tk.access_token };
  assert.equal((await fetch(b + '/roles', { headers: hh })).status, 200);
  await new Promise((r) => setTimeout(r, 1200)); assert.equal((await fetch(b + '/roles', { headers: hh })).status, 401, 'expired');
  await ctl('POST', 'tokens', { ttl: 0 }); const tk2 = await login(); assert.equal((await fetch(b + '/roles', { headers: { authorization: 'Bearer ' + tk2.access_token } })).status, 200);
  await ctl('POST', 'tokens', { revoke: true }); assert.equal((await fetch(b + '/roles', { headers: { authorization: 'Bearer ' + tk2.access_token } })).status, 401, 'revoked');
  d.server.close(); console.log('ok');
})().catch((e) => { console.error(e); process.exit(1); });
// validate(): the guard behind the dashboard's edit view
const { validate } = require('../stuntman.js');
(() => {
  const cfg = build(parse(path.join(__dirname, 'sample.yaml')), { port: 5000 }).cfg;
  assert.equal(validate(cfg), null);
  assert.match(validate({ ...cfg, port: 99999 }), /port/);
  assert.match(validate({ ...cfg, endpoints: [{ method: 'GET', path: 'x', op: 'list' }] }), /path/);
  assert.match(validate({ ...cfg, endpoints: [{ method: 'GET', path: '/x', op: 'list', resource: 'nope' }] }), /resources/);
  assert.match(validate({ ...cfg, auth: { type: 'magic' } }), /auth/);
  console.log('validate ok');
})();
// person data: unique, European names with umlauts and accents, ASCII e-mail, no Cyrillic
(() => {
  const { person } = require('../person.js'), ps = Array.from({ length: 20 }, (_, i) => person(i));
  assert.equal(new Set(ps.map((p) => p.email)).size, 20);
  assert.ok(ps.filter((p) => /[^\x00-\x7F]/.test(p.display)).length >= 8, 'enough names with umlauts or accents');
  assert.ok(ps.every((p) => !/[\u0400-\u04FF]/.test(p.display + p.city + p.street)), 'no Cyrillic');
  assert.ok(ps.every((p) => /^[a-z0-9.]+@example\.com$/.test(p.email)));
  console.log('person ok');
})();
// settings: defaults and validation
(() => {
  const { readSettings, validSettings } = require('../stuntman.js'), d = { dashPort: 5099, host: 'localhost', fx: true };
  assert.equal(validSettings(d), null); assert.ok(validSettings({ ...d, dashPort: 80 })); assert.ok(validSettings({ ...d, host: 'a b' })); assert.ok(validSettings({ ...d, fx: 'yes' }));
  assert.equal(typeof readSettings().dashPort, 'number');
  console.log('settings ok');
})();
