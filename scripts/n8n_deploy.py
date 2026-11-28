#!/usr/bin/env python3
"""n8n_deploy.py — сборка и выкладка workflow блока «Задачи» (T1-4) и «tasks-remind» (E12R-2) через REST API n8n.

  python3 scripts/n8n_deploy.py build                    # собрать n8n/tasks-validate.json, n8n/tasks-recheck.json, n8n/tasks-remind.json
  python3 scripts/n8n_deploy.py deploy [имя ...]         # build + создать/обновить workflow в n8n (без имён — все)

Источник правды по логике — n8n/code/*.js (common.js вставляется в webhook-workflow;
tasks_remind.js — в Code-узел «Prepare Letters» workflow tasks-remind).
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
Data Table «employee_email» и env SCAPP_BASE_URL, и после деплоя приложения). Если эти
credentials уже есть в n8n, deploy подставляет их id по имени.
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
# E12R-2: имена credentials/таблицы — ссылки по имени, без id и секретов (владелец создаёт их в n8n).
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


def build_remind_workflow(spec, cred_ids=None):
    """E12R-2: Schedule (5 мин) → GET due (Bearer) → Data Table employee_email →
    Prepare Letters (tasks_remind.js) → есть адрес? → Send Email (ticket-smtp) → sent;
    нет адреса / ошибка SMTP → failed. cred_ids: {'httpHeaderAuth': id|None, 'smtp': id|None}."""
    cred_ids = cred_ids or {}
    js = read(os.path.join(ROOT, 'n8n', 'code', spec['code']))
    token_cred = {'httpHeaderAuth': {'name': REMIND_TOKEN_CRED}}
    if cred_ids.get('httpHeaderAuth'):
        token_cred['httpHeaderAuth']['id'] = cred_ids['httpHeaderAuth']
    smtp_cred = {'smtp': {'name': REMIND_SMTP_CRED}}
    if cred_ids.get('smtp'):
        smtp_cred['smtp']['id'] = cred_ids['smtp']
    base = '={{ $env.SCAPP_BASE_URL }}/api/tasks_reminders.php'
    auth = {'authentication': 'genericCredentialType', 'genericAuthType': 'httpHeaderAuth'}

    def post_params(action, json_body):
        return {'method': 'POST', 'url': base, **auth,
                'sendQuery': True, 'queryParameters': {'parameters': [{'name': 'action', 'value': action}]},
                'sendBody': True, 'contentType': 'json', 'specifyBody': 'json',
                'jsonBody': json_body, 'options': {}}

    nodes = [
        {'parameters': {'rule': {'interval': [{'field': 'minutes', 'minutesInterval': 5}]}},
         'id': nid(spec['name'], 'trigger'), 'name': 'Every 5 minutes',
         'type': 'n8n-nodes-base.scheduleTrigger', 'typeVersion': 1.2, 'position': [0, 300]},
        {'parameters': {'url': base, **auth,
                        'sendQuery': True,
                        'queryParameters': {'parameters': [{'name': 'due', 'value': '1'}, {'name': 'limit', 'value': '100'}]},
                        'options': {'response': {'response': {'responseFormat': 'json'}}}},
         'id': nid(spec['name'], 'get_due'), 'name': 'Get Due', 'type': 'n8n-nodes-base.httpRequest',
         'typeVersion': 4.2, 'position': [240, 300], 'credentials': token_cred},
        {'parameters': {'resource': 'row', 'operation': 'get',
                        'dataTableId': {'__rl': True, 'mode': 'name', 'value': REMIND_TABLE},
                        'returnAll': True},
         'id': nid(spec['name'], 'address_book'), 'name': 'Address Book',
         'type': 'n8n-nodes-base.dataTable', 'typeVersion': 1.1, 'position': [480, 300],
         'alwaysOutputData': True},
        {'parameters': {'mode': 'runOnceForAllItems', 'language': 'javaScript', 'jsCode': js},
         'id': nid(spec['name'], 'prepare'), 'name': 'Prepare Letters',
         'type': 'n8n-nodes-base.code', 'typeVersion': 2, 'position': [720, 300]},
        {'parameters': {'conditions': {
            'options': {'caseSensitive': True, 'leftValue': '', 'typeValidation': 'strict'},
            'conditions': [{'id': 'has-address', 'leftValue': '={{ Boolean($json.email) }}', 'rightValue': '',
                            'operator': {'type': 'boolean', 'operation': 'true', 'singleValue': True}}],
            'combinator': 'and'}, 'options': {}},
         'id': nid(spec['name'], 'has_address'), 'name': 'Has Address',
         'type': 'n8n-nodes-base.if', 'typeVersion': 2.2, 'position': [960, 300]},
        {'parameters': {'fromEmail': 'ticket@domenforjob.ru', 'toEmail': '={{ $json.email }}',
                        'subject': '={{ $json.subject }}', 'emailFormat': 'text', 'text': '={{ $json.text }}',
                        'options': {'appendAttribution': False}},
         'id': nid(spec['name'], 'send_email'), 'name': 'Send Email',
         'type': 'n8n-nodes-base.emailSend', 'typeVersion': 2.1, 'position': [1200, 180],
         'credentials': smtp_cred, 'onError': 'continueErrorOutput'},
        remind_http_node(spec, 'Mark Sent', 'mark_sent', [1460, 60],
                         post_params('sent', '={{ JSON.stringify({ id: $(\'Prepare Letters\').item.json.reminder_id }) }}')),
        remind_http_node(spec, 'Mark Failed (SMTP)', 'mark_failed_smtp', [1460, 300],
                         post_params('failed',
                                     "={{ JSON.stringify({ id: $('Prepare Letters').item.json.reminder_id, "
                                     "error: 'smtp: ' + (($json.error && $json.error.message) ? $json.error.message : ($json.error || 'unknown')) }) }}")),
        remind_http_node(spec, 'Mark Failed (no address)', 'mark_failed_noaddr', [1200, 480],
                         post_params('failed',
                                     "={{ JSON.stringify({ id: $json.reminder_id, error: 'no_address:' + $json.employee_id }) }}")),
    ]
    return {
        'name': spec['name'],
        'nodes': nodes,
        'connections': {
            'Every 5 minutes': {'main': [[{'node': 'Get Due', 'type': 'main', 'index': 0}]]},
            'Get Due': {'main': [[{'node': 'Address Book', 'type': 'main', 'index': 0}]]},
            'Address Book': {'main': [[{'node': 'Prepare Letters', 'type': 'main', 'index': 0}]]},
            'Prepare Letters': {'main': [[{'node': 'Has Address', 'type': 'main', 'index': 0}]]},
            'Has Address': {'main': [[{'node': 'Send Email', 'type': 'main', 'index': 0}],
                            [{'node': 'Mark Failed (no address)', 'type': 'main', 'index': 0}]]},
            'Send Email': {'main': [[{'node': 'Mark Sent', 'type': 'main', 'index': 0}],
                           [{'node': 'Mark Failed (SMTP)', 'type': 'main', 'index': 0}]]},
        },
        'settings': {'executionOrder': 'v1', 'saveDataSuccessExecution': 'none', 'saveDataErrorExecution': 'all',
                     'executionTimeout': 120},
    }


def build_any(spec, cred_id=None, cred_ids=None):
    if spec.get('kind') == 'remind':
        return build_remind_workflow(spec, cred_ids)
    return build_workflow(spec, cred_id)


def export(spec):
    """JSON-экспорт без credential id/секретов."""
    wf = build_any(spec)
    path = os.path.join(ROOT, 'n8n', spec['file'])
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(wf, f, ensure_ascii=False, indent=2)
        f.write('\n')
    return path


def load_state():
    try:
        return json.loads(read(STATE))
    except (OSError, ValueError):
        return {}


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
        json.dump({'credential_id': d['id'], 'credential_name': CRED_NAME}, f)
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
    """id существующих credentials n8n по (имени, типу); при ошибке API — пусто (workflow
    тогда собирается без credential id — владелец выберет их в UI)."""
    st, d = api('GET', '/credentials?limit=250')
    out = {}
    if st == 200 and isinstance(d, dict):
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
    st, d = api('GET', '/workflows?limit=250')
    if st != 200:
        sys.exit('GET /workflows: HTTP %s' % st)
    existing = {w['name']: w['id'] for w in d['data']}

    webhook_specs = [s for s in specs if s.get('kind') != 'remind']
    remind_specs = [s for s in specs if s.get('kind') == 'remind']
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

    if remind_specs:
        # E12R-2: tasks-remind деплоится НЕАКТИВНЫМ. Существующие credentials
        # («tasks-remind-token» httpHeaderAuth, «ticket-smtp» smtp) подставляются по имени;
        # отсутствующие — владелец выберет в UI (см. E12R-2_REPORT.md).
        creds = find_credential_ids()
        cred_ids = {'httpHeaderAuth': creds.get((REMIND_TOKEN_CRED, 'httpHeaderAuth')),
                    'smtp': creds.get((REMIND_SMTP_CRED, 'smtp'))}
        for label, key in ((REMIND_TOKEN_CRED, 'httpHeaderAuth'), (REMIND_SMTP_CRED, 'smtp')):
            print('credential «%s»: %s' % (label, 'id подставлен' if cred_ids[key] else 'НЕ найден — выбрать вручную в n8n'))
        for spec in remind_specs:
            export(spec)
            wf = strip_idless_credentials(build_remind_workflow(spec, cred_ids))
            upsert_workflow(spec, wf, existing, activate=False)


if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'build'
    if cmd == 'build':
        for s in WORKFLOWS:
            print('exported', export(s))
    elif cmd == 'deploy':
        deploy(sys.argv[2:])
    else:
        sys.exit(__doc__)
