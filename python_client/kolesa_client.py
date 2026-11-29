"""Authorized, read-only Kolesa search HTML client for SHROT47.

No login, CAPTCHA solving, proxy rotation or scraping of personal contacts.
The consumer, not this adapter, decides part compatibility and pricing.
"""

from __future__ import annotations

import asyncio
import fcntl
import json
import os
import re
import time
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Protocol
from urllib.parse import urljoin, urlsplit, urlunsplit

import httpx
from bs4 import BeautifulSoup

USER_AGENT = "SHROT47-PriceAgent/1.0"
SCHEMA_VERSION = "kolesa.raw-cards.v1"
ALLOWED_HOSTS = frozenset({"kolesa.kz", "www.kolesa.kz"})


class FetchError(Exception):
    """Base error with stable code; caller may record it without sensitive HTML."""

    code = "FAILED"


class UnsafeURL(FetchError):
    code = "INVALID_SOURCE_URL"


class SourceBlocked(FetchError):
    code = "SOURCE_BLOCKED"


class RateLimited(FetchError):
    code = "RATE_LIMITED"


class SourceUnavailable(FetchError):
    code = "SOURCE_UNAVAILABLE"


class ParserStructureChanged(FetchError):
    code = "PARSER_STRUCTURE_CHANGED"


@dataclass(frozen=True)
class ClientSettings:
    # Use the slower end of the owner's approved 3-5 second interval.
    min_interval_seconds: float = 5.0
    timeout_seconds: float = 15.0
    max_html_bytes: int = 2_000_000
    max_cards: int = 100
    max_card_chars: int = 12_000
    # All VPS processes using this adapter MUST share the same lock file.
    limiter_file: Path = field(default_factory=lambda: Path("/tmp/shrot47-kolesa-rate-limit.lock"))
    # These are *candidate* selectors, not verified against the live site.
    card_selectors: tuple[str, ...] = ("article[data-id]", ".a-card", "article")

    def __post_init__(self) -> None:
        if self.min_interval_seconds < 3.0:
            raise ValueError("Rate limit must be >= 3 seconds")
        if self.timeout_seconds <= 0 or self.max_html_bytes <= 0 or self.max_cards <= 0:
            raise ValueError("Timeout and size/card limits must be positive")
        if self.max_card_chars < 1 or not self.card_selectors:
            raise ValueError("Card text limit and selectors are required")


def validate_kolesa_url(url: str) -> str:
    """Allow only HTTPS on Kolesa's exact approved hosts, without credentials/ports."""
    parts = urlsplit(url)
    if (
        parts.scheme != "https"
        or parts.hostname not in ALLOWED_HOSTS
        or parts.username is not None
        or parts.password is not None
        or parts.port not in (None, 443)
    ):
        raise UnsafeURL("Expected an HTTPS URL on kolesa.kz")
    if not parts.path.startswith("/"):
        raise UnsafeURL("Expected absolute search URL path")
    # Ignore fragment; keep query arguments from the owner's supplied URL.
    return urlunsplit((parts.scheme, parts.netloc, parts.path, parts.query, ""))


