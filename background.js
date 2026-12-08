/**
 * background.js - Chrome MV3 Service Worker
 * 负责：免费 OSM 地标解析 & 地铁站查询、免费汇率拉取、Agoda 动态城市/地标 ID 解析、6 平台后台抓取调度与重抓
 */
importScripts('core.js');

const STORAGE_KEY = 'hotel_compare_state_v1';
const GEO_CACHE_KEY = 'hotel_compare_geo_cache_v1';
const FX_CACHE_KEY = 'hotel_compare_fx_cache_v1';
const QUNAR_CITY_CACHE_KEY = 'hotel_compare_qunar_cities_v1';
const PENDING_LOGIN_KEY = 'hotel_compare_pending_login_v1';
const QUNAR_BRIDGE_BASE = 'http://127.0.0.1:8766';
const TARGET_MIN_OFFERS = 36;

let qunarPollToken = 0;

// 记录等待用户登录后自动回抓的标签页（tabId -> { platform, targetUrl, nights, visitedLogin, autoRunning }）
const pendingLoginTabs = new Map();

async function savePendingLoginTab(tabId, info) {
  pendingLoginTabs.set(tabId, info);
  try {
    const store = (await getStorage(PENDING_LOGIN_KEY)) || {};
    store[String(tabId)] = {
      platform: info.platform,
      targetUrl: info.targetUrl,
      nights: info.nights,
      visitedLogin: Boolean(info.visitedLogin),
      ts: Date.now(),
    };
    // 清理 2 小时前的旧记录
    for (const k of Object.keys(store)) {
      if (Date.now() - (store[k].ts || 0) > 2 * 3600 * 1000) delete store[k];
    }
    await setStorage(PENDING_LOGIN_KEY, store);
  } catch (_) {}
}

async function getPendingLoginTab(tabId) {
  if (pendingLoginTabs.has(tabId)) return pendingLoginTabs.get(tabId);
  try {
    const store = (await getStorage(PENDING_LOGIN_KEY)) || {};
    const rec = store[String(tabId)];
    if (rec && Date.now() - (rec.ts || 0) < 2 * 3600 * 1000) {
      pendingLoginTabs.set(tabId, rec);
      return rec;
    }
  } catch (_) {}
  return null;
}

async function clearPendingLoginTab(tabId) {
  pendingLoginTabs.delete(tabId);
  try {
    const store = (await getStorage(PENDING_LOGIN_KEY)) || {};
    if (store[String(tabId)]) {
      delete store[String(tabId)];
      await setStorage(PENDING_LOGIN_KEY, store);
    }
  } catch (_) {}
}

function detectPlatformFromUrl(url) {
  if (!url) return null;
  try {
    const h = new URL(url).hostname.toLowerCase();
    if (h.includes('booking.com')) return 'booking';
    if (h.includes('agoda.com')) return 'agoda';
    if (h.includes('klook.com') || h.includes('klook.cn')) return 'klook';
    if (h.includes('airbnb.')) return 'airbnb';
    if (h.includes('qunar.com')) return 'qunar';
    if (h.includes('ly.com')) return 'tongcheng';
  } catch (_) {}
  return null;
}

async function getStorage(key) {
  return new Promise((resolve) => {
    chrome.storage.local.get([key], (res) => resolve(res ? res[key] : null));
  });
}

async function setStorage(key, value) {
  return new Promise((resolve) => {
    chrome.storage.local.set({ [key]: value }, resolve);
  });
}

async function notifyDashboards(message) {
  const dashUrl = chrome.runtime.getURL('index.html');
  const tabs = await chrome.tabs.query({});
  for (const t of tabs) {
    if (t.url && t.url.startsWith(dashUrl)) {
      chrome.tabs.sendMessage(t.id, message).catch(() => {});
    }
  }
}

async function openOrFocusDashboard() {
  const dashUrl = chrome.runtime.getURL('index.html');
  const tabs = await chrome.tabs.query({});
  const existing = tabs.find((t) => t.url && t.url.startsWith(dashUrl));
  if (existing) {
    await chrome.tabs.update(existing.id, { active: true });
    if (existing.windowId) {
      await chrome.windows.update(existing.windowId, { focused: true }).catch(() => {});
    }
    return existing;
  }
  return chrome.tabs.create({ url: dashUrl, active: true });
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 6000);
  try {
    return await fetch(url, Object.assign({}, options || {}, { signal: ctrl.signal }));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 1. 免费实时汇率（open.er-api.com，缓存 12 小时）
 */
async function fetchFreeFxRates() {
  const cached = await getStorage(FX_CACHE_KEY);
  if (cached && cached.rates && Date.now() - cached.ts < 12 * 3600 * 1000) {
    return cached.rates;
  }
  try {
    const resp = await fetchWithTimeout('https://open.er-api.com/v6/latest/CNY', {}, 6000);
    if (resp.ok) {
      const json = await resp.json();
      if (json && json.rates) {
        await setStorage(FX_CACHE_KEY, { ts: Date.now(), rates: json.rates });
        return json.rates;
      }
    }
  } catch (_) {}
  return cached ? cached.rates : null;
}

/**
 * 2. 免费海外地标解析（OSM Nominatim） + 周边地铁/轨交站（OSM Overpass）
 */
async function resolveGeoAndSubways(query, radiusKm) {
  const qClean = (query || '').trim();
  const radiusMeters = Math.min(8000, Math.max(1000, Math.round((Number(radiusKm) || 5) * 1000)));
  const cacheKey = `v2__${qClean.toLowerCase()}__${radiusMeters}`;

  // 0) 永远先 0ms 精确匹配内置热门具体商圈/景点/地铁站（优先于旧缓存，彻底杜绝“首尔 弘大/江南/圣水”被 7 天旧缓存钉死在明洞！）
  const exactLandmark = HotelCore.matchExactLandmark ? HotelCore.matchExactLandmark(qClean) : null;

  const geoCache = (await getStorage(GEO_CACHE_KEY)) || {};
  if (geoCache[cacheKey] && Date.now() - geoCache[cacheKey].ts < 7 * 86400 * 1000) {
    const cached = geoCache[cacheKey].data;
    if (!exactLandmark || (cached && Math.abs(Number(cached.targetLat) - exactLandmark.lat) < 0.02)) {
      return cached;
    }
  }

  let targetLat = null;
  let targetLng = null;
  let targetLabel = qClean;
  let stations = [];

  if (exactLandmark && exactLandmark.lat != null && exactLandmark.lng != null) {
    targetLat = exactLandmark.lat;
    targetLng = exactLandmark.lng;
    targetLabel = qClean || exactLandmark.label;
  }

  // 1) 未命中内置具体地标时，尝试 OSM Nominatim（支持任意全球小众地标与英文名）
  if (targetLat == null || targetLng == null) {
    try {
      const nomUrl = `https://nominatim.openstreetmap.org/search?format=json&limit=1&accept-language=zh-CN,en&q=${encodeURIComponent(
        qClean
      )}`;
      const nomResp = await fetchWithTimeout(nomUrl, { headers: { Accept: 'application/json' } }, 5500);
      if (nomResp.ok) {
        const arr = await nomResp.json();
        if (Array.isArray(arr) && arr.length > 0) {
          targetLat = Number(arr[0].lat);
          targetLng = Number(arr[0].lon);
          targetLabel = (arr[0].display_name || qClean).split(',').slice(0, 2).join(', ');
        }
      }
    } catch (_) {}
  }

  // 2) 若 OSM 超时或中文地标未命中，回退国内直连的同程 regionsug 坐标
  if (targetLat == null || targetLng == null) {
    try {
      const sugUrl = `https://www.ly.com/hotel/api/tapi/v2/regionsug?keyword=${encodeURIComponent(qClean)}&intl=1`;
      const sugResp = await fetchWithTimeout(sugUrl, { headers: { Accept: 'application/json' } }, 4500);
      if (sugResp.ok) {
        const sugJson = await sugResp.json();
        const items = (sugJson && sugJson.data && (sugJson.data.regionList || sugJson.data.list)) || [];
        for (const it of items) {
          const la = Number(it.lat ?? it.latitude ?? it.centerLat);
          const lo = Number(it.lon ?? it.lng ?? it.longitude ?? it.centerLng);
          if (!isNaN(la) && !isNaN(lo) && la !== 0 && lo !== 0) {
            targetLat = la;
            targetLng = lo;
            targetLabel = it.name || it.regionName || qClean;
            break;
          }
        }
      }
    } catch (_) {}
  }

  // 3) 最后兜底：内置 33 热门海外城市中心精确坐标（仅当上述均未命中时使用）
  if (targetLat == null || targetLng == null) {
    const cityHit = HotelCore.matchOverseasCity(qClean);
    if (cityHit && cityHit.lat != null && cityHit.lng != null) {
      targetLat = cityHit.lat;
      targetLng = cityHit.lng;
      targetLabel = qClean || cityHit.qunarCity;
    }
  }

  if (targetLat != null && targetLng != null) {
    try {
      const overpassQuery = `
        [out:json][timeout:12];
        (
          node["railway"="station"](around:${radiusMeters + 800},${targetLat},${targetLng});
          node["station"="subway"](around:${radiusMeters + 800},${targetLat},${targetLng});
          node["railway"="subway_entrance"](around:${radiusMeters + 800},${targetLat},${targetLng});
          node["railway"="halt"](around:${radiusMeters + 800},${targetLat},${targetLng});
        );
        out body 120;
      `;
      const ovResp = await fetchWithTimeout(
        'https://overpass-api.de/api/interpreter',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
          body: 'data=' + encodeURIComponent(overpassQuery),
        },
        12000
      );
      if (ovResp.ok) {
        const ovJson = await ovResp.json();
        const seen = new Set();
        for (const el of ovJson.elements || []) {
          if (el.lat == null || el.lon == null) continue;
          const tags = el.tags || {};
          const name = tags['name:zh'] || tags['name:en'] || tags.name;
          if (!name) continue;
          const dedupKey = `${name}_${el.lat.toFixed(3)}_${el.lon.toFixed(3)}`;
          if (seen.has(dedupKey)) continue;
          seen.add(dedupKey);
          stations.push({ name, lat: el.lat, lng: el.lon });
        }
      }
    } catch (_) {}
  }

  const data = { targetLat, targetLng, targetLabel, stations };
  if (targetLat != null) {
    geoCache[cacheKey] = { ts: Date.now(), data };
    const keys = Object.keys(geoCache);
    if (keys.length > 30) delete geoCache[keys[0]];
    await setStorage(GEO_CACHE_KEY, geoCache);
  }
  return data;
}

