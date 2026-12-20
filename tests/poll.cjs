const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const settle = async () => { for (let i = 0; i < 15; i++) await new Promise(resolve => setImmediate(resolve)); };
async function waitFor(condition) {
  const deadline = Date.now() + 10000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, 'Timed out waiting for asynchronous worker progress');
    await new Promise(resolve => setTimeout(resolve, 2));
  }
}
const review = { url: 'chrome-extension://synthetic/review.html?id=synthetic' };
const options = { url: 'chrome-extension://synthetic/options.html' };
function worker(saved = new Map()) {
  let clock = 1000000, message, connect;
  const requests = [], states = new Map();
  const context = vm.createContext({
    crypto: webcrypto, TextEncoder, URL, AbortSignal, Headers, structuredClone,
    Date: class extends Date { static now() { return clock; } },
    setTimeout: (fn, ms) => { clock += ms || 0; queueMicrotask(fn); },
    PM_DB: { get: async key => structuredClone(saved.get(key)), set: async (key, value) => saved.set(key, structuredClone(value)),
      delete: async key => saved.delete(key) },
    chrome: { runtime: { getURL: p => 'chrome-extension://synthetic/' + p,
      onMessage: { addListener: fn => { message = fn; } }, onConnect: { addListener: fn => { connect = fn; } } },
      permissions: { contains: async () => true } },
  });
  for (const file of ['social-common.js', 'diagnostics.js', 'social-worker.js']) {
    vm.runInContext(fs.readFileSync('extension/' + file, 'utf8'), context);
  }
  const bodyFor = ids => ids.map(id => states.get(id));
  const respond = (ids, full) => ({ ok: true, status: 200, headers: new Headers(), json: async () => ({
    results: bodyFor(ids).map(check => full ? check : { id: check.id, status: check.status }).reverse(),
  }) });
  context.fetch = async (url, init) => {
    requests.push({ url, init, at: clock });
    const body = JSON.parse(init.body);
    return respond(body.ids, body.include_results);
  };
  const send = (msg, sender = review) => new Promise(resolve => message(msg, sender, resolve));
  const attach = (id, client = 'client') => {
    let close;
    connect({ name: 'pm-review:' + id + ':' + client, sender: review, onDisconnect: { addListener: fn => { close = fn; } } });
    return close;
  };
  async function seed(count) {
    saved.set('config', { url: 'https://api.example.test/', key: 'SYNTHETIC_KEY' });
    vm.runInContext('globalThis.binding = scBinding({url:"https://api.example.test/", key:"SYNTHETIC_KEY"})', context);
    const id = webcrypto.randomUUID();
    const jobs = Array.from({ length: count }, (_, i) => {
      const query = { platform: 'instagram', identifier_type: 'username', identifier: 'synthetic_' + i };
      const check = { id: webcrypto.randomUUID(), status: 'pending', query, result: null, screenshot: null };
      states.set(check.id, structuredClone(check));
      return { key: webcrypto.randomUUID(), query, check };
    });
    saved.set('package:' + id, { id, binding: await context.binding, entries: [{ bidId: '42', status: '2', jobs }] });
    attach(id);
    return id;
  }
  const poll = (id, extra = {}) => send({ action: 'sc-poll', id, client: 'client', manual: false, ...extra });
  return { context, saved, requests, states, respond, seed, send, poll, attach,
    pack: id => saved.get('package:' + id), advance: ms => { clock += ms; } };
}
const platforms = ['instagram', 'facebook', 'x', 'tiktok', 'reddit', 'gmail', 'linkedin', 'youtube'];
function platformChecks(w, id, selected) {
  const jobs = w.pack(id).entries[0].jobs;
  for (const [i, job] of jobs.entries()) {
    const platform = selected[i % selected.length];
    const query = platform === 'gmail' ? { platform, identifier_type: 'email', identifier: `synthetic${i}@gmail.com` } :
      platform === 'linkedin' ? { platform, identifier_type: 'url', identifier: `https://www.linkedin.com/in/synthetic-${i}/` } :
      ['facebook', 'tiktok'].includes(platform) ? { platform, identifier_type: 'id', identifier: String(100000 + i) } :
      { platform, identifier_type: 'username', identifier: `synthetic_${i}` };
    const actualQuery = platform === 'linkedin' ? { platform, identifier_type: 'username', identifier: `synthetic-${i}` } : query;
    job.query = query;
    job.check.query = actualQuery;
    const status = i < 45 ? ['found', 'not_found', 'unavailable', 'failed'][i % 4] : 'pending';
    w.states.set(job.check.id, { ...job.check, status, result: status === 'found' ? { data: { followers: 0, friends: null } } : null,
      screenshot: platform !== 'gmail' && status === 'not_found' ? { url: 'https://images.example.test/synthetic.png' } : null,
      ...(platform === 'gmail' ? { gmail: { status: {
        found: 'active', not_found: 'not_found', unavailable: 'phone_verification_required', failed: 'check_error', pending: null,
      }[status] } } : {}),
    });
  }
  return jobs.map(j => j.key);
}

