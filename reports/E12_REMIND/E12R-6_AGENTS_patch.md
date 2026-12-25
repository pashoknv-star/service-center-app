# E12R-6 — правка AGENTS.md для координатора

`AGENTS.md` воркером не менялся (write-blocked). Задача `t_50ea27f8`, реализация — координатор (takeover по приказу владельца «С - делай сам», 2026-12-26).

## 1. Эталон числа тестов — строка `AGENTS.md:33` (раздел Verification)

Было (фрагмент):

```markdown
С E12R-3: tasksui 334→400, taskscal 220→242 (UI напоминаний на механике «Повторения»).
```

Стало:

```markdown
С E12R-3: tasksui 334→400, taskscal 220→242 (UI напоминаний на механике «Повторения»). С E12R-6: tasksui 400→478 («свой cron» в человекочитаемом формате «ЧЧ:ММ ДД.ММ.ГГГГ», конвертеры customToCron/cronToCustom, описания cronHuman, превью с годом; `BASELINE[tasksui]=478`).
```

Соответствие: `BASELINE[tasksui]=478` в `scripts/verify_all.sh:91` (изменён в коммите задачи).
