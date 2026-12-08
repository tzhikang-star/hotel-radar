# -*- coding: utf-8 -*-
"""
qunar_mitm_addon.py - 去哪儿微信小程序 / App 旁路抓包同步桥（只读捕获，绝不修改请求）

功能：
1. 作为 mitmproxy addon 监听经过代理的 *.qunar.com 酒店列表 JSON 响应（支持国际/国内小程序接口）。
2. 自动兼容多种去哪儿 JSON 结构，提取中文名、英文名、含税价/每晚价、5分制评分、点评数、
   经纬度、地铁距离、免费取消/免费停车标签与酒店详情链接。
3. 内置本地 HTTP 同步服务（http://127.0.0.1:8766），供 hotel-compare Chrome 扩展实时自动拉取。
4. 自动落盘 latest_qunar_offers.json 与脱敏诊断文件 last_capture_debug.json（不含 Cookie/Token）。
"""

from __future__ import annotations

import json
import os
import re
import socket
import threading
import time
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import parse_qs, urlparse, urlencode

try:
    from mitmproxy import http  # type: ignore
except ImportError:
    http = None

BRIDGE_VERSION = "1.1.0"
SYNC_BIND_HOST = "0.0.0.0"
SYNC_LOCAL_HOST = "127.0.0.1"
SYNC_PORT = int(os.environ.get("QUNAR_BRIDGE_PORT", "8766"))
PROXY_PORT = int(os.environ.get("QUNAR_PROXY_PORT", "8888"))
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
LATEST_OFFERS_PATH = os.path.join(BASE_DIR, "latest_qunar_offers.json")
DEBUG_LOG_PATH = os.path.join(BASE_DIR, "last_capture_debug.json")

QUNAR_HOST_KEYWORDS = ("qunar.com", "qunarzz.com")
IGNORE_PATH_KEYWORDS = (
    "/log",
    "/monitor",
    "/report",
    "/beacon",
    "/stat",
    "/city/gj",
    "/city/en",
    "/holiday",
    "/suggest",
    "/citysug",
    "/keysug",
    "/commentlist",
    "/commentdetail",
    "/questionlist",
)


def parse_number(val: Any) -> Optional[float]:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        return float(val)
    s = str(val).strip()
    if not s or "X" in s.upper() or "?" in s or "？" in s:
        return None
    m = re.search(r"([\d,]+(?:\.\d{1,2})?)", s)
    if not m:
        return None
    try:
        return float(m.group(1).replace(",", ""))
    except ValueError:
        return None


def parse_currency(val: Any) -> str:
    s = str(val or "").upper()
    if "USD" in s or "US$" in s or ("$" in s and "HK$" not in s and "NT$" not in s and "S$" not in s):
        return "USD"
    if "EUR" in s or "€" in s:
        return "EUR"
    if "GBP" in s or "£" in s:
        return "GBP"
    if "HKD" in s or "HK$" in s:
        return "HKD"
    if "JPY" in s or "円" in s:
        return "JPY"
    if "KRW" in s or "₩" in s:
        return "KRW"
    if "THB" in s or "฿" in s:
        return "THB"
    if "SGD" in s or "S$" in s:
        return "SGD"
    return "CNY"


def parse_distance_meters(text: str) -> Optional[int]:
    if not text:
        return None
    km = re.search(r"(\d+(?:\.\d+)?)\s*(?:km|公里|千米)", text, re.I)
    if km:
        return round(float(km.group(1)) * 1000)
    m = re.search(r"(\d+(?:\.\d+)?)\s*(?:m\b|米)", text, re.I)
    if m:
        return round(float(m.group(1)))
    return None


def parse_subway_info(text: str) -> Tuple[bool, str, Optional[int]]:
    near_hint = bool(
        re.search(
            r"近地铁|地铁站|地铁口|港铁站|靠近[^\s,，。]{1,12}站|near subway|metro station|近轻轨",
            text,
            re.I,
        )
    )
    station_name = ""
    dist_m = None
    m1 = re.search(
        r"(?:距离|距)\s*([^\s,，。]{2,16}?(?:地铁站|港铁站|地铁口|站))\s*(?:约|直线)?\s*(\d+(?:\.\d+)?\s*(?:km|公里|m|米))",
        text,
        re.I,
    )
    m2 = re.search(
        r"(\d+(?:\.\d+)?\s*(?:km|公里|m|米))\s*(?:距离|距)\s*([^\s,，。]{2,16}?(?:地铁站|港铁站|地铁口|站))",
        text,
        re.I,
    )
    if m1:
        station_name = m1.group(1)
        dist_m = parse_distance_meters(m1.group(2))
    elif m2:
        dist_m = parse_distance_meters(m2.group(1))
        station_name = m2.group(2)
    return near_hint or (dist_m is not None), station_name, dist_m