for (const platform of platforms) {
  test(`bulk polling is platform-independent: ${platform}, 205 checks, bounded groups and no individual polling`, async () => {
    const w = worker(), id = await w.seed(205), keys = platformChecks(w, id, [platform]);
    assert.equal((await w.poll(id)).ok, true, platform);
    const bodies = w.requests.map(r => JSON.parse(r.init.body));
    assert.deepEqual(bodies.filter(b => !b.include_results).map(b => b.ids.length).sort((a, b) => a - b), [5, 200]);
    assert.deepEqual(bodies.filter(b => b.include_results).map(b => b.ids.length).sort((a, b) => a - b), [5, 20, 20]);
    assert.equal(w.requests.length, 5, `${platform}: five bulk calls instead of 205 separate reads`);
    const jobs = w.pack(id).entries[0].jobs;
    for (const job of jobs) {
      assert.equal(job.check.status, w.states.get(job.check.id).status);
      if (job.check.status === 'found') {
        assert.equal(job.check.result.data.followers, 0);
        assert.equal(job.check.result.data.friends, null);
      }
      if (platform === 'gmail') assert.equal(job.check.gmail?.status ?? null, w.states.get(job.check.id).gmail.status);
    }
    assert.deepEqual(jobs.map(j => j.key), keys);
    assert.ok(w.requests.every(r => r.url.endsWith('/checks/statuses') && r.init.method === 'POST' &&
      !Object.hasOwn(r.init.headers, 'Idempotency-Key')));
    const before = w.requests.length;
    w.advance(4000);
    assert.equal((await w.poll(id)).ok, true);
    const next = w.requests.slice(before);
    assert.equal(next.length, 1, `${platform}: only the 160 still-pending IDs are polled next`);
    assert.equal(JSON.parse(next[0].init.body).ids.length, 160);
    assert.ok(JSON.parse(next[0].init.body).ids.every(id => w.states.get(id).status === 'pending'));
  });
}

test('one bulk cycle can mix all platforms without switching to per-platform or per-account endpoints', async () => {
  const w = worker(), id = await w.seed(205);
  platformChecks(w, id, platforms);
  // Split the synthetic package into separate supplier cards, as in the actual UI.
  const jobs = w.pack(id).entries[0].jobs;
  w.pack(id).entries = platforms.map((platform, i) => ({
    bidId: String(42 + i), status: '2', platform, jobs: jobs.filter(j => j.query.platform === platform),
  }));
  assert.equal((await w.poll(id)).ok, true);
  assert.equal(w.requests.length, 5, 'Two readiness groups and three full-result groups for all platforms together');
  const all = w.pack(id).entries.flatMap(e => e.jobs);
  assert.equal(all.length, 205);
  for (const job of all) assert.equal(job.check.status, w.states.get(job.check.id).status);
  assert.ok(w.requests.every(r => r.url.endsWith('/checks/statuses')));
});

test('450 accepted checks: three status requests (<=200), three result requests (<=20), no per-account GET or paid POST', async () => {
  const w = worker(), id = await w.seed(450), keys = w.pack(id).entries[0].jobs.map(j => j.key);
  const checks = [...w.states.values()];
  for (let i = 0; i < 41; i++) {
    checks[i].status = i % 2 ? 'not_found' : 'found';
    checks[i].result = { data: { followers: i } };
    checks[i].screenshot = i % 2 ? { url: 'https://images.example.test/synthetic.png' } : null;
  }
  const result = await w.poll(id); assert.equal(result.ok, true, result.error);
  const requests = w.requests.map(r => JSON.parse(r.init.body));
  assert.deepEqual(requests.filter(r => !r.include_results).map(r => r.ids.length).sort((a, b) => a - b), [50, 200, 200]);
  assert.deepEqual(requests.filter(r => r.include_results).map(r => r.ids.length).sort((a, b) => a - b), [1, 20, 20]);
  assert.equal(w.requests.length, 6);
  for (const request of w.requests) {
    assert.ok(request.url.endsWith('/checks/statuses'));
    assert.equal(request.init.method, 'POST');
    assert.equal(Object.hasOwn(request.init.headers, 'Idempotency-Key'), false);
    assert.ok(Buffer.byteLength(request.init.body) <= 8192);
    assert.equal(request.init.headers['Content-Type'], 'application/json');
  }
  for (let i = 1; i < w.requests.length; i++) assert.ok(w.requests[i].at - w.requests[i - 1].at >= 350);
  const jobs = w.pack(id).entries[0].jobs;
  assert.deepEqual(jobs.map(j => j.key), keys);
  assert.deepEqual(jobs.map(j => j.check.status), checks.map(c => c.status), 'Reversed response must be matched by ID');
  assert.equal(jobs[20].check.result.data.followers, 20);
  assert.equal(jobs[1].check.screenshot.url, 'https://images.example.test/synthetic.png');
  await w.poll(id); assert.equal(w.requests.length, 6, 'No immediate duplicate cycle');
  w.advance(4000); await w.poll(id);
  const next = w.requests.slice(6).map(r => JSON.parse(r.init.body));
  assert.equal(next.length, 3);
  assert.equal(next.reduce((n, r) => n + r.ids.length, 0), 409);
  assert.ok(next.every(r => !r.include_results && r.ids.every(id => w.states.get(id).status === 'pending')));
});

