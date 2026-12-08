/**
 * core.js - 多平台海外酒店比价核心算法库（纯原生 JS，零外部依赖）
 * 同时供主页面、Chrome 插件与导出的 iPhone 单文件离线 HTML 复用
 */
(function (global) {
  'use strict';

  const TARGET_ANCHOR_SCORES = [5.0, 6.5, 7.8, 8.8, 9.6];

  const PLATFORMS = {
    booking: {
      id: 'booking',
      name: 'Booking',
      short: 'Booking',
      color: '#003580',
      bg: '#e8f0fe',
      scale: 10,
      direct10: true, // 本身即 10 分制，默认原样保留不额外换算
      defaultAnchors: [5.0, 6.5, 7.8, 8.8, 9.6],
      propertyType: 'hotel',
    },
    agoda: {
      id: 'agoda',
      name: 'Agoda',
      short: 'Agoda',
      color: '#5392f9',
      bg: '#edf4ff',
      scale: 10,
      direct10: true, // 本身即 10 分制，默认原样保留不额外换算
      defaultAnchors: [5.0, 6.5, 7.8, 8.8, 9.6],
      propertyType: 'hotel',
    },
    klook: {
      id: 'klook',
      name: 'Klook',
      short: 'Klook',
      color: '#ff5b00',
      bg: '#fff1e8',
      scale: 5,
      direct10: false,
      defaultAnchors: [3.7, 4.2, 4.5, 4.75, 4.95],
      propertyType: 'hotel',
    },
    airbnb: {
      id: 'airbnb',
      name: 'Airbnb',
      short: 'Airbnb',
      color: '#ff385c',
      bg: '#ffecef',
      scale: 5,
      direct10: false,
      scale2x: true, // Airbnb 5分制点评直接 × 2 转为 10 分制
      defaultAnchors: [2.5, 3.25, 3.9, 4.4, 4.8],
      propertyType: 'homestay',
    },
    qunar: {
      id: 'qunar',
      name: '去哪儿',
      short: '去哪儿',
      color: '#00bcd4',
      bg: '#e5f9fc',
      scale: 5,
      direct10: false,
      // 线性校准：4.1 -> 8.0，4.6 -> 9.0，5.0 -> 10.0
      defaultAnchors: [2.6, 3.35, 4.0, 4.5, 4.9],
      propertyType: 'hotel',
    },
    tongcheng: {
      id: 'tongcheng',
      name: '同程',
      short: '同程',
      color: '#6b4eff',
      bg: '#f0ecff',
      scale: 5,
      direct10: false,
      // 线性校准：4.1 -> 8.0，4.6 -> 9.0，5.0 -> 10.0
      defaultAnchors: [2.6, 3.35, 4.0, 4.5, 4.9],
      propertyType: 'hotel',
    },
  };

  const PLATFORM_ORDER = ['booking', 'agoda', 'klook', 'airbnb', 'qunar', 'tongcheng'];

  function calcNights(checkIn, checkOut) {
    if (!checkIn || !checkOut) return 1;
    const d1 = new Date(checkIn + 'T00:00:00');
    const d2 = new Date(checkOut + 'T00:00:00');
    const diff = Math.round((d2 - d1) / 86400000);
    return diff > 0 ? diff : 1;
  }

  // 常见海外目的地内置平台城市 ID / URL 映射（作为公开联想接口的兜底，已按实测接口全量校对）
  const OVERSEAS_CITY_MAP = [
    { keys: ['东京', '新宿', '涩谷', '银座', '浅草', '上野', '秋叶原', '池袋', '六本木', '品川', 'tokyo', 'shinjuku', 'shibuya', 'ginza', 'asakusa', 'ueno'], agodaCity: 5085, agodaSlug: 'tokyo-jp', klookCity: 28, lyCity: 110017400, qunarCity: '东京', qunarCityUrl: 'i-tokyo', bookingDestId: -246227, lat: 35.6895, lng: 139.6917 },
    { keys: ['大阪', '难波', '心斋桥', '梅田', '天王寺', 'osaka', 'namba', 'shinsaibashi', 'umeda'], agodaCity: 9590, agodaSlug: 'osaka-jp', klookCity: 29, lyCity: 110017053, qunarCity: '大阪', qunarCityUrl: 'i-osaka', bookingDestId: -240905, lat: 34.6937, lng: 135.5023 },
    { keys: ['京都', '祇园', '河原町', 'kyoto', 'gion'], agodaCity: 1784, agodaSlug: 'kyoto-jp', klookCity: 30, lyCity: 110017279, qunarCity: '京都', qunarCityUrl: 'i-kyoto', bookingDestId: -235402, lat: 35.0116, lng: 135.7681 },
    { keys: ['札幌', '北海道', 'sapporo', 'hokkaido'], agodaCity: 3435, agodaSlug: 'sapporo-jp', klookCity: 133938, lyCity: 110017641, qunarCity: '札幌', qunarCityUrl: 'i-sapporo', bookingDestId: -242395, lat: 43.0618, lng: 141.3545 },
    { keys: ['福冈', '博多', '天神', 'fukuoka', 'hakata'], agodaCity: 16527, agodaSlug: 'fukuoka-jp', klookCity: 109128, lyCity: 110017508, qunarCity: '福冈', qunarCityUrl: 'i-fukuoka', bookingDestId: -227342, lat: 33.5902, lng: 130.4017 },
    { keys: ['冲绳', '那霸', 'okinawa', 'naha'], agodaCity: 17325, agodaSlug: 'okinawa-main-island-jp', klookCity: 33, lyCity: 110017440, qunarCity: '那霸', qunarCityUrl: 'i-naha', bookingDestId: -237803, lat: 26.2124, lng: 127.6809 },
    { keys: ['首尔', '明洞', '弘大', '江南', '东大门', 'seoul', 'myeongdong', 'hongdae', 'gangnam'], agodaCity: 14690, agodaSlug: 'seoul-kr', klookCity: 13, lyCity: 110019490, qunarCity: '首尔', qunarCityUrl: 'i-seoul', bookingDestId: -716583, lat: 37.5636, lng: 126.9826 },
    { keys: ['釜山', '海云台', 'busan'], agodaCity: 17172, agodaSlug: 'busan-kr', klookCity: 37, lyCity: 110019501, qunarCity: '釜山', qunarCityUrl: 'i-busan', bookingDestId: -713900, lat: 35.1796, lng: 129.0756 },
    { keys: ['济州', 'jeju'], agodaCity: 16901, agodaSlug: 'jeju-kr', klookCity: 38, lyCity: 110019496, qunarCity: '济州岛', qunarCityUrl: 'i-jeju', bookingDestId: -708269, lat: 33.4996, lng: 126.5312 },
    { keys: ['曼谷', '暹罗', '素坤逸', 'bangkok', 'siam', 'sukhumvit'], agodaCity: 9395, agodaSlug: 'bangkok-th', klookCity: 4, lyCity: 110018090, qunarCity: '曼谷', qunarCityUrl: 'i-bangkok', bookingDestId: -3414440, lat: 13.7462, lng: 100.5347 },
    { keys: ['清迈', 'chiang mai'], agodaCity: 7401, agodaSlug: 'chiang-mai-th', klookCity: 5, lyCity: 110018075, qunarCity: '清迈', qunarCityUrl: 'i-chiang_mai', bookingDestId: -3406238, lat: 18.7883, lng: 98.9853 },
    { keys: ['普吉', '芭东', 'phuket', 'patong'], agodaCity: 16056, agodaSlug: 'phuket-th', klookCity: 7, lyCity: 110018040, qunarCity: '普吉岛', qunarCityUrl: 'i-phuket', bookingDestId: -3250083, lat: 7.8961, lng: 98.2965 },
    { keys: ['新加坡', '乌节路', '滨海湾', '圣淘沙', 'singapore', 'orchard', 'marina bay'], agodaCity: 4064, agodaSlug: 'singapore-sg', klookCity: 6, lyCity: 110018313, qunarCity: '新加坡', qunarCityUrl: 'i-singapore', bookingDestId: -73635, lat: 1.2897, lng: 103.8501 },
    { keys: ['吉隆坡', '双子塔', '武吉免登', 'kuala lumpur', 'klcc'], agodaCity: 14524, agodaSlug: 'kuala-lumpur-my', klookCity: 14, lyCity: 110018150, qunarCity: '吉隆坡', qunarCityUrl: 'i-kuala_lumpur', bookingDestId: -2403010, lat: 3.1579, lng: 101.7116 },
    { keys: ['槟城', 'penang'], agodaCity: 16087, agodaSlug: 'penang-my', klookCity: 15, lyCity: 110018144, qunarCity: '槟城', qunarCityUrl: 'i-penang', bookingDestId: -2402029, lat: 5.4141, lng: 100.3288 },
    { keys: ['巴厘岛', '库塔', '乌布', '水明漾', 'bali', 'ubud', 'kuta'], agodaCity: 17193, agodaSlug: 'bali-id', klookCity: 8, lyCity: 110018374, qunarCity: '巴厘岛', qunarCityUrl: 'i-bali', lat: -8.65, lng: 115.2167 },
    { keys: ['香港', '尖沙咀', '铜锣湾', '旺角', '中环', 'hong kong', 'tsim sha tsui'], agodaCity: 16808, agodaSlug: 'hong-kong-hk', klookCity: 2, lyCity: 395, qunarCity: '香港', qunarCityUrl: 'xianggang', bookingDestId: -1353149, lat: 22.2988, lng: 114.1722 },
    { keys: ['澳门', '路氹', 'macau', 'macao'], agodaCity: 21397, agodaSlug: 'macau-mo', klookCity: 3, lyCity: 396, qunarCity: '澳门', qunarCityUrl: 'aomen', bookingDestId: -1353298, lat: 22.1987, lng: 113.5439 },
    { keys: ['台北', '西门町', '信义区', 'taipei', 'ximending'], agodaCity: 4951, agodaSlug: 'taipei-tw', klookCity: 19, lyCity: 397, qunarCity: '台北', qunarCityUrl: 'taipei', bookingDestId: -2637882, lat: 25.0478, lng: 121.517 },
    { keys: ['巴黎', '卢浮宫', '埃菲尔', '香榭丽舍', 'paris', 'louvre'], agodaCity: 15470, agodaSlug: 'paris-fr', klookCity: 107, lyCity: 110023728, qunarCity: '巴黎', qunarCityUrl: 'i-paris', bookingDestId: -1456928, lat: 48.8566, lng: 2.3522 },
    { keys: ['伦敦', '大英博物馆', '西敏', 'london', 'soho'], agodaCity: 233, agodaSlug: 'london-gb', klookCity: 106, lyCity: 110023003, qunarCity: '伦敦', qunarCityUrl: 'i-london', bookingDestId: -2601889, lat: 51.5074, lng: -0.1278 },
    { keys: ['罗马', 'rome'], agodaCity: 16594, agodaSlug: 'rome-it', klookCity: 111, lyCity: 110024646, qunarCity: '罗马', qunarCityUrl: 'i-rome', bookingDestId: -126693, lat: 41.9028, lng: 12.4964 },
    { keys: ['米兰', 'milan'], agodaCity: 1363, agodaSlug: 'milan-it', klookCity: 112, lyCity: 110024609, qunarCity: '米兰', qunarCityUrl: 'i-milan', bookingDestId: -121726, lat: 45.4642, lng: 9.19 },
    { keys: ['巴塞罗那', 'barcelona'], agodaCity: 6792, agodaSlug: 'barcelona-es', klookCity: 109, lyCity: 110024468, qunarCity: '巴塞罗那', qunarCityUrl: 'i-barcelona', bookingDestId: -372490, lat: 41.3874, lng: 2.1686 },
    { keys: ['阿姆斯特丹', 'amsterdam'], agodaCity: 13868, agodaSlug: 'amsterdam-nl', klookCity: 108, lyCity: 110024317, qunarCity: '阿姆斯特丹', qunarCityUrl: 'i-amsterdam', bookingDestId: -2140479, lat: 52.3676, lng: 4.9041 },
    { keys: ['苏黎世', 'zurich'], agodaCity: 17118, agodaSlug: 'zurich-ch', klookCity: 122, lyCity: 110024189, qunarCity: '苏黎世', qunarCityUrl: 'i-zurich', bookingDestId: -2554935, lat: 47.3769, lng: 8.5417 },
    { keys: ['纽约', '曼哈顿', '时代广场', 'new york', 'manhattan', 'times square'], agodaCity: 318, agodaSlug: 'new-york-ny-us', klookCity: 92, lyCity: 110019724, qunarCity: '纽约', qunarCityUrl: 'i-new_york', bookingDestId: 20088325, lat: 40.758, lng: -73.9855 },
    { keys: ['洛杉矶', '好莱坞', 'los angeles', 'hollywood'], agodaCity: 12772, agodaSlug: 'los-angeles-ca-us', klookCity: 91, lyCity: 110019697, qunarCity: '洛杉矶', qunarCityUrl: 'i-los_angeles', bookingDestId: 20014181, lat: 34.0522, lng: -118.2437 },
    { keys: ['旧金山', 'san francisco'], agodaCity: 13801, agodaSlug: 'san-francisco-ca-us', klookCity: 90, lyCity: 110019655, qunarCity: '旧金山', qunarCityUrl: 'i-san_francisco', bookingDestId: 20015732, lat: 37.7749, lng: -122.4194 },
    { keys: ['悉尼', '达令港', 'sydney'], agodaCity: 14370, agodaSlug: 'sydney-au', klookCity: 31, lyCity: 110025338, qunarCity: '悉尼', qunarCityUrl: 'i-sydney', bookingDestId: -1603135, lat: -33.8688, lng: 151.2093 },
    { keys: ['墨尔本', 'melbourne'], agodaCity: 10372, agodaSlug: 'melbourne-au', klookCity: 32, lyCity: 110025343, qunarCity: '墨尔本', qunarCityUrl: 'i-melbourne', bookingDestId: -1586844, lat: -37.8136, lng: 144.9631 },
    { keys: ['迪拜', 'dubai'], agodaCity: 2994, agodaSlug: 'dubai-ae', klookCity: 80, lyCity: 110026584, qunarCity: '迪拜', qunarCityUrl: 'i-dubai', bookingDestId: -782831, lat: 25.2048, lng: 55.2708 },
    { keys: ['伊斯坦布尔', 'istanbul'], agodaCity: 14932, agodaSlug: 'istanbul-tr', klookCity: 120, lyCity: 110025795, qunarCity: '伊斯坦布尔', qunarCityUrl: 'i-istanbul', bookingDestId: -755070, lat: 41.0082, lng: 28.9784 },
  ];

  function extractSubKeyword(rawQuery, cityName) {
    const q = String(rawQuery || '').trim();
    if (!q) return '';
    // 去掉括号里的英文补充名，避免国内平台关键词查不到（如 "东京新宿站 (Shinjuku Station)" -> "东京新宿站"）
    const noParen = q.replace(/\s*[\(（][^)）]+[\)）]\s*/g, ' ').trim();
    const cleanQ = noParen || q;
    if (!cityName) return cleanQ;
    const cn = String(cityName).trim();
    if (cleanQ.toLowerCase() === cn.toLowerCase()) return '';
    // 如果查询以城市名开头（例如 "东京新宿站"），去掉前缀城市名得到更精准的地标词（"新宿站"）
    if (cn && cleanQ.startsWith(cn)) {
      const rest = cleanQ.slice(cn.length).replace(/^[\s,，·\-]+/, '').trim();
      if (rest.length >= 2) return rest;
    }
    return cleanQ;
  }

  // 高频海外旅游城市核心地铁站精确坐标库（当 OSM Overpass 国内超时为空时 0ms 兜底，让所有带坐标酒店都能算出最近地铁站距离）
  const BUILTIN_SUBWAY_STATIONS = [
    // 首尔核心地铁站
    { name: '明洞站', lat: 37.56095, lng: 126.98632 },
    { name: '乙支路入口站', lat: 37.56601, lng: 126.98262 },
    { name: '乙支路3街站', lat: 37.56629, lng: 126.99191 },
    { name: '乙支路4街站', lat: 37.56694, lng: 126.99808 },
    { name: '忠武路站', lat: 37.56124, lng: 126.99428 },
    { name: '会贤站(南大门)', lat: 37.55851, lng: 126.97825 },
    { name: '市厅站', lat: 37.56571, lng: 126.97711 },
    { name: '首尔站', lat: 37.55465, lng: 126.97059 },
    { name: '钟阁站', lat: 37.57016, lng: 126.98292 },
    { name: '钟路3街站', lat: 37.57161, lng: 126.99181 },
    { name: '钟路5街站', lat: 37.57093, lng: 127.00185 },
    { name: '光化门站', lat: 37.57103, lng: 126.97667 },
    { name: '安国站', lat: 37.57648, lng: 126.98544 },
    { name: '景福宫站', lat: 37.57576, lng: 126.97353 },
    { name: '东大门站', lat: 37.57142, lng: 127.00975 },
    { name: '东大门历史文化公园站', lat: 37.56514, lng: 127.00790 },
    { name: '东国大入口站', lat: 37.55905, lng: 127.00560 },
    { name: '新堂站', lat: 37.56597, lng: 127.01782 },
    { name: '东庙前站', lat: 37.57263, lng: 127.01643 },
    { name: '惠化站', lat: 37.58234, lng: 127.00184 },
    { name: '普门站', lat: 37.58529, lng: 127.01938 },
    { name: '诚信女大入口站', lat: 37.59262, lng: 127.01640 },
    { name: '圣水站', lat: 37.54458, lng: 127.05597 },
    { name: '建大入口站', lat: 37.54039, lng: 127.06923 },
    { name: '弘大入口站', lat: 37.55719, lng: 126.92446 },
    { name: '新村站', lat: 37.55513, lng: 126.93689 },
    { name: '孔德站', lat: 37.54322, lng: 126.95158 },
    { name: '梨泰院站', lat: 37.53453, lng: 126.99459 },
    { name: '三角地站', lat: 37.53478, lng: 126.97311 },
    { name: '江南站', lat: 37.49795, lng: 127.02762 },
    { name: '蚕室站', lat: 37.51326, lng: 127.10013 },
    // 东京核心地铁站
    { name: '新宿站', lat: 35.68960, lng: 139.70057 },
    { name: '新宿三丁目站', lat: 35.69081, lng: 139.70472 },
    { name: '东新宿站', lat: 35.69766, lng: 139.70769 },
    { name: '西新宿站', lat: 35.69450, lng: 139.69271 },
    { name: '大久保站', lat: 35.70078, lng: 139.69732 },
    { name: '涩谷站', lat: 35.65803, lng: 139.70164 },
    { name: '银座站', lat: 35.67122, lng: 139.76500 },
    { name: '东京站', lat: 35.68124, lng: 139.76712 },
    { name: '日本桥站', lat: 35.68246, lng: 139.77364 },
    { name: '浅草站', lat: 35.71190, lng: 139.79836 },
    { name: '上野站', lat: 35.71417, lng: 139.77741 },
    { name: '秋叶原站', lat: 35.69835, lng: 139.77311 },
    { name: '池袋站', lat: 35.72950, lng: 139.71090 },
    { name: '六本木站', lat: 35.66284, lng: 139.73144 },
    { name: '品川站', lat: 35.62847, lng: 139.73876 },
    // 大阪核心地铁站
    { name: '难波站', lat: 34.66602, lng: 135.50011 },
    { name: '心斋桥站', lat: 34.67511, lng: 135.50036 },
    { name: '梅田站', lat: 34.70249, lng: 135.49595 },
    { name: '日本桥站(大阪)', lat: 34.66679, lng: 135.50636 },
    { name: '天王寺站', lat: 34.64748, lng: 135.51360 },
    // 曼谷 / 新加坡 / 香港核心地铁站
    { name: 'BTS Siam 站', lat: 13.74560, lng: 100.53411 },
    { name: 'BTS Asok 站', lat: 13.73704, lng: 100.56035 },
    { name: 'BTS Nana 站', lat: 13.74056, lng: 100.55537 },
    { name: 'BTS Chit Lom 站', lat: 13.74406, lng: 100.54308 },
    { name: '乌节路 MRT 站', lat: 1.30404, lng: 103.83180 },
    { name: '政府大厦 MRT 站', lat: 1.29318, lng: 103.85202 },
    { name: '武吉士 MRT 站', lat: 1.30046, lng: 103.85609 },
    { name: '尖沙咀港铁站', lat: 22.29754, lng: 114.17221 },
    { name: '铜锣湾港铁站', lat: 22.28024, lng: 114.18506 },
    { name: '旺角港铁站', lat: 22.31930, lng: 114.16939 },
    { name: '中环港铁站', lat: 22.28193, lng: 114.15817 },
  ];

  /**
   * 从多语种（中/英/韩/日）标题、地址、描述中提取地铁步行分钟（按 80m/分换算）、站点名与近地铁线索
   */
  function extractSubwayCluesFromText(text) {
    const s = String(text || '');
    if (!s) return { nearSubwayHint: false, distanceMeters: null, stationName: '', walkMinutes: null };

    let distanceMeters = null;
    let stationName = '';
    let walkMinutes = null;

    // 1) 精确米/公里距站
    const distM =
      s.match(/(?:距离|距)\s*([^\s,，。|｜/]{2,18}?(?:地铁站|港铁站|地铁口|车站|站))\s*(?:仅|约|直线)?\s*(\d+(?:\.\d+)?)\s*(km|公里|m|米)/i) ||
      s.match(/(\d+(?:\.\d+)?)\s*(km|公里|m|米)\s*(?:距离|距|到|from|to)\s*([^\s,，。|｜/]{2,18}?(?:地铁站|港铁站|地铁口|车站|站|Station|Subway|Metro|MRT|BTS))/i);
    if (distM) {
      if (/^\d/.test(distM[1])) {
        const val = Number(distM[1]);
        distanceMeters = /km|公里/i.test(distM[2]) ? Math.round(val * 1000) : Math.round(val);
        stationName = distM[3].trim();
      } else {
        const val = Number(distM[2]);
        distanceMeters = /km|公里/i.test(distM[3]) ? Math.round(val * 1000) : Math.round(val);
        stationName = distM[1].trim();
      }
    }

    // 2) 多语种“步行 X 分钟到地铁/车站”自动按 80m/分钟 换算
    if (distanceMeters == null) {
      const walkPatterns = [
        // 中文：步行 5 分钟到梨泰院站 / 从钟路3街站步行1分钟 / 距离麻浦站3分钟 / 地铁站5分钟
        { re: /(?:从|距离|距)\s*([^\s,，。|｜/]{2,14}?(?:地铁站|地铁口|站))\s*(?:步行|走路|约)?\s*(\d{1,2})\s*分钟?/i, stIdx: 1, minIdx: 2 },
        { re: /(?:步行|走路)\s*(\d{1,2})\s*分钟?(?:可达|到|至|到达|即达)?\s*([^\s,，。|｜/]{2,14}?(?:地铁站|地铁口|站))/i, stIdx: 2, minIdx: 1 },
        { re: /(?:地铁站?|地铁口|轻轨|MRT|BTS|JR)\s*(?:步行|走路|仅|约)?\s*(\d{1,2})\s*分钟?/i, stIdx: 0, minIdx: 1 },
        { re: /(?:步行|走路)\s*(\d{1,2})\s*分钟?[^\n,，。]{0,8}?(?:地铁|轻轨|车站|MRT|BTS)/i, stIdx: 0, minIdx: 1 },
        // 韩语：지하철 6분 / 지하철역 도보 5분 / 역 3분 / 도보 5분 (与 지하철/역/호선 同现)
        { re: /(?:지하철역?|전철역?)\s*(?:도보)?\s*(\d{1,2})\s*분/i, stIdx: 0, minIdx: 1 },
        { re: /([가-힣A-Za-z0-9]{2,10}역)\s*(?:도보|에서)?\s*(\d{1,2})\s*분/i, stIdx: 1, minIdx: 2 },
        // 英语：3 min walk to Myeongdong Station / 5 mins from subway / 4-minute walk to metro
        { re: /(\d{1,2})\s*(?:-|\s)?(?:min|mins|minute|minutes)\s*(?:walk|walking)?\s*(?:to|from)\s*(?:the\s+)?([A-Za-z0-9\- ]{2,24}?(?:Station|Subway|Metro|MRT|BTS|Line))/i, stIdx: 2, minIdx: 1 },
        { re: /(\d{1,2})\s*(?:-|\s)?(?:min|mins|minute|minutes)\s*(?:to|from)?\s*(?:the\s+)?(?:subway|metro|station|MRT|BTS)/i, stIdx: 0, minIdx: 1 },
        // 日语：徒歩3分 / 駅徒歩5分 / 駅から徒歩4分
        { re: /([^\s,，。|｜/]{2,12}?駅)\s*(?:から)?\s*(?:徒歩|歩)\s*(\d{1,2})\s*分/i, stIdx: 1, minIdx: 2 },
        { re: /(?:駅|地下鉄)\s*(?:から)?\s*(?:徒歩|歩)\s*(\d{1,2})\s*分/i, stIdx: 0, minIdx: 1 },
      ];
      for (const wp of walkPatterns) {
        const m = s.match(wp.re);
        if (m) {
          const mins = Number(m[wp.minIdx]);
          if (mins >= 1 && mins <= 20) {
            walkMinutes = mins;
            distanceMeters = mins * 80;
            if (wp.stIdx > 0 && m[wp.stIdx]) stationName = m[wp.stIdx].trim();
            break;
          }
        }
      }
    }

    const nearSubwayHint = Boolean(
      (distanceMeters != null && distanceMeters <= 800) ||
        /近地铁|地铁站|地铁口|地铁直达|地铁附近|港铁站|近轻轨|\d+\s*号线|\d+\s*号出口|metro access|near subway|subway|metro station|\bMRT\b|\bBTS\b|Line\s*\d+|Exit\s*\d+|지하철|역세권|\d+호선|駅近|駅徒歩|地下鉄/i.test(
          s
        )
    );

    return { nearSubwayHint, distanceMeters, stationName, walkMinutes };
  }

  const EXTRA_LANDMARK_COORDS = [
    // 首尔扩展商圈 / 机场
    { keys: ['延南洞', 'yeonnam'], lat: 37.5658, lng: 126.9255, label: '延南洞' },
    { keys: ['合井', 'hapjeong'], lat: 37.5496, lng: 126.9137, label: '合井站' },
    { keys: ['汉南洞', 'hannam'], lat: 37.5349, lng: 127.0024, label: '汉南洞' },
    { keys: ['新沙洞', '林荫道', 'sinsa', 'garosugil'], lat: 37.5198, lng: 127.0227, label: '新沙洞林荫道' },
    { keys: ['狎鸥亭', '清潭洞', 'apgujeong', 'cheongdam'], lat: 37.5262, lng: 127.0398, label: '狎鸥亭/清潭洞' },
    { keys: ['蚕室', '乐天世界', 'jamsil', 'lotte world'], lat: 37.5133, lng: 127.1001, label: '蚕室/乐天世界' },
    { keys: ['汝矣岛', 'yeouido'], lat: 37.5219, lng: 126.9245, label: '汝矣岛' },
    { keys: ['永登浦', 'yeongdeungpo'], lat: 37.5156, lng: 126.9076, label: '永登浦' },
    { keys: ['首尔林', 'seoul forest'], lat: 37.5444, lng: 127.0374, label: '首尔林' },
    { keys: ['仁川机场', 'incheon airport', 'icn'], lat: 37.4602, lng: 126.4407, label: '仁川国际机场' },
    { keys: ['金浦机场', 'gimpo airport', 'gmp'], lat: 37.5583, lng: 126.7906, label: '金浦国际机场' },
    // 釜山 / 济州岛核心商圈
    { keys: ['海云台', 'haeundae'], lat: 35.1587, lng: 129.1604, label: '釜山海云台' },
    { keys: ['广安里', 'gwangalli'], lat: 35.1532, lng: 129.1186, label: '釜山广安里' },
    { keys: ['西面', 'seomyeon'], lat: 35.1578, lng: 129.0598, label: '釜山西面' },
    { keys: ['南浦洞', '札嘎其', 'nampo'], lat: 35.0985, lng: 129.0308, label: '釜山南浦洞' },
    { keys: ['涯月', '涯月邑', 'aewol'], lat: 33.4628, lng: 126.3292, label: '济州涯月邑' },
    { keys: ['西归浦', 'seogwipo'], lat: 33.2541, lng: 126.5601, label: '济州西归浦' },
    { keys: ['中文旅游区', 'jungmun'], lat: 33.2472, lng: 126.4125, label: '济州中文旅游区' },
    { keys: ['咸德', 'hamdeok'], lat: 33.5432, lng: 126.6697, label: '济州咸德海滩' },
    { keys: ['济州市', '宝健路', '莲洞', 'jeju city'], lat: 33.4890, lng: 126.4983, label: '济州市区' },
    // 日本扩展商圈 / 景点
    { keys: ['原宿', '表参道', 'harajuku', 'omotesando'], lat: 35.6698, lng: 139.7068, label: '原宿/表参道' },
    { keys: ['东京迪士尼', '舞滨', 'disney', 'maihama'], lat: 35.6329, lng: 139.8804, label: '东京迪士尼/舞滨' },
    { keys: ['台场', 'odaiba'], lat: 35.6272, lng: 139.7768, label: '东京台场' },
    { keys: ['品川', 'shinagawa'], lat: 35.6285, lng: 139.7388, label: '品川站' },
    { keys: ['环球影城', 'usj', 'universal studios japan'], lat: 34.6654, lng: 135.4323, label: '大阪环球影城(USJ)' },
    { keys: ['天王寺', 'tennoji'], lat: 34.6475, lng: 135.5136, label: '大阪天王寺' },
    { keys: ['京都站', 'kyoto station'], lat: 34.9858, lng: 135.7588, label: '京都站' },
    { keys: ['四条', '河原町', '祇园', 'gion', 'kawaramachi'], lat: 35.0037, lng: 135.7706, label: '京都四条/祇园' },
    { keys: ['岚山', 'arashiyama'], lat: 35.0156, lng: 135.6778, label: '京都岚山' },
    // 东南亚 / 港澳核心商圈
    { keys: ['尖沙咀', 'tsim sha tsui'], lat: 22.2975, lng: 114.1722, label: '香港尖沙咀' },
    { keys: ['铜锣湾', 'causeway bay'], lat: 22.2802, lng: 114.1851, label: '香港铜锣湾' },
    { keys: ['旺角', 'mong kok'], lat: 22.3193, lng: 114.1694, label: '香港旺角' },
    { keys: ['中环', 'central'], lat: 22.2819, lng: 114.1582, label: '香港中环' },
    { keys: ['圣淘沙', 'sentosa'], lat: 1.2494, lng: 103.8303, label: '新加坡圣淘沙' },
    { keys: ['滨海湾', 'marina bay'], lat: 1.2834, lng: 103.8607, label: '新加坡滨海湾' },
    { keys: ['乌节路', 'orchard'], lat: 1.3040, lng: 103.8318, label: '新加坡乌节路' },
    { keys: ['暹罗', 'siam'], lat: 13.7456, lng: 100.5341, label: '曼谷暹罗(Siam)' },
    { keys: ['素坤逸', 'asok', 'sukhumvit'], lat: 13.7370, lng: 100.5604, label: '曼谷素坤逸(Asok)' },
  ];

  /**
   * 0ms 精确地标/商圈/地铁站匹配（优先级高于城市默认中心，防止“首尔 江南/弘大/圣水”被回落到首尔默认点“明洞”）
   */
  function matchExactLandmark(query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return null;

    // 优先匹配最长的具体商圈关键词（避免短词抢先）
    let best = null;
    let bestLen = 0;
    const allLandmarks = [...EXTRA_LANDMARK_COORDS, ...LANDMARK_APPROX_COORDS];
    for (const lm of allLandmarks) {
      for (const k of lm.keys) {
        const kl = k.toLowerCase();
        if (q.includes(kl) && kl.length > bestLen) {
          best = { lat: lm.lat, lng: lm.lng, label: lm.label };
          bestLen = kl.length;
        }
      }
    }
    if (best) return best;

    // 次选匹配内置核心地铁站名（去掉末尾“站”字也能命中）
    for (const st of BUILTIN_SUBWAY_STATIONS) {
      const baseName = st.name.replace(/\(.*?\)|地铁站|港铁站|MRT\s*站|BTS\s*站|站$/gi, '').trim().toLowerCase();
      if (baseName.length >= 2 && q.includes(baseName) && baseName.length > bestLen) {
        best = { lat: st.lat, lng: st.lng, label: st.name };
        bestLen = baseName.length;
      }
    }
    return best;
  }

  // 高频海外商圈/地铁站中心坐标库（用于无精确门牌坐标的民宿/公寓做零延迟模糊落点，并标明“模糊位置”）
  const LANDMARK_APPROX_COORDS = [
    // 首尔
    { keys: ['明洞', 'myeongdong', 'myeong-dong'], label: '明洞', lat: 37.5636, lng: 126.9826 },
    { keys: ['圣水', 'seongsu'], label: '圣水', lat: 37.5446, lng: 127.0560 },
    { keys: ['东大门', 'dongdaemun', 'ddp'], label: '东大门', lat: 37.5663, lng: 127.0092 },
    { keys: ['钟路', 'jongno', 'jongro'], label: '钟路', lat: 37.5704, lng: 126.9922 },
    { keys: ['仁寺洞', 'insadong', 'insa-dong'], label: '仁寺洞', lat: 37.5742, lng: 126.9858 },
    { keys: ['弘大', 'hongdae', 'hongik'], label: '弘大', lat: 37.5563, lng: 126.9236 },
    { keys: ['延南洞', 'yeonnam'], label: '延南洞', lat: 37.5622, lng: 126.9248 },
    { keys: ['新村', 'sinchon'], label: '新村', lat: 37.5551, lng: 126.9368 },
    { keys: ['麻浦', 'mapo', '孔德', 'gongdeok'], label: '麻浦/孔德', lat: 37.5432, lng: 126.9515 },
    { keys: ['江南', 'gangnam'], label: '江南', lat: 37.4979, lng: 127.0276 },
    { keys: ['梨泰院', 'itaewon'], label: '梨泰院', lat: 37.5345, lng: 126.9946 },
    { keys: ['龙山', 'yongsan'], label: '龙山', lat: 37.5299, lng: 126.9648 },
    { keys: ['首尔站', 'seoul station'], label: '首尔站', lat: 37.5547, lng: 126.9707 },
    { keys: ['南大门', 'namdaemun', '会贤', 'hoehyeon'], label: '南大门', lat: 37.5592, lng: 126.9776 },
    { keys: ['光化门', 'gwanghwamun', '景福宫', 'gyeongbokgung'], label: '光化门', lat: 37.5759, lng: 126.9769 },
    { keys: ['乙支路', 'euljiro'], label: '乙支路', lat: 37.5660, lng: 126.9910 },
    { keys: ['忠武路', 'chungmuro'], label: '忠武路', lat: 37.5612, lng: 126.9942 },
    { keys: ['城北', 'seongbuk', '普门', 'bomun'], label: '城北区', lat: 37.5894, lng: 127.0167 },
    { keys: ['建大', 'konkuk'], label: '建大入口', lat: 37.5404, lng: 127.0692 },
    { keys: ['蚕室', 'jamsil', '乐天世界'], label: '蚕室', lat: 37.5133, lng: 127.1001 },
    { keys: ['永登浦', 'yeongdeungpo', '汝矣岛', 'yeouido'], label: '永登浦/汝矣岛', lat: 37.5156, lng: 126.9076 },
    { keys: ['中区', 'jung-gu'], label: '首尔中区', lat: 37.5641, lng: 126.9979 },
    // 东京
    { keys: ['新宿', 'shinjuku'], label: '新宿', lat: 35.6896, lng: 139.7006 },
    { keys: ['涩谷', 'shibuya'], label: '涩谷', lat: 35.6580, lng: 139.7016 },
    { keys: ['银座', 'ginza'], label: '银座', lat: 35.6717, lng: 139.7649 },
    { keys: ['浅草', 'asakusa'], label: '浅草', lat: 35.7148, lng: 139.7967 },
    { keys: ['上野', 'ueno'], label: '上野', lat: 35.7141, lng: 139.7774 },
    { keys: ['秋叶原', 'akihabara'], label: '秋叶原', lat: 35.6984, lng: 139.7731 },
    { keys: ['池袋', 'ikebukuro'], label: '池袋', lat: 35.7295, lng: 139.7109 },
    { keys: ['六本木', 'roppongi'], label: '六本木', lat: 35.6627, lng: 139.7314 },
    { keys: ['品川', 'shinagawa'], label: '品川', lat: 35.6284, lng: 139.7387 },
    { keys: ['东京站', 'tokyo station', '丸之内'], label: '东京站', lat: 35.6812, lng: 139.7671 },
    // 大阪 & 京都
    { keys: ['难波', 'namba', '道顿堀', 'dotonbori'], label: '难波', lat: 34.6660, lng: 135.5001 },
    { keys: ['心斋桥', 'shinsaibashi'], label: '心斋桥', lat: 34.6751, lng: 135.5013 },
    { keys: ['梅田', 'umeda'], label: '梅田', lat: 34.7025, lng: 135.4959 },
    { keys: ['天王寺', 'tennoji'], label: '天王寺', lat: 34.6475, lng: 135.5136 },
    { keys: ['祇园', 'gion', '河原町', 'kawaramachi'], label: '祇园/河原町', lat: 35.0037, lng: 135.7756 },
    // 曼谷 & 新加坡 & 香港
    { keys: ['暹罗', 'siam'], label: '暹罗', lat: 13.7462, lng: 100.5347 },
    { keys: ['素坤逸', 'sukhumvit', 'asok', 'nana'], label: '素坤逸', lat: 13.7380, lng: 100.5608 },
    { keys: ['乌节路', 'orchard'], label: '乌节路', lat: 1.3048, lng: 103.8318 },
    { keys: ['滨海湾', 'marina bay'], label: '滨海湾', lat: 1.2834, lng: 103.8607 },
    { keys: ['尖沙咀', 'tsim sha tsui'], label: '尖沙咀', lat: 22.2988, lng: 114.1722 },
    { keys: ['铜锣湾', 'causeway bay'], label: '铜锣湾', lat: 22.2802, lng: 114.1850 },
    { keys: ['旺角', 'mong kok'], label: '旺角', lat: 22.3193, lng: 114.1694 },
  ];

  // 根据酒店 ID 生成确定性的小幅防重叠经纬度偏移（米），让同一地铁站/商圈附近的模糊点均匀散开不重叠
  function deterministicJitterLatLng(baseLat, baseLng, seedText, maxRadiusMeters) {
    let hash = 2166136261;
    const str = String(seedText || 'hotel');
    for (let i = 0; i < str.length; i++) {
      hash ^= str.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    const angle = ((hash >>> 0) % 360) * (Math.PI / 180);
    const ratio = 0.35 + (((hash >>> 8) % 65) / 100); // 35%~100% of radius
    const r = Math.max(80, Math.min(450, Number(maxRadiusMeters) || 260)) * ratio;
    const dLat = (r * Math.cos(angle)) / 111320;
    const dLng = (r * Math.sin(angle)) / (111320 * Math.cos((baseLat * Math.PI) / 180));
    return {
      latitude: Number((baseLat + dLat).toFixed(6)),
      longitude: Number((baseLng + dLng).toFixed(6)),
    };
  }

  function inferApproxLocation(hotel, stations, refLat, refLng) {
    // 1) 优先用酒店已有地铁站名匹配已加载的 OSM 周边地铁站
    const subName = String(hotel.parsedSubwayName || '').trim();
    if (subName && Array.isArray(stations) && stations.length > 0) {
      const cleanSub = subName.replace(/地铁站|车站|站|station|subway/gi, '').trim().toLowerCase();
      if (cleanSub.length >= 2) {
        const hitSt = stations.find((st) => st && st.name && st.name.toLowerCase().includes(cleanSub));
        if (hitSt && hitSt.lat != null && hitSt.lng != null) {
          const distM = hotel.parsedSubwayDistance != null ? hotel.parsedSubwayDistance : 300;
          const pos = deterministicJitterLatLng(hitSt.lat, hitSt.lng, hotel.name, Math.min(distM, 350));
          return {
            latitude: pos.latitude,
            longitude: pos.longitude,
            approxReason: `距${hitSt.name}约${Math.round(distM)}m`,
          };
        }
      }
    }

    // 2) 用酒店标题 / 英文名 / 地址匹配高频海外商圈坐标库（并校验与当前城市同城 <= 45km）
    const hay = `${hotel.name || ''} ${hotel.englishName || ''} ${hotel.address || ''} ${subName}`.toLowerCase();
    for (const lm of LANDMARK_APPROX_COORDS) {
      if (lm.keys.some((k) => hay.includes(k))) {
        if (refLat != null && refLng != null) {
          const d = haversineMeters(refLat, refLng, lm.lat, lm.lng);
          if (d != null && d > 45000) continue; // 防止不同城市同名误配
        }
        const jitterR = hotel.parsedSubwayDistance != null ? Math.min(hotel.parsedSubwayDistance, 380) : 320;
        const pos = deterministicJitterLatLng(lm.lat, lm.lng, hotel.name, jitterR);
        return {
          latitude: pos.latitude,
          longitude: pos.longitude,
          approxReason: `${lm.label}附近`,
        };
      }
    }

    return null;
  }

  function inferAccommodationType(name, englishName, propertyType, explicitType) {
    if (explicitType && explicitType !== '酒店') return explicitType;
    const s = `${name || ''} ${englishName || ''}`;
    const hasExplicitHotelWord = /酒店|宾馆|饭店|\bhotel\b|\bhotels\b|\binn\b|호텔/i.test(s);
    if (propertyType === 'homestay') {
      if (/整套|entire\s+(?:home|apt|apartment|condo|place|loft|villa)/i.test(s)) return '整套民宿';
      if (/产权公寓|公寓|apartment|condo|loft/i.test(s)) return '公寓民宿';
      if (/独立房间|房间|客房|private\s+room/i.test(s)) return '独立房间';
      return '民宿';
    }
    if (/韩屋|hanok/i.test(s)) return '韩屋';
    if (/度假村|resort/i.test(s)) return '度假村';
    if (/别墅|villa/i.test(s)) return '别墅';
    if (/entire\s+home|整套|套房公寓|服务式公寓|serviced\s+apartment|公寓|apartment|residence|아파트/i.test(s)) return '公寓';
    if (/青旅|青年旅|旅舍|旅馆|客栈|hostel|poshtel|guesthouse|guest\s+house|b&b|capsule|胶囊/i.test(s)) return '旅舍';
    if (
      /民宿|民居|homestay/i.test(s) ||
      (!hasExplicitHotelWord && /\b(?:house|home|stay|loft|nest|studio|cottage|cabin|room)\b|客房|하우스|스테이/i.test(s))
    ) {
      return '民宿';
    }
    return explicitType || '酒店';
  }

  function matchOverseasCity(query) {
    const low = String(query || '').toLowerCase().trim();
    if (!low) return null;
    for (const entry of OVERSEAS_CITY_MAP) {
      for (const k of entry.keys) {
        if (low.includes(k)) return entry;
      }
    }
    return null;
  }

  function normalizeChildAges(childrenCount, rawAges) {
    const count = Math.max(0, Math.min(6, Math.floor(Number(childrenCount) || 0)));
    const arr = Array.isArray(rawAges) ? rawAges : [];
    const out = [];
    for (let i = 0; i < count; i++) {
      const n = Number(arr[i]);
      out.push(!isNaN(n) && n >= 0 && n <= 17 ? Math.floor(n) : 6);
    }
    return out;
  }

  function buildPlatformUrl(platform, params, resolved) {
    const rawQ = (params.query || '').trim();
    const q = encodeURIComponent(rawQ);
    const checkIn = params.checkIn || '';
    const checkOut = params.checkOut || '';
    const nights = calcNights(checkIn, checkOut);
    const adults = Math.max(1, Number(params.adults) || 2);
    const childAges = normalizeChildAges(params.children, params.childAges);
    const children = childAges.length;
    const rooms = Math.max(1, Number(params.rooms) || 1);
    const cityHit = matchOverseasCity(rawQ);
    const r = resolved || {};

    switch (platform) {
      case 'booking': {
        const ageParams = childAges.map((a) => `&age=${a}`).join('');
        // 锁定已知热门城市的 Booking dest_id，避免模糊搜索跑偏到其他国家；同时附加官方 8 分+ 筛选提升高分采集效率
        const destParam =
          cityHit && cityHit.bookingDestId != null
            ? `&dest_id=${cityHit.bookingDestId}&dest_type=city`
            : '';
        return (
          `https://www.booking.com/searchresults.zh-cn.html?ss=${q}${destParam}` +
          `&checkin=${checkIn}&checkout=${checkOut}` +
          `&group_adults=${adults}&group_children=${children}${ageParams}&no_rooms=${rooms}&selected_currency=CNY&nflt=review_score%3D80`
        );
      }
      case 'agoda': {
        const agodaCityId = r.agodaCityId || (cityHit && cityHit.agodaCity);
        const areaParam = r.agodaAreaId ? `&area=${r.agodaAreaId}` : '';
        const poiParam = r.agodaPoiId ? `&poi=${r.agodaPoiId}` : '';
        const childParam =
          children > 0 ? `&children=${children}&childages=${childAges.join(',')}` : '&children=0';
        if (agodaCityId) {
          return (
            `https://www.agoda.com/zh-cn/search?city=${agodaCityId}${areaParam}${poiParam}` +
            `&checkIn=${checkIn}&los=${nights}&rooms=${rooms}&adults=${adults}${childParam}&currencyCode=CNY&priceView=2&textToSearch=${q}`
          );
        }
        return `https://www.agoda.com/zh-cn/?checkIn=${checkIn}&los=${nights}&rooms=${rooms}&adults=${adults}${childParam}&currencyCode=CNY&priceView=2`;
      }
      case 'klook': {
        // Klook 改用国内免风控入口 www.klook.cn/zh-CN/hotels/searchresult/
        const klookCityId = r.klookCityId || (cityHit && cityHit.klookCity);
        const klookTitle = r.klookCityName || (cityHit && cityHit.qunarCity) || rawQ;
        if (klookCityId) {
          const kp = new URLSearchParams();
          kp.set('room_num', String(rooms));
          kp.set('adult_num', String(adults));
          kp.set('child_num', String(children));
          kp.set('age', childAges.join(','));
          kp.set('stype', 'city');
          kp.set('svalue', String(klookCityId));
          kp.set('override', klookTitle);
          kp.set('title', klookTitle);
          kp.set('city_id', String(klookCityId));
          if (r.lat != null && r.lng != null) {
            kp.set('latlng', `${r.lat},${r.lng}`);
          } else if (params.targetLat != null && params.targetLng != null) {
            kp.set('latlng', `${params.targetLat},${params.targetLng}`);
          }
          if (checkIn) kp.set('check_in', checkIn);
          if (checkOut) kp.set('check_out', checkOut);
          kp.set('sort_selected', '');
          kp.set('currency', 'CNY');
          return `https://www.klook.cn/zh-CN/hotels/searchresult/?${kp.toString()}`;
        }
        return `https://www.klook.cn/zh-CN/hotels/`;
      }
      case 'airbnb': {
        // Airbnb 计费口径：0-1岁算婴幼儿(infants)，2-12岁算儿童(children)，13-17岁按成人计
        const infants = childAges.filter((a) => a <= 1).length;
        const airbnbChildren = childAges.filter((a) => a >= 2 && a <= 12).length;
        const teenAdults = childAges.filter((a) => a >= 13).length;
        const childPart =
          (airbnbChildren > 0 ? `&children=${airbnbChildren}` : '') +
          (infants > 0 ? `&infants=${infants}` : '');
        return (
          `https://www.airbnb.com/s/${q}/homes?query=${q}&checkin=${checkIn}&checkout=${checkOut}` +
          `&adults=${adults + teenAdults}${childPart}&currency=CNY&price_filter_input_type=2`
        );
      }
      case 'qunar': {
        // 去哪儿国际酒店链接（主数据通过微信小程序抓包同步）
        const cityNameRaw = r.qunarCity || (cityHit && cityHit.qunarCity) || rawQ;
        const cityUrl = r.qunarCityUrl || (cityHit && cityHit.qunarCityUrl) || '';
        const subKw = r.qunarKeyword !== undefined ? r.qunarKeyword : extractSubKeyword(rawQ, cityNameRaw);
        const qp = new URLSearchParams();
        if (cityNameRaw) qp.set('city', cityNameRaw);
        if (cityUrl) qp.set('cityUrl', cityUrl);
        if (checkIn) qp.set('checkInDate', checkIn);
        if (checkOut) qp.set('checkOutDate', checkOut);
        qp.set('adultNum', String(adults));
        if (children > 0) {
          qp.set('childNum', String(children));
          qp.set('childAges', childAges.join(','));
        }
        if (subKw) qp.set('keywords', subKw);
        return `https://touch.qunar.com/intl/web/hotel-list?${qp.toString()}`;
      }
      case 'tongcheng': {
        const lyCityId = r.lyCityId || (cityHit && cityHit.lyCity);
        const lyCityName = r.lyCityName || (cityHit && cityHit.qunarCity) || '';
        const subKw = r.lyKeyword !== undefined ? r.lyKeyword : extractSubKeyword(rawQ, lyCityName);
        if (lyCityId) {
          const lp = new URLSearchParams();
          lp.set('city', String(lyCityId));
          if (checkIn) lp.set('inDate', checkIn);
          if (checkOut) lp.set('outDate', checkOut);
          lp.set('adultsNumber', String(adults));
          if (children > 0) {
            lp.set('childrenNumber', String(children));
            lp.set('childrenAges', childAges.join(','));
          }
          lp.set('roomNum', String(rooms));
          lp.set('intl', '1');
          if (subKw) lp.set('keywords', subKw);
          return `https://www.ly.com/hotel/hotellist?${lp.toString()}`;
        }
        return `https://www.ly.com/international`;
      }
      default:
        return '#';
    }
  }

  /**
   * 单平台评分统一为 10 分制：
   * - 本身为 10 分制的平台（Booking / Agoda）：未自定义锚点时直接保留原始 10 分制分数
   * - 5 分制平台（去哪儿 / 同程 / Klook / Airbnb）：按平台锚点分段线性映射为 0-10 分
   *   去哪儿 & 同程默认：4.1 = 8.0，4.6 = 9.0，5.0 = 10.0
   */
  function normalizeSingleRating(rawRating, reviewCount, platform, customAnchors) {
    if (rawRating === null || rawRating === undefined || isNaN(Number(rawRating))) {
      return null;
    }
    const meta = PLATFORMS[platform] || PLATFORMS.booking;
    const raw = Number(rawRating);
    if (raw <= 0) return null;

    // 防止某些平台返回了错误量纲（例如 5 分制平台返回 >5.2）
    let adjustedRaw = raw;
    if (meta.scale === 5 && adjustedRaw > 5.2 && adjustedRaw <= 10) {
      adjustedRaw = adjustedRaw / 2;
    }

    const hasCustom =
      customAnchors && Array.isArray(customAnchors[platform]) && customAnchors[platform].length === 5;

    let calibrated;
    if (meta.direct10 && !hasCustom) {
      // Booking / Agoda 等原生 10 分制平台直接保留原分
      calibrated = Math.max(0, Math.min(10, adjustedRaw));
    } else if (meta.scale2x && !hasCustom) {
      // Airbnb 5 分制直接 × 2 转为 10 分制
      calibrated = Math.max(0, Math.min(10, adjustedRaw * 2));
    } else {
      const anchors = (hasCustom ? customAnchors[platform] : meta.defaultAnchors).map(Number);
      const targets = TARGET_ANCHOR_SCORES;
      calibrated = 7.5;

      if (adjustedRaw <= anchors[0]) {
        // [0, anchors[0]] -> [0, 5.0]
        calibrated = anchors[0] > 0 ? (adjustedRaw / anchors[0]) * targets[0] : 0;
      } else if (adjustedRaw >= anchors[4]) {
        // [anchors[4], scale] -> [9.6, 10.0]
        const span = Math.max(0.01, meta.scale - anchors[4]);
        const ratio = Math.min(1, (adjustedRaw - anchors[4]) / span);
        calibrated = targets[4] + ratio * (10.0 - targets[4]);
      } else {
        for (let i = 0; i < 4; i++) {
          if (adjustedRaw >= anchors[i] && adjustedRaw <= anchors[i + 1]) {
            const span = Math.max(0.0001, anchors[i + 1] - anchors[i]);
            const t = (adjustedRaw - anchors[i]) / span;
            calibrated = targets[i] + t * (targets[i + 1] - targets[i]);
            break;
          }
        }
      }
      calibrated = Math.max(0, Math.min(10, calibrated));
    }

    const finalScore = Number(calibrated.toFixed(1));
    return {
      raw: adjustedRaw,
      scale: meta.scale,
      calibrated: finalScore,
      smoothed: finalScore,
    };
  }

  /**
   * 跨平台综合评分融合（10 分制；多平台时按对数评论数加权平均，单平台直接保留换算分）
   */
  function computeUnifiedRating(offers, customAnchors) {
    let weightedSum = 0;
    let totalWeight = 0;

    for (const offer of offers) {
      const res = normalizeSingleRating(offer.rawRating, offer.reviewCount, offer.platform, customAnchors);
      if (res) {
        offer.normalizedRating = res.smoothed;
        offer.calibratedRating = res.calibrated;
        const w = Math.log1p(Math.max(1, Number(offer.reviewCount) || 1));
        weightedSum += w * res.smoothed;
        totalWeight += w;
      } else {
        offer.normalizedRating = null;
        offer.calibratedRating = null;
      }
    }

    if (totalWeight <= 0) return null;
    return Number((weightedSum / totalWeight).toFixed(1));
  }

  /**
   * Haversine 球面距离（米）
   */
  function haversineMeters(lat1, lng1, lat2, lng2) {
    if (
      lat1 == null ||
      lng1 == null ||
      lat2 == null ||
      lng2 == null ||
      isNaN(lat1) ||
      isNaN(lng1) ||
      isNaN(lat2) ||
      isNaN(lng2)
    ) {
      return null;
    }
    const R = 6371000;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return Math.round(R * c);
  }

  function findNearestSubway(lat, lng, stations) {
    if (lat == null || lng == null || !Array.isArray(stations) || stations.length === 0) {
      return null;
    }
    let best = null;
    for (const st of stations) {
      const d = haversineMeters(lat, lng, st.lat, st.lng);
      if (d !== null && (best === null || d < best.distanceMeters)) {
        best = {
          stationName: st.name || '地铁站',
          distanceMeters: d,
        };
      }
    }
    return best;
  }

  /**
   * 酒店名称标准化（用于跨平台同名酒店去重聚合）
   */
  function normalizeHotelName(name) {
    if (!name) return '';
    return String(name)
      .toLowerCase()
      .normalize('NFKC')
      .replace(/[\(\)\[\]【】（）\-_,.'"`&/\\|·•]/g, ' ')
      .replace(
        /\b(hotel|hotels|inn|resort|resorts|suites|suite|apartment|apartments|residence|boutique|by|the|and|at|in|near|station)\b/g,
        ' '
      )
      .replace(/(大酒店|国际酒店|精品酒店|商务酒店|度假酒店|酒店|宾馆|饭店|旅馆|公寓|旗舰店|分店|店)/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function getBigrams(str) {
    const clean = str.replace(/\s+/g, '');
    const set = new Set();
    if (clean.length < 2) {
      if (clean.length === 1) set.add(clean);
      return set;
    }
    for (let i = 0; i < clean.length - 1; i++) {
      set.add(clean.slice(i, i + 2));
    }
    return set;
  }

  function computeHotelStableKey(name, englishName) {
    const n1 = normalizeHotelName(name || '');
    const n2 = normalizeHotelName(englishName || '');
    // 优先使用不含中文的英文标准化名（跨平台 Booking/Agoda/Airbnb/去哪儿最容易统一），次选中文标准化名
    const base =
      n2 && n2.length >= 4
        ? n2
        : n1 && n1.length >= 2
        ? n1
        : (String(name || englishName || 'hotel')
            .toLowerCase()
            .replace(/[\s\-_.,·•()（）\[\]]+/g, '')
            .slice(0, 48) || 'hotel');
    return 'hk_' + base.slice(0, 56);
  }

  function nameSimilarity(a, b) {
    const na = normalizeHotelName(a);
    const nb = normalizeHotelName(b);
    if (!na || !nb) return 0;
    if (na === nb) return 1.0;

    const compactA = na.replace(/\s+/g, '');
    const compactB = nb.replace(/\s+/g, '');
    if (compactA.length >= 4 && compactB.length >= 4) {
      if (compactA.includes(compactB) || compactB.includes(compactA)) {
        const minLen = Math.min(compactA.length, compactB.length);
        const maxLen = Math.max(compactA.length, compactB.length);
        return Math.max(0.78, minLen / maxLen);
      }
    }

    const bgA = getBigrams(na);
    const bgB = getBigrams(nb);
    if (bgA.size === 0 || bgB.size === 0) return 0;

    let inter = 0;
    for (const g of bgA) {
      if (bgB.has(g)) inter++;
    }
    const dice = (2 * inter) / (bgA.size + bgB.size);

    const tokA = new Set(na.split(' ').filter(Boolean));
    const tokB = new Set(nb.split(' ').filter(Boolean));
    let tokInter = 0;
    for (const t of tokA) {
      if (tokB.has(t)) tokInter++;
    }
    const jaccard = tokInter / (tokA.size + tokB.size - tokInter || 1);

    return Math.max(dice, jaccard);
  }

  function bestNameSimilarity(o1, o2) {
    const names1 = [o1.name, o1.englishName].filter(Boolean);
    const names2 = [o2.name, o2.englishName].filter(Boolean);
    let maxSim = 0;
    for (const a of names1) {
      for (const b of names2) {
        const s = nameSimilarity(a, b);
        if (s > maxSim) maxSim = s;
      }
    }
    return maxSim;
  }

  /**
   * 汇率折算为 CNY
   */
  function convertToCNY(amount, currency, fxRates) {
    if (amount == null || isNaN(Number(amount))) return null;
    const val = Number(amount);
    const cur = (currency || 'CNY').toUpperCase();
    if (cur === 'CNY' || cur === 'RMB' || cur === 'CN¥') return Math.round(val);
    // fxRates 格式：1 CNY = rates[CUR]（或内置兜底汇率）
    const fallbackRatesFromCNY = {
      CNY: 1,
      USD: 0.138,
      JPY: 21.2,
      EUR: 0.128,
      GBP: 0.109,
      HKD: 1.08,
      TWD: 4.45,
      KRW: 192,
      THB: 4.75,
      SGD: 0.185,
      AUD: 0.212,
      CAD: 0.192,
      MYR: 0.61,
      VND: 3500,
    };
    const rate = (fxRates && fxRates[cur]) || fallbackRatesFromCNY[cur];
    if (!rate || rate <= 0) return Math.round(val);
    return Math.round(val / rate);
  }

  /**
   * 从混合酒店名中拆分中文主标题与英文副标题
   * 支持：明洞乐天酒店 (Lotte Hotel Seoul) / Lotte Hotel Seoul (明洞乐天酒店) / 新宿格拉斯丽酒店 - Hotel Gracery Shinjuku
   */
  function splitBilingualHotelName(rawName, rawEnName) {
    let name = String(rawName || '').trim();
    let en = String(rawEnName || '').trim();
    const hasZh = (s) => /[\u4e00-\u9fa5]/.test(s);
    const isLatinHeavy = (s) => {
      const latin = (s.match(/[A-Za-z]/g) || []).length;
      return latin >= 3 && !hasZh(s);
    };

    if (!en && name) {
      // 模式 1：中文名 (English Name) 或 中文名（English Name）
      const m1 = name.match(/^(.+?)\s*[\(（]([A-Za-z0-9\s&'.,\-\/]{4,})[\)）]\s*$/);
      if (m1 && hasZh(m1[1]) && isLatinHeavy(m1[2])) {
        name = m1[1].trim();
        en = m1[2].trim();
      } else {
        // 模式 2：English Name (中文名)
        const m2 = name.match(/^([A-Za-z0-9\s&'.,\-\/]{4,})\s*[\(（](.+?)[\)）]\s*$/);
        if (m2 && isLatinHeavy(m2[1]) && hasZh(m2[2])) {
          name = m2[2].trim();
          en = m2[1].trim();
        } else {
          // 模式 3：中文名 - English Name 或 中文名 / English Name
          const m3 = name.match(/^(.+?)\s+[\-\/|·]\s+([A-Za-z0-9\s&'.,\-]{4,})$/);
          if (m3 && hasZh(m3[1]) && isLatinHeavy(m3[2])) {
            name = m3[1].trim();
            en = m3[2].trim();
          }
        }
      }
    }

    // 若原 name 是纯英文、rawEnName 反而是中文，自动互换保证主标题中文、副标题英文
    if (!hasZh(name) && hasZh(en)) {
      const tmp = name;
      name = en;
      en = tmp;
    }

    if (en && en.toLowerCase() === name.toLowerCase()) {
      en = '';
    }
    return { name, englishName: en };
  }

  function extractCountryCodeFromOffer(offer) {
    const link = String((offer && offer.deepLink) || '');
    // Booking: /hotel/vn/..., /hotel/kr/...
    const bk = link.match(/booking\.com\/hotel\/([a-z]{2})\//i);
    if (bk) return bk[1].toLowerCase();
    // Agoda: -kr.html / -vn.html 或 /zh-cn/.../hotel/seoul-kr.html
    const ag = link.match(/agoda\.com\/.*-([a-z]{2})\.html/i);
    if (ag) return ag[1].toLowerCase();
    // 明确他国地名关键词兜底
    const hay = `${(offer && offer.name) || ''} ${(offer && offer.englishName) || ''} ${(offer && offer.address) || ''}`;
    if (/\b(Vietnam|Ho Chi Minh|Hanoi|Da Nang)\b|越南|胡志明|河内/i.test(hay)) return 'vn';
    if (/\b(South Korea|Seoul|Busan|Jeju)\b|韩国|首尔|釜山|济州/i.test(hay)) return 'kr';
    if (/\b(Japan|Tokyo|Osaka|Kyoto|Sapporo|Fukuoka|Okinawa)\b|日本|东京|大阪|京都/i.test(hay)) return 'jp';
    if (/\b(Thailand|Bangkok|Phuket|Chiang Mai)\b|泰国|曼谷|普吉|清迈/i.test(hay)) return 'th';
    if (/\b(Singapore)\b|新加坡/i.test(hay)) return 'sg';
    if (/\b(Malaysia|Kuala Lumpur|Penang)\b|马来西亚|吉隆坡/i.test(hay)) return 'my';
    if (/\b(Indonesia|Bali)\b|印尼|巴厘岛/i.test(hay)) return 'id';
    return '';
  }

  /**
   * 将多平台原始报价聚合为去重后的酒店列表，并计算 10 分制综合评分、目标距离与最近地铁站
   */
  function aggregateHotels(rawOffers, options) {
    const opts = options || {};
    const nights = Math.max(1, Number(opts.nights) || 1);
    const targetLat = opts.targetLat != null ? Number(opts.targetLat) : null;
    const targetLng = opts.targetLng != null ? Number(opts.targetLng) : null;
    const stations = opts.stations || [];
    const customAnchors = opts.customAnchors || null;
    const fxRates = opts.fxRates || null;
    const manualMergeMap = opts.manualMergeMap || {}; // offerId -> groupId

    // 由搜索词推断目标国家码（如“首尔 明洞” -> seoul-kr -> kr），过滤串入的其他国家酒店（如越南胡志明市）
    const queryCityHit = opts.query ? matchOverseasCity(opts.query) : null;
    const expectedCountry =
      queryCityHit && queryCityHit.agodaSlug
        ? (queryCityHit.agodaSlug.match(/-([a-z]{2})$/i) || [])[1] || ''
        : '';

    const clusters = [];
    const usedClusterIds = new Set();

    for (let idx = 0; idx < rawOffers.length; idx++) {
      const src = rawOffers[idx];
      if (!src || !src.name || !PLATFORMS[src.platform]) continue;

      if (expectedCountry) {
        const offerCC = extractCountryCodeFromOffer(src);
        if (offerCC && offerCC !== expectedCountry) {
          continue;
        }
      }

      const offer = Object.assign({}, src);
      const bi = splitBilingualHotelName(offer.name, offer.englishName);
      offer.name = bi.name || offer.name;
      offer.englishName = bi.englishName || '';
      offer.id = offer.id || `${offer.platform}_${idx}_${normalizeHotelName(offer.name).slice(0, 16)}`;
      offer.propertyType = offer.propertyType || PLATFORMS[offer.platform].propertyType;

      // 统一含税价格（CNY）
      if (offer.totalPriceCNY == null && offer.totalPrice != null) {
        offer.totalPriceCNY = convertToCNY(offer.totalPrice, offer.currency, fxRates);
      }
      if (offer.nightlyPriceCNY == null && offer.nightlyPrice != null) {
        offer.nightlyPriceCNY = convertToCNY(offer.nightlyPrice, offer.currency, fxRates);
      }
      // 去哪儿小程序旧缓存/未带晚数数据自愈：realTotalPrice 存为 totalPrice == nightlyPrice（实为多晚总价），自动换算每晚均价
      if (
        offer.platform === 'qunar' &&
        nights > 1 &&
        offer.totalPriceCNY != null &&
        offer.nightlyPriceCNY != null &&
        Math.abs(offer.totalPriceCNY - offer.nightlyPriceCNY) <= 2
      ) {
        offer.nightlyPriceCNY = Math.round(offer.totalPriceCNY / nights);
        offer.taxIncludedType = 'exact';
      }
      if (offer.totalPriceCNY == null && offer.nightlyPriceCNY != null) {
        offer.totalPriceCNY = Math.round(offer.nightlyPriceCNY * nights);
      }
      if (offer.nightlyPriceCNY == null && offer.totalPriceCNY != null) {
        offer.nightlyPriceCNY = Math.round(offer.totalPriceCNY / nights);
      }
      offer.taxIncludedType = offer.taxIncludedType || 'unknown';
      offer.reviewCount = Math.max(0, Number(offer.reviewCount) || 0);
      offer.freeCancellation = Boolean(offer.freeCancellation);
      offer.cancellationPolicy =
        offer.cancellationPolicy === 'free' || offer.freeCancellation
          ? 'free'
          : offer.cancellationPolicy === 'non_refundable'
          ? 'non_refundable'
          : 'unknown';
      offer.freeParking = Boolean(offer.freeParking);

      // 寻找可合并的酒店组
      let matchedCluster = null;
      const forcedGroup = manualMergeMap[offer.id];

      if (forcedGroup) {
        matchedCluster = clusters.find((c) => c.manualGroup === forcedGroup);
      }

      if (!matchedCluster) {
        for (const cluster of clusters) {
          // 同一平台一般不合并（除非手动合并）
          if (cluster.offers.some((o) => o.platform === offer.platform)) continue;

          // Airbnb 民宿通常不与传统酒店合并，除非坐标极近且名字高度一致
          const isHomestayMix =
            (cluster.propertyType === 'homestay') !== (offer.propertyType === 'homestay');

          const dist = haversineMeters(cluster.latitude, cluster.longitude, offer.latitude, offer.longitude);
          const sim = bestNameSimilarity(cluster, offer);

          if (isHomestayMix) {
            if (dist !== null && dist <= 40 && sim >= 0.88) {
              matchedCluster = cluster;
              break;
            }
            continue;
          }

          if (dist !== null && dist <= 220 && sim >= 0.52) {
            matchedCluster = cluster;
            break;
          }
          if (dist === null && sim >= 0.8) {
            matchedCluster = cluster;
            break;
          }
        }
      }

      if (matchedCluster) {
        matchedCluster.offers.push(offer);
        // 补充缺失的中文名/英文名/经纬度
        if (/[\u4e00-\u9fa5]/.test(offer.name) && !/[\u4e00-\u9fa5]/.test(matchedCluster.name)) {
          matchedCluster.englishName = matchedCluster.englishName || matchedCluster.name;
          matchedCluster.name = offer.name;
        }
        if (!matchedCluster.englishName && offer.englishName) {
          matchedCluster.englishName = offer.englishName;
        } else if (!matchedCluster.englishName && !/[\u4e00-\u9fa5]/.test(offer.name)) {
          matchedCluster.englishName = offer.name;
        }
        if (matchedCluster.latitude == null && offer.latitude != null) {
          matchedCluster.latitude = offer.latitude;
          matchedCluster.longitude = offer.longitude;
        }
        if (!matchedCluster.address && offer.address) {
          matchedCluster.address = offer.address;
        }
        if (offer.freeParking) matchedCluster.freeParking = true;
        if (offer.nearSubwayHint && !matchedCluster.nearSubwayHint) {
          matchedCluster.nearSubwayHint = offer.nearSubwayHint;
        }
        if (offer.subwayDistanceMeters != null) {
          if (
            matchedCluster.parsedSubwayDistance == null ||
            offer.subwayDistanceMeters < matchedCluster.parsedSubwayDistance
          ) {
            matchedCluster.parsedSubwayDistance = offer.subwayDistanceMeters;
            matchedCluster.parsedSubwayName = offer.subwayStationName || matchedCluster.parsedSubwayName;
          }
        }
        if (offer.distanceToTargetMeters != null) {
          if (
            matchedCluster.parsedTargetDistance == null ||
            offer.distanceToTargetMeters < matchedCluster.parsedTargetDistance
          ) {
            matchedCluster.parsedTargetDistance = offer.distanceToTargetMeters;
          }
        }
      } else {
        const hasChinese = /[\u4e00-\u9fa5]/.test(offer.name);
        const enName = offer.englishName || (!hasChinese ? offer.name : '');
        const stableKey = computeHotelStableKey(offer.name, enName);
        let cid = stableKey;
        let dupIdx = 2;
        while (usedClusterIds.has(cid)) {
          cid = `${stableKey}__${dupIdx++}`;
        }
        usedClusterIds.add(cid);
        clusters.push({
          id: cid,
          stableKey,
          manualGroup: forcedGroup || null,
          name: offer.name,
          englishName: enName,
          propertyType: offer.propertyType,
          latitude: offer.latitude != null ? Number(offer.latitude) : null,
          longitude: offer.longitude != null ? Number(offer.longitude) : null,
          isApproximateLocation: Boolean(offer.isApproximateLocation),
          approxLocationReason: offer.approxLocationReason || '',
          address: offer.address || '',
          freeParking: offer.freeParking,
          nearSubwayHint: Boolean(offer.nearSubwayHint),
          parsedSubwayDistance: offer.subwayDistanceMeters != null ? Number(offer.subwayDistanceMeters) : null,
          parsedSubwayName: offer.subwayStationName || '',
          parsedTargetDistance:
            offer.distanceToTargetMeters != null ? Number(offer.distanceToTargetMeters) : null,
          offers: [offer],
        });
      }
    }

    // 计算有效经纬度酒店群的中位数中心，防止过期旧锚点（如东京残留坐标算首尔酒店产生 1155km）或异常单点污染距离
    const validLats = clusters
      .filter((c) => c.latitude != null && c.longitude != null && !isNaN(c.latitude) && !isNaN(c.longitude))
      .map((c) => c.latitude)
      .sort((a, b) => a - b);
    const validLngs = clusters
      .filter((c) => c.latitude != null && c.longitude != null && !isNaN(c.latitude) && !isNaN(c.longitude))
      .map((c) => c.longitude)
      .sort((a, b) => a - b);
    const medLat = validLats.length >= 2 ? validLats[Math.floor(validLats.length / 2)] : null;
    const medLng = validLngs.length >= 2 ? validLngs[Math.floor(validLngs.length / 2)] : null;

    let effTargetLat = targetLat;
    let effTargetLng = targetLng;
    if (effTargetLat != null && effTargetLng != null && medLat != null && medLng != null) {
      const anchorDrift = haversineMeters(effTargetLat, effTargetLng, medLat, medLng);
      if (anchorDrift != null && anchorDrift > 80000) {
        // 锚点离酒店群中位数超过 80km（明显为跨城旧锚点残留），改以酒店群中位数为有效参考中心
        effTargetLat = null;
        effTargetLng = null;
      }
    }
    const refLat = effTargetLat != null ? effTargetLat : medLat;
    const refLng = effTargetLng != null ? effTargetLng : medLng;

    // 合并外部 OSM 地铁站与内置核心地铁站（确保 Overpass 超时时所有有坐标酒店依然 0ms 精确算出最近地铁站）
    const combinedStations = Array.isArray(stations) ? [...stations] : [];
    const stationSeen = new Set(
      combinedStations.map((st) => `${st.name}_${Number(st.lat).toFixed(3)}_${Number(st.lng).toFixed(3)}`)
    );
    for (const bs of BUILTIN_SUBWAY_STATIONS) {
      if (refLat != null && refLng != null) {
        const d = haversineMeters(refLat, refLng, bs.lat, bs.lng);
        if (d != null && d > 25000) continue; // 只纳入当前目标城市 25km 内的核心地铁站
      }
      const key = `${bs.name}_${bs.lat.toFixed(3)}_${bs.lng.toFixed(3)}`;
      if (!stationSeen.has(key)) {
        stationSeen.add(key);
        combinedStations.push(bs);
      }
    }

    // 汇总每个聚合酒店的指标，并整条剔除跨城坐标（离有效城市中心 > 80km）的错配酒店
    return clusters
      .filter((hotel) => {
        if (refLat != null && refLng != null && hotel.latitude != null && hotel.longitude != null) {
          const selfDrift = haversineMeters(refLat, refLng, hotel.latitude, hotel.longitude);
          if (selfDrift != null && selfDrift > 80000) return false;
        }
        return true;
      })
      .map((hotel) => {
      // 按含税总价从低到高排序报价
      hotel.offers.sort((a, b) => {
        const pa = a.totalPriceCNY != null ? a.totalPriceCNY : Infinity;
        const pb = b.totalPriceCNY != null ? b.totalPriceCNY : Infinity;
        return pa - pb;
      });

      // 归一化评分
      hotel.unifiedRating = computeUnifiedRating(hotel.offers, customAnchors);

      // 跨平台总评论数
      hotel.totalReviewCount = hotel.offers.reduce((sum, o) => sum + (Number(o.reviewCount) || 0), 0);

      // 从酒店标题/英文名/地址再跑一次多语种（中/英/韩/日）地铁与步行分钟线索提取（让旧缓存里的民宿描述也能立即生效）
      const textClue = extractSubwayCluesFromText(`${hotel.name || ''} ${hotel.englishName || ''} ${hotel.address || ''}`);
      if (textClue.nearSubwayHint) hotel.nearSubwayHint = true;
      if (textClue.distanceMeters != null && (hotel.parsedSubwayDistance == null || textClue.distanceMeters < hotel.parsedSubwayDistance)) {
        hotel.parsedSubwayDistance = textClue.distanceMeters;
        if (textClue.stationName && !hotel.parsedSubwayName) hotel.parsedSubwayName = textClue.stationName;
        hotel.parsedSubwayWalkMins = textClue.walkMinutes;
      }

      // 若某家酒店尚无精确坐标，尝试根据其地铁站名或标题/地址中的商圈线索生成“模糊位置”（并明确标记）
      if (hotel.latitude == null || hotel.longitude == null) {
        const approx = inferApproxLocation(hotel, combinedStations, refLat, refLng);
        if (approx) {
          hotel.latitude = approx.latitude;
          hotel.longitude = approx.longitude;
          hotel.isApproximateLocation = true;
          hotel.approxLocationReason = approx.approxReason;
        }
      }

      // 免费取消、免费停车、Airbnb 房客推荐、星级与精细住宿类型
      hotel.hasFreeCancellation = hotel.offers.some((o) => o.freeCancellation);
      hotel.freeParking = hotel.freeParking || hotel.offers.some((o) => o.freeParking);
      hotel.guestFavorite = hotel.offers.some((o) => Boolean(o.guestFavorite));

      // 多平台合并星级：优先采信权威官方星级来源（Booking / Agoda > 同程 / 去哪儿 > Klook），不再盲取 Math.max
      const STAR_PLAT_PRIORITY = { booking: 1, agoda: 2, tongcheng: 3, qunar: 4, klook: 5, airbnb: 9 };
      const starOffers = hotel.offers
        .filter((o) => o.starRating != null && !isNaN(Number(o.starRating)) && Number(o.starRating) >= 1 && Number(o.starRating) <= 5)
        .sort((a, b) => (STAR_PLAT_PRIORITY[a.platform] || 9) - (STAR_PLAT_PRIORITY[b.platform] || 9));
      hotel.starRating = starOffers.length > 0 ? Number(starOffers[0].starRating) : null;

      const explicitAcc =
        (hotel.offers.find((o) => o.accommodationType && o.accommodationType !== '酒店') || {}).accommodationType ||
        (hotel.offers.find((o) => o.accommodationType) || {}).accommodationType ||
        '';
      hotel.accommodationType = inferAccommodationType(
        hotel.name,
        hotel.englishName,
        hotel.propertyType,
        explicitAcc
      );

      // Booking 民宿品质方块评级（区别于正式酒店星级）；若某条旧缓存里的 Booking 民宿/公寓被错标成了星级，自动校正为品质分而非酒店星级
      const bqOffer = hotel.offers.find((o) => o.bookingQualityRating != null && Number(o.bookingQualityRating) >= 1);
      hotel.bookingQualityRating = bqOffer ? Number(bqOffer.bookingQualityRating) : null;
      if (
        hotel.bookingQualityRating == null &&
        hotel.starRating != null &&
        /民宿|公寓|韩屋|别墅/.test(hotel.accommodationType) &&
        hotel.offers.every((o) => o.platform === 'booking')
      ) {
        hotel.bookingQualityRating = hotel.starRating;
        hotel.starRating = null;
      }
      if (/民宿|独立房间|韩屋|别墅/.test(hotel.accommodationType)) {
        hotel.propertyType = 'homestay';
      }

      // 目标地标距离（无论精确还是模糊落点，一律优先计算落点↔当前目标红星的距离，确保与地图一致！
      // 绝不再把 Agoda/Booking 原页写的「距市中心 4.00km」错当成「距弘大 4.00km」）
      const geoTargetDist =
        effTargetLat != null && effTargetLng != null
          ? haversineMeters(effTargetLat, effTargetLng, hotel.latitude, hotel.longitude)
          : null;
      const fallbackCenterDist =
        geoTargetDist == null && hotel.parsedTargetDistance == null && medLat != null && medLng != null
          ? haversineMeters(medLat, medLng, hotel.latitude, hotel.longitude)
          : null;
      if (geoTargetDist != null) {
        hotel.distanceToTargetMeters = geoTargetDist;
        hotel.distanceSource = hotel.isApproximateLocation ? 'approx' : 'exact';
      } else if (hotel.parsedTargetDistance != null) {
        hotel.distanceToTargetMeters = hotel.parsedTargetDistance;
        hotel.distanceSource = 'platform_text';
      } else if (fallbackCenterDist != null) {
        hotel.distanceToTargetMeters = fallbackCenterDist;
        hotel.distanceSource = 'approx';
      } else {
        hotel.distanceToTargetMeters = null;
        hotel.distanceSource = null;
      }

      // 最近地铁站：
      // - 精确坐标酒店：优先用合并后的地铁站库精确计算直线距离（<= 3km），次选文本解析出的地铁距离（含步行分钟换算）
      // - 模糊位置酒店：优先用描述里明确写明的步行分钟/地铁距离，避免拿估算点反算假距离
      const geoSubway = !hotel.isApproximateLocation
        ? findNearestSubway(hotel.latitude, hotel.longitude, combinedStations)
        : null;
      if (geoSubway && geoSubway.distanceMeters <= 3000) {
        hotel.nearestSubway = geoSubway;
      } else if (hotel.parsedSubwayDistance != null) {
        hotel.nearestSubway = {
          stationName: hotel.parsedSubwayName || '地铁站',
          distanceMeters: hotel.parsedSubwayDistance,
          walkMinutes: hotel.parsedSubwayWalkMins || null,
        };
      } else if (geoSubway) {
        hotel.nearestSubway = geoSubway;
      } else {
        hotel.nearestSubway = null;
      }

      // 最佳价格（默认全局）
      const validPriceOffers = hotel.offers.filter((o) => o.totalPriceCNY != null);
      if (validPriceOffers.length > 0) {
        hotel.bestTotalPriceCNY = validPriceOffers[0].totalPriceCNY;
        hotel.bestNightlyPriceCNY = validPriceOffers[0].nightlyPriceCNY;
        hotel.bestPlatform = validPriceOffers[0].platform;
      } else {
        hotel.bestTotalPriceCNY = null;
        hotel.bestNightlyPriceCNY = null;
        hotel.bestPlatform = hotel.offers[0] ? hotel.offers[0].platform : null;
      }

      return hotel;
    });
  }

  /**
   * 筛选与排序（严格支持：免费取消联动最低价、含税价区间、归一化评分、评论数、免费停车、近地铁、4维排序）
   */
  function filterAndSortHotels(hotels, filters, sort) {
    const f = filters || {};
    const s = sort || { by: 'rating', dir: 'desc' };
    const enabledPlatforms = new Set(
      Array.isArray(f.platforms) && f.platforms.length > 0 ? f.platforms : PLATFORM_ORDER
    );
    const priceMode = f.priceMode === 'total' ? 'total' : 'nightly';
    const rawSubwayThreshold = f.maxSubwayMeters;
    const maxSubwayMeters =
      rawSubwayThreshold === '' || rawSubwayThreshold === null || rawSubwayThreshold === undefined
        ? 0
        : Number(rawSubwayThreshold) || 0;
    const rawMaxRadius = f.maxRadiusKm;
    const maxRadiusMeters =
      rawMaxRadius === '' || rawMaxRadius === null || rawMaxRadius === undefined
        ? 0
        : (Number(rawMaxRadius) || 0) * 1000;

    const results = [];

    for (const hotel of hotels) {
      // 房源类型筛选
      if (f.propertyType && f.propertyType !== 'all' && hotel.propertyType !== f.propertyType) {
        continue;
      }

      // 仅看收藏（优先判断；同时匹配 hotel.id 与稳定跨次指纹 hotel.stableKey）
      if (f.favoritesOnly && f.favoriteIds) {
        const isFavHit =
          f.favoriteIds.has(hotel.id) ||
          (hotel.stableKey && f.favoriteIds.has(hotel.stableKey));
        if (!isFavHit) continue;
      }

      // 距目标范围半径筛选（「仅看收藏」时豁免半径限制，方便跨商圈/跨城对比全部心愿单酒店）
      if (maxRadiusMeters > 0 && !f.favoritesOnly) {
        if (hotel.distanceToTargetMeters == null || hotel.distanceToTargetMeters > maxRadiusMeters) {
          continue;
        }
      }

      // 按已启用平台 + 退改政策过滤可用报价
      // cancelFilterMode: 'all'（不限） | 'free_or_unknown'（免费取消，保留列表未标注退改的房源如 Airbnb/同程/去哪儿/Klook） | 'free_strict'（仅明确标出免费取消）
      let activeOffers = hotel.offers.filter((o) => enabledPlatforms.has(o.platform));
      const cancelMode =
        f.cancelPolicyMode ||
        (f.freeCancellationOnly ? 'free_or_unknown' : 'all');
      if (cancelMode === 'free_strict') {
        activeOffers = activeOffers.filter((o) => o.cancellationPolicy === 'free' || o.freeCancellation);
      } else if (cancelMode === 'free_or_unknown') {
        activeOffers = activeOffers.filter((o) => o.cancellationPolicy !== 'non_refundable');
      }
      if (activeOffers.length === 0) continue;

      // （仅看收藏已在循环顶部优先过滤并豁免半径限制）

      // 免费停车筛选
      if (f.freeParkingOnly && !hotel.freeParking) {
        continue;
      }

      // 近地铁站筛选（仅当设置了具体距离阈值或启用了近地铁且有阈值时过滤；阈值为空代表无要求）
      if ((f.nearSubwayOnly || maxSubwayMeters > 0) && maxSubwayMeters > 0) {
        const subDist = hotel.nearestSubway ? hotel.nearestSubway.distanceMeters : null;
        const okByDist = subDist !== null && subDist <= maxSubwayMeters;
        const okByHint = subDist === null && hotel.nearSubwayHint;
        if (!okByDist && !okByHint) continue;
      }

      // 归一化评分筛选
      const minRating = Number(f.minRating) || 0;
      if (minRating > 0 && (hotel.unifiedRating == null || hotel.unifiedRating < minRating)) {
        continue;
      }

      // 星级/钻级筛选（仅过滤明确低于所选星级的房源；不带星级信息的民宿/酒店依然保留显示）
      const minStarRating = Number(f.minStarRating) || 0;
      if (minStarRating > 0 && hotel.starRating != null && Number(hotel.starRating) < minStarRating) {
        continue;
      }

      // 评论数筛选
      const minReviews = Number(f.minReviews) || 0;
      if (minReviews > 0 && hotel.totalReviewCount < minReviews) {
        continue;
      }

      // 关键字二次过滤（方便在结果里搜具体酒店名）
      if (f.keyword && f.keyword.trim()) {
        const kw = f.keyword.trim().toLowerCase();
        const hay = `${hotel.name} ${hotel.englishName || ''} ${hotel.address || ''} ${
          hotel.nearestSubway ? hotel.nearestSubway.stationName : ''
        }`.toLowerCase();
        if (!hay.includes(kw)) continue;
      }

      // 计算当前筛选条件下的有效最低含税价
      activeOffers.sort((a, b) => {
        const pa = a.totalPriceCNY != null ? a.totalPriceCNY : Infinity;
        const pb = b.totalPriceCNY != null ? b.totalPriceCNY : Infinity;
        return pa - pb;
      });
      const bestOffer = activeOffers[0];
      const effectivePrice =
        priceMode === 'total' ? bestOffer.totalPriceCNY : bestOffer.nightlyPriceCNY;

      const minPrice = f.minPrice !== '' && f.minPrice != null ? Number(f.minPrice) : null;
      const maxPrice = f.maxPrice !== '' && f.maxPrice != null ? Number(f.maxPrice) : null;

      if (minPrice !== null && !isNaN(minPrice) && (effectivePrice == null || effectivePrice < minPrice)) {
        continue;
      }
      if (maxPrice !== null && !isNaN(maxPrice) && (effectivePrice == null || effectivePrice > maxPrice)) {
        continue;
      }

      results.push(
        Object.assign({}, hotel, {
          activeOffers,
          effectiveBestOffer: bestOffer,
          effectivePriceCNY: effectivePrice,
        })
      );
    }

    // 排序
    const dir = s.dir === 'asc' ? 1 : -1;
    results.sort((a, b) => {
      let va, vb;
      switch (s.by) {
        case 'price':
          va = a.effectivePriceCNY;
          vb = b.effectivePriceCNY;
          break;
        case 'reviews':
          va = a.totalReviewCount;
          vb = b.totalReviewCount;
          break;
        case 'distance':
          va = a.distanceToTargetMeters;
          vb = b.distanceToTargetMeters;
          break;
        case 'rating':
        default:
          va = a.unifiedRating;
          vb = b.unifiedRating;
          break;
      }

      const aNull = va == null || isNaN(va);
      const bNull = vb == null || isNaN(vb);
      if (aNull && bNull) return 0;
      if (aNull) return 1; // 缺失值始终排在末尾
      if (bNull) return -1;
      if (va === vb) {
        // 相同分数/距离时，按低价兜底排序
        const pa = a.effectivePriceCNY != null ? a.effectivePriceCNY : Infinity;
        const pb = b.effectivePriceCNY != null ? b.effectivePriceCNY : Infinity;
        return pa - pb;
      }
      return (va - vb) * dir;
    });

    return results;
  }

  function formatDistance(meters) {
    if (meters == null || isNaN(meters)) return '距离未知';
    if (meters < 1000) return `${Math.round(meters)}m`;
    return `${(meters / 1000).toFixed(2)}km`;
  }

  function formatPrice(cny) {
    if (cny == null || isNaN(cny)) return '价格待查';
    return `¥${Math.round(cny).toLocaleString('zh-CN')}`;
  }

  function getRatingBadgeClass(score) {
    if (score == null) return 'score-none';
    if (score >= 8.8) return 'score-top';
    if (score >= 8.0) return 'score-good';
    if (score >= 7.0) return 'score-mid';
    return 'score-low';
  }

  /**
   * 东京新宿演示数据集（覆盖全部 6 个平台，含同名合并、Airbnb 民宿、不同分制、税费与免费取消差异）
   */
  function getDemoDataset() {
    const today = new Date();
    const d1 = new Date(today.getTime() + 14 * 86400000);
    const d2 = new Date(today.getTime() + 17 * 86400000);
    const fmt = (d) => d.toISOString().slice(0, 10);
    const checkIn = fmt(d1);
    const checkOut = fmt(d2);

    const searchParams = {
      query: '东京新宿站 (Shinjuku Station)',
      checkIn,
      checkOut,
      adults: 2,
      children: 0,
      childAges: [],
      rooms: 1,
      radiusKm: 2,
      targetLat: 35.6896,
      targetLng: 139.7006,
      targetLabel: '东京新宿站（演示数据）',
    };

    const stations = [
      { name: '新宿站', lat: 35.6896, lng: 139.7006 },
      { name: '新宿三丁目站', lat: 35.6908, lng: 139.7047 },
      { name: '东新宿站', lat: 35.6977, lng: 139.7076 },
      { name: '西新宿站', lat: 35.6945, lng: 139.6927 },
      { name: '新宿西口站', lat: 35.6933, lng: 139.699 },
      { name: '都厅前站', lat: 35.6906, lng: 139.6924 },
      { name: '代代木站', lat: 35.6831, lng: 139.702 },
    ];

    const rawOffers = [
      // 1. 新宿格拉斯丽酒店 (跨 5 平台合并演示)
      {
        platform: 'booking',
        name: 'Hotel Gracery Shinjuku',
        englishName: 'Hotel Gracery Shinjuku',
        latitude: 35.6951,
        longitude: 139.7019,
        address: 'Kabukicho 1-19-1, Shinjuku, Tokyo',
        totalPriceCNY: 3690,
        nightlyPriceCNY: 1230,
        taxIncludedType: 'exact',
        freeCancellation: true,
        freeParking: false,
        rawRating: 8.6,
        reviewCount: 4820,
        deepLink: 'https://www.booking.com/hotel/jp/gracery-shinjuku.zh-cn.html',
      },
      {
        platform: 'agoda',
        name: '新宿格拉斯丽酒店 (Hotel Gracery Shinjuku)',
        englishName: 'Hotel Gracery Shinjuku',
        latitude: 35.6952,
        longitude: 139.702,
        totalPriceCNY: 3420,
        nightlyPriceCNY: 1140,
        taxIncludedType: 'exact',
        freeCancellation: true,
        freeParking: false,
        rawRating: 8.7,
        reviewCount: 6150,
        deepLink: 'https://www.agoda.com/zh-cn/hotel-gracery-shinjuku/hotel/tokyo-jp.html',
      },
      {
        platform: 'qunar',
        name: '东京新宿格拉斯丽酒店',
        englishName: 'Hotel Gracery Shinjuku',
        latitude: 35.6951,
        longitude: 139.7018,
        totalPriceCNY: 3540,
        nightlyPriceCNY: 1180,
        taxIncludedType: 'exact',
        freeCancellation: true,
        freeParking: false,
        rawRating: 4.7,
        reviewCount: 2380,
        deepLink: 'https://hotel.qunar.com/cn/international/?q=Hotel+Gracery+Shinjuku',
      },
      {
        platform: 'tongcheng',
        name: '新宿格拉斯丽酒店',
        englishName: 'Hotel Gracery Shinjuku',
        latitude: 35.6951,
        longitude: 139.7019,
        totalPriceCNY: 3360,
        nightlyPriceCNY: 1120,
        taxIncludedType: 'exact',
        freeCancellation: false, // 不可取消低价，用于测试勾选"免费取消"后自动切换Agoda!
        freeParking: false,
        rawRating: 4.7,
        reviewCount: 1120,
        deepLink: 'https://www.ly.com/ihotel/list?keyword=Hotel+Gracery+Shinjuku',
      },
      {
        platform: 'klook',
        name: 'Hotel Gracery Shinjuku',
        englishName: 'Hotel Gracery Shinjuku',
        latitude: 35.6951,
        longitude: 139.7019,
        totalPriceCNY: 3585,
        nightlyPriceCNY: 1195,
        taxIncludedType: 'exact',
        freeCancellation: true,
        freeParking: false,
        rawRating: 4.6,
        reviewCount: 890,
        deepLink: 'https://www.klook.com/zh-CN/hotels/search/?query=Hotel+Gracery+Shinjuku',
      },

      // 2. 新宿JR九州Blossom酒店 (高分 + 超近地铁)
      {
        platform: 'booking',
        name: 'JR Kyushu Hotel Blossom Shinjuku',
        englishName: 'JR Kyushu Hotel Blossom Shinjuku',
        latitude: 35.6877,
        longitude: 139.6986,
        address: 'Yoyogi 2-6-2, Shibuya, Tokyo',
        totalPriceCNY: 4260,
        nightlyPriceCNY: 1420,
        taxIncludedType: 'exact',
        freeCancellation: true,
        freeParking: false,
        rawRating: 9.0,
        reviewCount: 3120,
        deepLink: 'https://www.booking.com/hotel/jp/jr-kyushu-blossom-shinjuku.zh-cn.html',
      },
      {
        platform: 'agoda',
        name: 'JR九州新宿Blossom酒店',
        englishName: 'JR Kyushu Hotel Blossom Shinjuku',
        latitude: 35.6877,
        longitude: 139.6987,
        totalPriceCNY: 4080,
        nightlyPriceCNY: 1360,
        taxIncludedType: 'exact',
        freeCancellation: true,
        freeParking: false,
        rawRating: 9.1,
        reviewCount: 2890,
        deepLink: 'https://www.agoda.com/zh-cn/search?textToSearch=JR+Kyushu+Hotel+Blossom+Shinjuku',
      },
      {
        platform: 'qunar',
        name: '新宿JR九州Blossom酒店',
        englishName: 'JR Kyushu Hotel Blossom Shinjuku',
        latitude: 35.6878,
        longitude: 139.6986,
        totalPriceCNY: 4140,
        nightlyPriceCNY: 1380,
        taxIncludedType: 'exact',
        freeCancellation: true,
        freeParking: false,
        rawRating: 4.85,
        reviewCount: 1640,
        deepLink: 'https://hotel.qunar.com/cn/international/?q=JR+Kyushu+Hotel+Blossom+Shinjuku',
      },

      // 3. 东京京王广场大酒店 (带免费停车演示)
      {
        platform: 'booking',
        name: 'Keio Plaza Hotel Tokyo',
        englishName: 'Keio Plaza Hotel Tokyo',
        latitude: 35.69,
        longitude: 139.6943,
        address: 'Nishi-Shinjuku 2-2-1, Shinjuku, Tokyo',
        totalPriceCNY: 5490,
        nightlyPriceCNY: 1830,
        taxIncludedType: 'exact',
        freeCancellation: true,
        freeParking: true,
        rawRating: 8.8,
        reviewCount: 5420,
        deepLink: 'https://www.booking.com/hotel/jp/keio-plaza-tokyo.zh-cn.html',
      },
      {
        platform: 'klook',
        name: '东京京王广场大酒店 (Keio Plaza Hotel Tokyo)',
        englishName: 'Keio Plaza Hotel Tokyo',
        latitude: 35.6901,
        longitude: 139.6942,
        totalPriceCNY: 5160,
        nightlyPriceCNY: 1720,
        taxIncludedType: 'exact',
        freeCancellation: true,
        freeParking: true,
        rawRating: 4.75,
        reviewCount: 1320,
        deepLink: 'https://www.klook.com/zh-CN/hotels/search/?query=Keio+Plaza+Hotel+Tokyo',
      },
      {
        platform: 'tongcheng',
        name: '东京京王广场大酒店',
        englishName: 'Keio Plaza Hotel Tokyo',
        latitude: 35.69,
        longitude: 139.6943,
        totalPriceCNY: 5280,
        nightlyPriceCNY: 1760,
        taxIncludedType: 'exact',
        freeCancellation: true,
        freeParking: true,
        rawRating: 4.8,
        reviewCount: 980,
        deepLink: 'https://www.ly.com/ihotel/list?keyword=Keio+Plaza+Hotel+Tokyo',
      },

      // 4. 新宿格兰贝尔酒店 (高性价比)
      {
        platform: 'agoda',
        name: 'Shinjuku Granbell Hotel',
        englishName: 'Shinjuku Granbell Hotel',
        latitude: 35.6962,
        longitude: 139.7048,
        address: 'Kabukicho 2-14-5, Shinjuku, Tokyo',
        totalPriceCNY: 2580,
        nightlyPriceCNY: 860,
        taxIncludedType: 'exact',
        freeCancellation: true,
        freeParking: false,
        rawRating: 8.3,
        reviewCount: 4120,
        deepLink: 'https://www.agoda.com/zh-cn/search?textToSearch=Shinjuku+Granbell+Hotel',
      },
      {
        platform: 'booking',
        name: 'Shinjuku Granbell Hotel',
        englishName: 'Shinjuku Granbell Hotel',
        latitude: 35.6962,
        longitude: 139.7048,
        totalPriceCNY: 2790,
        nightlyPriceCNY: 930,
        taxIncludedType: 'exact',
        freeCancellation: true,
        freeParking: false,
        rawRating: 8.1,
        reviewCount: 3540,
        deepLink: 'https://www.booking.com/hotel/jp/shinjuku-granbell.zh-cn.html',
      },
      {
        platform: 'qunar',
        name: '东京新宿格兰贝尔酒店',
        englishName: 'Shinjuku Granbell Hotel',
        latitude: 35.6962,
        longitude: 139.7049,
        totalPriceCNY: 2640,
        nightlyPriceCNY: 880,
        taxIncludedType: 'estimated',
        freeCancellation: false,
        freeParking: false,
        rawRating: 4.5,
        reviewCount: 1560,
        deepLink: 'https://hotel.qunar.com/cn/international/?q=Shinjuku+Granbell+Hotel',
      },

      // 5. Airbnb 民宿 1：高分近地铁（展示 Airbnb 4.92 与酒店归一化对比）
      {
        platform: 'airbnb',
        propertyType: 'homestay',
        name: '新宿三丁目日式现代整套公寓 · 步行3分钟地铁',
        englishName: 'Modern Japanese Apt near Shinjuku-Sanchome',
        latitude: 35.6915,
        longitude: 139.7062,
        address: 'Shinjuku 5-chome, Tokyo',
        totalPriceCNY: 2940, // 含清洁费+服务费+税费总价
        nightlyPriceCNY: 980,
        taxIncludedType: 'exact',
        freeCancellation: true,
        freeParking: false,
        rawRating: 4.92,
        reviewCount: 186,
        deepLink: 'https://www.airbnb.com/s/Shinjuku/homes',
      },

      // 6. Airbnb 民宿 2：免费停车 + 评论极少满分（展示贝叶斯平滑防止虚高）
      {
        platform: 'airbnb',
        propertyType: 'homestay',
        name: '西新宿静谧独栋小宅 · 含免费私家车位',
        englishName: 'Quiet West Shinjuku House with Free Parking',
        latitude: 35.6978,
        longitude: 139.6889,
        address: 'Nishi-Shinjuku 5-chome, Tokyo',
        totalPriceCNY: 3150,
        nightlyPriceCNY: 1050,
        taxIncludedType: 'exact',
        freeCancellation: true,
        freeParking: true,
        rawRating: 5.0,
        reviewCount: 3, // 仅3条评论，贝叶斯平滑后不会虚高到100分
        deepLink: 'https://www.airbnb.com/s/Nishi-Shinjuku/homes',
      },

      // 7. 东新宿相铁FRESA INN (预算型近地铁)
      {
        platform: 'agoda',
        name: 'Sotetsu Fresa Inn Higashi Shinjuku',
        englishName: 'Sotetsu Fresa Inn Higashi Shinjuku',
        latitude: 35.6979,
        longitude: 139.7082,
        address: 'Shinjuku 7-27-9, Tokyo',
        totalPriceCNY: 2040,
        nightlyPriceCNY: 680,
        taxIncludedType: 'exact',
        freeCancellation: true,
        freeParking: false,
        rawRating: 8.4,
        reviewCount: 5210,
        deepLink: 'https://www.agoda.com/zh-cn/search?textToSearch=Sotetsu+Fresa+Inn+Higashi+Shinjuku',
      },
      {
        platform: 'klook',
        name: '东新宿相铁FRESA INN酒店',
        englishName: 'Sotetsu Fresa Inn Higashi Shinjuku',
        latitude: 35.6979,
        longitude: 139.7082,
        totalPriceCNY: 2130,
        nightlyPriceCNY: 710,
        taxIncludedType: 'exact',
        freeCancellation: true,
        freeParking: false,
        rawRating: 4.6,
        reviewCount: 740,
        deepLink: 'https://www.klook.com/zh-CN/hotels/search/?query=Sotetsu+Fresa+Inn+Higashi+Shinjuku',
      },
    ];

    return { searchParams, stations, rawOffers };
  }

  global.HotelCore = {
    PLATFORMS,
    PLATFORM_ORDER,
    TARGET_ANCHOR_SCORES,
    calcNights,
    normalizeChildAges,
    splitBilingualHotelName,
    matchOverseasCity,
    matchExactLandmark,
    extractSubKeyword,
    buildPlatformUrl,
    normalizeSingleRating,
    computeUnifiedRating,
    haversineMeters,
    findNearestSubway,
    normalizeHotelName,
    computeHotelStableKey,
    nameSimilarity,
    convertToCNY,
    aggregateHotels,
    filterAndSortHotels,
    formatDistance,
    formatPrice,
    getRatingBadgeClass,
    getDemoDataset,
  };
})(typeof window !== 'undefined' ? window : globalThis);
