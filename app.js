/**
 * app.js - 主应用逻辑（兼容 Chrome 扩展模式、独立 HTML 模式与 iPhone 离线导出模式）
 */
(function () {
  'use strict';

  const C = window.HotelCore;
  const IS_OFFLINE_EXPORT = Boolean(window.__OFFLINE_SNAPSHOT__);
  const IS_EXTENSION =
    !IS_OFFLINE_EXPORT &&
    typeof chrome !== 'undefined' &&
    chrome.runtime &&
    Boolean(chrome.runtime.id);

  const STORAGE_KEY = 'hotel_compare_state_v1';
  const FAVORITES_STORAGE_KEY = 'hotel_compare_favorites_v1';

  const state = {
    searchParams: {
      query: '东京新宿站',
      checkIn: '',
      checkOut: '',
      adults: 2,
      children: 0,
      childAges: [],
      rooms: 1,
      radiusKm: 5,
      targetLat: null,
      targetLng: null,
      targetLabel: '',
    },
    stations: [],
    fxRates: null,
    rawOffers: [],
    customAnchors: {},
    manualMergeMap: {},
    favorites: new Set(),
    savedFavorites: {}, // stableKey -> { stableKey, name, englishName, savedAt, savedQuery, savedCheckIn, savedCheckOut, savedNights, offers }
    archivedFavoriteHotels: [], // 不在本次抓取结果里、但持久保存在收藏夹中的历史酒店
    expandedRatingIds: new Set(),
    mergeSelection: [], // selected hotel ids for manual merge
    platformStatus: {}, // platform -> { status: 'idle'|'loading'|'ok'|'warn', count: 0, msg: '', tabId: null }
    filters: {
      platforms: [...C.PLATFORM_ORDER],
      minRating: 9,
      minStarRating: 3,
      priceMode: 'total',
      minPrice: '',
      maxPrice: '',
      minReviews: 0,
      maxRadiusKm: 5,
      maxSubwayMeters: '',
      propertyType: 'all',
      keyword: '',
      cancelPolicyMode: 'all',
      freeCancellationOnly: false,
      freeParkingOnly: false,
      nearSubwayOnly: false,
      favoritesOnly: false,
    },
    sort: {
      by: 'rating',
      dir: 'desc',
    },
    aggregatedHotels: [],
    lastFilteredHotels: [],
    mapVisible: true,
    mapShowSubways: true,
    mapStyle: 'google_zh',
  };

  // --- Airbnb 风格 Leaflet 地图运行时状态 ---
  const mapCtx = {
    map: null,
    tileLayer: null,
    anchorLayer: null,
    subwayLayer: null,
    hotelLayer: null,
    markersByHotelId: new Map(),
    hasAutoFitted: false,
    geocoding: false,
    stopGeocoding: false,
  };

  // --- Utilities ---
  const $ = (id) => document.getElementById(id);

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const CONFIG_SCHEMA_VERSION = 2;

  function getHotelFavKey(hotel) {
    if (!hotel) return '';
    if (hotel.stableKey) return hotel.stableKey;
    if (typeof C.computeHotelStableKey === 'function') {
      return C.computeHotelStableKey(hotel.name, hotel.englishName);
    }
    return hotel.id || '';
  }

  function isHotelFavorite(hotel) {
    if (!hotel) return false;
    const key = getHotelFavKey(hotel);
    return Boolean(
      (key && (state.favorites.has(key) || Boolean(state.savedFavorites[key]))) ||
        (hotel.id && state.favorites.has(hotel.id))
    );
  }

  function saveFavoritesPersistent() {
    const favPayload = {
      ids: [...state.favorites],
      items: state.savedFavorites || {},
      updatedAt: Date.now(),
    };
    try {
      localStorage.setItem(
        IS_OFFLINE_EXPORT ? 'hotel_compare_offline_favs_v2' : FAVORITES_STORAGE_KEY,
        JSON.stringify(favPayload)
      );
      if (IS_OFFLINE_EXPORT) {
        localStorage.setItem('hotel_compare_offline_favs', JSON.stringify([...state.favorites]));
      }
    } catch (_) {}
    if (IS_EXTENSION && chrome.storage && chrome.storage.local) {
      chrome.storage.local.set({ [FAVORITES_STORAGE_KEY]: favPayload });
    }
  }

  function toggleFavoriteById(hotelId) {
    const allPool = [...(state.aggregatedHotels || []), ...(state.archivedFavoriteHotels || [])];
    const hotel = allPool.find((h) => h.id === hotelId || h.stableKey === hotelId);
    const key = hotel ? getHotelFavKey(hotel) : hotelId;
    if (!key) return;

    const already = state.favorites.has(key) || Boolean(state.savedFavorites[key]) || state.favorites.has(hotelId);
    if (already) {
      state.favorites.delete(key);
      state.favorites.delete(hotelId);
      delete state.savedFavorites[key];
      if (hotel && hotel.id) delete state.savedFavorites[hotel.id];
      showToast('已从收藏夹移除');
    } else {
      state.favorites.add(key);
      if (hotel) {
        const sp = state.searchParams || {};
        const nights = C.calcNights(sp.checkIn, sp.checkOut);
        state.savedFavorites[key] = {
          stableKey: key,
          name: hotel.name,
          englishName: hotel.englishName || '',
          savedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
          savedQuery: hotel.savedQuery || sp.query || '',
          savedCheckIn: hotel.savedCheckIn || sp.checkIn || '',
          savedCheckOut: hotel.savedCheckOut || sp.checkOut || '',
          savedNights: hotel.savedNights || nights,
          offers: (hotel.offers || []).map((o) => Object.assign({}, o)),
        };
      }
      showToast('已永久收藏（重新搜索/换商圈均会保留）');
    }
    saveFavoritesPersistent();
    saveState();
    recomputeAndRender();
  }

  function updateFavCountLabel() {
    const labelEl = $('favOnlyLabel');
    if (!labelEl) return;
    const totalFavs = new Set([
      ...Object.keys(state.savedFavorites || {}),
      ...[...state.favorites].filter((id) => !/^hotel_\d+$/.test(id)),
    ]).size;
    labelEl.textContent = totalFavs > 0 ? `仅看收藏 (${totalFavs})` : '仅看收藏';
  }

  function saveState() {
    saveFavoritesPersistent();
    if (IS_OFFLINE_EXPORT) {
      return;
    }
    const payload = {
      schemaVersion: CONFIG_SCHEMA_VERSION,
      searchParams: state.searchParams,
      stations: state.stations,
      fxRates: state.fxRates,
      rawOffers: state.rawOffers,
      customAnchors: state.customAnchors,
      manualMergeMap: state.manualMergeMap,
      favorites: [...state.favorites],
      savedFavorites: state.savedFavorites || {},
    };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch (_) {}
    if (IS_EXTENSION && chrome.storage && chrome.storage.local) {
      chrome.storage.local.set({ [STORAGE_KEY]: payload });
    }
  }

  async function loadInitialState() {
    if (IS_OFFLINE_EXPORT) {
      const snap = window.__OFFLINE_SNAPSHOT__;
      state.searchParams = Object.assign(state.searchParams, snap.searchParams || {});
      state.stations = snap.stations || [];
      state.fxRates = snap.fxRates || null;
      state.rawOffers = snap.rawOffers || [];
      state.customAnchors = snap.customAnchors || {};
      state.manualMergeMap = snap.manualMergeMap || {};
      state.favorites = new Set(snap.favorites || []);
      state.savedFavorites = Object.assign({}, snap.savedFavorites || {});
      if (snap.mapStyle) state.mapStyle = snap.mapStyle;
      if (typeof snap.mapShowSubways === 'boolean') state.mapShowSubways = snap.mapShowSubways;
      if ($('selectMapStyle')) $('selectMapStyle').value = state.mapStyle;
      if ($('btnToggleMapSubways')) $('btnToggleMapSubways').classList.toggle('active', state.mapShowSubways);
      try {
        const v2 = JSON.parse(localStorage.getItem('hotel_compare_offline_favs_v2') || 'null');
        if (v2 && typeof v2 === 'object') {
          if (Array.isArray(v2.ids)) state.favorites = new Set(v2.ids);
          if (v2.items && typeof v2.items === 'object') state.savedFavorites = v2.items;
        } else {
          const localFavs = JSON.parse(localStorage.getItem('hotel_compare_offline_favs') || 'null');
          if (Array.isArray(localFavs)) state.favorites = new Set(localFavs);
        }
      } catch (_) {}
      return;
    }

    let saved = null;
    let savedFavBox = null;
    if (IS_EXTENSION && chrome.storage && chrome.storage.local) {
      const res = await new Promise((resolve) => {
        chrome.storage.local.get([STORAGE_KEY, FAVORITES_STORAGE_KEY], (r) => resolve(r || {}));
      });
      saved = res[STORAGE_KEY] || null;
      savedFavBox = res[FAVORITES_STORAGE_KEY] || null;
    }
    if (!saved) {
      try {
        saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      } catch (_) {}
    }
    if (!savedFavBox) {
      try {
        savedFavBox = JSON.parse(localStorage.getItem(FAVORITES_STORAGE_KEY) || 'null');
      } catch (_) {}
    }

    // 独立收藏夹最优先还原（不依赖当前搜索结果是否存在）
    const mergedFavIds = new Set();
    const mergedFavItems = {};
    if (saved && Array.isArray(saved.favorites)) {
      saved.favorites.forEach((id) => mergedFavIds.add(id));
    }
    if (saved && saved.savedFavorites && typeof saved.savedFavorites === 'object') {
      Object.assign(mergedFavItems, saved.savedFavorites);
    }
    if (savedFavBox && typeof savedFavBox === 'object') {
      if (Array.isArray(savedFavBox.ids)) {
        savedFavBox.ids.forEach((id) => mergedFavIds.add(id));
      }
      if (savedFavBox.items && typeof savedFavBox.items === 'object') {
        Object.assign(mergedFavItems, savedFavBox.items);
      }
    }
    Object.keys(mergedFavItems).forEach((k) => mergedFavIds.add(k));
    state.favorites = mergedFavIds;
    state.savedFavorites = mergedFavItems;

    if (saved && Array.isArray(saved.rawOffers) && saved.rawOffers.length > 0) {
      state.searchParams = Object.assign(state.searchParams, saved.searchParams || {});
      state.stations = saved.stations || [];
      state.fxRates = saved.fxRates || null;
      state.rawOffers = saved.rawOffers;
      // 升级到 10 分制新规则时自动清理旧版本可能残留的自定义锚点，避免覆盖新换算公式
      state.customAnchors =
        saved.schemaVersion >= CONFIG_SCHEMA_VERSION ? saved.customAnchors || {} : {};
      state.manualMergeMap = saved.manualMergeMap || {};
    } else {
      loadDemoData(false);
    }
  }

  function loadDemoData(notify) {
    const demo = C.getDemoDataset();
    state.searchParams = Object.assign({}, demo.searchParams);
    state.stations = demo.stations;
    state.rawOffers = demo.rawOffers;
    state.manualMergeMap = {};
    mapCtx.hasAutoFitted = false;
    resetPlatformStatusesFromOffers();
    syncSearchInputs();
    recomputeAndRender();
    saveState();
    if (notify) showToast('已载入东京新宿 6 平台演示数据');
  }

  function resetPlatformStatusesFromOffers() {
    for (const p of C.PLATFORM_ORDER) {
      const count = state.rawOffers.filter((o) => o.platform === p).length;
      state.platformStatus[p] = {
        status: count > 0 ? 'ok' : 'idle',
        count,
        msg: count > 0 ? `${count}条` : '待查',
        tabId: null,
      };
    }
  }

  // --- UI Sync ---
  function renderChildAgeInputs() {
    const row = $('childAgesRow');
    if (!row) return;
    const count = Math.max(0, Math.min(6, Math.floor(Number(state.searchParams.children) || 0)));
    state.searchParams.children = count;
    state.searchParams.childAges = C.normalizeChildAges(count, state.searchParams.childAges);

    if (count === 0 || IS_OFFLINE_EXPORT) {
      row.style.display = 'none';
      row.innerHTML = '';
      return;
    }

    const ageOptions = (selected) => {
      let html = '';
      for (let a = 0; a <= 17; a++) {
        const label = a === 0 ? '不满1岁' : `${a}岁`;
        html += `<option value="${a}" ${a === selected ? 'selected' : ''}>${label}</option>`;
      }
      return html;
    };

    row.style.display = 'flex';
    row.innerHTML =
      `<span class="child-ages-title">儿童年龄（各平台按年龄精准计价）：</span>` +
      state.searchParams.childAges
        .map(
          (age, idx) => `
          <label class="child-age-chip">
            <span>儿童 ${idx + 1}</span>
            <select data-child-age-idx="${idx}">${ageOptions(age)}</select>
          </label>`
        )
        .join('');
  }

  function syncSearchInputs() {
    const sp = state.searchParams;
    if ($('inputQuery')) $('inputQuery').value = sp.query || '';
    if ($('inputCheckIn')) $('inputCheckIn').value = sp.checkIn || '';
    if ($('inputCheckOut')) $('inputCheckOut').value = sp.checkOut || '';
    if ($('inputAdults')) $('inputAdults').value = sp.adults || 2;
    if ($('inputChildren')) $('inputChildren').value = sp.children || 0;
    if ($('inputRooms')) $('inputRooms').value = sp.rooms || 1;
    renderChildAgeInputs();
  }

  function readSearchInputs() {
    state.searchParams.query = ($('inputQuery').value || '').trim();
    state.searchParams.checkIn = $('inputCheckIn').value;
    state.searchParams.checkOut = $('inputCheckOut').value;
    state.searchParams.adults = Math.max(1, Number($('inputAdults').value) || 2);
    const childCount = Math.max(0, Math.min(6, Math.floor(Number($('inputChildren') ? $('inputChildren').value : 0) || 0)));
    state.searchParams.children = childCount;
    const ageSelects = $('childAgesRow') ? Array.from($('childAgesRow').querySelectorAll('select[data-child-age-idx]')) : [];
    const domAges = ageSelects.map((el) => Number(el.value));
    state.searchParams.childAges = C.normalizeChildAges(childCount, domAges.length > 0 ? domAges : state.searchParams.childAges);
    state.searchParams.rooms = Math.max(1, Number($('inputRooms').value) || 1);
    state.searchParams.radiusKm = 5;
  }

  function renderModeBanner() {
    if (IS_OFFLINE_EXPORT) {
      document.body.classList.add('is-offline');
      const topbar = document.querySelector('.topbar');
      if (topbar) topbar.style.display = 'none';
      if ($('childAgesRow')) $('childAgesRow').style.display = 'none';
      if ($('offlineSummaryBar')) $('offlineSummaryBar').style.display = 'flex';
      const sp = state.searchParams;
      const nights = C.calcNights(sp.checkIn, sp.checkOut);
      const ages = C.normalizeChildAges(sp.children, sp.childAges);
      const childSummary =
        ages.length > 0
          ? ` · ${ages.length}儿童(${ages.map((a) => (a === 0 ? '<1岁' : a + '岁')).join('/')})`
          : '';
      if ($('offlineTitle')) {
        $('offlineTitle').textContent = `${sp.targetLabel || sp.query || '海外酒店'} · 多平台比价清单`;
      }
      if ($('offlineMeta')) {
        $('offlineMeta').textContent = `${sp.checkIn || ''} 至 ${sp.checkOut || ''}（${nights}晚 · ${sp.adults || 2}成人${childSummary} · ${sp.rooms || 1}间）| 导出时间：${window.__OFFLINE_SNAPSHOT__.exportedAt || ''}`;
      }
      return;
    }

    const banner = $('modeBanner');
    const text = $('modeBannerText');
    const btnSearchLabel = $('btnSearchAllLabel') || $('btnSearchAll');

    if (IS_EXTENSION) {
      if (banner) banner.classList.add('is-ext');
      if (text) text.textContent = '插件就绪';
      if (btnSearchLabel) btnSearchLabel.textContent = '比价';
    } else {
      if (banner) banner.classList.remove('is-ext');
      if (text) text.textContent = '独立模式';
      if (btnSearchLabel) btnSearchLabel.textContent = '打开比价';
    }
  }

  function hasNonPlatformFilterActive() {
    const f = state.filters;
    return Boolean(
      Number(f.minRating) > 0 ||
      Number(f.minStarRating) > 0 ||
        (f.minPrice !== '' && f.minPrice != null) ||
        (f.maxPrice !== '' && f.maxPrice != null) ||
        Number(f.minReviews) > 0 ||
        (f.maxRadiusKm !== '' && f.maxRadiusKm != null) ||
        (f.maxSubwayMeters !== '' && f.maxSubwayMeters != null) ||
        (f.propertyType && f.propertyType !== 'all') ||
        (f.keyword || '').trim() ||
        (f.cancelPolicyMode && f.cancelPolicyMode !== 'all') ||
        f.freeCancellationOnly ||
        f.freeParkingOnly ||
        f.nearSubwayOnly ||
        f.favoritesOnly
    );
  }

  function computeFilteredPlatformCounts() {
    const counts = {};
    for (const pid of C.PLATFORM_ORDER) counts[pid] = 0;
    const favIdSet = new Set([
      ...state.favorites,
      ...Object.keys(state.savedFavorites || {}),
    ]);
    const sourcePool = state.filters.favoritesOnly
      ? [...state.aggregatedHotels, ...(state.archivedFavoriteHotels || [])]
      : state.aggregatedHotels;
    if (sourcePool.length === 0) return counts;

    // 保留所有非平台筛选条件，放开全平台统计各平台筛选后的真实命中数（方便决定是否重新勾选）
    const filterArg = Object.assign({}, state.filters, {
      platforms: C.PLATFORM_ORDER,
      favoriteIds: favIdSet,
    });
    const matchedHotels = C.filterAndSortHotels(sourcePool, filterArg, state.sort);
    for (const h of matchedHotels) {
      const seenInHotel = new Set();
      for (const o of h.activeOffers || h.offers || []) {
        if (!seenInHotel.has(o.platform)) {
          seenInHotel.add(o.platform);
          counts[o.platform] = (counts[o.platform] || 0) + 1;
        }
      }
    }
    return counts;
  }

  function renderPlatformBar() {
    const bar = $('platformBar');
    if (!bar) return;
    const enabled = new Set(state.filters.platforms);
    const filteredActive = hasNonPlatformFilterActive();
    const filteredCounts = filteredActive ? computeFilteredPlatformCounts() : null;

    bar.innerHTML = C.PLATFORM_ORDER.map((pid) => {
      const meta = C.PLATFORMS[pid];
      const st = state.platformStatus[pid] || { status: 'idle', count: 0, msg: '待查' };
      const isEnabled = enabled.has(pid);

      const rawCount = st.count || state.rawOffers.filter((o) => o.platform === pid).length;
      let statusLabel = st.msg || (rawCount ? `${rawCount}条` : '待查');
      let statusTitle = rawCount ? `原始抓取 ${rawCount} 条` : statusLabel;
      let tagClass =
        st.status === 'ok' ? 'ok' : st.status === 'loading' ? 'loading' : st.status === 'warn' ? 'warn' : '';

      if (st.status === 'ok' && rawCount > 0 && filteredActive && filteredCounts) {
        const matched = filteredCounts[pid] || 0;
        statusLabel = `${matched}/${rawCount}`;
        statusTitle = `筛选后符合条件 ${matched} 家 / 原始抓取 ${rawCount} 条`;
        tagClass = matched > 0 ? 'ok' : '';
      }

      let actionLink = '';
      if (pid === 'qunar' && !IS_OFFLINE_EXPORT) {
        actionLink = `<span class="plat-act" data-sync-qunar="1" title="从本地去哪儿小程序抓包桥(127.0.0.1:8766)立即同步最新报价" style="color:#059669;text-decoration:underline;margin-left:3px;">同步小程序</span>`;
      } else if (IS_EXTENSION && st.tabId) {
        actionLink = `<span class="plat-act" data-focus-tab="${st.tabId}" title="切换到该平台标签页登录或过验证" style="color:#2563eb;text-decoration:underline;margin-left:2px;">查看页</span><span class="plat-act" data-recapture-tab="${st.tabId}" data-recapture-plat="${pid}" title="登录或过验证完成后，点此立即重新抓取该页" style="color:#059669;text-decoration:underline;margin-left:4px;">重抓</span>`;
      } else {
        actionLink = `<span class="plat-act" data-open-direct="${pid}" title="直接打开该平台搜索页" style="color:#64748b;margin-left:2px;">↗</span>`;
      }

      return `
        <div class="platform-pill ${isEnabled ? 'active' : 'disabled'}" data-toggle-platform="${pid}">
          <span class="dot" style="background:${meta.color}"></span>
          <span>${meta.name}</span>
          <span class="status-tag ${tagClass}" title="${escapeHtml(statusTitle)}">${escapeHtml(statusLabel)}</span>
          ${actionLink}
        </div>
      `;
    }).join('');
  }

  function recomputeAndRender() {
    const nights = C.calcNights(state.searchParams.checkIn, state.searchParams.checkOut);
    state.aggregatedHotels = C.aggregateHotels(state.rawOffers, {
      nights,
      query: state.searchParams.query,
      targetLat: state.searchParams.targetLat,
      targetLng: state.searchParams.targetLng,
      stations: state.stations,
      customAnchors: state.customAnchors,
      fxRates: state.fxRates,
      manualMergeMap: state.manualMergeMap,
    });

    // 若新搜结果里命中了已收藏酒店，顺手用最新实时报价刷新收藏夹快照
    const presentFavKeys = new Set();
    let refreshedFavSnap = false;
    for (const h of state.aggregatedHotels) {
      const k = getHotelFavKey(h);
      if (k) presentFavKeys.add(k);
      if (isHotelFavorite(h) && k && Array.isArray(h.offers) && h.offers.length > 0) {
        state.favorites.add(k);
        const old = state.savedFavorites[k];
        state.savedFavorites[k] = {
          stableKey: k,
          name: h.name,
          englishName: h.englishName || '',
          savedAt: (old && old.savedAt) || new Date().toLocaleString('zh-CN', { hour12: false }),
          savedQuery: state.searchParams.query || (old && old.savedQuery) || '',
          savedCheckIn: state.searchParams.checkIn || (old && old.savedCheckIn) || '',
          savedCheckOut: state.searchParams.checkOut || (old && old.savedCheckOut) || '',
          savedNights: nights,
          offers: h.offers.map((o) => Object.assign({}, o)),
        };
        refreshedFavSnap = true;
      }
    }
    if (refreshedFavSnap) saveFavoritesPersistent();

    // 将“不在本次结果里”的历史收藏酒店还原为完整卡片，供「仅看收藏」时跨次调出对比
    const archived = [];
    for (const [k, item] of Object.entries(state.savedFavorites || {})) {
      if (!item || presentFavKeys.has(k) || !Array.isArray(item.offers) || item.offers.length === 0) continue;
      const itemNights = item.savedNights || nights;
      const restored = C.aggregateHotels(item.offers, {
        nights: itemNights,
        query: item.savedQuery || '',
        targetLat: state.searchParams.targetLat,
        targetLng: state.searchParams.targetLng,
        stations: state.stations,
        customAnchors: state.customAnchors,
        fxRates: state.fxRates,
        manualMergeMap: {},
      });
      if (restored.length > 0) {
        const h = restored[0];
        h.id = k;
        h.stableKey = k;
        h.isSavedFromPast = true;
        h.savedQuery = item.savedQuery || '';
        h.savedCheckIn = item.savedCheckIn || '';
        h.savedCheckOut = item.savedCheckOut || '';
        h.savedNights = itemNights;
        archived.push(h);
      }
    }
    state.archivedFavoriteHotels = archived;
    updateFavCountLabel();
    renderHotelList();
  }

  function renderHotelList() {
    const listEl = $('hotelList');
    const metaEl = $('resultMeta');
    const nights = C.calcNights(state.searchParams.checkIn, state.searchParams.checkOut);
    updateFavCountLabel();

    const favIdSet = new Set([
      ...state.favorites,
      ...Object.keys(state.savedFavorites || {}),
    ]);
    const filterArg = Object.assign({}, state.filters, {
      favoriteIds: favIdSet,
    });
    // 勾选「仅看收藏」时，自动把历史跨次收藏的酒店一并纳入展示，不会因换商圈/重新搜索消失！
    const sourcePool = state.filters.favoritesOnly
      ? [...state.aggregatedHotels, ...(state.archivedFavoriteHotels || [])]
      : state.aggregatedHotels;
    const filtered = C.filterAndSortHotels(sourcePool, filterArg, state.sort);
    state.lastFilteredHotels = filtered;
    renderPlatformBar();

    const targetInfo = state.searchParams.targetLabel
      ? ` · 锚点：${escapeHtml(state.searchParams.targetLabel)}`
      : '';
    const stationInfo =
      state.stations.length > 0 ? ` · 已加载 ${state.stations.length} 个周边地铁站` : '';

    metaEl.innerHTML = `共 <strong>${filtered.length}</strong> 家 · ${nights}晚`;
    metaEl.title = `共 ${filtered.length} 家符合条件（总计 ${state.aggregatedHotels.length} 家 / ${state.rawOffers.length} 条平台报价，${nights}晚${
      state.searchParams.targetLabel ? ' · 锚点：' + state.searchParams.targetLabel : ''
    }${state.stations.length > 0 ? ' · 已加载 ' + state.stations.length + ' 个周边地铁站' : ''}）`;

    renderMergeBar();

    if (filtered.length === 0) {
      listEl.innerHTML = `
        <div class="card empty-state">
          <h3>没有符合当前筛选条件的酒店</h3>
          <p>可以尝试放宽评分、范围半径、价格区间或取消勾选部分限制条件。</p>
        </div>
      `;
      renderMap(filtered, false);
      return;
    }

    const priceMode = state.filters.priceMode;

    listEl.innerHTML = filtered
      .map((hotel) => {
        const isFav = isHotelFavorite(hotel);
        const isExpanded = state.expandedRatingIds.has(hotel.id);
        const isMergePicked = state.mergeSelection.includes(hotel.id);
        const scoreCls = C.getRatingBadgeClass(hotel.unifiedRating);
        const scoreText = hotel.unifiedRating != null ? hotel.unifiedRating.toFixed(1) : '--';

        const sub = hotel.nearestSubway;
        const activeSubLimit = Number(state.filters.maxSubwayMeters) || 0;
        const badgeSubLimit = activeSubLimit > 0 ? activeSubLimit : 600;
        const isNearSub =
          (sub && sub.distanceMeters <= badgeSubLimit) ||
          (!sub && hotel.nearSubwayHint);

        const svgPin = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>`;
        const svgTrain = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="16" height="16" x="4" y="3" rx="2"/><path d="M4 11h16"/><path d="M12 3v8"/><path d="m8 19-2 3"/><path d="m18 22-2-3"/><path d="M8 15h.01"/><path d="M16 15h.01"/></svg>`;
        const svgHeart = isFav
          ? `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>`
          : `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>`;
        const svgMerge = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8 6 4-4 4 4"/><path d="M12 2v10.3a4 4 0 0 1-1.172 2.872L4 22"/><path d="m20 22-5-5"/></svg>`;

        const subwayHtml = sub
          ? `<span class="geo-item ${isNearSub ? 'near-subway' : ''}">${svgTrain}<span>距 ${escapeHtml(
              sub.stationName
            )} ${sub.walkMinutes ? '约' : ''}${C.formatDistance(sub.distanceMeters)}${
              sub.walkMinutes ? ` (步行${sub.walkMinutes}分)` : ''
            }</span></span>`
          : hotel.nearSubwayHint
          ? `<span class="geo-item near-subway">${svgTrain}<span>近地铁</span></span>`
          : '';

        const targetDistLabel =
          hotel.distanceSource === 'approx'
            ? `约距目标 ${C.formatDistance(hotel.distanceToTargetMeters)}`
            : hotel.distanceSource === 'platform_text'
            ? `平台标距 ${C.formatDistance(hotel.distanceToTargetMeters)}`
            : `距目标 ${C.formatDistance(hotel.distanceToTargetMeters)}`;
        const targetDistTitle =
          hotel.distanceSource === 'approx'
            ? '按酒店所属商圈/地铁站估算落点距目标红星的直线距离（非精确门牌坐标）'
            : hotel.distanceSource === 'platform_text'
            ? '暂无精确坐标，显示原平台卡片标注距离（通常为距市中心距离）'
            : '酒店坐标距当前目标红星的直线距离';
        const targetDistHtml =
          hotel.distanceToTargetMeters != null
            ? `<span class="geo-item" title="${targetDistTitle}">${svgPin}<span>${targetDistLabel}</span></span>`
            : '';

        const accTypeLabel = hotel.accommodationType || (hotel.propertyType === 'homestay' ? '民宿' : '酒店');
        const accCls =
          hotel.propertyType === 'homestay' || /民宿|独立房间/.test(accTypeLabel)
            ? 'homestay'
            : /公寓|整套/.test(accTypeLabel)
            ? 'apartment'
            : /旅舍|韩屋/.test(accTypeLabel)
            ? 'hostel'
            : /度假村|别墅/.test(accTypeLabel)
            ? 'resort'
            : '';
        const typeBadge = `<span class="type-badge ${accCls}">${escapeHtml(accTypeLabel)}</span>`;
        const starBadge =
          hotel.starRating != null && hotel.starRating >= 1
            ? `<span class="star-badge" title="${hotel.starRating} 星/钻级">${'★'.repeat(
                Math.min(5, Math.round(hotel.starRating))
              )} ${Number.isInteger(hotel.starRating) ? hotel.starRating : hotel.starRating.toFixed(1)}星</span>`
            : hotel.bookingQualityRating != null && hotel.bookingQualityRating >= 1
            ? `<span class="quality-badge" title="Booking 民宿/公寓品质评级（非酒店星级）">Booking品质 ${hotel.bookingQualityRating}/5</span>`
            : '';
        const savedPastBadge = hotel.isSavedFromPast
          ? `<span class="saved-past-badge" title="来自历史搜索收藏（${escapeHtml(
              hotel.savedQuery || '历史搜索'
            )}${hotel.savedCheckIn ? ' · ' + hotel.savedCheckIn + '~' + hotel.savedCheckOut : ''}）">已存收藏${
              hotel.savedQuery ? ' · ' + escapeHtml(hotel.savedQuery) : ''
            }</span>`
          : '';
        const multiPlatBadge =
          hotel.activeOffers.length >= 2
            ? `<span class="multi-badge">跨 ${hotel.activeOffers.length} 平台</span>`
            : '';

        // 多平台合并卡片：自动计算并高亮“跨平台最高立省 ¥XXX”
        const pricedOffers = hotel.activeOffers.filter((o) => o.totalPriceCNY != null);
        let savingBadge = '';
        if (pricedOffers.length >= 2) {
          const minP = priceMode === 'total' ? pricedOffers[0].totalPriceCNY : pricedOffers[0].nightlyPriceCNY;
          const maxP =
            priceMode === 'total'
              ? pricedOffers[pricedOffers.length - 1].totalPriceCNY
              : pricedOffers[pricedOffers.length - 1].nightlyPriceCNY;
          const diff = Math.round(maxP - minP);
          if (diff >= 15) {
            savingBadge = `<span class="tag tag-saving">比价省 ${C.formatPrice(diff)}</span>`;
          }
        }

        const amenityTags = [];
        if (hotel.guestFavorite) {
          amenityTags.push(`<span class="tag tag-gold">★ 房客推荐</span>`);
        }
        if (savingBadge) {
          amenityTags.push(savingBadge);
        }
        if (hotel.isApproximateLocation) {
          amenityTags.push(
            `<span class="tag tag-approx" title="原平台未公开精确门牌，已按地铁站/商圈线索标注大致区域">模糊位置${
              hotel.approxLocationReason ? ' · ' + escapeHtml(hotel.approxLocationReason) : ''
            }</span>`
          );
        }
        if (hotel.activeOffers.some((o) => o.freeCancellation)) {
          amenityTags.push(`<span class="tag tag-green">免费取消</span>`);
        }
        if (hotel.freeParking) {
          amenityTags.push(`<span class="tag tag-blue">免费停车</span>`);
        }
        if (isNearSub) {
          amenityTags.push(`<span class="tag tag-blue">近地铁</span>`);
        }

        const breakdownHtml = isExpanded
          ? `<div class="rating-breakdown">
              ${hotel.offers
                .map((o) => {
                  const pm = C.PLATFORMS[o.platform];
                  const rawTxt =
                    o.rawRating != null ? `${o.rawRating}/${pm.scale}` : '暂无分';
                  const normTxt =
                    o.normalizedRating != null ? `→ ${o.normalizedRating.toFixed(1)}/10` : '';
                  return `<span><strong>${pm.name}</strong>：${rawTxt}（${o.reviewCount}条）${normTxt}</span>`;
                })
                .join('')}
            </div>`
          : '';

        const offersHtml = hotel.activeOffers
          .map((o, idx) => {
            const pm = C.PLATFORMS[o.platform];
            const isBest = idx === 0 && o.totalPriceCNY != null;
            const mainPrice =
              priceMode === 'total' ? o.totalPriceCNY : o.nightlyPriceCNY;
            const mainUnit = priceMode === 'total' ? ` /${nights}晚` : '/晚';
            const subPrice =
              priceMode === 'total'
                ? `均 ${C.formatPrice(o.nightlyPriceCNY)}/晚`
                : `${nights}晚共 ${C.formatPrice(o.totalPriceCNY)}`;

            const taxTag =
              o.taxIncludedType === 'exact'
                ? `<span class="tax-badge" title="原平台明确标注该价格已含税费">含税</span>`
                : o.taxIncludedType === 'excluded'
                ? `<span class="tax-excl" title="原平台列表页显示为税前价（不含税及其他费用），实际结算时需另加税费">不含税</span>`
                : o.taxIncludedType === 'estimated'
                ? `<span class="tax-est" title="原页未标明含税，当前按税前价或估算显示，请点预订页确认最终结算价">税费待确认</span>`
                : `<span class="tax-unknown" title="列表页未明确标注是否含税，请点预订页确认最终结算价">未标税</span>`;

            const cancelTxt =
              o.cancellationPolicy === 'free' || o.freeCancellation
                ? '可免费取消'
                : o.cancellationPolicy === 'non_refundable'
                ? '不可退款'
                : '退改以页为准';
            const link =
              o.deepLink || C.buildPlatformUrl(o.platform, state.searchParams);

            return `
              <a class="offer-row ${isBest ? 'best-offer' : ''}" href="${escapeHtml(
              link
            )}" target="_blank" rel="noopener noreferrer">
                <div class="offer-left">
                  <span class="plat-badge" style="color:${pm.color};background:${pm.bg};">${
              pm.short
            }</span>
                  <div class="offer-meta-inline">
                    ${isBest ? `<span class="best-tag">最低价</span>` : ''}
                    <span>${cancelTxt}</span>
                    <span style="color:#cbd5e1;">·</span>
                    ${taxTag}
                  </div>
                </div>
                <div class="offer-right">
                  <div class="offer-price">
                    <span class="price-sub">${subPrice}</span>
                    <span class="price-main">${C.formatPrice(mainPrice)}<small style="font-size:11px;font-weight:600;opacity:0.7;">${mainUnit}</small></span>
                  </div>
                  <span class="go-arrow">预订 ↗</span>
                </div>
              </a>
            `;
          })
          .join('');

        return `
          <article class="hotel-card" data-hotel-id="${escapeHtml(hotel.id)}">
            <div class="hotel-main">
              <div class="hotel-top">
                <div class="hotel-title-wrap">
                  <div class="hotel-badges-inline">
                    ${typeBadge}
                    ${starBadge}
                    ${savedPastBadge}
                    ${multiPlatBadge}
                    ${amenityTags.join('')}
                  </div>
                  <div class="hotel-name">${escapeHtml(hotel.name)}</div>
                  ${
                    hotel.englishName && hotel.englishName !== hotel.name
                      ? `<div class="hotel-en">${escapeHtml(hotel.englishName)}</div>`
                      : ''
                  }
                </div>
                <div class="score-box" data-toggle-rating="${escapeHtml(
                  hotel.id
                )}" title="点击展开各平台原始评分明细">
                  <div class="score-pill ${scoreCls}">
                    ${scoreText}<small>/10</small>
                  </div>
                  <div class="review-sub">${hotel.totalReviewCount.toLocaleString(
                    'zh-CN'
                  )} 条点评 ${isExpanded ? '▴' : '▾'}</div>
                </div>
              </div>

              ${
                targetDistHtml || subwayHtml || hotel.address
                  ? `<div class="geo-line">
                      ${targetDistHtml}
                      ${subwayHtml}
                      ${
                        hotel.address
                          ? `<span class="geo-item" style="color:#6b7280;">${escapeHtml(
                              hotel.address
                            )}</span>`
                          : ''
                      }
                    </div>`
                  : ''
              }
              ${breakdownHtml}
            </div>

            <div class="offers-panel">
              ${offersHtml}
            </div>

            <div class="card-footer-actions">
              <button class="fav-btn ${isFav ? 'active' : ''}" data-fav="${escapeHtml(
          hotel.id
        )}" type="button">
                ${svgHeart}<span>${isFav ? '已收藏' : '收藏'}</span>
              </button>
              ${
                hotel.latitude != null && hotel.longitude != null
                  ? `<button class="fav-btn" data-locate-map="${escapeHtml(hotel.id)}" type="button" title="在右侧地图高亮定位此酒店">${svgPin}<span>地图定位</span></button>`
                  : !IS_OFFLINE_EXPORT
                  ? `<button class="fav-btn" data-geocode-single="${escapeHtml(hotel.id)}" type="button" title="该房源暂缺坐标，点击联网补全并在地图高亮定位">${svgPin}<span>查找位置</span></button>`
                  : ''
              }
              ${
                !IS_OFFLINE_EXPORT
                  ? `<button class="fav-btn ${
                      isMergePicked ? 'active' : ''
                    }" data-pick-merge="${escapeHtml(hotel.id)}" type="button">
                      ${svgMerge}<span>${isMergePicked ? '已选待合并' : '合并同名'}</span>
                    </button>`
                  : ''
              }
            </div>
          </article>
        `;
      })
      .join('');

    renderMap(filtered, !mapCtx.hasAutoFitted);
  }

  // =========================================================================
  // Airbnb 风格桌面交互式地图（基于本地 Leaflet 1.9.4）
  // =========================================================================
  const MAP_TILES = {
    google_zh: {
      url: 'https://mt{s}.google.com/vt/lyrs=m&hl=zh-CN&scale=2&x={x}&y={y}&z={z}',
      opts: { maxZoom: 20, subdomains: '0123', attribution: '© Google Maps' },
    },
    osm_hot: {
      url: 'https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png',
      opts: { maxZoom: 19, subdomains: 'abc', attribution: '© OpenStreetMap · HOT' },
    },
    osm_fr: {
      url: 'https://{s}.tile.openstreetmap.fr/osmfr/{z}/{x}/{y}.png',
      opts: { maxZoom: 19, subdomains: 'abc', attribution: '© OpenStreetMap France' },
    },
  };

  function applyMapTileLayer(styleKey) {
    if (!mapCtx.map || typeof window.L === 'undefined') return;
    const cfg = MAP_TILES[styleKey] || MAP_TILES.google_zh;
    if (mapCtx.tileLayer) {
      mapCtx.map.removeLayer(mapCtx.tileLayer);
    }
    mapCtx.tileLayer = window.L.tileLayer(cfg.url, cfg.opts).addTo(mapCtx.map);
  }

  function ensureMapReady() {
    if (typeof window.L === 'undefined') return null;
    const el = $('hotelMap');
    if (!el || !state.mapVisible) return null;

    if (!mapCtx.map) {
      const initLat = state.searchParams.targetLat != null ? Number(state.searchParams.targetLat) : 35.6896;
      const initLng = state.searchParams.targetLng != null ? Number(state.searchParams.targetLng) : 139.7006;
      mapCtx.map = window.L.map(el, {
        center: [initLat, initLng],
        zoom: 13,
        zoomControl: false,
        scrollWheelZoom: true,
      });
      window.L.control.zoom({ position: 'bottomright' }).addTo(mapCtx.map);
      applyMapTileLayer(state.mapStyle);
      mapCtx.anchorLayer = window.L.layerGroup().addTo(mapCtx.map);
      mapCtx.subwayLayer = window.L.layerGroup().addTo(mapCtx.map);
      mapCtx.hotelLayer = window.L.layerGroup().addTo(mapCtx.map);
    }
    return mapCtx.map;
  }

  function setMarkerHovered(hotelId, active) {
    const marker = mapCtx.markersByHotelId.get(hotelId);
    if (!marker) return;
    const el = marker.getElement();
    if (el) {
      el.classList.toggle('is-active-marker', active);
      const pill = el.querySelector('.price-pill-marker');
      if (pill) pill.classList.toggle('is-active', active);
    }
    marker.setZIndexOffset(active ? 9999 : 0);
  }

  function buildMapPopupHtml(hotel) {
    const nights = C.calcNights(state.searchParams.checkIn, state.searchParams.checkOut);
    const priceMode = state.filters.priceMode;
    const scoreCls = C.getRatingBadgeClass(hotel.unifiedRating);
    const scoreTxt = hotel.unifiedRating != null ? `${hotel.unifiedRating.toFixed(1)}/10` : '暂无分';
      const isFav = isHotelFavorite(hotel);

    const metaParts = [];
    metaParts.push(`${(hotel.totalReviewCount || 0).toLocaleString('zh-CN')} 条评论`);
    if (hotel.distanceToTargetMeters != null) {
      const pfx =
        hotel.distanceSource === 'approx'
          ? '约距目标'
          : hotel.distanceSource === 'platform_text'
          ? '平台标距'
          : '距目标';
      metaParts.push(`${pfx} ${C.formatDistance(hotel.distanceToTargetMeters)}`);
    }
    if (hotel.nearestSubway) {
      metaParts.push(`🚇 ${escapeHtml(hotel.nearestSubway.stationName)} ${C.formatDistance(hotel.nearestSubway.distanceMeters)}`);
    }

    const offersRows = (hotel.activeOffers || hotel.offers || [])
      .slice(0, 5)
      .map((o, idx) => {
        const pm = C.PLATFORMS[o.platform];
        const p = priceMode === 'total' ? o.totalPriceCNY : o.nightlyPriceCNY;
        const unit = priceMode === 'total' ? `${nights}晚总` : '/晚';
        const link = o.deepLink || C.buildPlatformUrl(o.platform, state.searchParams);
        return `
          <a class="map-popup-offer ${idx === 0 ? 'best' : ''}" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">
            <span style="display:inline-flex;align-items:center;gap:5px;">
              <span class="plat-badge" style="color:${pm.color};background:${pm.bg};font-size:11px;padding:1px 6px;">${pm.short}</span>
              <span style="font-size:11px;color:#475569;">${
                o.cancellationPolicy === 'free' || o.freeCancellation
                  ? '可免费取消'
                  : o.cancellationPolicy === 'non_refundable'
                  ? '不可退款'
                  : '退改以页为准'
              }</span>
            </span>
            <strong style="color:${idx === 0 ? '#059669' : '#0f172a'};">${C.formatPrice(p)}<small style="font-weight:500;color:#64748b;">${unit}</small> ↗</strong>
          </a>
        `;
      })
      .join('');

    return `
      <div class="map-popup-card">
        <div class="map-popup-head">
          <div>
            <div style="display:flex;gap:5px;flex-wrap:wrap;margin-bottom:4px;">
              <span class="type-badge ${hotel.propertyType === 'homestay' ? 'homestay' : ''}">${escapeHtml(
                hotel.accommodationType || (hotel.propertyType === 'homestay' ? '民宿' : '酒店')
              )}</span>
              ${
                hotel.starRating != null && hotel.starRating >= 1
                  ? `<span class="star-badge">${'★'.repeat(Math.min(5, Math.round(hotel.starRating)))} ${hotel.starRating}星</span>`
                  : ''
              }
              ${hotel.guestFavorite ? `<span class="tag tag-gold">★ 房客推荐</span>` : ''}
              ${
                hotel.isApproximateLocation
                  ? `<span class="tag tag-approx">模糊位置${hotel.approxLocationReason ? ' · ' + escapeHtml(hotel.approxLocationReason) : ''}</span>`
                  : ''
              }
            </div>
            <div class="map-popup-cn">${escapeHtml(hotel.name)}</div>
            ${hotel.englishName && hotel.englishName !== hotel.name ? `<div class="map-popup-en">${escapeHtml(hotel.englishName)}</div>` : ''}
          </div>
          <span class="map-popup-score ${scoreCls}">${scoreTxt}</span>
        </div>
        <div class="map-popup-meta">${metaParts.join(' · ')}</div>
        <div class="map-popup-offers">${offersRows}</div>
        <div class="map-popup-actions">
          <button class="btn btn-sm btn-primary" type="button" data-popup-scroll="${escapeHtml(hotel.id)}" style="flex:1;">在左侧列表定位</button>
          <button class="btn btn-sm" type="button" data-popup-fav="${escapeHtml(hotel.id)}">${isFav ? '❤️ 已收藏' : '🤍 收藏'}</button>
        </div>
      </div>
    `;
  }

  function renderMap(filteredHotels, autoFit) {
    const statusEl = $('mapStatusText');
    const geoBtn = $('btnGeocodeMissing');
    const list = Array.isArray(filteredHotels) ? filteredHotels : state.lastFilteredHotels || [];
    const withCoords = list.filter((h) => h.latitude != null && h.longitude != null && !isNaN(h.latitude) && !isNaN(h.longitude));
    const missingCount = list.length - withCoords.length;

    if (statusEl) {
      statusEl.textContent = `地图显示 ${withCoords.length} / ${list.length} 家`;
    }
    if (geoBtn) {
      if (missingCount > 0 && !IS_OFFLINE_EXPORT) {
        geoBtn.style.display = 'inline-flex';
        geoBtn.textContent = mapCtx.geocoding ? '停止补全' : `补全位置 (${missingCount})`;
      } else {
        geoBtn.style.display = 'none';
      }
    }

    const map = ensureMapReady();
    if (!map) return;

    mapCtx.anchorLayer.clearLayers();
    mapCtx.subwayLayer.clearLayers();
    mapCtx.hotelLayer.clearLayers();
    mapCtx.markersByHotelId.clear();

    const L = window.L;
    const boundsPoints = [];

    // 1. 计算有效目标锚点（防旧跨城坐标残留导致范围圈与酒店错位）
    const allCoords = (state.aggregatedHotels || [])
      .filter((h) => h.latitude != null && h.longitude != null && !isNaN(h.latitude) && !isNaN(h.longitude));
    let medLat = null;
    let medLng = null;
    if (allCoords.length >= 2) {
      const lats = allCoords.map((h) => h.latitude).sort((a, b) => a - b);
      const lngs = allCoords.map((h) => h.longitude).sort((a, b) => a - b);
      medLat = lats[Math.floor(lats.length / 2)];
      medLng = lngs[Math.floor(lngs.length / 2)];
    }

    let tLat = state.searchParams.targetLat != null ? Number(state.searchParams.targetLat) : null;
    let tLng = state.searchParams.targetLng != null ? Number(state.searchParams.targetLng) : null;
    if (tLat != null && tLng != null && medLat != null && medLng != null) {
      const drift = C.haversineMeters(tLat, tLng, medLat, medLng);
      if (drift != null && drift > 80000) {
        tLat = medLat;
        tLng = medLng;
      }
    } else if ((tLat == null || tLng == null) && medLat != null && medLng != null) {
      tLat = medLat;
      tLng = medLng;
    }

    if (tLat != null && tLng != null && !isNaN(tLat) && !isNaN(tLng)) {
      const anchorIcon = L.divIcon({
        className: 'airbnb-pin-icon',
        html: `<div class="target-anchor-pin" title="${escapeHtml(state.searchParams.targetLabel || state.searchParams.query)}">★</div>`,
        iconSize: [0, 0],
      });
      L.marker([tLat, tLng], { icon: anchorIcon, zIndexOffset: 1500 })
        .bindTooltip(`目标中心：${escapeHtml(state.searchParams.targetLabel || state.searchParams.query)}`, { direction: 'top', offset: [0, -14] })
        .addTo(mapCtx.anchorLayer);
      boundsPoints.push([tLat, tLng]);

      const radiusKm = Number(state.filters.maxRadiusKm) || 0;
      if (radiusKm > 0) {
        L.circle([tLat, tLng], {
          radius: radiusKm * 1000,
          color: '#0f294a',
          weight: 1.5,
          dashArray: '6, 6',
          fillColor: '#0f294a',
          fillOpacity: 0.06,
          interactive: false,
        }).addTo(mapCtx.anchorLayer);
      }
    }

    // 2. 地铁站小蓝点
    if (state.mapShowSubways && Array.isArray(state.stations)) {
      for (const st of state.stations.slice(0, 60)) {
        if (st.lat == null || st.lng == null) continue;
        const subIcon = L.divIcon({
          className: 'airbnb-pin-icon',
          html: `<div class="subway-dot-pin"></div>`,
          iconSize: [0, 0],
        });
        L.marker([st.lat, st.lng], { icon: subIcon, zIndexOffset: 200 })
          .bindTooltip(`🚇 ${escapeHtml(st.name || '地铁站')}`, { direction: 'top', offset: [0, -6] })
          .addTo(mapCtx.subwayLayer);
      }
    }

    // 3. Airbnb 风格酒店价格胶囊标注
    const priceMode = state.filters.priceMode;
    for (const hotel of withCoords) {
      const pVal = hotel.effectivePriceCNY != null ? hotel.effectivePriceCNY : (hotel.effectiveBestOffer && (priceMode === 'total' ? hotel.effectiveBestOffer.totalPriceCNY : hotel.effectiveBestOffer.nightlyPriceCNY));
      const priceText = pVal != null ? `¥${Math.round(pVal).toLocaleString('zh-CN')}` : '待查';
    const isFav = isHotelFavorite(hotel);
      const isTop = hotel.unifiedRating != null && hotel.unifiedRating >= 9.0;
      const isApprox = Boolean(hotel.isApproximateLocation);
      const scoreBadge = hotel.unifiedRating != null ? `<span class="pin-score">${hotel.unifiedRating.toFixed(1)}</span>` : '';
      const favHtml = isFav ? `<span class="pin-fav">♥</span>` : '';
      const approxPrefix = isApprox ? `<span class="pin-approx-mark" title="模糊位置：${escapeHtml(hotel.approxLocationReason || '大致片区')}">~</span>` : '';
      const pinTitle = isApprox
        ? `模糊位置（${hotel.approxLocationReason || '大致区域'}）· ${hotel.name}`
        : hotel.name;

      const icon = L.divIcon({
        className: 'airbnb-pin-icon',
        html: `<div class="price-pill-marker ${isTop ? 'is-top' : ''} ${isApprox ? 'is-approx' : ''}" data-pin-hotel="${escapeHtml(hotel.id)}" title="${escapeHtml(pinTitle)}">${favHtml}${approxPrefix}<span>${priceText}</span>${scoreBadge}</div>`,
        iconSize: [0, 0],
      });

      const marker = L.marker([hotel.latitude, hotel.longitude], { icon });
      marker.bindPopup(() => buildMapPopupHtml(hotel), { maxWidth: 320, offset: [0, -14] });

      marker.on('mouseover', () => {
        setMarkerHovered(hotel.id, true);
        const card = document.querySelector(`.hotel-card[data-hotel-id="${CSS.escape(hotel.id)}"]`);
        if (card) card.classList.add('map-hovered');
      });
      marker.on('mouseout', () => {
        setMarkerHovered(hotel.id, false);
        const card = document.querySelector(`.hotel-card[data-hotel-id="${CSS.escape(hotel.id)}"]`);
        if (card) card.classList.remove('map-hovered');
      });
      marker.on('popupopen', (ev) => {
        setMarkerHovered(hotel.id, true);
        const popEl = ev.popup.getElement();
        if (!popEl) return;
        const scrollBtn = popEl.querySelector('[data-popup-scroll]');
        if (scrollBtn) {
          scrollBtn.onclick = () => {
            const card = document.querySelector(`.hotel-card[data-hotel-id="${CSS.escape(hotel.id)}"]`);
            if (card) {
              card.scrollIntoView({ behavior: 'smooth', block: 'center' });
              card.classList.add('map-located');
              setTimeout(() => card.classList.remove('map-located'), 2200);
            }
          };
        }
        const favBtn = popEl.querySelector('[data-popup-fav]');
        if (favBtn) {
          favBtn.onclick = () => {
            toggleFavoriteById(hotel.id);
          };
        }
      });
      marker.on('popupclose', () => {
        setMarkerHovered(hotel.id, false);
      });

      marker.addTo(mapCtx.hotelLayer);
      mapCtx.markersByHotelId.set(hotel.id, marker);
      boundsPoints.push([hotel.latitude, hotel.longitude]);
    }

    if (autoFit && boundsPoints.length > 0) {
      fitMapToBounds(boundsPoints);
      mapCtx.hasAutoFitted = true;
    }
  }

  function fitMapToBounds(pointsOverride) {
    if (!mapCtx.map || typeof window.L === 'undefined') return;
    let pts = pointsOverride;
    if (!pts) {
      pts = [];
      for (const h of state.lastFilteredHotels || []) {
        if (h.latitude != null && h.longitude != null) pts.push([h.latitude, h.longitude]);
      }
      if (state.searchParams.targetLat != null && state.searchParams.targetLng != null) {
        const tLat = Number(state.searchParams.targetLat);
        const tLng = Number(state.searchParams.targetLng);
        // 仅当目标锚点未跨城漂移（或尚无酒店坐标）时纳入视野居中
        const anchorOk =
          pts.length === 0 ||
          (C.haversineMeters(tLat, tLng, pts[0][0], pts[0][1]) || 0) <= 80000;
        if (anchorOk) pts.push([tLat, tLng]);
      }
    }
    if (pts.length === 1) {
      mapCtx.map.setView(pts[0], 14, { animate: true });
    } else if (pts.length > 1) {
      mapCtx.map.fitBounds(window.L.latLngBounds(pts), { padding: [44, 44], maxZoom: 15, animate: true });
    }
  }

  async function resolveHotelCoordsSmart(hotel) {
    const cityHint = (state.searchParams.query || '').trim();
    const rawName = (hotel.englishName || hotel.name || '').split(/[,，|｜]/)[0].trim();
    const firstLink =
      (hotel.offers && hotel.offers.find((o) => o.deepLink && /^https?:\/\//i.test(o.deepLink))?.deepLink) || '';

    // 1) 扩展模式下优先通过 background 后台直读原平台详情页提取官方经纬度（0.8 秒搞定私人公寓/民宿！）
    if (IS_EXTENSION) {
      const res = await new Promise((resolve) => {
        chrome.runtime.sendMessage(
          {
            type: 'RESOLVE_HOTEL_COORDS',
            payload: { deepLink: firstLink, name: rawName, cityHint },
          },
          (r) => resolve(chrome.runtime.lastError ? null : r)
        );
      });
      if (res && res.ok && res.lat != null && res.lng != null) {
        return {
          lat: res.lat,
          lng: res.lng,
          address: res.address || '',
          isApproximate: Boolean(res.isApproximate),
          approxReason: res.approxReason || '',
          source: res.source || 'detail_page',
        };
      }
      return null;
    }

    // 2) 独立 HTML 模式兜底：带 5 秒超时的 OSM Nominatim
    for (const q of [`${rawName} ${cityHint}`.trim(), rawName]) {
      if (!q) continue;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5000);
      try {
        const resp = await fetch(
          `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`,
          { headers: { Accept: 'application/json' }, signal: ctrl.signal }
        );
        if (resp.ok) {
          const arr = await resp.json();
          if (Array.isArray(arr) && arr.length > 0) {
            const la = Number(arr[0].lat);
            const lo = Number(arr[0].lon);
            if (!isNaN(la) && !isNaN(lo)) return { lat: la, lng: lo, address: '', source: 'nominatim' };
          }
        }
      } catch (_) {
      } finally {
        clearTimeout(timer);
      }
    }
    return null;
  }

  async function geocodeSingleHotel(hotel) {
    if (!hotel) return;
    const found = await resolveHotelCoordsSmart(hotel);

    if (!found) {
      showToast('未能从原平台详情页或公开地图库查到该房源坐标，可点「预订 ↗」查看');
      renderHotelList();
      return;
    }

    const offerIds = new Set((hotel.offers || []).map((o) => o.id));
    for (const ro of state.rawOffers) {
      if (offerIds.has(ro.id) || ro.name === hotel.name) {
        ro.latitude = found.lat;
        ro.longitude = found.lng;
        ro.isApproximateLocation = Boolean(found.isApproximate);
        ro.approxLocationReason = found.approxReason || '';
        if (found.address && !ro.address) ro.address = found.address;
      }
    }
    saveState();
    recomputeAndRender();
    setTimeout(() => locateHotelOnMap(hotel.id), 120);
    showToast(
      found.isApproximate
        ? `已按「${found.approxReason || '周边地标'}」标出模糊位置`
        : `已定位「${hotel.name.slice(0, 18)}」并在地图高亮`
    );
  }

  function locateHotelOnMap(hotelId) {
    const wasHidden = !state.mapVisible;
    if (wasHidden) {
      toggleMapVisibility(true);
    }
    const doFocus = () => {
      const marker = mapCtx.markersByHotelId.get(hotelId);
      if (!marker || !mapCtx.map) {
        showToast('该酒店暂无经纬度坐标，可点击地图右上角「补全缺失位置」');
        return;
      }
      const map = mapCtx.map;
      map.stop();
      map.invalidateSize({ animate: false, pan: false });

      const latLng = marker.getLatLng();
      const targetZoom = Math.max(map.getZoom() || 14, 15);
      const mapSize = map.getSize();
      // Leaflet 弹窗从图钉向上展开（约 210~230px），将视口中心上移约 100px，使「图钉 + 弹窗」整体落在视觉正中
      const offsetY = Math.round(Math.min(115, Math.max(70, (mapSize && mapSize.y ? mapSize.y : 700) * 0.14)));
      const projected = map.project(latLng, targetZoom);
      const visualCenter = map.unproject(L.point(projected.x, projected.y - offsetY), targetZoom);

      // 临时关闭 popup.autoPan，避免 marker.openPopup() 的自动平移截断 setView 居中动画
      const popup = marker.getPopup && marker.getPopup();
      const prevAutoPan = popup && popup.options ? popup.options.autoPan : true;
      let opened = false;
      const openCleanPopup = () => {
        if (opened) return;
        opened = true;
        if (popup && popup.options) popup.options.autoPan = false;
        marker.openPopup();
        if (popup && popup.options) popup.options.autoPan = prevAutoPan;
      };

      const curCenter = map.getCenter();
      const curZoom = map.getZoom();
      const distPx =
        curCenter && typeof curZoom === 'number'
          ? map.latLngToContainerPoint(curCenter).distanceTo(map.latLngToContainerPoint(visualCenter))
          : 999;
      const needMove = Math.abs((curZoom || 0) - targetZoom) > 0.01 || distPx > 4;

      if (needMove) {
        map.closePopup();
        map.once('moveend', openCleanPopup);
        map.setView(visualCenter, targetZoom, { animate: true, duration: 0.32 });
        setTimeout(openCleanPopup, 380);
      } else {
        openCleanPopup();
      }

      // 清理旧的高亮图钉，只保留当前定位的酒店图钉处于高亮置顶状态
      mapCtx.markersByHotelId.forEach((m, id) => {
        if (id !== hotelId) setMarkerHovered(id, false);
      });
      setMarkerHovered(hotelId, true);

      const activeCard = document.querySelector(`.hotel-card[data-hotel-id="${CSS.escape(hotelId)}"]`);
      if (activeCard) {
        document.querySelectorAll('.hotel-card.selected-on-map').forEach((el) => {
          if (el !== activeCard) el.classList.remove('selected-on-map');
        });
        activeCard.classList.add('selected-on-map');
      }
    };

    if (wasHidden) {
      setTimeout(doFocus, 90);
    } else {
      doFocus();
    }
  }

  function toggleMapVisibility(forceShow) {
    state.mapVisible = typeof forceShow === 'boolean' ? forceShow : !state.mapVisible;
    const ws = $('resultsWorkspace');
    const btn = $('btnToggleMap');
    if (ws) ws.classList.toggle('map-hidden', !state.mapVisible);
    if (btn) btn.textContent = state.mapVisible ? '收起地图' : '展开地图';
    if (state.mapVisible) {
      setTimeout(() => {
        ensureMapReady();
        if (mapCtx.map) mapCtx.map.invalidateSize();
        renderMap(state.lastFilteredHotels, !mapCtx.hasAutoFitted);
      }, 60);
    }
  }

  async function geocodeMissingHotels() {
    if (mapCtx.geocoding) {
      mapCtx.stopGeocoding = true;
      return;
    }
    const missing = (state.lastFilteredHotels || []).filter(
      (h) => h.latitude == null || h.longitude == null
    );
    if (missing.length === 0) {
      showToast('当前全部酒店均已有坐标');
      return;
    }

    mapCtx.geocoding = true;
    mapCtx.stopGeocoding = false;
    const limit = Math.min(missing.length, 40);
    let found = 0;

    for (let i = 0; i < limit; i++) {
      if (mapCtx.stopGeocoding) break;
      const h = missing[i];
      const btn = $('btnGeocodeMissing');
      if (btn) btn.textContent = `停止 ${i + 1}/${limit} (已定 ${found})`;

      try {
        const res = await resolveHotelCoordsSmart(h);
        if (res && res.lat != null && res.lng != null) {
          const distCheck =
            state.searchParams.targetLat != null
              ? C.haversineMeters(state.searchParams.targetLat, state.searchParams.targetLng, res.lat, res.lng)
              : 0;
          if (distCheck == null || distCheck <= 60000) {
            const offerIds = new Set((h.offers || []).map((o) => o.id));
            for (const raw of state.rawOffers) {
              if (offerIds.has(raw.id) || raw.name === h.name) {
                raw.latitude = res.lat;
                raw.longitude = res.lng;
                raw.isApproximateLocation = Boolean(res.isApproximate);
                raw.approxLocationReason = res.approxReason || '';
                if (res.address && !raw.address) raw.address = res.address;
              }
            }
            found++;
            recomputeAndRender();
          }
        }
      } catch (_) {}

      await new Promise((r) => setTimeout(r, 350));
    }

    mapCtx.geocoding = false;
    mapCtx.stopGeocoding = false;
    saveState();
    renderMap(state.lastFilteredHotels, found > 0);
    showToast(`位置补全完成：新增 ${found} 家酒店坐标并已标注到地图`);
  }

  function renderMergeBar() {
    const bar = $('mergeBar');
    if (!bar) return;
    if (state.mergeSelection.length === 0) {
      bar.style.display = 'none';
      return;
    }
    bar.style.display = 'block';
    const names = state.mergeSelection
      .map((id) => {
        const h = state.aggregatedHotels.find((x) => x.id === id);
        return h ? h.name : id;
      })
      .join(' + ');
    $('mergeBarText').textContent = `已选 ${state.mergeSelection.length} 家待合并：${names}（至少选 2 家后点右侧确认）`;
    $('btnConfirmMerge').disabled = state.mergeSelection.length < 2;
  }

  // --- Chrome Extension Search Orchestration ---
  function triggerSearch() {
    readSearchInputs();
    if (!state.searchParams.query) {
      showToast('请先输入海外地标或区域，例如：东京新宿站');
      return;
    }
    if (!state.searchParams.checkIn || !state.searchParams.checkOut) {
      showToast('请选择入住和退房日期');
      return;
    }
    mapCtx.hasAutoFitted = false;

    const selectedPlatforms = state.filters.platforms.length
      ? state.filters.platforms
      : [...C.PLATFORM_ORDER];

    if (!IS_EXTENSION) {
      // 独立 HTML 模式：依次打开已选平台搜索页（用户可直接查看并手动录入）
      selectedPlatforms.forEach((pid) => {
        const url = C.buildPlatformUrl(pid, state.searchParams);
        window.open(url, '_blank', 'noopener,noreferrer');
      });
      showToast(`已为你打开 ${selectedPlatforms.length} 个平台搜索页（装为 Chrome 扩展可自动抓回比价）`);
      return;
    }

    // 切换新查询时立即清空旧目标坐标，并优先用精确商圈/地标坐标做 0ms 预定位（不再把“首尔 弘大/江南/圣水”错定到明洞！）
    state.searchSeq = (state.searchSeq || 0) + 1;
    const exactLm = C.matchExactLandmark ? C.matchExactLandmark(state.searchParams.query) : null;
    const matchedCity = C.matchOverseasCity(state.searchParams.query);
    if (exactLm && exactLm.lat != null) {
      state.searchParams.targetLat = exactLm.lat;
      state.searchParams.targetLng = exactLm.lng;
    } else if (matchedCity && matchedCity.lat != null) {
      state.searchParams.targetLat = matchedCity.lat;
      state.searchParams.targetLng = matchedCity.lng;
    } else {
      state.searchParams.targetLat = null;
      state.searchParams.targetLng = null;
    }
    state.searchParams.targetLabel = state.searchParams.query;
    saveState();

    // Chrome 插件模式：清空旧抓取结果，启动后台编排
    state.rawOffers = [];
    state.stations = [];
    state.manualMergeMap = {};
    for (const p of C.PLATFORM_ORDER) {
      state.platformStatus[p] = selectedPlatforms.includes(p)
        ? { status: 'loading', count: 0, msg: '抓取中...', tabId: null }
        : { status: 'idle', count: 0, msg: '未勾选', tabId: null };
    }
    recomputeAndRender();

    chrome.runtime.sendMessage(
      {
        type: 'START_SEARCH',
        payload: {
          searchParams: state.searchParams,
          platforms: selectedPlatforms,
        },
      },
      (resp) => {
        if (chrome.runtime.lastError) {
          showToast('插件后台通信失败：' + chrome.runtime.lastError.message);
          return;
        }
        if (resp && resp.ok) {
          showToast('已开始并行解析地标、地铁站与 6 平台价格...');
        }
      }
    );
  }

  function setupExtensionMessageListener() {
    if (!IS_EXTENSION) return;
    chrome.runtime.onMessage.addListener((msg) => {
      if (!msg || !msg.type) return;

      if (msg.type === 'GEO_READY') {
        const { targetLat, targetLng, targetLabel, stations, fxRates } = msg.payload || {};
        if (targetLat != null && targetLng != null) {
          state.searchParams.targetLat = targetLat;
          state.searchParams.targetLng = targetLng;
          state.searchParams.targetLabel = targetLabel || state.searchParams.query;
        }
        if (Array.isArray(stations)) state.stations = stations;
        if (fxRates) state.fxRates = fxRates;
        mapCtx.hasAutoFitted = false;
        recomputeAndRender();
        saveState();
      } else if (msg.type === 'PLATFORM_STATUS') {
        const { platform, status, msg: text, tabId } = msg.payload || {};
        if (platform && state.platformStatus[platform]) {
          state.platformStatus[platform] = Object.assign(state.platformStatus[platform], {
            status,
            msg: text,
            tabId: tabId !== undefined ? tabId : state.platformStatus[platform].tabId,
          });
          renderPlatformBar();
        }
      } else if (msg.type === 'PLATFORM_RESULTS') {
        const { platform, offers, tabId, note } = msg.payload || {};
        if (!platform) return;
        // 替换该平台旧数据，追加新数据
        state.rawOffers = state.rawOffers.filter((o) => o.platform !== platform);
        if (Array.isArray(offers) && offers.length > 0) {
          state.rawOffers.push(...offers);
          state.platformStatus[platform] = {
            status: 'ok',
            count: offers.length,
            msg: `${offers.length}条`,
            tabId: tabId || null,
          };
          showToast(`${C.PLATFORMS[platform].name} 已抓回 ${offers.length} 条报价`);
        } else {
          state.platformStatus[platform] = {
            status: 'warn',
            count: 0,
            msg: note || '需确认页',
            tabId: tabId || null,
          };
        }
        recomputeAndRender();
        saveState();
      }
    });
  }

  // --- Rating Anchors Modal ---
  function openDialogById(id) {
    const dlg = $(id);
    if (!dlg) return;
    if (typeof dlg.showModal === 'function') {
      if (!dlg.open) dlg.showModal();
    } else {
      dlg.classList.add('open');
    }
  }

  function closeDialogById(id) {
    const dlg = $(id);
    if (!dlg) return;
    if (typeof dlg.close === 'function') {
      if (dlg.open) dlg.close();
    } else {
      dlg.classList.remove('open');
    }
  }

  function openRatingModal() {
    const tbody = $('anchorTableBody');
    tbody.innerHTML = C.PLATFORM_ORDER.map((pid) => {
      const pm = C.PLATFORMS[pid];
      const vals =
        state.customAnchors[pid] && state.customAnchors[pid].length === 5
          ? state.customAnchors[pid]
          : pm.defaultAnchors;
      const step = pm.scale === 5 ? '0.05' : '0.1';
      return `
        <tr>
          <td style="text-align:left;font-weight:600;color:${pm.color};">${pm.name} (${pm.scale}分)</td>
          ${vals
            .map(
              (v, i) =>
                `<td><input type="number" step="${step}" min="0" max="${pm.scale}" data-anchor-p="${pid}" data-anchor-i="${i}" value="${v}" /></td>`
            )
            .join('')}
        </tr>
      `;
    }).join('');
    openDialogById('modalRating');
  }

  function saveRatingAnchors() {
    const next = {};
    for (const pid of C.PLATFORM_ORDER) {
      const arr = [];
      for (let i = 0; i < 5; i++) {
        const inp = document.querySelector(
          `input[data-anchor-p="${pid}"][data-anchor-i="${i}"]`
        );
        arr.push(Number(inp.value));
      }
      // 校验单调递增
      for (let i = 1; i < 5; i++) {
        if (isNaN(arr[i]) || arr[i] <= arr[i - 1]) {
          showToast(`${C.PLATFORMS[pid].name} 的锚点必须严格递增`);
          return;
        }
      }
      next[pid] = arr;
    }
    state.customAnchors = next;
    closeDialogById('modalRating');
    recomputeAndRender();
    saveState();
    showToast('评分归一化锚点已更新并重新计算');
  }

  // --- Export Self-Contained Single-File HTML (with Full Interactive Leaflet Map) ---
  async function exportOfflineIphoneHtml() {
    if (state.rawOffers.length === 0) {
      showToast('当前没有可导出的酒店数据');
      return;
    }

    let leafletCssText = '';
    let leafletJsText = '';
    let cssText = '';
    let coreText = '';
    let appText = '';

    try {
      const [rLeafCss, rLeafJs, rCss, rCore, rApp] = await Promise.all([
        fetch('./vendor/leaflet/leaflet.css'),
        fetch('./vendor/leaflet/leaflet.js'),
        fetch('./style.css'),
        fetch('./core.js'),
        fetch('./app.js'),
      ]);
      if (!rLeafCss.ok || !rLeafJs.ok || !rCss.ok || !rCore.ok || !rApp.ok) {
        throw new Error('fetch asset failed');
      }
      [leafletCssText, leafletJsText, cssText, coreText, appText] = await Promise.all([
        rLeafCss.text(),
        rLeafJs.text(),
        rCss.text(),
        rCore.text(),
        rApp.text(),
      ]);
    } catch (_) {
      // file:// 环境下兜底：提示用户在 Chrome 扩展中或局域网服务中导出
      showToast('检测到直接双击 file:// 打开，请用 Chrome 扩展或「启动手机局域网访问.bat」后导出完整离线包');
      return;
    }

    const snapshot = {
      exportedAt: new Date().toLocaleString('zh-CN'),
      searchParams: state.searchParams,
      stations: state.stations,
      fxRates: state.fxRates,
      rawOffers: state.rawOffers,
      customAnchors: state.customAnchors,
      manualMergeMap: state.manualMergeMap,
      favorites: [...state.favorites],
      savedFavorites: state.savedFavorites || {},
      mapStyle: state.mapStyle,
      mapShowSubways: state.mapShowSubways,
    };

    const closeScript = '<' + '/script>';
    const closeScriptEsc = '<\\/' + 'script>';
    const closeScriptRe = new RegExp('<' + '\\/script>', 'gi');
    const safeJson = JSON.stringify(snapshot).replace(closeScriptRe, closeScriptEsc);
    const safeLeafletJs = leafletJsText.replace(closeScriptRe, closeScriptEsc);
    const safeCore = coreText.replace(closeScriptRe, closeScriptEsc);
    const safeApp = appText.replace(closeScriptRe, closeScriptEsc);

    // 克隆当前文档，剥离外部链接与脚本，并彻底清理运行时渲染出的 Leaflet 瓦片/列表/弹窗残留（避免尺寸溢出与地图重影）
    const docClone = document.documentElement.cloneNode(true);
    docClone.querySelectorAll('link[rel="stylesheet"], link[rel="manifest"], script').forEach((n) => n.remove());

    const cloneMap = docClone.querySelector('#hotelMap');
    if (cloneMap) {
      cloneMap.className = 'hotel-map-canvas';
      cloneMap.removeAttribute('style');
      cloneMap.removeAttribute('tabindex');
      cloneMap.innerHTML = '';
    }
    const cloneAges = docClone.querySelector('#childAgesRow');
    if (cloneAges) {
      cloneAges.style.display = 'none';
      cloneAges.innerHTML = '';
    }
    const cloneList = docClone.querySelector('#hotelList');
    if (cloneList) cloneList.innerHTML = '';
    const clonePlatBar = docClone.querySelector('#platformBar');
    if (clonePlatBar) clonePlatBar.innerHTML = '';
    const cloneToast = docClone.querySelector('#toast');
    if (cloneToast) {
      cloneToast.className = 'toast';
      cloneToast.textContent = '';
    }
    docClone.querySelectorAll('dialog[open]').forEach((d) => d.removeAttribute('open'));
    const cloneBody = docClone.querySelector('body');
    if (cloneBody) {
      cloneBody.className = 'app-shell is-offline';
    }

    const head = docClone.querySelector('head');
    const styleEl = document.createElement('style');
    styleEl.textContent = leafletCssText + '\n' + cssText;
    head.appendChild(styleEl);

    const body = docClone.querySelector('body');
    const bodyHtml = body.outerHTML;
    const closeIdx = bodyHtml.lastIndexOf('</body>');
    const injectedScripts =
      `\n<script>window.__OFFLINE_SNAPSHOT__ = ${safeJson};${closeScript}` +
      `\n<script>${safeLeafletJs}${closeScript}` +
      `\n<script>${safeCore}${closeScript}` +
      `\n<script>${safeApp}${closeScript}\n`;
    const bodyWithScripts =
      closeIdx >= 0
        ? bodyHtml.slice(0, closeIdx) + injectedScripts + bodyHtml.slice(closeIdx)
        : bodyHtml + injectedScripts;

    const finalHtml = '<!DOCTYPE html>\n<html lang="zh-CN">\n' + head.outerHTML + '\n' + bodyWithScripts + '\n</html>';

    const blob = new Blob([finalHtml], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeName = (state.searchParams.query || '海外酒店')
      .replace(/[\\/:*?"<>|\s]+/g, '_')
      .slice(0, 24);
    a.href = url;
    a.download = `比价_${safeName}_${state.searchParams.checkIn || 'offline'}.html`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    showToast('已导出单文件离线版 HTML（含完整交互地图），发到电脑或手机均可离线筛选比价！');
  }

  function exportJsonData() {
    const data = {
      exportedAt: new Date().toISOString(),
      searchParams: state.searchParams,
      stations: state.stations,
      fxRates: state.fxRates,
      rawOffers: state.rawOffers,
      customAnchors: state.customAnchors,
      manualMergeMap: state.manualMergeMap,
      favorites: [...state.favorites],
      savedFavorites: state.savedFavorites || {},
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `hotel_compare_${state.searchParams.checkIn || 'data'}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    showToast('已导出 JSON 数据备份');
  }

  function importJsonFile(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
        if (Array.isArray(parsed)) {
          state.rawOffers = parsed;
        } else if (Array.isArray(parsed.rawOffers)) {
          state.searchParams = Object.assign(state.searchParams, parsed.searchParams || {});
          state.stations = parsed.stations || [];
          state.fxRates = parsed.fxRates || null;
          state.rawOffers = parsed.rawOffers;
          state.customAnchors = parsed.customAnchors || {};
          state.manualMergeMap = parsed.manualMergeMap || {};
          if (Array.isArray(parsed.favorites)) {
            parsed.favorites.forEach((id) => state.favorites.add(id));
          }
          if (parsed.savedFavorites && typeof parsed.savedFavorites === 'object') {
            state.savedFavorites = Object.assign({}, state.savedFavorites, parsed.savedFavorites);
            Object.keys(parsed.savedFavorites).forEach((k) => state.favorites.add(k));
          }
        } else {
          throw new Error('JSON 中未找到 rawOffers 数组');
        }
        resetPlatformStatusesFromOffers();
        syncSearchInputs();
        recomputeAndRender();
        saveState();
        showToast(`成功导入 ${state.rawOffers.length} 条报价`);
      } catch (err) {
        showToast('导入失败：' + err.message);
      }
    };
    reader.readAsText(file);
  }

  // --- Event Binding ---
  function bindEvents() {
    $('btnSearchAll').addEventListener('click', triggerSearch);
    // IME-safe Enter submit on destination input (avoids triggering search while confirming Chinese IME composition)
    if ($('inputQuery')) {
      $('inputQuery').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (e.isComposing || e.keyCode === 229) return;
          triggerSearch();
        }
      });
    }
    if ($('inputChildren')) {
      const onChildrenChange = () => {
        const count = Math.max(0, Math.min(6, Math.floor(Number($('inputChildren').value) || 0)));
        state.searchParams.children = count;
        renderChildAgeInputs();
        saveState();
      };
      $('inputChildren').addEventListener('input', onChildrenChange);
      $('inputChildren').addEventListener('change', onChildrenChange);
    }
    if ($('childAgesRow')) {
      $('childAgesRow').addEventListener('change', (e) => {
        const sel = e.target.closest('select[data-child-age-idx]');
        if (!sel) return;
        const idx = Number(sel.dataset.childAgeIdx);
        const age = Math.max(0, Math.min(17, Math.floor(Number(sel.value) || 0)));
        if (!Array.isArray(state.searchParams.childAges)) state.searchParams.childAges = [];
        state.searchParams.childAges[idx] = age;
        saveState();
      });
    }
    $('btnLoadDemo').addEventListener('click', () => loadDemoData(true));
    $('btnClearData').addEventListener('click', () => {
      state.rawOffers = [];
      state.manualMergeMap = {};
      state.mergeSelection = [];
      resetPlatformStatusesFromOffers();
      recomputeAndRender();
      saveState();
      showToast('已清空比价列表');
    });

    // Platform Pills
    $('platformBar').addEventListener('click', (e) => {
      const syncQunarEl = e.target.closest('[data-sync-qunar]');
      if (syncQunarEl) {
        e.stopPropagation();
        const prevQuery = state.searchParams.query;
        readSearchInputs();
        if (state.searchParams.query && state.searchParams.query !== prevQuery) {
          const exactLm = C.matchExactLandmark ? C.matchExactLandmark(state.searchParams.query) : null;
          const matchedCity = C.matchOverseasCity(state.searchParams.query);
          if (exactLm && exactLm.lat != null) {
            state.searchParams.targetLat = exactLm.lat;
            state.searchParams.targetLng = exactLm.lng;
          } else if (matchedCity && matchedCity.lat != null) {
            state.searchParams.targetLat = matchedCity.lat;
            state.searchParams.targetLng = matchedCity.lng;
          } else {
            state.searchParams.targetLat = null;
            state.searchParams.targetLng = null;
          }
          state.searchParams.targetLabel = state.searchParams.query;
          mapCtx.hasAutoFitted = false;
        }
        const nights = C.calcNights(state.searchParams.checkIn, state.searchParams.checkOut);
        showToast('正在从去哪儿小程序抓包桥同步最新报价...');
        if (IS_EXTENSION) {
          chrome.runtime.sendMessage({ type: 'SYNC_QUNAR_BRIDGE', nights }, (res) => {
            if (chrome.runtime.lastError) {
              showToast('同步失败：' + chrome.runtime.lastError.message);
              return;
            }
            if (res && res.message) showToast(res.message);
          });
        } else {
          fetch('http://127.0.0.1:8766/api/qunar-offers')
            .then((r) => r.json())
            .then((json) => {
              const offers = Array.isArray(json && json.offers) ? json.offers : [];
              if (offers.length === 0) {
                showToast('抓包桥已连接，但尚未捕获数据：请先在微信「去哪儿旅行」小程序搜一下酒店');
                return;
              }
              const srcN = Math.max(1, Number(json && json.meta && json.meta.nights) || 1);
              const normalized = offers
                .filter((o) => o && o.rawRating != null && Number(o.rawRating) >= 4.1)
                .map((o) => {
                const copy = Object.assign({}, o, { platform: 'qunar' });
                if (copy.totalPrice != null && copy.nightlyPrice != null) {
                  if (srcN === 1 && nights > 1 && Math.abs(copy.totalPrice - copy.nightlyPrice) <= 2) {
                    copy.nightlyPrice = Math.round(copy.totalPrice / nights);
                    copy.taxIncludedType = 'exact';
                  }
                } else if (copy.totalPrice != null && copy.nightlyPrice == null) {
                  copy.nightlyPrice = Math.round(copy.totalPrice / nights);
                } else if (copy.nightlyPrice != null && copy.totalPrice == null) {
                  copy.totalPrice = Math.round(copy.nightlyPrice * nights);
                }
                return copy;
              });
              state.rawOffers = state.rawOffers.filter((o) => o.platform !== 'qunar').concat(normalized);
              state.platformStatus.qunar = { status: 'ok', count: normalized.length, msg: `${normalized.length}条`, tabId: null };
              recomputeAndRender();
              saveState();
              showToast(`已从去哪儿微信小程序同步 ${normalized.length} 条报价！`);
            })
            .catch(() => {
              showToast('未检测到去哪儿抓包桥，请先双击运行「启动去哪儿小程序抓包桥.bat」');
            });
        }
        return;
      }
      const recaptureEl = e.target.closest('[data-recapture-tab]');
      if (recaptureEl && IS_EXTENSION) {
        e.stopPropagation();
        const tabId = Number(recaptureEl.getAttribute('data-recapture-tab'));
        const plat = recaptureEl.getAttribute('data-recapture-plat');
        showToast(`正在重新提取 ${C.PLATFORMS[plat].name} 页面...`);
        chrome.runtime.sendMessage({ type: 'RECAPTURE_TAB', tabId, platform: plat }, (res) => {
          if (chrome.runtime.lastError) {
            showToast('重抓失败：' + chrome.runtime.lastError.message);
            return;
          }
          if (res && res.message) showToast(res.message);
        });
        return;
      }
      const focusEl = e.target.closest('[data-focus-tab]');
      if (focusEl && IS_EXTENSION) {
        e.stopPropagation();
        const tabId = Number(focusEl.getAttribute('data-focus-tab'));
        chrome.runtime.sendMessage({ type: 'FOCUS_TAB', tabId });
        return;
      }
      const directEl = e.target.closest('[data-open-direct]');
      if (directEl) {
        e.stopPropagation();
        readSearchInputs();
        const pid = directEl.getAttribute('data-open-direct');
        window.open(C.buildPlatformUrl(pid, state.searchParams), '_blank', 'noopener,noreferrer');
        return;
      }
      const pill = e.target.closest('[data-toggle-platform]');
      if (!pill) return;
      const pid = pill.getAttribute('data-toggle-platform');
      const set = new Set(state.filters.platforms);
      if (set.has(pid)) {
        if (set.size > 1) set.delete(pid);
      } else {
        set.add(pid);
      }
      state.filters.platforms = C.PLATFORM_ORDER.filter((p) => set.has(p));
      renderPlatformBar();
      renderHotelList();
    });

    function updateFilterVisualState() {
      const f = state.filters;
      if ($('filterMinRating')) $('filterMinRating').classList.toggle('is-active', Number(f.minRating) > 0);
      if ($('filterMinStar')) $('filterMinStar').classList.toggle('is-active', Number(f.minStarRating) > 0);
      if ($('filterMaxRadius')) $('filterMaxRadius').classList.toggle('is-active', f.maxRadiusKm !== '' && f.maxRadiusKm != null);
      if ($('filterSubwayDist')) $('filterSubwayDist').classList.toggle('is-active', f.maxSubwayMeters !== '' && f.maxSubwayMeters != null);
      if ($('filterPriceMode')) $('filterPriceMode').classList.toggle('is-active', f.priceMode === 'total');
      if ($('filterCancelPolicy')) {
        $('filterCancelPolicy').classList.toggle('is-active', Boolean(f.cancelPolicyMode && f.cancelPolicyMode !== 'all'));
      }

      let extraCount = 0;
      if ((f.keyword || '').trim()) extraCount++;
      if (f.minPrice !== '' && f.minPrice != null) extraCount++;
      if (f.maxPrice !== '' && f.maxPrice != null) extraCount++;
      if (Number(f.minReviews) > 0) extraCount++;
      if (f.propertyType && f.propertyType !== 'all') extraCount++;
      if (f.freeParkingOnly) extraCount++;
      if (f.nearSubwayOnly) extraCount++;
      if (f.favoritesOnly) extraCount++;

      const moreBtn = $('btnToggleMoreFilters');
      const moreLbl = $('moreFiltersLabel');
      if (moreBtn) moreBtn.classList.toggle('has-active', extraCount > 0);
      if (moreLbl) moreLbl.textContent = extraCount > 0 ? `筛选 · ${extraCount}` : '更多筛选';
    }

    updateFilterVisualState();

    // Filters
    const onFilterChange = (e) => {
      const targetId = e && e.target ? e.target.id : '';
      // 双向联动「近地铁阈值」与「仅看近地铁」开关
      if (targetId === 'filterSubwayDist') {
        $('chkNearSubway').checked = $('filterSubwayDist').value !== '';
      } else if (targetId === 'chkNearSubway') {
        if ($('chkNearSubway').checked && $('filterSubwayDist').value === '') {
          $('filterSubwayDist').value = '600';
        } else if (!$('chkNearSubway').checked) {
          $('filterSubwayDist').value = '';
        }
      }

      state.filters.minRating = Number($('filterMinRating').value) || 0;
      state.filters.minStarRating = $('filterMinStar') ? Number($('filterMinStar').value) || 0 : 0;
      state.filters.priceMode = $('filterPriceMode').value;
      state.filters.minPrice = $('filterMinPrice').value;
      state.filters.maxPrice = $('filterMaxPrice').value;
      state.filters.minReviews = Number($('filterMinReviews').value) || 0;
      const radVal = $('filterMaxRadius') ? $('filterMaxRadius').value : '';
      state.filters.maxRadiusKm = radVal === '' ? '' : Number(radVal);
      const subVal = $('filterSubwayDist').value;
      state.filters.maxSubwayMeters = subVal === '' ? '' : Number(subVal);
      state.filters.propertyType = $('filterPropertyType').value;
      state.filters.keyword = $('filterKeyword').value;
      const cancelModeVal = $('filterCancelPolicy') ? $('filterCancelPolicy').value : 'all';
      state.filters.cancelPolicyMode = cancelModeVal;
      state.filters.freeCancellationOnly = cancelModeVal !== 'all';
      state.filters.freeParkingOnly = $('chkFreeParking').checked;
      state.filters.nearSubwayOnly = $('chkNearSubway').checked;
      state.filters.favoritesOnly = $('chkFavOnly').checked;
      updateFilterVisualState();
      renderHotelList();
    };

    [
      'filterMinRating',
      'filterMinStar',
      'filterPriceMode',
      'filterMinPrice',
      'filterMaxPrice',
      'filterMinReviews',
      'filterMaxRadius',
      'filterSubwayDist',
      'filterPropertyType',
      'filterKeyword',
      'filterCancelPolicy',
      'chkFreeParking',
      'chkNearSubway',
      'chkFavOnly',
    ].forEach((id) => {
      const el = $(id);
      if (el) {
        el.addEventListener('change', onFilterChange);
        if (el.tagName === 'INPUT' && el.type !== 'checkbox') {
          el.addEventListener('input', onFilterChange);
        }
      }
    });

    $('btnResetFilters').addEventListener('click', () => {
      $('filterMinRating').value = '0';
      if ($('filterMinStar')) $('filterMinStar').value = '0';
      $('filterPriceMode').value = 'nightly';
      $('filterMinPrice').value = '';
      $('filterMaxPrice').value = '';
      $('filterMinReviews').value = '0';
      if ($('filterMaxRadius')) $('filterMaxRadius').value = '';
      $('filterSubwayDist').value = '';
      $('filterPropertyType').value = 'all';
      $('filterKeyword').value = '';
      if ($('filterCancelPolicy')) $('filterCancelPolicy').value = 'all';
      $('chkFreeParking').checked = false;
      $('chkNearSubway').checked = false;
      $('chkFavOnly').checked = false;
      state.filters.platforms = [...C.PLATFORM_ORDER];
      onFilterChange();
      renderPlatformBar();
    });

    // Map Controls & Card-Map Hover Sync
    if ($('btnToggleMap')) {
      $('btnToggleMap').addEventListener('click', () => toggleMapVisibility());
    }
    if ($('btnMapFitBounds')) {
      $('btnMapFitBounds').addEventListener('click', () => fitMapToBounds());
    }
    if ($('selectMapStyle')) {
      $('selectMapStyle').value = state.mapStyle;
      $('selectMapStyle').addEventListener('change', (e) => {
        state.mapStyle = e.target.value || 'google_zh';
        applyMapTileLayer(state.mapStyle);
      });
    }
    if ($('chkMapSubways')) {
      $('chkMapSubways').addEventListener('change', (e) => {
        state.mapShowSubways = Boolean(e.target.checked);
        renderMap(state.lastFilteredHotels, false);
      });
    }
    if ($('btnGeocodeMissing')) {
      $('btnGeocodeMissing').addEventListener('click', geocodeMissingHotels);
    }

    $('hotelList').addEventListener('mouseover', (e) => {
      const card = e.target.closest('.hotel-card[data-hotel-id]');
      if (card) setMarkerHovered(card.getAttribute('data-hotel-id'), true);
    });
    $('hotelList').addEventListener('mouseout', (e) => {
      const card = e.target.closest('.hotel-card[data-hotel-id]');
      if (card) setMarkerHovered(card.getAttribute('data-hotel-id'), false);
    });

    // Native Popover: clicking an action inside "更多" menu automatically hides the popover
    if ($('moreMenuPanel')) {
      $('moreMenuPanel').addEventListener('click', (e) => {
        if (e.target.closest('button') && typeof $('moreMenuPanel').hidePopover === 'function') {
          setTimeout(() => {
            try {
              $('moreMenuPanel').hidePopover();
            } catch (_) {}
          }, 0);
        }
      });
    }

    updateFilterVisualState();

    // Sorting
    const sortDefaults = { rating: 'desc', price: 'asc', reviews: 'desc', distance: 'asc' };
    const sortLabels = { rating: '评分', price: '价格', reviews: '评论数', distance: '距离' };

    $('sortButtons').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-sort]');
      if (!btn) return;
      const key = btn.getAttribute('data-sort');
      if (state.sort.by === key) {
        state.sort.dir = state.sort.dir === 'asc' ? 'desc' : 'asc';
      } else {
        state.sort.by = key;
        state.sort.dir = sortDefaults[key] || 'desc';
      }
      document.querySelectorAll('.sort-btn').forEach((b) => {
        const k = b.getAttribute('data-sort');
        const active = k === state.sort.by;
        b.classList.toggle('active', active);
        const arrow = active
          ? state.sort.dir === 'asc'
            ? '↑'
            : '↓'
          : sortDefaults[k] === 'asc'
          ? '↑'
          : '↓';
        b.textContent = `${sortLabels[k]} ${arrow}`;
      });
      renderHotelList();
    });

    // Hotel List Interactions (Expand rating, Favorite, Merge select)
    $('hotelList').addEventListener('click', (e) => {
      const scoreBtn = e.target.closest('[data-toggle-rating]');
      if (scoreBtn) {
        const hid = scoreBtn.getAttribute('data-toggle-rating');
        if (state.expandedRatingIds.has(hid)) state.expandedRatingIds.delete(hid);
        else state.expandedRatingIds.add(hid);
        renderHotelList();
        return;
      }

      const favBtn = e.target.closest('[data-fav]');
      if (favBtn) {
        const hid = favBtn.getAttribute('data-fav');
        toggleFavoriteById(hid);
        return;
      }

      const locBtn = e.target.closest('[data-locate-map]');
      if (locBtn) {
        locateHotelOnMap(locBtn.getAttribute('data-locate-map'));
        return;
      }

      const geoSingleBtn = e.target.closest('[data-geocode-single]');
      if (geoSingleBtn) {
        const hid = geoSingleBtn.getAttribute('data-geocode-single');
        const hotel = state.aggregatedHotels.find((h) => h.id === hid);
        if (hotel) {
          geoSingleBtn.disabled = true;
          const span = geoSingleBtn.querySelector('span');
          if (span) span.textContent = '查找中...';
          geocodeSingleHotel(hotel).finally(() => {
            geoSingleBtn.disabled = false;
          });
        }
        return;
      }

      const mergeBtn = e.target.closest('[data-pick-merge]');
      if (mergeBtn) {
        const hid = mergeBtn.getAttribute('data-pick-merge');
        const idx = state.mergeSelection.indexOf(hid);
        if (idx >= 0) state.mergeSelection.splice(idx, 1);
        else state.mergeSelection.push(hid);
        renderHotelList();
        return;
      }

      // 点击左侧酒店卡片任意空白区域（非链接/按钮/输入/评分明细，且非划选复制文本），自动定位到右侧地图酒店
      if (e.target.closest('a, button, input, select, textarea, .rating-breakdown')) return;
      const selText = window.getSelection ? String(window.getSelection()).trim() : '';
      if (selText.length > 0) return;
      const card = e.target.closest('.hotel-card[data-hotel-id]');
      if (card) {
        const hid = card.getAttribute('data-hotel-id');
        document.querySelectorAll('.hotel-card.selected-on-map').forEach((el) => {
          if (el !== card) el.classList.remove('selected-on-map');
        });
        card.classList.add('selected-on-map');
        locateHotelOnMap(hid);
      }
    });

    // Confirm Manual Merge
    $('btnConfirmMerge').addEventListener('click', () => {
      if (state.mergeSelection.length < 2) return;
      const groupId = 'mg_' + Date.now();
      for (const hid of state.mergeSelection) {
        const h = state.aggregatedHotels.find((x) => x.id === hid);
        if (h) {
          for (const o of h.offers) {
            state.manualMergeMap[o.id] = groupId;
          }
        }
      }
      state.mergeSelection = [];
      recomputeAndRender();
      saveState();
      showToast('已将所选酒店合并到同一卡片比价');
    });

    $('btnCancelMerge').addEventListener('click', () => {
      state.mergeSelection = [];
      renderHotelList();
    });

    // Native <dialog> Modals + closedby="any" fallback for browsers without closedBy support
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        closeDialogById(btn.getAttribute('data-close-modal'));
      });
    });

    if (!('closedBy' in HTMLDialogElement.prototype)) {
      document.querySelectorAll('dialog.modern-dialog').forEach((dlg) => {
        dlg.addEventListener('click', (event) => {
          if (event.target !== dlg) return;
          const rect = dlg.getBoundingClientRect();
          const inside =
            rect.top <= event.clientY &&
            event.clientY <= rect.top + rect.height &&
            rect.left <= event.clientX &&
            event.clientX <= rect.left + rect.width;
          if (!inside) dlg.close();
        });
      });
    }

    $('btnRatingConfig').addEventListener('click', openRatingModal);
    $('btnSaveAnchors').addEventListener('click', saveRatingAnchors);
    $('btnResetAnchors').addEventListener('click', () => {
      state.customAnchors = {};
      openRatingModal();
      recomputeAndRender();
      saveState();
      showToast('已恢复默认归一化锚点');
    });

    $('btnManualAdd').addEventListener('click', () => {
      openDialogById('modalManualAdd');
    });

    $('formManualAdd').addEventListener('submit', (e) => {
      e.preventDefault();
      const nights = C.calcNights(state.searchParams.checkIn, state.searchParams.checkOut);
      const platform = $('maPlatform').value;
      const nightly = Number($('maNightlyPrice').value);
      const rawRatingVal = $('maRating').value;
      const distTarget = $('maDistTarget').value;
      const subDist = $('maSubwayDist').value;

      state.rawOffers.push({
        id: `manual_${Date.now()}`,
        platform,
        name: $('maName').value.trim(),
        nightlyPriceCNY: nightly,
        totalPriceCNY: Math.round(nightly * nights),
        taxIncludedType: 'exact',
        rawRating: rawRatingVal !== '' ? Number(rawRatingVal) : null,
        reviewCount: Number($('maReviews').value) || 0,
        distanceToTargetMeters: distTarget !== '' ? Number(distTarget) : null,
        subwayStationName: $('maSubwayName').value.trim(),
        subwayDistanceMeters: subDist !== '' ? Number(subDist) : null,
        deepLink: $('maLink').value.trim(),
        freeCancellation: $('maFreeCancel').checked,
        freeParking: $('maFreeParking').checked,
      });

      resetPlatformStatusesFromOffers();
      $('formManualAdd').reset();
      $('maFreeCancel').checked = true;
      closeDialogById('modalManualAdd');
      recomputeAndRender();
      saveState();
      showToast('已手动加入比价列表');
    });

    $('btnExportIphone').addEventListener('click', exportOfflineIphoneHtml);
    $('btnExportJson').addEventListener('click', exportJsonData);
    $('btnImportJson').addEventListener('click', () => $('fileImportInput').click());
    $('fileImportInput').addEventListener('change', (e) => {
      if (e.target.files && e.target.files[0]) {
        importJsonFile(e.target.files[0]);
        e.target.value = '';
      }
    });
  }

  // --- Boot ---
  async function init() {
    await loadInitialState();
    resetPlatformStatusesFromOffers();
    renderModeBanner();
    syncSearchInputs();
    // 同步默认筛选下拉值与高亮态（评分 ≥ 9.0 / 星级 ≥ 3星 / 范围 ≤ 5km / 全程总价）
    if ($('filterMinRating')) $('filterMinRating').value = String(state.filters.minRating || 0);
    if ($('filterMinStar')) $('filterMinStar').value = String(state.filters.minStarRating || 0);
    if ($('filterMaxRadius')) $('filterMaxRadius').value = state.filters.maxRadiusKm === '' ? '' : String(state.filters.maxRadiusKm);
    if ($('filterPriceMode')) $('filterPriceMode').value = state.filters.priceMode || 'total';
    bindEvents();
    setupExtensionMessageListener();
    recomputeAndRender();
    if (IS_OFFLINE_EXPORT) {
      setTimeout(() => {
        if (mapCtx.map) mapCtx.map.invalidateSize();
      }, 150);
      setTimeout(() => {
        if (mapCtx.map) mapCtx.map.invalidateSize();
      }, 450);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
