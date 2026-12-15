const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const fs = require('node:fs');
const path = require('node:path');

const row = (id, name, icon) => `<tr class="bids-tr-table-new"><td>
  <a data-bid-id-show-section="${id}"></a>
  <div data-section-category="${id}">${icon ? `<img src="${icon}">` : ''}<span>${name}</span></div>
  <select id="status_id${id}" name="status"><option value="2" selected>Review</option></select>
  </td></tr><tr class="tr-hidden-bid tr-hidden-bid-${id}"><td>Synthetic details</td></tr>`;
async function setup(html) {
  const dom = new JSDOM(`<table><tbody>${html}</tbody></table>`,
    { url: 'https://example.test/bids', runScripts: 'dangerously' });
  const w = dom.window;
  w.chrome = {
    storage: { local: { get: (_, cb) => cb({ urlPatterns: ['example.test/bids'] }) }, onChanged: { addListener() {} } },
    runtime: { id: 'synthetic', onMessage: { addListener() {} }, sendMessage: async () => ({ ok: true,
      mapping: { Facebook: 'facebook', Instagram: 'instagram', Gmail: 'gmail' },
      catalog: ['facebook', 'instagram', 'gmail'].map(platform => ({
        platform, identifier_types: [platform === 'gmail' ? 'email' : 'username'],
      })),
    }) },
  };
  for (const file of ['rejection-reasons.js', 'social-common.js', 'content.js', 'social-content.js']) {
    const script = w.document.createElement('script');
    script.textContent = fs.readFileSync(path.join(__dirname, '../extension', file), 'utf8');
    w.document.head.append(script);
  }
  const expose = w.document.createElement('script');
  expose.textContent = 'window.categoryTest = { read: pmGetRowCategory, metadata: pmSocialMetadata, availability: pmSocialAvailability };';
  w.document.head.append(expose);
  await new Promise(resolve => setImmediate(resolve));
  return dom;
}
const buttons = w => [...w.document.querySelectorAll('.pm-filter-panel > button')];
const categoryButton = (w, name) => buttons(w).find(button => button.textContent.trim() === name);
const categories = w => buttons(w).filter(button => ![
  'pm-filter-expand-btn', 'pm-filter-open-btn', 'pm-filter-cookies-btn', 'pm-filter-sale-btn', 'pm-filter-social-btn',
].some(cls => button.classList.contains(cls))).map(button => button.textContent.trim());

test('category icon folders group supplier leaves under the parent even without any parent row', async () => {
  const dom = await setup(
    row(101, 'Для рекламы', '/img/icons/facebook/foradvertising.png') +
    row(102, 'С друзьями и возрастом', '/img/icons/facebook/fbboosted.png') +
    row(103, 'Автореги', '/img/icons/instagram/pva.png') +
    row(104, 'Искусственный интеллект', '/img/icons/drugie-akkaunty/ai-accounts-136.png'));
  try {
    assert.deepEqual(categories(dom.window), ['Все', 'Facebook', 'Instagram', 'Другие аккаунты']);
    assert.equal(categoryButton(dom.window, 'Facebook').querySelector('img').getAttribute('src'), '/img/icons/facebook.png');
    categoryButton(dom.window, 'Facebook').click();
    const rows = [...dom.window.document.querySelectorAll('tr.bids-tr-table-new')];
    assert.deepEqual(rows.map(tr => tr.classList.contains('pm-hidden-by-filter')), [false, false, true, true]);
    assert.deepEqual(rows.map(tr => tr.nextElementSibling.classList.contains('pm-hidden-by-filter')), [false, false, true, true]);
    assert.equal(dom.window.categoryTest.availability().platform, 'facebook');
    const metadata = dom.window.categoryTest.metadata({ row: rows[0], bidId: '101', select: rows[0].querySelector('select') }, 'facebook');
    assert.equal(metadata.category, 'Facebook'); assert.equal(metadata.subcategory, 'Для рекламы');
  } finally { dom.window.close(); }
});

test('same leaf label in different icon folders is not merged into the wrong social platform', async () => {
  const dom = await setup(row(101, 'Автореги', '/img/icons/facebook/pva.png') +
    row(102, 'Автореги', 'https://example.test/img/icons/instagram/pva.png?v=2') +
    row(103, 'Facebook', '/img/icons/facebook.png'));
  try {
    assert.deepEqual(categories(dom.window), ['Все', 'Facebook', 'Instagram']);
    categoryButton(dom.window, 'Instagram').click();
    assert.equal(dom.window.document.querySelectorAll('tr.bids-tr-table-new:not(.pm-hidden-by-filter)').length, 1);
    assert.equal(dom.window.categoryTest.availability().platform, 'instagram');
  } finally { dom.window.close(); }
});

test('unknown, external and missing icons retain original labels instead of guessing from friends or ads', async () => {
  const dom = await setup(row(101, 'Для рекламы', '/img/icons/unknown/ads.png') +
    row(102, 'С друзьями', 'https://other.example.test/img/icons/facebook/friends.png') +
    row(103, 'Автореги', null) + row(104, 'Telegram', '/img/icons/telegram.png'));
  try {
    assert.deepEqual(categories(dom.window), ['Все', 'Для рекламы', 'С друзьями', 'Автореги', 'Telegram']);
    assert.equal(categoryButton(dom.window, 'Facebook'), undefined);
  } finally { dom.window.close(); }
});

test('site GMail spelling resolves to the Gmail default mapping without changing other mail categories', async () => {
  const dom = await setup(row(101, 'GMail', '/img/icons/gmail.png') +
    row(102, 'Другие почты', '/img/icons/drugie-pochty.png'));
  try {
    assert.deepEqual(categories(dom.window), ['Все', 'Gmail', 'Другие почты']);
    categoryButton(dom.window, 'Gmail').click();
    assert.equal(dom.window.categoryTest.availability().platform, 'gmail');
    assert.equal(dom.window.document.querySelector('.pm-filter-social-btn').disabled, false);
  } finally { dom.window.close(); }
});

test('icon changes rebuild the category list and clear stale selections without leaving rows hidden', async () => {
  const dom = await setup(row(101, 'Автореги', '/img/icons/facebook/pva.png') +
    row(102, 'GMail', '/img/icons/gmail.png'));
  try {
    const w = dom.window;
    categoryButton(w, 'Facebook').click();
    w.document.querySelector('tr.bids-tr-table-new img').setAttribute('src', '/img/icons/instagram/pva.png');
    await new Promise(resolve => setTimeout(resolve, 380));
    assert.deepEqual(categories(w), ['Все', 'Instagram', 'Gmail']);
    assert.equal(w.document.querySelectorAll('tr.pm-hidden-by-filter').length, 0);
    assert.ok(categoryButton(w, 'Все').classList.contains('pm-filter-active'));
    w.document.querySelector('tr.bids-tr-table-new').remove();
    await new Promise(resolve => setTimeout(resolve, 380));
    assert.deepEqual(categories(w), ['Все', 'Gmail']);
  } finally { dom.window.close(); }
});
