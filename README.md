# Context Monitor (`context-mon`)

Лёгкий плагин для **Antigravity**, который в реальном времени отслеживает заполнение контекстного окна текущей сессии, эффективность prompt-кэша, «пожирателей контекста», расход токенов и большие файлы проекта.

Работает на **чистом Node.js** (`0` внешних зависимостей) и **не тратит контекст модели на MCP-схемы** — метрики считаются локально из `transcript.jsonl`.

## Документация

- [Гид по панели, детекторам и Handoff](docs/panel-guide.md) — обзор вкладок панели `Context`, алерты, авто-лимит чтения, `/modular-split` и Умный Handoff.
- [Настройки, CLI и FAQ](docs/configuration-and-cli.md) — все ключи `context-mon.json`, окна моделей, команды `cli.js` и ответы на частые вопросы.

---

## Установка, обновление и удаление

### Требования
- **Antigravity** (Windows)
- **Node.js** (рекомендуется v18+, проверялось на v25)

### Установка или обновление
Выполните из корня репозитория `context-mon` в PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

Скрипт синхронизирует runtime-файлы (без `test/` и `.git/`) в `%USERPROFILE%\.gemini\config\plugins\context-mon` и перезапускает работающий sidecar-процесс панели.

> **Почему копирование, а не symlink?** На Windows загрузчик плагинов Antigravity пропускает Directory Junctions и держит watcher на папке плагина, поэтому `install.ps1` обновляет файлы на месте.

### Активация в Antigravity
1. Откройте **Plugins Manager** и убедитесь, что **Context Monitor (`context-mon`)** включён.
2. Откройте боковую панель **Context** в списке дополнительных панелей.

### Удаление
Удаляет только копию в `%USERPROFILE%\.gemini\config\plugins\context-mon` (репозиторий и `%USERPROFILE%\.gemini\config\context-mon.json` сохраняются):

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\uninstall.ps1
```

---

## Быстрый старт

После установки плагин работает сразу в **трёх режимах**:

1. **Боковая панель `Context`** — живой дашборд текущей сессии (обновление каждые 2 сек, автосинхронизация темы Antigravity, вкладки **Обзор**, **Расход**, **Настройки**).
2. **Хуки и детекторы** — автоматические уведомления (Windows Toast + мягкие подсказки модели на `25%` / `30%`, циклы ошибок, лимит `read_file` и контроль больших файлов).
3. **Слэш-команды и CLI** — `/handoff` (перенос в новый чат), `/modular-split` (анализ и модульная разбивка больших файлов), скилл `context-monitor` и терминальный `node scripts/cli.js`.

---

## Структура плагина

```text
context-mon/
├── plugin.json                     # Манифест плагина Antigravity
├── hooks.json                      # Регистрация PreInvocation / PostInvocation / PreToolUse / PostToolUse
├── config.default.json             # Пороги, детекторы, fileGuard, окна и тарифы моделей
├── README.md                       # Обзор, установка и структура
├── docs/
│   ├── panel-guide.md              # Подробный гид по панели, детекторам и Handoff
│   └── configuration-and-cli.md    # Конфигурация, CLI-команды и FAQ
├── assets/logo.svg                 # Иконка плагина
├── hooks/
│   ├── on-invocation.js            # PreInvocation / PostInvocation (пороги, кэш, ошибки, fileGuard)
│   ├── on-pre-tool.js              # PreToolUse для read_file (авто-лимит чанка по токенам)
│   └── on-post-tool.js             # PostToolUse (цикл ошибок + живой контроль размера файлов)
├── lib/
│   ├── config.js                   # Единый конфиг и окна моделей
│   ├── gitignore.js                # Парсер правил .gitignore (root и вложенные)
│   ├── file-guard-paths.js         # Конфиг fileGuard, оценка токенов, glob и фильтры путей
│   ├── file-guard-scan.js          # Сканер workspace, очистка и live-сверка состояния fileGuard
│   ├── file-guard.js               # Инспекция файлов, read_file guard и реэкспорты fileGuard
│   ├── transcript-tools.js         # Разбор tool_calls и извлечение затронутых файлов
│   ├── transcript.js               # Парсер transcript.jsonl, метрики, /compact и прогноз
│   ├── detectors.js                # Логика порогов, гистерезиса, Cache Miss, Error Loop, FileGuard
│   ├── state.js                    # Атомарное хранение состояния алертов сессии
│   ├── format-cli.js               # Форматирование отчётов CLI (status / usage / scan)
│   ├── format.js                   # Форматирование подсказок хуков, Toast и реэкспорты CLI
│   ├── usage.js                    # Учёт расхода токенов и стоимости по тарифам API
│   ├── handoff.js                  # Генерация HANDOFF.md и вызов ConversationService
│   └── notify.js                   # Фоновая отправка Windows Toast (WinRT PowerShell)
├── sidecars/context_panel/         # Нативная боковая панель (AUX_PANE)
│   ├── sidecar.json                # Манифест sidecar-виджета
│   ├── main.mjs                    # HTTP/UI сервер (sidecar_sdk) + сборка views/*.html
│   ├── api.mjs                     # Снимки status/usage + live-сверка fileGuard с диском
│   ├── api/
│   │   ├── discovery.mjs           # Поиск чатов, hot-reload lib/* и контроль версий UI
│   │   └── actions.mjs             # Конфиг, Handoff, тест Toast и запуск /modular-split
│   ├── index.html                  # Каркас панели (подключает views/, styles/, ui/)
│   ├── views/                      # HTML-шаблоны вкладок (overview, usage, settings)
│   ├── styles/                     # Модульные стили (base, overview, tabs)
│   ├── ui/                         # Клиентские модули (core, widgets, overview, usage, settings)
│   └── app.js                      # Точка входа UI (поллинг, вкладки, действия)
├── skills/
│   ├── context-monitor/SKILL.md    # Скилл управления монитором из чата
│   ├── handoff/SKILL.md            # Слэш-команда /handoff
│   └── modular-split/SKILL.md      # Слэш-команда /modular-split
├── scripts/
│   ├── cli.js                      # CLI-интерфейс (status, top, usage, scan, handoff, config)
│   ├── install.ps1                 # Установка / обновление плагина и рестарт sidecar
│   └── uninstall.ps1               # Удаление установленной копии
└── test/                           # Автотесты (node:test)
```

---

## Тестирование и проверка модульности

```powershell
# Автотесты (встроенный node:test)
node --test

# Проверка, что все файлы проекта укладываются в бюджет токенов (по умолчанию 3 500)
node scripts/cli.js scan --dir .
```
