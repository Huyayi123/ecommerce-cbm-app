import { availabilityStatusFor } from './_lib/takealotHistoricalSales.js';

const DEFAULT_STORES = ['Bestby', 'Arfast', 'Aicom', 'MegaValue', 'KeepFit', 'Lifon', 'PatPaw'];
const SMALL_STORES = ['MegaValue', 'KeepFit', 'PatPaw', 'Lifon'];
const MAIN_STORES = ['Bestby', 'Arfast', 'Aicom'];
const SMALL_STORE_START_DATE = '2026-12-18';

function envStoreConfig() {
  try {
    const parsed = JSON.parse(process.env.TAKEALOT_STORES_JSON || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function apiKeyForStore(storeName, requireStoreKey = false) {
  const config = envStoreConfig().find((item) => item && (
    requireStoreKey ? String(item.name).trim().toLowerCase() === storeName.toLowerCase() : item.name === storeName
  ));
  if (config?.apiKeyEnv && process.env[config.apiKeyEnv]) return process.env[config.apiKeyEnv];
  if (config?.apiKey) return config.apiKey;
  const storeSpecificEnv = `TAKEALOT_API_KEY_${storeName.replace(/[^a-z0-9]/gi, '_').toUpperCase()}`;
  if (process.env[storeSpecificEnv]) return process.env[storeSpecificEnv];
  return requireStoreKey ? '' : process.env.TAKEALOT_API_KEY || '';
}

function rowsFromPayload(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.results)) return payload.results;
  if (Array.isArray(payload?.offers)) return payload.offers;
  if (Array.isArray(payload?.data)) return payload.data;
  if (Array.isArray(payload?.items)) return payload.items;
  return [];
}

function numberFromEnv(name, fallback) {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function skuFor(row) {
  return String(row?.sku ?? row?.seller_sku ?? row?.merchant_sku ?? row?.offer_sku ?? '').replace(/\s+/g, '').toUpperCase();
}

function tsinFor(row) {
  return String(row?.tsin_id ?? row?.tsin ?? row?.product_id ?? '').trim();
}

function titleFor(row) {
  return String(row?.title ?? row?.product_title ?? row?.name ?? row?.product_name ?? '').trim();
}

function rowKey(row) {
  return String(row?.offer_id ?? row?.sku ?? row?.barcode ?? JSON.stringify(row)).trim();
}

function isDisabledRow(row) {
  return String(row?.status ?? '').trim().toLowerCase().startsWith('disabled');
}

function normalizeImageUrl(value) {
  return String(value ?? '').replace(/^http:\/\/takealot\.s3\.amazonaws\.com\//i, 'https://takealot.s3.amazonaws.com/');
}

function isHttpUrl(value) {
  return /^https?:\/\//i.test(value);
}

function isImageUrl(value) {
  return isHttpUrl(value) && /\.(jpg|jpeg|png|webp|gif)(\?|#|$)/i.test(value);
}

function findImageUrl(value, depth = 0, allowAnyHttpUrl = false) {
  if (depth > 5 || value === null || value === undefined) return '';
  if (typeof value === 'string') {
    return (allowAnyHttpUrl ? isHttpUrl(value) : isImageUrl(value)) ? normalizeImageUrl(value) : '';
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findImageUrl(item, depth + 1, allowAnyHttpUrl);
      if (found) return found;
    }
    return '';
  }
  if (typeof value === 'object') {
    const record = value;
    const priorityKeys = ['image_url', 'imageUrl', 'image', 'images', 'thumbnail', 'thumbnail_url', 'product_image', 'lead_image', 'main_image'];
    for (const key of priorityKeys) {
      const found = findImageUrl(record[key], depth + 1, true);
      if (found) return found;
    }
    for (const item of Object.values(record)) {
      const found = findImageUrl(item, depth + 1);
      if (found) return found;
    }
  }
  return '';
}

function supabaseHeaders(extra = {}) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error('Missing SUPABASE_SERVICE_ROLE_KEY');
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    ...extra,
  };
}

function supabaseUrl(path) {
  const base = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  if (!base) throw new Error('Missing SUPABASE_URL or VITE_SUPABASE_URL');
  return `${base.replace(/\/$/, '')}/rest/v1/${path}`;
}

async function supabaseRequest(method, path, body, headers = {}) {
  const response = await fetch(supabaseUrl(path), {
    method,
    headers: supabaseHeaders(headers),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.message || payload.error || `Supabase request failed: ${response.status}`);
  }
  if (response.status === 204) return null;
  return response.json().catch(() => null);
}

async function fetchExistingSkuMap() {
  const existing = new Map();
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const rows = await supabaseRequest('GET', `sku_items?select=id,sku,tsin&sku=not.is.null&order=sku.asc&offset=${from}&limit=${pageSize}`);
    const data = Array.isArray(rows) ? rows : [];
    for (const row of data) {
      const sku = String(row.sku ?? '').trim().toUpperCase();
      const normalizedSku = sku.replace(/\s+/g, '');
      if (normalizedSku) existing.set(normalizedSku, { id: row.id, sku: normalizedSku, tsin: String(row.tsin ?? '').trim() });
    }
    if (data.length < pageSize) break;
  }
  return existing;
}

