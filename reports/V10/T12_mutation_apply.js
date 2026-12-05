// V10-T12: применение одной мутации к файлам копии дерева (вызывается из T12_mutation_check.sh).
//   node T12_mutation_apply.js apply <каталог_дерева> <id>   — env MUT_F1/MUT_O1/MUT_N1 [+ MUT_F2/MUT_O2/MUT_N2]: замена ровно одного вхождения
//   node T12_mutation_apply.js count <каталог_исходников> <id> — только число вхождений шаблонов (DRY=1)
const fs = require('fs'), path = require('path');
const [mode, dir, id] = process.argv.slice(2);
const E = process.env;
const pairs = [[E.MUT_F1, E.MUT_O1, E.MUT_N1]];
if (E.MUT_F2) pairs.push([E.MUT_F2, E.MUT_O2, E.MUT_N2]);
let bad = false;
for (const [f, o, n] of pairs) {
  const p = path.join(dir, f);
  let s = fs.readFileSync(p, 'utf8');
  const c = s.split(o).length - 1;
  if (mode === 'count') { console.log(id + ' ' + f + ': вхождений ' + c); if (c !== 1) bad = true; continue; }
  if (c !== 1) { console.error('МУТАЦИЯ НЕ ПРИМЕНИЛАСЬ: ' + f + ': вхождений ' + c); bad = true; continue; }
  const i = s.indexOf(o);
  s = s.slice(0, i) + n + s.slice(i + o.length);
  fs.writeFileSync(p, s);
}
process.exit(bad ? 3 : 0);
