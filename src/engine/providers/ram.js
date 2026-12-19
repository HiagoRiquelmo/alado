'use strict';
// Provedor "ram": o que o auxiliar SMBus do Alado controla (src/smbus, roda elevado): pentes de memória RGB (Corsair e
// ENE/"Aura Sync") e placas-mãe ASRock (Polychrome), cuja iluminação também fica no SMBus e não no USB.
// O motor só entrega as cores ao auxiliar por um soquete local; o SMBus em si é com ele.
const { connectHelper } = require('../../smbus/protocol');
const { deviceId, lineDescriptor, ledNames, sampleLeds, rateLimit, statusHolder } = require('../devices');

const ORDERS = ['RGB', 'RBG', 'GRB', 'GBR', 'BRG', 'BGR'];
/** [r,g,b] na ordem de cor da fita ligada ao conector. */
const reorder = (rgb, order) => (ORDERS.includes(order) ? [...order].map(c => rgb['RGB'.indexOf(c)]) : rgb);
const HEADERS = new Set(['header1', 'header2', 'argb']); // conectores: cada um é posicionado à parte no layout

function create(ctx) {
  const { state, t } = ctx;
  let cfg = { enabled: false, connFile: '' };
  let client = null;
  const status = statusHolder(ctx.send, 'ram', { connected: false });
  // Cada gravação de cor num pente prende o processador do auxiliar por alguns ms (o driver espera o SMBus terminar):
  // a 30/s em dois pentes isso era ~16% de um núcleo. Então: no máximo 25/s, e quanto menor a diferença para o que o
  // pente já mostra (maior canal, em níveis de 255), mais ela pode esperar. Uma transição lenta anda em passos que o
  // olho não separa; um clarão ou batida vai na hora.
  const due = rateLimit(40);
  const BOARD_MS = 100; // placa-mãe: 2 transferências e 2 ms de espera por zona — 10 quadros por segundo bastam
  const WAIT = [[3, 300], [8, 90]]; // [diferença até, espera em ms]
  const RETRY_MS = 500; // depois de uma gravação que falhou
  const last = new Map(); // id → { rgb, at } última gravação
  const sent = {
    /** 'send' | 'same' (nada a fazer) | 'wait' (diferença pequena: regrava quando a espera dela passar) */
    worth(id, rgb, now) {
      const prev = last.get(id);
      if (prev && prev.rgb.length === rgb.length) {
        let max = 0;
        for (let i = 0; i < rgb.length; i++) { const d = Math.abs(rgb[i] - prev.rgb[i]); if (d > max) max = d; }
        if (max === 0) return 'same';
        const step = WAIT.find(([diff]) => max <= diff);
        if (step && now - prev.at < step[1]) return 'wait';
      }
      last.set(id, { rgb, at: now });
      return 'send';
    },
    since: (id, now) => now - (last.get(id)?.at ?? -Infinity),
    forget(id) { if (id === undefined) last.clear(); else last.delete(id); }
  };
  const idOf = addr => deviceId('ram', addr.toString(16));
  const mine = () => [...state.devices.values()].filter(rt => rt.provider === 'ram');
  const isBoard = dimm => dimm.kind === 'asrock';
  const nameOf = rt => (isBoard(rt.dimm) ? rt.dimm.name : t('ram.dimmName', { name: rt.dimm.name, n: rt.dimmIndex + 1 }));
  const zoneName = z => t(`ram.zone.${z.role}`) + (z.n ? ` ${z.n}` : '');

  /** Placa-mãe: os LEDs dela numa linha e cada conector como uma parte separada, para pôr a fita ou a fan no lugar dela. */
  function boardDescriptor(rt) {
    const onBoard = rt.dimm.zones.filter(z => !HEADERS.has(z.role));
    const desc = lineDescriptor({ name: nameOf(rt), ledNames: onBoard.map(zoneName), deviceType: 'motherboard', publisher: 'Alado', scale: 12 });
    desc.size = [Math.max(1, onBoard.length), 1];
    desc.subdevices = rt.dimm.zones.filter(z => HEADERS.has(z.role)).map(z => (
      { name: subName(z), displayName: zoneName(z), size: [3, 3], ledNames: [zoneName(z)], ledPositions: [[1, 1]], image: '' }));
    const order = (property, label) => ({ property, group: 'avançado', label: t(label), type: 'combobox', values: ORDERS, default: 'RGB' });
    desc.parameters = [];
    if (rt.dimm.zones.some(z => z.role.startsWith('header'))) desc.parameters.push(order('headerOrder', 'ram.headerOrder'));
    if (rt.dimm.zones.some(z => z.role === 'argb')) desc.parameters.push(order('argbOrder', 'ram.argbOrder'));
    return desc;
  }
  const subName = z => z.role + (z.n || '');
  /** Cores da placa na ordem das zonas que o auxiliar informou. Vazio enquanto não houver quadro. */
  function boardColors(rt) {
    const f = state.frames[rt.id];
    if (!f) return [];
    const own = sampleLeds(f.device, rt.desc.ledPositions);
    let i = 0;
    return rt.dimm.zones.map(z => {
      if (!HEADERS.has(z.role)) return own[i++] || [0, 0, 0];
      const c = sampleLeds(f.subs?.[subName(z)], [[1, 1]])[0] || [0, 0, 0];
      return reorder(c, z.role === 'argb' ? rt.params.argbOrder : rt.params.headerOrder);
    });
  }
  const describe = rt => (isBoard(rt.dimm) ? boardDescriptor(rt)
    : lineDescriptor({ name: nameOf(rt), ledNames: ledNames(rt.dimm.leds), vertical: true, deviceType: 'ram', publisher: 'Alado', scale: 8 }));

  function hello(m) {
    ctx.removeProvider('ram');
    sent.forget(); // pentes redetectados podem ter voltado ao estado de fábrica: reenviar tudo
    (m.dimms || []).forEach((d, i) => {
      const id = idOf(d.addr), enabled = ctx.isEnabled(id);
      const rt = { id, provider: 'ram', dimm: d, dimmIndex: i, enabled, status: enabled ? 'running' : 'disabled', error: null, fresh: true, params: { ...state.settings[id]?.params } };
      rt.desc = describe(rt);
      state.devices.set(id, rt);
    });
    status.set({ connected: true, bus: m.bus, error: m.error || null, count: (m.dimms || []).length });
    ctx.pushDevices();
  }

  function connect() {
    if (!cfg.enabled || client) return;
    client = connectHelper(cfg.connFile, {
      onMessage: m => {
        if (m.type === 'hello') hello(m);
        else if (m.type === 'error') {
          const rt = state.devices.get(idOf(m.addr));
          if (rt) {
            // a cor não chegou ao pente: manda de novo daqui a pouco (barramento ocupado costuma ser passageiro)
            sent.forget(rt.id); rt.fresh = true;
            rt.errorAt = performance.now();
            if (rt.error !== m.error) { rt.error = m.error; ctx.publish(rt); }
          }
        }
      },
      onClose: () => {
        client = null; sent.forget();
        const changed = ctx.removeProvider('ram');
        status.set({ connected: false });
        if (changed) ctx.pushDevices();
      }
    });
  }

  return {
    name: 'ram',
    announce: () => status.announce(),
    configure(payload) {
      if (!payload.ram) return;
      cfg = { ...cfg, ...payload.ram };
      if (cfg.enabled) connect(); else client?.close();
    },
    poll: connect,
    rescan: connect,
    redetect() { client?.send({ cmd: 'detect' }); },
    render(now) {
      if (!client || !due(now)) return;
      for (const rt of mine()) {
        if (rt.status !== 'running' || !rt.fresh || now - rt.errorAt < RETRY_MS) continue;
        // o auxiliar só avisa quando falha: erro que não se repetiu em 3 s de envios já passou
        if (rt.error && now - rt.errorAt > 3000) { rt.error = null; ctx.publish(rt); }
        const board = isBoard(rt.dimm);
        if (board && sent.since(rt.id, now) < BOARD_MS) continue;
        const colors = board ? boardColors(rt) : sampleLeds(state.frames[rt.id]?.device, rt.desc.ledPositions);
        if (!colors.length) continue;
        const rgb = colors.flat();
        const w = sent.worth(rt.id, rgb, now); // só envia quando muda de forma visível (SMBus é lento)
        rt.fresh = w === 'wait';
        if (w !== 'send') continue;
        client.send({ cmd: 'colors', addr: rt.dimm.addr, rgb });
      }
    },
    publish: rt => ({
      plugin: { name: t('engine.ramPlugin'), file: '' },
      endpoint: { product: rt.dimm.name, manufacturer: rt.dimm.vendor || 'Corsair', location: `SMBus 0x${rt.dimm.addr.toString(16)}`, firmware: rt.dimm.firmware },
      descriptor: rt.desc
    }),
    setEnabled(rt, on) { ctx.toggle(rt, on); sent.forget(rt.id); },
    setParam(rt, name, value) { rt.params[name] = value; },
    reload() { client?.send({ cmd: 'detect' }); },
    // Corsair: sem gravação documentada (o modo de memória do iCUE é fechado). ENE: gravar gasta a flash do chip — não usado.
    // ASRock: o comando que grava não é documentado.
    hardwareSave: rt => ({ supported: false, reason: isBoard(rt.dimm) ? 'board' : 'ram' }),
    relabel() { for (const rt of mine()) rt.desc = describe(rt); },
    shutdown() { client?.close(); }
  };
}

module.exports = { create };