/**
 * 3. 动态解析 Agoda 城市/商圈/地标 ID（避免只传 textToSearch 被重定向回首页）
 */
async function resolveAgodaIds(query) {
  const result = {};
  try {
    const url =
      'https://www.agoda.com/api/cronos/search/GetUnifiedSuggestResult/3/1/1/0/zh-cn/?searchText=' +
      encodeURIComponent(query);
    const resp = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } }, 4500);
    if (resp.ok) {
      const json = await resp.json();
      const list =
        (json && (json.ViewModelList || json.SuggestionList || json.results || json.suggestions)) ||
        [];
      if (Array.isArray(list) && list.length > 0) {
        // 优先找带 CityId 的城市/区域/地标条目
        const pick =
          list.find((x) => x && (x.CityId || x.cityId || x.ObjectID || x.objectId)) || list[0];
        const objType = Number(pick.ObjectTypeID || pick.ObjectTypeId || pick.Type || 0);
        const objId = Number(pick.ObjectID || pick.ObjectId || pick.Id || 0);
        const cityId = Number(pick.CityId || pick.cityId || (objType === 1 ? objId : 0));
        if (cityId > 0) result.agodaCityId = cityId;
        if (objType === 2 && objId > 0) result.agodaAreaId = objId;
        if ((objType === 6 || objType === 9) && objId > 0) result.agodaPoiId = objId;
      }
    }
  } catch (_) {}
  return result;
}

/**
 * 4. 动态解析同程海外城市 ID（调用公开免登录的 tapi/v2/regionsug，支持全球任意海外城市与地标）
 */
async function resolveTongchengCity(query) {
  const result = {};
  const raw = String(query || '').trim();
  if (!raw) return result;
  const cleanQ = raw.replace(/\s*[\(（][^)）]+[\)）]\s*/g, ' ').trim() || raw;

  try {
    const url =
      'https://www.ly.com/tapi/v2/regionsug?keywords=' +
      encodeURIComponent(cleanQ) +
      '&intl=1';
    const resp = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } }, 5000);
    if (resp.ok) {
      const json = await resp.json();
      const list = Array.isArray(json && json.data) ? json.data : [];
      if (list.length > 0) {
        // 优先挑选海外及港澳台条目（cityId >= 100000000 或非大陆 countryCode）
        const pick =
          list.find(
            (x) =>
              x &&
              x.cityId &&
              (Number(x.cityId) >= 100000000 ||
                x.isGAT ||
                (x.countryCode && x.countryCode !== 'CN'))
          ) || list.find((x) => x && x.cityId);

        if (pick && pick.cityId) {
          result.lyCityId = String(pick.cityId);
          result.lyCityName = pick.cityName || '';
          result.lyCityNameEn = pick.cityNameEn || '';
          if (pick.lat != null && pick.lng != null && !isNaN(Number(pick.lat)) && !isNaN(Number(pick.lng))) {
            result.lat = Number(pick.lat);
            result.lng = Number(pick.lng);
          }
          const subKw = HotelCore.extractSubKeyword(raw, pick.cityName || '');
          // 如果命中的本身就是城市级条目且用户输入即城市名，则不传冗余 keywords
          const isCityOnly =
            String(pick.regionTypeName || '').includes('城市') &&
            (!subKw || subKw.toLowerCase() === String(pick.cityName || '').toLowerCase());
          result.lyKeyword = isCityOnly ? '' : subKw;
        }
      }
    }
  } catch (_) {}
  return result;
}

/**
 * 5. 动态解析去哪儿国际酒店 cityUrl（拉取并缓存 7 天 /intl/api/hotel/city/gj 与 /city/en 全量字典）
 */
async function loadQunarCityCatalog() {
  const cached = await getStorage(QUNAR_CITY_CACHE_KEY);
  if (cached && Array.isArray(cached.cities) && cached.cities.length > 100 && Date.now() - cached.ts < 7 * 86400 * 1000) {
    return cached.cities;
  }

  const map = new Map();
  const ingest = (json) => {
    const groups = Array.isArray(json && json.data) ? json.data : [];
    for (const grp of groups) {
      if (!grp || typeof grp !== 'object') continue;
      for (const arr of Object.values(grp)) {
        if (!Array.isArray(arr)) continue;
        for (const item of arr) {
          if (!item || !item.cityUrl || !item.cityName) continue;
          // 仅收录国际及港澳台城市（i- 前缀）
          if (!String(item.cityUrl).startsWith('i-')) continue;
          if (!map.has(item.cityUrl)) {
            map.set(item.cityUrl, {
              cityName: String(item.cityName).trim(),
              enName: String(item.enName || '').trim().toLowerCase(),
              cityUrl: String(item.cityUrl).trim(),
            });
          }
        }
      }
    }
  };

  try {
    const [rGj, rEn] = await Promise.allSettled([
      fetchWithTimeout('https://touch.qunar.com/intl/api/hotel/city/gj', { headers: { Accept: 'application/json' } }, 6000),
      fetchWithTimeout('https://touch.qunar.com/intl/api/hotel/city/en', { headers: { Accept: 'application/json' } }, 6000),
    ]);
    if (rGj.status === 'fulfilled' && rGj.value.ok) {
      ingest(await rGj.value.json());
    }
    if (rEn.status === 'fulfilled' && rEn.value.ok) {
      ingest(await rEn.value.json());
    }
  } catch (_) {}

  const cities = Array.from(map.values());
  if (cities.length > 50) {
    await setStorage(QUNAR_CITY_CACHE_KEY, { ts: Date.now(), cities });
  }
  return cities.length > 0 ? cities : (cached && cached.cities) || [];
}

