# Парсер публичных объявлений Kolesa.kz

Проект содержит CLI-парсер и локальный Streamlit-интерфейс для управления сбором и просмотра объявлений.

## Streamlit-интерфейс

Установка зависимостей:

```powershell
cd "C:\Users\Константин\OneDrive\Документы\Manus\2026-11-24\T4PAb7"
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r .\requirements.txt
```

Запуск:

```powershell
streamlit run .\app.py
```

После запуска Streamlit покажет адрес, обычно `http://localhost:8501`. В интерфейсе можно указать URL поиска Kolesa.kz, количество страниц и задержку, запустить сбор, отфильтровать результаты по городу, цене, году и названию, а затем скачать отфильтрованные CSV/JSON.

Если Windows блокирует активацию окружения PowerShell, можно запускать команды без активации:

```powershell
.\.venv\Scripts\python.exe -m pip install -r .\requirements.txt
.\.venv\Scripts\python.exe -m streamlit run .\app.py
```

## CLI-парсер

Одна страница:

```powershell
python .\kolesa_parser.py "https://kolesa.kz/cars/almaty/" --out-dir .\outputs
```

Несколько страниц с паузой 5 секунд:

```powershell
python .\kolesa_parser.py "https://kolesa.kz/cars/almaty/" --pages 3 --delay 5 --out-dir .\outputs
```

Для конкретного поиска сначала откройте фильтры на Kolesa.kz, настройте марку, город, цену и другие параметры, скопируйте URL страницы результатов и передайте его приложению или CLI-парсеру.

## Что собирается

- ID объявления;
- название;
- цена в тенге;
- город;
- год;
- пробег;
- описание;
- ссылка и изображение;
- исходная страница поиска.

## Ограничения

Парсер обращается только к обычным публичным HTML-страницам. Он не использует авторизацию, CAPTCHA, AJAX-маршруты, скрытые API или обход ограничений. Не запускайте его слишком часто и соблюдайте правила сайта и применимое законодательство. Если Kolesa.kz изменит HTML-разметку, потребуется обновить fallback-селекторы.
