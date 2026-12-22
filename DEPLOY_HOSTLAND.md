# Деплой Service Center App — Hostland (шаред-хостинг)

> Отдельная инструкция для реального окружения прод-сервера. Основной `DEPLOY.md`
> (Apache + mod_php) остаётся нетронутым и к этому серверу **не применяется**.

**Факты окружения (зафиксированы разведкой 2026-08-15):**

| Параметр | Значение |
|---|---|
| Хостинг | Hostland, шаред, AlmaLinux 8.10 |
| Веб | Apache (SAPI `apache2handler`, PHP 8.1.34) **за nginx-прокси** (`Server: nginx`) |
| CLI PHP | 5.3.29 — `init_db.php`/`smoke_test.php` из CLI запускать **нельзя** |
| Расширения web-PHP | pdo_sqlite, gd, mbstring, fileinfo, imagick, curl, session, json — всё есть |
| `.htaccess` | Apache-синтаксис поддерживается: `Require all denied` работает (403) |
| `php_flag` в `.htaccess` | **НЕ РАБОТАЕТ — даёт HTTP 500.** Корневой `.htaccess` с `php_flag` на этот сервер НЕ класть |
| SSH | только по ключу: алиас `hostland` (`~/.ssh/config`, ключ `~/.ssh/hermes_hostland`) → `host1882970@serv18.hostland.ru:1024`, sudo нет. Пароль НЕ используется. Детали и восстановление ключа — §0 |
| URL приложения | https://scapp.domenforjob.ru/ (с 2026-11-28; техдомен host1882970.hostland.pro не используется) |
| Почта | Для геопрокси контакт проекта задаёт владелец: `<E-MAIL_ВЛАДЕЛЬЦА>` (§13.3) |
| Каталог сайта | `~/domenforjob.ru/htdocs/scapp` — docroot сайта `scapp.domenforjob.ru` (с 2026-11-28). Прежний `~/host1882970.hostland.pro/htdocs/www` НЕ обслуживается (техдомен недействителен): там осталась устаревшая копия V9 с БД по 28.11 — туда не выкладывать (факт 22.12.2026: проба-гейт там даёт ложный PASS) |
| Запись веб-сервера | через ACL (`host1882970_1` = веб-юзер); `data/`, `images/` доступны на запись |
| БД | SQLite `data/app.db`, инициализируется локально на PHP 8.3 и заливается готовой (CLI на хостинге — 5.3) |
| sqlite3 CLI | есть (3.26) — для бэкапов |
| Стартовые пароли | admin/supervisor_zone0/supervisor_zone1 = `changeme` — сменить после деплоя (раздел 7) |

---

## 0. Доступ по SSH (только ключ, без пароля — 2026-12-22)

- Подключение только через алиас: `ssh -o BatchMode=yes hostland '<команда>'`, `scp -o BatchMode=yes <файл> hostland:/home/host1882970/`. Алиас в `~/.ssh/config` VPS: `serv18.hostland.ru:1024`, пользователь `host1882970`, `IdentityFile ~/.ssh/hermes_hostland`, `IdentitiesOnly yes`. Без алиаса — «Too many authentication failures». Пароль хостинга не нужен и не запрашивать.
- Ключ `~/.ssh/hermes_hostland` (ed25519, `SHA256:zQbq5HLNpEdtxNZobAmpDpnzdvcDXdvBY8hPWM3aWfA`); на сервере строка с опциями `from="138.124.68.206",no-port-forwarding,no-agent-forwarding,no-X11-forwarding,pty,user-rc` — работает только с IP VPS.
- **НЕ переключать «Доступ по SSH» в панели Hostland**: переключение переписывает `~/.ssh/authorized_keys` на сервере (остаётся только RSA-ключ веб-терминала панели `host1882970@serv18.hostland.ru`) и сбрасывает пароль аккаунта → `Permission denied`. Раздела «SSH-ключи» в панели нет.
- Если ключ слетел — панель → «FTP/Файлы» → «SSH» → «Открыть SSH клиент» → вставить команду (бэкап + добавление строки, идемпотентно):

```bash
mkdir -p ~/.ssh && chmod 700 ~/.ssh && touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys && cp ~/.ssh/authorized_keys ~/.ssh/authorized_keys.bak-$(date +%Y%m%d-%H%M) && { grep -qF 'AAAAC3NzaC1lZDI1NTE5AAAAIHjdVUV/ShVigg4Ai8v8+xbPRBU1sual/L/tXW04nmfv' ~/.ssh/authorized_keys || echo 'from="138.124.68.206",no-port-forwarding,no-agent-forwarding,no-X11-forwarding,pty,user-rc ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHjdVUV/ShVigg4Ai8v8+xbPRBU1sual/L/tXW04nmfv hermes-agent' >> ~/.ssh/authorized_keys; } && ssh-keygen -lf ~/.ssh/authorized_keys && stat -c '%a %n' ~ ~/.ssh ~/.ssh/authorized_keys && getent passwd host1882970 | cut -d: -f7
```

  Затем с VPS: `ssh -o BatchMode=yes hostland 'id; echo $SHELL'` → `uid=7188(host1882970)`, `/bin/bash`.

## 1. Что кладём на хостинг (состав Hostland-пакета)

Пакет собирается по **явному allowlist** (раздел 2). Каталоги целиком (`tar … api data images …`) не архивируем.

```
www/
├── index.html          # фронтенд (vanilla JS, монолит) — БЕЗ вшитых данных сотрудников
├── upload.php          # корневой делегат загрузки фото -> api/upload.php
├── api/
│   ├── *.php           # backend (PHP 8.1-совместимый), КРОМЕ smoke_test.php, init_db.php,
│   │                   #   seed_positions.php, debug_token.php и ВСЕХ тестов `*_test.php`
│   │                   #   (tasks_test.php, tasks_n8n_test.php и будущие — исключаются по шаблону)
│   ├── .htaccess
│   └── schema.sql      # нужен db.php для миграций (от веба закрывается в HF-2)
├── js/                 # ТОЛЬКО файлы, подключённые в index.html через <script src>
│                       #   (на 2026-12-06: js/storage.js, js/trips.js, js/tasks.js, js/tasks_matrix.js,
│                       #    js/transport.js, js/vendor/leaflet/leaflet.js, js/transport_geo_round.js,
│                       #    js/transport_map.js, js/transport_registry.js, js/transport_directory.js,
│                       #    js/transport_form.js).
│                       #   Список JS АВТОМАТИЧЕСКИЙ: шаг 2 раздела 2 берёт его из index.html,
│                       #   поэтому новый подключённый скрипт попадёт в пакет сам, а текст выше
│                       #   — лишь снимок на дату. js/test_*.js не кладём.
│                       #   V10: CSS (leaflet.css) и картинки Leaflet попадают через шаг 2a и
│                       #   явную строку в шаге 4 (не через <script src>)
├── data/
│   ├── .htaccess       # Require all denied — ЗАЩИТА БД (работает, проверено)
│   └── holidays/*.json
└── images/
    └── .htaccess       # запрет исполнения PHP в папке фото
```

