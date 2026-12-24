#!/usr/bin/env python3
"""Public Kolesa.kz listings parser.

Parses regular public search pages only. It does not use private endpoints,
CAPTCHA bypasses, login, or AJAX routes disallowed by robots.txt.
"""
from __future__ import annotations

import argparse
import csv
import json
import re
import sys
import time
from dataclasses import asdict, dataclass
from html import unescape
from html.parser import HTMLParser
from pathlib import Path
from typing import Any
from urllib.error import URLError
from urllib.parse import parse_qsl, urlencode, urljoin, urlparse, urlunparse
from urllib.request import HTTPRedirectHandler, Request, build_opener

BASE_URL = "https://kolesa.kz"
ALLOWED_HOSTS = {"kolesa.kz", "www.kolesa.kz"}
USER_AGENT = "KolesaPublicParser/1.0 (+owner-controlled, respectful rate limit)"


class UnsafeURL(ValueError):
    """Raised when a URL is not a public HTTPS page on kolesa.kz."""


def is_allowed_kolesa_url(url: str) -> bool:
    """Accept only https://kolesa.kz and https://www.kolesa.kz on port 443.

    A prefix check is not enough: kolesa.kz.evil.com, user@host and http://
    would otherwise pass.
    """
    parsed = urlparse((url or "").strip())
    if parsed.scheme != "https" or parsed.username or parsed.password:
        return False
    host = (parsed.hostname or "").lower().rstrip(".")
    if host not in ALLOWED_HOSTS or parsed.port not in (None, 443):
        return False
    return True


class _KolesaRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not is_allowed_kolesa_url(newurl):
            raise UnsafeURL("Редирект уводит за пределы kolesa.kz")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


@dataclass
class Listing:
    listing_id: str = ""
    title: str = ""
    price_kzt: str = ""
    city: str = ""
    year: str = ""
    mileage_km: str = ""
    description: str = ""
    url: str = ""
    image_url: str = ""
    source_page: str = ""