def calc_nights(check_in: str, check_out: str) -> int:
    try:
        d1 = datetime.strptime(check_in[:10], "%Y-%m-%d")
        d2 = datetime.strptime(check_out[:10], "%Y-%m-%d")
        diff = (d2 - d1).days
        return diff if diff > 0 else 1
    except Exception:
        return 1


def extract_req_meta(url: str, req_body_text: str = "") -> Dict[str, Any]:
    parsed = urlparse(url)
    qs = {k: v[0] for k, v in parse_qs(parsed.query).items() if v}

    body_dict: Dict[str, Any] = {}
    if req_body_text:
        trimmed = req_body_text.strip()
        if trimmed.startswith("{"):
            try:
                loaded = json.loads(trimmed)
                if isinstance(loaded, dict):
                    body_dict = loaded
            except Exception:
                pass
        elif "=" in trimmed and "&" in trimmed:
            try:
                body_dict = {k: v[0] for k, v in parse_qs(trimmed).items() if v}
            except Exception:
                pass

    def pick(*keys: str) -> str:
        for k in keys:
            v = qs.get(k) or body_dict.get(k)
            if v is not None and str(v).strip():
                return str(v).strip()
        # 检查嵌套 bParam / param 字段（去哪儿小程序常用 JSON 字符串传业务参数）
        for nest_key in ("bParam", "param", "data", "query"):
            raw_nest = qs.get(nest_key) or body_dict.get(nest_key)
            if isinstance(raw_nest, str) and raw_nest.strip().startswith("{"):
                try:
                    raw_nest = json.loads(raw_nest)
                except Exception:
                    raw_nest = None
            if isinstance(raw_nest, dict):
                for k in keys:
                    v = raw_nest.get(k)
                    if v is not None and str(v).strip():
                        return str(v).strip()
        return ""

    check_in = pick("checkInDate", "fromDate", "checkIn", "inDate", "startDate")
    check_out = pick("checkOutDate", "toDate", "checkOut", "outDate", "endDate")
    city = pick("city", "cityName", "destCity", "cityUrl")
    city_url = pick("cityUrl", "cityCode")
    keywords = pick("keywords", "keyword", "q", "searchKey")

    return {
        "url": f"{parsed.scheme}://{parsed.netloc}{parsed.path}",
        "city": city,
        "cityUrl": city_url,
        "keywords": keywords,
        "checkIn": check_in,
        "checkOut": check_out,
        "nights": calc_nights(check_in, check_out) if (check_in and check_out) else 1,
    }


def _collect_strings(obj: Any, limit: int = 30) -> List[str]:
    out: List[str] = []

    def walk(x: Any, depth: int = 0) -> None:
        if len(out) >= limit or depth > 3:
            return
        if isinstance(x, str):
            t = x.strip()
            if 1 < len(t) <= 120:
                out.append(t)
        elif isinstance(x, list):
            for it in x[:10]:
                walk(it, depth + 1)
        elif isinstance(x, dict):
            for k in ("label", "text", "name", "title", "desc", "content", "tag", "tagName", "showText"):
                if k in x and isinstance(x[k], str):
                    t = x[k].strip()
                    if 1 < len(t) <= 120:
                        out.append(t)

    walk(obj)
    return out


