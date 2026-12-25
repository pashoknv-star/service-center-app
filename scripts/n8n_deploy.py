#!/usr/bin/env python3
"""n8n_deploy.py — сборка и выкладка workflow блока «Задачи» (T1-4) и «tasks-remind» (E12R-2) через REST API n8n.

  python3 scripts/n8n_deploy.py build                    # собрать n8n/tasks-validate.json, n8n/tasks-recheck.json, n8n/tasks-remind.json
  python3 scripts/n8n_deploy.py deploy [имя ...]         # build + создать/обновить workflow в n8n (без имён — все)

Источник правды по логике — n8n/code/*.js (common.js вставляется в webhook-workflow;
tasks_remind.js — в Code-узлы workflow tasks-remind).
Секреты:
  - N8N_API_KEY — из окружения или /etc/service-center-app/secrets.env (значение не печатается);
  - секрет вебхука генерируется при первом deploy, создаётся как credential httpHeaderAuth
    (заголовок X-Tasks-Secret) в n8n, а для приложения пишется в ~/.config/service-center-app/dev.env
    (chmod 600, вне репозитория). В репозиторий/stdout он не попадает.
JSON-экспорты в n8n/ НЕ содержат credentials (id) и секретов — после импорта вручную выберите
credential httpHeaderAuth «tasks-webhook-secret» на узлах Webhook.
tasks-remind (E12R-2): деплоится НЕАКТИВНЫМ (активация — после того как владелец добавит
SMTP-credential «ticket-smtp» (mail.hostland.ru:465, SSL, user ticket@domenforjob.ru),
credential httpHeaderAuth «tasks-remind-token» (Authorization: Bearer <TASKS_REMIND_TOKEN>),
Data Tables «employee_email» и «reminder_delivery», и после деплоя приложения).
SCAPP_BASE_URL задаётся при сборке, по умолчанию используется адрес прода.
SCAPP_N8N_STATE задаёт путь к n8n_state.json для tasks-remind: ID таблиц и резервные ID credentials
подставляются ТОЛЬКО в payload deploy; экспорт в n8n/ всегда с плейсхолдерами MISSING:<таблица>
(без ID инстанса). Без ID таблиц в state deploy останавливается с явным сообщением.
Деплой приложения/прод-переменные — зона владельца; здесь только n8n и dev.env.
"""
import json
import os
import secrets
import stat
import sys
import urllib.error
import urllib.request
import uuid

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = os.environ.get('N8N_BASE_URL', 'https://n8n.domenforjob.ru').rstrip('/')
CFG_DIR = os.path.expanduser('~/.config/service-center-app')
DEV_ENV = os.path.join(CFG_DIR, 'dev.env')
STATE = os.path.join(CFG_DIR, 'n8n_state.json')
CRED_NAME = 'tasks-webhook-secret'
HEADER_NAME = 'X-Tasks-Secret'
NS = uuid.UUID('6f1b1d1e-0a53-4a43-9a38-7b0c5e0b7a10')

WORKFLOWS = [
    {'name': 'tasks-validate', 'path': 'tasks-validate', 'file': 'tasks-validate.json', 'code': 'tasks_validate.js',
     'env': 'TASKS_VALIDATE_WEBHOOK_URL'},
    {'name': 'tasks-recheck', 'path': 'tasks-recheck', 'file': 'tasks-recheck.json', 'code': 'tasks_recheck.js',
     'env': 'TASKS_RECHECK_WEBHOOK_URL'},
    # E12R-2: cron → due → e-mail → sent/failed. Без webhook; деплоится НЕАКТИВНЫМ.
    {'name': 'tasks-remind', 'file': 'tasks-remind.json', 'code': 'tasks_remind.js', 'kind': 'remind'},
]
# Credentials в экспорте по имени; Data Table требует ID для выполнения.
REMIND_TOKEN_CRED = 'tasks-remind-token'   # httpHeaderAuth: Authorization: Bearer <TASKS_REMIND_TOKEN>
REMIND_SMTP_CRED = 'ticket-smtp'           # smtp: mail.hostland.ru:465, SSL, user ticket@domenforjob.ru
REMIND_TABLE = 'employee_email'            # n8n Data Table: колонки employee_id, email