class PageParser(HTMLParser):
    """Small dependency-free HTML parser that keeps anchors and JSON-LD."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.links: list[tuple[str, str]] = []
        self.jsonld: list[str] = []
        self._href = ""
        self._anchor_text: list[str] = []
        self._in_anchor = False
        self._in_jsonld = False
        self._jsonld_text: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attrs_dict = dict(attrs)
        if tag == "a" and attrs_dict.get("href"):
            self._href = attrs_dict["href"] or ""
            self._anchor_text = []
            self._in_anchor = True
        if tag == "script" and attrs_dict.get("type", "").lower() == "application/ld+json":
            self._jsonld_text = []
            self._in_jsonld = True

    def handle_data(self, data: str) -> None:
        if self._in_anchor:
            self._anchor_text.append(data)
        if self._in_jsonld:
            self._jsonld_text.append(data)

    def handle_endtag(self, tag: str) -> None:
        if tag == "a" and self._in_anchor:
            text = clean_text(" ".join(self._anchor_text))
            self.links.append((self._href, text))
            self._href = ""
            self._anchor_text = []
            self._in_anchor = False
        if tag == "script" and self._in_jsonld:
            value = "".join(self._jsonld_text).strip()
            if value:
                self.jsonld.append(value)
            self._jsonld_text = []
            self._in_jsonld = False


def clean_text(value: str) -> str:
    return re.sub(r"\s+", " ", unescape(value or "")).strip()


def set_page(url: str, page: int, page_param: str) -> str:
    parsed = urlparse(url)
    query = dict(parse_qsl(parsed.query, keep_blank_values=True))
    if page > 1:
        query[page_param] = str(page)
    else:
        query.pop(page_param, None)
    return urlunparse(parsed._replace(query=urlencode(query)))


def fetch(url: str, timeout: int = 30) -> str:
    if not is_allowed_kolesa_url(url):
        raise UnsafeURL("Разрешены только https://kolesa.kz и https://www.kolesa.kz")
    opener = build_opener(_KolesaRedirect)
    request = Request(url, headers={"User-Agent": USER_AGENT, "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8"})
    try:
        response = opener.open(request, timeout=timeout)
    except UnsafeURL:
        raise
    except URLError as exc:
        if isinstance(exc.reason, UnsafeURL):
            raise exc.reason
        raise
    with response:
        final = response.geturl()
        if not is_allowed_kolesa_url(final):
            raise UnsafeURL("Итоговый адрес уводит за пределы kolesa.kz")
        charset = response.headers.get_content_charset() or "utf-8"
        return response.read().decode(charset, errors="replace")


def json_objects(values: list[str]) -> list[dict[str, Any]]:
    objects: list[dict[str, Any]] = []
    for raw in values:
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError:
            continue
        candidates = parsed if isinstance(parsed, list) else [parsed]
        for item in candidates:
            if isinstance(item, dict):
                if "@graph" in item and isinstance(item["@graph"], list):
                    objects.extend(x for x in item["@graph"] if isinstance(x, dict))
                else:
                    objects.append(item)
    return objects


def listing_id_from_url(url: str) -> str:
    match = re.search(r"/(?:a/show|cars)/[^/?#]*?(\d{4,})(?:[/?#]|$)", url)
    if match:
        return match.group(1)
    numbers = re.findall(r"\d{4,}", url)
    return numbers[-1] if numbers else ""


def price_from_text(text: str) -> str:
    match = re.search(r"(?<!\d)(\d[\d\s\u00a0]{2,})(?:\s*₸|\s*тг)", text, re.I)
    return re.sub(r"\D", "", match.group(1)) if match else ""


def first_year(text: str) -> str:
    match = re.search(r"\b(?:19|20)\d{2}\b", text)
    return match.group(0) if match else ""


def first_mileage(text: str) -> str:
    match = re.search(r"(\d[\d\s\u00a0]{2,})\s*км", text, re.I)
    return re.sub(r"\D", "", match.group(1)) if match else ""


def parse_jsonld(objects: list[dict[str, Any]], source_page: str) -> list[Listing]:
    result: list[Listing] = []
    for obj in objects:
        obj_type = obj.get("@type", "")
        types = obj_type if isinstance(obj_type, list) else [obj_type]
        if not any(str(t).lower() in {"product", "vehicle", "car"} for t in types):
            continue
        offers = obj.get("offers") if isinstance(obj.get("offers"), dict) else {}
        address = obj.get("address") if isinstance(obj.get("address"), dict) else {}
        image = obj.get("image", "")
        if isinstance(image, list):
            image = image[0] if image else ""
        url = str(obj.get("url", ""))
        result.append(Listing(
            listing_id=listing_id_from_url(url),
            title=clean_text(str(obj.get("name", ""))),
            price_kzt=clean_text(str(offers.get("price", ""))),
            city=clean_text(str(address.get("addressLocality", ""))),
            year=clean_text(str(obj.get("vehicleModelDate", ""))),
            description=clean_text(str(obj.get("description", ""))),
            url=urljoin(BASE_URL, url) if url else "",
            image_url=urljoin(BASE_URL, str(image)) if image else "",
            source_page=source_page,
        ))
    return result


def parse_page(html: str, source_page: str) -> list[Listing]:
    parser = PageParser()
    parser.feed(html)
    results = parse_jsonld(json_objects(parser.jsonld), source_page)
    known = {x.url for x in results if x.url}

    # Fallback for listing cards rendered without JSON-LD: use public detail links
    # and the text of the nearest anchor. This is intentionally conservative.
    for href, anchor_text in parser.links:
        absolute = urljoin(source_page, href)
        parsed = urlparse(absolute)
        if parsed.netloc not in {"kolesa.kz", "www.kolesa.kz"}:
            continue
        if not (re.search(r"/a/show/", parsed.path) or re.search(r"/cars/.+\d{4,}", parsed.path)):
            continue
        if absolute in known:
            continue
        text = clean_text(anchor_text)
        results.append(Listing(
            listing_id=listing_id_from_url(absolute),
            title=text,
            price_kzt=price_from_text(text),
            year=first_year(text),
            mileage_km=first_mileage(text),
            url=absolute,
            source_page=source_page,
        ))
        known.add(absolute)

    # De-duplicate by URL/ID while retaining the first populated record.
    unique: dict[str, Listing] = {}
    for item in results:
        key = item.url or item.listing_id
        if not key:
            continue
        if key not in unique:
            unique[key] = item
        else:
            old = unique[key]
            for field in asdict(old):
                if not getattr(old, field) and getattr(item, field):
                    setattr(old, field, getattr(item, field))
    return list(unique.values())


def write_outputs(items: list[Listing], out_dir: Path) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    records = [asdict(x) for x in items]
    (out_dir / "kolesa_listings.json").write_text(json.dumps(records, ensure_ascii=False, indent=2), encoding="utf-8")
    with (out_dir / "kolesa_listings.csv").open("w", newline="", encoding="utf-8-sig") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(asdict(Listing()).keys()))
        writer.writeheader()
        writer.writerows(records)


def main() -> int:
    ap = argparse.ArgumentParser(description="Парсер публичных объявлений Kolesa.kz")
    ap.add_argument("url", help="URL страницы поиска, например https://kolesa.kz/cars/almaty/")
    ap.add_argument("--pages", type=int, default=1, help="Количество страниц (по умолчанию: 1)")
    ap.add_argument("--delay", type=float, default=3.0, help="Пауза между запросами в секундах (по умолчанию: 3)")
    ap.add_argument("--page-param", default="page", help="Имя параметра страницы, по умолчанию page")
    ap.add_argument("--out-dir", default="outputs", help="Папка результатов")
    args = ap.parse_args()
    if args.pages < 1 or args.pages > 100:
        ap.error("--pages должен быть от 1 до 100")
    if args.delay < 1:
        ap.error("--delay не должен быть меньше 1 секунды")
    if not is_allowed_kolesa_url(args.url):
        ap.error("Разрешены только https://kolesa.kz и https://www.kolesa.kz")

    all_items: list[Listing] = []
    seen: set[str] = set()
    for page in range(1, args.pages + 1):
        page_url = set_page(args.url, page, args.page_param)
        print(f"[{page}/{args.pages}] {page_url}", file=sys.stderr)
        try:
            items = parse_page(fetch(page_url), page_url)
        except Exception as exc:  # keep other pages usable if one request fails
            print(f"Ошибка страницы {page}: {exc}", file=sys.stderr)
            continue
        for item in items:
            key = item.url or item.listing_id
            if key and key not in seen:
                all_items.append(item)
                seen.add(key)
        if page < args.pages:
            time.sleep(args.delay)

    write_outputs(all_items, Path(args.out_dir))
    print(f"Готово: {len(all_items)} объявлений", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