def _extract_qunar_star_and_type(item: Dict[str, Any], name: str, en_name: str, combined_text: str) -> Tuple[Optional[int], str]:
    """
    去哪儿星级与住宿类型精准解析：
    - 严禁读取老版倒序编码字段 `dangci`（其 "5" 实际是经济型 2 星！）
    - 真实优先级：1) dangciV2 (2=经济/3=舒适/4=高档/5=豪华)  2) extra.hotelLevel  3) attributes.hotelStars (>0)  4) dangciText
    """
    star_rating: Optional[int] = None
    attrs_obj = item.get("attributes") if isinstance(item.get("attributes"), dict) else (
        item.get("attrs") if isinstance(item.get("attrs"), dict) else {}
    )

    def _parse_int_1_5(val: Any) -> Optional[int]:
        if val is None or isinstance(val, bool):
            return None
        try:
            s = str(val).strip()
            if not s:
                return None
            f = float(s)
            iv = int(round(f))
            if 1 <= iv <= 5 and abs(f - iv) < 0.01:
                return iv
        except Exception:
            pass
        return None

    def _match_cn_tier_exact(txt: str) -> Optional[int]:
        t = (txt or "").strip()
        if not t or len(t) > 16:
            return None
        if re.fullmatch(r"(?:顶奢|奢华型?|豪华型?|超豪华|五钻|5钻|五星级?|5星级?)", t):
            return 5
        if re.fullmatch(r"(?:高档型?|四钻|4钻|四星级?|4星级?)", t):
            return 4
        if re.fullmatch(r"(?:舒适型?|三钻|3钻|三星级?|3星级?)", t):
            return 3
        if re.fullmatch(r"(?:经济型?|二钻|2钻|二星级?|2星级?)", t):
            return 2
        if re.fullmatch(r"(?:一钻|1钻|一星级?|1星级?)", t):
            return 1
        return None

    # 1) 新版标准档次字段 dangciV2（已抓包实证：光化门LETS HAVEN酒店 经济 -> dangciV2="2"）
    star_rating = _parse_int_1_5(item.get("dangciV2")) or _parse_int_1_5(attrs_obj.get("dangciV2"))

    # 2) extra JSON 字符串内的 hotelLevel（已抓包实证：hotelLevel=2）
    if star_rating is None:
        extra_raw = item.get("extra")
        extra_obj: Dict[str, Any] = {}
        if isinstance(extra_raw, dict):
            extra_obj = extra_raw
        elif isinstance(extra_raw, str) and extra_raw.lstrip().startswith("{"):
            try:
                parsed_extra = json.loads(extra_raw)
                if isinstance(parsed_extra, dict):
                    extra_obj = parsed_extra
            except Exception:
                pass
        star_rating = _parse_int_1_5(extra_obj.get("hotelLevel")) or _parse_int_1_5(extra_obj.get("dangciV2"))

    # 3) 官方挂牌星级 attributes.hotelStars（"0" 代表无挂牌，只采信 1~5）
    if star_rating is None:
        star_rating = _parse_int_1_5(attrs_obj.get("hotelStars")) or _parse_int_1_5(item.get("hotelStars"))

    # 4) dangciText 中文档次文本（经济=2 / 舒适=3 / 高档=4 / 豪华=5）
    if star_rating is None:
        for txt in (item.get("dangciText"), attrs_obj.get("dangciText"), item.get("starDesc")):
            if isinstance(txt, str) and txt.strip():
                t = _match_cn_tier_exact(txt)
                if t is not None:
                    star_rating = t
                    break

    # 住宿类型：优先认去哪儿原生 minsu 标记与 attributes.hotelType，其次按酒店名称判断
    type_hay = f"{name} {en_name} {attrs_obj.get('hotelType') or ''}"
    if item.get("minsu") is True:
        acc_type = "民宿"
    elif re.search(r"韩屋|hanok", type_hay, re.I):
        acc_type = "韩屋"
    elif re.search(r"度假村|resort", type_hay, re.I):
        acc_type = "度假村"
    elif re.search(r"别墅|villa", type_hay, re.I):
        acc_type = "别墅"
    elif re.search(r"套房公寓|服务式公寓|公寓|apartment|residence", type_hay, re.I):
        acc_type = "公寓"
    elif re.search(r"青旅|青年旅|旅舍|旅馆|客栈|hostel|poshtel|guesthouse|胶囊", type_hay, re.I):
        acc_type = "旅舍"
    elif re.search(r"民宿|民居|homestay", type_hay, re.I):
        acc_type = "民宿"
    else:
        acc_type = "酒店"

    return star_rating, acc_type