function matchInQunarCatalog(catalog, candidates) {
  let best = null;
  let bestScore = 0;
  for (const rawTerm of candidates) {
    const term = String(rawTerm || '').trim();
    if (!term) continue;
    const low = term.toLowerCase();
    const cleanLow = term.replace(/\s*[\(（][^)）]+[\)）]\s*/g, ' ').trim().toLowerCase();
    for (const c of catalog) {
      const cn = c.cityName;
      const cnLow = cn.toLowerCase();
      const enLow = c.enName;
      let score = 0;

      if (cleanLow === cnLow || low === cnLow || (enLow && (cleanLow === enLow || low === enLow))) {
        score = 1000 + cn.length;
      } else if (cn.length >= 2 && (cleanLow.includes(cnLow) || low.includes(cnLow))) {
        score = 500 + cn.length;
      } else if (enLow && enLow.length >= 4 && (low.includes(enLow) || cleanLow.includes(enLow))) {
        score = 400 + enLow.length;
      } else if (cleanLow.length >= 2 && cnLow.includes(cleanLow)) {
        score = 300 + cleanLow.length;
      }

      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
  }
  return best;
}

async function resolveQunarCity(query) {
  const result = {};
  const raw = String(query || '').trim();
  if (!raw) return result;

  // 1) 优先查内置 33 热门海外城市表（毫秒级命中）
  const localHit = HotelCore.matchOverseasCity(raw);
  if (localHit && localHit.qunarCityUrl) {
    result.qunarCity = localHit.qunarCity;
    result.qunarCityUrl = localHit.qunarCityUrl;
    result.qunarKeyword = HotelCore.extractSubKeyword(raw, localHit.qunarCity);
    return result;
  }

  // 2) 未命中则查去哪儿 700+ 全球海外城市在线字典
  try {
    const catalog = await loadQunarCityCatalog();
    let best = matchInQunarCatalog(catalog, [raw]);

    // 3) 若搜的是具体海外景点/车站/商圈（未直接命中城市名），借力同程 regionsug 反查所属城市再二次匹配
    if (!best) {
      const lyHint = await resolveTongchengCity(raw);
      const hintTerms = [lyHint.lyCityName, lyHint.lyCityNameEn].filter(Boolean);
      if (hintTerms.length > 0) {
        const localByHint = HotelCore.matchOverseasCity(hintTerms.join(' '));
        if (localByHint && localByHint.qunarCityUrl) {
          result.qunarCity = localByHint.qunarCity;
          result.qunarCityUrl = localByHint.qunarCityUrl;
          result.qunarKeyword = HotelCore.extractSubKeyword(raw, localByHint.qunarCity);
          return result;
        }
        best = matchInQunarCatalog(catalog, hintTerms);
      }
    }

    // 4) 若仍未命中，借力免费 OSM Nominatim 的 addressdetails 提取所属城市/州名匹配
    if (!best) {
      try {
        const nomUrl = `https://nominatim.openstreetmap.org/search?format=json&limit=1&addressdetails=1&accept-language=zh-CN,en&q=${encodeURIComponent(
          raw
        )}`;
        const nomResp = await fetchWithTimeout(nomUrl, { headers: { Accept: 'application/json' } }, 5000);
        if (nomResp.ok) {
          const arr = await nomResp.json();
          const addr = arr && arr[0] && arr[0].address;
          if (addr) {
            const addrTerms = [addr.city, addr.town, addr.county, addr.state, addr.municipality].filter(Boolean);
            best = matchInQunarCatalog(catalog, addrTerms);
          }
        }
      } catch (_) {}
    }

    if (best) {
      result.qunarCity = best.cityName;
      result.qunarCityUrl = best.cityUrl;
      result.qunarKeyword = HotelCore.extractSubKeyword(raw, best.cityName);
    }
  } catch (_) {}

  return result;
}

/**
 * 6. 动态解析 Klook 城市 ID（走国内免风控 www.klook.cn/v1/usrcsrv/search/suggest + 地标反查）
 */
async function resolveKlookCity(query) {
  const result = {};
  const raw = String(query || '').trim();
  if (!raw) return result;

  const cleanQ = raw.replace(/\s*[\(（][^)）]+[\)）]\s*/g, ' ').trim() || raw;

  const querySuggest = async (term) => {
    try {
      const u = 'https://www.klook.cn/v1/usrcsrv/search/suggest?query=' + encodeURIComponent(term);
      const resp = await fetchWithTimeout(u, { headers: { Accept: 'application/json' } }, 5000);
      if (resp.ok) {
        const json = await resp.json();
        const cities = (json && json.result && json.result.cities) || [];
        if (Array.isArray(cities) && cities.length > 0 && cities[0].id) {
          return cities[0];
        }
      }
    } catch (_) {}
    return null;
  };

  // 1) 优先查内置 33 城（同时尝试从同程 regionsug 获取地标精确坐标，让 Klook 结果围绕地标排序）
  const localHit = HotelCore.matchOverseasCity(raw);
  if (localHit && localHit.klookCity) {
    result.klookCityId = localHit.klookCity;
    result.klookCityName = localHit.qunarCity || cleanQ;
    return result;
  }

  // 2) 直接查 Klook suggest
  let city = await querySuggest(cleanQ);
  if (!city) {
    // 3) 若用户输入的是具体地标/商圈，用同程 regionsug 反查所属城市名再查 Klook suggest
    const lyHint = await resolveTongchengCity(raw);
    if (lyHint.lat != null && lyHint.lng != null) {
      result.lat = lyHint.lat;
      result.lng = lyHint.lng;
    }
    if (lyHint.lyCityName) {
      const hitByLy = HotelCore.matchOverseasCity(lyHint.lyCityName);
      if (hitByLy && hitByLy.klookCity) {
        result.klookCityId = hitByLy.klookCity;
        result.klookCityName = hitByLy.qunarCity;
        return result;
      }
      city = await querySuggest(lyHint.lyCityName);
    }
    if (!city && lyHint.lyCityNameEn) {
      city = await querySuggest(lyHint.lyCityNameEn);
    }
  }

  if (city && city.id) {
    result.klookCityId = city.id;
    result.klookCityName = city.city_name || cleanQ;
  }
  return result;
}

