"""Owner-only command-line entry point; no HTTP request without --authorized."""

from __future__ import annotations

import argparse
import asyncio
import sys
from pathlib import Path

from kolesa_client import FetchError, JsonLinesConsumer, KolesaHtmlClient, validate_kolesa_url


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Authorized SHROT47 Kolesa HTML reader")
    parser.add_argument("url", help="Owner-provided permitted Kolesa.kz search URL")
    parser.add_argument("--authorized", action="store_true", help="Confirm this request falls within your written authorization")
    parser.add_argument("--output", type=Path, default=Path("raw_cards.jsonl"))
    return parser


async def run(args: argparse.Namespace) -> int:
    if not args.authorized:
        print("No request sent. Explicit --authorized flag required.", file=sys.stderr)
        return 2
    try:
        url = validate_kolesa_url(args.url)
        async with KolesaHtmlClient() as client:
            count = await client.fetch_and_forward(url, JsonLinesConsumer(args.output))
        print(f"Delivered {count} raw cards to {args.output}")
        return 0
    except FetchError as exc:
        print(f"{exc.code}: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(run(build_parser().parse_args())))
