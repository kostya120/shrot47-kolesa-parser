from __future__ import annotations

import json
import sys
from dataclasses import asdict
from pathlib import Path

import pandas as pd
import streamlit as st

APP_DIR = Path(__file__).resolve().parent
DEFAULT_OUT_DIR = APP_DIR / "outputs" / "streamlit"

# Make the sibling parser importable when Streamlit is started from any folder.
sys.path.insert(0, str(APP_DIR))
from kolesa_parser import (  # noqa: E402
    Listing,
    UnsafeURL,
    fetch,
    is_allowed_kolesa_url,
    parse_page,
    set_page,
    write_outputs,
)


st.set_page_config(page_title="Kolesa.kz Parser", page_icon="🚗", layout="wide")

st.title("Парсер объявлений Kolesa.kz")
st.caption("Локальный интерфейс для сбора публичных объявлений и просмотра результатов")

with st.sidebar:
    st.header("Параметры сбора")
    url = st.text_input(
        "URL страницы поиска",
        value="https://kolesa.kz/cars/karaganda/",
        help="Скопируйте URL после применения фильтров на Kolesa.kz.",
    )
    pages = st.number_input("Количество страниц", min_value=1, max_value=100, value=1, step=1)
    delay = st.number_input(
        "Пауза между страницами, сек.",
        min_value=1.0,
        max_value=120.0,
        value=5.0,
        step=1.0,
    )
    page_param = st.text_input("Параметр страницы", value="page")
    out_dir = st.text_input("Папка результатов", value=str(DEFAULT_OUT_DIR))
    start = st.button("Запустить сбор", type="primary", use_container_width=True)


def output_directory(raw: str) -> Path:
    """Keep Streamlit writes inside the project's outputs folder."""
    root = (APP_DIR / "outputs").resolve()
    candidate = Path(raw).expanduser()
    if not candidate.is_absolute():
        candidate = root / candidate
    resolved = candidate.resolve()
    if resolved != root and root not in resolved.parents:
        raise UnsafeURL("Папка результатов должна оставаться внутри outputs")
    return resolved


def run_collection(start_url: str, page_count: int, pause: float, parameter: str) -> list[Listing]:
    collected: list[Listing] = []
    seen: set[str] = set()
    progress = st.progress(0, text="Подготовка...")
    status = st.empty()
    for number in range(1, page_count + 1):
        page_url = set_page(start_url, number, parameter)
        status.info(f"Страница {number} из {page_count}: {page_url}")
        try:
            html = fetch(page_url)
            items = parse_page(html, page_url)
        except Exception as exc:
            st.warning(f"Страница {number} не обработана: {exc}")
            items = []
        for item in items:
            key = item.url or item.listing_id
            if key and key not in seen:
                collected.append(item)
                seen.add(key)
        progress.progress(number / page_count, text=f"Собрано объявлений: {len(collected)}")
        if number < page_count:
            import time
            time.sleep(pause)
    status.success(f"Сбор завершён. Уникальных объявлений: {len(collected)}")
    progress.empty()
    return collected


if start:
    if not is_allowed_kolesa_url(url):
        st.error("Разрешены только HTTPS-адреса kolesa.kz и www.kolesa.kz, без логина и пароля в ссылке.")
    else:
        try:
            target = output_directory(out_dir)
        except UnsafeURL as exc:
            st.error(str(exc))
        else:
            with st.spinner("Собираю публичные страницы..."):
                listings = run_collection(url, int(pages), float(delay), page_param.strip() or "page")
                write_outputs(listings, target)
            st.session_state["listings"] = [asdict(item) for item in listings]
            st.session_state["last_output_dir"] = str(target)


def load_existing() -> list[dict]:
    candidates = [
        Path(st.session_state.get("last_output_dir", "")) / "kolesa_listings.json",
        DEFAULT_OUT_DIR / "kolesa_listings.json",
        APP_DIR / "outputs" / "kolesa_listings.json",
    ]
    for candidate in candidates:
        if candidate and candidate.exists():
            try:
                return json.loads(candidate.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
    return []


records = st.session_state.get("listings") or load_existing()
if not records:
    st.info("Результатов пока нет. Укажите URL слева и нажмите «Запустить сбор».")
    st.stop()

df = pd.DataFrame(records)

st.subheader("Обзор")
metric_cols = st.columns(4)
metric_cols[0].metric("Объявлений", len(df))
metric_cols[1].metric("Городов", int(df["city"].replace("", pd.NA).nunique()))
price_numeric = pd.to_numeric(df["price_kzt"], errors="coerce")
metric_cols[2].metric("Средняя цена", f"{price_numeric.mean():,.0f} ₸" if price_numeric.notna().any() else "—")
year_numeric = pd.to_numeric(df["year"], errors="coerce")
metric_cols[3].metric("Средний год", f"{year_numeric.mean():.0f}" if year_numeric.notna().any() else "—")

st.subheader("Фильтры")
filter_cols = st.columns(4)
city_options = [x for x in sorted(df["city"].dropna().astype(str).unique()) if x]
selected_city = filter_cols[0].selectbox("Город", ["Все"] + city_options)
min_price = int(price_numeric.min()) if price_numeric.notna().any() else 0
max_price = int(price_numeric.max()) if price_numeric.notna().any() else 0
price_range = filter_cols[1].slider("Цена, ₸", min_value=0, max_value=max(max_price, 1), value=(min_price, max_price))
years = [int(x) for x in year_numeric.dropna().astype(int).unique()]
year_range = filter_cols[2].slider("Год", min_value=min(years) if years else 1900, max_value=max(years) if years else 2030, value=(min(years) if years else 1900, max(years) if years else 2030))
search = filter_cols[3].text_input("Поиск по названию", placeholder="Toyota, BMW...")

filtered = df.copy()
if selected_city != "Все":
    filtered = filtered[filtered["city"] == selected_city]
filtered_prices = pd.to_numeric(filtered["price_kzt"], errors="coerce")
filtered = filtered[(filtered_prices.isna()) | ((filtered_prices >= price_range[0]) & (filtered_prices <= price_range[1]))]
filtered_years = pd.to_numeric(filtered["year"], errors="coerce")
filtered = filtered[(filtered_years.isna()) | ((filtered_years >= year_range[0]) & (filtered_years <= year_range[1]))]
if search:
    filtered = filtered[filtered["title"].fillna("").str.contains(search, case=False, na=False)]

st.caption(f"Показано {len(filtered)} из {len(df)}")
columns = ["listing_id", "title", "price_kzt", "city", "year", "mileage_km", "url"]
st.dataframe(filtered[[c for c in columns if c in filtered.columns]], use_container_width=True, hide_index=True)

st.subheader("Скачать результаты")
download_cols = st.columns(2)
csv_bytes = filtered.to_csv(index=False).encode("utf-8-sig")
json_bytes = filtered.to_json(orient="records", force_ascii=False, indent=2).encode("utf-8")
download_cols[0].download_button("Скачать CSV", csv_bytes, "kolesa_filtered.csv", "text/csv", use_container_width=True)
download_cols[1].download_button("Скачать JSON", json_bytes, "kolesa_filtered.json", "application/json", use_container_width=True)

if "last_output_dir" in st.session_state:
    st.caption(f"Полная выгрузка сохранена локально в: {st.session_state['last_output_dir']}")