function waitForTabComplete(tabId, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
      resolve();
    };
    const listener = (updatedId, info) => {
      if (updatedId === tabId && info.status === 'complete') {
        finish();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
    const timer = setTimeout(finish, timeoutMs || 18000);
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function nudgeScrollInTab(tabId, steps = 2, platform = '') {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: async (nSteps, plat) => {
        const cardSelMap = {
          booking: '[data-testid="property-card"]',
          agoda: 'li[data-selenium="hotel-item"], [data-element-name="property-card"]',
          klook: '.hotel-card, [class*="hotel-card"]',
          airbnb: '[data-testid="card-container"], [itemprop="itemListElement"]',
          tongcheng: 'span.discountPrice, [class*="discountPrice"], span.hotel-name',
        };
        const sel = cardSelMap[plat] || '';

        const fireScrollSignals = (targetEl) => {
          window.dispatchEvent(new Event('scroll'));
          document.dispatchEvent(new Event('scroll'));
          try {
            const w = new WheelEvent('wheel', { deltaY: 600, bubbles: true, cancelable: true });
            (targetEl || document.documentElement).dispatchEvent(w);
          } catch (_) {}
        };

        const scrollScrollableAncestors = (el, dy) => {
          let p = el ? el.parentElement : null;
          while (p && p !== document.body && p !== document.documentElement) {
            const st = window.getComputedStyle(p);
            if (/(auto|scroll)/.test(st.overflowY || '') && p.scrollHeight > p.clientHeight + 40) {
              p.scrollTop += dy;
              p.dispatchEvent(new Event('scroll', { bubbles: true }));
            }
            p = p.parentElement;
          }
        };

        const docEl = document.scrollingElement || document.documentElement;
        const winH = window.innerHeight || 900;
        const stepH = Math.max(820, Math.round(winH * 0.9));

        // 注意：后台非激活标签页会冻结 behavior:'smooth'，因此全程必须使用 instant 同步改 scrollTop！
        for (let i = 0; i < nSteps; i++) {
          const cards = sel ? Array.from(document.querySelectorAll(sel)) : [];
          if (cards.length > 0 && (plat === 'tongcheng' || plat === 'klook' || plat === 'booking')) {
            const lastCard = cards[cards.length - 1];
            const rect = lastCard.getBoundingClientRect();
            const cardBottomY = (window.scrollY || docEl.scrollTop || 0) + rect.bottom;

            // 先定位到最后一张卡片上方 260px，再分步下探过卡片底部并触底，确保唤醒 scroll 监听与 IntersectionObserver
            const y1 = Math.max(0, cardBottomY - winH + 120);
            window.scrollTo(0, y1);
            docEl.scrollTop = y1;
            fireScrollSignals(lastCard);
            await new Promise((r) => setTimeout(r, 260));

            const y2 = Math.min(docEl.scrollHeight, cardBottomY + 260);
            window.scrollTo(0, y2);
            docEl.scrollTop = y2;
            scrollScrollableAncestors(lastCard, stepH);
            fireScrollSignals(lastCard);
            await new Promise((r) => setTimeout(r, 380));

            const y3 = Math.max(y2, docEl.scrollHeight - winH);
            window.scrollTo(0, y3);
            docEl.scrollTop = y3;
            fireScrollSignals(lastCard);
            await new Promise((r) => setTimeout(r, 420));
          } else {
            const nextY = (window.scrollY || docEl.scrollTop || 0) + stepH;
            window.scrollTo(0, nextY);
            docEl.scrollTop = nextY;
            fireScrollSignals(null);
            await new Promise((r) => setTimeout(r, 400));
          }
        }
      },
      args: [steps, platform],
    });
  } catch (_) {}
}

/**
 * 通过相邻数字兄弟节点（无视 Tailwind 原子类名）精准找到第 N 页按钮（如 1 旁边紧挨着的 2）
 */
async function tryAdvancePageInTab(tabId, platform, nextPageNum) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: (plat, pageNum) => {
        const isVisible = (el) => {
          if (!el) return false;
          const style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
          const rect = el.getBoundingClientRect();
          return rect.width > 4 && rect.height > 4;
        };
        const isDisabled = (el) => {
          if (!el) return true;
          if (el.disabled) return true;
          if (el.getAttribute('aria-disabled') === 'true') return true;
          const cls = String(el.className || '').toLowerCase();
          return /\b(disabled|is-disabled|btn-disabled)\b/.test(cls);
        };
        const safeClick = (el, label) => {
          if (!el || isDisabled(el)) return null;
          el.scrollIntoView({ behavior: 'instant', block: 'center' });
          el.click();
          return { clicked: true, action: label || (el.innerText || el.getAttribute('aria-label') || 'next').trim().slice(0, 24) };
        };

        const clickBySelectors = (selectors) => {
          for (const sel of selectors) {
            const nodes = Array.from(document.querySelectorAll(sel));
            for (const n of nodes) {
              if (isVisible(n) && !isDisabled(n)) {
                const res = safeClick(n, sel);
                if (res) return res;
              }
            }
          }
          return null;
        };

        const clickByText = (regex, tagSel = 'button, a, [role="button"], span, div') => {
          const nodes = Array.from(document.querySelectorAll(tagSel));
          for (let i = nodes.length - 1; i >= 0; i--) {
            const el = nodes[i];
            if (!isVisible(el) || isDisabled(el)) continue;
            const txt = (el.innerText || el.getAttribute('aria-label') || '').trim();
            if (!txt || txt.length > 32) continue;
            if (regex.test(txt)) {
              const target = el.closest('button, a, [role="button"]') || el;
              if (!isDisabled(target)) {
                const res = safeClick(target, txt);
                if (res) return res;
              }
            }
          }
          return null;
        };

        // 通用无类名依赖分页器探测：找文本等于 pageNum 且同父容器内存在 pageNum-1 节点的按钮/项
        const clickSiblingPageNumber = (num) => {
          if (num < 2) return null;
          const prevStr = String(num - 1);
          const curStr = String(num);
          const all = Array.from(document.querySelectorAll('a, button, li, span, div'));
          for (let i = all.length - 1; i >= 0; i--) {
            const el = all[i];
            if (el.children.length > 1 || !isVisible(el) || isDisabled(el)) continue;
            if ((el.innerText || '').trim() !== curStr) continue;
            const parent = el.parentElement;
            if (!parent) continue;
            const siblings = Array.from(parent.children).map((c) => (c.innerText || '').trim());
            const parentSiblings =
              parent.parentElement
                ? Array.from(parent.parentElement.children).map((c) => (c.innerText || '').trim())
                : [];
            if (siblings.includes(prevStr) || parentSiblings.includes(prevStr)) {
              const res = safeClick(el, `sibling-page-${num}`);
              if (res) return res;
            }
          }
          return null;
        };

        if (plat === 'booking') {
          return (
            clickByText(/(加载更多结果|载入更多结果|显示更多结果|查看更多结果|加载更多|Load more results|Show more results)/i, 'button, a') ||
            clickBySelectors([
              'button[data-testid="pagination-next"]',
              'button[aria-label="下一页"]',
              'button[aria-label="Next page"]',
              'a[aria-label="Next page"]',
            ]) ||
            clickSiblingPageNumber(pageNum) ||
            { clicked: false, action: '' }
          );
        }

        if (plat === 'agoda') {
          window.scrollTo(0, Math.max(document.body.scrollHeight, document.documentElement.scrollHeight));
          return (
            clickBySelectors([
              'button[data-selenium="pagination-next-btn"]',
              '#paginationNext',
              'button[aria-label="下一页"]',
              'button[aria-label="Next"]',
              'a[aria-label="Next"]',
            ]) ||
            clickByText(/(下一页|Next|加载更多|Load more)/i, 'button, a') ||
            clickSiblingPageNumber(pageNum) ||
            { clicked: false, action: '' }
          );
        }

        if (plat === 'airbnb') {
          window.scrollTo(0, Math.max(document.body.scrollHeight, document.documentElement.scrollHeight));
          return (
            clickBySelectors([
              'a[aria-label="下一个"]',
              'a[aria-label="Next"]',
              'nav[aria-label*="分页"] a[aria-label*="下"]',
              'nav[aria-label*="Pagination"] a[aria-label*="Next"]',
            ]) ||
            clickByText(/(下一页|下一个|Next|显示更多|Show more)/i, 'a, button') ||
            clickSiblingPageNumber(pageNum) ||
            { clicked: false, action: '' }
          );
        }

        if (plat === 'klook') {
          const hit =
            clickByText(/(加载更多|查看更多|查看更多酒店|显示更多|下一页|重试|Next|Load more|Show more)/i, 'button, a, span') ||
            clickBySelectors([
              '.klk-pagination .btn-next',
              '.klk-pagination-next',
              '.klk-pagination-item-next',
              '.el-pagination .btn-next',
              'button.btn-next',
              'a[rel="next"]',
              '[class*="pagination"] [class*="next"]',
              '[class*="pager"] [class*="next"]',
              'button[aria-label="Next"]',
              'a[aria-label="Next"]',
            ]) ||
            clickSiblingPageNumber(pageNum);
          return hit || { clicked: false, action: '' };
        }

        if (plat === 'tongcheng') {
          const hit =
            clickByText(/(加载更多|查看更多酒店|更多酒店|点击加载|展开更多|下一页|下页|Next)/i, 'button, a, span, div') ||
            clickBySelectors([
              '.page-next',
              '.next-page',
              '.page_next',
              'a[title="下一页"]',
              '.el-pagination .btn-next',
              '[class*="pagination"] [class*="next"]',
              '[class*="next-btn"]',
              '[class*="load-more"]',
              '[class*="loadMore"]',
            ]) ||
            clickSiblingPageNumber(pageNum);
          return hit || { clicked: false, action: '' };
        }

        return { clicked: false, action: '' };
      },
      args: [platform, nextPageNum],
    });
    return (results && results[0] && results[0].result) || { clicked: false, action: '' };
  } catch (_) {
    return { clicked: false, action: '' };
  }
}

