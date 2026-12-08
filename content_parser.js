/**
 * content_parser.js - 6 大海外酒店平台多策略 DOM + JSON + 启发式提取脚本
 * 针对实测过的 Agoda / 同程(Vue3) / Klook(.com&.cn) / 去哪儿(H5) / Booking / Airbnb 优化
 */
(function () {
  'use strict';

  function cleanText(el) {
    return el ? (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim() : '';
  }

  function detectPageBlockState(platform) {
    const url = (window.location.href || '').toLowerCase();
    const title = (document.title || '').toLowerCase();
    const body = (document.body ? document.body.innerText : '').slice(0, 2000);
    const bodyLow = body.toLowerCase();

    // 1. Klook DataDome / WAF 403 或通用人机验证 iframe
    if (
      document.querySelector('iframe[src*="captcha-delivery.com"], iframe[src*="datadome"], #captcha-container') ||
      bodyLow.includes('datadome') ||
      bodyLow.includes('verify you are human') ||
      bodyLow.includes('are you a robot') ||
      bodyLow.includes('just a moment') ||
      bodyLow.includes('security check') ||
      title.includes('access denied') ||
      body.includes('由于你的访问可能存在风险') ||
      body.includes('滑动验证') ||
      body.includes('安全验证') ||
      body.includes('人机验证')
    ) {
      return { blocked: true, note: '需过人机验证' };
    }

    // 2. 同程登录门控 / 价格遮罩（￥？）
    if (platform === 'tongcheng') {
      if (url.includes('passport.ly.com')) {
        return { needLogin: true, note: '需先登录同程' };
      }
      const priceEls = Array.from(document.querySelectorAll('span.discountPrice, [class*="discountPrice"]'));
      if (priceEls.length > 0) {
        const maskedCount = priceEls.filter((el) => /[?？]/.test(cleanText(el))).length;
        if (maskedCount === priceEls.length) {
          return { needLogin: true, note: '需登录同程看价' };
        }
      }
      if (body.includes('登录会员订酒店') && !/[¥￥]\s*\d{2,}/.test(body)) {
        return { needLogin: true, note: '需登录同程看价' };
      }
    }

    // 3. 去哪儿国际酒店 H5 登录门控 & 旧入口检测
    if (platform === 'qunar') {
      if (
        url.includes('user.qunar.com') ||
        url.includes('passport.qunar.com') ||
        (body.includes('登录/注册') && body.includes('获取验证码'))
      ) {
        return { needLogin: true, note: '需登录去哪儿看价' };
      }

      // 检查去哪儿国际 H5 SSR 状态是否为 originCode: -555 (no login) 或 -556 (风控刷新)
      const qCards = document.querySelectorAll('div.content-container, .hotel-item');
      if (qCards.length === 0) {
        try {
          if (typeof window.initStateSrc === 'string' && window.initStateSrc) {
            const st = JSON.parse(decodeURIComponent(window.initStateSrc));
            const hld = st && st.hotelListContent && st.hotelListContent.hotelListData;
            if (hld && (hld.originCode === -555 || String(hld.originDes || '').toLowerCase() === 'no login')) {
              return { needLogin: true, note: '需登录去哪儿看价' };
            }
            if (hld && hld.originCode === -556) {
              return { blocked: true, note: '需点查看页刷新/验证' };
            }
          }
        } catch (_) {}
      }

      if (body.includes('数据异常请刷新页面')) {
        return { blocked: true, note: '需点查看页刷新/验证' };
      }

      if (body.includes('登录解锁超多优惠') && qCards.length === 0) {
        return { needLogin: true, note: '需登录去哪儿看价' };
      }

      if (body.includes('您的入住或离店日期不正确') && qCards.length === 0) {
        let cityUrlParam = '';
        let checkInParam = '';
        try {
          const sp = new URLSearchParams(window.location.search);
          cityUrlParam = (sp.get('cityUrl') || '').trim();
          checkInParam = (sp.get('checkInDate') || '').trim();
        } catch (_) {}
        if (!cityUrlParam) {
          return { blocked: false, note: '未匹配海外城市(请加城市名)' };
        }
        const todayMidnight = new Date();
        todayMidnight.setHours(0, 0, 0, 0);
        if (checkInParam && new Date(checkInParam).getTime() < todayMidnight.getTime()) {
          return { blocked: false, note: '入住日期早于今天，请改选未来日期' };
        }
        return { blocked: false, note: '去哪儿日期校验异常(点查看页重选)' };
      }

      if (
        body.trim().toLowerCase() === 'ok' ||
        body.includes('我们依然提供以下业务的网页版在线服务') ||
        (url.replace(/\/$/, '') === 'https://www.qunar.com' && qCards.length === 0)
      ) {
        return { decommissioned: true, note: '需从国际H5登录查询' };
      }
    }

    return null;
  }

  function parseCurrencyAndNumber(text) {
    if (!text) return null;
    const s = String(text).replace(/\u00a0/g, ' ');
    let currency = 'CNY';
    if (/US\$|\$|USD/i.test(s) && !/HK\$|NT\$|S\$|A\$|C\$/i.test(s)) currency = 'USD';
    else if (/€|EUR/i.test(s)) currency = 'EUR';
    else if (/£|GBP/i.test(s)) currency = 'GBP';
    else if (/HK\$|HKD/i.test(s)) currency = 'HKD';
    else if (/NT\$|TWD/i.test(s)) currency = 'TWD';
    else if (/S\$|SGD/i.test(s)) currency = 'SGD';
    else if (/JPY|円|日元/i.test(s)) currency = 'JPY';
    else if (/KRW|₩|韩元/i.test(s)) currency = 'KRW';
    else if (/THB|฿|泰铢/i.test(s)) currency = 'THB';
    else if (/CNY|RMB|CN¥|¥|￥|元/i.test(s)) currency = 'CNY';

    // 优先匹配紧跟货币符号后的数字，避免抓到距离/点评数
    const curMatch = s.match(/(?:CN¥|US\$|HK\$|NT\$|S\$|RMB|CNY|USD|EUR|GBP|JPY|¥|￥|\$|€|£|₩|฿)\s*([\d,]+(?:\.\d{1,2})?)/i);
    if (curMatch) {
      const n = Number(curMatch[1].replace(/,/g, ''));
      if (!isNaN(n) && n >= 20) return { amount: n, currency };
    }

    const matches = s.match(/[\d,]+(?:\.\d{1,2})?/g);
    if (!matches || matches.length === 0) return null;
    for (let i = matches.length - 1; i >= 0; i--) {
      const n = Number(matches[i].replace(/,/g, ''));
      if (!isNaN(n) && n >= 20) {
        return { amount: n, currency };
      }
    }
    return null;
  }

  function parseDistanceMeters(text) {
    if (!text) return null;
    const s = String(text);
    const kmMatch = s.match(/(\d+(?:\.\d+)?)\s*(?:km|公里|千米)/i);
    if (kmMatch) return Math.round(Number(kmMatch[1]) * 1000);
    const mMatch = s.match(/(\d+(?:\.\d+)?)\s*(?:m\b|米)/i);
    if (mMatch) return Math.round(Number(mMatch[1]));
    const miMatch = s.match(/(\d+(?:\.\d+)?)\s*(?:mi|mile|miles)/i);
    if (miMatch) return Math.round(Number(miMatch[1]) * 1609.34);
    return null;
  }

  function parseReviewCount(text) {
    if (!text) return 0;
    const s = String(text);
    // 兼容 Klook 的 "1K+条评价" / "14K+条评价" / "4.5K reviews"
    const kMatch = s.match(/(\d+(?:\.\d+)?)\s*[kK]\+?\s*(?:条|则|个|篇|reviews?|ratings?|条住客点评|条点评|条评价|条评论|份住客评价|篇点评)/i);
    if (kMatch) return Math.round(Number(kMatch[1]) * 1000) || 0;
    const m = s.match(/([\d,]+)\s*(?:条|则|个|篇|reviews?|ratings?|条住客点评|条点评|条评价|条评论|份住客评价|篇点评)/i);
    if (m) return Number(m[1].replace(/,/g, '')) || 0;
    const paren = s.match(/\(([\d,]+)\)/);
    if (paren) return Number(paren[1].replace(/,/g, '')) || 0;
    return 0;
  }

  /**
   * 严密三态税费口径识别（先判负向排除词，绝不把「不含税」因包含子串「含税」误判为含税！）
   * 返回：'excluded'（明确不含税/税前） | 'exact'（明确含税/连税） | 'unknown'（未标注）
   */
  function detectTaxStatus(text) {
    const t = String(text || '');
    if (!t.trim()) return 'unknown';
    // 1) 必须先匹配负向「不含税 / 税前 / 另加税费」
    if (
      /不含税|不含其他费用|不含税费|未含税|税前|另加税|另付税|加收税|不包税|excludes?\s+tax|excl\.?\s*tax|before\s+tax|plus\s+tax|without\s+tax|\+\s*tax(?:es)?/i.test(
        t
      )
    ) {
      return 'excluded';
    }
    // 2) 再匹配正向「明确含税 / 连税 / 已含税费」
    if (
      /已含税|含税费|含税及|含税\s*[&＆+]|含税总|含税价|含税\/费|连税|包税|includes?\s+tax(?:es)?|tax(?:es)?\s+(?:and\s+(?:fees|charges)\s+)?included|incl\.?\s*tax|all\s+taxes?\s+included|(?<![不未])含税/i.test(
        t
      )
    ) {
      return 'exact';
    }
    return 'unknown';
  }

  function detectFlags(text) {
    const s = String(text || '');
    const explicitNonRefundable =
      /(?:不可取消|不可退改|不可退款|不可免费取消|不支持退改|不支持免费取消|订单不可取消|non-?refundable|no free cancellation|not refundable)/i.test(
        s
      );
    // 排除前面紧跟“不可/不支持/无法/no ”的否定语境后再匹配免费取消
    const cleanedForFree = s.replace(/(?:不可|不支持|无法|不提供|no\s+|not\s+)(?:免费)?(?:取消|退改|退款|退订|cancellation|refundable)/gi, ' ');
    const freeCancellation =
      /(?:免费取消|限时免费取消|可免费取消|免费退改|免费退订|随时退|宽松取消|入住前可免费取消|24小时内免费取消|free cancellation|free cancel|flexible cancellation|fully refundable)/i.test(
        cleanedForFree
      );
    const cancellationPolicy = freeCancellation
      ? 'free'
      : explicitNonRefundable
      ? 'non_refundable'
      : 'unknown';
    const freeParking = /免费停车|免费泊车|免费车位|free parking|무료주차/i.test(s);

    let subwayDistanceMeters = null;
    let subwayStationName = '';

    // 1) 精确米/公里距离
    const subMatch =
      s.match(
        /(?:距离|距)\s*([^\s,，。|｜/]{2,16}?(?:地铁站|港铁站|地铁口|车站|站))\s*(?:仅|约|直线)?\s*(\d+(?:\.\d+)?\s*(?:km|公里|m|米))/i
      ) ||
      s.match(
        /(\d+(?:\.\d+)?\s*(?:km|公里|m|米))\s*(?:距离|距|到|from|to)\s*([^\s,，。|｜/]{2,16}?(?:地铁站|港铁站|地铁口|车站|站|Station|Subway|Metro|MRT|BTS))/i
      );
    if (subMatch) {
      if (/^\d/.test(subMatch[1])) {
        subwayDistanceMeters = parseDistanceMeters(subMatch[1]);
        subwayStationName = subMatch[2];
      } else {
        subwayStationName = subMatch[1];
        subwayDistanceMeters = parseDistanceMeters(subMatch[2]);
      }
    }

    // 2) 多语种“步行 X 分钟到地铁/车站”自动按 80m/分 换算（覆盖 Airbnb/Booking 民宿描述与韩/日/英房源）
    if (subwayDistanceMeters == null) {
      const walkRes = [
        { re: /(?:从|距离|距)\s*([^\s,，。|｜/]{2,14}?(?:地铁站|地铁口|站))\s*(?:步行|走路|约)?\s*(\d{1,2})\s*分钟?/i, st: 1, mn: 2 },
        { re: /(?:步行|走路)\s*(\d{1,2})\s*分钟?(?:可达|到|至|到达|即达)?\s*([^\s,，。|｜/]{2,14}?(?:地铁站|地铁口|站))/i, st: 2, mn: 1 },
        { re: /(?:地铁站?|地铁口|轻轨|MRT|BTS|JR)\s*(?:步行|走路|仅|约)?\s*(\d{1,2})\s*分钟?/i, st: 0, mn: 1 },
        { re: /(?:步行|走路)\s*(\d{1,2})\s*分钟?[^\n,，。]{0,8}?(?:地铁|轻轨|车站|MRT|BTS)/i, st: 0, mn: 1 },
        { re: /(?:지하철역?|전철역?)\s*(?:도보)?\s*(\d{1,2})\s*분/i, st: 0, mn: 1 },
        { re: /([가-힣A-Za-z0-9]{2,10}역)\s*(?:도보|에서)?\s*(\d{1,2})\s*분/i, st: 1, mn: 2 },
        { re: /(\d{1,2})\s*(?:-|\s)?(?:min|mins|minute|minutes)\s*(?:walk|walking)?\s*(?:to|from)\s*(?:the\s+)?([A-Za-z0-9\- ]{2,24}?(?:Station|Subway|Metro|MRT|BTS))/i, st: 2, mn: 1 },
        { re: /(\d{1,2})\s*(?:-|\s)?(?:min|mins|minute|minutes)\s*(?:to|from)?\s*(?:the\s+)?(?:subway|metro|station|MRT|BTS)/i, st: 0, mn: 1 },
        { re: /([^\s,，。|｜/]{2,12}?駅)\s*(?:から)?\s*(?:徒歩|歩)\s*(\d{1,2})\s*分/i, st: 1, mn: 2 },
        { re: /(?:駅|地下鉄)\s*(?:から)?\s*(?:徒歩|歩)\s*(\d{1,2})\s*分/i, st: 0, mn: 1 },
      ];
      for (const w of walkRes) {
        const m = s.match(w.re);
        if (m) {
          const mins = Number(m[w.mn]);
          if (mins >= 1 && mins <= 20) {
            subwayDistanceMeters = mins * 80;
            if (w.st > 0 && m[w.st]) subwayStationName = m[w.st].trim();
            break;
          }
        }
      }
    }

    const nearSubwayHint = Boolean(
      (subwayDistanceMeters != null && subwayDistanceMeters <= 800) ||
        /近地铁|地铁站|地铁口|地铁直达|地铁附近|港铁站|靠近[^\s,，。]{1,12}站|\d+\s*号线|\d+\s*号出口|metro access|near subway|subway|metro station|\bMRT\b|\bBTS\b|Line\s*\d+|Exit\s*\d+|近轻轨|지하철|역세권|\d+호선|駅近|駅徒歩|地下鉄/i.test(
          s
        )
    );

    return { freeCancellation, cancellationPolicy, freeParking, nearSubwayHint, subwayStationName, subwayDistanceMeters };
  }

  /**
   * 按平台精确提取星级（1~5）、Booking 民宿品质评级（1~5）与住宿类型
   * - Booking 严格区分：rating-stars = 正式酒店星级；rating-squares = 民宿/公寓品质评级（绝不冒充酒店星级！）
   */
  function detectAccommodationAndStars(card, name, extraMetaText, platform) {
    let starRating = null;
    let bookingQualityRating = null;
    let isBookingHome = false;

    const parseExplicitStarLabel = (txt) => {
      if (!txt) return null;
      const t = String(txt).trim();
      // 匹配 "4 颗星（满分 5 颗星）" / "4星级" / "4 out of 5" / "4.5 stars out of 5" / "4 / 5" / "4钻"
      const m1 =
        t.match(/([1-5](?:\.5)?)\s*(?:颗\s*星|个方块|星级|星酒店|钻级|钻|-?\s*stars?\b|\s*out\s+of\s+5|\s*\/\s*5)/i) ||
        t.match(/满分\s*5[^0-9]{0,8}([1-5](?:\.5)?)/i) ||
        t.match(/^([1-5](?:\.5)?)$/);
      if (m1) return Number(m1[1]);
      const cnMap = { '五': 5, '四': 4, '三': 3, '二': 2, '一': 1 };
      const mCn = t.match(/([一二三四五])\s*(?:颗?星|星级|钻)/);
      if (mCn && cnMap[mCn[1]]) return cnMap[mCn[1]];
      return null;
    };

    const parseCnTierExact = (txt) => {
      const t = String(txt || '').trim();
      if (!t || t.length > 16) return null;
      if (/^(?:顶奢|奢华型?|豪华型?|超豪华|五钻|5钻|五星级?|5星级?)$/.test(t)) return 5;
      if (/^(?:高档型?|四钻|4钻|四星级?|4星级?)$/.test(t)) return 4;
      if (/^(?:舒适型?|三钻|3钻|三星级?|3星级?)$/.test(t)) return 3;
      if (/^(?:经济型?|二钻|2钻|二星级?|2星级?)$/.test(t)) return 2;
      if (/^(?:一钻|1钻|一星级?|1星级?)$/.test(t)) return 1;
      return null;
    };

    const readBookingIconCount = (el) => {
      if (!el) return null;
      const labelCandidates = [
        el.getAttribute('aria-label'),
        el.parentElement && el.parentElement.getAttribute('aria-label'),
        el.closest('[aria-label]') && el.closest('[aria-label]').getAttribute('aria-label'),
        el.getAttribute('title'),
      ];
      for (const lbl of labelCandidates) {
        const v = parseExplicitStarLabel(lbl);
        if (v != null) return v;
      }
      const svgs = el.querySelectorAll('svg');
      if (svgs.length >= 1 && svgs.length <= 5) return svgs.length;
      return null;
    };

    if (platform === 'booking' && card) {
      // Booking 官方正式酒店星级（星星） vs 民宿/公寓品质评级（方块）严格分开！
      const starsEl = card.querySelector('[data-testid="rating-stars"]');
      const squaresEl = card.querySelector('[data-testid="rating-squares"]');
      if (starsEl) {
        starRating = readBookingIconCount(starsEl);
      } else if (squaresEl) {
        // 黄色方块是 Booking 民宿/公寓品质打分，绝不当成酒店星级！
        isBookingHome = true;
        bookingQualityRating = readBookingIconCount(squaresEl);
      }
    } else if (platform === 'agoda' && card) {
      // Agoda 仅认星级专用元素，排除评分分数与房型词
      const starEl = card.querySelector(
        '[data-selenium="hotel-star-rating"], [data-element-name="property-card-star-rating"], [data-testid="star-rating"], [class*="StarRating"]'
      );
      if (starEl) {
        const innerAriaEl = starEl.querySelector('[aria-label], [title]');
        const labelCandidates = [
          starEl.getAttribute('aria-label'),
          starEl.getAttribute('title'),
          innerAriaEl && innerAriaEl.getAttribute('aria-label'),
          innerAriaEl && innerAriaEl.getAttribute('title'),
          cleanText(starEl),
        ];
        for (const lbl of labelCandidates) {
          const v = parseExplicitStarLabel(lbl);
          if (v != null) {
            starRating = v;
            break;
          }
        }
        if (starRating == null) {
          // 兼容 Agoda 字体图标 class 名（如 ficon-star-45 -> 4.5星，ficon-star-3 / ficon-star-30 -> 3星）
          const iconEl = starEl.matches('[class*="star-"]') ? starEl : starEl.querySelector('[class*="star-"]');
          if (iconEl) {
            const cls = String(iconEl.getAttribute('class') || '');
            const cm = cls.match(/star-([1-5])(5|0)?\b/i);
            if (cm) {
              starRating = cm[2] === '5' ? Number(cm[1]) + 0.5 : Number(cm[1]);
            }
          }
        }
        if (starRating == null) {
          // Agoda 若用 SVG 渲染星级，排除空星/灰星节点，仅当 1~5 且有效时采纳
          const svgs = Array.from(starEl.querySelectorAll('svg')).filter((svg) => {
            const cls = String(svg.getAttribute('class') || '') + ' ' + String(svg.getAttribute('data-testid') || '');
            return !/empty|inactive|unfilled|outline|gray|grey/i.test(cls);
          });
          if (svgs.length >= 1 && svgs.length <= 5) {
            starRating = svgs.length;
          }
        }
      }
    } else if (platform === 'tongcheng') {
      // 同程仅认标题尾部独立档次词（经济=2、舒适=3、高档=4、豪华/奢华/顶奢=5）或卡片星级短标签
      const tailMatch = String(name || '').match(/(?:^|\s)(顶奢|奢华|豪华|高档|舒适|经济)(?:型)?\s*$/);
      if (tailMatch) {
        starRating = parseCnTierExact(tailMatch[1]);
      }
      if (starRating == null && card) {
        const badgeEls = card.querySelectorAll(
          '[class*="star"], [class*="level"], [class*="grade"], [class*="tier"], [class*="tag"], span'
        );
        for (const el of badgeEls) {
          if (el.children.length > 0) continue;
          const t = cleanText(el);
          const v = parseCnTierExact(t);
          if (v != null) {
            starRating = v;
            break;
          }
        }
      }
    } else if (platform === 'klook' && card) {
      // Klook 仅认星级专用元素（排除评分元素）
      const starEl = card.querySelector(
        '[class*="hotel-star"], [class*="hotelStar"], [class*="star-rating"], [class*="starRating"], [class*="stars-wrap"]'
      );
      if (starEl) {
        const lbl = starEl.getAttribute('aria-label') || starEl.getAttribute('title') || cleanText(starEl);
        starRating = parseExplicitStarLabel(lbl) || parseCnTierExact(lbl);
        if (starRating == null) {
          const icons = Array.from(starEl.querySelectorAll('svg, i')).filter((ic) => {
            const cls = String(ic.getAttribute('class') || '');
            return !/empty|inactive|unfilled|outline|gray|grey/i.test(cls);
          });
          if (icons.length >= 1 && icons.length <= 5) starRating = icons.length;
        }
      }
    }
    // Airbnb 民宿天然无星级，starRating 保持 null

    // 住宿类型：只看酒店名称 + 平台专属房源副标，绝不拿周边地标描述（如“近北村韩屋村”）误判！
    const nameOnly = String(name || '');
    const typeSrc = platform === 'airbnb' ? `${nameOnly} ${extraMetaText || ''}` : nameOnly;
    const hasExplicitHotelWord = /酒店|宾馆|饭店|\bhotel\b|\bhotels\b|\binn\b|호텔/i.test(nameOnly);
    let accommodationType = '酒店';
    if (platform === 'airbnb') {
      if (/整套|entire\s+(?:home|apt|apartment|condo|place|loft|villa)/i.test(typeSrc)) accommodationType = '整套民宿';
      else if (/产权公寓|公寓|apartment|condo|loft/i.test(typeSrc)) accommodationType = '公寓民宿';
      else if (/独立房间|房间|客房|private\s+room/i.test(typeSrc)) accommodationType = '独立房间';
      else accommodationType = '民宿';
    } else if (/韩屋|hanok/i.test(typeSrc)) {
      accommodationType = '韩屋';
    } else if (/度假村|resort/i.test(typeSrc)) {
      accommodationType = '度假村';
    } else if (/别墅|villa/i.test(typeSrc)) {
      accommodationType = '别墅';
    } else if (/entire\s+home|整套|套房公寓|服务式公寓|serviced\s+apartment|公寓|apartment|residence|아파트/i.test(typeSrc)) {
      accommodationType = '公寓';
    } else if (/青旅|青年旅|旅舍|旅馆|客栈|hostel|poshtel|guesthouse|guest\s+house|b&b|capsule|胶囊/i.test(typeSrc)) {
      accommodationType = '旅舍';
    } else if (
      /民宿|民居|homestay/i.test(typeSrc) ||
      isBookingHome ||
      (!hasExplicitHotelWord && /\b(?:house|home|stay|loft|nest|studio|cottage|cabin)\b|하우스|스테이/i.test(nameOnly))
    ) {
      accommodationType = '民宿';
    }

    const detectedPropertyType =
      platform === 'airbnb' || isBookingHome || /民宿|独立房间|韩屋|别墅/.test(accommodationType)
        ? 'homestay'
        : 'hotel';

    return { starRating, bookingQualityRating, accommodationType, detectedPropertyType };
  }

  function absUrl(href) {
    if (!href) return window.location.href;
    try {
      return new URL(href, window.location.origin).href;
    } catch (_) {
      return window.location.href;
    }
  }

  function extractEnglishFromSlug(href, platform) {
    if (!href) return '';
    try {
      let slug = '';
      if (platform === 'booking') {
        const m = href.match(/\/hotel\/[a-z]{2}\/([a-z0-9\-]{4,})\./i);
        if (m) slug = m[1];
      } else if (platform === 'agoda') {
        const m = href.match(/\/(?:zh-cn|en-gb|en-us)?\/?([a-z0-9\-]{4,})\/hotel\//i);
        if (m) slug = m[1];
      }
      if (!slug || /^\d+$/.test(slug)) return '';
      const words = slug
        .split('-')
        .filter((w) => w && !/^\d{5,}$/.test(w))
        .slice(0, 10)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1));
      const joined = words.join(' ').trim();
      return joined.length >= 4 ? joined : '';
    } catch (_) {
      return '';
    }
  }

  function extractCardCoords(card) {
    if (!card) return { latitude: null, longitude: null };
    const latAttr =
      card.getAttribute('data-lat') ||
      card.getAttribute('data-latitude') ||
      (card.querySelector('[data-lat],[data-latitude]') &&
        (card.querySelector('[data-lat]')?.getAttribute('data-lat') ||
          card.querySelector('[data-latitude]')?.getAttribute('data-latitude')));
    const lngAttr =
      card.getAttribute('data-lng') ||
      card.getAttribute('data-lon') ||
      card.getAttribute('data-longitude') ||
      (card.querySelector('[data-lng],[data-lon],[data-longitude]') &&
        (card.querySelector('[data-lng]')?.getAttribute('data-lng') ||
          card.querySelector('[data-lon]')?.getAttribute('data-lon') ||
          card.querySelector('[data-longitude]')?.getAttribute('data-longitude')));
    const lat = Number(latAttr);
    const lng = Number(lngAttr);
    if (!isNaN(lat) && !isNaN(lng) && lat !== 0 && lng !== 0 && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
      return { latitude: lat, longitude: lng };
    }
    const coordsAttr =
      card.getAttribute('data-coords') ||
      (card.querySelector('[data-coords]') && card.querySelector('[data-coords]').getAttribute('data-coords'));
    if (coordsAttr && /,/.test(coordsAttr)) {
      const parts = coordsAttr.split(',').map(Number);
      if (parts.length >= 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
        // Booking data-coords 常为 "lng,lat" 或 "lat,lng"，按经纬度合理范围判断
        if (Math.abs(parts[0]) <= 90 && Math.abs(parts[1]) <= 180 && Math.abs(parts[1]) > 90) {
          return { latitude: parts[0], longitude: parts[1] };
        }
        if (Math.abs(parts[1]) <= 90 && Math.abs(parts[0]) <= 180 && Math.abs(parts[0]) > 90) {
          return { latitude: parts[1], longitude: parts[0] };
        }
        return { latitude: parts[0], longitude: parts[1] };
      }
    }
    return { latitude: null, longitude: null };
  }

  /**
   * 扫描页面内嵌 JSON（JSON-LD / __NEXT_DATA__ / __INITIAL_STATE__ / script 文本）提取酒店名/ID -> 经纬度映射
   */
  function buildPageGeoIndex() {
    const byKey = new Map();
    const put = (key, lat, lng) => {
      if (!key) return;
      const la = Number(lat);
      const lo = Number(lng);
      if (isNaN(la) || isNaN(lo) || (la === 0 && lo === 0) || Math.abs(la) > 90 || Math.abs(lo) > 180) return;
      const norm = String(key).toLowerCase().replace(/[\s\-_.,·•()（）\[\]]+/g, '');
      if (norm.length >= 2 && !byKey.has(norm)) {
        byKey.set(norm, { latitude: la, longitude: lo });
      }
    };

    const walkJson = (node, depth = 0) => {
      if (!node || depth > 7 || byKey.size > 400) return;
      if (Array.isArray(node)) {
        for (let i = 0; i < Math.min(node.length, 120); i++) walkJson(node[i], depth + 1);
        return;
      }
      if (typeof node === 'object') {
        const lat =
          node.latitude ??
          node.lat ??
          (node.geo && (node.geo.latitude ?? node.geo.lat)) ??
          (node.coordinate && (node.coordinate.latitude ?? node.coordinate.lat)) ??
          (node.location && (node.location.latitude ?? node.location.lat));
        const lng =
          node.longitude ??
          node.lng ??
          node.lon ??
          (node.geo && (node.geo.longitude ?? node.geo.lng)) ??
          (node.coordinate && (node.coordinate.longitude ?? node.coordinate.lng)) ??
          (node.location && (node.location.longitude ?? node.location.lng));
        if (lat != null && lng != null) {
          const names = [
            node.name,
            node.hotelName,
            node.cnName,
            node.enName,
            node.englishName,
            node.title,
            node.id,
            node.hotelId,
            node.propertyId,
          ];
          for (const nm of names) {
            if (nm != null && String(nm).trim()) put(String(nm), lat, lng);
          }
        }
        const keys = Object.keys(node);
        for (let i = 0; i < Math.min(keys.length, 60); i++) {
          const v = node[keys[i]];
          if (v && typeof v === 'object') walkJson(v, depth + 1);
        }
      }
    };

    // 0) 优先灌入全平台 MAIN world 旁路钩子截获的实时接口坐标（覆盖 Booking / Agoda / Klook / 同程 / Airbnb）
    try {
      const rawHook =
        document.documentElement &&
        document.documentElement.dataset &&
        document.documentElement.dataset.bmGeoIndex;
      if (rawHook) {
        const parsed = JSON.parse(rawHook);
        if (parsed && parsed.byId) {
          for (const [k, pair] of Object.entries(parsed.byId)) {
            if (Array.isArray(pair) && pair.length >= 2) put(k, pair[0], pair[1]);
          }
        }
        if (parsed && parsed.byName) {
          for (const [k, pair] of Object.entries(parsed.byName)) {
            if (Array.isArray(pair) && pair.length >= 2) put(k, pair[0], pair[1]);
          }
        }
      }
    } catch (_) {}

    try {
      const scripts = Array.from(
        document.querySelectorAll('script[type="application/ld+json"], script#__NEXT_DATA__, script[type="application/json"], script[data-capla-store-data]')
      );
      for (const s of scripts.slice(0, 30)) {
        const txt = (s.textContent || '').trim();
        if (txt.length < 30 || txt.length > 3500000) continue;
        if (!/(latitude|"lat"|b_latitude|gpoint)/i.test(txt)) continue;
        try {
          walkJson(JSON.parse(txt), 0);
        } catch (_) {}
      }
    } catch (_) {}

    return byKey;
  }

  function enrichOffersWithGeo(offers, geoIndex) {
    if (!geoIndex || geoIndex.size === 0) return offers;
    const normKey = (s) => String(s || '').toLowerCase().replace(/[\s\-_.,·•()（）\[\]'"!&:/\\]+/g, '');
    for (const o of offers) {
      if (o.latitude != null && o.longitude != null) continue;
      const candidates = [o.name, o.englishName];
      if (o.name && /[,，|｜·\-]/.test(o.name)) {
        candidates.push(o.name.split(/[,，|｜]/)[0].trim());
      }
      if (o.deepLink) {
        const idm = o.deepLink.match(/(?:rooms|detail|hotelId=|hotel_id=|hotel\/)[\/=]?(\d{4,22})/i);
        if (idm) candidates.push(idm[1]);
        // Booking URL slug: /hotel/kr/bluebird-nest.zh-cn.html -> bluebird-nest
        const bkSlug = o.deepLink.match(/booking\.com\/hotel\/[a-z]{2}\/([a-z0-9_-]+)/i);
        if (bkSlug) candidates.push(bkSlug[1]);
      }
      for (const c of candidates) {
        const nk = normKey(c);
        if (!nk || nk.length < 2) continue;
        const hit = geoIndex.get(nk);
        if (hit) {
          o.latitude = hit.latitude;
          o.longitude = hit.longitude;
          break;
        }
      }
    }
    return offers;
  }

  // --- 1. Booking.com ---
  function parseBooking(nights) {
    const cards = Array.from(document.querySelectorAll('[data-testid="property-card"]'));
    const offers = [];

    for (const card of cards.slice(0, 80)) {
      const name = cleanText(card.querySelector('[data-testid="title"]'));
      if (!name) continue;

      const linkEl = card.querySelector('a[data-testid="title-link"], a[href*="/hotel/"]');
      const href = linkEl ? linkEl.getAttribute('href') : '';
      const priceEl = card.querySelector('[data-testid="price-and-discounted-price"]');
      const taxEl = card.querySelector('[data-testid="taxes-and-charges"]');
      const scoreEl = card.querySelector('[data-testid="review-score"]');
      const distEl = card.querySelector('[data-testid="distance"]');
      const fullText = cleanText(card);

      const baseMoney = parseCurrencyAndNumber(cleanText(priceEl));
      if (!baseMoney) continue;

      let totalPrice = baseMoney.amount;
      const taxText = cleanText(taxEl);
      const taxStatus = detectTaxStatus(taxText);
      let taxIncludedType = 'unknown';
      if (taxText && /\+/.test(taxText) && taxStatus !== 'exact') {
        const extra = parseCurrencyAndNumber(taxText);
        if (extra && extra.currency === baseMoney.currency && extra.amount > 0) {
          totalPrice += extra.amount;
          taxIncludedType = 'exact';
        } else {
          taxIncludedType = 'excluded';
        }
      } else if (taxStatus === 'excluded') {
        taxIncludedType = 'excluded';
      } else if (taxStatus === 'exact') {
        taxIncludedType = 'exact';
      } else {
        taxIncludedType = 'unknown';
      }

      let rawRating = null;
      let reviewCount = 0;
      const scoreText = cleanText(scoreEl);
      if (scoreText) {
        const rmDec = scoreText.match(/\b([1-9]\.\d|10\.0)\b/);
        const rmInt = !rmDec ? scoreText.match(/(?:^|\s)(10)(?:\s*\/\s*10|\s*分|\s|$)/) : null;
        const rm = rmDec || rmInt;
        if (rm) {
          const val = Number(rm[1]);
          if (val > 0 && val <= 10) rawRating = val;
        }
        reviewCount = parseReviewCount(scoreText);
      }

      const flags = detectFlags(fullText);
      const { starRating, bookingQualityRating, accommodationType, detectedPropertyType } =
        detectAccommodationAndStars(card, name, fullText, 'booking');
      const distanceToTargetMeters = parseDistanceMeters(cleanText(distEl));
      const coords = extractCardCoords(card);
      const englishName = /[\u4e00-\u9fa5]/.test(name) ? extractEnglishFromSlug(href, 'booking') : '';

      offers.push({
        platform: 'booking',
        propertyType: detectedPropertyType,
        name,
        englishName,
        starRating,
        bookingQualityRating,
        accommodationType,
        currency: baseMoney.currency,
        totalPrice: Math.round(totalPrice),
        nightlyPrice: Math.round(totalPrice / nights),
        taxIncludedType,
        rawRating,
        reviewCount,
        latitude: coords.latitude,
        longitude: coords.longitude,
        freeCancellation: flags.freeCancellation,
        cancellationPolicy: flags.cancellationPolicy,
        freeParking: flags.freeParking,
        nearSubwayHint: flags.nearSubwayHint,
        subwayStationName: flags.subwayStationName,
        subwayDistanceMeters: flags.subwayDistanceMeters,
        distanceToTargetMeters,
        address: cleanText(card.querySelector('[data-testid="address"]')),
        deepLink: absUrl(href),
      });
    }
    return offers;
  }

  // --- 2. Agoda（已适配实测 DOM：ol.hotel-list-container > li[data-selenium="hotel-item"]） ---
  function parseAgoda(nights) {
    const cards = Array.from(
      document.querySelectorAll(
        'ol.hotel-list-container > li[data-selenium="hotel-item"], li[data-selenium="hotel-item"], [data-element-name="property-card"]'
      )
    );
    const offers = [];

    for (const card of cards.slice(0, 80)) {
      const nameEl = card.querySelector(
        'h3[data-selenium="hotel-name"], [data-selenium="hotel-name"], [data-element-name="property-card-title"] h3, h3'
      );
      const name = cleanText(nameEl);
      if (!name) continue;

      const linkEl = card.querySelector(
        'a[data-element-name="property-card-title"], a[href*="/hotel/"], a[data-selenium="hotel-name"], a[href]'
      );
      const priceEl = card.querySelector(
        'span[data-selenium="display-price"], span[data-element-name="final-price"], [data-selenium="display-price"], [data-element-name="final-price"], [class*="PropertyCardPrice__Value"]'
      );
      const fullText = cleanText(card);
      const priceText = cleanText(priceEl);
      const priceMoney = parseCurrencyAndNumber(priceText || fullText);
      if (!priceMoney) continue;

      const isTotal = /总价|total|含税总/i.test(priceText);
      // 优先检查价格区块旁的税费说明元素，避免被卡片其他无关文字干扰；并先排除“不含税及其他费用”
      const taxHintEl = card.querySelector(
        '[data-selenium="hotel-price-tax-text"], [data-element-name="price-tax-info"], [class*="PriceDisplay"], [class*="PropertyCardPrice"]'
      );
      const agodaTaxScope = `${cleanText(taxHintEl)} ${priceText} ${fullText}`;
      const taxIncludedType = detectTaxStatus(agodaTaxScope);
      // 严禁私自乘 1.12 篡改原页价格：原样保留真实展示价，前端用清晰「不含税 / 含税 / 未标税」徽章告知用户
      const nightlyPrice = isTotal ? Math.round(priceMoney.amount / nights) : Math.round(priceMoney.amount);

      let rawRating = null;
      const scoreEl = card.querySelector(
        '[data-selenium="review-score"], [data-element-name="review-score"], [data-testid="review-score"], p[data-selenium="hotel-review-score"], [class*="ReviewWithDemographic"], [class*="ReviewScore"]'
      );
      const scoreText = cleanText(scoreEl);
      // 1) 优先从专属评分容器提取小数评分（或明确的 10.0 / 10/10），杜绝从整卡文本抓到“10% / 10分钟”里的裸 10
      if (scoreText) {
        const decM = scoreText.match(/\b([3-9]\.\d|10\.0)\b/);
        if (decM) {
          rawRating = Number(decM[1]);
        } else if (/^\s*10(?:\s*\/\s*10|\s*分)?\s*$/.test(scoreText)) {
          rawRating = 10;
        }
      }
      // 2) 语境锚定：紧邻 Agoda 评分评价词或点评数（如“8.1 棒棒哒”“8.6 很棒”“8.1 Fabulous”“8.1 5,382 条点评”）
      if (rawRating == null) {
        const ctxM =
          fullText.match(
            /\b([3-9]\.\d|10\.0)\s*(?:分|棒棒哒|很棒|极好|超赞|好极了|非常好|不错|尚可|位置极佳|Exceptional|Excellent|Fabulous|Superb|Very\s+good|Good|Pleasant)/i
          ) ||
          fullText.match(
            /(?:棒棒哒|很棒|极好|超赞|好极了|非常好|评分|Exceptional|Excellent|Fabulous|Superb|Very\s+good)\s*([3-9]\.\d|10\.0)\b/i
          ) ||
          fullText.match(/\b([3-9]\.\d)\s+[\d,]+\s*(?:条点评|条评价|个评分|条住客点评|reviews?)/i);
        if (ctxM) rawRating = Number(ctxM[1]);
      }
      // 3) 兜底：仅匹配孤立小数评分（排除 km/公里/米/m/%/折/晚/㎡/星 等单位，彻底不匹配裸整数 10）
      if (rawRating == null) {
        const cleanedNoUnit = fullText.replace(
          /\b\d+(?:\.\d+)?\s*(?:km|公里|千米|米|m|%|折|晚|夜|岁|星|星级|分钟|min|㎡|平方米|sq\.?\s*m)/gi,
          ' '
        );
        const fallbackM = cleanedNoUnit.match(/\b([5-9]\.\d)\b/);
        if (fallbackM) rawRating = Number(fallbackM[1]);
      }

      const reviewEl = card.querySelector('p[data-selenium="hotel-review-score"], [data-selenium="review-count"]');
      const reviewCount =
        parseReviewCount(cleanText(reviewEl)) || parseReviewCount(scoreText) || parseReviewCount(fullText);

      const flags = detectFlags(fullText);
      const { starRating, accommodationType } = detectAccommodationAndStars(card, name, fullText, 'agoda');
      const distMatch = fullText.match(/距[^,，。]{1,18}?(\d+(?:\.\d+)?\s*(?:km|公里|m|米))/i);

      // 尝试提取中英文括号拆分名或 URL slug，提升双语展示与跨平台合并成功率
      const href = linkEl ? linkEl.getAttribute('href') : '';
      let englishName = '';
      const enMatch = name.match(/[\(（]([A-Za-z0-9\s\-&'.,]{4,})[\)）]/);
      if (enMatch) {
        englishName = enMatch[1].trim();
      } else if (/[\u4e00-\u9fa5]/.test(name)) {
        englishName = extractEnglishFromSlug(href, 'agoda');
      }
      const coords = extractCardCoords(card);

      offers.push({
        platform: 'agoda',
        name,
        englishName,
        starRating,
        accommodationType,
        currency: priceMoney.currency,
        nightlyPrice,
        totalPrice: Math.round(nightlyPrice * nights),
        taxIncludedType,
        rawRating,
        reviewCount,
        latitude: coords.latitude,
        longitude: coords.longitude,
        freeCancellation: flags.freeCancellation,
        cancellationPolicy: flags.cancellationPolicy,
        freeParking: flags.freeParking,
        nearSubwayHint: flags.nearSubwayHint,
        subwayStationName: flags.subwayStationName,
        subwayDistanceMeters: flags.subwayDistanceMeters,
        distanceToTargetMeters: distMatch ? parseDistanceMeters(distMatch[1]) : null,
        deepLink: absUrl(href),
      });
    }
    return offers;
  }

  // --- 3. Airbnb ---
  function buildAirbnbCoordsMap() {
    const map = {};

    // 1) 优先读取 MAIN world 钩子截获的 StaysSearch 实时坐标（支持第 1 页及翻页后的全部房源）
    try {
      const raw = document.documentElement && document.documentElement.dataset && document.documentElement.dataset.bmAirbnbCoords;
      if (raw) {
        const parsed = JSON.parse(raw);
        for (const [rid, pair] of Object.entries(parsed)) {
          if (Array.isArray(pair) && pair.length >= 2) {
            const lat = Number(pair[0]);
            const lng = Number(pair[1]);
            if (!isNaN(lat) && !isNaN(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
              map[rid] = { latitude: lat, longitude: lng };
            }
          }
        }
      }
    } catch (_) {}

    // 2) 扫描页面 SSR 内嵌 JSON（<script id^="data-deferred-state" type="application/json">）
    const decodeId = (rawId) => {
      if (!rawId) return '';
      if (/^\d{5,22}$/.test(rawId)) return rawId;
      try {
        const decoded = atob(rawId);
        const m = decoded.match(/(\d{5,22})/);
        if (m) return m[1];
      } catch (_) {}
      return '';
    };

    try {
      const scripts = document.querySelectorAll('script[type="application/json"], script[id^="data-deferred-state"]');
      const re1 = /"demandStayListing"\s*:\s*\{[\s\S]{0,900}?"id"\s*:\s*"([A-Za-z0-9+/=_-]+)"[\s\S]{0,350}?"latitude"\s*:\s*(-?\d+\.\d+)\s*,\s*"longitude"\s*:\s*(-?\d+\.\d+)/g;
      const re2 = /"(?:listingId|roomId|id)"\s*:\s*"?(\d{6,22})"?[\s\S]{0,400}?"latitude"\s*:\s*(-?\d+\.\d+)\s*,\s*"longitude"\s*:\s*(-?\d+\.\d+)/g;
      for (const sc of scripts) {
        const txt = sc.textContent || '';
        if (txt.length < 40 || txt.indexOf('latitude') === -1) continue;
        for (const m of txt.matchAll(re1)) {
          const rid = decodeId(m[1]);
          const lat = Number(m[2]);
          const lng = Number(m[3]);
          if (rid && !map[rid] && !isNaN(lat) && !isNaN(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
            map[rid] = { latitude: lat, longitude: lng };
          }
        }
        for (const m of txt.matchAll(re2)) {
          const rid = m[1];
          const lat = Number(m[2]);
          const lng = Number(m[3]);
          if (rid && !map[rid] && !isNaN(lat) && !isNaN(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
            map[rid] = { latitude: lat, longitude: lng };
          }
        }
      }
    } catch (_) {}

    return map;
  }

  function parseAirbnb(nights) {
    const cards = Array.from(
      document.querySelectorAll('[data-testid="card-container"], [itemprop="itemListElement"]')
    );
    const airbnbCoordsMap = buildAirbnbCoordsMap();
    const offers = [];

    for (const card of cards.slice(0, 80)) {
      const titleEl = card.querySelector('[data-testid="listing-card-title"], [id^="title_"]');
      const subEl = card.querySelector('[data-testid="listing-card-subtitle"]');
      const title = cleanText(titleEl);
      const subtitle = cleanText(subEl);
      const name = subtitle && subtitle.length > title.length ? `${title} · ${subtitle}` : title || subtitle;
      if (!name) continue;

      const linkEl = card.querySelector('a[href*="/rooms/"]');
      const rawHref = linkEl ? linkEl.getAttribute('href') || '' : '';
      const fullText = cleanText(card);

      // 核验卡片链接自带的 check_in / check_out 晚数：过滤 Airbnb 强塞的“相近日期可订”（少住几晚）房源
      let linkNights = null;
      if (rawHref) {
        try {
          const u = new URL(absUrl(rawHref));
          const ci = u.searchParams.get('check_in') || u.searchParams.get('checkin');
          const co = u.searchParams.get('check_out') || u.searchParams.get('checkout');
          if (ci && co) {
            const diff = Math.round((new Date(co) - new Date(ci)) / 86400000);
            if (diff >= 1 && diff <= 60) linkNights = diff;
          }
        } catch (_) {}
      }
      if (nights > 1 && linkNights != null && linkNights < nights) {
        // 例如搜 4 晚但卡片链接是 2/11~2/14（仅 3 晚），跳过不混入 4 晚比价
        continue;
      }

      // 剥离划线原价（<s>/<del>/line-through），并剔除“已省 ¥xxx”“今日先付 ¥0”等非房费干扰文本
      let activePriceText = fullText;
      try {
        const clone = card.cloneNode(true);
        clone.querySelectorAll('s, del, [style*="line-through"]').forEach((el) => el.remove());
        activePriceText = cleanText(clone) || fullText;
      } catch (_) {}

      const sanitizedPriceText = activePriceText
        .replace(/(?:已省|立省|省|优惠|折扣|Save)\s*(?:CN¥|US\$|HK\$|NT\$|S\$|¥|￥|\$|€|£)?\s*[\d,]+(?:\.\d{1,2})?\s*(?:CNY|USD|EUR|GBP|JPY|KRW|HKD|TWD|SGD|AUD)?/gi, ' ')
        .replace(/(?:今日先付|先付|预付|押金|Pay)\s*(?:CN¥|US\$|HK\$|NT\$|S\$|¥|￥|\$|€|£)?\s*[\d,]+(?:\.\d{1,2})?\s*(?:today|now)?/gi, ' ');

      let totalPrice = null;
      let nightlyPrice = null;
      let currency = 'CNY';
      let isExactTotal = false;

      // 1) 优先精准匹配 Airbnb 真实多晚含税总价格式：
      //    “¥1,443 CNY / 4 晚”、“¥2,274 CNY for 4 nights”、“¥2,274 CNY total for 4 nights”
      const multiNightMatch = sanitizedPriceText.match(
        /((?:CN¥|US\$|HK\$|NT\$|S\$|¥|￥|\$|€|£)\s*[\d,]+(?:\.\d{1,2})?)\s*(?:CNY|USD|EUR|GBP|JPY|KRW|HKD|TWD|SGD|AUD)?\s*(?:total\s*)?(?:\/\s*|共\s*|for\s+)?(\d+)\s*(?:晚|nights?)/i
      );
      if (multiNightMatch) {
        const pm = parseCurrencyAndNumber(multiNightMatch[1]);
        const cardNights = Math.max(1, Number(multiNightMatch[2]) || nights);
        if (nights > 1 && cardNights < nights) {
          // 文本明确标示少于搜索晚数（“相近日期可订”），直接跳过
          continue;
        }
        if (pm && pm.amount >= 50) {
          currency = pm.currency;
          nightlyPrice = Math.round(pm.amount / cardNights);
          totalPrice = cardNights === nights ? Math.round(pm.amount) : Math.round(nightlyPrice * nights);
          isExactTotal = true;
        }
      }

      // 2) 其次匹配明确标注“/晚 / 每晚 / night”（不含数字晚数）的单晚价
      if (totalPrice == null) {
        const perNightMatch = sanitizedPriceText.match(
          /((?:CN¥|US\$|HK\$|NT\$|S\$|¥|￥|\$|€|£)\s*[\d,]+(?:\.\d{1,2})?)\s*(?:CNY|USD|EUR|GBP|JPY|KRW|HKD|TWD|SGD|AUD)?\s*(?:\/\s*晚|每晚|\/\s*night|per\s+night)/i
        );
        if (perNightMatch) {
          const pm = parseCurrencyAndNumber(perNightMatch[1]);
          if (pm && pm.amount >= 30) {
            nightlyPrice = Math.round(pm.amount);
            totalPrice = Math.round(pm.amount * nights);
            currency = pm.currency;
          }
        }
      }

      // 3) 再次匹配显式“总价/total”写法
      if (totalPrice == null) {
        const totalMatch =
          sanitizedPriceText.match(
            /(?:总价|total)[^\d¥￥$€£]{0,10}((?:CN¥|US\$|HK\$|NT\$|S\$|¥|￥|\$|€|£)\s*[\d,]+)/i
          ) ||
          sanitizedPriceText.match(
            /((?:CN¥|US\$|HK\$|NT\$|S\$|¥|￥|\$|€|£)\s*[\d,]+)\s*(?:CNY|USD|EUR|GBP|JPY|KRW|HKD|TWD|SGD|AUD)?\s*(?:总价|total)/i
          );
        if (totalMatch) {
          const pm = parseCurrencyAndNumber(totalMatch[1]);
          if (pm && pm.amount >= 50) {
            totalPrice = Math.round(pm.amount);
            nightlyPrice = Math.round(totalPrice / nights);
            currency = pm.currency;
            isExactTotal = true;
          }
        }
      }

      // 4) 最终兜底：从清洗后文本提取 >= 50 的有效价格，Airbnb 带日期搜索默认展示全程含税总价
      if (totalPrice == null) {
        const allPrices =
          sanitizedPriceText.match(/(?:CN¥|US\$|HK\$|NT\$|S\$|¥|￥|\$|€|£)\s*[\d,]+(?:\.\d{1,2})?/g) || [];
        const validMoney = allPrices
          .map((s) => parseCurrencyAndNumber(s))
          .filter((pm) => pm && pm.amount >= 50);
        const pm = validMoney.length > 0 ? validMoney[validMoney.length - 1] : null;
        if (!pm) continue;
        totalPrice = Math.round(pm.amount);
        nightlyPrice = Math.round(totalPrice / nights);
        currency = pm.currency;
        isExactTotal = true;
      }

      let rawRating = null;
      let reviewCount = 0;
      const cnRatingMatch = fullText.match(
        /平均评分\s*([3-5](?:\.\d{1,2})?)\s*分(?:[\s\S]{0,24}?共\s*(\d+)\s*条评价)?/
      );
      if (cnRatingMatch) {
        rawRating = Number(cnRatingMatch[1]);
        if (cnRatingMatch[2]) reviewCount = Number(cnRatingMatch[2]);
      }
      if (rawRating == null) {
        const ratingMatch = fullText.match(/\b([3-5]\.\d{1,2}|5\.0)\s*[\(（](\d+)[\)）]/);
        if (ratingMatch) {
          rawRating = Number(ratingMatch[1]);
          reviewCount = Number(ratingMatch[2]);
        } else {
          const rOnly = fullText.match(/(?:评分|rating|★|⭐)\s*([3-4]\.\d{1,2}|5\.00?)/i) ||
            fullText.match(/\b(4\.\d{1,2}|5\.00?)\b/);
          if (rOnly) rawRating = Number(rOnly[1]);
          const rcMatch = fullText.match(/(\d+)\s*(?:条评价|条点评|reviews?)/i);
          if (rcMatch) reviewCount = Number(rcMatch[1]);
        }
      }

      const ariaTexts = Array.from(card.querySelectorAll('[aria-label]'))
        .map((el) => el.getAttribute('aria-label') || '')
        .join(' ');
      const badgeHay = `${fullText} ${ariaTexts}`;
      const guestFavorite = /房客推荐|房客青睐|最受房客喜爱|Guest\s*favorite/i.test(badgeHay);

      const flags = detectFlags(fullText);
      const { accommodationType } = detectAccommodationAndStars(card, name, fullText, 'airbnb');
      const roomIdMatch = rawHref.match(/\/rooms\/(\d{5,22})/);
      const roomId = roomIdMatch ? roomIdMatch[1] : '';
      const mappedCoords = (roomId && airbnbCoordsMap[roomId]) || null;
      const domCoords = extractCardCoords(card);
      const finalLat = mappedCoords ? mappedCoords.latitude : domCoords.latitude;
      const finalLng = mappedCoords ? mappedCoords.longitude : domCoords.longitude;

      const airbnbTaxSignal = detectTaxStatus(fullText);
      const airbnbTaxType =
        airbnbTaxSignal === 'excluded'
          ? 'excluded'
          : isExactTotal
          ? 'exact'
          : airbnbTaxSignal;

      offers.push({
        platform: 'airbnb',
        propertyType: 'homestay',
        accommodationType,
        name,
        currency,
        totalPrice,
        nightlyPrice,
        taxIncludedType: airbnbTaxType,
        rawRating,
        reviewCount,
        guestFavorite,
        latitude: finalLat,
        longitude: finalLng,
        freeCancellation: flags.freeCancellation,
        cancellationPolicy: flags.cancellationPolicy,
        freeParking: flags.freeParking,
        nearSubwayHint: flags.nearSubwayHint,
        subwayStationName: flags.subwayStationName,
        subwayDistanceMeters: flags.subwayDistanceMeters,
        deepLink: absUrl(rawHref),
      });
    }
    return offers;
  }

  // --- 4. Klook（精确适配 www.klook.cn/zh-CN/hotels/searchresult/ .hotel-card DOM） ---
  function parseKlook(nights) {
    const rawCards = Array.from(
      document.querySelectorAll(
        '.hotel-card, [class*="hotel-card"]:not([class*="hotel-card-"]), [class*="HotelCard"], a[href*="/hotels/detail/"]'
      )
    );
    const cardSet = new Set();
    for (const el of rawCards) {
      const card =
        el.classList && el.classList.contains('hotel-card')
          ? el
          : el.closest('.hotel-card') || (el.tagName === 'A' ? el.closest('div, li, article') || el : el);
      if (card) cardSet.add(card);
    }

    const offers = [];
    for (const card of Array.from(cardSet).slice(0, 80)) {
      const nameEl = card.querySelector('h3, h2, [class*="hotel-name"], [class*="title"]');
      const name = cleanText(nameEl);
      if (!name || name.length < 2 || /优惠码|活动套票|未找到|全方位旅行/.test(name)) continue;

      const fullText = cleanText(card);

      // 1) 优先匹配 Klook 精确含税每晚价行：「每晚价格（含税 & 附加费）: ¥592.6」（严格排除「不含税」）
      let nightlyPrice = null;
      let totalPrice = null;
      let currency = 'CNY';
      let taxIncludedType = 'unknown';

      const taxLineMatch = fullText.match(
        /每晚价格[（(](?!\s*不)([^）)]*(?<![不未])含税[^）)]*)[）)]\s*[:：]\s*((?:CN¥|US\$|HK\$|NT\$|S\$|RMB|CNY|USD|EUR|GBP|JPY|¥|￥|\$|€|£)?\s*[\d,X]+(?:\.[\dX]{1,2})?)/i
      );
      if (taxLineMatch) {
        const rawTaxPrice = taxLineMatch[2];
        // 未登录会员价会打码为 ¥10XX.X / ¥6XX.X，跳过打码项避免抓错优惠券金额
        if (/X/i.test(rawTaxPrice)) continue;
        const pm = parseCurrencyAndNumber(rawTaxPrice);
        if (pm) {
          nightlyPrice = Math.round(pm.amount);
          totalPrice = Math.round(pm.amount * nights);
          currency = pm.currency;
          taxIncludedType = 'exact';
        }
      }

      // 2) 若卡片只有未登录打码价（如 ¥6XX.XX / ¥9XX.X）且没有明文含税价，跳过
      if (nightlyPrice == null) {
        if (/[¥￥$]\s*\d*X{2,}/i.test(fullText) && /登录以获取Klook/i.test(fullText)) {
          continue;
        }
        // 精准查找 .price-sale，避免抓到“领券后享立减CNY100”或“可省 ¥633.4”
        const saleEl = card.querySelector('.price-sale, .price-info [class*="sale"], [class*="price-num"]');
        const priceBoxEl = card.querySelector('.price-info, [class*="price-box"], [class*="price-wrap"]');
        const saleText = cleanText(saleEl);
        if (saleText && !/X/i.test(saleText)) {
          const pm = parseCurrencyAndNumber(saleText);
          if (pm) {
            const isTotal = /总价|total|晚总/i.test(saleText);
            nightlyPrice = isTotal ? Math.round(pm.amount / nights) : Math.round(pm.amount);
            totalPrice = isTotal ? Math.round(pm.amount) : Math.round(pm.amount * nights);
            currency = pm.currency;
            taxIncludedType = detectTaxStatus(`${cleanText(priceBoxEl)} ${saleText}`);
          }
        }
      }

      if (nightlyPrice == null) continue;

      // 提取英文名（Klook 卡片紧跟在中文名后的英文副标题，去除尾部省略号）
      let englishName = '';
      const subNodes = Array.from(card.querySelectorAll('p, div, span'));
      for (const el of subNodes) {
        if (el.children.length > 0) continue;
        const t = cleanText(el).replace(/\.{2,}$/, '').trim();
        if (!t || t === name || t.length < 4 || t.length > 90) continue;
        if (
          /^[A-Za-z0-9\s\-&'.,()（）/·]+$/.test(t) &&
          /[A-Za-z]{4,}/.test(t) &&
          !/^(CNY|USD|HKD|EUR|GBP|JPY|Stay\+|[A-Z0-9]{6,10})$/.test(t)
        ) {
          englishName = t;
          break;
        }
      }

      // 评分（优先匹配 4.8/5）
      let rawRating = null;
      const slashScore = fullText.match(/([1-5](?:\.\d)?)\s*\/\s*5\b/);
      if (slashScore) {
        rawRating = Number(slashScore[1]);
      } else {
        const rm = fullText.match(/\b([3-4]\.\d|5\.0)\b/);
        if (rm) rawRating = Number(rm[1]);
      }

      const reviewCount = parseReviewCount(fullText);
      const flags = detectFlags(fullText);
      const { starRating, accommodationType } = detectAccommodationAndStars(card, name, fullText, 'klook');
      const linkEl =
        (card.tagName === 'A' ? card : null) ||
        card.querySelector('a[href*="/hotels/detail/"], a[href*="/hotels/"]') ||
        Array.from(card.querySelectorAll('a[href]')).find((a) => {
          const h = a.getAttribute('href') || '';
          return h && !/appsflyer|apps\.apple|play\.google|download/i.test(h);
        });
      const rawKlookLink = absUrl(linkEl ? linkEl.getAttribute('href') : '');
      const safeKlookLink = /klook\.(cn|com)/i.test(rawKlookLink) ? rawKlookLink : window.location.href;

      offers.push({
        platform: 'klook',
        name,
        englishName,
        starRating,
        accommodationType,
        currency,
        nightlyPrice,
        totalPrice,
        taxIncludedType,
        rawRating,
        reviewCount,
        freeCancellation: flags.freeCancellation,
        cancellationPolicy: flags.cancellationPolicy,
        freeParking: flags.freeParking,
        nearSubwayHint: flags.nearSubwayHint,
        subwayStationName: flags.subwayStationName,
        subwayDistanceMeters: flags.subwayDistanceMeters,
        distanceToTargetMeters: parseDistanceMeters(fullText),
        deepLink: safeKlookLink,
      });
    }
    return offers;
  }

  // --- 5. 去哪儿海外（精确适配 touch.qunar.com/intl/web/hotel-list React 组件 + initStateSrc） ---
  function readQunarInitStateMap() {
    const byName = new Map();
    const rawList = [];
    try {
      if (typeof window.initStateSrc === 'string' && window.initStateSrc) {
        const st = JSON.parse(decodeURIComponent(window.initStateSrc));
        const hld = st && st.hotelListContent && st.hotelListContent.hotelListData;
        const arr =
          (hld && (hld.hotels || hld.hotelList || hld.list || (Array.isArray(hld.data) ? hld.data : null))) ||
          [];
        if (Array.isArray(arr)) {
          for (const item of arr) {
            if (!item || typeof item !== 'object') continue;
            rawList.push(item);
            const attrs = item.attrs || {};
            const names = [item.cnName, item.enName, attrs.hotelName].filter(Boolean);
            for (const nm of names) {
              byName.set(String(nm).trim().toLowerCase(), item);
            }
          }
        }
      }
    } catch (_) {}
    return { byName, rawList };
  }

  function buildQunarDetailUrl(seq) {
    if (!seq) return window.location.href;
    try {
      const sp = new URLSearchParams(window.location.search);
      const out = new URLSearchParams();
      if (sp.get('city')) out.set('city', sp.get('city'));
      if (sp.get('cityUrl')) out.set('cityUrl', sp.get('cityUrl'));
      if (sp.get('checkInDate')) out.set('checkInDate', sp.get('checkInDate'));
      if (sp.get('checkOutDate')) out.set('checkOutDate', sp.get('checkOutDate'));
      out.set('seq', String(seq));
      return `https://touch.qunar.com/intl/web/hotel-detail?${out.toString()}`;
    } catch (_) {
      return window.location.href;
    }
  }

  function parseQunar(nights) {
    const { byName, rawList } = readQunarInitStateMap();
    const cards = Array.from(
      document.querySelectorAll(
        'div.content-container, .hotel-item, [class*="hotel-item"], [class*="hotelItem"], [class*="HotelItem"], li[data-hotel]'
      )
    );
    const offers = [];

    for (const card of cards.slice(0, 80)) {
      const selloutEl = card.querySelector('.sellout');
      const priceNumEl = card.querySelector('.min-price .price-num');
      if (selloutEl && !priceNumEl) continue;

      const nameEl = card.querySelector(
        '.hotel-cname, [class*="hotel-name"], [class*="hotelName"], [class*="name"], h2, h3, [class*="title"]'
      );
      const name = cleanText(nameEl);
      if (!name || name.length < 2) continue;

      const enEl = card.querySelector('.hotel-header .bottom');
      let englishName = cleanText(enEl);
      if (englishName && !/[A-Za-z]{3,}/.test(englishName)) englishName = '';

      const fullText = cleanText(card);
      const priceWrapEl = card.querySelector('.min-price, [class*="price"], [class*="Price"]');
      const priceDescText = cleanText(card.querySelector('.min-price .price-desc'));
      const priceSign = cleanText(card.querySelector('.min-price i'));
      const priceNumText = cleanText(priceNumEl);

      let pm = null;
      if (priceNumText) {
        pm = parseCurrencyAndNumber(`${priceSign || '¥'}${priceNumText}`);
      }
      if (!pm) {
        pm = parseCurrencyAndNumber(cleanText(priceWrapEl) || fullText);
      }
      if (!pm) continue;

      const isTotal = /总价|全程|total|共\d+晚/i.test(priceDescText || cleanText(priceWrapEl));
      const nightlyPrice = isTotal ? Math.round(pm.amount / nights) : pm.amount;
      const totalPrice = isTotal ? pm.amount : Math.round(pm.amount * nights);

      const scoreText = cleanText(card.querySelector('.hotel-comment-score'));
      let rawRating = null;
      const scoreMatch = (scoreText || fullText).match(/\b([3-4]\.\d|5\.0)\b/);
      if (scoreMatch) rawRating = Number(scoreMatch[1]);

      const countText = cleanText(card.querySelector('.hotel-comment-count'));
      const reviewCount = parseReviewCount(countText) || parseReviewCount(fullText);

      const locText = cleanText(card.querySelector('.location'));
      const tagsText = Array.from(card.querySelectorAll('.book-tag li, .content-bottom span, .hotel-comment-desc-detail'))
        .map(cleanText)
        .join(' ');
      const flags = detectFlags(`${fullText} ${locText} ${tagsText}`);

      // 用 initStateSrc 补全 seq（精准详情链接）和经纬度
      const metaItem =
        byName.get(name.toLowerCase()) || (englishName ? byName.get(englishName.toLowerCase()) : null);
      const metaAttrs = (metaItem && metaItem.attrs) || {};
      const linkEl = card.querySelector('a[href]');
      const deepLink =
        metaItem && metaItem.id
          ? buildQunarDetailUrl(metaItem.id)
          : linkEl
          ? absUrl(linkEl.getAttribute('href'))
          : window.location.href;

      let latitude = null;
      let longitude = null;
      if (metaAttrs.gpoint && typeof metaAttrs.gpoint === 'string' && metaAttrs.gpoint.includes(',')) {
        const parts = metaAttrs.gpoint.split(',').map(Number);
        if (!isNaN(parts[0]) && !isNaN(parts[1])) {
          latitude = parts[0];
          longitude = parts[1];
        }
      } else if (metaItem && metaItem.lat != null && metaItem.lng != null) {
        latitude = Number(metaItem.lat);
        longitude = Number(metaItem.lng);
      }

      offers.push({
        platform: 'qunar',
        name,
        englishName: englishName || (metaItem && metaItem.enName) || '',
        currency: pm.currency,
        nightlyPrice,
        totalPrice,
        taxIncludedType: detectTaxStatus(`${priceDescText} ${fullText}`),
        rawRating,
        reviewCount,
        latitude,
        longitude,
        address: locText,
        freeCancellation: flags.freeCancellation,
        cancellationPolicy: flags.cancellationPolicy,
        freeParking: flags.freeParking,
        nearSubwayHint: flags.nearSubwayHint,
        subwayStationName: flags.subwayStationName,
        subwayDistanceMeters: flags.subwayDistanceMeters,
        distanceToTargetMeters: parseDistanceMeters(locText || fullText),
        deepLink,
      });
    }

    // 若 DOM 尚未渲染完成但 SSR initStateSrc 已有完整列表，直接从 JSON 提取
    if (offers.length === 0 && rawList.length > 0) {
      for (const item of rawList.slice(0, 50)) {
        const attrs = item.attrs || {};
        const name = (item.cnName || item.enName || attrs.hotelName || '').trim();
        const priceVal = Number(item.realTotalPrice || item.price);
        if (!name || !priceVal || isNaN(priceVal) || item.status === 2) continue;

        const priceDesc = String(item.prePriceDesc || '');
        const isTotal = /总价|全程|total/i.test(priceDesc);
        const curInfo = parseCurrencyAndNumber(`${item.currencySign || '¥'}${priceVal}`);
        const currency = (curInfo && curInfo.currency) || 'CNY';
        const nightlyPrice = isTotal ? Math.round(priceVal / nights) : priceVal;
        const totalPrice = isTotal ? priceVal : Math.round(priceVal * nights);
        const rawRating = attrs.CommentScore ? Number(attrs.CommentScore) : null;
        const reviewCount = Number(attrs.commentCount) || 0;
        const locText = String(item.showAddr || '');
        const tagText = [
          item.poiLightSpot || '',
          ...(Array.isArray(item.activity) ? item.activity.map((x) => x && x.label) : []),
          ...(Array.isArray(item.hotelBriefDesc) ? item.hotelBriefDesc : []),
        ].join(' ');
        const flags = detectFlags(`${locText} ${tagText}`);

        offers.push({
          platform: 'qunar',
          name,
          englishName: item.enName || '',
          currency,
          nightlyPrice,
          totalPrice,
          taxIncludedType: detectTaxStatus(`${priceDesc} ${tagText}`),
          rawRating: rawRating && !isNaN(rawRating) ? rawRating : null,
          reviewCount,
          address: locText,
          freeCancellation: flags.freeCancellation,
          freeParking: flags.freeParking,
          nearSubwayHint: flags.nearSubwayHint,
          subwayStationName: flags.subwayStationName,
          subwayDistanceMeters: flags.subwayDistanceMeters,
          distanceToTargetMeters: parseDistanceMeters(locText),
          deepLink: buildQunarDetailUrl(item.id),
        });
      }
    }

    return offers;
  }

  // --- 6. 同程海外国内版（精确适配 www.ly.com/hotel/hotellist?intl=1 Vue 3 + Tailwind DOM） ---
  function buildTongchengDetailUrl(hotelId) {
    if (!hotelId) return window.location.href;
    try {
      const sp = new URLSearchParams(window.location.search);
      const out = new URLSearchParams();
      out.set('hotelId', String(hotelId));
      if (sp.get('inDate')) out.set('inDate', sp.get('inDate'));
      if (sp.get('outDate')) out.set('outDate', sp.get('outDate'));
      if (sp.get('adultsNumber')) out.set('adultsNumber', sp.get('adultsNumber'));
      if (sp.get('childrenNumber')) out.set('childrenNumber', sp.get('childrenNumber'));
      if (sp.get('childrenAges')) out.set('childrenAges', sp.get('childrenAges'));
      if (sp.get('roomNum')) out.set('roomNum', sp.get('roomNum'));
      out.set('intl', '1');
      return `https://www.ly.com/hotel/hoteldetail?${out.toString()}`;
    } catch (_) {
      return window.location.href;
    }
  }

  function extractTongchengEnglishName(card, cnName) {
    const candidates = Array.from(card.querySelectorAll('p, div, span, dd'));
    for (const el of candidates) {
      if (el.children.length > 0) continue;
      const t = cleanText(el);
      if (!t || t === cnName || t.length < 4 || t.length > 90) continue;
      // 匹配纯英文/含少量数字标点的酒店英文名（过滤价格/点评/按钮）
      if (
        /^[A-Za-z0-9\s\-&'.,()（）/·]+$/.test(t) &&
        /[A-Za-z]{3,}/.test(t) &&
        !/^(CNY|USD|HKD|EUR|GBP|JPY|OK|HOT|NEW|VIP)$/i.test(t)
      ) {
        return t;
      }
    }
    return '';
  }

  function parseTongcheng(nights) {
    // 优先通过实测特征定位酒店卡片（span.discountPrice 或 span.hotel-name / dd[class*="max-w-"] 的外层卡片容器）
    const cardSet = new Set();
    document.querySelectorAll('span.discountPrice, [class*="discountPrice"]').forEach((p) => {
      const card = p.closest('div.flex.relative, [class*="hotel-item"], [class*="hotel-card"], li');
      if (card) cardSet.add(card);
    });
    if (cardSet.size === 0) {
      document
        .querySelectorAll('span.hotel-name, [class*="hotel-name"], dd[class*="max-w-"], [class*="hotel-item"], [class*="hotel-card"], [class*="list-item"]')
        .forEach((el) => {
          const card = el.closest('div.flex.relative, li, article') || el;
          cardSet.add(card);
        });
    }

    const offers = [];
    for (const card of Array.from(cardSet).slice(0, 80)) {
      const nameEl = card.querySelector('span.hotel-name, [class*="hotel-name"], dd[class*="max-w-"], h2, h3, [class*="name"]');
      const rawNameWithTier = cleanText(nameEl);
      if (!rawNameWithTier) continue;
      const fullText = cleanText(card);
      const { starRating, accommodationType } = detectAccommodationAndStars(
        card,
        rawNameWithTier,
        `${rawNameWithTier} ${fullText}`,
        'tongcheng'
      );
      // 去除同程卡片标题尾部的星级/类型附加文字
      const name = rawNameWithTier.replace(/\s*(高档|豪华|舒适|经济|奢华|顶奢|民宿|公寓)\s*$/, '').trim();
      if (name.length < 2) continue;

      const priceEl = card.querySelector('span.discountPrice, [class*="discountPrice"], [class*="price"]');
      const priceText = cleanText(priceEl);
      if (/[?？]/.test(priceText) && !/\d{2,}/.test(priceText)) {
        continue; // 未登录时被遮罩为 ￥？
      }
      const pm = parseCurrencyAndNumber(priceText || fullText);
      if (!pm) continue;

      const isTotal = /总价|总额|total/i.test(priceText);
      const nightlyPrice = isTotal ? Math.round(pm.amount / nights) : pm.amount;
      const totalPrice = isTotal ? pm.amount : Math.round(pm.amount * nights);

      let rawRating = null;
      let reviewCount = 0;
      const rm = fullText.match(/([3-4]\.\d|5\.0)\s*(?:分|超棒|很好|不错|很棒|好)?\s*([\d,]+)\s*条点评/);
      if (rm) {
        rawRating = Number(rm[1]);
        reviewCount = Number(rm[2].replace(/,/g, '')) || 0;
      } else {
        const rOnly = fullText.match(/\b([3-4]\.\d|5\.0)\s*(?:分|超棒|很好|不错)/);
        if (rOnly) rawRating = Number(rOnly[1]);
        reviewCount = parseReviewCount(fullText);
      }

      const tagEls = Array.from(card.querySelectorAll('[class*="tag-style"] em, [class*="tag"]'));
      const tagsText = tagEls.map(cleanText).join(' ');
      const flags = detectFlags(fullText + ' ' + tagsText);
      const englishName = extractTongchengEnglishName(card, name);

      // 从同程 Vue 卡片类名提取精确 hotelId（class="hotel-name hotel-<id>"）
      let hotelId = '';
      const idEl = card.querySelector('[class*="hotel-"]') || nameEl;
      if (idEl && idEl.className) {
        const hm = String(idEl.className).match(/\bhotel-(\d{4,})\b/);
        if (hm) hotelId = hm[1];
      }
      if (!hotelId) {
        const hm2 = (card.innerHTML || '').match(/\bhotel-(\d{4,})\b/);
        if (hm2) hotelId = hm2[1];
      }

      const linkEl = card.querySelector('a[href*="hoteldetail"], a[href]');
      const deepLink = hotelId
        ? buildTongchengDetailUrl(hotelId)
        : absUrl(linkEl ? linkEl.getAttribute('href') : window.location.href);

      offers.push({
        platform: 'tongcheng',
        name,
        englishName,
        starRating,
        accommodationType,
        currency: pm.currency,
        nightlyPrice,
        totalPrice,
        taxIncludedType: detectTaxStatus(fullText),
        rawRating,
        reviewCount,
        freeCancellation: flags.freeCancellation,
        cancellationPolicy: flags.cancellationPolicy,
        freeParking: flags.freeParking,
        nearSubwayHint: flags.nearSubwayHint,
        subwayStationName: flags.subwayStationName,
        subwayDistanceMeters: flags.subwayDistanceMeters,
        distanceToTargetMeters: parseDistanceMeters(fullText),
        deepLink,
      });
    }
    return offers;
  }

  // --- 通用兜底 1：JSON-LD 结构化数据 ---
  function parseJsonLdFallback(platform, nights) {
    const offers = [];
    const scripts = Array.from(document.querySelectorAll('script[type="application/ld+json"]'));
    for (const sc of scripts) {
      try {
        const data = JSON.parse(sc.textContent || '');
        const items = Array.isArray(data)
          ? data
          : data['@graph'] || (data.itemListElement ? data.itemListElement.map((x) => x.item || x) : [data]);

        for (const item of items) {
          if (!item || !item.name) continue;
          const type = String(item['@type'] || '');
          if (!/Hotel|LodgingBusiness|Accommodation|VacationRental/i.test(type)) continue;

          const ratingObj = item.aggregateRating || {};
          const priceOffer = item.offers || {};
          const priceVal = Number(priceOffer.price || priceOffer.lowPrice);
          const geo = item.geo || {};

          offers.push({
            platform,
            name: item.name,
            currency: priceOffer.priceCurrency || 'CNY',
            nightlyPrice: !isNaN(priceVal) && priceVal > 0 ? priceVal : null,
            totalPrice: !isNaN(priceVal) && priceVal > 0 ? Math.round(priceVal * nights) : null,
            taxIncludedType: 'estimated',
            rawRating: ratingObj.ratingValue ? Number(ratingObj.ratingValue) : null,
            reviewCount: Number(ratingObj.reviewCount || ratingObj.ratingCount) || 0,
            latitude: geo.latitude ? Number(geo.latitude) : null,
            longitude: geo.longitude ? Number(geo.longitude) : null,
            address: item.address && item.address.streetAddress ? item.address.streetAddress : '',
            deepLink: absUrl(item.url || window.location.href),
          });
        }
      } catch (_) {}
    }
    return offers;
  }

  // --- 通用兜底 2：启发式重复酒店卡片扫描（抗 CSS 类名改版） ---
  function parseGenericCardsFallback(platform, nights) {
    const offers = [];
    const headings = Array.from(document.querySelectorAll('h2, h3, dd, a')).filter((el) => {
      const t = cleanText(el);
      return t.length >= 4 && t.length <= 90 && !/登录|注册|下载|首页|搜索|筛选|排序|客服/.test(t);
    });

    const visitedContainers = new Set();
    for (const h of headings) {
      let box = h.parentElement;
      for (let depth = 0; depth < 5 && box; depth++, box = box.parentElement) {
        if (visitedContainers.has(box)) break;
        const txt = cleanText(box);
        if (txt.length < 30 || txt.length > 900) continue;
        const hasMoney = /(?:¥|￥|\$|€|£|CNY|USD|HK\$)\s*[\d,]{2,}/i.test(txt);
        const hasRatingOrHotel = /(?:点评|评价|reviews?|分|免费取消|酒店|Hotel|Inn|Resort|距)/i.test(txt);
        if (hasMoney && hasRatingOrHotel) {
          visitedContainers.add(box);
          const pm = parseCurrencyAndNumber(txt);
          if (!pm) break;
          const is10 = platform === 'booking' || platform === 'agoda';
          const rm = is10
            ? txt.match(/\b([6-9]\.\d|10\.0)\b/)
            : txt.match(/\b([3-4]\.\d{1,2}|5\.0)\b/);
          const flags = detectFlags(txt);
          const linkEl = box.querySelector('a[href]');

          offers.push({
            platform,
            name: cleanText(h),
            currency: pm.currency,
            nightlyPrice: pm.amount,
            totalPrice: Math.round(pm.amount * nights),
            taxIncludedType: detectTaxStatus(txt),
            rawRating: rm ? Number(rm[1]) : null,
            reviewCount: parseReviewCount(txt),
            freeCancellation: flags.freeCancellation,
            freeParking: flags.freeParking,
            nearSubwayHint: flags.nearSubwayHint,
            subwayStationName: flags.subwayStationName,
            subwayDistanceMeters: flags.subwayDistanceMeters,
            distanceToTargetMeters: parseDistanceMeters(txt),
            deepLink: absUrl(linkEl ? linkEl.getAttribute('href') : window.location.href),
          });
          break;
        }
      }
      if (offers.length >= 60) break;
    }
    return offers;
  }

  window.__extractHotelOffers = function (platform, nights) {
    const n = Math.max(1, Number(nights) || 1);
    const blockInfo = detectPageBlockState(platform);
    if (blockInfo) {
      return Object.assign({ offers: [] }, blockInfo);
    }

    let offers = [];
    switch (platform) {
      case 'booking':
        offers = parseBooking(n);
        break;
      case 'agoda':
        offers = parseAgoda(n);
        break;
      case 'airbnb':
        offers = parseAirbnb(n);
        break;
      case 'klook':
        offers = parseKlook(n);
        break;
      case 'qunar':
        offers = parseQunar(n);
        break;
      case 'tongcheng':
        offers = parseTongcheng(n);
        break;
      default:
        break;
    }

    if (offers.length === 0) {
      offers = parseJsonLdFallback(platform, n);
    }
    if (offers.length === 0) {
      offers = parseGenericCardsFallback(platform, n);
    }

    // 统一扫描页面内嵌 JSON-LD / __NEXT_DATA__ 补充酒店真实经纬度
    if (offers.length > 0 && offers.some((o) => o.latitude == null || o.longitude == null)) {
      enrichOffersWithGeo(offers, buildPageGeoIndex());
    }

    const seen = new Set();
    const unique = [];
    for (const o of offers) {
      const key = `${o.platform}_${(o.name || '').toLowerCase()}`;
      if (!o.name || seen.has(key)) continue;
      seen.add(key);
      unique.push(o);
    }

    return { offers: unique, blocked: false };
  };
})();