test('batch polling deduplicates IDs and simultaneous tabs; Gmail terminal details are preserved', async () => {
  const w = worker(), id = await w.seed(2), pack = w.pack(id), jobs = pack.entries[0].jobs;
  jobs[0].query = { platform: 'gmail', identifier_type: 'email', identifier: 'synthetic@gmail.com' };
  jobs[0].check.query = jobs[0].query;
  jobs[1] = structuredClone(jobs[0]); jobs[1].key = webcrypto.randomUUID();
  w.states.set(jobs[0].check.id, { ...jobs[0].check, status: 'unavailable', gmail: { status: 'disabled' } });
  const pending = [];
  w.context.fetch = (url, init) => new Promise(resolve => { w.requests.push({ url, init }); pending.push({ resolve, body: JSON.parse(init.body) }); });
  const first = w.poll(id);
  await waitFor(() => pending.length > 0);
  w.attach(id, 'second');
  const second = w.poll(id, { client: 'second' });
  await settle();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].body.ids.length, 1);
  pending[0].resolve(w.respond(pending[0].body.ids, false));
  await waitFor(() => pending.length >= 2);
  assert.equal(pending[1].body.ids.length, 1);
  pending[1].resolve(w.respond(pending[1].body.ids, true));
  assert.equal((await first).ok, true); assert.equal((await second).ok, true);
  assert.equal(w.requests.length, 2);
  assert.ok(w.pack(id).entries[0].jobs.every(j => j.check.gmail.status === 'disabled'));
});

test('batch 429 honors Retry-After and retries the same free request, without idempotency headers', async () => {
  const w = worker(), id = await w.seed(20), request = w.context.fetch;
  let failed = false;
  w.context.fetch = async (url, init) => {
    if (!failed) {
      failed = true; w.requests.push({ url, init, at: w.context.Date.now() });
      return { ok: false, status: 429, headers: new Headers({ 'Retry-After': '12' }) };
    }
    return request(url, init);
  };
  assert.equal((await w.poll(id)).ok, true);
  assert.equal(w.requests.length, 2);
  assert.equal(w.requests[0].init.body, w.requests[1].init.body);
  assert.ok(w.requests[1].at - w.requests[0].at >= 12000);
  assert.ok(w.pack(id).entries[0].jobs.every(j => j.attemptCount === 2));
});
test('batch transport/invalid-JSON recovery retries free reads, not paid checks, and diagnostics explain that distinction', async () => {
  for (const mode of ['network', 'json']) {
    const w = worker(), id = await w.seed(1), request = w.context.fetch;
    let failed = false;
    w.context.fetch = async (url, init) => {
      if (failed) return request(url, init);
      failed = true; w.requests.push({ url, init, at: w.context.Date.now() });
      if (mode === 'network') throw new TypeError('Synthetic network error');
      return { ok: true, status: 200, headers: new Headers(), json: async () => { throw new SyntaxError('Synthetic malformed JSON'); } };
    };
    assert.equal((await w.poll(id)).ok, true);
    assert.equal(w.requests.length, 2);
    assert.equal(w.requests[0].init.body, w.requests[1].init.body);
    assert.ok(w.requests[1].at - w.requests[0].at >= 2000);
    const diagnostic = await w.send({ action: 'sc-diagnostics', id, bidId: '42', job: 0 });
    assert.match(JSON.stringify(diagnostic), /бесплатное чтение/);
    assert.ok(w.requests.every(r => r.url.endsWith('/checks/statuses') && !Object.hasOwn(r.init.headers, 'Idempotency-Key')));
  }
});