**НЕ кладём:** `data/app.db` (БД не входит в пакет — см. ниже), `docs/`, `api/E8_SYNC.md`,
`test_*` (корневые и `js/test_*`), `api/*_test.php`, `n8n/` (экспорты workflow и их код),
`scripts/`, `reports/`, `staff_project/`, корневой `.htaccess`
(php_flag → 500), `DEPLOY.md`, `css/`, `QA_REPORT.md`.

> **БД.** `data/app.db` в пакет не входит — ни при первой выкладке, ни при обновлении.
> При самой первой выкладке (на сервере ещё нет БД) БД инициализируется локально
> (`php api/init_db.php` на PHP 8.3 в staging-копии) и заливается **отдельным** `scp` в `$WWW/data/`;
> при обновлении живую `data/app.db` на проде не трогаем (раздел 4).

## 2. Сборка пакета (на машине разработчика, PHP 8.3)

Собирать из чистого дерева нужной ветки/коммита (корень репозитория). Корневой `.htaccess`
в пакет не попадает: он не входит в allowlist.

```bash
set -euo pipefail
cd /home/hermes/service-center-app          # корень репозитория (или worktree нужной ветки)
OUT=/home/hermes/sc-hostland-deploy.tar.gz

# Шаг 1. Guard ПДн. exit != 0 -> сборку ПРЕРВАТЬ (set -e), пакет не создавать.
bash scripts/check_no_pii.sh            # по умолчанию: index.html js api

# Шаг 2. JS — только реально подключённые в index.html (<script src>), без внешних URL.
JS=$(grep -oP '<script[^>]+src="\K[^"]+' index.html | grep -vE '^(https?:)?//')

# Шаг 2a. Локальные CSS с rel="stylesheet" (href до или после rel), без внешних URL.
CSS=$(grep -oP '<link\s+(?=[^>]*\brel="stylesheet")[^>]*\bhref="\K[^"]+' index.html | grep -E '^(js|css)/[A-Za-z0-9_./-]+\.css$')

# Шаг 3. api/*.php, кроме служебных/отладочных (списком) и ВСЕХ тестов `*_test.php` (шаблоном:
#        новый тест не попадёт в пакет, даже если про него забыли).
API=$(ls api/*.php | grep -vE '^api/(smoke_test|init_db|seed_positions|debug_token)\.php$|_test\.php$')

# Шаг 4. Явный allowlist (никаких каталогов целиком).
#   V10: добавлены $CSS (leaflet.css), Leaflet-картинки и лицензия (они не попадают через $JS).
tar -czf "$OUT" \
  index.html upload.php \
  $JS \
  $CSS \
  $API api/.htaccess api/schema.sql \
  js/vendor/leaflet/LICENSE js/vendor/leaflet/images/*.png \
  data/.htaccess data/holidays/*.json \
  images/.htaccess

# Шаг 5. Приложить список содержимого и убедиться, что запрещённого в пакете нет.
tar -tzf "$OUT" | sort | tee /home/hermes/sc-hostland-deploy.lst
if tar -tzf "$OUT" | grep -E '^(docs/|scripts/|reports/|staff_project/|n8n/|data/app\.db|test_|js/test_|api/(E8_SYNC\.md|smoke_test\.php|init_db\.php|seed_positions\.php|debug_token\.php)$|^\.htaccess$)|_test\.php$'; then
  echo "ЗАПРЕЩЁННЫЕ ФАЙЛЫ В ПАКЕТЕ — выкладку остановить" >&2; rm -f "$OUT"; exit 1
fi
```

> Список `tar -tzf … | sort` каждой сборки прикладывается к отчёту о выкладке.
> Шаг 1 проверяет исходники; результат на проде проверяется отдельно (раздел 10).

## 3. Самая первая выкладка на Hostland — только если БД на сервере ещё нет

Если `data/app.db` уже есть, этот раздел **не применять**: обновление кода — по §4,
раздельные бэкапы кода и БД — по §13.7. Если БД ещё нет, но в каталоге уже лежит код,
сохранить только код по §13.7 (шаг `.backup` пропустить: БД отсутствует).

Пакет передать на сервер, распаковать во временный каталог и выложить код по §4,
с соблюдением R1-01/R1-02 (не менять права `data/`, `images/`, `static/`, не копировать
`images/.htaccess`). Только при этой первой выкладке отдельно загрузить
инициализированную БД в `$WWW/data/app.db`: в пакет она не входит. Проверить
доступ web-PHP к БД и сохранность ACL по §4. Не заменять уже существующую БД.

## 4. Обновление приложения (когда код изменится)

Живую `data/app.db` НЕ перезаписывать (пакет её и не содержит). Порядок:

**Шаг −1 (FIN-3, только для E12R-1–3 + V10): обязательная проба-гейт.** В окно
выкладки, после команды владельца «Деплой», но до изменения файлов и любых запросов,
способных запустить миграцию, снять на сервере md5 шести файлов и `schema_version`
по §13.7. Продолжать только при 6/6 совпадениях с V9 `1616e8d` и версии `14`.
Версия `13`, любой несовпавший md5 или иное неожиданное состояние — **СТОП, не выкладывать**;
также СТОП, если md5 отдаваемого `/` не равен md5 `index.html` в `$WWW` — каталог не обслуживается
(22.12.2026: в старом каталоге `host1882970.hostland.pro/htdocs/www` проба дала PASS, сайт
обслуживается из `domenforjob.ru/htdocs/scapp`; пакет ушёл не туда, пришлось возвращать по §13.7);
зафиксировать результат и передать владельцу на решение. При PASS выполнить шаг 0,
затем использовать раздельные бэкапы кода и БД из §13.7 вместо одного бэкапа БД
в шаге 1; шаг 1a сохранить. Не переходить к шагу 2 без проверенных бэкапов.

