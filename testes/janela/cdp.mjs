// Medidor comum às duas versões (protocolo de depuração do Chromium).
import fs from 'fs';
export async function connect(port, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      const l = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const p = l.find(x => x.type === 'page' && /index\.html/.test(x.url));
      if (p) { const ws = new WebSocket(p.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
        let id = 0; const wait = new Map(), errs = [];
        ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) { const w = wait.get(m.id); wait.delete(m.id); m.error ? w[1](new Error(m.error.message)) : w[0](m.result); } else if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); else if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) errs.push(m.params.args.map(a => a.value ?? a.description).join(' ')); else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errs.push(m.params.entry.text + ' ' + (m.params.entry.url || '')); };
        const send = (method, params = {}) => new Promise((r, j) => { wait.set(++id, [r, j]); ws.send(JSON.stringify({ id, method, params })); });
        const ev = async x => { const r = await send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
        await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
        return { send, ev, errs, close: () => ws.close() }; }
    } catch {}
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error('sem página na porta ' + port);
}
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export async function shot(c, file) { const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.data, 'base64')); }