test('404 rejects the whole group once, never falls back to hundreds of GETs or creates replacement checks', async () => {
  const w = worker(), id = await w.seed(50);
  w.context.fetch = async (url, init) => {
    w.requests.push({ url, init }); return { ok: false, status: 404, headers: new Headers() };
  };
  assert.equal((await w.poll(id)).ok, false);
  assert.equal(w.requests.length, 1);
  assert.ok(w.pack(id).entries[0].jobs.every(j => j.requestState === 'failed' && j.lastHttpStatus === 404));
  await w.poll(id); assert.equal(w.requests.length, 1);
});

test('invalid partial/duplicate/foreign status results retry only their bounded group and never corrupt stored results', async () => {
  for (const mode of ['missing', 'duplicate', 'foreign', 'unknown']) {
    const w = worker(), id = await w.seed(2);
    w.context.fetch = async (url, init) => {
      w.requests.push({ url, init });
      const ids = JSON.parse(init.body).ids;
      const results = ids.map(id => ({ id, status: 'found' }));
      if (mode === 'missing') results.pop();
      if (mode === 'duplicate') results[1].id = results[0].id;
      if (mode === 'foreign') results[1].id = webcrypto.randomUUID();
      if (mode === 'unknown') results[1].status = 'synthetic_unknown';
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({ results }) };
    };
    assert.equal((await w.poll(id)).ok, false, mode);
    assert.equal(w.requests.length, 11, mode);
    assert.ok(w.pack(id).entries[0].jobs.every(j => j.check.status === 'pending' && j.errorKind === 'invalid_response'));
  }
});

test('wrong full-result query cannot overwrite any neighbor; full-result retries have a bounded budget', async () => {
  const w = worker(), id = await w.seed(2), request = w.context.fetch;
  for (const check of w.states.values()) check.status = 'found';
  w.context.fetch = async (url, init) => {
    if (!JSON.parse(init.body).include_results) return request(url, init);
    w.requests.push({ url, init });
    const results = JSON.parse(init.body).ids.map(id => ({ ...w.states.get(id), query: { platform: 'gmail', identifier_type: 'email', identifier: 'wrong@gmail.com' } }));
    return { ok: true, status: 200, headers: new Headers(), json: async () => ({ results }) };
  };
  assert.equal((await w.poll(id)).ok, false);
  assert.equal(w.requests.length, 12, 'One compact status read and at most eleven result reads');
  assert.ok(w.pack(id).entries[0].jobs.every(j => j.check.status === 'pending' && j.attemptCount === 11 && j.pollResults));
});

test('restart resumes the full-result phase with the remaining budget instead of resetting it through status reads', async () => {
  const w = worker(), id = await w.seed(1), job = w.pack(id).entries[0].jobs[0];
  Object.assign(job, { requestAction: 'sc-refresh', requestState: 'retry_wait', pollResults: true,
    attemptCount: 9, retryCount: 8, retryAt: 0 });
  w.states.get(job.check.id).status = 'found';
  const restored = worker(w.saved); restored.attach(id);
  restored.states.set(job.check.id, { ...job.check, status: 'found' });
  assert.equal((await restored.poll(id)).ok, true);
  assert.equal(restored.requests.length, 1);
  assert.equal(JSON.parse(restored.requests[0].init.body).include_results, true);
  assert.equal(restored.pack(id).entries[0].jobs[0].attemptCount, 10);
  assert.equal(restored.pack(id).entries[0].jobs[0].check.status, 'found');
});

test('closing the requesting review or changing store after statuses prevents the result HTTP', { timeout: 10000 }, async () => {
  for (const action of ['close', 'store', 'delete']) {
    const w = worker(), id = await w.seed(1);
    const close = w.attach(id, 'closing');
    for (const check of w.states.values()) check.status = 'found';
    const request = w.context.fetch; let release, started;
    const admitted = new Promise(resolve => { started = resolve; });
    w.context.fetch = (url, init) => new Promise(resolve => {
      release = () => resolve(request(url, init)); started();
    });
    const poll = w.poll(id, { client: 'closing' });
    await admitted;
    if (action === 'close') close();
    if (action === 'store') w.saved.set('config', { url: 'https://other.example.test/', key: 'SYNTHETIC_OTHER' });
    if (action === 'delete') w.saved.delete('package:' + id);
    release();
    assert.equal((await poll).ok, false, action);
    assert.equal(w.requests.length, 1, action);
    if (action === 'delete') assert.equal(w.saved.has('package:' + id), false);
  }
});