```bash
WWW=~/domenforjob.ru/htdocs/scapp

# 0. Снимок ACL ДО выкладки (R1-01): data/ и images/ принадлежат веб-юзеру/имеют его ACL.
getfacl -p $WWW/data $WWW/images | tee ~/acl-before.txt

# 1. Бэкап БД ПЕРЕД выкладкой (абсолютный путь, каталог backups должен существовать).
mkdir -p /home/host1882970/backups
sqlite3 $WWW/data/app.db ".backup '/home/host1882970/backups/app-$(date +%F-%H%M).db'"
ls -l /home/host1882970/backups | tail -3        # убедиться, что копия создана и не пуста
# 1a. V7: вложения задач — каталог data/task_files (создаёт сам PHP при первой загрузке, владелец — веб-пользователь).
#     Пакет его не содержит и не трогает; бэкап — копией (если каталог уже есть). Вручную НЕ создавать и НЕ chmod:
#     каталог, созданный SSH-пользователем, может оказаться без права записи для веб-пользователя.
[ -d $WWW/data/task_files ] && tar -czf /home/host1882970/backups/task_files-$(date +%F-%H%M).tar.gz -C $WWW/data task_files

# 2. Распаковать пакет во временный каталог и скопировать в $WWW.
mkdir -p /tmp/scnew && tar -xzf ~/sc-hostland-deploy.tar.gz -C /tmp/scnew
cp -a /tmp/scnew/api /tmp/scnew/index.html /tmp/scnew/js /tmp/scnew/upload.php $WWW/
cp -a /tmp/scnew/data/.htaccess /tmp/scnew/data/holidays $WWW/data/ 2>/dev/null
# images/.htaccess на прод НЕ копировать (R1-02): в нём php_flag -> на Hostland даёт HTTP 500
# для всех /images/*. Файл в репозитории не меняется; проверка фото — строка /images/ в разделе 10.
rm -rf /tmp/scnew ~/sc-hostland-deploy.tar.gz

# 3. Удалить с прода устаревшие/служебные файлы (F-02). `cp -a` их не удаляет сам.
cd $WWW
rm -f  api/smoke_test.php api/debug_token.php api/init_db.php api/seed_positions.php api/E8_SYNC.md
rm -f  api/*_test.php                         # тесты по шаблону: tasks_test.php, tasks_n8n_test.php, transport_*_test.php и любые будущие *_test.php
rm -rf docs
rm -f  js/test_*.js test_*.php test_*.sh      # тестовые файлы, если есть
# (api/schema.sql остаётся: нужен db.php для миграций; закрывается от веба в HF-2)

# 4. Права (R1-01): chmod ТОЛЬКО для кодовых каталогов и двух файлов. Без -R.
#    data/, images/, static/ и data/app.db НЕ трогать: в images/ лежат фото веб-юзера
#    (chmod -> Operation not permitted), chmod на data/ может пересчитать ACL-маску
#    и отнять у веб-юзера запись в data/app.db.
find api data/holidays js -type d -exec chmod 755 {} +
find api data/holidays js -type f -exec chmod 644 {} +
chmod 644 index.html upload.php

# 5. Снимок ACL ПОСЛЕ выкладки и сравнение с шагом 0: различий быть не должно.
getfacl -p $WWW/data $WWW/images > ~/acl-after.txt
diff ~/acl-before.txt ~/acl-after.txt && echo "OK   ACL data/images не изменились" || echo "FAIL: ACL изменились"

# 6. Служебные файлы удалены (R2-01): каждый должен отдавать 403 или 404.
BASE=https://scapp.domenforjob.ru
for p in /api/debug_token.php /api/smoke_test.php /api/init_db.php /api/seed_positions.php \
         /api/tasks_test.php /api/tasks_n8n_test.php \
         /api/E8_SYNC.md /docs/API_DOCUMENTATION.json; do
  code=$(curl -sI -o /dev/null -w '%{http_code}' "$BASE$p")
  case $code in 403|404) echo "OK   $p -> $code";; *) echo "FAIL $p -> $code (ожидалось 403|404)";; esac
done
```

Чек-лист §4: (1) `acl-before.txt` снят до распаковки; (2) `images/.htaccess` не скопирован;
(3) `chmod` выполнен только на `api`, `data/holidays`, `js`, `index.html`, `upload.php`;
(4) `diff` ACL пуст; (5) `curl -I` по 8 путям шага 6 — только 403/404; (6) запись работает:
логин и сохранение данных в приложении (проверяет, что у веб-юзера сохранилась запись в `data/app.db`);
(7) выполнен раздел 10.

После обновления — обязательно раздел 10 «Проверка после выкладки».

## 5. Проверка после деплоя (только веб — CLI-тесты недоступны)

> Анонимная матрица проверок с ожидаемыми кодами (обязательна после каждой выкладки) — раздел 10.

```bash
BASE=https://scapp.domenforjob.ru
JAR=/tmp/jar.$$
# 1. Логин
curl -s -c $JAR -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"<НОВЫЙ ПАРОЛЬ>"}' $BASE/api/login.php
# 2. Состояние
curl -s -b $JAR $BASE/api/load.php | head -c 200
# 3. ЗАЩИТА БД (ожидаем 403)
curl -s -o /dev/null -w '%{http_code}\n' $BASE/data/app.db
# 4. Anon-защита (ожидаем 401)
curl -s -o /dev/null -w '%{http_code}\n' $BASE/api/load.php
# 5. Фронтенд
curl -s -o /dev/null -w '%{http_code}\n' $BASE/
rm -f $JAR
```

## 6. Бэкапы на Hostland

CLI-скрипты cron на шареде недоступны, но есть панель Hostland → «Планировщик (cron)».
Настройте ежедневное задание (веб-интерфейс панели или поддержка Hostland):

```
sqlite3 /home/host1882970/domenforjob.ru/htdocs/scapp/data/app.db \
  ".backup '/home/host1882970/backups/app-$(date +\%F).db'"
```

> `$(date)` и `%` в панели экранируйте по её правилам. Хранить 30 последних копий:
> `find /home/host1882970/backups -name 'app-*.db' -mtime +30 -delete`.
> Альтернатива: раздел «Резервные копии» в панели Hostland (делает снапшот всего хостинга).

