const state = { deals: [], stores: [], warnings: [], nextRefreshMs: 60000, updatedAt: null };
let countdownTimer = null;
let searchTimer = null;
let renderTimer = null;
let searchController = null;
let lastRemoteSearch = "";
let visibleLimit = 120;
const INITIAL_VISIBLE_LIMIT = 120;
const LOAD_MORE_STEP = 120;

const $ = selector => document.querySelector(selector);
const grid = $('#dealsGrid');
const template = $('#dealTemplate');
const storeFilter = $('#storeFilter');
const searchInput = $('#searchInput');
const sortFilter = $('#sortFilter');
const warningsBox = $('#warnings');
const emptyState = $('#emptyState');
const resultsInfo = $('#resultsInfo');
const loadMoreBtn = $('#loadMoreBtn');
const dealTabs = [...document.querySelectorAll('.deal-tab')];

function storeMark(store) {
  if (store === 'Steam') return 'S';
  if (store === 'Epic Games Store') return 'E';
  return 'G';
}

function storeClass(store) {
  return store === 'Steam' ? 'store-steam' : store === 'Epic Games Store' ? 'store-epic' : '';
}

function regionStatus(deal) {
  if (deal.regionAvailable === true) {
    return { text: deal.regionText || 'Доступна к покупке в РФ', className: 'available' };
  }
  if (deal.regionAvailable === false) {
    return { text: deal.regionText || 'Недоступна к покупке в РФ', className: 'unavailable' };
  }
  return { text: deal.regionText || 'Нет данных по РФ', className: 'unknown' };
}

function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

function setLiveStatus(online, text) {
  const dot = $('#liveDot');
  dot.classList.toggle('online', online);
  dot.classList.toggle('offline', !online);
  $('#liveText').textContent = text;
}

function mergeDeals(extraDeals = []) {
  const existing = new Map(state.deals.map(deal => [deal.id, deal]));
  for (const deal of extraDeals) existing.set(deal.id, deal);
  state.deals = [...existing.values()];
}

function applyData(data) {
  state.deals = data.deals || [];
  state.stores = data.stores || [];
  state.warnings = data.warnings || [];
  state.nextRefreshMs = data.nextRefreshMs || 60000;
  state.updatedAt = data.updatedAt || null;
  $('#updatedAt').textContent = data.updatedAt ? `Обновлено: ${formatDate(data.updatedAt)}` : 'Ждем данные';
  renderStoreOptions();
  renderStats();
  renderWarnings();
  renderBackgroundPosters();
  renderDeals();
  startCountdown();
}

function renderBackgroundPosters() {
  const posters = state.deals
    .filter(deal => deal.image)
    .slice(0, 10);

  if (posters.length < 2) return;

  const lanes = [document.querySelector('.lane-a'), document.querySelector('.lane-b')];
  for (const [laneIndex, lane] of lanes.entries()) {
    if (!lane) continue;
    const laneDeals = posters.filter((_, index) => index % 2 === laneIndex).slice(0, 5);
    lane.innerHTML = laneDeals.map(deal => `
      <div class="mini-poster has-image">
        <span>${escapeHtml(deal.title)}</span>
        <small>${deal.discount ? `-${deal.discount}%` : 'SALE'}</small>
      </div>
    `).join('');

    [...lane.querySelectorAll('.mini-poster')].forEach((poster, index) => {
      const deal = laneDeals[index];
      poster.style.backgroundImage = `linear-gradient(180deg, rgba(0,0,0,.05), rgba(0,0,0,.72)), url("${String(deal.image).replaceAll('"', '%22')}")`;
    });
  }
}

function updateCountdown() {
  const nextRefresh = $('#nextRefresh');
  if (!nextRefresh || !state.updatedAt) return;
  const elapsed = Date.now() - new Date(state.updatedAt).getTime();
  const left = Math.max(0, Math.ceil((state.nextRefreshMs - elapsed) / 1000));
  nextRefresh.textContent = `Автообновление через ${left} сек. Регион: РФ`;
}

function startCountdown() {
  clearInterval(countdownTimer);
  updateCountdown();
  countdownTimer = setInterval(updateCountdown, 1000);
}

function syncTabs() {
  const selectedStore = storeFilter.value || 'all';
  for (const tab of dealTabs) {
    tab.classList.toggle('active', tab.dataset.storeTab === selectedStore);
  }
  const allDealsCount = $('#allDealsCount');
  if (allDealsCount) allDealsCount.textContent = state.deals.length;
}

function renderStoreOptions() {
  const current = storeFilter.value;
  const names = [...new Set(['all', ...state.stores.map(s => s.name), ...state.deals.map(d => d.store)])];
  storeFilter.innerHTML = names.map(name => `<option value="${escapeHtml(name)}">${name === 'all' ? 'Все магазины' : escapeHtml(name)}</option>`).join('');
  storeFilter.value = names.includes(current) ? current : 'all';
  syncTabs();
}

function renderStats() {
  $('#storeStats').innerHTML = state.stores.map((store, index) => `
    <article class="stat ${store.ok ? '' : 'error'}" style="animation-delay: ${index * 80}ms">
      <small>${escapeHtml(store.name)}</small>
      <strong>${store.count}</strong>
      <small>${store.ok ? 'скидок найдено' : escapeHtml(store.error || 'ошибка')}</small>
    </article>
  `).join('');
}

function renderWarnings() {
  warningsBox.hidden = state.warnings.length === 0;
  warningsBox.innerHTML = state.warnings.map(warning => `<p>${escapeHtml(warning)}</p>`).join('');
}