class FileRateLimiter:
    """Cross-process minimum interval on one Linux host/shared mounted lock file.

    Uses flock + persisted UTC timestamp to avoid resetting limits on process
    restarts. Not distributed across different machines/containers without a
    shared volume. On multiple hosts use a distributed reservation service.
    """

    def __init__(self, path: Path, min_interval_seconds: float):
        if min_interval_seconds < 3.0:
            raise ValueError("Rate limit must be >= 3 seconds")
        self.path = Path(path)
        self.interval = min_interval_seconds

    def wait_for_slot(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.path.open("a+", encoding="ascii") as state:
            fcntl.flock(state.fileno(), fcntl.LOCK_EX)
            try:
                state.seek(0)
                raw = state.read().strip()
                try:
                    last_request = float(raw) if raw else 0.0
                except ValueError:
                    # Fail closed on unexpected/corrupt limiter state.
                    raise FetchError("Rate limiter state is invalid") from None
                now = time.time()
                if last_request > now + 60:
                    raise FetchError("Rate limiter clock unexpectedly moved backwards")
                wait = max(0.0, last_request + self.interval - now)
                if wait:
                    time.sleep(wait)
                reserved_at = time.time()
                state.seek(0)
                state.truncate()
                state.write(f"{reserved_at:.6f}")
                state.flush()
                os.fsync(state.fileno())
            finally:
                fcntl.flock(state.fileno(), fcntl.LOCK_UN)

    async def acquire(self) -> None:
        # Do not block the event loop while sleeping on the file lock.
        await asyncio.to_thread(self.wait_for_slot)


@dataclass(frozen=True)
class RawListingCard:
    raw_text: str
    listing_url: str | None
    listing_id: str | None
    source_page_url: str
    selector: str
    truncated: bool = False


@dataclass(frozen=True)
class RawCardBatch:
    schema_version: str
    source: str
    status: str
    search_url: str
    fetched_at: str
    cards: tuple[RawListingCard, ...]

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


class RawCardConsumer(Protocol):
    async def consume_raw_cards(self, batch: RawCardBatch) -> Any:
        """Receive observations; implement matching/filtering outside the parser."""


class KolesaHtmlClient:
    """Fetch ONE owner-supplied search URL and extract raw visible card text."""

    def __init__(
        self,
        settings: ClientSettings | None = None,
        *,
        http_client: httpx.AsyncClient | None = None,
        limiter: FileRateLimiter | None = None,
    ) -> None:
        self.settings = settings or ClientSettings()
        self.limiter = limiter or FileRateLimiter(
            self.settings.limiter_file, self.settings.min_interval_seconds
        )
        self._owned_client = http_client is None
        self.http = http_client or httpx.AsyncClient(
            follow_redirects=False,
            trust_env=False,  # no hidden proxy from environment
            timeout=httpx.Timeout(self.settings.timeout_seconds),
            limits=httpx.Limits(max_connections=1, max_keepalive_connections=1),
        )

    async def __aenter__(self) -> KolesaHtmlClient:
        return self

    async def __aexit__(self, *_exc: object) -> None:
        if self._owned_client:
            await self.http.aclose()

    async def fetch_cards(self, search_url: str) -> RawCardBatch:
        url = validate_kolesa_url(search_url)
        # Every network request needs its own slot, including redirects.
        html, final_url = await self._fetch_html(url)
        cards = self._extract_cards(html, final_url)
        if not cards:
            raise ParserStructureChanged("No cards matched selectors; check site HTML")
        return RawCardBatch(
            schema_version=SCHEMA_VERSION,
            source="kolesa.kz",
            status="COMPLETED",
            search_url=search_url,
            fetched_at=datetime.now(timezone.utc).isoformat(),
            cards=tuple(cards),
        )

    async def fetch_and_forward(self, search_url: str, consumer: RawCardConsumer) -> Any:
        """Explicit handoff: no price parsing or compatibility logic here."""
        batch = await self.fetch_cards(search_url)
        return await consumer.consume_raw_cards(batch)

    async def _fetch_html(self, url: str) -> tuple[str, str]:
        headers = {
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/xhtml+xml",
            "Accept-Language": "ru,kk;q=0.9",
        }
        current = url
        for _ in range(3):  # initial request plus at most two allowed redirects
            await self.limiter.acquire()
            try:
                async with self.http.stream(
                    "GET", current, headers=headers, follow_redirects=False
                ) as response:
                    if response.status_code == 429:
                        raise RateLimited("Source returned HTTP 429; no retries")
                    if response.status_code in (401, 403):
                        raise SourceBlocked(f"Source returned HTTP {response.status_code}")
                    if response.is_redirect:
                        location = response.headers.get("location")
                        if not location:
                            raise SourceUnavailable("Redirect without Location")
                        current = validate_kolesa_url(urljoin(current, location))
                        continue
                    if response.status_code >= 400:
                        raise SourceUnavailable(f"Source returned HTTP {response.status_code}")
                    ctype = response.headers.get("content-type", "").lower()
                    if "text/html" not in ctype and "application/xhtml+xml" not in ctype:
                        raise SourceUnavailable("Response was not HTML")
                    data = bytearray()
                    async for chunk in response.aiter_bytes():
                        data.extend(chunk)
                        if len(data) > self.settings.max_html_bytes:
                            raise SourceUnavailable("HTML exceeded configured byte limit")
                    content = bytes(data).decode(response.encoding or "utf-8", errors="replace")
                    markers = ("cf-chl", "captcha", "verify you are human", "проверка браузера")
                    if any(marker in content.lower() for marker in markers):
                        raise SourceBlocked("Access challenge detected; stopping")
                    return content, current
            except (httpx.TimeoutException, httpx.TransportError) as exc:
                raise SourceUnavailable(f"Network error: {type(exc).__name__}") from exc
        raise SourceUnavailable("Exceeded maximum redirects")

    def _extract_cards(self, html: str, page_url: str) -> list[RawListingCard]:
        soup = BeautifulSoup(html, "html.parser")
        for contact in soup.select('a[href^="tel:" i], a[href^="mailto:" i]'):
            contact.decompose()
        cards: list[RawListingCard] = []
        seen_identifiers: set[tuple[str, str]] = set()
        for selector in self.settings.card_selectors:
            for node in soup.select(selector):
                raw_text = node.get_text(" ", strip=True)
                raw_text = re.sub(
                    r"(?<!\w)(?:(?:\+7|7|8)[\s.-]*)?\(?[67]\d{2}\)?[\s.-]*"
                    r"\d{3}[\s.-]*\d{2}[\s.-]*\d{2}(?!\w)",
                    "[REDACTED_CONTACT]", raw_text,
                )
                raw_text = re.sub(
                    r"[\w.+%-]+@[\w.-]+\.[a-zA-Z]{2,}",
                    "[REDACTED_CONTACT]", raw_text,
                )
                if not raw_text:
                    continue
                raw_id = node.get("data-id") or node.get("data-listing-id")
                listing_id = str(raw_id).strip() if raw_id else None
                link = node.select_one("a[href]")
                listing_url: str | None = None
                if link is not None:
                    try:
                        listing_url = validate_kolesa_url(urljoin(page_url, str(link["href"])))
                    except (UnsafeURL, ValueError):
                        # External / malformed hyperlinks are not followed.
                        pass
                fingerprint = (
                    ("id", listing_id) if listing_id is not None
                    else ("url", listing_url) if listing_url is not None
                    else ("text", raw_text)
                )
                if fingerprint in seen_identifiers:
                    continue
                seen_identifiers.add(fingerprint)
                cards.append(
                    RawListingCard(
                        raw_text=raw_text[:self.settings.max_card_chars],
                        listing_url=listing_url,
                        listing_id=listing_id,
                        source_page_url=page_url,
                        selector=selector,
                        truncated=len(raw_text) > self.settings.max_card_chars,
                    )
                )
                if len(cards) >= self.settings.max_cards:
                    return cards
        return cards


class JsonLinesConsumer:
    """Offline example consumer for integration tests, NOT pricing logic."""

    def __init__(self, output: Path):
        self.output = Path(output)

    async def consume_raw_cards(self, batch: RawCardBatch) -> int:
        self.output.parent.mkdir(parents=True, exist_ok=True)
        with self.output.open("a", encoding="utf-8") as stream:
            for card in batch.cards:
                stream.write(
                    json.dumps(
                        {"schema_version": batch.schema_version, "fetched_at": batch.fetched_at,
                         "source": batch.source, **asdict(card)},
                        ensure_ascii=False,
                    ) + "\n"
                )
        return len(batch.cards)