/**
 * 抓取阶段评分硬门槛：
 * - 10 分制平台（Booking / Agoda）：必须 >= 8.0 分
 * - 5 分制平台（去哪儿 / 同程 / Klook / Airbnb）：必须 >= 4.1 分
 * 低于门槛或无评分的酒店在抓取阶段直接忽略。
 */
function passesScrapeRatingFloor(offer, platformFallback) {
  if (!offer) return false;
  const plat = offer.platform || platformFallback || '';
  const r = offer.rawRating != null ? Number(offer.rawRating) : NaN;
  if (isNaN(r) || r <= 0) return false;
  const meta = HotelCore.PLATFORMS[plat];
  const scale = meta ? meta.scale : r > 5 ? 10 : 5;
  return scale === 10 ? r >= 8.0 : r >= 4.1;
}

/**
 * 合并同一平台在滚动/翻页过程中分批采到的高分合格报价（按标准化酒店名去重，保留字段更完整的版本）
 */
function mergeCollectedOffers(offerMap, incoming, platformFallback) {
  let added = 0;
  for (const item of incoming || []) {
    if (!item || !item.name) continue;
    if (!passesScrapeRatingFloor(item, platformFallback)) continue;
    const key = String(item.name)
      .toLowerCase()
      .replace(/[\s\-_.,·•()（）\[\]]+/g, '');
    if (!key) continue;

    const prev = offerMap.get(key);
    if (!prev) {
      offerMap.set(key, item);
      added++;
    } else {
      // 保留信息更丰富的一条（优先保留有英文名、坐标、精确含税价、更多点评数的）
      const scoreOf = (o) =>
        (o.latitude != null && o.longitude != null ? 3 : 0) +
        (o.englishName ? 2 : 0) +
        (o.taxIncludedType === 'exact' ? 2 : 0) +
        (o.rawRating != null ? 1 : 0) +
        (o.reviewCount > 0 ? 1 : 0) +
        (o.deepLink ? 1 : 0);
      if (scoreOf(item) > scoreOf(prev)) {
        offerMap.set(key, item);
      }
    }
  }
  return added;
}

/**
 * 通用多轮滚动 + 自动翻页采集器：
 * 只累计满足评分门槛（10分制>=8.0 / 5分制>=4.1）的酒店，目标保底采集 >= 30 家
 * 支持虚拟列表（Agoda）、无限滚动（Booking/同程）与分页列表（Airbnb/Klook/同程）
 */
async function collectPlatformOffers(tabId, platform, nights, options) {
  const opts = options || {};
  const targetCount = Number(opts.targetCount) || 32;
  const maxScrollRounds = Number(opts.maxScrollRounds) || 16;
  const offerMap = new Map();

  let lastParsed = { offers: [] };
  let sawAnyRawOffers = false;

  // 阶段 1：等待首屏渲染（最多 3 次检测；若遇登录/人机验证立刻中止）
  const initWaits = opts.fastStart ? [900, 1800] : [2600, 2800, 3200];
  for (let i = 0; i < initWaits.length; i++) {
    await sleep(initWaits[i]);
    if (i >= 1) await nudgeScrollInTab(tabId, 1, platform);
    lastParsed = await runParserInTab(tabId, platform, nights);
    if (lastParsed.blocked || lastParsed.needLogin || lastParsed.decommissioned) {
      return Object.assign({}, lastParsed, { offers: [] });
    }
    if (Array.isArray(lastParsed.offers) && lastParsed.offers.length > 0) {
      sawAnyRawOffers = true;
    }
    mergeCollectedOffers(offerMap, lastParsed.offers, platform);
    if (offerMap.size > 0 || sawAnyRawOffers) break;
  }

  if (offerMap.size === 0 && !sawAnyRawOffers) {
    return Object.assign({}, lastParsed, { offers: [] });
  }

  // 阶段 2：若首批合格高分数量不足 30+ 家，持续分段滚动 + 自动点加载更多/下一页，直到凑满目标或无新数据
  let staleRounds = 0;
  let pageNum = 1;
  const startTime = Date.now();
  const MAX_COLLECT_MS = 58000;

  for (let round = 0; round < maxScrollRounds && offerMap.size < targetCount; round++) {
    if (Date.now() - startTime > MAX_COLLECT_MS) break;

    await notifyDashboards({
      type: 'PLATFORM_STATUS',
      payload: {
        platform,
        status: 'loading',
        msg: `高分 ${offerMap.size}/30 家，加载中...`,
        tabId,
      },
    });

    const beforeCount = offerMap.size;

    await nudgeScrollInTab(tabId, platform === 'agoda' ? 3 : 2, platform);
    await sleep(platform === 'agoda' || platform === 'klook' || platform === 'tongcheng' ? 1900 : 1400);

    const stepParsed = await runParserInTab(tabId, platform, nights);
    if (stepParsed.blocked || stepParsed.needLogin) break;
    mergeCollectedOffers(offerMap, stepParsed.offers, platform);

    if (offerMap.size >= targetCount) break;

    // 滚动一轮后若合格高分数量没有增加，尝试点击「加载更多 / 下一页」翻页（最多连续 6 页）
    if (offerMap.size === beforeCount) {
      const nextPage = pageNum + 1;
      const adv = nextPage <= 7 ? await tryAdvancePageInTab(tabId, platform, nextPage) : { clicked: false };
      if (adv.clicked) {
        pageNum = nextPage;
        await sleep(1000);
        await waitForTabComplete(tabId, 12000);
        await sleep(2200);
        const afterPage = await runParserInTab(tabId, platform, nights);
        if (afterPage.blocked || afterPage.needLogin) break;
        const addedAfterPage = mergeCollectedOffers(offerMap, afterPage.offers, platform);
        if (addedAfterPage > 0 || (Array.isArray(afterPage.offers) && afterPage.offers.length > 0)) {
          staleRounds = 0;
          continue;
        }
      }

      // Booking 专属 URL offset 硬翻页兜底（每页 25 家，&offset=25 / 50 / 75，彻底打破 25 条天花板！）
      if (platform === 'booking' && nextPage <= 4) {
        try {
          const curTab = await chrome.tabs.get(tabId);
          if (curTab && curTab.url && curTab.url.includes('booking.com/searchresults')) {
            const u = new URL(curTab.url);
            const curOffset = Number(u.searchParams.get('offset') || 0);
            const nextOffset = curOffset + 25;
            u.searchParams.set('offset', String(nextOffset));
            await chrome.tabs.update(tabId, { url: u.toString() });
            pageNum = nextPage;
            await waitForTabComplete(tabId, 14000);
            await sleep(2400);
            const afterOffset = await runParserInTab(tabId, platform, nights);
            if (afterOffset.blocked || afterOffset.needLogin) break;
            const addedOffset = mergeCollectedOffers(offerMap, afterOffset.offers, platform);
            if (addedOffset > 0) {
              staleRounds = 0;
              continue;
            }
          }
        } catch (_) {}
      }

      staleRounds++;
      if (staleRounds >= 3) break;
    } else {
      staleRounds = 0;
    }
  }

  return Object.assign({}, lastParsed, {
    offers: Array.from(offerMap.values()),
  });
}

async function runParserInTab(tabId, platform, nights) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content_parser.js'],
    });
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: (plat, n) => {
        if (typeof window.__extractHotelOffers === 'function') {
          return window.__extractHotelOffers(plat, n);
        }
        return { offers: [], blocked: false, note: '解析脚本未挂载' };
      },
      args: [platform, nights],
    });
    return (results && results[0] && results[0].result) || { offers: [] };
  } catch (err) {
    return { offers: [], error: err.message };
  }
}

/**
 * 7. 从本地去哪儿微信小程序旁路抓包同步桥（127.0.0.1:8766）拉取实时报价
 */