function getFilteredDeals() {
  const query = searchInput.value.trim().toLowerCase();
  const selectedStore = storeFilter.value;
  let deals = state.deals.filter(deal => {
    const byStore = selectedStore === 'all' || deal.store === selectedStore;
    const bySearch = !query || deal.title.toLowerCase().includes(query);
    return byStore && bySearch;
  });

  if (sortFilter.value === 'title') deals.sort((a, b) => a.title.localeCompare(b.title, 'ru'));
  if (sortFilter.value === 'store') deals.sort((a, b) => a.store.localeCompare(b.store, 'ru'));
  if (sortFilter.value === 'discount') deals.sort((a, b) => (b.discount || 0) - (a.discount || 0));

  return deals;
}

function renderDeals() {
  const deals = getFilteredDeals();
  const visibleDeals = deals.slice(0, visibleLimit);
  const fragment = document.createDocumentFragment();

  grid.replaceChildren();
  for (const [index, deal] of visibleDeals.entries()) {
    const node = template.content.cloneNode(true);
    const card = node.querySelector('.deal-card');
    const cover = node.querySelector('.cover');
    card.style.animationDelay = `${Math.min(index * 12, 180)}ms`;
    card.classList.add(storeClass(deal.store));
    if (deal.image) cover.style.backgroundImage = `linear-gradient(180deg, rgba(0,0,0,0), rgba(0,0,0,.18)), url("${deal.image}")`;
    card.querySelector('.store-mark').textContent = storeMark(deal.store);
    card.querySelector('.store').textContent = deal.store;
    card.querySelector('.discount').textContent = deal.discount ? `-${deal.discount}%` : 'SALE';
    card.querySelector('h2').textContent = deal.title;
    card.querySelector('.old-price').textContent = deal.originalPrice || '';
    card.querySelector('.new-price').textContent = deal.salePrice || 'Скидка';
    card.querySelector('.ends').textContent = deal.endsAt ? `До ${formatDate(deal.endsAt)}` : deal.source || '';
    const region = regionStatus(deal);
    const regionElement = card.querySelector('.region-status');
    regionElement.textContent = region.text;
    regionElement.className = `region-status ${region.className}`;
    const link = card.querySelector('.open-link');
    link.href = deal.url || '#';
    fragment.appendChild(node);
  }

  grid.appendChild(fragment);
  emptyState.hidden = deals.length !== 0;
  loadMoreBtn.hidden = visibleDeals.length >= deals.length;
  loadMoreBtn.textContent = `Показать ещё (${Math.min(LOAD_MORE_STEP, deals.length - visibleDeals.length)})`;
  resultsInfo.textContent = deals.length
    ? `Показано ${visibleDeals.length} из ${deals.length}. Карточки подгружаются порциями для плавной работы.`
    : '';
  syncTabs();
}

function scheduleRender({ resetLimit = false } = {}) {
  if (resetLimit) visibleLimit = INITIAL_VISIBLE_LIMIT;
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => {
    requestAnimationFrame(renderDeals);
  }, 120);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]));
}

async function searchMoreDeals(query) {
  const cleanQuery = query.trim();
  if (cleanQuery.length < 2 || cleanQuery === lastRemoteSearch) return;
  lastRemoteSearch = cleanQuery;

  try {
    if (searchController) searchController.abort();
    searchController = new AbortController();
    const response = await fetch(`/api/search?q=${encodeURIComponent(cleanQuery)}`, { signal: searchController.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    mergeDeals(data.deals || []);
    renderStoreOptions();
    renderStats();
    renderBackgroundPosters();
    scheduleRender({ resetLimit: true });
  } catch (error) {
    if (error.name !== 'AbortError') console.warn('Поиск дополнительных скидок не удался:', error);
  }
}

function queueRemoteSearch() {
  clearTimeout(searchTimer);
  const query = searchInput.value.trim();
  if (query.length < 2) {
    lastRemoteSearch = '';
    return;
  }
  searchTimer = setTimeout(() => searchMoreDeals(query), 700);
}

async function loadOnce(force = false) {
  const response = await fetch(`/api/deals${force ? '?refresh=1' : ''}`);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  applyData(await response.json());
}

for (const tab of dealTabs) {
  tab.addEventListener('click', () => {
    storeFilter.value = tab.dataset.storeTab || 'all';
    syncTabs();
    scheduleRender({ resetLimit: true });
    document.querySelector('.controls')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

loadMoreBtn.addEventListener('click', () => {
  visibleLimit += LOAD_MORE_STEP;
  renderDeals();
});

$('#refreshBtn').addEventListener('click', async () => {
  $('#refreshBtn').disabled = true;
  try { await loadOnce(true); } finally { $('#refreshBtn').disabled = false; }
});
searchInput.addEventListener('input', () => {
  scheduleRender({ resetLimit: true });
  queueRemoteSearch();
});
storeFilter.addEventListener('change', () => {
  syncTabs();
  scheduleRender({ resetLimit: true });
});
sortFilter.addEventListener('change', () => scheduleRender({ resetLimit: true }));

const events = new EventSource('/api/events');
events.addEventListener('open', () => setLiveStatus(true, 'Live подключено'));
events.addEventListener('deals', event => {
  setLiveStatus(true, 'Live подключено');
  applyData(JSON.parse(event.data));
});
events.addEventListener('error', () => setLiveStatus(false, 'Live переподключается'));

function scheduleAutoLoad() {
  setTimeout(async () => {
    try {
      await loadOnce(false);
    } catch (error) {
      console.warn('Автообновление не удалось:', error);
    } finally {
      scheduleAutoLoad();
    }
  }, state.nextRefreshMs || 60000);
}

loadOnce().catch(error => {
  setLiveStatus(false, `Ошибка загрузки: ${error.message}`);
});
scheduleAutoLoad();