test('only review pages may bulk poll, and polling never exposes credentials', async () => {
  const w = worker(), id = await w.seed(1);
  assert.equal((await w.send({ action: 'sc-poll', id, client: 'client' }, options)).ok, false);
  assert.equal(w.requests.length, 0);
  assert.equal((await w.poll(id)).ok, true);
  const result = await w.send({ action: 'sc-get', id });
  assert.doesNotMatch(JSON.stringify(result), /SYNTHETIC_KEY/);
});
test('successful status groups still finish when a neighboring group returns 404', async () => {
  const w = worker(), id = await w.seed(250), request = w.context.fetch;
  for (const check of w.states.values()) check.status = 'found';
  w.context.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (!body.include_results && body.ids.length === 200) {
      w.requests.push({ url, init }); return { ok: false, status: 404, headers: new Headers() };
    }
    return request(url, init);
  };
  assert.equal((await w.poll(id)).ok, false);
  const jobs = w.pack(id).entries[0].jobs;
  assert.equal(jobs.filter(j => j.check.status === 'found').length, 50);
  assert.equal(jobs.filter(j => j.requestState === 'failed').length, 200);
  assert.equal(w.requests.length, 5, 'Two status groups and three full-result groups');
});
test('a slow status group does not block ready results or the next poll of a healthy group', async () => {
  const w = worker(), id = await w.seed(250), request = w.context.fetch;
  let release;
  w.context.fetch = (url, init) => {
    const body = JSON.parse(init.body);
    if (!body.include_results && body.ids.length === 200) {
      w.requests.push({ url, init, at: w.context.Date.now() });
      return new Promise(resolve => { release = () => resolve(w.respond(body.ids, false)); });
    }
    return request(url, init);
  };
  const first = w.poll(id);
  await waitFor(() => w.pack(id).entries[0].jobs[249].requestState === 'confirmed');
  const loaded = await w.send({ action: 'sc-get', id });
  assert.equal(loaded.package.entries[0].jobs[0].polling, true);
  assert.equal(loaded.package.entries[0].jobs[249].polling, undefined);
  assert.equal(w.pack(id).entries[0].jobs[0].polling, undefined, 'Admission flag must never be persisted');
  for (const job of w.pack(id).entries[0].jobs.slice(200)) w.states.get(job.check.id).status = 'found';
  w.advance(4000);
  const second = w.poll(id);
  await waitFor(() => w.pack(id).entries[0].jobs[249].check.status === 'found');
  assert.equal(w.pack(id).entries[0].jobs[249].check.status, 'found', 'Healthy group must finish before the slow group responds');
  assert.equal(w.requests.filter(r => JSON.parse(r.init.body).ids.length === 200).length, 1, 'Slow group is not duplicated');
  release();
  assert.equal((await first).ok, true); assert.equal((await second).ok, true);
});
test('shared batch diagnostic appears for participating bids/accounts without new calls or exposing the API key', async () => {
  const w = worker(), id = await w.seed(2), pack = w.pack(id);
  pack.entries.push({ bidId: '43', status: '2', jobs: [pack.entries[0].jobs.pop()] });
  assert.equal((await w.poll(id)).ok, true);
  for (const bidId of ['42', '43']) {
    const before = w.requests.length;
    const result = await w.send({ action: 'sc-diagnostics', id, bidId, job: 0 });
    assert.equal(result.ok, true, result.error);
    assert.equal(result.diagnostics.social.length, 1);
    assert.ok(result.diagnostics.social[0].endpoint.endsWith('/checks/statuses'));
    assert.doesNotMatch(JSON.stringify(result), /SYNTHETIC_KEY/);
    assert.equal(w.requests.length, before);
  }
});
test('batch full results accept the server canonical LinkedIn username for a stored profile URL, preserving the original query/key', async () => {
  const w = worker(), id = await w.seed(1), job = w.pack(id).entries[0].jobs[0], key = job.key;
  job.query = { platform: 'linkedin', identifier_type: 'url', identifier: 'https://www.linkedin.com/in/example-person/' };
  job.check.query = job.query;
  w.states.set(job.check.id, { ...job.check, status: 'found',
    query: { platform: 'linkedin', identifier_type: 'username', identifier: 'example-person' },
    result: { data: { followers: 0, friends: null } },
  });
  assert.equal((await w.poll(id)).ok, true);
  assert.equal(w.requests.length, 2);
  const after = w.pack(id).entries[0].jobs[0];
  assert.equal(after.key, key);
  assert.equal(after.query.identifier_type, 'url');
  assert.equal(after.check.query.identifier_type, 'username');
  assert.equal(after.check.result.data.followers, 0);
  assert.equal(after.check.result.data.friends, null);
});