## 7. Первый вход и смена паролей (КРИТИЧНО)

1. Открыть `https://scapp.domenforjob.ru/` → войти `admin / changeme`
2. F12 → Console:
```js
fetch('/api/change_password.php', {
  method: 'POST',
  headers: {'Content-Type': 'application/json'},
  credentials: 'same-origin',
  body: JSON.stringify({currentPassword: 'changeme', newPassword: 'НОВЫЙ_ПАРОЛЬ_12+'})
}).then(r => r.json()).then(console.log)  // {success: true}
```
3. Повторить для `supervisor_zone0` и `supervisor_zone1`
4. SSH-пароль хостинга: деплой идёт по ключу (§0), пароль не нужен; если пароль где-либо вводился/передавался (чат, панель) — сменить в панели

> Способы авторизации не изменились (2026-11-28).

## 8. External API token

Токен печатается при локальной инициализации БД (шаг 2) — сохранить в менеджер паролей.
Узнать текущий можно на сервере:
```bash
sqlite3 ~/domenforjob.ru/htdocs/scapp/data/app.db \
  "SELECT value FROM meta WHERE key='external_api_token';"
```
Использование: `Authorization: Bearer <токен>` → `api/vacation_import.php`.

## 9. Известные ограничения этого окружения

- **HTTPS на собственном домене.** С 2026-11-28 приложение работает по HTTPS на `scapp.domenforjob.ru`. Способы авторизации не изменились.
- **CLI PHP 5.3** — smoke/init только через веб или с машины разработчика.
- **php_flag/.htaccess-директивы PHP** не поддерживаются (500) — настройки PHP только через панель.
- **`.user.ini`** можно попробовать для PHP-настроек (проверить в панели), но display_errors обычно уже выключен у Hostland.
- Техдомен `host1882970.hostland.pro` с 2026-11-28 не используется: приложение переехало на `scapp.domenforjob.ru` (факт от владельца).

## 10. Проверка после выкладки (анонимные curl, без cookie)

Выполняется сразу после каждой выкладки (§3/§4). Любое отклонение от ожидания — выкладка
не принята, разбираться до закрытия окна работ.

| URL | Ожидание |
|---|---|
| `/` | 200, и `curl -s … \| bash scripts/check_no_pii.sh -` находит 0 совпадений (exit 0) |
| `/api/holidays.php` | 401 |
| `/api/smoke_test.php` | 403 или 404 |
| `/api/init_db.php` | 403 или 404 |
| `/api/seed_positions.php` | 403 или 404 |
| `/api/tasks.php` (без сессии) | 401 |
| `/api/tasks_test.php` | 403 или 404 |
| `/api/tasks_n8n_test.php` | 403 или 404 |
| `/api/debug_token.php` | 403 или 404 (файла нет; 403 даёт `FilesMatch` в `api/.htaccess` — факт выкладки T1 2026-11-11) |
| `/api/schema.sql` | 403 |
| `/docs/API_DOCUMENTATION.json` | 404 |
| `/api/E8_SYNC.md` | 403 или 404 |
| `/images/<существующее фото>` | 200 (проверка, что `images/.htaccess` с `php_flag` не даёт 500, R1-02) |
| `/api/session.php` | 200, без заголовка `X-Powered-By` |
| `/data/app.db` | 403 |
| `/api/task_files.php?limits=1` (без сессии) | 401 (V7) |
| `/api/task_files_lib.php` | 403 или 404 (библиотека, не точка входа) |
| `/api/task_files_test.php` | 403 или 404 |
| `/data/task_files/.htaccess` | 403 или 404 (каталог вложений закрыт) |

```bash
BASE=https://scapp.domenforjob.ru
chk() { # chk <path> <regex ожидаемых кодов>
  code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE$1")
  if echo "$code" | grep -Eq "^($2)$"; then echo "OK   $1 -> $code"; else echo "FAIL $1 -> $code (ожидалось $2)"; fi
}
chk /                              200
chk /api/holidays.php              401
chk /api/smoke_test.php            '403|404'
chk /api/init_db.php               '403|404'
chk /api/seed_positions.php        '403|404'
chk /api/tasks.php                 401              # без сессии (блок «Задачи»)
chk /api/tasks_test.php            '403|404'        # тесты на прод не выкладываются
chk /api/tasks_n8n_test.php        '403|404'
chk /api/debug_token.php           '403|404'
chk /api/schema.sql                403
chk /docs/API_DOCUMENTATION.json   404
chk /api/E8_SYNC.md                '403|404'
# фото: подставить реальное имя существующего файла из images/ (ls $WWW/images | head)
chk /images/<существующее-фото>    200
chk /api/session.php               200
chk /data/app.db                   403
chk '/api/task_files.php?limits=1' 401              # V7: вложения без сессии
chk /api/task_files_lib.php        '403|404'
chk /api/task_files_test.php       '403|404'
chk /data/task_files/.htaccess     '403|404'        # прямой доступ к вложениям закрыт
# заголовок X-Powered-By на session.php: ожидаем пустой вывод
curl -sI $BASE/api/session.php | grep -i '^x-powered-by' && echo "FAIL: X-Powered-By присутствует" || echo "OK   X-Powered-By отсутствует"
# ПДн в отдаваемом анонимно index.html: ожидаем exit 0
curl -s $BASE/ | bash scripts/check_no_pii.sh - && echo "OK   / без ПДн" || echo "FAIL: ПДн в /"
```

> `scripts/check_no_pii.sh -` читает stdin; при совпадении печатает только номера строк
> (`<stdin>:N`), сами значения не выводятся. Скрипт выполняется на машине разработчика
> (в пакет и на прод он не попадает).
>
> Часть ожиданий (`/api/holidays.php` → 401, `/api/schema.sql` → 403, `/api/session.php`
> без `X-Powered-By`, 404 на `debug_token.php`) обеспечивается изменениями HF-2; до его выкладки
> эти строки матрицы могут не выполняться — это ожидаемо, но фиксируется в отчёте о выкладке.

## 11. Смена токена робота после хотфикса

Выполняет **владелец по SSH**. Значения токенов в чат, логи и файлы не выводить.

```bash
sqlite3 ~/domenforjob.ru/htdocs/scapp/data/app.db \
  "DELETE FROM meta WHERE key='rpa_relay_token';"
```

