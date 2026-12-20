const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const fs = require('node:fs');
const vm = require('node:vm');
const commonContext = vm.createContext({ URL });
vm.runInContext(fs.readFileSync('extension/social-common.js', 'utf8') + '\nglobalThis.common = PM_SOCIAL;', commonContext);
const plain = value => JSON.parse(JSON.stringify(value));
const supplier = { email: 'supplier@example.test', totalBids: 70, rejectedBids: 7, rejectedPercent: 10, totalPaid: '1 234,50 USD' };
const row = (id, email = 'supplier@example.test') => `<tr class="bids-tr-table-new"><td>
  <a data-bid-id-show-section="${id}"></a><select id="status_id${id}" name="status"><option value="2" selected>Review</option></select>
  <div class="bids-info-partner"><span class="bids-info-partner-email">
    <a title="${email}">truncated...</a><span data-value="${email}" class="bids-table-new-icon-copy"></span>
  </span></div>
  <div data-section-category="${id}"><span>Instagram</span></div>
  <div class="section-accounts-js-${id}"><span data-account-full="account@example.test:SYNTHETIC_ACCOUNT_PASSWORD:SYNTHETIC_TOKEN">Synthetic preview</span></div>
  </td></tr>`;
const details = (id, total = '70', rejected = '7', percent = '10%', paid = '1&nbsp;234,50 USD') => `<tr class="tr-hidden-bid tr-hidden-bid-${id}" style="display:none"><td>
  <div class="bids-info-partner-detail">
    <span class="bids-table-new-count-bids-icon" title="заявки - общее количество / отклоненные / % отклоненных относительно общего количества"></span>
    <span><span title="общее количество">${total}</span>/<span title="отклоненные">${rejected}</span>/<span title="% отклоненных">${percent}</span></span>
    <span title="сумма всех выплат партнеру" class="bids-table-new-detail-sum-payments-icon"></span>
    <span title="сумма всех выплат партнеру">${paid}</span>
  </div></td></tr>`;
async function setup(html) {
  const dom = new JSDOM(`<table><tbody>${html}</tbody></table>`,
    { url: 'https://example.test/bids', runScripts: 'outside-only' });
  const w = dom.window;
  let handler;
  w.chrome = { storage: { local: { get: (_, cb) => queueMicrotask(() => cb({ urlPatterns: ['example.test/bids'] })) },
    onChanged: { addListener() {} } }, runtime: { id: 'synthetic', onMessage: { addListener: fn => { handler = fn; } },
    sendMessage: async () => ({ ok: true, mapping: { Instagram: 'instagram' }, catalog: [{ platform: 'instagram', identifier_types: ['username'] }] }) } };
  w.fetch = () => { throw new Error('Reading supplier metadata must not use HTTP'); };
  w.eval(['rejection-reasons.js', 'social-common.js', 'content.js', 'social-content.js']
    .map(file => fs.readFileSync('extension/' + file, 'utf8')).join('\n') +
    '\nglobalThis.supplierTest = { read: pmSocialSupplier, metadata: pmSocialMetadata };');
  await new Promise(resolve => setImmediate(resolve));
  const item = id => ({ row: w.document.querySelector(`[data-bid-id-show-section="${id}"]`).closest('tr'), bidId: String(id),
    select: w.document.querySelector('#status_id' + id) });
  const snapshot = ids => new Promise(resolve => handler({ action: 'sc-source', command: 'snapshot', origin: w.location.origin,
    entries: ids.map(id => ({ bidId: String(id), status: '2' })) }, { id: 'synthetic' }, resolve));
  return { dom, w, item, snapshot };
}
test('supplier metadata uses the full header email and its own collapsed details without HTTP or expanding rows', async () => {
  const s = await setup(row(42) + details(42) + row(43, 'other-supplier@example.test') + details(43, '900', '18', '2%', '9,00 USD'));
  try {
    assert.deepEqual(plain(s.w.supplierTest.read(s.item(42))), supplier);
    assert.equal(s.w.supplierTest.read(s.item(43)).email, 'other-supplier@example.test');
    assert.equal(s.w.supplierTest.read(s.item(43)).totalBids, 900);
    assert.deepEqual(plain(s.w.supplierTest.metadata(s.item(42), 'instagram').supplier), supplier);
    const snapshot = await s.snapshot([42, 43, 99]);
    assert.equal(snapshot.ok, true, snapshot.error);
    assert.deepEqual(plain(snapshot.entries[0].supplier), supplier);
    assert.equal(snapshot.entries[2].status, null);
    assert.equal(Object.hasOwn(snapshot.entries[2], 'supplier'), false);
    assert.doesNotMatch(JSON.stringify(snapshot), /SYNTHETIC_ACCOUNT_PASSWORD|SYNTHETIC_TOKEN|account@example/);
    assert.equal(s.w.document.querySelector('.tr-hidden-bid-42').style.display, 'none');
  } finally { s.dom.window.close(); }
});
test('supplier email fallbacks use title then complete visible text, never an account preview or truncated address', async () => {
  const s = await setup(row(42));
  try {
    const email = s.w.document.querySelector('.bids-info-partner-email');
    email.querySelector('[data-value]').setAttribute('data-value', 'bad...');
    assert.equal(s.w.supplierTest.read(s.item(42)).email, 'supplier@example.test');
    email.querySelector('a').removeAttribute('title'); email.querySelector('a').textContent = 'visible@example.test';
    assert.equal(s.w.supplierTest.read(s.item(42)).email, 'visible@example.test');
    email.querySelector('a').textContent = 'supplier@gmail.c...';
    assert.equal(s.w.supplierTest.read(s.item(42)), null);
    email.remove();
    assert.equal(s.w.supplierTest.read(s.item(42)), null);
  } finally { s.dom.window.close(); }
});
test('unrelated detail rows are not borrowed; zero counts/percent/payments are preserved', async () => {
  const s = await setup(row(42) + details(999) + row(43) + details(43, '0', '0', '0%', '0,00 USD'));
  try {
    const first = s.w.supplierTest.read(s.item(42));
    assert.equal(first.totalBids, null); assert.equal(first.totalPaid, null);
    const zero = s.w.supplierTest.read(s.item(43));
    assert.equal(zero.totalBids, 0); assert.equal(zero.rejectedBids, 0); assert.equal(zero.rejectedPercent, 0);
    assert.equal(zero.totalPaid, '0,00 USD');
  } finally { s.dom.window.close(); }
});
test('supplier storage whitelist excludes arbitrary account data and invalid numeric/money/email values', () => {
  const clean = commonContext.common.cleanSupplier;
  assert.deepEqual(plain(clean({ ...supplier, password: 'SYNTHETIC_SECRET', html: '<script>synthetic</script>',
    totalBids: '1\u00a0234', rejectedPercent: '2,5%' })), { ...supplier, totalBids: 1234, rejectedPercent: 2.5 });
  for (const value of [undefined, null, [], {}, { email: 'truncated...' }, { email: 'supplier@example.test:SYNTHETIC_SECRET' },
    { totalBids: '' }, { totalBids: true }, { rejectedBids: -1 }, { rejectedPercent: 101 }, { rejectedPercent: '' },
    { totalPaid: 'SYNTHETIC_TOKEN' }]) assert.equal(clean(value), null);
});