def read(path):
    with open(path, encoding='utf-8') as f:
        return f.read()


def api_key():
    key = os.environ.get('N8N_API_KEY')
    if not key and os.path.exists('/etc/service-center-app/secrets.env'):
        for line in read('/etc/service-center-app/secrets.env').splitlines():
            if line.startswith('N8N_API_KEY='):
                key = line.split('=', 1)[1].strip().strip('"').strip("'")
    if not key:
        sys.exit('N8N_API_KEY не найден (окружение или /etc/service-center-app/secrets.env)')
    return key


def api(method, path, body=None):
    req = urllib.request.Request(
        BASE + '/api/v1' + path, method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={'X-N8N-API-KEY': api_key(), 'Content-Type': 'application/json', 'Accept': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read().decode('utf-8', 'replace')
        try:
            return e.code, json.loads(raw)
        except ValueError:
            return e.code, raw[:300]


def nid(wf, what):
    return str(uuid.uuid5(NS, wf + ':' + what))


def build_workflow(spec, cred_id=None):
    js = read(os.path.join(ROOT, 'n8n', 'code', 'common.js')) + '\n' + read(os.path.join(ROOT, 'n8n', 'code', spec['code']))
    cred = {'httpHeaderAuth': {'name': CRED_NAME}}
    if cred_id:
        cred['httpHeaderAuth']['id'] = cred_id
    nodes = [
        {'parameters': {'httpMethod': 'POST', 'path': spec['path'], 'authentication': 'headerAuth',
                        'responseMode': 'responseNode', 'options': {}},
         'id': nid(spec['name'], 'webhook'), 'name': 'Webhook', 'type': 'n8n-nodes-base.webhook', 'typeVersion': 2,
         'position': [0, 0], 'webhookId': nid(spec['name'], 'webhookId'), 'credentials': cred},
        {'parameters': {'mode': 'runOnceForAllItems', 'language': 'javaScript', 'jsCode': js},
         'id': nid(spec['name'], 'code'), 'name': 'Rules', 'type': 'n8n-nodes-base.code', 'typeVersion': 2,
         'position': [260, 0]},
        {'parameters': {'respondWith': 'firstIncomingItem',
                        'options': {'responseCode': '={{ $json.error ? 400 : 200 }}'}},
         'id': nid(spec['name'], 'respond'), 'name': 'Respond', 'type': 'n8n-nodes-base.respondToWebhook',
         'typeVersion': 1.1, 'position': [520, 0]},
    ]
    return {
        'name': spec['name'],
        'nodes': nodes,
        'connections': {'Webhook': {'main': [[{'node': 'Rules', 'type': 'main', 'index': 0}]]},
                        'Rules': {'main': [[{'node': 'Respond', 'type': 'main', 'index': 0}]]}},
        'settings': {'executionOrder': 'v1', 'saveDataSuccessExecution': 'none', 'saveDataErrorExecution': 'all',
                     'executionTimeout': 10},
    }


def remind_http_node(spec, name, suffix, position, params):
    """HTTP Request с Bearer-credential «tasks-remind-token» (ссылка по имени, id подставит deploy)."""
    return {'parameters': params,
            'id': nid(spec['name'], suffix), 'name': name, 'type': 'n8n-nodes-base.httpRequest',
            'typeVersion': 4.2, 'position': position,
            'credentials': {'httpHeaderAuth': {'name': REMIND_TOKEN_CRED}}}


def build_remind_workflow(spec, cred_ids=None, table_state=None):
    """E12R-5: collect per-recipient outcomes; persist before a single ack per reminder.

    table_state: dict of instance ids for the live deploy payload (deploy()); None → the
    local state file; {} → placeholders MISSING:<table>, which is what the repo export keeps.
    """
    state = load_state(remind=True) if table_state is None else (table_state or {})
    source = read(os.path.join(ROOT, 'n8n', 'code', spec['code']))
    helpers, entries = source.split('// ==== module exports ====\n', 1)
    entry = dict(segment.split(' ====\n', 1) for segment in entries.split('// ==== node: ')[1:])
    base = (os.environ.get('SCAPP_BASE_URL') or 'https://scapp.domenforjob.ru').rstrip('/') + '/api/tasks_reminders.php'
    auth = {'authentication': 'genericCredentialType', 'genericAuthType': 'httpHeaderAuth'}

    def node(name, suffix, kind, version, pos, params, **extra):
        return {'parameters': params, 'id': nid(spec['name'], suffix), 'name': name,
                'type': 'n8n-nodes-base.' + kind, 'typeVersion': version, 'position': pos, **extra}

    def code(name, pos):
        needs_helpers = name in ('Plan', 'Tag Sent', 'Tag Failed', 'Summarize', 'Check Ack')
        return node(name, name, 'code', 2, pos, {'mode': 'runOnceForAllItems', 'language': 'javaScript',
                                                'jsCode': (helpers if needs_helpers else '') + entry[name].strip() + '\n'})

    def table(name, suffix, table_name, pos, operation='get', params=None, **extra):
        table_id = state_id(state, table_name + '_table_id')
        if not table_id or table_id == table_name or table_id.startswith('MISSING:'):
            table_id = 'MISSING:' + table_name
        return node(name, suffix, 'dataTable', 1, pos, {
            'resource': 'row', 'operation': operation,
            'dataTableId': {'__rl': True, 'mode': 'list', 'value': table_id, 'cachedResultName': table_name},
            **(params if params is not None else {'returnAll': True}),
        }, **extra)

    def http_node(name, suffix, pos, params):
        return remind_http_node(spec, name, suffix, pos, {'url': base, **auth, **params})

    def mark(action, pos, body):
        n = http_node('Mark ' + action.title(), 'mark_' + action, pos, {
            'method': 'POST', 'sendQuery': True, 'queryParameters': {'parameters': [{'name': 'action', 'value': action}]},
            'sendBody': True, 'contentType': 'json', 'specifyBody': 'json', 'jsonBody': body,
            'options': {'timeout': 15000, 'response': {'response': {'neverError': True, 'fullResponse': True,
                                                                   'responseFormat': 'autodetect'}}},
        })
        # Surface transport errors at Check Ack, after other ack requests have run.
        n['onError'] = 'continueRegularOutput'
        return n

    def merge(name, pos, inputs):
        return node(name, name, 'merge', 3.2, pos, {'mode': 'append', 'numberInputs': inputs})

    smtp_cred = {'smtp': {'name': REMIND_SMTP_CRED}}
    columns = ('key', 'reminder_id', 'ok', 'err', 'att', 'retry_from', 'retry_to')
    nodes = [
        node('Every 5 minutes', 'trigger', 'scheduleTrigger', 1.2, [0, 300],
             {'rule': {'interval': [{'field': 'minutes', 'minutesInterval': 5}]}}),
        http_node('Get Due', 'get_due', [240, 300], {
            'sendQuery': True, 'queryParameters': {'parameters': [{'name': 'due', 'value': '1'}, {'name': 'limit', 'value': '100'}]},
            'options': {'response': {'response': {'responseFormat': 'json'}}},
        }),
        table('Address Book', 'address_book', REMIND_TABLE, [480, 300], alwaysOutputData=True),
        table('Delivery State', 'delivery_state', 'reminder_delivery', [720, 300], alwaysOutputData=True, executeOnce=True),
        code('Plan', [960, 300]),
        code('Explode Letters', [1200, 120]),
        node('Send Email', 'send_email', 'emailSend', 2.1, [1440, 120], {
            'fromEmail': 'ticket@domenforjob.ru', 'toEmail': '={{ $json.email }}',
            'subject': '={{ $json.subject }}', 'emailFormat': 'text', 'text': '={{ $json.text }}',
            'options': {'appendAttribution': False},
        }, credentials=smtp_cred, onError='continueErrorOutput'),
        code('Tag Sent', [1680, 0]),
        code('Tag Failed', [1680, 160]),
        merge('Collect Results', [1920, 300], 3),
        code('Summarize', [2160, 300]),
        table('Save State', 'save_state', 'reminder_delivery', [2400, 300], 'upsert', {
            'matchType': 'allConditions',
            'filters': {'conditions': [{'keyName': 'reminder_id', 'condition': 'eq', 'keyValue': '={{ $json.reminder_id }}'}]},
            'columns': {'mappingMode': 'defineBelow', 'value': {c: '={{ $json.' + c + ' }}' for c in columns},
                        'matchingColumns': ['key'], 'attemptToConvertTypes': True, 'convertFieldsToString': False},
        }),
        code('Saved Results', [2640, 300]),
        node('Route', 'route', 'if', 2.2, [2880, 300], {'conditions': {
            'options': {'caseSensitive': True, 'leftValue': '', 'typeValidation': 'strict'},
            'conditions': [{'id': 'is-sent', 'leftValue': '={{ $json.err === "" }}', 'rightValue': '',
                            'operator': {'type': 'boolean', 'operation': 'true', 'singleValue': True}}],
            'combinator': 'and'}, 'options': {}}),
        mark('sent', [3120, 160], '={{ JSON.stringify({ id: $json.reminder_id }) }}'),
        mark('failed', [3120, 440], '={{ JSON.stringify({ id: $json.reminder_id, error: $json.err }) }}'),
        merge('Collect Acks', [3360, 300], 2),
        code('Check Ack', [3600, 300]),
    ]

    def link(name, index=0):
        return {'node': name, 'type': 'main', 'index': index}

    chain = ['Every 5 minutes', 'Get Due', 'Address Book', 'Delivery State', 'Plan']
    connections = {a: {'main': [[link(b)]]} for a, b in zip(chain, chain[1:])}
    connections.update({
        'Plan': {'main': [[link('Explode Letters'), link('Collect Results', 0)]]},
        'Explode Letters': {'main': [[link('Send Email')]]},
        'Send Email': {'main': [[link('Tag Sent')], [link('Tag Failed')]]},
        'Tag Sent': {'main': [[link('Collect Results', 1)]]},
        'Tag Failed': {'main': [[link('Collect Results', 2)]]},
        'Collect Results': {'main': [[link('Summarize')]]},
        'Summarize': {'main': [[link('Save State')]]},
        'Save State': {'main': [[link('Saved Results')]]},
        'Saved Results': {'main': [[link('Route')]]},
        'Route': {'main': [[link('Mark Sent')], [link('Mark Failed')]]},
        'Mark Sent': {'main': [[link('Collect Acks', 0)]]},
        'Mark Failed': {'main': [[link('Collect Acks', 1)]]},
        'Collect Acks': {'main': [[link('Check Ack')]]},
    })
    bind_remind_credentials(nodes, cred_ids or {})
    return {'name': spec['name'], 'nodes': nodes, 'connections': connections,
            'settings': {'executionOrder': 'v1', 'saveDataSuccessExecution': 'none',
                         'saveDataErrorExecution': 'all', 'executionTimeout': 120, 'availableInMCP': True}}


def build_any(spec, cred_id=None, cred_ids=None, table_state=None):
    if spec.get('kind') == 'remind':
        return build_remind_workflow(spec, cred_ids, table_state)
    return build_workflow(spec, cred_id)


def export(spec, wf=None):
    """JSON-экспорт без credential id/секретов."""
    if wf is None:
        wf = build_any(spec)
    path = os.path.join(ROOT, 'n8n', spec['file'])
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(wf, f, ensure_ascii=False, indent=2)
        f.write('\n')
    return path


def load_state(*, remind=False):
    path = os.path.expanduser(os.environ.get('SCAPP_N8N_STATE') or STATE) if remind else STATE
    try:
        data = json.loads(read(path))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def state_id(state, key):
    value = state.get(key) if isinstance(state, dict) else None
    return value.strip() if isinstance(value, str) else ''


def ensure_credential():
    """Возвращает (credential_id, secret|None). Секрет возвращается только при создании."""
    state = load_state()
    if state.get('credential_id') and os.path.exists(DEV_ENV) and 'TASKS_N8N_WEBHOOK_SECRET=' in read(DEV_ENV):
        return state['credential_id'], None
    secret = secrets.token_urlsafe(32)
    st, d = api('POST', '/credentials', {'name': CRED_NAME, 'type': 'httpHeaderAuth',
                                         'data': {'name': HEADER_NAME, 'value': secret}})
    if st not in (200, 201):
        sys.exit('создание credential не удалось: HTTP %s %s' % (st, str(d)[:200]))
    os.makedirs(CFG_DIR, mode=0o700, exist_ok=True)
    with open(STATE, 'w') as f:
        json.dump({**state, 'credential_id': d['id'], 'credential_name': CRED_NAME}, f)
    os.chmod(STATE, stat.S_IRUSR | stat.S_IWUSR)
    return d['id'], secret


def write_dev_env(urls, secret):
    os.makedirs(CFG_DIR, mode=0o700, exist_ok=True)
    lines = ['# сгенерировано scripts/n8n_deploy.py; вне репозитория, не коммитить',
             'TASKS_VALIDATE_WEBHOOK_URL=' + urls['TASKS_VALIDATE_WEBHOOK_URL'],
             'TASKS_RECHECK_WEBHOOK_URL=' + urls['TASKS_RECHECK_WEBHOOK_URL'],
             'TASKS_N8N_WEBHOOK_SECRET=' + secret]
    fd = os.open(DEV_ENV, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as f:
        f.write('\n'.join(lines) + '\n')
    os.chmod(DEV_ENV, 0o600)


def find_credential_ids():
    """Credential ids by (name, type); for non-200, use the local reminder ids."""
    st, d = api('GET', '/credentials?limit=250')
    out = {}
    if st != 200:
        state = load_state(remind=True)
        for name, kind, field in ((REMIND_TOKEN_CRED, 'httpHeaderAuth', 'remind_token_cred_id'),
                                  (REMIND_SMTP_CRED, 'smtp', 'remind_smtp_cred_id')):
            value = state_id(state, field)
            if value:
                out[(name, kind)] = value
        return out
    if isinstance(d, dict):
        for c in d.get('data') or []:
            if c.get('name') and c.get('type') and c.get('id'):
                out[(c['name'], c['type'])] = c['id']
    return out


def strip_idless_credentials(wf):
    """Перед отправкой в API: credential-ссылки без id убрать (n8n API отклоняет name-only)."""
    for n in wf.get('nodes', []):
        creds = n.get('credentials')
        if not creds:
            continue
        for key in list(creds):
            if not creds[key].get('id'):
                del creds[key]
        if not creds:
            del n['credentials']
    return wf


def bind_remind_credentials(nodes, cred_ids):
    for node in nodes:
        for kind, ref in node.get('credentials', {}).items():
            if cred_ids.get(kind):
                ref['id'] = cred_ids[kind]


def upsert_workflow(spec, wf, existing, activate):
    """create/update workflow; activate=True → активировать, False → оставить/сделать неактивным."""
    if spec['name'] in existing:
        wid = existing[spec['name']]
        st, r = api('PUT', '/workflows/' + wid, wf)
        action = 'updated'
    else:
        st, r = api('POST', '/workflows', wf)
        action = 'created'
        wid = r.get('id') if isinstance(r, dict) else None
    if st not in (200, 201) or not wid:
        sys.exit('%s: HTTP %s %s' % (spec['name'], st, str(r)[:300]))
    if activate:
        st, r = api('POST', '/workflows/%s/activate' % wid)
        if st != 200:
            sys.exit('activate %s: HTTP %s %s' % (spec['name'], st, str(r)[:300]))
        active = r.get('active') if isinstance(r, dict) else '?'
    else:
        # деплоим НЕАКТИВНЫМ: если workflow был активен (повторный deploy) — деактивируем
        st, cur = api('GET', '/workflows/' + wid)
        if st == 200 and isinstance(cur, dict) and cur.get('active'):
            st2, r2 = api('POST', '/workflows/%s/deactivate' % wid)
            if st2 != 200:
                sys.exit('deactivate %s: HTTP %s %s' % (spec['name'], st2, str(r2)[:300]))
        active = False
    print('%s %s id=%s active=%s' % (action, spec['name'], wid, active))


def deploy(names=None):
    specs = [s for s in WORKFLOWS if not names or s['name'] in names]
    if names:
        unknown = sorted(set(names) - {s['name'] for s in WORKFLOWS})
        if unknown:
            sys.exit('неизвестные workflow: ' + ', '.join(unknown))
    remind_exports = [(s, build_remind_workflow(s)) for s in specs if s.get('kind') == 'remind']
    for spec, wf in remind_exports:
        locators = (n['parameters']['dataTableId'] for n in wf['nodes'] if n['type'] == 'n8n-nodes-base.dataTable')
        missing = sorted({locator['value'] for locator in locators if locator['value'].startswith('MISSING:')})
        if missing:
            sys.exit(f"{spec['name']}: {', '.join(missing)}. Укажите employee_email_table_id и "
                     'reminder_delivery_table_id в SCAPP_N8N_STATE (по умолчанию n8n_state.json).')
    st, d = api('GET', '/workflows?limit=250')
    if st != 200:
        sys.exit('GET /workflows: HTTP %s' % st)
    existing = {w['name']: w['id'] for w in d['data']}

    webhook_specs = [s for s in specs if s.get('kind') != 'remind']

    urls = {}
    if webhook_specs:
        cred_id, secret = ensure_credential()
        for spec in webhook_specs:
            export(spec)
            upsert_workflow(spec, build_workflow(spec, cred_id), existing, activate=True)
            urls[spec['env']] = '%s/webhook/%s' % (BASE, spec['path'])
        if secret is not None:
            write_dev_env(urls, secret)
            print('dev.env записан: %s (secret не выводится)' % DEV_ENV)
        else:
            print('credential и dev.env уже есть — секрет не менялся')
        for k, v in urls.items():
            print(k + '=' + v)

    if remind_exports:
        # E12R-2: tasks-remind деплоится НЕАКТИВНЫМ. Существующие credentials
        # («tasks-remind-token» httpHeaderAuth, «ticket-smtp» smtp) подставляются по имени;
        # отсутствующие — владелец выберет в UI (см. E12R-2_REPORT.md).
        creds = find_credential_ids()
        cred_ids = {'httpHeaderAuth': creds.get((REMIND_TOKEN_CRED, 'httpHeaderAuth')),
                    'smtp': creds.get((REMIND_SMTP_CRED, 'smtp'))}
        for label, key in ((REMIND_TOKEN_CRED, 'httpHeaderAuth'), (REMIND_SMTP_CRED, 'smtp')):
            print('credential «%s»: %s' % (label, 'id подставлен' if cred_ids[key] else 'НЕ найден — выбрать вручную в n8n'))
        for spec, wf in remind_exports:
            # File keeps placeholders (same bytes as `build`); the API payload gets the real table ids.
            export(spec, build_remind_workflow(spec, table_state={}))
            bind_remind_credentials(wf['nodes'], cred_ids)
            upsert_workflow(spec, strip_idless_credentials(wf), existing, activate=False)


if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'build'
    if cmd == 'build':
        # Repo export stays instance-agnostic: table placeholders, credential names only.
        # Instance ids (tables, credentials) are bound into the deploy payload from the state file.
        for s in WORKFLOWS:
            print('exported', export(s, build_any(s, table_state={})))
    elif cmd == 'deploy':
        deploy(sys.argv[2:])
    else:
        sys.exit(__doc__)
