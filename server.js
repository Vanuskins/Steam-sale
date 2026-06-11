
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const COUNTRY = (process.env.COUNTRY || 'RU').toUpperCase();
const LOCALE = process.env.LOCALE || 'ru-RU';
const CURRENCY = process.env.CURRENCY || (COUNTRY === 'RU' ? 'RUB' : '');
const REFRESH_MS = Math.max(15000, Number(process.env.REFRESH_MS || 60000));
const REQUEST_TIMEOUT_MS = Math.max(3000, Number(process.env.REQUEST_TIMEOUT_MS || 12000));
const MAX_STEAM_DEALS = Math.max(100, Number(process.env.MAX_STEAM_DEALS || 1500));
const STEAM_PAGE_SIZE = Math.min(100, Math.max(25, Number(process.env.STEAM_PAGE_SIZE || 100)));
const STEAM_SEARCH_LIMIT = Math.min(300, Math.max(50, Number(process.env.STEAM_SEARCH_LIMIT || 150)));

const clients = new Set();
let cache = { updatedAt: null, nextRefreshMs: REFRESH_MS, stores: [], deals: [], warnings: [] };
let refreshInProgress = false;

function json(res, status, payload) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*'
  });
  res.end(JSON.stringify(payload));
}

function normalizePrice(value, currency = CURRENCY) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (Number.isNaN(n)) return String(value);
  return new Intl.NumberFormat(LOCALE, { style: 'currency', currency: currency || 'USD' }).format(n);
}

function safeUrl(url) {
  try { return new URL(url).toString(); } catch { return '#'; }
}