async function fetchQunarBridgeSnapshot() {
  try {
    const resp = await fetchWithTimeout(`${QUNAR_BRIDGE_BASE}/api/qunar-offers`, { headers: { Accept: 'application/json' } }, 2500);
    if (!resp.ok) return { running: false, offers: [], meta: {} };
    const json = await resp.json();
    return {
      running: true,
      count: Number(json && json.count) || 0,
      meta: (json && json.meta) || {},
      offers: Array.isArray(json && json.offers) ? json.offers : [],
    };
  } catch (_) {
    return { running: false, offers: [], meta: {} };
  }
}

function normalizeBridgeQunarOffers(offers, nights, bridgeNights) {
  const n = Math.max(1, Number(nights) || 1);
  const srcN = Math.max(1, Number(bridgeNights) || 1);
  return (offers || [])
    .filter((o) => passesScrapeRatingFloor(o, 'qunar'))
    .map((o) => {
      const copy = Object.assign({}, o, { platform: 'qunar' });
      if (copy.totalPrice != null && copy.nightlyPrice != null) {
        // 去哪儿小程序 /intl/wx/wi 返回的 realTotalPrice 本身就是多晚含税总价；
        // 若抓包端未解析出晚数（srcN === 1），抓回的 nightlyPrice 与 totalPrice 相等（均等于全程总价），
        // 应保持 totalPrice 不变，并除以看板入住晚数 n 得出每晚均价！
        if (srcN === 1 && n > 1 && Math.abs(copy.totalPrice - copy.nightlyPrice) <= 2) {
          copy.nightlyPrice = Math.round(copy.totalPrice / n);
          copy.taxIncludedType = 'exact';
        }
      } else if (copy.totalPrice != null && copy.nightlyPrice == null) {
        copy.nightlyPrice = Math.round(copy.totalPrice / n);
      } else if (copy.nightlyPrice != null && copy.totalPrice == null) {
        copy.totalPrice = Math.round(copy.nightlyPrice * n);
      }
      return copy;
    });
}

async function commitQunarOffersToDashboard(offers) {
  const saved = (await getStorage(STORAGE_KEY)) || {};
  const nextOffers = (saved.rawOffers || []).filter((o) => o.platform !== 'qunar').concat(offers);
  saved.rawOffers = nextOffers;
  await setStorage(STORAGE_KEY, saved);

  await notifyDashboards({
    type: 'PLATFORM_RESULTS',
    payload: { platform: 'qunar', offers, tabId: null },
  });
}

/**
 * 同步去哪儿小程序抓包桥：
 * - 若抓包桥未启动，提示用户双击运行「启动去哪儿小程序抓包桥.bat」
 * - 若已有新捕获数据，立刻推送看板
 * - 若 pollIfEmpty=true，自动后台监听 3 分钟：在微信去哪儿小程序搜完酒店 2 秒内自动入库
 */
async function syncQunarFromBridge(options) {
  const opts = options || {};
  const nights = Math.max(1, Number(opts.nights) || 1);
  const pollIfEmpty = Boolean(opts.pollIfEmpty);
  const maxWaitMs = Number(opts.maxWaitMs) || 180000;

  const snap = await fetchQunarBridgeSnapshot();
  if (!snap.running) {
    const msg = '未启动抓包桥';
    await notifyDashboards({
      type: 'PLATFORM_RESULTS',
      payload: { platform: 'qunar', offers: [], tabId: null, note: msg },
    });
    return {
      ok: false,
      running: false,
      message: '未检测到本地去哪儿抓包桥：请先双击目录里的「启动去哪儿小程序抓包桥.bat」，再在微信打开去哪儿小程序搜酒店。',
    };
  }

  const now = Date.now();
  const lastUpdated = Number(snap.meta && snap.meta.lastUpdated) || 0;
  const isFresh = lastUpdated > 0 && now - lastUpdated < 30 * 60 * 1000;

  if (snap.offers.length > 0 && (!pollIfEmpty || isFresh)) {
    const normalized = normalizeBridgeQunarOffers(snap.offers, nights, snap.meta && snap.meta.nights);
    await commitQunarOffersToDashboard(normalized);
    // 手动触发直接返回；若在一键搜索流中，继续静默监听 25 秒以便小程序下滑翻页增量同步
    if (pollIfEmpty) {
      startQunarBridgeWatcher(nights, lastUpdated, 25000);
    }
    return {
      ok: true,
      running: true,
      count: normalized.length,
      message: `已从去哪儿微信小程序同步 ${normalized.length} 条报价！`,
    };
  }

  if (!pollIfEmpty) {
    await notifyDashboards({
      type: 'PLATFORM_STATUS',
      payload: { platform: 'qunar', status: 'warn', msg: '小程序暂未捕获', tabId: null },
    });
    return {
      ok: false,
      running: true,
      message: '抓包桥已连接，但尚未捕获到去哪儿酒店数据：请在微信打开「去哪儿旅行」小程序搜索酒店后重试。',
    };
  }

  await notifyDashboards({
    type: 'PLATFORM_STATUS',
    payload: { platform: 'qunar', status: 'loading', msg: '请在微信搜去哪儿...', tabId: null },
  });
  startQunarBridgeWatcher(nights, lastUpdated, maxWaitMs);
  return {
    ok: true,
    running: true,
    waiting: true,
    message: '抓包桥已就绪，请在微信「去哪儿旅行」小程序搜索目标酒店，结果会自动同步进看板。',
  };
}

function startQunarBridgeWatcher(nights, baselineUpdated, durationMs) {
  const token = ++qunarPollToken;
  const deadline = Date.now() + (durationMs || 180000);
  let lastSeenTs = baselineUpdated || 0;
  let lastSeenCount = 0;

  (async () => {
    while (token === qunarPollToken && Date.now() < deadline) {
      await sleep(2500);
      if (token !== qunarPollToken) break;
      const snap = await fetchQunarBridgeSnapshot();
      if (!snap.running) break;

      const ts = Number(snap.meta && snap.meta.lastUpdated) || 0;
      if (snap.offers.length > 0 && (ts > lastSeenTs || snap.offers.length !== lastSeenCount)) {
        lastSeenTs = ts;
        lastSeenCount = snap.offers.length;
        const normalized = normalizeBridgeQunarOffers(snap.offers, nights, snap.meta && snap.meta.nights);
        await commitQunarOffersToDashboard(normalized);
      }
    }
  })();
}

/**
 * 抓取单个平台：先解析必要城市 ID/cityUrl -> 打开后台标签页 -> 等待 SPA 渲染并滚动触发懒加载 -> 注入解析器
 */
