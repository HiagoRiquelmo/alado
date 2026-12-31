const [a, b] = process.argv.slice(2).map(f => JSON.parse(require('fs').readFileSync(f))); let bad = 0, n = 0;
a.forEach((x, i) => { const p = x.log.map(l => JSON.stringify(l)), q = b[i].log.map(l => JSON.stringify(l)); n += p.length; const k = p.findIndex((l, j) => l !== q[j]); if (k >= 0 || p.length !== q.length) { bad++; if (bad <= 8) { const j = k < 0 ? p.length : k; console.log('DIFERENTE', x.name, '\n  orig', p.slice(j, j + 2).join(' '), '\n  rust', q.slice(j, j + 2).join(' ')); } } });
console.log(`${a.length} / ${b.length} situações, ${n} passos, ${bad} diferentes`);