async function fetchJson(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      ...options,
      headers: {
        'accept': 'application/json,text/plain,*/*',
        'user-agent': 'GameDealsRadar/1.0',
        ...(options.headers || {})
      },
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function decodeHtml(value = '') {
  return String(value)
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripTags(value = '') {
  return decodeHtml(String(value).replace(/<[^>]*>/g, ''));
}

function parseSteamSearchDeals(html = '') {
  const rows = html.split(/<a\s+href=/i).slice(1);
  const deals = [];

  for (const rawRow of rows) {
    const row = '<a href=' + rawRow;
    const appId = row.match(/data-ds-appid="(\d+)"/)?.[1];
    if (!appId) continue;

    const discount = Number(row.match(/data-discount="(\d+)"/)?.[1] || row.match(/discount_pct">-?(\d+)%/)?.[1] || 0);
    if (!discount) continue;

    const title = stripTags(row.match(/<span class="title">([\s\S]*?)<\/span>/)?.[1] || 'Без названия');
    const href = decodeHtml(row.match(/^<a href="([^"]+)"/)?.[1] || `https://store.steampowered.com/app/${appId}`);
    const capsule = decodeHtml(row.match(/<div class="search_capsule"><img src="([^"]+)"/)?.[1] || '');
    const originalPrice = stripTags(row.match(/discount_original_price">([\s\S]*?)<\/div>/)?.[1] || '');
    const salePrice = stripTags(row.match(/discount_final_price">([\s\S]*?)<\/div>/)?.[1] || '');
    const finalPriceRaw = Number(row.match(/data-price-final="(\d+)"/)?.[1] || 0) / 100;

    deals.push({
      id: `steam-${appId}`,
      store: 'Steam',
      title,
      discount,
      originalPrice: originalPrice || null,
      salePrice: salePrice || (finalPriceRaw ? normalizePrice(finalPriceRaw, CURRENCY || 'RUB') : null),
      image: `https://cdn.akamai.steamstatic.com/steam/apps/${appId}/header.jpg`,
      fallbackImage: capsule,
      url: safeUrl(href.split('?')[0]),
      endsAt: null,
      source: 'Steam Search Specials',
      regionAvailable: COUNTRY === 'RU' ? true : null,
      regionText: COUNTRY === 'RU' ? 'Доступна к покупке в РФ' : 'Регион РФ не проверялся'
    });
  }

  return deals;
}

async function getSteamSearchDeals({ query = '', maxDeals = MAX_STEAM_DEALS } = {}) {
  const cc = COUNTRY;
  const allDeals = [];
  const seen = new Set();
  let totalCount = maxDeals;

  for (let start = 0; start < Math.min(totalCount, maxDeals); start += STEAM_PAGE_SIZE) {
    const params = new URLSearchParams({
      start: String(start),
      count: String(STEAM_PAGE_SIZE),
      dynamic_data: '',
      sort_by: '_ASC',
      force_infinite: '1',
      specials: '1',
      infinite: '1',
      cc,
      l: 'russian'
    });
    if (query) params.set('term', query);
    const data = await fetchJson(`https://store.steampowered.com/search/results/?${params.toString()}`);
    totalCount = Math.min(Number(data?.total_count || maxDeals), maxDeals);
    const pageDeals = parseSteamSearchDeals(data?.results_html || '');
    for (const deal of pageDeals) {
      if (seen.has(deal.id)) continue;
      seen.add(deal.id);
      allDeals.push(deal);
    }
    if (!pageDeals.length) break;
  }

  return allDeals;
}

async function getSteamFeaturedDealsFallback() {
  const cc = COUNTRY;
  const url = `https://store.steampowered.com/api/featuredcategories?cc=${encodeURIComponent(cc)}&l=russian`;
  const data = await fetchJson(url);
  const items = data?.specials?.items || [];
  return items
    .filter(item => Number(item.discount_percent || 0) > 0)
    .map(item => {
      const original = item.original_price ? item.original_price / 100 : null;
      const final = item.final_price ? item.final_price / 100 : null;
      return {
        id: `steam-${item.id}`,
        store: 'Steam',
        title: item.name || 'Без названия',
        discount: Number(item.discount_percent || 0),
        originalPrice: normalizePrice(original, item.currency || CURRENCY || 'USD'),
        salePrice: normalizePrice(final, item.currency || CURRENCY || 'USD'),
        image: item.large_capsule_image || item.small_capsule_image || '',
        url: safeUrl(`https://store.steampowered.com/app/${item.id}`),
        endsAt: null,
        source: 'Steam Store API',
        regionAvailable: cc === 'RU' ? Boolean(item.currency) : null,
        regionText: cc === 'RU'
          ? (item.currency ? 'Доступна к покупке в РФ' : 'Недоступна к покупке в РФ')
          : 'Регион РФ не проверялся'
      };
    });
}

async function getSteamDeals() {
  const deals = await getSteamSearchDeals({ maxDeals: MAX_STEAM_DEALS });
  if (deals.length) return deals;
  return getSteamFeaturedDealsFallback();
}

async function getEpicDeals() {
  // Public Epic endpoint reliably returns active promotions and free games. It is not a complete list of every discount.
  const country = COUNTRY;
  const locale = LOCALE;
  const url = `https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=${encodeURIComponent(locale)}&country=${encodeURIComponent(country)}&allowCountries=${encodeURIComponent(country)}`;
  const data = await fetchJson(url);
  const elements = data?.data?.Catalog?.searchStore?.elements || [];
  return elements
    .map(item => {
      const price = item?.price?.totalPrice || {};
      const original = Number(price.originalPrice || 0) / 100;
      const discountPrice = Number(price.discountPrice ?? price.originalPrice ?? 0) / 100;
      const discount = original > 0 ? Math.round(((original - discountPrice) / original) * 100) : (discountPrice === 0 ? 100 : 0);
      const slug = item?.catalogNs?.mappings?.[0]?.pageSlug || item?.productSlug || item?.urlSlug || '';
      const image = item?.keyImages?.find(x => x.type === 'OfferImageWide')?.url || item?.keyImages?.[0]?.url || '';
      const promo = item?.promotions?.promotionalOffers?.[0]?.promotionalOffers?.[0] || item?.promotions?.upcomingPromotionalOffers?.[0]?.promotionalOffers?.[0] || null;
      return {
        id: `epic-${item.id || item.namespace || item.title}`,
        store: 'Epic Games Store',
        title: item.title || 'Без названия',
        discount,
        originalPrice: normalizePrice(original, price.currencyCode || CURRENCY || 'USD'),
        salePrice: normalizePrice(discountPrice, price.currencyCode || CURRENCY || 'USD'),
        image,
        url: safeUrl(slug ? `https://store.epicgames.com/p/${slug}` : 'https://store.epicgames.com/'),
        endsAt: promo?.endDate || null,
        source: 'Epic public promotions endpoint',
        regionAvailable: country === 'RU' ? Boolean(price.currencyCode) : null,
        regionText: country === 'RU'
          ? (price.currencyCode ? 'Доступна к покупке в РФ' : 'Недоступна к покупке в РФ')
          : 'Регион РФ не проверялся'
      };
    })
    .filter(item => item.discount > 0);
}

async function collectDeals() {
  const warnings = [];
  const jobs = [
    ['Steam', getSteamDeals],
    ['Epic Games Store', getEpicDeals]
  ];

  const results = await Promise.allSettled(jobs.map(async ([name, fn]) => {
    const value = await fn();
    if (Array.isArray(value)) return { name, deals: value };
    if (value.warning) warnings.push(value.warning);
    return { name, deals: value.deals || [] };
  }));

  const stores = [];
  const deals = [];
  for (let i = 0; i < results.length; i++) {
    const name = jobs[i][0];
    const result = results[i];
    if (result.status === 'fulfilled') {
      stores.push({ name, ok: true, count: result.value.deals.length });
      deals.push(...result.value.deals);
    } else {
      stores.push({ name, ok: false, count: 0, error: result.reason?.message || String(result.reason) });
      warnings.push(`${name}: не удалось загрузить данные, ${result.reason?.message || result.reason}`);
    }
  }

  deals.sort((a, b) => (b.discount || 0) - (a.discount || 0));
  return { updatedAt: new Date().toISOString(), nextRefreshMs: REFRESH_MS, country: COUNTRY, stores, deals, warnings };
}

async function refreshCache(force = false) {
  if (refreshInProgress) return cache;
  if (!force && cache.updatedAt && Date.now() - new Date(cache.updatedAt).getTime() < REFRESH_MS) return cache;
  refreshInProgress = true;
  try {
    cache = await collectDeals();
    broadcast(cache);
  } finally {
    refreshInProgress = false;
  }
  return cache;
}

function broadcast(payload) {
  const message = `event: deals\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of clients) res.write(message);
}

async function serveStatic(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  const filePath = path.join(__dirname, 'public', pathname);
  if (!filePath.startsWith(path.join(__dirname, 'public')) || !existsSync(filePath)) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
  res.writeHead(200, { 'content-type': `${types[ext] || 'application/octet-stream'}; charset=utf-8` });
  res.end(await readFile(filePath));
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname === '/api/deals') {
      const data = await refreshCache(url.searchParams.get('refresh') === '1');
      return json(res, 200, data);
    }
    if (url.pathname === '/api/search') {
      const query = (url.searchParams.get('q') || '').trim();
      if (query.length < 2) return json(res, 200, { deals: [] });
      const deals = await getSteamSearchDeals({ query, maxDeals: STEAM_SEARCH_LIMIT });
      return json(res, 200, { updatedAt: new Date().toISOString(), country: COUNTRY, deals });
    }
    if (url.pathname === '/api/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'access-control-allow-origin': '*'
      });
      clients.add(res);
      res.write(`event: deals\ndata: ${JSON.stringify(cache)}\n\n`);
      req.on('close', () => clients.delete(res));
      return;
    }
    return serveStatic(req, res);
  } catch (error) {
    return json(res, 500, { error: error.message });
  }
});

server.listen(PORT, async () => {
  console.log(`Game Deals Radar запущен: http://localhost:${PORT}`);
  console.log(`Регион: ${COUNTRY}, язык: ${LOCALE}, автообновление: ${Math.round(REFRESH_MS / 1000)} сек.`);
  await refreshCache(true).catch(error => console.error('Первичная загрузка не удалась:', error));
});

setInterval(() => refreshCache(true).catch(error => console.error('Автообновление не удалось:', error)), REFRESH_MS);
