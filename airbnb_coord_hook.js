/**
 * 全平台搜索页轻量只读坐标收集钩子（MAIN world, document_start）
 * 覆盖 Airbnb / Booking / Agoda / Klook / 同程 搜索与列表页：
 * 旁路读取各平台自身接口与页面脚本中的酒店/房源 ID、名称与精确经纬度，
 * 写入 document.documentElement.dataset.bmGeoIndex 与 dataset.bmAirbnbCoords 供 content_parser.js 匹配。
 */
(function () {
  if (window.__BM_PLATFORM_COORD_HOOK__) return;
  window.__BM_PLATFORM_COORD_HOOK__ = true;

  // Agoda React 虚拟列表在后台隐藏态会挂起渲染，保持可见态信号防止后台被 Chrome 遮挡检测节流
  try {
    if (/agoda\.com$/i.test(window.location.hostname || '')) {
      Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
      Object.defineProperty(document, 'webkitVisibilityState', { get: () => 'visible', configurable: true });
      Object.defineProperty(document, 'hidden', { get: () => false, configurable: true });
      Object.defineProperty(document, 'webkitHidden', { get: () => false, configurable: true });
    }
  } catch (_) {}

  const byId = {};
  const byName = {};
  const airbnbCompat = {};
  let dirty = false;
  let flushTimer = null;

  function normKey(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/[\s\-_.,·•()（）\[\]'"!&:/\\]+/g, '')
      .slice(0, 64);
  }

  function validCoord(lat, lng) {
    return (
      typeof lat === 'number' &&
      typeof lng === 'number' &&
      !isNaN(lat) &&
      !isNaN(lng) &&
      Math.abs(lat) <= 90 &&
      Math.abs(lng) <= 180 &&
      !(Math.abs(lat) < 0.01 && Math.abs(lng) < 0.01)
    );
  }

  function record(ids, names, lat, lng, isAirbnb) {
    const la = Number(lat);
    const lo = Number(lng);
    if (!validCoord(la, lo)) return;
    const pair = [Number(la.toFixed(6)), Number(lo.toFixed(6))];
    if (Array.isArray(ids)) {
      for (const id of ids) {
        const k = String(id || '').trim();
        if (k && k.length >= 3) {
          byId[k] = pair;
          if (isAirbnb) airbnbCompat[k] = pair;
          dirty = true;
        }
      }
    }
    if (Array.isArray(names)) {
      for (const n of names) {
        const nk = normKey(n);
        if (nk && nk.length >= 3) {
          byName[nk] = pair;
          dirty = true;
        }
      }
    }
  }

  function scheduleFlush() {
    if (!dirty || flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      dirty = false;
      try {
        const root = document.documentElement;
        if (!root) return;
        root.dataset.bmGeoIndex = JSON.stringify({ byId, byName });
        if (Object.keys(airbnbCompat).length > 0) {
          root.dataset.bmAirbnbCoords = JSON.stringify(airbnbCompat);
        }
      } catch (_) {}
    }, 120);
  }

  function decodeBase64Id(rawId) {
    if (!rawId) return '';
    if (/^\d{5,22}$/.test(rawId)) return rawId;
    try {
      const decoded = atob(rawId);
      const m = decoded.match(/(\d{5,22})/);
      if (m) return m[1];
    } catch (_) {}
    return '';
  }

  // 递归遍历已解析的 JSON 对象（深度/节点限额，极快零卡顿）
  function walkJsonForCoords(rootObj) {
    if (!rootObj || typeof rootObj !== 'object') return;
    const stack = [rootObj];
    let visited = 0;
    const MAX_NODES = 12000;

    while (stack.length > 0 && visited < MAX_NODES) {
      const node = stack.pop();
      visited++;
      if (!node || typeof node !== 'object') continue;

      if (Array.isArray(node)) {
        for (let i = 0; i < node.length && stack.length < MAX_NODES; i++) {
          if (node[i] && typeof node[i] === 'object') stack.push(node[i]);
        }
        continue;
      }

      // 尝试在当前对象或直接子字段 (location / coordinate / geo / position / attrs) 找经纬度
      const loc = node.location || node.coordinate || node.coordinates || node.geo || node.position || node.latLng || null;
      const innerCoord = (loc && (loc.coordinate || loc.coordinates)) || loc || node;

      let lat = innerCoord.latitude ?? innerCoord.lat ?? node.latitude ?? node.lat ?? node.b_latitude ?? node.hotelLat;
      let lng =
        innerCoord.longitude ??
        innerCoord.lng ??
        innerCoord.lon ??
        node.longitude ??
        node.lng ??
        node.lon ??
        node.b_longitude ??
        node.hotelLon ??
        node.hotelLng;

      // 兼容 gpoint: "37.56,126.98"
      const gp = node.gpoint || (loc && loc.gpoint) || (node.attrs && node.attrs.gpoint);
      if ((lat == null || lng == null) && typeof gp === 'string' && gp.includes(',')) {
        const parts = gp.split(',').map(Number);
        if (parts.length >= 2 && validCoord(parts[0], parts[1])) {
          lat = parts[0];
          lng = parts[1];
        }
      }

      if (lat != null && lng != null && validCoord(Number(lat), Number(lng))) {
        const ids = [];
        const rawIds = [
          node.hotelId,
          node.hotel_id,
          node.propertyId,
          node.property_id,
          node.listingId,
          node.roomId,
          node.id,
          node.b_id,
          node.pageName,
        ];
        for (const r of rawIds) {
          if (r == null) continue;
          const s = String(r).trim();
          if (!s) continue;
          ids.push(s);
          const dec = decodeBase64Id(s);
          if (dec && dec !== s) ids.push(dec);
        }

        const names = [];
        const rawNames = [
          node.name,
          node.hotelName,
          node.hotel_name,
          node.cnName,
          node.enName,
          node.hotelNameEn,
          node.englishName,
          node.title,
          node.b_name,
          node.displayName && node.displayName.text,
          node.propertyName,
        ];
        for (const rn of rawNames) {
          if (typeof rn === 'string' && rn.trim().length >= 2) names.push(rn.trim());
        }

        if (ids.length > 0 || names.length > 0) {
          const isAirbnb = node.__typename === 'DemandStayListing' || location.hostname.includes('airbnb');
          record(ids, names, lat, lng, isAirbnb);
        }
      }

      for (const k of Object.keys(node)) {
        const v = node[k];
        if (v && typeof v === 'object') stack.push(v);
      }
    }
  }

  function extractFromText(text) {
    if (!text || text.length < 40) return;
    if (
      text.indexOf('latitude') === -1 &&
      text.indexOf('"lat"') === -1 &&
      text.indexOf('b_latitude') === -1 &&
      text.indexOf('gpoint') === -1
    ) {
      return;
    }

    // 1) Airbnb 专属快速正则（保留最高匹配率）
    if (text.indexOf('demandStayListing') !== -1) {
      const re1 = /"demandStayListing"\s*:\s*\{[\s\S]{0,900}?"id"\s*:\s*"([A-Za-z0-9+/=_-]+)"[\s\S]{0,350}?"latitude"\s*:\s*(-?\d+\.\d+)\s*,\s*"longitude"\s*:\s*(-?\d+\.\d+)/g;
      for (const m of text.matchAll(re1)) {
        const rid = decodeBase64Id(m[1]);
        if (rid) record([rid], [], m[2], m[3], true);
      }
    }

    // 2) 尝试直接 JSON.parse 深度提取（覆盖 Booking GraphQL、Agoda Search API、Klook API、同程 API）
    const trimmed = text.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const obj = JSON.parse(trimmed);
        walkJsonForCoords(obj);
        scheduleFlush();
        return;
      } catch (_) {}
    }

    // 3) 非纯 JSON 脚本片段（如 Booking HTML/JS 块）用通用正则补抓
    const reBooking = /"(?:pageName|hotel_id|hotelId|id)"\s*:\s*"?([a-z0-9_-]{4,60})"?[\s\S]{0,600}?"latitude"\s*:\s*(-?\d+\.\d+)\s*,\s*"longitude"\s*:\s*(-?\d+\.\d+)/gi;
    for (const m of text.matchAll(reBooking)) {
      record([m[1]], [], m[2], m[3], false);
    }

    scheduleFlush();
  }

  const host = location.hostname || '';
  const shouldWatchUrl = (url) => {
    if (!url) return false;
    if (host.includes('airbnb')) return /StaysSearch|Search|api\/v3/i.test(url);
    if (host.includes('booking')) return /dml\/graphql|searchresults|hotel/i.test(url);
    if (host.includes('agoda')) return /graphql|search|property|hotel/i.test(url);
    if (host.includes('klook')) return /hotel|search|v1\//i.test(url);
    if (host.includes('ly.com')) return /hotel|tapi|search|list/i.test(url);
    return false;
  };

  // 旁路监听 window.fetch
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (...args) {
      const p = origFetch.apply(this, args);
      try {
        const reqUrl = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
        if (shouldWatchUrl(reqUrl)) {
          p.then((resp) => {
            try {
              resp.clone().text().then(extractFromText).catch(() => {});
            } catch (_) {}
          }).catch(() => {});
        }
      } catch (_) {}
      return p;
    };
  }

  // 旁路监听 XMLHttpRequest
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__bmUrl = typeof url === 'string' ? url : '';
    return origOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    if (shouldWatchUrl(this.__bmUrl || '')) {
      this.addEventListener('load', function () {
        try {
          if (typeof this.responseText === 'string') {
            extractFromText(this.responseText);
          }
        } catch (_) {}
      });
    }
    return origSend.apply(this, args);
  };

  // DOM 完成后顺手扫一次 SSR 内嵌 JSON 脚本（如 Booking __APOLLO_STATE__ / Next/Nuxt 数据）
  window.addEventListener('DOMContentLoaded', () => {
    try {
      const scripts = document.querySelectorAll('script[type="application/json"], script[data-capla-store-data], script[id*="data"], script[id*="NEXT"], script[id*="NUXT"]');
      for (const sc of scripts) {
        const txt = sc.textContent || '';
        if (txt.length >= 60 && txt.length <= 4_000_000) extractFromText(txt);
      }
      scheduleFlush();
    } catch (_) {}
  });
})();
