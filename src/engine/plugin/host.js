// API "device" que os plugins de aparelho enxergam. Roda dentro do QuickJS, um contexto por aparelho.
// É o pluginHost.js, o shims.js e o transform.js do Alado original; o que era do Node (arquivos, pausa, USB) vem de N,
// escrito em Rust (host.rs). O resultado deste arquivo é o objeto que o host.rs chama.
(function (N) {
'use strict';
// ---- o que o contexto "vm" do Node oferecia e o QuickJS não
for (const k of ['DOMException', 'InternalError', 'atob', 'btoa', 'performance', 'queueMicrotask', 'navigator']) delete globalThis[k];
const builtin = new Set(Object.getOwnPropertyNames(globalThis));
/** `nome in contexto` do original: lá os nomes da própria linguagem não contam. */
const inContext = k => k in globalThis && !builtin.has(k);

const nativeCompare = String.prototype.localeCompare;
Object.defineProperty(String.prototype, 'localeCompare', { configurable: true, writable: true, value: { localeCompare(that, locales, options) {
  const a = String(this), b = String(that), o = options || {};
  const r = N.compare(a, b, String((Array.isArray(locales) ? locales[0] : locales) ?? ''), String(o.sensitivity ?? ''), !!o.numeric, !!o.ignorePunctuation, String(o.caseFirst ?? ''));
  return r === undefined ? nativeCompare.call(a, b) : r;
} }.localeCompare });

/** RegExp.$1 … $9, lastMatch e afins: só em plugin que os cita, porque acompanhar cada busca custa. */
function needRegExpStatics(code) {
  if (!/\bRegExp\s*(\.\s*(\$|lastMatch|lastParen|leftContext|rightContext|input)|\[)/.test(code) || needRegExpStatics.on) return;
  needRegExpStatics.on = true;
  const exec = RegExp.prototype.exec;
  let m = null;
  RegExp.prototype.exec = { exec(s) { const r = exec.call(this, s); if (r) m = r; return r; } }.exec;
  const def = (names, get) => { for (const n of names) Object.defineProperty(RegExp, n, { configurable: true, get, set() {} }); };
  for (let i = 1; i < 10; i++) def(['$' + i], () => m?.[i] ?? '');
  def(['lastMatch', '$&'], () => m?.[0] ?? '');
  def(['lastParen', '$+'], () => (m && m.length > 1 ? m[m.length - 1] ?? '' : ''));
  def(['input', '$_'], () => m?.input ?? '');
  def(['leftContext', '$`'], () => (m ? m.input.slice(0, m.index) : ''));
  def(['rightContext', "$'"], () => (m ? m.input.slice(m.index + m[0].length) : ''));
}

// ---- setTimeout e companhia: a thread do aparelho dorme até o próximo (N.nextTimer) e chama runTimers()
const timers = new Map();
let lastTimer = 0;
class Timeout {
  constructor(fn, ms, args, repeat) {
    if (typeof fn !== 'function') { const e = new TypeError('The "callback" argument must be of type function.'); e.code = 'ERR_INVALID_ARG_TYPE'; throw e; }
    ms = +ms;
    this.ms = ms >= 1 && ms <= 0x7fffffff ? Math.trunc(ms) : 1;
    this.fn = fn; this.args = args; this.repeat = repeat; this.id = ++lastTimer;
    this.refresh();
  }
  refresh() { this.at = N.now() + this.ms; timers.set(this.id, this); schedule(); return this; }
  ref() { return this; } unref() { return this; } hasRef() { return true; }
  close() { clearTimer(this); return this; }
  [Symbol.toPrimitive]() { return this.id; }
}
const schedule = () => { let at = -1; for (const t of timers.values()) if (at < 0 || t.at < at) at = t.at; N.nextTimer(at); };
const setTimeout = (fn, ms, ...args) => new Timeout(fn, ms, args, false);
const setInterval = (fn, ms, ...args) => new Timeout(fn, ms, args, true);
const clearTimer = t => { if (timers.delete(t instanceof Timeout ? t.id : Number(t))) schedule(); };
function runTimers(onError) {
  const now = N.now();
  for (const t of [...timers.values()].filter(t => t.at <= now).sort((a, b) => a.at - b.at || a.id - b.id)) {
    if (!timers.has(t.id)) continue; // outro timer o cancelou
    if (t.repeat) t.at = N.now() + t.ms; else timers.delete(t.id);
    try { t.fn(...t.args); } catch (e) { onError(e); }
  }
  schedule();
}

// ---- TextEncoder / TextDecoder (utf-8, utf-16le e latin1; a conversão é feita em Rust)
class TextEncoder {
  get encoding() { return 'utf-8'; }
  encode(s = '') { return N.utf8(String(s)); }
  encodeInto(s, dest) {
    let read = 0, written = 0;
    for (const c of String(s)) { const b = N.utf8(c); if (written + b.length > dest.length) break; dest.set(b, written); written += b.length; read += c.length; }
    return { read, written };
  }
}
const LABELS = { 'utf-8': 'utf-8', utf8: 'utf-8', 'unicode-1-1-utf-8': 'utf-8', 'utf-16le': 'utf-16le', 'utf-16': 'utf-16le', 'ucs-2': 'utf-16le', unicode: 'utf-16le', latin1: 'windows-1252', ascii: 'windows-1252', 'us-ascii': 'windows-1252', 'iso-8859-1': 'windows-1252', 'windows-1252': 'windows-1252', cp1252: 'windows-1252' };
class TextDecoder {
  #enc; #fatal; #bom;
  constructor(label = 'utf-8', { fatal = false, ignoreBOM = false } = {}) {
    this.#enc = LABELS[String(label).trim().toLowerCase()];
    if (!this.#enc) { const e = new RangeError(`The "${label}" encoding is not supported`); e.code = 'ERR_ENCODING_NOT_SUPPORTED'; throw e; }
    this.#fatal = !!fatal; this.#bom = !!ignoreBOM;
  }
  get encoding() { return this.#enc; } get fatal() { return this.#fatal; } get ignoreBOM() { return this.#bom; }
  decode(data = new Uint8Array(0)) {
    const b = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
    const s = N.decode(b.slice(), this.#enc);
    if (s === undefined || this.#fatal && s[1]) { const e = new TypeError(`The encoded data was not valid for encoding ${this.#enc}`); e.code = 'ERR_ENCODING_INVALID_ENCODED_DATA'; throw e; }
    return !this.#bom && s[0].charCodeAt(0) === 0xfeff ? s[0].slice(1) : s[0];
  }
}
// ---- transform.js// Converte um módulo ES de plugin em script executável num contexto vm.
// - "export function X" -> "function X" + registro em __exports
// - imports "@Alado/..." -> módulos internos (shims); "@SignalRGB/", "@rgb/", "@RGBStudio/" e "@Hydraflow/" são
//   apelidos de compatibilidade (nomes antigos), para plugins de terceiros não quebrarem
// - imports relativos -> carregados via __require

function transformModule(source) {
  const exported = new Set();
  let code = source.replace(/^﻿/, '');

  code = code.replace(/import\s*\{([^}]*)\}\s*from\s*["']([^"']+)["'];?/g, (_, names, from) => {
    const list = names.split(',').map(s => s.trim()).filter(Boolean)
      .map(s => s.replace(/\s+as\s+/, ': '));
    return `const { ${list.join(', ')} } = __require(${JSON.stringify(from)});`;
  });
  code = code.replace(/import\s+([A-Za-z_$][\w$]*)\s+from\s*["']([^"']+)["'];?/g,
    (_, name, from) => `const ${name} = __require(${JSON.stringify(from)}).default ?? __require(${JSON.stringify(from)});`);
  code = code.replace(/import\s*\*\s*as\s+([A-Za-z_$][\w$]*)\s+from\s*["']([^"']+)["'];?/g,
    (_, name, from) => `const ${name} = __require(${JSON.stringify(from)});`);

  code = code.replace(/export\s+default\s+(class|function)\s+([A-Za-z_$][\w$]*)/g, (m, kind, name) => { exported.add(`default=${name}`); return `${kind} ${name}`; });
  code = code.replace(/export\s+default\s+/g, '__exports.default = ');
  code = code.replace(/export\s+(async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/g, (m, a, name) => { exported.add(name); return `${a || ''}function ${name}`; });
  code = code.replace(/export\s+class\s+([A-Za-z_$][\w$]*)/g, (m, name) => { exported.add(name); return `class ${name}`; });
  code = code.replace(/export\s+(const|let|var)\s+([A-Za-z_$][\w$]*)/g, (m, kind, name) => { exported.add(name); return `${kind} ${name}`; });
  code = code.replace(/export\s*\{([^}]*)\};?/g, (_, names) => {
    for (const n of names.split(',').map(s => s.trim()).filter(Boolean)) {
      const [local, alias] = n.split(/\s+as\s+/);
      exported.add(alias ? `${alias}=${local}` : local);
    }
    return '';
  });

  const tail = [...exported].map(n => {
    const [alias, local] = n.includes('=') ? n.split('=') : [n, n];
    return `try { __exports[${JSON.stringify(alias)}] = ${local}; } catch (e) {}`;
  }).join('\n');
  return { code: `${code}\n;${tail}\n` };
}


// ---- shims.js
// Módulos internos disponíveis aos plugins via import.

function noopProxy(name, log) {
  const warned = new Set();
  const handler = {
    get(_, prop) {
      if (prop === 'default') return proxy;
      if (prop === Symbol.toPrimitive || prop === 'then') return undefined;
      return (...args) => {
        if (!warned.has(prop)) { warned.add(prop); log?.(`[aviso] ${name}.${String(prop)} não é suportado; ignorado.`); }
        return undefined;
      };
    }
  };
  const proxy = new Proxy({}, handler);
  return proxy;
}

function makeShims(ctx) {
  const { systemInfo, log } = ctx;

  class ContextError extends Error {}
  const Assert = new Proxy({}, {
    get(_, prop) {
      return (value, ...rest) => {
        const msg = rest.find(r => typeof r === 'string') || `Assert.${String(prop)} falhou`;
        const ok = prop === 'isOk' || prop === 'ok' ? !!value
          : prop === 'isNotNull' ? value != null
          : prop === 'isEqual' ? value === rest[0]
          : prop === 'isArray' ? Array.isArray(value)
          : true;
        if (!ok) throw new ContextError(msg);
        return value;
      };
    }
  });
  const errors = { Assert, ContextError, globalContext: {} };

  const systeminfo = {
    GetMotherboardInfo: () => ({ model: systemInfo.motherboard || 'Unknown', manufacturer: systemInfo.manufacturer || 'Unknown', bios: systemInfo.bios || '' }),
    GetCpuInfo: () => ({ name: systemInfo.cpu || 'Unknown' }),
    GetGpuInfo: () => ([]),
    GetRamInfo: () => ([])
  };

  const permissions = new Proxy({}, {
    get(_, prop) {
      if (prop === 'permissions') return {};
      return () => true;
    }
  });

  return {
    systeminfo: { default: systeminfo, ...systeminfo },
    errors: { default: errors, ...errors },
    permissions: { default: permissions },
    lcd: { default: noopProxy('LCD', log) },
    devicediscovery: { default: noopProxy('DeviceDiscovery', log) },
    serial: { default: noopProxy('serial', log) }
  };
}

// Prefixos de import aceitos nos plugins: "@Alado/" é o nome atual; os outros são apelidos de compatibilidade
// (nomes antigos do app e de plugins escritos para o SignalRGB) — plugins de terceiros continuam funcionando.
function shimNameFor(spec) {
  const m = spec.match(/^@(?:SignalRGB|rgb|RGBStudio|Hydraflow|Alado)\/(.+?)(?:\.js)?$/i);
  return m ? m[1].toLowerCase() : null;
}


// ---- pluginHost.js
// Executa um plugin de dispositivo num contexto vm isolado e expõe a API "device".

/** E/S que aceita tudo e não lê nada: dispositivos virtuais, leitura de metadados e testes. */
const nullIo = () => ({ failures: 0, write: b => b.length, read: () => null, sendFeature: b => b.length, getFeature: () => null, close() {} });

function hexToRgb(hex) {
  if (Array.isArray(hex)) return hex.slice(0, 3);
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(String(hex || ''));
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [0, 0, 0];
}

const ORDERS = { RGB: [0, 1, 2], RBG: [0, 2, 1], BGR: [2, 1, 0], BRG: [2, 0, 1], GBR: [1, 2, 0], GRB: [1, 0, 2] };

function formatColors(rgbFlat, count, format = 'Inline', order = 'RGB') {
  const o = ORDERS[order] || ORDERS.RGB;
  if (String(format).toLowerCase() === 'separate') {
    const a = [[], [], []];
    for (let i = 0; i < count; i++) { a[0].push(rgbFlat[i * 3 + o[0]] || 0); a[1].push(rgbFlat[i * 3 + o[1]] || 0); a[2].push(rgbFlat[i * 3 + o[2]] || 0); }
    return a;
  }
  const out = new Array(count * 3);
  for (let i = 0; i < count; i++) {
    out[i * 3] = rgbFlat[i * 3 + o[0]] || 0;
    out[i * 3 + 1] = rgbFlat[i * 3 + o[1]] || 0;
    out[i * 3 + 2] = rgbFlat[i * 3 + o[2]] || 0;
  }
  return out;
}

function toBool(v) { return v === true || v === 1 || v === '1' || String(v).toLowerCase() === 'true'; }

function convertParam(p, value) {
  const v = value === undefined ? p.default : value;
  switch (String(p.type).toLowerCase()) {
    case 'number': case 'hue': case 'int': case 'float': return Number(v);
    case 'boolean': return toBool(v);
    default: return v == null ? '' : String(v);
  }
}

function loadSource(file, cache) {
  if (!cache.has(file)) cache.set(file, transformModule(N.readFile(file)));
  return cache.get(file);
}

/**
 * Cria uma instância de plugin.
 * opts: { file, io (HID ou virtual), endpoint, endpoints, systemInfo, log(linha), params }
 */
class PluginInstance {
  constructor(opts) {
    this.opts = opts;
    this.file = opts.file;
    this.io = opts.io;
    this.logs = [];
    this.state = {
      name: null, size: [1, 1], ledNames: [], ledPositions: [], image: '',
      subdevices: new Map(), channels: new Map(), ledLimit: 0, frameRate: 30, properties: []
    };
    this.frame = { device: null, subs: {}, channels: {} };
    this.pulse = { channels: new Set(), started: 0 };
    this.lastReadSize = 0;
    this.dirty = true;
    this._build();
  }

  log(level, msg) {
    const line = { t: Date.now(), level, msg: typeof msg === 'string' ? msg : (() => { try { return JSON.stringify(msg); } catch { return String(msg); } })() };
    this.logs.push(line);
    if (this.logs.length > 600) this.logs.splice(0, this.logs.length - 600);
    this.opts.log?.(line);
  }

  _deviceApi() {
    const self = this;
    const st = this.state;
    const touch = () => { self.dirty = true; };
    const sub = name => st.subdevices.get(name);
    const sample = (buf, w, x, y) => {
      if (!buf) return [0, 0, 0];
      const i = (Math.floor(y) * w + Math.floor(x)) * 3;
      if (x < 0 || y < 0 || x >= w || i < 0 || i + 2 >= buf.length) return [0, 0, 0];
      return [buf[i] || 0, buf[i + 1] || 0, buf[i + 2] || 0];
    };
    const pad = (data, length) => {
      data = data || [];
      if (!Array.isArray(data) && !ArrayBuffer.isView(data) || length && !(Number.isInteger(length) && length > 0)) {
        const arr = Array.from(data, v => Number(v) & 0xff);
        if (length && arr.length < length) while (arr.length < length) arr.push(0);
        if (length && arr.length > length) arr.length = length;
        return Uint8Array.from(arr);
      }
      // caminho comum: direto para bytes (guardar num Uint8Array já faz o "& 0xff")
      const n = length || data.length, m = Math.min(n, data.length), b = new Uint8Array(n);
      for (let i = 0; i < m; i++) { const v = data[i]; b[i] = typeof v === 'number' ? v : Number(v); }
      return b;
    };
    const pulseColor = () => {
      const t = (Date.now() - self.pulse.started) / 1000;
      const k = Math.round((Math.sin(t * Math.PI * 2) * 0.5 + 0.5) * 255);
      return '#' + [k, k, k].map(v => v.toString(16).padStart(2, '0')).join('');
    };

    const api = {
      setName(n) { st.name = String(n); touch(); },
      getName() { return st.name; },
      setSize(w, h) { if (Array.isArray(w)) [w, h] = w; st.size = [Math.max(1, w | 0), Math.max(1, h | 0)]; touch(); },
      setControllableLeds(names, positions) { st.ledNames = [...(names || [])]; st.ledPositions = (positions || []).map(p => [p[0], p[1]]); touch(); },
      getLedCount() { return st.ledPositions.length; },
      setImageFromUrl(url) { st.image = String(url || ''); touch(); },
      setImageFromBase64() {},
      setFrameRateTarget(fps) { st.frameRate = Math.max(1, Math.min(144, Number(fps) || 30)); self.opts.onRate?.(st.frameRate); },
      SetLedLimit(n) { st.ledLimit = Number(n) || 0; },

      createSubdevice(name) { if (!st.subdevices.has(name)) st.subdevices.set(name, { name, displayName: name, size: [1, 1], ledNames: [], ledPositions: [], image: '' }); touch(); },
      removeSubdevice(name) { st.subdevices.delete(name); touch(); },
      setSubdeviceName(name, display) { const s = sub(name); if (s) { s.displayName = String(display); touch(); } },
      setSubdeviceSize(name, w, h) { const s = sub(name); if (s) { s.size = [Math.max(1, w | 0), Math.max(1, h | 0)]; touch(); } },
      setSubdeviceLeds(name, names, positions) { const s = sub(name); if (s) { s.ledNames = [...(names || [])]; s.ledPositions = (positions || []).map(p => [p[0], p[1]]); touch(); } },
      setSubdeviceImage(name, url) { const s = sub(name); if (s) { s.image = String(url || ''); touch(); } },
      setSubdeviceImageUrl(name, url) { const s = sub(name); if (s) { s.image = String(url || ''); touch(); } },
      getSubdevices() { return [...st.subdevices.keys()]; },

      color(x, y) {
        const f = self.frame.device;
        return f ? sample(f.data, f.w, x, y) : [0, 0, 0];
      },
      subdeviceColor(name, x, y) {
        const f = self.frame.subs[name];
        return f ? sample(f.data, f.w, x, y) : [0, 0, 0];
      },
      createColorArray(color, count, format = 'Inline', order = 'RGB') {
        const c = hexToRgb(color);
        const flat = new Array(count * 3);
        for (let i = 0; i < count; i++) { flat[i * 3] = c[0]; flat[i * 3 + 1] = c[1]; flat[i * 3 + 2] = c[2]; }
        return formatColors(flat, count, format, order);
      },

      addChannel(name, ledLimit = 204) { st.channels.set(name, { name, ledLimit: Number(ledLimit) || 0 }); touch(); },
      removeChannel(name) { st.channels.delete(name); touch(); },
      channel(name) {
        const ch = st.channels.get(name);
        const colors = () => self.frame.channels[name] || new Uint8Array(0);
        const count = () => Math.min(colors().length / 3, ch?.ledLimit || Infinity);
        return {
          LedCount: count,
          ledCount: count,
          LedLimit: () => ch?.ledLimit || 0,
          getColors(format = 'Inline', order = 'RGB') { return formatColors(colors(), count(), format, order); },
          shouldPulseColors() { return self.pulse.channels.has(name); },
          getComponentNames() { return []; }
        };
      },
      getChannelNames() { return [...st.channels.keys()]; },
      getChannelPulseColor() { return pulseColor(); },
      channelPulseColor() { return pulseColor(); },

      write(data, length) { const b = pad(data, length); return self.io.write(b); },
      /** Escreve e espera a resposta do aparelho (aparelhos que só aceitam um pedido por vez). No Render() não devolve nada. */
      write_reply(data, length, timeout = 100) {
        const b = pad(data, length);
        const r = self.io.writeReply ? self.io.writeReply(b, timeout) : (self.io.write(b), self.io.read(length, timeout));
        return r && r.length ? Array.from(r) : null;
      },
      /** Valor guardado para este dispositivo entre uma abertura do app e outra; com value, guarda. */
      memory(key, value) {
        const m = self.opts.memory;
        if (value !== undefined) m?.set(String(key), value);
        return m?.get(String(key));
      },
      read(data, length, timeout = 1000) {
        const r = self.io.read(length, timeout);
        if (!r || !r.length) { self.lastReadSize = 0; return new Array(length || 0).fill(0); }
        self.lastReadSize = r.length;
        const arr = Array.from(r);
        if (length && arr.length < length) while (arr.length < length) arr.push(0);
        return arr;
      },
      input_read(data, length, timeout) { return api.read(data, length, timeout); },
      send_report(data, length) { return self.io.sendFeature(pad(data, length)); },
      get_report(data, length) {
        const r = self.io.getFeature((data && data[0]) || 0, length);
        self.lastReadSize = r ? r.length : 0;
        const arr = r ? Array.from(r) : [];
        while (length && arr.length < length) arr.push(0);
        return arr;
      },
      getLastReadSize() { return self.lastReadSize; },
      flush() { for (let i = 0; i < 64; i++) { const r = self.io.read(0, 0); if (!r || !r.length) break; } self.lastReadSize = 0; },
      clearReadBuffer() { api.flush(); },
      pause(ms) { const n = Number(ms) || 0; if (self.io.pause) self.io.pause(n); else N.sleep(n); },
      set_endpoint(iface, usage, usagePage, collection) {
        const ok = self.io.setEndpoint?.({ interface: iface, usage, usage_page: usagePage, collection });
        if (!ok) self.log('warning', `set_endpoint(${iface}, ${usage}, ${usagePage}) não encontrado`);
        return ok;
      },
      getHidEndpoints() { return self.opts.endpoints || []; },
      getHidInfo() { return self.opts.endpoint || {}; },
      productId() { return self.opts.endpoint?.product_id ?? 0; },
      vendorId() { return self.opts.endpoint?.vendor_id ?? 0; },
      bulk_transfer() { self.log('warning', 'bulk_transfer não suportado'); return 0; },
      control_transfer() { self.log('warning', 'control_transfer não suportado'); return 0; },

      addProperty(p) {
        if (!p || !p.property) return;
        st.properties = st.properties.filter(x => x.property !== p.property).concat([p]);
        if (!inContext(p.property) || self.context[p.property] === undefined) self.context[p.property] = convertParam(p, self.opts.params?.[p.property]);
        touch();
      },
      removeProperty(name) { st.properties = st.properties.filter(x => x.property !== name); touch(); },
      getProperty(name) { return { value: self.context[name] }; },

      fanControlDisabled() { return true; },
      createFanControl() {}, removeFanControl() {}, setRPM() {}, getNormalizedFanlevel() { return 0; }, getFanlevel() { return 0; },
      createTemperatureSensor() {}, SetTemperature() {}, removeTemperatureSensor() {},
      lcdControlAllowed() { return false; },
      addFeature(name) {
        // recursos opcionais (bateria, mouse, ...) viram objetos neutros no escopo global do plugin
        if (name && self.context && self.context[name] === undefined) self.context[name] = noopProxy(String(name), m => self.log('warning', m));
        return self.context?.[name];
      },
      notify(title, desc) { self.log('info', `[notificação] ${title}${desc ? ': ' + desc : ''}`); },
      log(msg, opts) { self.log(typeof opts === 'object' && opts?.level ? opts.level : 'info', msg); },
      repollName() {}, setDeviceType() {}, setSubdeviceType() {}
    };

    const warned = new Set();
    return new Proxy(api, {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (typeof prop === 'symbol') return undefined;
        if (!warned.has(prop)) { warned.add(prop); self.log('warning', `API device.${prop} não suportada — ignorada`); }
        return () => undefined;
      }
    });
  }

  _build() {
    const cache = new Map();
    const shims = makeShims({ systemInfo: this.opts.systemInfo || {}, log: m => this.log('warning', m) });
    const device = this._deviceApi();
    const consoleShim = {
      log: (...a) => this.log('info', a.map(String).join(' ')),
      info: (...a) => this.log('info', a.map(String).join(' ')),
      warn: (...a) => this.log('warning', a.map(String).join(' ')),
      error: (...a) => this.log('error', a.map(String).join(' ')),
      debug: () => {}, trace: () => {}
    };
    // o contexto do plugin é este motor JavaScript inteiro: um por aparelho
    this.context = globalThis;
    Object.assign(globalThis, { device, console: consoleShim, __exports: {}, setTimeout, clearTimeout: clearTimer, setInterval, clearInterval: clearTimer, TextEncoder, TextDecoder });
    const ctx = this.context;
    const self = this;
    ctx.__require = function (spec) {
      const shim = shimNameFor(spec);
      if (shim) return shims[shim] || { default: undefined };
      if (spec.startsWith('.')) {
        const full = N.resolve(self.file, spec);
        const key = '__mod:' + full;
        if (!ctx[key]) {
          const { code } = loadSource(full, cache);
          const wrapped = `(function(__exports){\n${code}\nreturn __exports;})({})`;
          ctx[key] = N.evalScript(wrapped, full, 5000);
        }
        return ctx[key];
      }
      throw new Error(`Módulo não suportado: ${spec}`);
    };
    const { code } = loadSource(this.file, cache);
    needRegExpStatics(code);
    N.evalScript(code, this.file, 8000);
    this.exports = ctx.__exports;
  }

  has(fn) { return typeof this.exports[fn] === 'function' || typeof this.context[fn] === 'function'; }

  call(fn, ...args) {
    const f = typeof this.exports[fn] === 'function' ? this.exports[fn] : this.context[fn];
    if (typeof f !== 'function') return undefined;
    return f(...args);
  }

  value(fn, fallback) {
    try { const v = this.call(fn); return v === undefined ? fallback : v; } catch { return fallback; }
  }

  parameters() {
    let base = [];
    try { base = this.call('ControllableParameters') || []; } catch (e) { this.log('error', 'ControllableParameters: ' + e.message); }
    const all = [...base, ...this.state.properties];
    const seen = new Set();
    return all.filter(p => p && p.property && !seen.has(p.property) && seen.add(p.property));
  }

  applyParams(values = {}) {
    for (const p of this.parameters()) this.context[p.property] = convertParam(p, values[p.property]);
  }

  setParam(name, value) {
    const p = this.parameters().find(x => x.property === name);
    if (!p) return;
    this.context[name] = convertParam(p, value);
    const cb = `on${name}Changed`;
    try { if (this.has(cb)) this.call(cb); } catch (e) { this.log('error', `${cb}: ${e.message}`); }
  }

  initialize() {
    const size = this.value('Size', [1, 1]);
    this.state.size = Array.isArray(size) ? [Math.max(1, size[0] | 0), Math.max(1, size[1] | 0)] : [1, 1];
    this.state.ledNames = [...(this.value('LedNames', []) || [])];
    this.state.ledPositions = (this.value('LedPositions', []) || []).map(p => [p[0], p[1]]);
    this.state.name = this.state.name || this.value('Name', N.stem(this.file));
    this.state.image = this.value('ImageUrl', '') || '';
    this.applyParams(this.opts.params);
    this.call('Initialize');
    this.dirty = true;
  }

  render() { this.call('Render'); }
  shutdown(suspending = false) { try { this.call('Shutdown', suspending); } catch (e) { this.log('error', 'Shutdown: ' + e.message); } }

  descriptor() {
    const st = this.state;
    return {
      name: st.name,
      size: st.size,
      ledNames: st.ledNames,
      ledPositions: st.ledPositions,
      image: st.image,
      deviceType: String(this.value('DeviceType', 'other') || 'other').toLowerCase(),
      publisher: this.value('Publisher', ''),
      defaultPosition: this.value('DefaultPosition', null),
      defaultScale: this.value('DefaultScale', null),
      subdevices: [...st.subdevices.values()].map(s => ({ ...s })),
      channels: [...st.channels.values()].map(c => ({ ...c })),
      parameters: this.parameters(),
      frameRate: st.frameRate
    };
  }
}

/** Avalia um plugin apenas para ler metadados (sem hardware). */
function probePlugin(file, systemInfo) {
  const inst = new PluginInstance({ file, io: nullIo(), systemInfo, log: () => {} });
  const pid = inst.value('ProductId', []);
  return {
    file,
    name: inst.value('Name', N.stem(file)),
    vendorId: inst.value('VendorId', null),
    productIds: Array.isArray(pid) ? pid : [pid],
    type: String(inst.value('Type', 'hid') || 'hid').toLowerCase(),
    deviceType: String(inst.value('DeviceType', 'other') || 'other').toLowerCase()
  };
}


// ---- o que o host.rs chama. Cada função devolve null (deu certo) ou o erro, como { m: mensagem, s: pilha }.
const failure = e => ({ m: String(e?.message), s: e?.stack ? `${e}\n${e.stack}` : String(e?.message) });
const attempt = fn => { try { fn(); return null; } catch (e) { return JSON.stringify(failure(e)); } };

/** E/S USB: a lógica do quadro (fila, espera, falhas) está em io.rs. */
const hidIo = endpoints => ({
  write: b => N.write(b), writeReply: (b, ms) => N.writeReply(b, Number(ms) || 0),
  read: (_len, timeout) => N.read(Math.max(0, timeout | 0)), sendFeature: b => N.sendFeature(b),
  getFeature: (id, len) => N.getFeature(Number(id) || 0, typeof len === 'number' ? len : -1), pause: ms => N.pause(ms),
  setEndpoint(q) {
    const ep = endpoints.find(e => e.interface === q.interface &&
      (q.usage === undefined || e.usage === q.usage) && (q.usage_page === undefined || e.usage_page === q.usage_page));
    return ep ? N.open(ep.path) : false;
  },
  close() {}
});
const memory = {
  get(key) { const s = N.memoryGet(key); return s === undefined ? undefined : JSON.parse(s); },
  set(key, value) { const s = JSON.stringify(value); if (s !== undefined) N.memorySet(key, s); }
};

let inst = null;
const text = v => (v === undefined ? undefined : String(v));
return {
  PluginInstance, transformModule, runTimers,
  isPlugin: source => /export\s+(function|const|let|var)\s+(VendorId|Type)\b/.test(source),
  probe: (file, systemInfo) => JSON.stringify(probePlugin(file, JSON.parse(systemInfo))),
  /** Posição da interface que o plugin aceita (Validate) ou a primeira; -1 se nenhuma servir. */
  choose(file, eps, systemInfo) {
    const probe = new PluginInstance({ file, io: nullIo(), systemInfo: JSON.parse(systemInfo) });
    if (!probe.has('Validate')) return 0;
    return JSON.parse(eps).findIndex(ep => { try { return !!probe.call('Validate', ep); } catch { return false; } });
  },
  create: (file, virtual, endpoint, endpoints, systemInfo, params) => attempt(() => {
    const eps = JSON.parse(endpoints), one = JSON.parse(endpoint);
    inst = new PluginInstance({
      file, io: virtual ? nullIo() : hidIo(eps), endpoint: eps.find(e => e.path === one.path) || one, endpoints: eps,
      systemInfo: JSON.parse(systemInfo), params: JSON.parse(params), memory, onRate: N.rate,
      log: l => N.log(text(l.level), text(l.msg))
    });
  }),
  init: () => attempt(() => inst.initialize()),
  render: () => attempt(() => inst.render()),
  frame(f) { inst.frame = f; },
  takeDirty() { const d = inst.dirty; inst.dirty = false; return d; },
  shutdown(suspending) { inst.shutdown(suspending); },
  setParam: (name, value) => attempt(() => inst.setParam(name, value === undefined ? undefined : JSON.parse(value))),
  /** "Salvar no dispositivo": { r: resposta do plugin } ou { e: erro }. */
  save(mode) { try { return JSON.stringify({ r: inst.call('SaveToDevice', { mode }) || {} }); } catch (e) { return JSON.stringify({ e: String(e?.message) }); } },
  pulse(channel) {
    inst.pulse.started = Date.now();
    for (const c of channel ? [channel] : [...inst.state.channels.keys()]) inst.pulse.channels.add(c);
    return inst.pulse.channels.size;
  },
  pulseEnd() { inst.pulse.channels.clear(); },
  snapshot: virtual => JSON.stringify({ descriptor: inst.descriptor(), hardwareSave: !virtual && inst.has('SaveToDevice')
    ? { supported: true, modes: inst.value('HardwareSaveModes', ['static']) } : { supported: false, reason: inst.value('HardwareSaveReason', 'plugin') || 'plugin' } })
};
})
