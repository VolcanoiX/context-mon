# Настройки, CLI и FAQ

← [Назад к README](../README.md) · [Гид по панели и детекторам](panel-guide.md)

---

## Конфигурация (`context-mon.json`)

Все параметры меняются во вкладке **«Настройки»** панели **Context** и сразу применяются к панели, хукам и CLI. Файл настроек хранится здесь:

```text
%USERPROFILE%\.gemini\config\context-mon.json
```

*(Можно переопределить переменной окружения `CONTEXT_MON_CONFIG`.)*

| Ключ | По умолчанию | Описание |
|---|---|---|
| `thresholds.warnPercent` | `25` | Первый порог предупреждения (% от окна модели). |
| `thresholds.criticalPercent` | `30` | Критический порог (% от окна модели). |
| `thresholds.hysteresisPercent` | `3` | Гистерезис сброса (%) после `/compact`. |
| `detectors.heavyStepTokens` | `10000` | Прирост токенов за шаг для подсветки тяжёлого шага. |
| `detectors.errorLoopCount` | `3` | Число подряд идущих ошибок для детектора зацикливания. |
| `detectors.cacheMissMinContext` | `20000` | Минимальный контекст для отслеживания сброса кэша. |
| `detectors.cacheMissPrevMin` | `0.5` | Минимальный `Cache Hit` на прошлом шаге (`50%`). |
| `detectors.cacheMissDropBelow` | `0.2` | Порог падения `Cache Hit` (`20%`). |
| `notifications.windowsToast` | `true` | Системные уведомления Windows Toast. |
| `notifications.modelHintAtWarn` | `true` | Мягкая пауза модели на первом пороге (`25%`). |
| `notifications.modelHintAtCritical` | `true` | Подсказка модели предложить `/compact` / Handoff на `30%`. |
| `notifications.modelHintOnErrorLoop` | `true` | Подсказка модели сменить стратегию при цикле ошибок. |
| `fileGuard.enabled` | `true` | Контроль больших файлов и модульности. |
| `fileGuard.enforceReadLimit` | `true` | Авто-ограничение диапазона `read_file` под `maxReadTokens`. |
| `fileGuard.autoSplit` | `false` | `true` — автоматически давать модели инструкцию `/modular-split`; `false` — ручной запуск по кнопке или команде. |
| `fileGuard.maxFileTokens` | `3500` | Порог модульности файла проекта (~300–350 строк кода). |
| `fileGuard.maxReadTokens` | `3500` | Максимальный бюджет токенов на один вызов `read_file`. |
| `fileGuard.excludePatterns` | `node_modules`, `*.jsonl`, `*.log`, lock-файлы и др. | Исключения сканера (в дополнение к `.gitignore` проекта). |
| `costTracking.enabled` | `true` | Вкладка «Расход» и мини-строка стоимости в «Обзоре». |
| `costTracking.modelPricing` | см. `config.default.json` | Тарифы `input` / `cacheRead` / `output` (USD за 1M токенов). |
| `modelWindows` | см. `config.default.json` | Словарь паспортных окон по имени/префиксу модели. |

### Паспортные окна моделей по умолчанию
- **Gemini 1.5 / 2.0 / 2.5 / 3 / 4**, **GPT-4.1:** `1 000 000`
- **GPT-5:** `400 000`
- **Claude (3 / Sonnet 4 / Opus 4), o3, o4:** `200 000`
- **GPT-4o:** `128 000`
- **Остальные (`default`):** `200 000` (отмечается как `est.`)

---

## Управление через чат и CLI

### Скиллы и слэш-команды
- **Скилл `context-monitor`:** *«Покажи статус контекста»*, *«Поменяй пороги context-mon на 20% и 35%»*.
- **`/handoff`:** собирает компактный `HANDOFF.md` и открывает новый чистый чат.
- **`/modular-split`:** сканирует проект с учётом `.gitignore`, предлагает план модульного разделения больших файлов, обновляет документацию проекта и проверяет результат тестами и сканером.

### Команды CLI (`scripts/cli.js`)

```powershell
# Полный отчёт или JSON по текущей сессии
node scripts/cli.js status
node scripts/cli.js status --json

# Топ пожирателей контекста
node scripts/cli.js top --limit 10

# Расход токенов и эквивалент стоимости API (сессия / 5ч / сегодня / 7д / 30д)
node scripts/cli.js usage
node scripts/cli.js usage --period 7d --json

# Сканирование проекта на большие файлы (0 токенов модели)
node scripts/cli.js scan --dir .
node scripts/cli.js scan --dir . --limit 3000 --json

# Генерация HANDOFF.md и (опционально) открытие нового чата
node scripts/cli.js handoff --title "Этап 2" --notes "Готово API"
node scripts/cli.js handoff --file .\HANDOFF.md --title "Этап 2" --open-chat

# Конфигурация и тест уведомлений
node scripts/cli.js config
node scripts/cli.js config --init
node scripts/cli.js test-toast
```

Дополнительные флаги для `status` / `top` / `handoff`: `--conversation-id <id>`, `--transcript <path>`, `--model <name>`.

---

## Частые вопросы

**Не приходят уведомления Windows Toast — что проверить?**
1. Нажмите **«Тест Toast»** в панели (или выполните `node scripts/cli.js test-toast`).
2. Проверьте, что в **Настройках** включён *«Системные уведомления Windows (Toast)»*.
3. Убедитесь, что в Windows не активна «Фокусировка» и разрешены уведомления от PowerShell.
4. Для отключения Toast в скриптах/тестах используйте `CONTEXT_MON_DISABLE_TOAST=1`.

**Рядом с размером окна написано `est.` — что это значит?**
Имя модели не найдено в `modelWindows`, используется безопасное значение `200k`. Добавьте префикс модели в `modelWindows` в `context-mon.json` (например, `"my-model": 500000`).

**Модель остановилась на 25% — можно отключить?**
Да: во вкладке **«Настройки»** снимите *«Мягкая пауза модели на первом пороге»* (или задайте `notifications.modelHintAtWarn: false`).

**После обновления в панели остался старый интерфейс**
Запустите `.\scripts\install.ps1` (скрипт сам перезапустит sidecar) и один раз переоткройте вкладку панели **Context**.
