# Game Deals Radar

Сайт показывает скидки Steam и Epic Games Store, обновляет их через Server-Sent Events, подтягивает оригинальные постеры игр и показывает доступность покупки в регионе РФ.

## Запуск

```bash
npm start
```

Откройте `http://localhost:3000`.

## Настройки

По умолчанию подключены:

- Steam Store API, список Specials.
- Epic Games public promotions endpoint, активные промо и бесплатные раздачи.

Дополнительные переменные:

```bash
set PORT=3000
set COUNTRY=RU
set LOCALE=ru-RU
set REFRESH_MS=60000
set MAX_STEAM_DEALS=1500
set STEAM_SEARCH_LIMIT=150
```

## Много скидок и поиск

Сервер загружает большой список скидок Steam через поиск Steam Specials. По умолчанию берется до `1500` скидок. Если нужно еще больше, увеличьте `MAX_STEAM_DEALS`, например `set MAX_STEAM_DEALS=3000`. Также при вводе текста в поиск сайт дополнительно спрашивает Steam по этому запросу и добавляет найденные скидки в список.