async function scrapePlatform(platform, searchParams) {
  const nights = HotelCore.calcNights(searchParams.checkIn, searchParams.checkOut);

  // 去哪儿改走微信小程序旁路抓包同步桥（不打开已受限的 H5 网页）
  if (platform === 'qunar') {
    await syncQunarFromBridge({ nights, pollIfEmpty: true, maxWaitMs: 180000 });
    return;
  }

  let resolved = {};
  if (platform === 'agoda') {
    resolved = await resolveAgodaIds(searchParams.query);
  } else if (platform === 'tongcheng') {
    resolved = await resolveTongchengCity(searchParams.query);
  } else if (platform === 'klook') {
    resolved = await resolveKlookCity(searchParams.query);
  }

  const url = HotelCore.buildPlatformUrl(platform, searchParams, resolved);

  let tab = null;
  let bgWindowId = null;
  try {
    // Agoda 的 React 虚拟列表在同窗口 active:false 后台标签页会被 Chrome 节流挂起（需手点才渲染）；
    // 改用 focused:false 独立后置窗口打开（窗口内该标签为 active:true，完全免手点、满帧渲染且不抢焦点）
    if (platform === 'agoda') {
      try {
        const win = await chrome.windows.create({
          url,
          focused: false,
          type: 'normal',
          width: 1280,
          height: 860,
          left: 60,
          top: 60,
        });
        if (win && Array.isArray(win.tabs) && win.tabs[0]) {
          tab = win.tabs[0];
          bgWindowId = win.id;
        }
      } catch (_) {}
    }
    if (!tab) {
      tab = await chrome.tabs.create({ url, active: false });
    }
    await notifyDashboards({
      type: 'PLATFORM_STATUS',
      payload: { platform, status: 'loading', msg: '加载中...', tabId: tab.id },
    });

    await waitForTabComplete(tab.id, 18000);

    const parsed = await collectPlatformOffers(tab.id, platform, nights, {
      targetCount: 32,
      maxScrollRounds: 16,
      fastStart: false,
    });

    const offers = Array.isArray(parsed.offers) ? parsed.offers : [];

    if (offers.length > 0) {
      await clearPendingLoginTab(tab.id);
      await notifyDashboards({
        type: 'PLATFORM_RESULTS',
        payload: { platform, offers, tabId: null },
      });
      if (bgWindowId != null) {
        chrome.windows.remove(bgWindowId).catch(() => {
          chrome.tabs.remove(tab.id).catch(() => {});
        });
      } else {
        chrome.tabs.remove(tab.id).catch(() => {});
      }
    } else {
      let note = parsed.note || '点查看页提取';
      if (parsed.needLogin) note = parsed.note || '需先登录账号';
      else if (parsed.blocked) note = parsed.note || '需过人机验证';
      else if (parsed.decommissioned) note = parsed.note || 'PC版已下线';

      // 若触发登录门控（去哪儿 / 同程），登记待登录标签页：用户登录跳回列表后自动抓取
      if (parsed.needLogin || platform === 'qunar' || platform === 'tongcheng') {
        const curTab = await chrome.tabs.get(tab.id).catch(() => null);
        const curUrl = (curTab && curTab.url ? curTab.url : '').toLowerCase();
        const onLoginPage = curUrl.includes('user.qunar.com') || curUrl.includes('passport.ly.com');
        await savePendingLoginTab(tab.id, {
          platform,
          targetUrl: url,
          nights,
          visitedLogin: onLoginPage,
          autoRunning: false,
        });
      }

      await notifyDashboards({
        type: 'PLATFORM_RESULTS',
        payload: {
          platform,
          offers: [],
          tabId: tab.id,
          note,
        },
      });
    }
  } catch (_) {
    await notifyDashboards({
      type: 'PLATFORM_RESULTS',
      payload: {
        platform,
        offers: [],
        tabId: tab ? tab.id : null,
        note: '加载超时',
      },
    });
  }
}

async function handleStartSearch(payload) {
  const { searchParams, platforms } = payload;

  Promise.all([
    resolveGeoAndSubways(searchParams.query, searchParams.radiusKm),
    fetchFreeFxRates(),
  ]).then(([geo, fxRates]) => {
    notifyDashboards({
      type: 'GEO_READY',
      payload: Object.assign({}, geo, { fxRates }),
    });
  });

  const list = Array.isArray(platforms) && platforms.length ? platforms : HotelCore.PLATFORM_ORDER;
  for (let i = 0; i < list.length; i++) {
    scrapePlatform(list[i], searchParams);
    if (i < list.length - 1) await sleep(650);
  }
}

/**
 * 重新提取指定标签页（供用户在查看页完成登录/过验证后，在看板点“重抓”或登录后自动触发）
 */
async function handleRecaptureTab(tabId, expectedPlatform) {
  try {
    let tab = await chrome.tabs.get(tabId);
    if (!tab || !tab.url) return { ok: false, message: '标签页已关闭' };
    const platform = detectPlatformFromUrl(tab.url) || expectedPlatform;
    if (!platform) return { ok: false, message: '无法识别该页面所属平台' };

    const pending = await getPendingLoginTab(tabId);
    const lowUrl = tab.url.toLowerCase();

    // 若用户仍停留在登录页，给出明确指引
    if (lowUrl.includes('user.qunar.com') || lowUrl.includes('passport.ly.com')) {
      const msg = `请先在打开的页面完成 ${HotelCore.PLATFORMS[platform].name} 登录，跳回酒店列表后会自动/重抓`;
      await notifyDashboards({
        type: 'PLATFORM_STATUS',
        payload: { platform, status: 'warn', msg: '等待登录完成', tabId },
      });
      return { ok: false, message: msg };
    }

    // 若同程或去哪儿登录后跳回了网站首页而非目标搜索列表页，自动导航回目标搜索 URL
    if (pending && pending.targetUrl) {
      const needReturnLy =
        platform === 'tongcheng' && lowUrl.includes('ly.com') && !lowUrl.includes('/hotel/hotellist');
      const needReturnQunar =
        platform === 'qunar' && lowUrl.includes('qunar.com') && !lowUrl.includes('/intl/web/hotel-list');
      if (needReturnLy || needReturnQunar) {
        await notifyDashboards({
          type: 'PLATFORM_STATUS',
          payload: { platform, status: 'loading', msg: '已登录，跳转列表中...', tabId },
        });
        await chrome.tabs.update(tabId, { url: pending.targetUrl });
        await waitForTabComplete(tabId, 18000);
        await sleep(2600);
        tab = await chrome.tabs.get(tabId).catch(() => tab);
      }
    }

    const saved = (await getStorage(STORAGE_KEY)) || {};
    const sp = saved.searchParams || {};
    const nights = (pending && pending.nights) || HotelCore.calcNights(sp.checkIn, sp.checkOut);

    const parsed = await collectPlatformOffers(tabId, platform, nights, {
      targetCount: 32,
      maxScrollRounds: 16,
      fastStart: true,
    });

    const offers = Array.isArray(parsed.offers) ? parsed.offers : [];

    if (offers.length === 0) {
      const note = parsed.needLogin
        ? parsed.note || '需先登录账号'
        : parsed.blocked
        ? parsed.note || '需先过人机验证'
        : parsed.note || '暂未识别到列表';
      await notifyDashboards({
        type: 'PLATFORM_STATUS',
        payload: { platform, status: 'warn', msg: note, tabId },
      });
      return { ok: false, message: `${HotelCore.PLATFORMS[platform].name}：${note}` };
    }

    await clearPendingLoginTab(tabId);

    const nextOffers = (saved.rawOffers || []).filter((o) => o.platform !== platform).concat(offers);
    saved.rawOffers = nextOffers;
    await setStorage(STORAGE_KEY, saved);

    await notifyDashboards({
      type: 'PLATFORM_RESULTS',
      payload: { platform, offers, tabId },
    });
    return {
      ok: true,
      count: offers.length,
      message: `已从 ${HotelCore.PLATFORMS[platform].name} 抓回 ${offers.length} 条报价！`,
    };
  } catch (err) {
    return { ok: false, message: '重抓失败：' + err.message };
  }
}

/**
 * 监听待登录标签页的导航：用户完成去哪儿/同程登录并跳回页面后自动抓取并回传看板
 */
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (!tab || !tab.url) return;
  const pending = await getPendingLoginTab(tabId);
  if (!pending || pending.autoRunning) return;

  const lowUrl = tab.url.toLowerCase();

  // 记录用户确实进入了登录页（例如同程从列表页点登录跳到 passport.ly.com）
  if (lowUrl.includes('user.qunar.com') || lowUrl.includes('passport.ly.com')) {
    if (!pending.visitedLogin) {
      pending.visitedLogin = true;
      await savePendingLoginTab(tabId, pending);
    }
    return;
  }

  if (changeInfo.status !== 'complete') return;

  const isQunarBack =
    pending.platform === 'qunar' &&
    pending.visitedLogin &&
    lowUrl.includes('touch.qunar.com/intl/web/hotel-list');

  const isLyBack =
    pending.platform === 'tongcheng' &&
    pending.visitedLogin &&
    lowUrl.includes('www.ly.com');

  if (!isQunarBack && !isLyBack) return;

  pending.autoRunning = true;
  try {
    await notifyDashboards({
      type: 'PLATFORM_STATUS',
      payload: { platform: pending.platform, status: 'loading', msg: '登录后自动提取中...', tabId },
    });
    await sleep(2400);
    await handleRecaptureTab(tabId, pending.platform);
  } finally {
    pending.autoRunning = false;
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  clearPendingLoginTab(tabId);
});