Токен робота пересоздаётся лениво при `?action=reveal` (теперь только admin); новое значение
владелец передаёт роботу штатным способом.

Токен импорта (`external_api_token`) **не меняется** — решение владельца 2026-10-26:
внешняя система принадлежит владельцу. Утечки нет: `debug_token.php` показывал 16 из 64
hex-символов, оставшиеся 48 (192 бита) не подбираются.

## 12. n8n на проде (вариант A, решение владельца 2026-11-10)

В варианте A n8n на проде **не подключается**. Переменные окружения `TASKS_VALIDATE_WEBHOOK_URL`,
`TASKS_RECHECK_WEBHOOK_URL`, `TASKS_N8N_WEBHOOK_SECRET` на Hostland **НЕ задаются** — блок «Задачи»
работает в чистом PHP-режиме: правила FR-10 считает `api/tasks_rules.php`, `check_state` всегда `ok`,
перепроверка pending не запускается, внешние вызовы не выполняются. Каталог `n8n/` (экспорты workflow)
в пакет не входит (раздел 2).

Подключение n8n к проду — отдельным решением владельца. Для справки (при таком решении): таймаут
проверки при сохранении (`tasks-validate`) — 3 с, фоновой перепроверки (`tasks-recheck`) — 10 с;
вызов дольше 10 с пишется в `error_log` строкой `tasks n8n ANOMALY workflow=… ms=… reason=…`
(`reports/TASKS_BLOCK/T1-9_REPORT.md`).

## 13. Модуль «Транспорт» (V10)

Полная спека модуля — `reports/V10/PLAN.md`, контракт API — `reports/V10/specs/CONTRACT.md`.

### 13.1 Миграция схемы v14 → v16 (как применяется на проде)

Проба дала `13` — **СТОП** (см. пробу-гейт в §13.7); миграция 13→16 для этого релиза не репетировалась.

**`Database::getInstance()` только подключается (`api/db.php:64-70`) и НЕ запускает миграцию.**
`migrate()` вызывается **явно** в начале отдельных эндпоинтов (`api/db.php:118`, вызовы — например
`api/load.php:32`, `api/save.php:67`, `api/tasks.php:939`, `api/holidays.php:32`,
`api/transport_journal.php:122`, `api/transport_vehicles.php:536`, `api/transport_geo.php:788`,
`api/transport_requests.php:384`, `api/transport_assignments.php:515`, `api/transport_board.php:437`).
Первый HTTP-запрос сам по себе НЕ триггерит миграцию — например, `load.php` ставит `require_auth`
(`api/load.php:25`) ДО `$db->migrate()` (`api/load.php:32`), аноним получает 401, но версия остаётся
старой; `holidays.php` вызывает `$db->migrate()` (`api/holidays.php:32`) ДО `require_admin`
(`api/holidays.php:40`) — здесь миграция уже произошла (HTTP 401, но `schema_version = 16`).
Проверено локально на копии БД через `php -S 127.0.0.1:$PORT` + `SC_APP_DB=<копия>`:
`holidays.php` без сессии → версия 14→16, 9 транспортных таблиц + 3 триггера + `task_reminders`
+ 2 индекса, `integrity_check=ok`, существующие таблицы не изменились, повторный запрос — no-op.

Механизм (`api/db.php:118-157`): `Database::migrate()` читает `meta.schema_version`, сравнивает с
`SCHEMA_VERSION = 16` (`api/db.php:39`) и, если текущая < целевой:

1. Выполняет `api/schema.sql` целиком (`CREATE TABLE IF NOT EXISTS` — идемпотентно).
2. Вызывает `applyIncrementalMigrations($current)` — цепочка `ALTER TABLE` и `CREATE TABLE`
   под проверками `IF NOT EXISTS` / `PRAGMA table_info`.
3. Записывает `meta.schema_version = 16`.

Для v14→v15 (`api/db.php:414-421`, `createTransportSchemaV15()` `api/db.php:466-589`):
создаются 9 таблиц, индексы и 3 триггера журнала `transport_journal` (append-only).
Для v15→v16 (`api/db.php:422-449`): таблица `task_reminders` + 2 индекса.
Свежую версию схемы проверяют дважды: перед выкладкой пробой-гейтом (§13.7, ожидается `14`),
после выкладки — по командам ниже на сервере (ожидается `16`).

**Таблицы и объекты, создаваемые v15:**

| Таблицы | Индексы | Триггеры |
|---|---|---|
| `transport_bases`, `vehicles`, `transport_driver_pool`, `transport_requests`, `transport_assignments`, `assignment_crew`, `assignment_stops`, `geo_cache`, `transport_journal` | `idx_vehicles_base`, `idx_transport_requests_display_no` (UNIQUE), `idx_transport_requests_status`, `idx_transport_requests_created_by`, `idx_transport_requests_external`, `idx_transport_assignments_vehicle`, `idx_transport_assignments_driver`, `idx_transport_assignments_request`, `idx_assignment_crew_employee`, `idx_transport_journal_ts`, `idx_transport_journal_entity` | `trg_transport_journal_no_update`, `trg_transport_journal_no_delete`, `trg_transport_journal_no_replace` |

**Как проверить после обновления** (SSH, только чтение):
```bash
WWW=~/domenforjob.ru/htdocs/scapp
sqlite3 -readonly $WWW/data/app.db "SELECT value FROM meta WHERE key='schema_version';"
# Ожидание: 16
sqlite3 -readonly $WWW/data/app.db "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'transport%' ORDER BY name;"
# Ожидание: transport_assignments, transport_bases, transport_driver_pool, transport_journal, transport_requests
sqlite3 -readonly $WWW/data/app.db "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('vehicles','assignment_crew','assignment_stops','geo_cache') ORDER BY name;"
# Ожидание: assignment_crew, assignment_stops, geo_cache, vehicles
sqlite3 -readonly $WWW/data/app.db "SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'trg_transport%' ORDER BY name;"
# Ожидание: trg_transport_journal_no_delete, trg_transport_journal_no_replace, trg_transport_journal_no_update
```

**При сбое миграции:** web-PHP бросит исключение, пользователь увидит ошибку. Действия:
1. Проверить `error_log` веб-сервера.
2. Если нужен откат БД, остановить запись и получить явное одобрение владельца: `.restore` теряет записи после бэкапа (см. §13.7).
3. Восстановить предыдущий код из `tar`-бэкапа (§13.7).
4. Разбирать причину сбоя (обычно — неожиданная схема: проверить `schema_version` в бэкапе).