async function fetchTakealotRows(storeName) {
  const apiKey = apiKeyForStore(storeName);
  if (!apiKey) throw new Error(`Store ${storeName} has no Takealot API Key configured`);
  const baseUrl = process.env.TAKEALOT_API_BASE_URL || 'https://seller-api.takealot.com';
  const inventoryPath = process.env.TAKEALOT_INVENTORY_PATH || '/v2/offers';
  const pageSize = numberFromEnv('TAKEALOT_PAGE_SIZE', 100);
  const maxPages = numberFromEnv('TAKEALOT_MAX_PAGES', 50);
  const headers = { Accept: 'application/json', Authorization: `Key ${apiKey}` };
  const rows = [];
  const seenKeys = new Set();
  let disabledSkipped = 0;
  let totalResults = null;
  let pagesFetched = 0;

  for (let pageNumber = 1; pageNumber <= maxPages; pageNumber += 1) {
    const url = new URL(inventoryPath, baseUrl);
    url.searchParams.set('page_size', String(pageSize));
    url.searchParams.set('page_number', String(pageNumber));
    const upstream = await fetch(url, { headers });
    const payload = await upstream.json().catch(() => ({}));
    if (!upstream.ok) throw new Error(payload.message || payload.error || `Takealot API request failed: ${upstream.status}`);
    const pageRows = rowsFromPayload(payload);
    const payloadTotal = Number(payload?.total_results);
    if (payload?.total_results != null && Number.isFinite(payloadTotal)) totalResults = payloadTotal;
    pagesFetched = pageNumber;

    let newRowsOnPage = 0;
    for (const row of pageRows) {
      const key = rowKey(row);
      if (!key || seenKeys.has(key)) continue;
      seenKeys.add(key);
      newRowsOnPage += 1;
      if (isDisabledRow(row)) {
        disabledSkipped += 1;
        continue;
      }
      rows.push(row);
    }

    if (pageRows.length < pageSize) break;
    if (newRowsOnPage === 0) break;
    if (totalResults !== null && seenKeys.size >= totalResults) break;
  }

  return { rows, disabledSkipped, totalResults, pagesFetched };
}