async function handleCaptureActiveTab() {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!activeTab || !activeTab.url) {
    return { ok: false, message: '无法读取当前标签页' };
  }
  const platform = detectPlatformFromUrl(activeTab.url);
  if (!platform) {
    return {
      ok: false,
      message: '当前页面不是 6 个支持的酒店平台（Booking/Agoda/Klook/Airbnb/去哪儿/同程）',
    };
  }
  return handleRecaptureTab(activeTab.id, platform);
}

/**
 * 直接后台请求酒店原平台详情页（deepLink），从中提取官方精确经纬度与门牌地址
 * 适用于私人公寓/民宿等公开地图库搜不到的房源（如 Booking 的 data-atlas-latlng / b_map_center_latitude）
 */
async function resolveHotelCoordsFromDeepLink(deepLink, hotelName, cityHint) {
  const validCoord = (la, lo) =>
    !isNaN(la) && !isNaN(lo) && Math.abs(la) <= 90 && Math.abs(lo) <= 180 && !(Math.abs(la) < 0.01 && Math.abs(lo) < 0.01);

  // 仅允许请求 manifest.json host_permissions 内支持服务端 HTML 详情页的酒店域名（排除会 302 导流至 appsflyer App 下载页的 Klook）
  const isAllowedDetailHost = (u) => {
    try {
      const host = new URL(u).hostname.toLowerCase();
      return /(?:^|\.)(booking\.com|agoda\.com|airbnb\.com|airbnb\.cn|ly\.com)$/.test(host);
    } catch (_) {
      return false;
    }
  };

  // 1) 优先直读原平台详情页 HTML 提取官方精确经纬度（redirect:'manual' 严禁跨站 302 跳到第三方域名引发 CORS 报错）
  let detailClues = [];
  if (deepLink && /^https?:\/\//i.test(deepLink) && isAllowedDetailHost(deepLink)) {
    try {
      const resp = await fetchWithTimeout(
        deepLink,
        {
          redirect: 'manual',
          headers: {
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
          },
          credentials: 'include',
        },
        7000
      );
      if (resp.ok && resp.type !== 'opaqueredirect') {
        const html = await resp.text();
        const patterns = [
          /data-atlas-latlng=["']\s*(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)\s*["']/i,
          /booking\.env\.b_map_center_latitude\s*=\s*(-?\d+\.\d+)[\s\S]{0,160}?booking\.env\.b_map_center_longitude\s*=\s*(-?\d+\.\d+)/i,
          /b_map_center_latitude\s*[:=]\s*["']?(-?\d+\.\d+)["']?[\s\S]{0,120}?b_map_center_longitude\s*[:=]\s*["']?(-?\d+\.\d+)/i,
          /"@type"\s*:\s*"GeoCoordinates"[\s\S]{0,200}?"latitude"\s*:\s*["']?(-?\d+\.\d+)["']?[\s\S]{0,80}?"longitude"\s*:\s*["']?(-?\d+\.\d+)/i,
          /"latitude"\s*:\s*["']?(-?\d+\.\d+)["']?\s*,\s*"longitude"\s*:\s*["']?(-?\d+\.\d+)/i,
          /"lat"\s*:\s*(-?\d+\.\d+)\s*,\s*"(?:lng|lon)"\s*:\s*(-?\d+\.\d+)/i,
          /"gpoint"\s*:\s*"(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)"/i,
        ];
        for (const re of patterns) {
          const m = html.match(re);
          if (m) {
            const la = Number(m[1]);
            const lo = Number(m[2]);
            if (validCoord(la, lo)) {
              let address = '';
              const addrM =
                html.match(/"streetAddress"\s*:\s*"([^"]{4,160})"/) ||
                html.match(/data-node_tt_id="location_score_tooltip"[^>]*>([^<]{6,160})</i);
              if (addrM) {
                address = addrM[1]
                  .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
                  .trim();
              }
              return { ok: true, lat: la, lng: lo, address, isApproximate: false, approxReason: '', source: 'detail_page' };
            }
          }
        }

        // 未找到精确坐标：从详情页抽取模糊位置线索（最近地铁站 + 距离、或街区名）
        const plain = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
        const subM =
          plain.match(/([A-Za-z0-9\u4e00-\u9fa5\- ]{2,28}(?:地铁站|駅|Station|Subway))\s*(?:[-–·,:：]\s*)?(\d{2,4}\s*(?:米|m|km|公里))/i) ||
          plain.match(/距\s*([A-Za-z0-9\u4e00-\u9fa5]{2,18}(?:地铁站|站))\s*(?:仅|约)?\s*(\d{2,4}\s*(?:米|m))/i);
        if (subM) {
          detailClues.push({ query: `${subM[1].trim()} ${cityHint || ''}`.trim(), reason: `距${subM[1].trim()}约${subM[2].trim()}` });
        }
        const areaM = html.match(/"(?:areaName|districtName|addressLocality|neighborhood)"\s*:\s*"([^"\\]{2,40})"/i);
        if (areaM) {
          detailClues.push({ query: `${areaM[1].trim()} ${cityHint || ''}`.trim(), reason: `${areaM[1].trim()}附近` });
        }
      }
    } catch (_) {}
  }

  // 2) 尝试按详情页线索（地铁站 / 街区）查模糊坐标
  for (const clue of detailClues) {
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(clue.query)}`;
      const resp = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } }, 5000);
      if (resp.ok) {
        const arr = await resp.json();
        if (Array.isArray(arr) && arr.length > 0) {
          const la = Number(arr[0].lat);
          const lo = Number(arr[0].lon);
          if (validCoord(la, lo)) {
            return { ok: true, lat: la, lng: lo, address: '', isApproximate: true, approxReason: clue.reason, source: 'detail_clue' };
          }
        }
      }
    } catch (_) {}
  }

  // 3) 回退 OSM Nominatim 酒店名查询（精确/半精确）
  const rawName = String(hotelName || '').split(/[,，|｜]/)[0].trim();
  const queries = [`${rawName} ${cityHint || ''}`.trim(), rawName].filter(Boolean);
  for (const q of queries) {
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`;
      const resp = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } }, 5000);
      if (resp.ok) {
        const arr = await resp.json();
        if (Array.isArray(arr) && arr.length > 0) {
          const la = Number(arr[0].lat);
          const lo = Number(arr[0].lon);
          if (validCoord(la, lo)) {
            return { ok: true, lat: la, lng: lo, address: '', isApproximate: false, approxReason: '', source: 'nominatim' };
          }
        }
      }
    } catch (_) {}
  }

  return { ok: false };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === 'START_SEARCH') {
    handleStartSearch(msg.payload);
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'FOCUS_TAB' && msg.tabId) {
    chrome.tabs
      .get(msg.tabId)
      .then((t) => {
        if (t && t.windowId != null) {
          chrome.windows.update(t.windowId, { focused: true }).catch(() => {});
        }
        return chrome.tabs.update(msg.tabId, { active: true });
      })
      .catch(() => {});
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'RECAPTURE_TAB' && msg.tabId) {
    handleRecaptureTab(msg.tabId, msg.platform).then((res) => sendResponse(res));
    return true;
  }

  if (msg.type === 'OPEN_DASHBOARD') {
    openOrFocusDashboard().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === 'CAPTURE_ACTIVE_TAB') {
    handleCaptureActiveTab().then((res) => sendResponse(res));
    return true;
  }

  if (msg.type === 'RESOLVE_HOTEL_COORDS') {
    const p = msg.payload || {};
    resolveHotelCoordsFromDeepLink(p.deepLink, p.name, p.cityHint).then((res) => sendResponse(res));
    return true;
  }

  if (msg.type === 'SYNC_QUNAR_BRIDGE') {
    getStorage(STORAGE_KEY).then((saved) => {
      const sp = (saved && saved.searchParams) || {};
      const nights = Number(msg.nights) || HotelCore.calcNights(sp.checkIn, sp.checkOut);
      syncQunarFromBridge({ nights, pollIfEmpty: false }).then((res) => sendResponse(res));
    });
    return true;
  }
});