### 13.2 Allowlist новых файлов

Файлы модуля «Транспорт», добавляемые к пакету (все попадают автоматически через обновлённую
команду сборки в разделе 2):

| Категория | Файлы | Как попадает |
|---|---|---|
| PHP API | `api/transport_lib.php`, `api/transport_vehicles.php`, `api/transport_requests.php`, `api/transport_assignments.php`, `api/transport_warnings.php`, `api/transport_board.php`, `api/transport_journal.php`, `api/transport_geo.php` | через `$API` (шаг 3) |
| JS фронтенд | `js/transport.js`, `js/transport_form.js`, `js/transport_map.js`, `js/transport_geo_round.js`, `js/transport_registry.js`, `js/transport_directory.js` | через `$JS` (шаг 2) |
| Leaflet JS | `js/vendor/leaflet/leaflet.js` | через `$JS` (шаг 2) |
| Leaflet CSS | `js/vendor/leaflet/leaflet.css` | через `$CSS` (шаг 2a) |
| Leaflet images | `js/vendor/leaflet/images/*.png` (5 файлов) | явно в шаге 4 |
| Leaflet LICENSE | `js/vendor/leaflet/LICENSE` | явно в шаге 4 |

**НЕ попадают (и не должны):** `api/transport_db_test.php`, `api/transport_test.php`,
`api/transport_geo_test.php`, `api/transport_board_test.php` — исключаются шаблоном `*_test.php`;
`scripts/transport_geo_fake_upstream.php`, `scripts/transport_geo_round_cases.json`,
`scripts/test_transport_*.js` — каталог `scripts/` не в allowlist;
`data/transport_geo.config.php` — создаётся владельцем на сервере (§13.3), в git и пакет не входит.

### 13.3 Конфиг геопрокси `data/transport_geo.config.php`

Файл **не входит в пакет и не хранится в git** (`.gitignore`). Создаётся **вручную владельцем
на сервере** перед первым использованием карты.

**Формат:** PHP-файл, возвращающий массив (`return [...]`). Образец:
`reports/V10/T7_transport_geo.config.example.php`.

**Создание на сервере:**
```bash
WWW=~/domenforjob.ru/htdocs/scapp
cat > $WWW/data/transport_geo.config.php << 'CONF'
<?php
return [
    'contact_email' => '<E-MAIL_ВЛАДЕЛЬЦА>',  // ОБЯЗАТЕЛЬНО: настоящий e-mail проекта
    // Остальные ключи — по умолчанию (api/transport_geo.php, transport_geo_default_config())
];
CONF
chmod 644 $WWW/data/transport_geo.config.php
```

**Права и защита:** файл находится в `data/`, которая закрыта от веб-доступа правилом
`data/.htaccess` (`Require all denied`). Доступ к файлу по HTTP невозможен (проверяется
`curl /data/transport_geo.config.php → 403`). Владелец `host1882970`, чтение — `host1882970_1`
(веб-пользователь). Права `644` достаточны.

**E-mail проекта:** в конфиг вписывает **только владелец** — реальный адрес `<E-MAIL_ВЛАДЕЛЬЦА>`.
В документах и git используется только плейсхолдер. E-mail попадает в заголовок `User-Agent`
исходящих запросов к Nominatim/OSRM (требование OSMF/FOSSGIS). Без e-mail — в `User-Agent`
заглушка `OWNER_EMAIL_TO_BE_SET` и предупреждение в `error_log`.

### 13.4 Проверка исходящего HTTP на Hostland

**Статус: на Hostland НЕ выполнялась** (ни один запрос к проду не делался; тестовый файл на сервер не копировался).
Это обязательный шаг перед включением карты: выполняет **владелец**, разработчик результат не подменяет.

**До включения карты** владелец проверяет, что web-PHP может обращаться к Nominatim **и** OSRM:

1. Скопировать `scripts/spike/v10_t4_egress_check.php` как `$WWW/_egress_check.php`.
2. Задать в файле `const TOKEN` случайную строку (`CHANGE_ME` — скрипт откажет 403).
3. Открыть `https://scapp.domenforjob.ru/_egress_check.php?k=<строка>`.
4. Сохранить вывод, **удалить файл** `_egress_check.php` (в пакет он не входит).

Скрипт проверяет **оба провайдера** (`const $targets` в скрипте): версию PHP, наличие `curl`/`openssl`,
`allow_url_fopen`, DNS-резолвинг и исходящий HTTPS на
`nominatim.openstreetmap.org/status` **и** `routing.openstreetmap.de/…/route/v1/driving/…` (OSRM).
Результат — по каждой строке отдельно: возможна ситуация «геокод работает, маршрут — нет»
(тогда поиск на карте работает, а расчёт времени — вручную).

**Если исходящий HTTP закрыт** (ожидается `HTTP 200`; пришёл таймаут/ошибка curl/`НЕ РЕЗОЛВИТСЯ`):
- Модуль «Транспорт» продолжает работать: заявки, назначения, доска, реестр, журнал — **вручную**, без карты.
- Карта (`js/transport_map.js`) работает в режиме **деградации**: сервер отвечает
  `HTTP 200 {success:true, degraded:true, reason}` (`api/transport_geo.php:773-776`, `:852-862`),
  окно «На карте» показывает «Нет связи с картой — введите значения вручную», кнопка «Подставить» скрывается.
  Форма при этом полностью работоспособна: `leg_km`/`leg_min` вводятся руками.
- Действия: попросить поддержку Hostland открыть исходящий 443 **или** вынести геопрокси на VPS владельца.

**Ручной режим без внешних запросов геопрокси:** пустые списки провайдеров оставляют
значения по умолчанию (`api/transport_geo.php:152–164`), а обратный геокод всегда
использует Nominatim (`:817–827`). Вместо этого сохранить рабочий конфиг вне webroot и
в используемом `data/transport_geo.config.php` задать **все пять** URL на незанятый
локальный TCP-порт (пример — `1`; перед применением убедиться, что на нём ничего не
слушает и web-PHP не проксирует `127.0.0.1`, например через `no_proxy=127.0.0.1`):

