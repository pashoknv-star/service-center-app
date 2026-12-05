#!/usr/bin/env bash
# Эксперимент (не часть приложения): доказать, что D1 устраняется минимальной правкой js/transport_form.js applyMap — на КОПИИ дерева.
set -u
cd "$(dirname "$0")/../.." || exit 2
SRC=$(pwd); WORK=$(mktemp -d "${TMPDIR:-/tmp}/t12_fix.XXXXXX")
rsync -a --exclude .git --exclude reports --exclude node_modules "$SRC/" "$WORK/tree/"
MUT_F1=js/transport_form.js MUT_O1="    touch(b);
    rerenderBlock(b);
  }

  // ------------------------------------------------------------------------------------------ изменения" MUT_N1="    touch(b);
    rerenderBlock(b);
    try { var mrow = b.el && b.el.querySelectorAll('.tf-stop')[b.stops.indexOf(st)]; var mbtn = mrow && mrow.querySelector('[data-tf-act=\"map\"]'); if (mbtn) mbtn.focus(); } catch (e) { /* ignore */ }
  }

  // ------------------------------------------------------------------------------------------ изменения" node reports/V10/T12_mutation_apply.js apply "$WORK/tree" FIX || exit 3
(cd "$WORK/tree" && env ${ONLY:+TRANSPORTUI_ONLY=$ONLY} node scripts/test_transport_ui.js) 2>&1 | grep -E "FAIL|RESULT"