async function fetchSmallStoreRows(storeName) {
  const apiKey = apiKeyForStore(storeName, true);
  if (!apiKey) throw new Error(`Store ${storeName} has no Takealot API Key configured`);
  const url = new URL(process.env.TAKEALOT_INVENTORY_PATH || '/v2/offers', process.env.TAKEALOT_API_BASE_URL || 'https://seller-api.takealot.com');
  // The live v2 listing advances by five offers per page even when page_size is larger.
  const pageSize = 5;
  const maxPages = numberFromEnv('TAKEALOT_SMALL_STORE_MAX_PAGES', 300);
  const headers = { Accept: 'application/json', Authorization: `Key ${apiKey}` };
  async function fetchPage(number) {
    const page = new URL(url);
    page.searchParams.set('page_size', String(pageSize));
    page.searchParams.set('page_number', String(number));
    page.searchParams.set('sort_key', 'offer_id');
    page.searchParams.set('sort_dir', 'asc');
    const response = await fetch(page, { headers, redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`Takealot page ${number} failed: HTTP ${response.status}`);
    const payload = await response.json();
    if (!Array.isArray(payload.offers) || !Number.isSafeInteger(payload.total_results) || payload.total_results < 0) {
      throw new Error('Unexpected Takealot offer list response');
    }
    return payload;
  }
  const first = await fetchPage(1);
  const pagesFetched = Math.max(1, Math.ceil(first.total_results / pageSize));
  if (pagesFetched > maxPages) throw new Error(`Offer scan requires ${pagesFetched} pages, exceeding the configured limit`);
  const rows = [...first.offers];
  const concurrency = 4;
  for (let start = 2; start <= pagesFetched; start += concurrency) {
    const numbers = Array.from({ length: Math.min(concurrency, pagesFetched - start + 1) }, (_, index) => start + index);
    const pages = await Promise.all(numbers.map(fetchPage));
    for (const page of pages) {
      if (page.total_results !== first.total_results) throw new Error('Takealot offer count changed during the scan');
      rows.push(...page.offers);
    }
  }
  const distinct = new Set(rows.map((row) => String(row?.offer_id ?? '').trim()));
  if (rows.length !== first.total_results || distinct.size !== first.total_results || distinct.has('')) {
    throw new Error('Offer scan contained duplicates or missing offers');
  }
  return { rows, pagesFetched };
}

function offerTimestamp(value) {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^(\d{4}-\d{2}-\d{2})(?:[ T]([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(\.\d{1,3})?(Z|[+-]\d{2}:?\d{2})?)?$/);
  if (!match) return null;
  const [, date, hour = '00', minute = '00', second = '00', fraction = '', offset = '+02:00'] = match;
  const midnight = new Date(date);
  if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== date) return null;
  const timestamp = Date.parse(`${date}T${hour}:${minute}:${second}${fraction}${offset}`);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

export async function syncSmallStoreOffers({ store, dryRun = false } = {}) {
  const selected = store ? SMALL_STORES.filter((name) => name.toLowerCase() === store.trim().toLowerCase()) : SMALL_STORES;
  if (!selected.length) throw new Error('Unknown small store');
  const cutoff = offerTimestamp(process.env.TAKEALOT_SMALL_STORE_FROM?.trim() || SMALL_STORE_START_DATE);
  const createdField = process.env.TAKEALOT_SMALL_STORE_CREATED_FIELD?.trim() || 'date_created';
  if (!cutoff || !createdField || !/^[a-zA-Z_]\w*$/.test(createdField)) {
    throw new Error('Configure a valid TAKEALOT_SMALL_STORE_FROM and creation date field before syncing');
  }

  const stores = [];
  for (const storeName of selected) {
    try {
      const { rows, pagesFetched } = await fetchSmallStoreRows(storeName);
      const eligible = new Map();
      let missingCreatedAt = 0;
      let knownStatuses = 0;
      let datedRows = 0;
      for (const row of rows) {
        const availability = availabilityStatusFor(row);
        if (availability !== 'unknown') knownStatuses++;
        const created = offerTimestamp(row?.[createdField]);
        if (created) datedRows++;
        if (availability !== 'not_buyable') continue;
        if (!created) {
          missingCreatedAt++;
          continue;
        }
        const sku = String(row?.sku ?? row?.seller_sku ?? row?.merchant_sku ?? row?.offer_sku ?? '').trim();
        if (!sku || created < cutoff || (eligible.get(sku)?.offer_created_at ?? '') > created) continue;
        eligible.set(sku, {
          sku,
          product_name: titleFor(row) || null,
          offer_created_at: created,
          image_url: findImageUrl(row?.image_url, 0, true) || null,
        });
      }
      if (rows.length && !knownStatuses) throw new Error('Takealot 未返回可识别的商品可售状态。');
      if (rows.length && !datedRows) throw new Error('Takealot 未返回可识别的商品创建日期。');
      const offers = [...eligible.values()];
      if (!dryRun) {
        await supabaseRequest('POST', 'rpc/sync_new_product_not_buyable_offers', {
          p_store_key: storeName.toLowerCase(),
          p_offers: offers,
        });
      }
      stores.push({ store: storeName, pagesFetched, checked: rows.length, eligible: offers.length, missingCreatedAt });
    } catch (error) {
      stores.push({ store: storeName, error: error.message });
    }
  }
  return { ok: stores.every((result) => !result.error), dryRun, cutoff, stores };
}

function skuInsertRow(row, storeName) {
  const sku = skuFor(row);
  return {
    id: `takealot-${sku}`,
    sku,
    tsin: tsinFor(row),
    product_name: '',
    english_name: titleFor(row),
    image_url: findImageUrl(row),
    manufacturer_name: '',
    shop_name: storeName,
    buyer_name: '',
    purchase_price: 0,
    unit_cbm: 0,
    total_cbm: 0,
    total_quantity: 0,
    box_length_cm: 0,
    box_width_cm: 0,
    box_height_cm: 0,
    units_per_carton: 0,
    notes: '',
    is_seasonal: false,
    storage_location: '',
    purchase_url: '',
    updated_at: new Date().toISOString(),
  };
}

async function updateExistingTsinRows(rows) {
  if (rows.length === 0) return;
  for (let index = 0; index < rows.length; index += 200) {
    const chunk = rows.slice(index, index + 200);
    try {
      await supabaseRequest('POST', 'sku_items?on_conflict=id', chunk, {
        Prefer: 'resolution=merge-duplicates,return=minimal',
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/tsin|schema cache|PGRST204/i.test(message)) {
        throw new Error(`sku_items 表缺少 tsin 字段，请先执行 Supabase SQL：alter table public.sku_items add column if not exists tsin text; 原始错误：${message}`);
      }
      throw error;
    }
  }
}

async function insertSkuRows(rows) {
  if (rows.length === 0) return;
  for (let index = 0; index < rows.length; index += 200) {
    const chunk = rows.slice(index, index + 200);
    try {
      await supabaseRequest('POST', 'sku_items?on_conflict=id', chunk, {
        Prefer: 'resolution=ignore-duplicates,return=minimal',
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/tsin/i.test(message)) {
        throw new Error(`sku_items 表缺少 tsin 字段，请先执行 Supabase SQL：alter table public.sku_items add column if not exists tsin text; 原始错误：${message}`);
      }
      if (!/storage_location|purchase_url|schema cache|PGRST204/i.test(message)) throw error;
      const legacyChunk = chunk.map(({ storage_location, purchase_url, ...row }) => row);
      await supabaseRequest('POST', 'sku_items?on_conflict=id', legacyChunk, {
        Prefer: 'resolution=ignore-duplicates,return=minimal',
      });
    }
  }
}

async function syncNewSkus(stores = DEFAULT_STORES, options = {}) {
  const dryRun = Boolean(options.dryRun);
  const existingSkus = await fetchExistingSkuMap();
  const summary = [];
  const insertedRows = [];
  const updatedTsinRows = [];

  for (const storeName of stores) {
    const result = {
      store: storeName,
      checked: 0,
      inserted: 0,
      skippedExisting: 0,
      skippedDisabled: 0,
      skippedNoSku: 0,
      updatedTsin: 0,
      failed: '',
      pagesFetched: 0,
      totalResults: null,
    };

    try {
      const { rows, disabledSkipped, totalResults, pagesFetched } = await fetchTakealotRows(storeName);
      result.skippedDisabled = disabledSkipped;
      result.pagesFetched = pagesFetched;
      result.totalResults = totalResults;
      const rowsToInsert = [];
      for (const row of rows) {
        result.checked += 1;
        const sku = skuFor(row);
        if (!sku) {
          result.skippedNoSku += 1;
          continue;
        }
        const tsin = tsinFor(row);
        const existing = existingSkus.get(sku);
        if (existing) {
          result.skippedExisting += 1;
          if (tsin && existing.tsin !== tsin) {
            updatedTsinRows.push({ id: existing.id, tsin, updated_at: new Date().toISOString() });
            existingSkus.set(sku, { ...existing, tsin });
            result.updatedTsin += 1;
          }
          continue;
        }
        existingSkus.set(sku, { id: `takealot-${sku}`, sku, tsin });
        const insertRow = skuInsertRow(row, storeName);
        rowsToInsert.push(insertRow);
      }
      if (!dryRun) {
        await insertSkuRows(rowsToInsert);
      }
      result.inserted = rowsToInsert.length;
      insertedRows.push(...rowsToInsert);
    } catch (error) {
      result.failed = error instanceof Error ? error.message : String(error);
    }
    summary.push(result);
  }

  if (!dryRun) {
    await updateExistingTsinRows(updatedTsinRows);
  }

  return {
    dryRun,
    stores,
    inserted: insertedRows.length,
    updatedTsin: updatedTsinRows.length,
    insertedSkus: insertedRows.map((row) => ({ sku: row.sku, tsin: row.tsin, shopName: row.shop_name, englishName: row.english_name })),
    summary,
  };
}

function storesFromRequest(request) {
  const raw = String(request.query?.stores || request.query?.store || '').trim();
  if (!raw) return DEFAULT_STORES;
  return raw.split(',').map((store) => store.trim()).filter(Boolean);
}

async function launchPermission(authorization, roleCheck = 'is_admin') {
  const secret = process.env.CRON_SECRET;
  if (roleCheck === 'is_admin' && secret && authorization === `Bearer ${secret}`) return 200;
  if (typeof authorization !== 'string' || !/^Bearer [^\s]+$/.test(authorization)) return 401;
  const base = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
  if (!base || !key) return 503;
  try {
    const url = new URL(`/rest/v1/rpc/${roleCheck}`, base);
    if (url.protocol !== 'https:') return 503;
    const result = await fetch(url, {
      method: 'POST',
      headers: { apikey: key, Authorization: authorization, 'Content-Type': 'application/json' },
      body: '{}',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (result.status === 401 || result.status === 403) return result.status;
    if (!result.ok) return 503;
    return await result.json() === true ? 200 : 403;
  } catch {
    return 503;
  }
}

async function verifyMainStoreOffer(request, response) {
  if (request.method !== 'POST') return response.status(405).json({ error: '请使用 POST。' });
  const permission = await launchPermission(request.headers?.authorization, 'is_editor');
  if (permission !== 200) return response.status(permission).json({ error: '无法验证上新操作权限。' });
  const id = request.query?.listing;
  if (typeof id !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) {
    return response.status(400).json({ error: '无效的上新记录。' });
  }
  try {
    const table = 'new_product_main_store_listings';
    const target = `id=eq.${id}&revoked_at=is.null`;
    const [listing] = await supabaseRequest('GET', `${table}?${target}&select=store_key,sku,verified_at`) ?? [];
    if (!listing) return response.status(404).json({ error: '上新记录不存在或已解除。' });
    if (listing.verified_at) return response.status(200).json({ verified: true });
    const store = MAIN_STORES.find((name) => name.toLowerCase() === listing.store_key);
    const apiKey = store && apiKeyForStore(store, true);
    if (!apiKey) return response.status(503).json({ error: '该大店铺尚未配置 Takealot API。' });
    const url = new URL('/v2/offers/offer', process.env.TAKEALOT_API_BASE_URL || 'https://seller-api.takealot.com');
    url.searchParams.set('identifier', `SKU${listing.sku}`);
    const upstream = await fetch(url, {
      headers: { Authorization: `Key ${apiKey}`, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    });
    if (upstream.status === 404) return response.status(200).json({ verified: false });
    if (!upstream.ok) return response.status(502).json({ error: `Takealot 核对失败（HTTP ${upstream.status}），已保留待验证记录。` });
    const offer = await upstream.json();
    const offerId = String(offer?.offer_id ?? '').trim();
    if (!offerId || String(offer?.sku ?? '').trim() !== listing.sku) {
      return response.status(200).json({ verified: false });
    }
    const updated = await supabaseRequest('PATCH', `${table}?${target}&verified_at=is.null`, {
      verified_at: new Date().toISOString(),
      takealot_offer_id: offerId,
    }, { Prefer: 'return=representation' });
    if (!updated?.length) {
      const [current] = await supabaseRequest('GET', `${table}?${target}&select=verified_at`) ?? [];
      if (!current?.verified_at) return response.status(409).json({ error: '上新记录已变更，请刷新后核对。' });
    }
    return response.status(200).json({ verified: true });
  } catch {
    return response.status(502).json({ error: '暂时无法核对大店铺 SKU，记录仍可重试。' });
  }
}

export default async function handler(request, response) {
  if (request.query?.mode === 'verify-main-store-offer') return verifyMainStoreOffer(request, response);
  if (request.query?.mode === 'small-store-offers') {
    if (request.method !== 'POST') return response.status(405).json({ error: 'Method not allowed' });
    const permission = await launchPermission(request.headers?.authorization);
    if (permission !== 200) return response.status(permission).json({ error: {
      401: '请重新登录后再同步。',
      403: '只有管理员可以同步新品。',
      503: '暂时无法验证管理员权限。',
    }[permission] });
    try {
      const store = String(request.query?.store || '').trim();
      if (!store && request.headers?.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
        return response.status(400).json({ error: '请选择要同步的店铺。' });
      }
      const result = await syncSmallStoreOffers({
        store,
        dryRun: request.query?.dryRun === '1',
      });
      return response.status(result.ok ? 200 : 502).json(result);
    } catch (error) {
      return response.status(400).json({ error: error.message });
    }
  }
  if (!['GET', 'POST'].includes(request.method || '')) {
    response.status(405).json({ error: 'Method not allowed' });
    return;
  }

  try {
    const dryRun = ['1', 'true', 'yes'].includes(String(request.query?.dryRun || '').trim().toLowerCase());
    const result = await syncNewSkus(storesFromRequest(request), { dryRun });
    response.status(200).json(result);
  } catch (error) {
    console.error(error);
    response.status(500).json({ error: error instanceof Error ? error.message : 'SKU new product sync failed' });
  }
}
