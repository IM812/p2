# Telegram Parser Control Center

Админ-панель и постоянный обработчик, которые читают сообщения из Telegram-чатов от имени пользовательских аккаунтов (MTProto), фильтруют их, прогоняют через две независимые AI-проверки и создают заявки.

## Архитектура

```
 Браузер ──HTTPS──▶ Next.js (Vercel)             Telegram Worker (VPS, постоянный процесс)
                    ├ app/(console)/*  страницы   ├ worker/telegram.ts  GramJS: вход, чаты, NewMessage
                    ├ /api/rpc/<method> Backend   ├ worker/index.ts     команды, очередь, heartbeat
                    ├ /api/auth         вход      └ lib/pipeline/*      фильтр → AI №1 → AI №2 → заявка
                    └ /api/health       проверка          │
                              │                           │
                              └──────── PostgreSQL ───────┘
                       (данные, очередь сообщений, команды worker_commands, heartbeat)
```

- **Панель никогда не подключается к Telegram сама.** Действия («получить код», «войти», «обновить чаты», «отключить») записываются в `worker_commands`, о них сразу сообщается через `pg_notify`, и Worker их выполняет. Статус аккаунта панель читает из базы.
- **Сессии Telegram** хранятся только в базе, зашифрованные AES-256-GCM ключом `SESSION_ENCRYPTION_KEY`. Ключ есть только у Worker: веб-сервер и браузер сессии не видят. Код из SMS и пароль 2FA удаляются из `payload` команды сразу после обработки.
- **Мониторинг работает без открытой вкладки**: это делает Worker. На Vercel постоянное прослушивание невозможно (функции живут недолго), поэтому Worker — отдельный процесс на VPS.

### Конвейер обработки (`lib/pipeline/process.ts`)

1. **Приём** (Worker): сообщение из активного чата сохраняется в `incoming_messages`. Ключ уникальности `(chat_id, telegram_message_id)`, поэтому повторы и переподключения не создают дублей. Сообщение попадает в очередь `processing_results`.
2. **Фильтр**: правила категории из БД применяются в порядке стоп-слова → обязательные → ключевые; привязанные к чату правила действуют только в своём чате. Затем проверяются дубликат текста в окне `dedupeWindowHours` и лимит `maxPerChatPerDay`. Не прошедшее фильтр сообщение в AI не отправляется.
3. **AI №1 (квалификация)**: промпт категории, ответ по схеме `{relevant, confidence, reason}`. Прохождение — `relevant && confidence ≥ minConfidence`.
4. **AI №2 (маршрут)**: запускается только после AI №1, это отдельный промпт и отдельный вызов. Допустимы только `private` или `chat`, при любом другом значении заявка не создаётся.
5. **Заявка**: `applications.message_id` уникален, так что повторная обработка вернёт существующую заявку.

Результат каждого этапа сохраняется сразу. Повторная попытка продолжает с первого незавершённого этапа и не повторяет оплаченный AI-вызов. Ошибки провайдера дают до 3 попыток с экспоненциальной паузой, ошибки конфигурации (нет промпта или ключа) — немедленный отказ без повторов. Всё пишется в журнал `system_events`.

## Переменные окружения

Полный список с пояснениями — в `.env.example`.

| Переменная | Vercel (панель) | VPS (Worker) |
|---|---|---|
| `DATABASE_URL` | да | да |
| `DATABASE_SSL_SERVERNAME` | если в `DATABASE_URL` указан IP | то же |
| `ADMIN_LOGIN`, `ADMIN_PASSWORD` | да (пароль от 6 символов) | — |
| `DATABASE_URL_UNPOOLED` | — | рекомендуется (прямое подключение без пулера) |
| `TELEGRAM_API_ID`, `TELEGRAM_API_HASH` | — | да, с https://my.telegram.org |
| `SESSION_ENCRYPTION_KEY` | — | да |
| `AI_GATEWAY_API_KEY` | не нужен (на Vercel работает OIDC) | да |
| `TELEGRAM_PROXY` | — | необязательно: прокси по умолчанию для аккаунтов без своего |

