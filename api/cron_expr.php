<?php

declare(strict_types=1);

/**
 * cron_expr.php — парсер cron-правил (5 полей) для напоминаний по задачам (E12R-1, schema v16).
 *
 * Контракт — reports/E12_REMIND/specs/CONTRACT.md §Cron-правило:
 *  - 5 полей: минута 0–59, час 0–23, день месяца 1–31, месяц 1–12, день недели 0–7 (0 и 7 = воскресенье).
 *  - Синтаксис: `*`, число, список `1,2,3`, диапазон `1-5`, шаг `*&#47;15` и `1-5/2`.
 *    Без имён месяцев/дней, без `@daily`, без секунд.
 *  - dom/dow оба ограничены (не `*`) → OR (стандарт cron); иначе ограниченное поле обязано совпасть.
 *  - cron_next($rule, $afterLocal) — ближайшее срабатывание СТРОГО после $afterLocal,
 *    минутная гранулярность, формат 'Y-m-d\TH:i' (локальное +05, как tasks.start_at).
 *    Предел поиска — 4 года; недостижимое правило (напр. «31 февраля») или синтаксическая
 *    ошибка → CronInvalidRuleException (маппится в API в 400 invalid_rule).
 *
 * Без внешних зависимостей. Чистые функции — используются из api/tasks_reminders.php и сьюта tasksrem.
 */

/** Ошибка правила: синтаксис, выход за границы полей или недостижимое срабатывание. */
final class CronInvalidRuleException extends InvalidArgumentException
{
}

/**
 * Ближайшее срабатывание правила СТРОГО после $afterLocal ('Y-m-d\TH:i'), минутная гранулярность.
 *
 * @param string $rule      cron-правило из 5 полей
 * @param string $afterLocal момент отсчёта, локальное время 'Y-m-d\TH:i'
 * @return string 'Y-m-d\TH:i'
 * @throws CronInvalidRuleException синтаксическая ошибка, недостижимое правило или невалидный $afterLocal
 */
function cron_next(string $rule, string $afterLocal): string
{
    $spec = cron_parse($rule);
    $after = DateTimeImmutable::createFromFormat('!Y-m-d\TH:i', $afterLocal);
    if ($after === false) {
        throw new CronInvalidRuleException('invalid after: ' . $afterLocal);
    }
    // Строго после: стартуем со следующей минуты.
    $t = $after->modify('+1 minute');
    $limit = $after->modify('+4 years');
    while ($t <= $limit) {
        // Месяц не подходит → 1-е число следующего месяца, 00:00.
        if (!isset($spec['month'][(int) $t->format('n')])) {
            $t = $t->modify('first day of next month')->setTime(0, 0);
            continue;
        }
        // День не подходит (dom/dow-логика) → следующие сутки, 00:00.
        if (!cron_day_matches($spec, $t)) {
            $t = $t->modify('+1 day')->setTime(0, 0);
            continue;
        }
        // Час не подходит → следующий час, :00.
        if (!isset($spec['hour'][(int) $t->format('G')])) {
            $t = $t->modify('+1 hour');
            $t = $t->setTime((int) $t->format('G'), 0);
            continue;
        }
        // Минута не подходит → следующая минута.
        if (!isset($spec['minute'][(int) $t->format('i')])) {
            $t = $t->modify('+1 minute');
            continue;
        }
        return $t->format('Y-m-d\TH:i');
    }
    throw new CronInvalidRuleException('unreachable rule: ' . $rule);
}

/**
 * Разбор правила в спецификацию: наборы допустимых значений полей + признаки «поле = *».
 *
 * @return array{minute: array<int, bool>, hour: array<int, bool>, dom: array<int, bool>,
 *               month: array<int, bool>, dow: array<int, bool>, dom_any: bool, dow_any: bool}
 * @throws CronInvalidRuleException
 */