def _extract_hotel_from_item(item: Dict[str, Any], req_meta: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    if not isinstance(item, dict):
        return None
    attrs = (
        item.get("attributes")
        if isinstance(item.get("attributes"), dict)
        else (item.get("attrs") if isinstance(item.get("attrs"), dict) else {})
    )
    base = item.get("hotelInfo") if isinstance(item.get("hotelInfo"), dict) else {}
    price_obj = item.get("priceInfo") if isinstance(item.get("priceInfo"), dict) else {}
    comment_obj = item.get("commentInfo") if isinstance(item.get("commentInfo"), dict) else {}
    location_obj = item.get("locationInfo") if isinstance(item.get("locationInfo"), dict) else {}

    def first_str(*candidates: Any) -> str:
        for v in candidates:
            if isinstance(v, str) and v.strip():
                return v.strip()
        return ""

    cn_name = first_str(
        item.get("cnName"),
        item.get("hotelName"),
        item.get("hotelNameCn"),
        item.get("name"),
        item.get("title"),
        attrs.get("hotelName"),
        attrs.get("cnName"),
        base.get("cnName"),
        base.get("hotelName"),
        base.get("name"),
    )
    en_name = first_str(
        item.get("enName"),
        item.get("hotelNameEn"),
        item.get("englishName"),
        attrs.get("enName"),
        base.get("enName"),
        base.get("englishName"),
    )
    name = cn_name or en_name
    if not name or len(name) < 2:
        return None

    # 排除售罄 / 无报价状态
    status = item.get("status")
    if status == 2:
        return None

    # 价格提取（优先 realTotalPrice / 含税价 / 展示最低价）
    price_candidates = [
        ("realTotalPrice", item.get("realTotalPrice")),
        ("taxTotalPrice", item.get("taxTotalPrice")),
        ("totalPrice", item.get("totalPrice")),
        ("avgTaxPrice", item.get("avgTaxPrice")),
        ("taxPrice", item.get("taxPrice")),
        ("afterTaxPrice", item.get("afterTaxPrice")),
        ("mobilePrice", item.get("mobilePrice")),
        ("minPrice", item.get("minPrice")),
        ("lowestPrice", item.get("lowestPrice")),
        ("salePrice", item.get("salePrice")),
        ("displayPrice", item.get("displayPrice")),
        ("price", item.get("price")),
        ("priceInfo.realTotalPrice", price_obj.get("realTotalPrice")),
        ("priceInfo.taxPrice", price_obj.get("taxPrice")),
        ("priceInfo.price", price_obj.get("price")),
        ("priceInfo.minPrice", price_obj.get("minPrice")),
        ("priceInfo.lowPrice", price_obj.get("lowPrice")),
        ("attrs.price", attrs.get("price")),
    ]
    price_key = ""
    price_val: Optional[float] = None
    raw_price_obj = None
    for k, v in price_candidates:
        if isinstance(v, dict):
            # 某些结构如 price: { amount: 880, currency: "CNY" }
            sub_val = parse_number(v.get("amount") or v.get("price") or v.get("value") or v.get("showPrice"))
            if sub_val and sub_val >= 20:
                price_key = k
                price_val = sub_val
                raw_price_obj = v
                break
        else:
            num = parse_number(v)
            if num and num >= 20:
                price_key = k
                price_val = num
                break

    if price_val is None:
        return None

    price_desc = first_str(
        item.get("prePriceDesc"),
        item.get("priceDesc"),
        item.get("taxDesc"),
        price_obj.get("prePriceDesc"),
        price_obj.get("priceDesc"),
        price_obj.get("taxDesc"),
        raw_price_obj.get("desc") if isinstance(raw_price_obj, dict) else "",
    )
    currency_hint = first_str(
        item.get("currencySign"),
        item.get("currency"),
        price_obj.get("currencySign"),
        price_obj.get("currency"),
        raw_price_obj.get("currency") if isinstance(raw_price_obj, dict) else "",
    )
    currency = parse_currency(currency_hint)

    nights = max(1, int(req_meta.get("nights") or 1))
    is_total = bool(
        re.search(r"总价|全程|total|共\d+晚", price_desc, re.I)
        or price_key in ("realTotalPrice", "priceInfo.realTotalPrice", "totalPrice", "taxTotalPrice")
    )
    if is_total:
        total_price = round(price_val)
        nightly_price = round(price_val / nights)
    else:
        nightly_price = round(price_val)
        total_price = round(price_val * nights)

    # 评分（5分制）
    raw_rating: Optional[float] = None
    for rv in (
        attrs.get("CommentScore"),
        attrs.get("commentScore"),
        item.get("commentScore"),
        item.get("score"),
        item.get("rating"),
        item.get("grade"),
        comment_obj.get("score"),
        comment_obj.get("commentScore"),
        base.get("score"),
    ):
        rn = parse_number(rv)
        if rn is not None and 0 < rn <= 5.0:
            raw_rating = round(rn, 2)
            break

    # 抓取期硬门槛：去哪儿 5 分制低于 4.1 分（或无评分）的酒店直接忽略
    if raw_rating is None or raw_rating < 4.1:
        return None

    # 评论数
    review_count = 0
    for cv in (
        attrs.get("commentCount"),
        item.get("commentCount"),
        item.get("reviewCount"),
        item.get("commentNum"),
        comment_obj.get("count"),
        comment_obj.get("commentCount"),
        base.get("commentCount"),
    ):
        cn = parse_number(cv)
        if cn is not None and cn >= 0:
            review_count = int(cn)
            break

    # 经纬度
    lat: Optional[float] = None
    lng: Optional[float] = None
    gpoint = first_str(attrs.get("gpoint"), item.get("gpoint"), location_obj.get("gpoint"), base.get("gpoint"))
    if gpoint and "," in gpoint:
        parts = [p.strip() for p in gpoint.split(",")]
        try:
            a, b = float(parts[0]), float(parts[1])
            # 判断 lat/lng 顺序（纬度范围 [-90, 90]）
            if -90 <= a <= 90 and -180 <= b <= 180:
                lat, lng = a, b
            elif -90 <= b <= 90 and -180 <= a <= 180:
                lat, lng = b, a
        except Exception:
            pass
    if lat is None:
        lat_raw = item.get("lat") or item.get("latitude") or location_obj.get("lat") or base.get("lat")
        lng_raw = item.get("lng") or item.get("lon") or item.get("longitude") or location_obj.get("lng") or base.get("lng")
        try:
            if lat_raw is not None and lng_raw is not None:
                lat, lng = float(lat_raw), float(lng_raw)
        except Exception:
            lat, lng = None, None

    # 地址 / 距离 / 标签（优先补入 attributes.hotelAddress 与 locationInfo 字符串）
    loc_str = item.get("locationInfo") if isinstance(item.get("locationInfo"), str) else ""
    addr = first_str(
        attrs.get("hotelAddress"),
        item.get("showAddr"),
        item.get("address"),
        loc_str,
        item.get("location"),
        item.get("distanceDesc"),
        location_obj.get("address"),
        location_obj.get("showAddr"),
        base.get("address"),
    )
    tags_list: List[str] = []
    for tk in ("activity", "hotelBriefDesc", "tags", "tagList", "serviceTags", "labels", "highlights"):
        if tk in item:
            tags_list.extend(_collect_strings(item[tk]))
    if item.get("poiLightSpot"):
        tags_list.append(str(item["poiLightSpot"]))
    if item.get("orderedInfo"):
        tags_list.append(str(item["orderedInfo"]))
    combined_text = " ".join([addr, price_desc] + tags_list)

    cleaned_cancel_text = re.sub(r"(?:不可|不支持|无法)(?:免费)?(?:取消|退改|退款|退订)", " ", combined_text, flags=re.I)
    explicit_non_refund = bool(
        re.search(r"不可取消|不可退改|不可退款|不可免费取消|不支持退改|non-?refundable", combined_text, re.I)
    )
    free_cancel = bool(
        item.get("freeCancel")
        or item.get("isFreeCancel")
        or re.search(r"免费取消|限时免费取消|可免费取消|免费退改|免费退订|随时退|free cancel", cleaned_cancel_text, re.I)
    )
    cancel_policy = "free" if free_cancel else ("non_refundable" if explicit_non_refund else "unknown")
    free_parking = bool(
        item.get("freeParking")
        or re.search(r"免费停车|免费泊车|免费车位|free parking", combined_text, re.I)
    )
    near_sub, sub_name, sub_dist = parse_subway_info(f"{combined_text} {loc_str}")
    # 接入去哪儿原生最近地铁站字段 hotPoi + hotPoiDistance
    hot_poi = str(item.get("hotPoi") or "").strip()
    hot_poi_dist = parse_number(item.get("hotPoiDistance"))
    if hot_poi and re.search(r"地铁|站|station|metro|subway|轻轨", hot_poi, re.I):
        if hot_poi_dist is not None and 0 < hot_poi_dist < 5000:
            if sub_dist is None or int(round(hot_poi_dist)) < sub_dist:
                sub_name = hot_poi
                sub_dist = int(round(hot_poi_dist))
                near_sub = True
    target_dist = parse_distance_meters(addr)
    if target_dist is None:
        dn = parse_number(item.get("distance") or location_obj.get("distance"))
        if dn is not None and 0 < dn < 50000:
            target_dist = int(round(dn))

    tax_desc_all = " ".join(
        str(x or "")
        for x in (
            price_desc,
            item.get("taxTotalPriceDesc"),
            item.get("taxAveragePriceDesc"),
            item.get("priceIncludeTaxesDesc"),
            combined_text,
        )
    )
    has_excl_tax = bool(re.search(r"不含税|税前|未含税|excludes?\s+tax|before\s+tax", tax_desc_all, re.I))
    has_incl_tax_key = price_key in (
        "realTotalPrice",
        "priceInfo.realTotalPrice",
        "taxTotalPrice",
        "avgTaxPrice",
        "taxPrice",
        "priceInfo.taxPrice",
        "afterTaxPrice",
    )
    has_incl_tax_text = bool(
        re.search(r"已含税|含税/费|含税费|含税总|含税价|连税|包税|includes?\s+tax", tax_desc_all, re.I)
    )
    # 若仅取到了 mobilePrice / finalTotalPrice 等税前价，且响应里另有 taxTotalPriceDesc 说明含税总价更高，则如实标为不含税
    if has_excl_tax and not has_incl_tax_key:
        tax_included_type = "excluded"
    elif has_incl_tax_key:
        tax_included_type = "exact"
    elif (
        price_key in ("mobilePrice", "finalTotalPrice", "averagePrice", "price", "minPrice", "lowestPrice")
        and item.get("taxTotalPriceDesc")
        and not has_incl_tax_key
    ):
        tax_included_type = "excluded"
    elif has_incl_tax_text and not has_excl_tax:
        tax_included_type = "exact"
    else:
        tax_included_type = "unknown"

    seq = first_str(
        item.get("seqNo"),
        item.get("hotelSeq"),
        item.get("seq"),
        str(item.get("id") or "") if item.get("id") is not None else "",
        str(item.get("hotelId") or "") if item.get("hotelId") is not None else "",
        base.get("seq"),
    )
    deep_link = ""
    if seq:
        qp = {"seq": seq}
        city_url = first_str(item.get("cityUrl"), req_meta.get("cityUrl"))
        if req_meta.get("city"):
            qp["city"] = req_meta["city"]
        if city_url:
            qp["cityUrl"] = city_url
        if req_meta.get("checkIn"):
            qp["checkInDate"] = req_meta["checkIn"]
        if req_meta.get("checkOut"):
            qp["checkOutDate"] = req_meta["checkOut"]
        deep_link = "https://touch.qunar.com/intl/web/hotel-detail?" + urlencode(qp)

    # 星级 / 档次（经济=2星、舒适=3星、高档=4星、豪华=5星）& 住宿类型（深度递归扫描整条 item）
    star_rating, acc_type = _extract_qunar_star_and_type(item, name, en_name, combined_text)

    return {
        "platform": "qunar",
        "name": name,
        "englishName": en_name,
        "starRating": star_rating,
        "accommodationType": acc_type,
        "currency": currency,
        "nightlyPrice": nightly_price,
        "totalPrice": total_price,
        "taxIncludedType": tax_included_type,
        "rawRating": raw_rating,
        "reviewCount": review_count,
        "latitude": lat,
        "longitude": lng,
        "address": addr,
        "freeCancellation": free_cancel,
        "cancellationPolicy": cancel_policy,
        "freeParking": free_parking,
        "nearSubwayHint": near_sub,
        "subwayStationName": sub_name,
        "subwayDistanceMeters": sub_dist,
        "distanceToTargetMeters": target_dist,
        "deepLink": deep_link,
        "sourceTag": "qunar_wechat_miniapp",
    }


def extract_qunar_offers_from_json(payload: Any, req_meta: Dict[str, Any]) -> List[Dict[str, Any]]:
    """递归搜索去哪儿 JSON 中所有候选酒店数组并标准化为比价助手 offer 列表"""
    found: List[Dict[str, Any]] = []
    seen_names = set()

    def scan(node: Any, depth: int = 0) -> None:
        if depth > 7:
            return
        if isinstance(node, list):
            if len(node) >= 1 and isinstance(node[0], dict):
                batch: List[Dict[str, Any]] = []
                for elem in node[:80]:
                    if isinstance(elem, dict):
                        offer = _extract_hotel_from_item(elem, req_meta)
                        if offer:
                            batch.append(offer)
                # 至少解析出 1 条酒店报价（若列表长度为 1，需要显式带酒店字段特征）
                if len(batch) >= 2 or (len(batch) == 1 and len(node) == 1 and ("hotel" in req_meta.get("url", "").lower())):
                    for o in batch:
                        k = o["name"].lower()
                        if k not in seen_names:
                            seen_names.add(k)
                            found.append(o)
                    return
            for elem in node[:30]:
                if isinstance(elem, (dict, list)):
                    scan(elem, depth + 1)
        elif isinstance(node, dict):
            # 优先扫描高频列表字段名
            priority_keys = ("hotels", "hotelList", "list", "items", "resultList", "hotelInfos", "data", "result", "bdata")
            visited = set()
            for pk in priority_keys:
                if pk in node:
                    visited.add(pk)
                    scan(node[pk], depth + 1)
            for k, v in node.items():
                if k not in visited and isinstance(v, (dict, list)):
                    scan(v, depth + 1)

    scan(payload)
    return found


class BridgeStore:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.offers_by_key: Dict[str, Dict[str, Any]] = {}
        self.meta: Dict[str, Any] = {
            "city": "",
            "cityUrl": "",
            "keywords": "",
            "checkIn": "",
            "checkOut": "",
            "nights": 1,
            "lastUpdated": 0,
            "lastUpdatedText": "",
            "capturedUrls": [],
        }
        self.debug_samples: List[Dict[str, Any]] = []

    def ingest(self, offers: List[Dict[str, Any]], req_meta: Dict[str, Any]) -> int:
        if not offers:
            return 0
        with self._lock:
            # 若搜索城市或入离日期切换，自动开启新一轮结果，避免跨城市混杂
            new_sig = f"{req_meta.get('city','')}|{req_meta.get('checkIn','')}|{req_meta.get('checkOut','')}"
            old_sig = f"{self.meta.get('city','')}|{self.meta.get('checkIn','')}|{self.meta.get('checkOut','')}"
            if new_sig != "||" and old_sig != "||" and new_sig != old_sig:
                self.offers_by_key.clear()
                self.meta["capturedUrls"] = []

            for o in offers:
                key = o["name"].strip().lower()
                self.offers_by_key[key] = o

            for k in ("city", "cityUrl", "keywords", "checkIn", "checkOut", "nights"):
                if req_meta.get(k):
                    self.meta[k] = req_meta[k]

            now_ms = int(time.time() * 1000)
            self.meta["lastUpdated"] = now_ms
            self.meta["lastUpdatedText"] = datetime.now().strftime("%H:%M:%S")
            u = req_meta.get("url", "")
            if u and u not in self.meta["capturedUrls"]:
                self.meta["capturedUrls"] = (self.meta["capturedUrls"] + [u])[-6:]

            total = len(self.offers_by_key)
            self._persist_latest_locked()
            return total

    def record_debug(self, url: str, payload: Any, matched_count: int) -> None:
        with self._lock:
            summary: Dict[str, Any] = {
                "time": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                "url": url,
                "matchedOffers": matched_count,
                "topKeys": list(payload.keys())[:20] if isinstance(payload, dict) else type(payload).__name__,
            }
            if isinstance(payload, dict) and isinstance(payload.get("data"), dict):
                summary["dataKeys"] = list(payload["data"].keys())[:20]
                hotels_arr = payload["data"].get("hotels")
                if isinstance(hotels_arr, list) and hotels_arr and isinstance(hotels_arr[0], dict):
                    sample = {}
                    for sk, sv in hotels_arr[0].items():
                        if isinstance(sv, (str, int, float, bool)) or sv is None:
                            sample[sk] = sv if not isinstance(sv, str) or len(sv) <= 100 else sv[:100] + "..."
                        elif isinstance(sv, dict):
                            sample[sk] = {
                                k2: (v2 if not isinstance(v2, str) or len(v2) <= 60 else v2[:60] + "...")
                                for k2, v2 in list(sv.items())[:15]
                                if isinstance(v2, (str, int, float, bool)) or v2 is None
                            }
                        elif isinstance(sv, list):
                            sample[sk] = f"list[{len(sv)}] sample={str(sv[:2])[:150]}"
                    summary["sampleHotel"] = sample
            self.debug_samples = (self.debug_samples + [summary])[-12:]
            try:
                with open(DEBUG_LOG_PATH, "w", encoding="utf-8") as f:
                    json.dump(self.debug_samples, f, ensure_ascii=False, indent=2)
            except Exception:
                pass

    def clear(self) -> None:
        with self._lock:
            self.offers_by_key.clear()
            self.meta["lastUpdated"] = 0
            self.meta["lastUpdatedText"] = ""
            self.meta["capturedUrls"] = []
            self._persist_latest_locked()

    def snapshot(self) -> Dict[str, Any]:
        with self._lock:
            offers = list(self.offers_by_key.values())
            return {
                "ok": True,
                "bridgeVersion": BRIDGE_VERSION,
                "count": len(offers),
                "meta": dict(self.meta),
                "offers": offers,
            }

    def _persist_latest_locked(self) -> None:
        try:
            data = {
                "exportedAt": datetime.now().isoformat(),
                "meta": dict(self.meta),
                "rawOffers": list(self.offers_by_key.values()),
            }
            with open(LATEST_OFFERS_PATH, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
        except Exception:
            pass


STORE = BridgeStore()


def make_http_handler(store: BridgeStore):
    class SyncHandler(BaseHTTPRequestHandler):
        def _is_local_client(self) -> bool:
            ip = (self.client_address[0] or "").strip()
            return ip in ("127.0.0.1", "::1", "::ffff:127.0.0.1")

        def _send_json(self, code: int, obj: Dict[str, Any]) -> None:
            raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def _send_pac(self) -> None:
            lan_ip = get_lan_ip()
            pac_js = (
                "function FindProxyForURL(url, host) {\n"
                "  if (\n"
                '    dnsDomainIs(host, ".qunar.com") || host === "qunar.com" ||\n'
                '    dnsDomainIs(host, ".qunarzz.com") || host === "qunarzz.com" ||\n'
                '    host === "mitm.it"\n'
                "  ) {\n"
                f'    return "PROXY {lan_ip}:{PROXY_PORT}; DIRECT";\n'
                "  }\n"
                '  return "DIRECT";\n'
                "}\n"
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ns-proxy-autoconfig; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(pac_js)))
            self.end_headers()
            self.wfile.write(pac_js)

        def do_OPTIONS(self) -> None:
            self._send_json(200, {"ok": True})

        def do_GET(self) -> None:
            path = urlparse(self.path).path
            if path == "/proxy.pac":
                self._send_pac()
                return
            if not self._is_local_client():
                self._send_json(403, {"ok": False, "error": "local access only"})
                return
            if path in ("/api/health", "/health"):
                snap = store.snapshot()
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "bridgeVersion": BRIDGE_VERSION,
                        "count": snap["count"],
                        "meta": snap["meta"],
                    },
                )
            elif path in ("/api/qunar-offers", "/offers"):
                self._send_json(200, store.snapshot())
            else:
                self._send_json(404, {"ok": False, "error": "not found"})

        def do_POST(self) -> None:
            if not self._is_local_client():
                self._send_json(403, {"ok": False, "error": "local access only"})
                return
            path = urlparse(self.path).path
            if path == "/api/clear":
                store.clear()
                self._send_json(200, {"ok": True, "message": "cleared"})
            else:
                self._send_json(404, {"ok": False, "error": "not found"})

        def log_message(self, format: str, *args: Any) -> None:
            # 保持控制台清爽，只打印捕获日志
            return

    return SyncHandler