Без нужных переменных система не имитирует работу, а показывает конкретную ошибку: панель — «База данных не подключена…», Worker — «Telegram API не настроен…», «AI-провайдер не настроен…».

## Запуск

### 1. База данных

Подойдёт любой PostgreSQL 13+ (Timeweb Cloud, Neon, Supabase, RDS, свой сервер). База создаётся с нуля: старые данные из Django не переносятся, `pnpm db:migrate` создаёт всю структуру (аккаунты, чаты, категории, фильтры, промпты, сообщения, заявки, журнал).

```bash
pnpm install
DATABASE_URL=postgres://... pnpm db:migrate     # применяет db/migrations/*.sql, повторный запуск безопасен
```

**Timeweb Cloud.** Корневой сертификат Timeweb уже встроен в код (`lib/server/certs/timeweb-cloud-ca.ts`), скачивать его не нужно. Сертификат сервера проверяется полностью, как при `verify-full`, и на Vercel, и на VPS. Укажите адрес базы любым из двух способов:

```
# по имени хоста из панели Timeweb (вида xxxxxxxx.twc1.net) — проверка включается сама
DATABASE_URL=postgresql://gen_user:ПАРОЛЬ@xxxxxxxx.twc1.net:5432/default_db

# или по IP — тогда нужно назвать имя хоста, на которое выписан сертификат
DATABASE_URL=postgresql://gen_user:ПАРОЛЬ@185.207.65.207:5432/default_db
DATABASE_SSL_SERVERNAME=xxxxxxxx.twc1.net
```

Спецсимволы в пароле (`: $ ) = @ #` и т.п.) в URL нужно кодировать: `:` → `%3A`, `$` → `%24`, `)` → `%29`, `=` → `%3D`, `@` → `%40`, `#` → `%23`.

Как подключается код:
- **Шифрование.** К удалённой базе без шифрования он не подключается никогда, кроме явного `sslmode=disable`. Если сертификат проверить нельзя, соединение всё равно шифруется, а `/api/health` и лог `[db] TLS: …` об этом предупреждают.
- **Защита от зависаний.** Запрос, выполняющийся дольше 60 секунд (`DATABASE_STATEMENT_TIMEOUT_MS`), и транзакция, брошенная открытой дольше минуты, обрываются на стороне сервера. Так они не держат блокировки и соединения.
- **Имена подключений.** В `pg_stat_activity` подключения видны как `tg-panel`, `tg-worker` и `tg-migrate`.
- **Индексы.** У всех внешних ключей есть индексы (миграция `003`), поэтому удаление аккаунтов и чистка старых сообщений не перебирают таблицы целиком.

Если в Timeweb включён список разрешённых IP, откройте доступ и для Vercel. У функций Vercel нет постоянных адресов.

### Прокси MTProto

Аккаунты работают как полноценные юзерботы (сессия MTProto через GramJS). Подключение к Telegram можно пустить через прокси:

- **У каждого аккаунта свой прокси**: поле при добавлении аккаунта или «Аккаунт → Настройки → Прокси MTProto». После смены Worker сам переподключит аккаунт через новый прокси.
- **Прокси по умолчанию**: `TELEGRAM_PROXY` в `.env` Worker. Его используют аккаунты без своего прокси.
- Форматы: `tg://proxy?server=…&port=…&secret=…`, `https://t.me/proxy?…`, `socks5://логин:пароль@хост:порт`.
- Секреты Fake TLS (`ee…`) GramJS не поддерживает. Такая ссылка отклоняется сразу с понятной ошибкой. Нужен обычный секрет или секрет `dd…` (например, `mtg`/`MTProxy` без режима TLS).
- Если прокси задан, но не работает или ссылка некорректна, аккаунт **не** переключается на прямое подключение: показывается ошибка, IP сервера не раскрывается.
- В панель возвращается только «MTProxy · хост:порт», секрет хранится только в базе.