```php
'nominatim_url' => 'http://127.0.0.1:1',
'photon_url'    => 'http://127.0.0.1:1',
'osrm_url'      => 'http://127.0.0.1:1',
'ors_url'       => 'http://127.0.0.1:1',
'valhalla_url'  => 'http://127.0.0.1:1',
```

Это перенаправление на loopback, не флаг выключения: промахи кэша заканчиваются локальным
отказом соединения (`connect_error`, затем возможны `rate_limited`/`circuit_open`);
ранее закэшированные ответы могут оставаться доступны. Проверить все три операции
(`search`, `reverse`, `route`) на незакэшированных синтетических значениях; вывод локальной
репетиции — в `reports/V10/T15_REPORT.md`. Не удалять конфиг и не оставлять его нечитаемым:
загрузчик вернётся к публичным адресам по умолчанию (`:109–139`). Для возврата к геосервисам
восстановить рабочие URL после проверки исходящего HTTPS. Согласие владельца с условиями
сервисов зафиксировано в `reports/V10/RESUME.md:67–69`.

**Перенаправление касается только серверного геопрокси.** Открытое окно «На карте»
по-прежнему грузит тайлы `tile.openstreetmap.org` напрямую из браузера; конфиг ими не
управляет. Если нужен полностью ручной ввод без запросов к тайлам, окно не открывать.

### 13.5 Referrer-Policy, атрибуция, ORS

**Referrer-Policy:** тайлы OSM (`tile.openstreetmap.org`) грузит браузер напрямую; OSM требует
`Referer`-заголовок. Если nginx Hostland ставит `Referrer-Policy: no-referrer`, тайлы не загрузятся.
Проверка после деплоя:
```bash
curl -sI https://scapp.domenforjob.ru/ | grep -i referrer-policy
# Пусто или отсутствует — OK; «no-referrer» — тайлы не заработают, нужна настройка через панель/поддержку
```

**Атрибуция OSM:** подвал окна «На карте» содержит «© OpenStreetMap contributors» (обязательно).

**Ключ ORS:** запасной провайдер маршрутов OpenRouteService (альтернатива OSRM). Если нужен —
владелец регистрируется на `account.heigit.org`, получает ключ и вписывает его в
`data/transport_geo.config.php` → `'ors_key' => '<ключ>'`. В бэклоге (BL-11).

### 13.6 Пост-деплойная проверка модуля «Транспорт»

Выполняется после выкладки, **в дополнение** к матрице раздела 10.

| Роль | Действие | Ожидание |
|---|---|---|
| admin | Войти → вкладка «Транспорт» → создать базу → создать ТС | Раздел «Справочник» открывается; база и ТС сохранены |
| admin | Создать заявку → назначить ТС | Назначение на доске, запись в журнале |
| admin | Окно «На карте» → поиск → подставить | Карта открывается (если исходящий HTTP работает); при деградации — сообщение |
| supervisor_zone0 | Войти → вкладка «Транспорт» → создать заявку | Заявка создана; чужая заявка admin — видна, но не редактируется |
| viewer | Войти → вкладка «Транспорт» → перенести ТС в другую базу | Перенос работает; создать заявку — не может |
| любая | `https://scapp.domenforjob.ru/api/transport_vehicles.php` без cookie | 401 |
| любая | `https://scapp.domenforjob.ru/api/transport_geo.php` без cookie | 401 |
| любая | `https://scapp.domenforjob.ru/api/transport_db_test.php` | 403 или 404 |
| любая | `https://scapp.domenforjob.ru/api/transport_test.php` | 403 или 404 |
| любая | `https://scapp.domenforjob.ru/api/transport_geo_test.php` | 403 или 404 |
| любая | `https://scapp.domenforjob.ru/data/transport_geo.config.php` | 403 (каталог data/ закрыт) |

### 13.7 Откат

**Два независимых отката. Не смешивать: полный `tar` старого сайта содержит `data/app.db`
и может заменить живую БД — так откатывать код ЗАПРЕЩЕНО.**

**Проба-гейт перед выкладкой (FIN-3, шаг −1 в §4).** Последнее задокументированное
состояние прода — V9 `1616e8d`/v14 от 2026-11-19 (`reports/V9/V9_DEPLOY.md:4–7,26–34`).
Это не свежая проверка. В окно выкладки оператор запускает следующий блок на сервере
до бэкапов и копирования пакета. Эталонные md5 получены локально из `git show 1616e8d:<путь>`;
сверка читает файлы с диска и БД через SQLite в режиме только чтения, без HTTP/PHP.

```bash
(
  WWW=~/domenforjob.ru/htdocs/scapp
  cd "$WWW" || exit 1
  md5_rc=0
  md5sum index.html js/tasks.js api/tasks.php api/tasks_links.php api/db.php api/schema.sql || md5_rc=$?
  md5sum --check --strict <<'V9_MD5' || md5_rc=$?
9d53af4dcb817a43f900191b4fd6870b  index.html
f74d763b2a768cdc57b4292ef7112175  js/tasks.js
3608d691c72fd360710aab76065ec68e  api/tasks.php
d3e37f72fc1441fe096e4ad89def57ce  api/tasks_links.php
e116df2f61e568bdafeba1d5959eac5b  api/db.php
2a17c569fa495a4a3bb8eaf798d75124  api/schema.sql
V9_MD5
  sql_rc=0
  version=$(sqlite3 -batch -readonly data/app.db "SELECT value FROM meta WHERE key='schema_version';") || sql_rc=$?
  printf 'schema_version=%s\n' "$version"
  # $WWW действительно обслуживается? md5 отдаваемого / = md5 index.html на диске (22.12.2026)
  srv=$(curl -s https://scapp.domenforjob.ru/ | md5sum | cut -d' ' -f1) || srv_rc=$?
  disk=$(md5sum index.html | cut -d' ' -f1)
  if [ "$srv" != "$disk" ]; then printf '%s\n' "СТОП: $WWW не обслуживается (served=$srv disk=$disk)" >&2; exit 1; fi
  if [ "$md5_rc" -ne 0 ] || [ "$sql_rc" -ne 0 ] || [ "$version" != 14 ]; then
    printf '%s\n' 'СТОП: база не подтверждена, не выкладывать' >&2
    exit 1
  fi
  printf '%s\n' 'PASS: V9 1616e8d / schema_version=14'
)
```