def get_lan_ip() -> str:
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"


class ReusableHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True


def start_sync_server(store: BridgeStore, host: str = SYNC_BIND_HOST, port: int = SYNC_PORT) -> ThreadingHTTPServer:
    server = ReusableHTTPServer((host, port), make_http_handler(store))
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    return server


class QunarWeChatBridge:
    def __init__(self) -> None:
        self._server: Optional[ThreadingHTTPServer] = None

    def load(self, loader: Any) -> None:
        if self._server is None:
            self._server = start_sync_server(STORE, SYNC_BIND_HOST, SYNC_PORT)
            lan_ip = get_lan_ip()
            print("\n" + "=" * 68)
            print("  [去哪儿微信小程序旁路抓包同步桥 v1.1] 已启动！")
            print(f"  1) 推荐 iPhone 自动代理 PAC 地址（填一次以后免开关）:")
            print(f"     http://{lan_ip}:{SYNC_PORT}/proxy.pac")
            print(f"  2) 手动代理地址 (备用): {lan_ip}:{PROXY_PORT}")
            print(f"  3) 看板同步接口 (仅本机): http://{SYNC_LOCAL_HOST}:{SYNC_PORT}/api/qunar-offers")
            print("  4) 打开微信「去哪儿旅行」小程序搜索海外酒店，列表将自动同步到看板！")
            print("=" * 68 + "\n", flush=True)

    def response(self, flow: Any) -> None:
        try:
            host = (flow.request.pretty_host or "").lower()
            if not any(k in host for k in QUNAR_HOST_KEYWORDS):
                return

            path = (flow.request.path or "").lower()
            if any(ig in path for ig in IGNORE_PATH_KEYWORDS):
                return

            ctype = (flow.response.headers.get("content-type") or "").lower()
            text = flow.response.get_text(strict=False) or ""
            if len(text) < 200:
                return
            if "json" not in ctype and not text.lstrip().startswith("{"):
                return

            try:
                payload = json.loads(text)
            except Exception:
                return

            req_body = ""
            try:
                req_body = flow.request.get_text(strict=False) or ""
            except Exception:
                pass

            req_meta = extract_req_meta(flow.request.pretty_url, req_body)
            offers = extract_qunar_offers_from_json(payload, req_meta)

            if offers:
                total = STORE.ingest(offers, req_meta)
                STORE.record_debug(req_meta["url"], payload, len(offers))
                print(
                    f"[去哪儿同步] 捕获 {len(offers)} 家酒店（当前累计 {total} 家）| "
                    f"城市={req_meta.get('city') or '-'} 日期={req_meta.get('checkIn') or '-'}~{req_meta.get('checkOut') or '-'} | "
                    f"接口={req_meta['url']}",
                    flush=True,
                )
            elif len(text) > 1500 and any(w in text.lower() for w in ("hotel", "price", "room", "seq")):
                STORE.record_debug(req_meta["url"], payload, 0)
                print(f"[去哪儿调试] 收到未提取响应 ({len(text)}B): {req_meta['url']}", flush=True)
        except Exception as exc:
            print(f"[去哪儿同步] 解析异常（已忽略，不影响正常访问）: {exc}", flush=True)


addons = [QunarWeChatBridge()]