#### Где брать прокси

| Задача | Чем закрыть |
| --- | --- |
| Telegram на VPS в РФ (например, Timeweb) тормозит или режется | [tg-ws-proxy](https://github.com/Flowseal/tg-ws-proxy) на том же VPS — схема ниже |
| Разные IP для разных аккаунтов, чтобы Telegram не связывал их между собой | платные SOCKS5-прокси (лучше мобильные или резидентные), свой у каждого аккаунта |
| Свой MTProxy на зарубежном сервере | `mtg` или официальный MTProxy, режим **без** Fake TLS (секрет `dd…`) |

**tg-ws-proxy не скрывает IP.** Он заворачивает MTProto в WebSocket до собственных доменов Telegram (`kws*.web.telegram.org`). Так обходится замедление, но Telegram видит IP сервера, и у всех аккаунтов он один. Публичные MTProxy из каналов использовать не стоит: их владелец видит, когда и с какого IP подключается аккаунт, а такие прокси часто попадают в чёрные списки Telegram.

**tg-ws-proxy рядом с Worker.** С этим проектом его совместимость проверена: `dd`-секрет и протокол abridged, GramJS подключается через него.

```bash
sudo git clone https://github.com/Flowseal/tg-ws-proxy /opt/tg-ws-proxy
cd /opt/tg-ws-proxy
sudo python3 -m venv .venv
sudo .venv/bin/pip install cryptography certifi "httpx[http2]"
echo "TG_WS_PROXY_SECRET=$(openssl rand -hex 16)" | sudo tee secret.env
sudo chown -R tgworker:tgworker /opt/tg-ws-proxy && sudo chmod 600 secret.env

sudo cp /opt/telegram-parser/deploy/tg-ws-proxy.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now tg-ws-proxy
journalctl -u tg-ws-proxy -n 30 | grep 'tg://proxy'   # готовая ссылка с dd-секретом
```

Затем укажите эту ссылку в `.env` Worker и перезапустите его:

```
TELEGRAM_PROXY=tg://proxy?server=127.0.0.1&port=1443&secret=ddСЕКРЕТ_ИЗ_secret.env
```

Прокси слушает только `127.0.0.1`. Не открывайте порт 1443 наружу, иначе им смогут пользоваться посторонние. Если у аккаунта задан свой SOCKS5, он работает напрямую через него, а не через tg-ws-proxy.

### 2. Веб-панель (Vercel)

1. В Project Settings → Environment Variables задайте `DATABASE_URL`, `ADMIN_LOGIN` и `ADMIN_PASSWORD`.
2. Опубликуйте проект (кнопка Publish в v0 или `git push`).
3. Откройте `/api/health`: `database.ok` должно быть `true`. `worker.ok` станет `true` после шага 3.

Локально: `cp .env.example .env`, заполните значения, затем `pnpm dev`.

### 3. Telegram Worker на VPS

**Быстрая установка одной командой** (чистый Ubuntu 22.04/24.04 или Debian 12, 1 ГБ RAM достаточно). Нужен GitHub-токен с правом чтения репозитория (Fine-grained token → Contents: Read-only):

```bash
curl -fsSL -H "Authorization: token <GITHUB_TOKEN>" \
  https://raw.githubusercontent.com/IM812/parser/main/deploy/install.sh | sudo GITHUB_TOKEN=<GITHUB_TOKEN> bash
```

Скрипт ставит Node.js, код и службы, спросит `DATABASE_URL`, `SESSION_ENCRYPTION_KEY` (те же, что в Vercel) и ключ AI Gateway. Дальше Worker работает без остановок: systemd перезапускает его через 3 секунды после любого сбоя и никогда не сдаётся, после перезагрузки VPS он стартует сам, а таймер `telegram-worker-update` раз в 5 минут подтягивает новый код из `main`. Пока VPS недоступен, обработку подхватывает cron на Vercel.

Ручная установка — ниже. Нужен Node.js 22+ и pnpm.

```bash
sudo useradd --system --create-home --home-dir /opt/telegram-parser tgworker
sudo -u tgworker git clone <repo-url> /opt/telegram-parser
cd /opt/telegram-parser
sudo -u tgworker pnpm install --frozen-lockfile
sudo -u tgworker cp .env.example .env && sudo -u tgworker nano .env   # DATABASE_URL, TELEGRAM_*, SESSION_ENCRYPTION_KEY, AI_GATEWAY_API_KEY
sudo -u tgworker pnpm worker                                         # проверочный запуск в консоли, Ctrl+C для остановки

sudo cp deploy/telegram-worker.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now telegram-worker
journalctl -u telegram-worker -f                                     # логи
```

Запускайте **ровно один** Worker. Второй экземпляр завершится сам: защита работает через advisory lock и heartbeat. Обновление: `git pull && pnpm install && pnpm db:migrate && sudo systemctl restart telegram-worker`.

### 4. Первый реальный тест

1. Войдите в панель (`ADMIN_LOGIN` / `ADMIN_PASSWORD`). Слева должно быть «Worker онлайн».
2. **Категории** → создайте категорию, добавьте ключевые слова в **Фильтрах**, отредактируйте оба промпта в **Промптах** и активируйте категорию.
3. **Аккаунты → Добавить аккаунт** → номер → код из Telegram → пароль 2FA, если включён. После входа Worker сам загрузит список чатов.
4. **Чаты** → назначьте чату категорию и включите мониторинг.
5. Напишите в этот чат подходящее сообщение с другого аккаунта. Через несколько секунд оно появится в **Заявках** (или в «Все сообщения» с причиной отклонения), а этапы обработки будут в карточке сообщения.

## Команды

| Команда | Назначение |
|---|---|
| `pnpm dev` / `pnpm build` / `pnpm start` | веб-панель |
| `pnpm worker` / `pnpm worker:dev` | Telegram Worker (обычный / с перезапуском при изменениях) |
| `pnpm db:migrate` | миграции базы |
| `pnpm test` | автотесты (Vitest) |
| `pnpm typecheck` | проверка типов |

## Тесты

`pnpm test` прогоняет 57 тестов:

- `tests/telegram-proxy.test.ts` — разбор ссылок MTProxy/SOCKS, отказ от Fake TLS, приоритет прокси аккаунта, запрет тихого перехода на прямое подключение.

- `tests/filter-engine.test.ts` — порядок правил, режимы совпадения, ё/е, правила отдельных чатов.
- `tests/pipeline.test.ts` — последовательность двух AI-этапов, отказ без вызова AI, порог уверенности, недопустимый маршрут, повторы и возобновление без повторного AI №1, идемпотентность заявок, дубликаты и лимиты.
- `tests/db.integration.test.ts` — **настоящий PostgreSQL** (PGlite через wire-протокол и драйвер `pg`): миграция, API категорий, аккаунтов и чатов, полный путь «сообщение → заявка», защита от дублей, статистика, сохранность данных после перезапуска пула.
- `tests/telegram-errors.test.ts` — обработка ошибок Telegram: неверный номер, истёкший вход, отозванная сессия, повреждённое шифрование.
- `tests/security.test.ts` — шифрование сессий, подпись и отзыв токенов администратора, отказ API без пароля или сессии.

AI-провайдер и Telegram в тестах заменены управляемыми заглушками. Проверку на реальном аккаунте выполняйте по разделу «Первый реальный тест».

## Ограничения

- Пока Worker был выключен, GramJS не догружает пропущенные сообщения: обрабатываются только сообщения, пришедшие при работающем Worker.
- Если Worker перезапустился во время входа (между кодом и паролем), код нужно запросить заново.
- Автоматическая отправка ответов в ЛС или чат не реализована: сейчас определяется маршрут и создаётся заявка.