Сохранить результат в квитанции выкладки. Только при PASS и отсутствии других
признаков дрейфа перейти к шагу 0 §4. Если версия `13` (или любая не `14`), md5
отличается, файл отсутствует, чтение не удалось или замечено иное неожиданное
состояние — **СТОП: не выкладывать и не мигрировать**; передать факты владельцу.
Маршрут от V8 этим порядком не предусмотрен.

**1. Откат кода — только кодовые пути, БД/данные/ACL не трогаются.**

Перед выкладкой снимается **раздельный код-бэкап** (не полный tar): он исключает живую БД,
WAL/SHM, вложения, загруженные фото и живые конфиги.

```bash
WWW=~/domenforjob.ru/htdocs/scapp
STAMP=$(date +%Y%m%d-%H%M)
mkdir -p /home/host1882970/backups || exit 1
# Бэкап БД — отдельно, через SQLite .backup (согласованная копия, не cp):
sqlite3 "$WWW/data/app.db" ".backup '/home/host1882970/backups/app-$STAMP.db'" || exit 1
# Бэкап ТОЛЬКО кода: index.html, upload.php, api/, js/, data/.htaccess, data/holidays/.
# Исключены: data/app.db (+ -wal/-shm), data/task_files/, data/transport_geo.config.php, images/, static/.
tar -czf "/home/host1882970/backups/code-$STAMP.tar.gz" -C "$WWW" \
  --exclude='./data/app.db*' --exclude='./data/task_files' \
  --exclude='./data/transport_geo.config.php' \
  ./index.html ./upload.php ./api ./js ./data/.htaccess ./data/holidays || exit 1
# Контроль: в архиве НЕТ БД и живых конфигов/вложений.
members=$(tar -tzf "/home/host1882970/backups/code-$STAMP.tar.gz") || exit 1
if printf '%s\n' "$members" | grep -Eq '^\./(data/(app\.db|task_files|transport_geo\.config\.php)|images(/|$)|static(/|$))'; then
  echo "FAIL: в код-бэкапе данные — остановиться" >&2
  exit 1
fi
echo "OK: код-бэкап без данных"
```

Откат кода из такого бэкапа: удалить только пути, **добавленные релизом**, и
восстановить **изменённые** из код-бэкапа. База списка — V9 `1616e8d` из квитанции
V9 (`reports/V9/V9_DEPLOY.md:4`), подтверждается пробой-гейтом перед выкладкой.
Для фактического релизного SHA сверить список с дельтой Git и allowlist §2 до выкладки;
при изменении состава обновить списки `A`/`M`, не подменяя базу при провале пробы.
Из корня репозитория (`RELEASE_SHA` — заранее выбранный SHA пакета):

```bash
git diff --name-status "1616e8d..${RELEASE_SHA:?задайте SHA пакета}"
```

Для сверенного в FIN-3 пакета E12R-1–3 + V10 — 24 пути `A` (удалить) и 5 путей
`M` (восстановить). Неизменённые файлы V9, в том числе `api/tasks_links.php`, не трогать.
Перед откатом остановить запись, проверить код-бэкап и снимок ACL; использовать
`STAMP` именно из выбранного проверенного предрелизного бэкапа.

```bash
cd "$WWW" || exit 1
CODE_BACKUP="/home/host1882970/backups/code-${STAMP:?укажите метку проверенного бэкапа}.tar.gz"
# FIN-3 — M / восстановить: проверить наличие всех пяти путей до удаления A.
restore=(./api/db.php ./api/schema.sql ./api/tasks.php ./index.html ./js/tasks.js)
tar -tzf "$CODE_BACKUP" -- "${restore[@]}" || exit 1
# A / удалить (список T15 полностью совпал с дельтой FIN-3).
rm -f -- \
  api/cron_expr.php \
  api/tasks_reminders.php \
  api/transport_assignments.php \
  api/transport_board.php \
  api/transport_geo.php \
  api/transport_journal.php \
  api/transport_lib.php \
  api/transport_requests.php \
  api/transport_vehicles.php \
  api/transport_warnings.php \
  js/transport.js \
  js/transport_directory.js \
  js/transport_form.js \
  js/transport_geo_round.js \
  js/transport_map.js \
  js/transport_registry.js \
  js/vendor/leaflet/LICENSE \
  js/vendor/leaflet/images/layers-2x.png \
  js/vendor/leaflet/images/layers.png \
  js/vendor/leaflet/images/marker-icon-2x.png \
  js/vendor/leaflet/images/marker-icon.png \
  js/vendor/leaflet/images/marker-shadow.png \
  js/vendor/leaflet/leaflet.css \
  js/vendor/leaflet/leaflet.js || exit 1
# FIN-3 — вернуть только M, не восстанавливая БД или другие файлы:
tar -xzf "$CODE_BACKUP" -C "$WWW" -- "${restore[@]}" || exit 1
# Проверяем, что данные не изменились:
sha256sum $WWW/data/app.db                       # тот же, что до отката
[ -d $WWW/data/task_files ] && ls $WWW/data/task_files | wc -l   # число вложений не изменилось
getfacl -p $WWW/data $WWW/images > ~/acl-after-rollback.txt
diff ~/acl-before.txt ~/acl-after-rollback.txt && echo "OK ACL не изменились"
```

Откат кода не удаляет таблицы v15/v16 и не меняет версию схемы. После отката
проверить основные сценарии старого кода; проверка сохранности файлов не заменяет
проверку совместимости работающего приложения.

Репетиция отката на одноразовых синтетических файлах (только локально, не на проде) — процедура
и результат в `reports/V10/T15_ROLLBACK_REHEARSAL.md`: контрольные суммы `data/app.db` и
вложений до/после отката кода совпадают.

**2. Откат БД — только при явном одобрении владельца (теряются записи после бэкапа).**

```bash
sqlite3 $WWW/data/app.db ".restore '/home/host1882970/backups/app-<дата>.db'"
```
**Не `cp`**: `.restore` корректно работает с WAL-журналом и не ломает ACL.
Полный `.restore` откатывает и `transport_journal` (он в том же файле) — записи после бэкапа
теряются; это осознанный компромисс (`reports/V10/ADR_DB.md` §4). Выполнять только если
владелец явно попросил откатить данные, а не только код.

При откате БД до бэкапа, сделанного до миграции v15, таблицы Транспорта
будут пересозданы при следующем запросе с вызовом `migrate()` (если новый код уже на месте) или
не будут затребованы (если код откачен).
