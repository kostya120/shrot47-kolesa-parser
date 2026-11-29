import asyncio
import tempfile
from pathlib import Path

import httpx
import pytest

from kolesa_client import (
    ClientSettings,
    FileRateLimiter,
    JsonLinesConsumer,
    KolesaHtmlClient,
    ParserStructureChanged,
    RateLimited,
    SourceBlocked,
    SourceUnavailable,
    UnsafeURL,
    validate_kolesa_url,
)

HTML = (Path(__file__).resolve().parent.parent / "fixtures/search_sample.html").read_text(encoding="utf-8")
SEARCH = "https://kolesa.kz/zapchasti/?q=generator"


class NoWaitLimiter:
    async def acquire(self):
        return None


@pytest.mark.parametrize("url", [
    "http://kolesa.kz/search", "https://evil.example/search",
    "https://kolesa.kz.evil.example/search", "https://user:pass@kolesa.kz/search",
    "https://kolesa.kz:1234/search", "https://127.0.0.1/search",
])
def test_rejects_untrusted_url(url):
    with pytest.raises(UnsafeURL):
        validate_kolesa_url(url)


def test_accepts_search_url():
    assert validate_kolesa_url(SEARCH) == SEARCH


def test_rejects_too_fast_rate_setting():
    with pytest.raises(ValueError):
        ClientSettings(min_interval_seconds=2)


def test_limiter_reserves_5_seconds_apart(monkeypatch, tmp_path):
    fake_now = [1000.0]
    sleeps = []
    monkeypatch.setattr("kolesa_client.time.time", lambda: fake_now[0])
    def fake_sleep(seconds):
        sleeps.append(seconds)
        fake_now[0] += seconds
    monkeypatch.setattr("kolesa_client.time.sleep", fake_sleep)
    limiter = FileRateLimiter(tmp_path / "rate.lock", 5.0)
    limiter.wait_for_slot()
    limiter.wait_for_slot()
    assert len(sleeps) == 1
    assert sleeps[0] == pytest.approx(5.0)


@pytest.mark.asyncio
async def test_extracts_raw_cards_and_delivers_to_consumer(tmp_path):
    observed = []
    def respond(request):
        observed.append(request)
        return httpx.Response(200, text=HTML, headers={"content-type": "text/html; charset=utf-8"})
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as http:
        client = KolesaHtmlClient(http_client=http, limiter=NoWaitLimiter())
        consumer = JsonLinesConsumer(tmp_path / "out.jsonl")
        count = await client.fetch_and_forward(SEARCH, consumer)
    assert count == 2  # exact duplicate ID, not a price-based filter
    assert observed[0].headers["user-agent"] == "SHROT47-PriceAgent/1.0"
    contents = (tmp_path / "out.jsonl").read_text(encoding="utf-8")
    assert "25 000 ₸" in contents and "Цена договорная" in contents
    assert "kolesa.raw-cards.v1" in contents
    assert "price_kzt" not in contents


@pytest.mark.asyncio
async def test_external_href_is_not_extracted():
    html = '<article><a href="https://evil.example/steal">Тормозной диск 8000 ₸</a></article>'
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _: httpx.Response(200, text=html, headers={"content-type":"text/html"}))) as http:
        batch = await KolesaHtmlClient(http_client=http, limiter=NoWaitLimiter()).fetch_cards(SEARCH)
    assert batch.cards[0].listing_url is None


@pytest.mark.asyncio
@pytest.mark.parametrize("status,error", [(403,SourceBlocked),(429,RateLimited),(503,SourceUnavailable)])
async def test_fails_closed_on_http_errors(status,error):
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _: httpx.Response(status))) as http:
        with pytest.raises(error):
            await KolesaHtmlClient(http_client=http, limiter=NoWaitLimiter()).fetch_cards(SEARCH)


@pytest.mark.asyncio
async def test_does_not_follow_external_redirect():
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _: httpx.Response(302,headers={"location":"https://evil.example/"}))) as http:
        with pytest.raises(UnsafeURL):
            await KolesaHtmlClient(http_client=http, limiter=NoWaitLimiter()).fetch_cards(SEARCH)


@pytest.mark.asyncio
async def test_internal_redirect_is_limited_and_rechecks():
    targets = []
    def respond(request):
        targets.append(str(request.url))
        if len(targets) == 1:
            return httpx.Response(302, headers={"location":"/zapchasti/?q=redirected"})
        return httpx.Response(200, text=HTML, headers={"content-type":"text/html"})
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as http:
        batch = await KolesaHtmlClient(http_client=http, limiter=NoWaitLimiter()).fetch_cards(SEARCH)
    assert len(targets) == 2
    assert batch.cards[0].source_page_url.endswith("q=redirected")


@pytest.mark.asyncio
async def test_challenge_stops_and_no_cards_fails():
    for html,error in [("<h1>CAPTCHA</h1>",SourceBlocked),("<html><h1>Empty</h1></html>",ParserStructureChanged)]:
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _, h=html: httpx.Response(200,text=h,headers={"content-type":"text/html"}))) as http:
            with pytest.raises(error):
                await KolesaHtmlClient(http_client=http, limiter=NoWaitLimiter()).fetch_cards(SEARCH)


@pytest.mark.asyncio
async def test_caps_html_size():
    html="<article>" + "x"*200 + "</article>"
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _: httpx.Response(200,text=html,headers={"content-type":"text/html"}))) as http:
        with pytest.raises(SourceUnavailable):
            await KolesaHtmlClient(ClientSettings(max_html_bytes=100),http_client=http,limiter=NoWaitLimiter()).fetch_cards(SEARCH)


@pytest.mark.asyncio
async def test_raw_text_truncation_is_explicit():
    html="<article>" + "x"*300 + "</article>"
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _: httpx.Response(200,text=html,headers={"content-type":"text/html"}))) as http:
        batch = await KolesaHtmlClient(ClientSettings(max_card_chars=100),http_client=http,limiter=NoWaitLimiter()).fetch_cards(SEARCH)
    assert batch.cards[0].truncated is True
    assert len(batch.cards[0].raw_text) == 100

@pytest.mark.asyncio
async def test_cli_requires_explicit_permission(tmp_path):
    from argparse import Namespace
    from cli import run
    assert await run(Namespace(url=SEARCH, authorized=False, output=tmp_path / "out.jsonl")) == 2
    assert not (tmp_path / "out.jsonl").exists()

@pytest.mark.asyncio
async def test_card_text_redacts_seller_contact(tmp_path):
    html = (
        '<div class="a-card"><a href="/a/show/1">Генератор</a>'
        '<span>12 500 ₸, +7 (701) 123-45-67, seller@example.invalid</span>'
        '<a href="tel:87011234567">Позвонить продавцу</a></div>'
    )
    transport = httpx.MockTransport(
        lambda _: httpx.Response(200, text=html, headers={"content-type": "text/html"})
    )
    output = tmp_path / "out.jsonl"
    async with httpx.AsyncClient(transport=transport) as http:
        client = KolesaHtmlClient(http_client=http, limiter=NoWaitLimiter())
        assert await client.fetch_and_forward(SEARCH, JsonLinesConsumer(output)) == 1
    text = output.read_text(encoding="utf-8")
    assert "12 500 ₸" in text
    assert "123-45-67" not in text
    assert "Позвонить продавцу" not in text
    assert "seller@example.invalid" not in text