function cron_parse(string $rule): array
{
    $rule = trim($rule);
    if ($rule === '') {
        throw new CronInvalidRuleException('empty rule');
    }
    $fields = preg_split('/\s+/', $rule) ?: [];
    if (count($fields) !== 5) {
        throw new CronInvalidRuleException('rule must have 5 fields: ' . $rule);
    }
    [$fMin, $fHour, $fDom, $fMon, $fDow] = $fields;
    $dowRaw = cron_parse_field($fDow, 0, 7);
    $dow = [];
    foreach ($dowRaw as $v => $_) {
        $dow[$v === 7 ? 0 : $v] = true;   // 7 = воскресенье = 0
    }
    return [
        'minute'  => cron_parse_field($fMin, 0, 59),
        'hour'    => cron_parse_field($fHour, 0, 23),
        'dom'     => cron_parse_field($fDom, 1, 31),
        'month'   => cron_parse_field($fMon, 1, 12),
        'dow'     => $dow,
        'dom_any' => $fDom === '*',
        'dow_any' => $fDow === '*',
    ];
}

/**
 * Одно поле → множество допустимых значений (int => true).
 * Элементы списка: `*`, число, диапазон `a-b`, шаг `&#42;/n` / `a-b/n`.
 *
 * @throws CronInvalidRuleException
 * @return array<int, bool>
 */
function cron_parse_field(string $field, int $lo, int $hi): array
{
    if ($field === '') {
        throw new CronInvalidRuleException('empty field');
    }
    $set = [];
    foreach (explode(',', $field) as $item) {
        if ($item === '') {
            throw new CronInvalidRuleException('empty list item in: ' . $field);
        }
        $base = $item;
        $step = 1;
        if (str_contains($item, '/')) {
            $parts = explode('/', $item);
            if (count($parts) !== 2 || !ctype_digit($parts[1])) {
                throw new CronInvalidRuleException('bad step in: ' . $item);
            }
            $base = $parts[0];
            $step = (int) $parts[1];
            if ($step < 1) {
                throw new CronInvalidRuleException('zero step in: ' . $item);
            }
        }
        if ($base === '*') {
            $a = $lo;
            $b = $hi;
        } elseif (str_contains($base, '-')) {
            $rp = explode('-', $base);
            if (count($rp) !== 2 || !ctype_digit($rp[0]) || !ctype_digit($rp[1])) {
                throw new CronInvalidRuleException('bad range in: ' . $item);
            }
            $a = (int) $rp[0];
            $b = (int) $rp[1];
            if ($a > $b) {
                throw new CronInvalidRuleException('reversed range in: ' . $item);
            }
        } else {
            if (!ctype_digit($base)) {
                throw new CronInvalidRuleException('not a number: ' . $item);
            }
            $a = (int) $base;
            $b = (int) $base;
        }
        if ($a < $lo || $b > $hi) {
            throw new CronInvalidRuleException(sprintf('value out of range %d..%d in: %s', $lo, $hi, $item));
        }
        for ($v = $a; $v <= $b; $v += $step) {
            $set[$v] = true;
        }
    }
    if ($set === []) {
        throw new CronInvalidRuleException('empty field: ' . $field);
    }
    return $set;
}

/**
 * Совпадение дня: dom/dow оба ограничены → OR (стандарт cron); иначе ограниченное поле обязано совпасть.
 *
 * @param array{dom: array<int, bool>, dow: array<int, bool>, dom_any: bool, dow_any: bool} $spec
 */
function cron_day_matches(array $spec, DateTimeImmutable $t): bool
{
    $domOk = $spec['dom_any'] || isset($spec['dom'][(int) $t->format('j')]);
    $dowOk = $spec['dow_any'] || isset($spec['dow'][(int) $t->format('w')]);   // 'w': 0 = воскресенье
    if (!$spec['dom_any'] && !$spec['dow_any']) {
        return $domOk || $dowOk;
    }
    return $domOk && $dowOk;
}
