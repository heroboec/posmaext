'use strict';

let scReviewId = new URLSearchParams(location.search).get('id');
let scReviewPack, scReviewApiQueue, scReviewSameStore = false, scReviewBusy = false, scReviewStop = false, scReviewClosed = false, scReviewPort;
const scReviewClient = crypto.randomUUID();
const scReviewJobRequests = new Map();
const scNode = (tag, text, parent) => { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; parent?.append(node); return node; };
const scNotice = text => { document.getElementById('notice').textContent = text; };
const scValue = value => value === null || value === undefined ? 'Нет данных' : String(value);
function scScreenshotURL(check) {
  if (check?.query?.platform === 'gmail') return null;
  if (!['not_found', 'unavailable'].includes(check?.status) || typeof check.screenshot?.url !== 'string') return null;
  try {
    const url = new URL(check.screenshot.url);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch (_) { return null; }
}
function scRequestStatus(job) {
  const read = job.requestAction === 'sc-refresh', attempts = PM_SOCIAL.retryLimit + 1;
  if (job.requestState === 'queued') return `${read ? 'В очереди получения результата' : 'В очереди отправки'} · общий лимит 3 запроса/с`;
  if (job.requestState === 'retry_wait') return `${read ? 'Повтор получения результата' : 'Повтор отправки'} через ${Math.max(0, Math.ceil((job.retryAt - Date.now()) / 1000))} с · попытка ${Math.min(attempts, (job.attemptCount || 0) + 1)}/${attempts}`;
  if (job.requestState === 'sending') return `${read ? 'Получение результата' : 'Ожидание ответа на отправку'} · попытка ${Math.max(1, job.attemptCount || 0)}/${attempts}`;
  if (job.requestState === 'failed') return job.retryable ? `${read ? 'Результат не получен' : 'Отправка не подтверждена'} — попытки исчерпаны` : 'Запрос остановлен — требуется исправить причину';
  if (job.requestState === 'paused') return 'Запрос приостановлен — требуется действие';
  if (job.check) {
    if (job.query.platform === 'gmail' && !['pending', 'running'].includes(job.check.status)) {
      return PM_SOCIAL.gmailStatuses[job.check.gmail?.status] || 'Состояние Gmail неизвестно — см. подробности';
    }
    return PM_SOCIAL.statuses[job.check.status] || job.check.status;
  }
  if (job.attempted) return PM_SOCIAL.autoAction(job) ? 'Восстановление подтверждения с тем же ключом' : 'Отправка остановлена — см. причину';
  return 'Ожидает отправки';
}
const scRequestCauses = { network: 'Нет ответа: сеть, TLS или CORS; сторона сбоя не установлена',
  timeout: 'Таймаут ответа; сторона задержки не установлена', server: 'HTTP-ошибка Social Check или его прокси',
  rate_limit: 'Social Check ограничил частоту запросов', invalid_response: 'Некорректный ответ Social Check',
  auth: 'API-ключ или права доступа', balance: 'Баланс Social Check', api: 'Запрос отклонён API',
  local: 'Расширение или связь с исходной вкладкой' };
const scReasons = { profile_not_found: 'Профиль не найден', profile_private: 'Закрытый профиль', profile_unresolved: 'Профиль не удалось определить',
  unsupported_query: 'Неподдерживаемый запрос', temporarily_unavailable: 'Временно недоступно', timeout: 'Превышено время ожидания',
  invalid_response: 'Некорректный ответ источника', internal_error: 'Внутренняя ошибка' };
const scBidStatuses = { 1: 'Ожидает загрузки', 2: 'На проверке', 3: 'В продаже', 4: 'Отклонено', 5: 'Продано', 6: 'На проверке 48 ч', 7: 'На проверке 72 ч', 8: 'В обработке' };
async function scReviewMessage(message) {
  const result = await chrome.runtime.sendMessage({ id: scReviewId, client: scReviewClient, ...message });
  if (!result?.ok) throw new Error(result?.error || 'Нет связи с расширением');
  return result;
}
function scReviewJobRequest(action, bidId, job, manual) {
  const slot = `${bidId}:${job}`;
  if (scReviewJobRequests.has(slot)) return scReviewJobRequests.get(slot);
  const request = scReviewMessage({ action, bidId, job, manual });
  scReviewJobRequests.set(slot, request);
  const done = () => { if (scReviewJobRequests.get(slot) === request) scReviewJobRequests.delete(slot); };
  request.then(done, done);
  return request;
}
function scReviewPoll(manual = false) {
  // sc-get marks in-flight jobs as polling; the worker also deduplicates slots.
  // Do not block a healthy group's next cycle behind retries of another group.
  return scReviewMessage({ action: 'sc-poll', manual });
}
function scReviewConnect() {
  if (!scReviewId || scReviewClosed) return;
  scReviewPort = chrome.runtime.connect({ name: 'pm-review:' + scReviewId + ':' + scReviewClient });
  scReviewPort.onDisconnect.addListener(() => {
    if (!scReviewClosed && !scReviewStop) setTimeout(scReviewConnect, 500);
  });
}
window.addEventListener('pagehide', () => {
  scReviewClosed = true; scReviewStop = true; scReviewPort?.disconnect();
  if (scReviewPack?.auto) scReviewMessage({ action: 'ai-cancel' }).catch(() => {});
});
async function scReviewLoad() {
  const result = await scReviewMessage({ action: 'sc-get' });
  scReviewPack = result.package; scReviewApiQueue = result.apiQueue; scReviewSameStore = result.sameStore; scReviewRender();
}
function scReviewSupplier(entry, article) {
  const supplier = PM_SOCIAL.cleanSupplier(entry.supplier) || {};
  const block = scNode('section', undefined, article); block.className = 'supplier-info';
  scNode('h3', 'Поставщик', block);
  const emailRow = scNode('div', undefined, block); emailRow.className = 'supplier-email-row';
  scNode('span', 'Почта: ', emailRow);
  if (supplier.email) {
    const email = scNode('input', undefined, emailRow); email.type = 'text'; email.readOnly = true;
    email.value = supplier.email; email.className = 'supplier-email'; email.setAttribute('aria-label', 'Почта поставщика');
    const copy = scNode('button', 'Скопировать', emailRow); copy.className = 'supplier-email-copy';
    const feedback = scNode('span', '', emailRow); feedback.setAttribute('role', 'status');
    copy.onclick = async () => {
      copy.disabled = true;
      try {
        if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
        await navigator.clipboard.writeText(supplier.email);
        if (feedback.isConnected) feedback.textContent = 'Скопировано';
        else scNotice('Почта поставщика скопирована');
      } catch (_) {
        if (email.isConnected) { email.focus(); email.select(); feedback.textContent = 'Адрес выделен — нажмите Ctrl+C или ⌘C'; }
        else scNotice('Не удалось скопировать. Выделите почту поставщика и скопируйте вручную.');
      } finally { copy.disabled = false; }
    };
  } else scNode('span', 'Не найдена в исходной странице', emailRow);
  scNode('p', 'Статистика поставщика — снимок исходной страницы', block).className = 'hint';
  const stats = scNode('dl', undefined, block); stats.className = 'supplier-stats';
  for (const [label, value] of [
    ['Всего заявок', supplier.totalBids], ['Отклонено', supplier.rejectedBids],
    ['Доля отклонений', supplier.rejectedPercent == null ? null : `${supplier.rejectedPercent}%`],
    ['Всего выплачено', supplier.totalPaid],
  ]) {
    const field = scNode('div', undefined, stats);
    scNode('dt', label, field); scNode('dd', scValue(value), field);
  }
}
function scReviewCopyAccounts(entry, article) {
  const identifiers = entry.jobs.map(job => job.query?.identifier)
    .filter(value => typeof value === 'string' && value.trim());
  const block = scNode('div', undefined, article); block.className = 'accounts-copy';
  const copy = scNode('button', `Скопировать проверяемые аккаунты (${identifiers.length})`, block);
  copy.className = 'accounts-copy-button'; copy.disabled = !identifiers.length;
  copy.title = 'Логины / ID / ссылки из таблицы этой поставки, по одному на строку, без паролей и токенов';
  const feedback = scNode('span', '', block); feedback.setAttribute('role', 'status');
  copy.onclick = async () => {
    const text = identifiers.join('\n');
    copy.disabled = true;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(text);
      if (feedback.isConnected) feedback.textContent = `Скопировано: ${identifiers.length}`;
      else scNotice(`Скопировано аккаунтов: ${identifiers.length}`);
    } catch (_) {
      if (block.isConnected) {
        let fallback = block.querySelector('textarea');
        if (!fallback) {
          fallback = scNode('textarea', undefined, block); fallback.className = 'accounts-copy-fallback';
          fallback.readOnly = true; fallback.setAttribute('aria-label', 'Проверяемые аккаунты для копирования');
        }
        fallback.value = text; fallback.focus(); fallback.select();
        feedback.textContent = 'Список выделен — нажмите Ctrl+C или ⌘C';
      } else scNotice('Не удалось скопировать. Повторите копирование в карточке поставки.');
    } finally { copy.disabled = false; }
  };
}
function scReviewRender() {
  // Keep the selected email stable for manual copy, without pausing any polling.
  if (document.activeElement?.matches('.supplier-email, .accounts-copy-fallback')) return;
  document.getElementById('controls').hidden = false;
  document.getElementById('summary').textContent = `Пакет ${scReviewPack.id} · заявок: ${scReviewPack.entries.length} · вкладка админки: ${scReviewPack.tabId}` +
    (scReviewSameStore ? '' : ' · URL/ключ магазина изменились — запросы API заблокированы');
  if (scReviewApiQueue?.resumeAt > Date.now() + 1000) {
    document.getElementById('summary').textContent += ` · ${scReviewApiQueue.reason === 'rate_limit' ? 'HTTP 429: пауза сервера' :
      scReviewApiQueue.reason === 'temporary' ? 'Пауза после временной ошибки' : 'Ожидание лимита API'}: ещё ${Math.ceil((scReviewApiQueue.resumeAt - Date.now()) / 1000)} с; продолжение автоматическое`;
  }
  for (const id of ['check', 'refresh', 'sync', 'reconnect', 'delete']) document.getElementById(id).disabled = scReviewBusy || (['check', 'refresh'].includes(id) && !scReviewSameStore);
  document.getElementById('stop').disabled = !scReviewBusy;
  document.getElementById('retry-ai').hidden = !scReviewPack.auto;
  document.getElementById('retry-ai').disabled = scReviewBusy;
  if (scReviewPack.auto && !scReviewPack.aiPaused) document.getElementById('stop').disabled = false;
  const main = document.getElementById('entries'); main.replaceChildren();
  for (const entry of scReviewPack.entries) {
    const article = scNode('article', undefined, main);
    scNode('h2', `Заявка #${entry.bidId} — ${scBidStatuses[entry.status] || entry.status}`, article);
    scNode('p', `${entry.category} / ${entry.subcategory || 'Подкатегория не указана'}`, article);
    if (entry.title) scNode('h3', entry.title, article);
    const supply = PM_SOCIAL.cleanSupply(entry.supply) || {};
    const summary = scNode('dl', undefined, article); summary.className = 'supply-summary';
    for (const [label, value] of [['Товаров в поставке', supply.quantity], ['Полная сумма поставки', supply.total]]) {
      const field = scNode('div', undefined, summary);
      scNode('dt', label, field); scNode('dd', scValue(value), field);
    }
    summary.title = 'Количество и сумма из строки «загружено» в исходной странице';
    scReviewSupplier(entry, article);
    scNode('p', `${entry.jobs.length} аккаунтов · ${entry.pageRows ?? '—'} полных строк в разметке`, article);
    scReviewCopyAccounts(entry, article);
    if (entry.extractionState === 'pending') scNode('p', 'ИИ определяет логины: первая попытка и до 3 повторов. Уже найденные логины проверяются независимо. Если подготовка прервана, нажмите «Повторить извлечение».', article);
    if (entry.extractionError) scNode('p', entry.extractionError, article).className = 'error';
    if (entry.sourceStatus !== undefined && entry.sourceStatus !== entry.status) scNode('p', entry.sourceStatus === null ? 'Строка отсутствует в исходном списке' : `Конфликт: в админке статус ${scBidStatuses[entry.sourceStatus] || entry.sourceStatus}. Решение заблокировано`, article).className = 'error';
    const fields = entry.platform === 'gmail' ? [] : Object.entries(PM_SOCIAL.fields).filter(([field]) =>
      !['avatar_url', 'profile_url', 'display_name', 'username', 'bio'].includes(field) &&
      !(entry.platform === 'linkedin' && field === 'following'))
      .map(([field, label]) => [field, entry.platform === 'linkedin' && field === 'friends' ? 'Контакты' : label]);
    if (entry.platform === 'reddit' || entry.jobs.some(job => job.query.platform === 'reddit')) {
      fields.push(['post_karma', 'Карма постов'], ['comment_karma', 'Карма комментариев']);
    }
    const scroll = scNode('div', undefined, article); scroll.className = 'scroll';
    const table = scNode('table', undefined, scroll); table.className = 'accounts-table';
    const head = scNode('tr', undefined, scNode('thead', undefined, table));
    [entry.platform === 'gmail' ? 'Адрес Gmail' : 'Логин / ID', 'Состояние', ...fields.map(([, label]) => label), 'Подробности / ошибка'].forEach(label => scNode('th', label, head));
    const body = scNode('tbody', undefined, table);
    for (const job of entry.jobs) {
      const tr = scNode('tr', undefined, body);
      const login = scNode('td', undefined, tr); login.className = 'login';
      const screenshot = job.query.platform === 'gmail' ? null : scScreenshotURL(job.check);
      if (screenshot) {
        const link = scNode('a', job.query.identifier, login);
        link.href = screenshot; link.target = '_blank'; link.rel = 'noopener noreferrer';
        link.title = 'Открыть скриншот проверки в новой вкладке';
      } else {
        login.textContent = job.query.identifier;
      }
      scNode('td', scRequestStatus(job), tr);
      for (const [field] of fields) scNode('td', scValue(job.check?.result?.data?.[field]), tr);
      const detail = [
        job.query.platform === 'gmail' ? `Статус запроса: ${PM_SOCIAL.statuses[job.check?.status] || 'Ожидает отправки'}` : '',
        job.query.platform === 'gmail' && job.check?.gmail?.status && !PM_SOCIAL.gmailStatuses[job.check.gmail.status]
          ? 'Сервис вернул неизвестный статус Gmail' : '',
        job.check?.id ? `Проверка: ${job.check.id}` : '',
        job.check?.reason ? scReasons[job.check.reason] || 'Источник не предоставил результат' : '',
        job.check?.result?.source_observed_at ? `Данные источника: ${job.check.result.source_observed_at}` : '',
        job.check?.previously_requested != null ? `Запрашивался ранее: ${job.check.previously_requested ? 'Да' : 'Нет'}` : '',
        job.retryCount ? `Повторов: ${job.retryCount}/${PM_SOCIAL.retryLimit}` : '',
        job.attemptCount ? `Попыток: ${job.attemptCount}/${PM_SOCIAL.retryLimit + 1}` : '',
        job.lastHttpStatus ? `HTTP ${job.lastHttpStatus}` : '',
        scRequestCauses[job.errorKind] || '',
        job.error || '',
      ].filter(Boolean).join(' · ');
      const detailCell = scNode('td', detail || '—', tr); detailCell.className = job.error ? 'error' : '';
      if (job.error || (!job.check?.id && job.attempted && !['queued', 'sending', 'retry_wait'].includes(job.requestState))) {
        const retry = scNode('button', job.check?.id ? 'Повторить получение результата' : 'Повторить с тем же ключом', detailCell); retry.className = 'pm-request-retry';
        retry.disabled = scReviewBusy || !scReviewSameStore || job.rejected || ['queued', 'sending', 'retry_wait'].includes(job.requestState);
        retry.onclick = () => scReviewRetry(entry.bidId, entry.jobs.indexOf(job), !!job.check?.id);
      }
    }
    const issues = entry.extractionIssues?.length ? entry.extractionIssues :
      !entry.jobs.length && entry.extractionError ? [entry.extractionError] : [];
    for (const issue of issues) {
      const tr = scNode('tr', undefined, body);
      scNode('td', 'Не определён', tr);
      const cell = scNode('td', issue, tr); cell.colSpan = fields.length + 2; cell.className = 'error';
    }
    const actions = scNode('div', undefined, article); actions.className = 'actions';
    const diagnostics = scNode('button', 'Диагностика запросов', actions); diagnostics.className = 'pm-diagnostics-open';
    diagnostics.onclick = () => scReviewDiagnostics(entry);
    const conflict = entry.sourceStatus !== undefined && entry.sourceStatus !== entry.status;
    if (scReviewPack.auto && entry.extractionState !== 'pending' &&
        (entry.extractionError || entry.extractionIssues?.length || !entry.jobs.length)) {
      const manual = scNode('button', entry.platform === 'gmail' ? 'Выбрать столбец с адресом Gmail' :
        entry.platform === 'linkedin' ? 'Выбрать столбец с логином / ссылкой LinkedIn' : 'Выбрать столбец с логином', actions); manual.className = 'pm-manual-open';
      manual.disabled = scReviewBusy || conflict || !scReviewSameStore || entry.status === '4';
      manual.onclick = () => scReviewManual(entry);
    }
    const accept = scNode('button', 'Принять → В продаже', actions); accept.className = 'accept';
    accept.disabled = scReviewBusy || conflict || !['2', '6', '7'].includes(entry.status);
    accept.onclick = () => { if (confirm(`Принять заявку #${entry.bidId} и перевести в продажу?`)) scReviewDecision(entry, 'accept'); };
    const decline = scNode('button', 'Отклонить', actions); decline.className = 'decline';
    decline.disabled = scReviewBusy || conflict || entry.status === '4';
    decline.onclick = () => pmShowDeclineDialog(entry.bidId, () => { scReviewLoad().catch(e => scNotice(e.message)); }, {
      send: async message => {
        scReviewBusy = true; scReviewRender();
        try { await scReviewMessage({ action: 'sc-decision', bidId: entry.bidId, decision: 'decline', message }); }
        finally { scReviewBusy = false; scReviewRender(); }
      },
    });
  }
}
async function scReviewDecision(entry, decision) {
  scReviewBusy = true; scReviewRender();
  try { await scReviewMessage({ action: 'sc-decision', bidId: entry.bidId, decision }); scNotice('Статус подтверждён сервером'); }
  catch (e) { scNotice(e.message); }
  finally { scReviewBusy = false; await scReviewLoad(); }
}
async function scReviewRetry(bidId, job, accepted) {
  if (scReviewBusy) return;
  if (scReviewStop) scReviewConnect();
  scReviewBusy = true; scReviewStop = false; scReviewRender();
  try {
    await scReviewJobRequest(accepted ? 'sc-refresh' : 'sc-submit', bidId, job, true);
    scNotice(accepted ? 'Ответ получен по прежнему ID проверки.' : 'Подтверждение получено с прежним ключом.');
  } catch (e) { scNotice(e.message); }
  finally { scReviewBusy = false; await scReviewLoad().catch(e => scNotice(e.message)); }
}
async function scReviewQueue(action, automatic = false) {
  if (scReviewBusy || !scReviewSameStore) return;
  if (scReviewStop) scReviewConnect();
  scReviewBusy = true; scReviewStop = false; scReviewRender(); scNotice('Очередь выполняется…');
  try {
    const requests = [];
    let poll = false;
    for (const entry of scReviewPack.entries) for (let i = 0; i < entry.jobs.length; i++) {
      if (scReviewStop || scReviewClosed) break;
      const job = entry.jobs[i];
      const requestAction = action === 'sc-auto' ? PM_SOCIAL.autoAction(job) : action;
      if (!requestAction || (requestAction === 'sc-submit' ? job.check?.id || job.rejected : !job.check?.id)) continue;
      if (automatic && PM_SOCIAL.autoAction(job) !== requestAction) continue;
      if (requestAction === 'sc-refresh') poll = true;
      else requests.push(scReviewJobRequest(requestAction, entry.bidId, i, !automatic));
    }
    if (poll) requests.push(scReviewPoll(!automatic));
    const outcomes = await Promise.allSettled(requests);
    if (scReviewClosed) return;
    const failed = outcomes.filter(result => result.status === 'rejected');
    if (failed.length) throw new Error(`${failed.length} из ${outcomes.length}: ${failed[0].reason.message}`);
    scNotice(action === 'sc-submit' ? (scReviewPack.auto ? 'Отправка завершена. Результаты обновляются автоматически.' :
      'Отправка завершена. Нажмите «Обновить результаты» для получения текущих статусов.') : 'Результаты обновлены.');
  } catch (e) { scNotice(`Часть запросов не завершилась: ${e.message}. Причина и попытки указаны в строках; остальные результаты сохранены.`); }
  finally { scReviewBusy = false; if (!scReviewClosed) await scReviewLoad().catch(e => scNotice(e.message)); }
}
document.getElementById('check').onclick = () => scReviewQueue('sc-submit');
document.getElementById('refresh').onclick = () => scReviewQueue('sc-refresh');
document.getElementById('stop').onclick = () => {
  scReviewStop = true; scReviewPort?.disconnect();
  if (scReviewPack?.auto) scReviewMessage({ action: 'ai-cancel' }).catch(e => scNotice(e.message));
  scNotice('Новые запросы и извлечение остановлены. Уже принятые Social Check задания не отменяются.');
};
document.getElementById('retry-ai').onclick = async () => {
  try {
    await scReviewMessage({ action: 'sc-auto-retry' });
    scReviewStop = false; scReviewConnect(); scNotice('Повторное извлечение запущено в исходной вкладке.');
  } catch (e) { scNotice(e.message); }
};
document.getElementById('sync').onclick = async () => {
  try { await scReviewMessage({ action: 'sc-sync' }); await scReviewLoad(); scNotice('Статусы сверены'); }
  catch (e) { scNotice(e.message); }
};
document.getElementById('reconnect').onclick = async () => {
  try {
    const { tabs } = await scReviewMessage({ action: 'sc-tabs' });
    if (!tabs.length) throw new Error('Откройте список заявок на исходном сайте и повторите восстановление');
    const value = prompt('Выберите ID вкладки с заявками пакета:\n' + tabs.map(t => `${t.id}: ${t.title}`).join('\n'), String(scReviewPack.tabId));
    if (value === null) return;
    await scReviewMessage({ action: 'sc-reconnect', tabId: value }); await scReviewMessage({ action: 'sc-sync' }); await scReviewLoad(); scNotice('Связь восстановлена');
  }
  catch (e) { scNotice(e.message); }
};
document.getElementById('delete').onclick = async () => {
  if (!confirm('Удалить сохранённый пакет? Серверные проверки не отменяются.')) return;
  try { await scReviewMessage({ action: 'sc-delete' }); location.href = 'review.html'; }
  catch (e) { scNotice(e.message); }
};
async function scReviewInit() {
  const result = await scReviewMessage({ action: 'sc-list' });
  if (!scReviewId) {
    const nav = scNode('nav', undefined, document.getElementById('entries'));
    nav.setAttribute('aria-label', 'Сохранённые пакеты');
    for (const pack of result.packages) {
      const a = scNode('a', `${new Date(pack.created).toLocaleString('ru')} (${pack.count})`, nav); a.href = 'review.html?id=' + encodeURIComponent(pack.id);
    }
    if (!result.packages.length) scNotice('Сохранённых пакетов нет. Начните подготовку в списке заявок.');
  }
  if (scReviewId) {
    scReviewConnect(); await scReviewLoad();
    if (scReviewPack.entries.some(entry => !Object.hasOwn(entry, 'supplier') || !Object.hasOwn(entry, 'supply'))) {
      await scReviewMessage({ action: 'sc-sync' }).then(scReviewLoad).catch(() => {});
    }
    await scReviewAutomatic();
  }
}
scReviewInit().catch(e => scNotice(e.message));
// Source-page changes and another review tab are reflected without making API calls.
async function scReviewAutomatic() {
  if (!scReviewPack?.auto || scReviewPack.aiPaused || !scReviewSameStore || scReviewBusy || scReviewStop || scReviewClosed) return;
  if (scReviewPack.entries.some(e => e.jobs.some(j => PM_SOCIAL.autoAction(j)))) await scReviewQueue('sc-auto', true);
}
async function scReviewPumpReady() {
  if (!scReviewPack?.auto || scReviewPack.aiPaused ||
      !scReviewSameStore || scReviewStop || scReviewClosed) return;
  const requests = [];
  let poll = false;
  for (const entry of scReviewPack.entries) for (let i = 0; i < entry.jobs.length; i++) {
    const action = PM_SOCIAL.autoAction(entry.jobs[i]);
    if (action === 'sc-refresh') poll = true;
    else if (action && !scReviewJobRequests.has(`${entry.bidId}:${i}`)) {
      requests.push(scReviewJobRequest(action, entry.bidId, i, false));
    }
  }
  if (poll) requests.push(scReviewPoll(false));
  if (!requests.length) return;
  try { await Promise.allSettled(requests); }
  finally {
    if (!scReviewClosed) await scReviewLoad().catch(() => {});
  }
}
let scReviewTickBusy = false;
setInterval(async () => {
  if (!scReviewPack || scReviewTickBusy || scReviewClosed || (document.hidden && !scReviewPack.auto) || document.querySelector('.pm-modal-backdrop')) return;
  scReviewTickBusy = true;
  try {
    if (!scReviewBusy) await scReviewMessage({ action: 'sc-sync' }).catch(() => {});
    // Read progress even while requests/retries are running; never start a duplicate queue.
    await scReviewLoad();
    if (scReviewBusy) scReviewPumpReady().catch(e => scNotice(e.message));
    else scReviewAutomatic().catch(e => scNotice(e.message));
  } catch (_) { /* A lost source tab does not discard already received results. */ }
  finally { scReviewTickBusy = false; }
}, 2000);
