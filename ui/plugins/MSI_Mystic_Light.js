// Alado — plugin próprio: placas-mãe MSI com Mystic Light USB (LEDs da placa, conectores JRGB, JRAINBOW/JARGB e JAF).
// Protocolo (fatos de hardware conferidos com o projeto OpenRGB; implementação própria). Há três gerações, e quem diz
// qual é a da placa é o tamanho do relatório "feature" 0x52 que ela devolve:
//   162 bytes  Z390, X399, B450 Carbon: uma cor por zona (0x52)
//   185 bytes  B450 MAX até B760/Z790/B650: estado das zonas (0x52) e cores por LED (0x53)
//   outro      B850/X870/Z890: configuração (0x50, 290 bytes) e cores por conector (0x51, 727 bytes)
// Segurança: o controlador da MSI já estragou em placas não testadas por programas de terceiros. Por isso:
//   - só funcionam os modelos desta lista, todos já testados por usuários do OpenRGB;
//   - nada é escrito antes de a placa responder com o tamanho de relatório esperado para ela;
//   - o último byte dos relatórios de estado é "gravar na memória": aqui ele é sempre 0.
import systeminfo from "@rgb/systeminfo";

const VID_MSI = 0x1462;
const VID_COMMON = 0x0DB0; // placas mais novas: um número só para todas; o modelo vem no número de série
const PID_COMMON = 0x0076;

// ---------- modelos ----------
// Conectores: R = JRGB1 · S = JRGB2 · 1, 2, 3 = JRAINBOW1..3 · C = JCORSAIR
// mode: "led" (cor por LED), "zone" (uma cor por zona), "static" (sem modo direto: cor fixa por zona)
const b = (leds, pipe1, pipe2, jrgb, conn, mode = "led", extra = {}) => ({ leds, pipe1, pipe2, jrgb, conn, mode, showLeds: true, ...extra });
const hid = (...a) => ({ ...b(...a), showLeds: false }); // LEDs que existem na tabela da placa, mas não são controláveis
const BOARDS_185 = {
	0x7B93: b(6, 1, 0, 1, "R12", "zone"),    // MPG X570 GAMING PRO CARBON WIFI
	0x7C34: hid(0, 1, 1, 1, "R12", "zone"),  // MEG X570 GODLIKE
	0x7C35: hid(0, 1, 0, 1, "R12", "zone"),  // MEG X570 ACE
	0x7C36: b(6, 1, 0, 1, "R12", "zone"),    // PRESTIGE X570 CREATION
	0x7C37: b(6, 0, 0, 2, "RS12", "zone"),   // MPG X570 GAMING PLUS
	0x7C84: b(6, 0, 0, 2, "RS12", "zone"),   // MAG X570 TOMAHAWK WIFI
	0x7E28: b(6, 0, 0, 2, "RS12", "zone"),   // PRO A620M-B
	0x7C59: hid(0, 8, 0, 1, "R12", "static"), // CREATOR TRX40
	0x7C76: b(6, 0, 0, 2, "RS12", "static"), // MPG Z490M GAMING EDGE
	0x7C83: hid(6, 0, 0, 1, "R1", "static"), // B460M PRO-VDH WIFI
	0x7C86: hid(6, 0, 0, 1, "R1", "static"), // MPG B460I GAMING EDGE
	0x7D88: hid(0, 0, 0, 1, "R", "static"),  // MPG Z790-S WIFI
	0x7C56: b(6, 0, 0, 1, "R12", "led", { minFirmware: 6 }), // MPG B550 GAMING PLUS
	0x7C60: hid(6, 0, 0, 1, "R12C"),   // TRX40-A PRO
	0x7C67: hid(6, 0, 0, 1, "R1"),     // MAG B365M MORTAR
	0x7C71: b(6, 6, 0, 1, "R12C"),     // MEG Z490 ACE
	0x7C73: b(6, 4, 0, 1, "R12C"),     // MPG Z490 GAMING CARBON WIFI
	0x7C75: b(6, 0, 0, 1, "R12"),      // MPG Z490 GAMING PLUS
	0x7C77: hid(0, 0, 0, 0, "12"),     // MEG Z490I UNIFY
	0x7C79: b(6, 0, 0, 2, "RS12"),     // MPG Z490 GAMING EDGE WIFI
	0x7C80: b(6, 0, 0, 2, "RS12"),     // MAG Z490 TOMAHAWK
	0x7C02: b(6, 0, 0, 2, "RS12"),     // B450 TOMAHAWK MAX
	0x7C81: b(6, 0, 0, 2, "RS12"),     // MAG B460 TOMAHAWK
	0x7C82: hid(6, 0, 0, 1, "R1"),     // MAG B460M MORTAR WIFI
	0x7C87: hid(6, 0, 0, 2, "RS12"),   // B450M BAZOOKA MAX WIFI
	0x7C90: b(6, 4, 0, 1, "R12C"),     // MPG B550 GAMING CARBON WIFI
	0x7C91: b(6, 0, 0, 2, "RS12"),     // MAG B550 TOMAHAWK
	0x7C92: hid(6, 0, 0, 0, "1"),      // MPG B550I GAMING EDGE WIFI
	0x7C94: hid(6, 0, 0, 1, "R12"),    // MAG B550M MORTAR
	0x7C95: b(6, 0, 0, 2, "RS12"),     // B550M PRO-VDH WIFI
	0x7C98: hid(6, 0, 0, 1, "R1"),     // Z490 PLUS
	0x7D03: hid(0, 15, 18, 1, "R12C"), // MEG Z590 GODLIKE
	0x7D06: b(4, 4, 0, 1, "R12C"),     // MPG Z590 GAMING FORCE
	0x7D07: b(4, 5, 0, 2, "RS12"),     // MPG Z590 GAMING EDGE WIFI
	0x7D08: b(6, 0, 0, 2, "RS12"),     // MAG Z590 TOMAHAWK
	0x7D09: hid(6, 0, 0, 2, "R12"),    // Z590-A PRO WIFI
	0x7D13: hid(6, 0, 0, 1, "R12C"),   // MEG B550 UNIFY
	0x7D14: hid(6, 0, 0, 1, "R1"),     // A520M PRO
	0x7D15: b(6, 0, 0, 2, "RS12"),     // MAG B560 TOMAHAWK WIFI
	0x7D17: hid(6, 0, 0, 2, "R12"),    // MAG B560M MORTAR
	0x7D18: hid(6, 0, 0, 2, "R1"),     // B560M PRO-VDH
	0x7D19: hid(6, 0, 0, 2, "R1"),     // MPG B560I GAMING EDGE WIFI
	0x7D20: hid(6, 0, 0, 2, "R1"),     // B560M PRO
	0x7D25: hid(6, 0, 0, 2, "R12"),    // PRO Z690-A WIFI DDR4
	0x7D27: hid(6, 0, 0, 2, "R12C"),   // MEG Z690 ACE
	0x7D28: hid(6, 0, 0, 1, "R12C"),   // MEG Z690 UNIFY-X
	0x7D29: hid(6, 0, 0, 0, "1"),      // MEG Z690I UNIFY
	0x7D30: b(6, 6, 0, 2, "R12C"),     // MPG Z690 CARBON WIFI
	0x7D31: b(4, 8, 0, 2, "R123"),     // MPG Z690 EDGE WIFI DDR4
	0x7D32: hid(1, 0, 0, 1, "R123"),   // MAG Z690 TOMAHAWK WIFI DDR4
	0x7D33: hid(6, 0, 0, 2, "R1"),     // PRO Z790-VC WIFI
	0x7D36: hid(6, 0, 0, 2, "R1"),     // PRO Z690-P DDR4
	0x7D37: hid(6, 0, 0, 2, "R12"),    // PRO B760M-VC WIFI
	0x7D38: hid(0, 0, 0, 1, "R12C"),   // MEG Z590 UNIFY-X
	0x7D40: hid(0, 0, 0, 1, "R1"),     // MPG B760I EDGE WIFI DDR4
	0x7D41: hid(6, 0, 0, 2, "RS12"),   // MAG B660 TOMAHAWK WIFI DDR4
	0x7D42: hid(6, 0, 0, 2, "R12"),    // MAG B660M MORTAR WIFI DDR4
	0x7D43: hid(0, 0, 0, 2, "R12"),    // PRO B660M-A WIFI DDR4
	0x7D46: hid(0, 1, 1, 0, "12", "led", { hiddenPipes: true }), // PRO H610M-G DDR4 (sem LEDs no dissipador; a posição do JRGB não é conhecida: fica de fora)
	0x7D50: b(6, 12, 0, 1, "R12C"),    // MEG X570S ACE MAX
	0x7D51: hid(6, 0, 0, 2, "R12C"),   // MEG X570S UNIFY-X MAX
	0x7D52: b(6, 14, 0, 1, "R12C"),    // MPG X570S CARBON MAX / EK X
	0x7D53: b(6, 0, 0, 2, "RS12"),     // MPG X570S EDGE MAX WIFI
	0x7D54: b(6, 0, 0, 2, "RS12"),     // MAG X570S TOMAHAWK MAX WIFI
	0x7D59: hid(0, 0, 0, 2, "R12"),    // PRO B660-A DDR4
	0x7D67: hid(0, 0, 0, 1, "R12"),    // PRO X670-P WIFI
	0x7D69: b(9, 2, 4, 1, "R123"),     // MEG X670E ACE
	0x7D70: hid(0, 6, 0, 1, "R12C"),   // MPG X670E CARBON WIFI
	0x7D73: hid(1, 0, 0, 0, "1"),      // MPG B650I EDGE WIFI
	0x7D74: hid(0, 6, 0, 1, "R123"),   // MPG B650 CARBON WIFI
	0x7D75: hid(0, 0, 0, 2, "RS12"),   // MAG B650 TOMAHAWK WIFI
	0x7D76: hid(0, 0, 0, 2, "RS12"),   // MAG B650M MORTAR WIFI
	0x7D77: hid(0, 0, 0, 2, "RS12"),   // PRO B650M-A WIFI
	0x7D78: hid(0, 0, 0, 2, "RS12"),   // PRO B650-P WIFI
	0x7D86: hid(0, 18, 4, 1, "R123"),  // MEG Z790 ACE
	0x7D89: hid(0, 6, 0, 1, "R123"),   // MPG Z790 CARBON WIFI
	0x7D90: hid(0, 0, 0, 1, "R12"),    // B760M BOMBER DDR4
	0x7D91: hid(1, 0, 0, 1, "R123"),   // MAG Z790 TOMAHAWK WIFI
	0x7D93: b(6, 0, 0, 1, "R12"),      // Z790 GAMING PRO WIFI
	0x7D96: hid(0, 0, 0, 2, "RS12"),   // MAG B760 TOMAHAWK WIFI
	0x7D97: hid(6, 0, 0, 2, "R12"),    // MAG B660M MORTAR MAX WIFI DDR4
	0x7D98: hid(0, 0, 0, 1, "R12"),    // PRO B760-P WIFI DDR4
	0x7D99: hid(6, 0, 0, 1, "R12"),    // PRO B760M-A WIFI DDR4
	0x7E01: hid(0, 0, 0, 1, "R12"),    // MAG B760M MORTAR MAX
	0x7E03: hid(6, 0, 0, 0, "1"),      // MPG Z790I EDGE WIFI
	0x7E06: hid(0, 0, 0, 2, "R12"),    // PRO Z790-P WIFI DDR4
	0x7E07: hid(0, 0, 0, 2, "R123"),   // PRO Z790-A WIFI DDR4
	0x7E09: hid(0, 0, 0, 0, "123"),    // B650M PROJECT ZERO
	0x7E10: hid(0, 6, 0, 2, "RS12"),   // MPG B650 EDGE WIFI
	0x7E12: hid(0, 0, 0, 2, "RS12"),   // MAG X670E TOMAHAWK WIFI
	0x7E16: hid(0, 0, 0, 2, "RS12"),   // X670E GAMING PLUS WIFI
	0x7E24: hid(0, 0, 0, 2, "RS12"),   // B650M GAMING PLUS WIFI
	0x7E25: hid(1, 0, 0, 1, "R123"),   // MAG Z790 TOMAHAWK MAX WIFI
	0x7E26: hid(0, 0, 0, 2, "RS12"),   // B650 GAMING PLUS WIFI
	0x7E27: hid(0, 0, 0, 2, "RS12"),   // PRO B650M-P
	0x7E30: hid(0, 0, 0, 2, "RS12")    // B650M GAMING WIFI
};
// leds: LEDs da placa · conn: R = JRGB1, S = JRGB2, 1 = JRAINBOW1, 2 = JRAINBOW2, C = JCORSAIR (todos com uma cor só)
const BOARDS_162 = {
	0x1720: { leds: 10, conn: "RS1C" }, // MPG Z390 GAMING EDGE AC
	0x7B12: { leds: 10, conn: "RS1C" }, // MEG Z390 ACE
	0x7B17: { leds: 10, conn: "RS1C" }, // MPG Z390 GAMING PRO CARBON
	0x7B18: { leds: 6, conn: "RS1" },   // MAG Z390 TOMAHAWK
	0x7B50: { leds: 6, conn: "RS12" },  // MPG Z390M GAMING EDGE AC
	0x7B85: { leds: 7, conn: "RS1C" },  // B450 GAMING PRO CARBON
	0x7B92: { leds: 10, conn: "RS1C" }, // MEG X399 CREATION
	0xB926: { leds: 3, conn: "1" }      // MPG B460 TRIDENT AS
};
// Geração nova: o modelo é reconhecido pelo nome que a placa dá ao Windows. pipe = LEDs do dissipador, jrgb = JRGB1
const BOARDS_NEW = {
	"MAG X870 TOMAHAWK WIFI (MS-7E51)": {}, "MAG B850M MORTAR WIFI (MS-7E61)": {}, "MPG B850I EDGE TI WIFI (MS-7E79)": {},
	"X870 GAMING PLUS WIFI (MS-7E47)": {}, "B850 GAMING PLUS WIFI6E (MS-7E80)": {}, "B850M GAMING PLUS WIFI6E (MS-7E81)": {},
	"MPG X870E CARBON WIFI (MS-7E49)": {}, "Z890 GAMING PLUS WIFI (MS-7E34)": {}, "Z890 GAMING PLUS WIFI6E (MS-7E34)": {},
	"X870E GAMING PLUS WIFI (MS-7E70)": {}, "MAG X870E TOMAHAWK WIFI (MS-7E59)": {}, "PRO B850-P WIFI (MS-7E56)": {},
	"B850M GAMING PLUS WIFI (MS-7E66)": {}, "PRO X870E-P WIFI (MS-7E70)": {}, "MPG X870I EDGE TI EVO WIFI (MS-7E50)": {},
	"B850 GAMING PLUS WIFI (MS-7E56)": {}, "PRO X870-P WIFI (MS-7E47)": {}, "MPG X870E EDGE TI WIFI (MS-7E59)": { pipe: 10 },
	"MAG B850 TOMAHAWK MAX WIFI (MS-7E62)": {}, "PRO B850M-P WIFI (MS-7E71)": {}, "MAG Z890 TOMAHAWK WIFI (MS-7E32)": {},
	"MPG B850 EDGE TI WIFI (MS-7E62)": { pipe: 10 }, "PRO B850M-VC WIFI6E (MS-7E71)": {}, "MAG B850 TOMAHAWK WIFI (MS-7E53)": {},
	"MEG Z890 UNIFY-X (MS-7E20)": {}, "PRO X870E-S EVO WIFI (MS-7E86)": {}, "MAG X870E GAMING MAX WIFI (MS-7E86)": {},
	"PRO Z890-P WIFI (MS-7E34)": {}, "B850 GAMING PLUS WIFI PZ (MS-7E75)": {}, "MAG X870E TOMAHAWK MAX WIFI PZ (MS-7E84)": {},
	"PRO B850M-A WIFI PZ (MS-7E78)": {}, "B850MPOWER (MS-7E83)": { jrgb: 1 }, "B840M GAMING WIFI6E (MS-7E76)": {},
	"PRO B850M-A WIFI (MS-7E66)": {}, "PRO B850-S WIFI6E (MS-7E80)": {}, "B850M GAMING WIFI (MS-7E82)": {},
	"PRO B850-S EVO WIFI (MS-7E97)": {}, "B850M GAMING WIFI6E (MS-7E87)": {}, "PRO B840-P WIFI (MS-7E57)": {},
	"MEG X870E ACE MAX (MS-7E85)": {}, "B850 GAMING PRO WIFI6E (MS-7E89)": {}, "PRO B860-P WIFI (MS-7E41)": {},
	"MAG X870E TOMAHAWK MAX WIFI (MS-7E59)": {}, "MAG B550 TOMAHAWK WIFI (MS-7C91)": {}
};
const msCode = name => parseInt((/\(MS-([0-9A-F]{4})\)/i.exec(name) || [])[1], 16) || 0;

export function Name() { return "MSI Mystic Light (placa-mãe)"; }
export function Publisher() { return "Alado"; }
export function VendorId() { return [VID_MSI, VID_COMMON]; }
export function ProductId() {
	const codes = [PID_COMMON, ...Object.keys(BOARDS_185), ...Object.keys(BOARDS_162), ...Object.keys(BOARDS_NEW).map(msCode)].map(Number);
	return [...new Set(codes)];
}
export function DeviceType() { return "motherboard"; }
export function Size() { return [1, 1]; }
export function DefaultPosition() { return [10, 10]; }
export function DefaultScale() { return 12; }
export function ImageUrl() { return ""; }
export function HardwareSaveReason() { return "board"; }

const boardName = () => String(systeminfo.GetMotherboardInfo().model || "").trim();

/** O que se sabe da placa deste aparelho: { code, old, mid, fresh } (cada geração em que ela aparece) ou null. */
function identify(endpoint) {
	if (!endpoint) return null;
	const name = boardName();
	const fresh = BOARDS_NEW[name.toUpperCase()] || null;
	let code = 0;
	if (endpoint.vendor_id === VID_MSI) code = endpoint.product_id;
	else if (endpoint.vendor_id === VID_COMMON && endpoint.product_id === PID_COMMON) {
		const serial = String(endpoint.serial_number || "").slice(0, 4);
		code = /^[0-9a-f]{4}$/i.test(serial) ? parseInt(serial, 16) : 0;
		if (!BOARDS_185[code]) code = msCode(name); // série sem o modelo: vale o nome da placa
	} else return null;
	const old = BOARDS_162[code] || null, mid = BOARDS_185[code] || null;
	return old || mid || fresh ? { code, old, mid, fresh } : null;
}

const usableInterface = e => (e.usage_page === 0x0001 && !e.usage) || (e.usage_page === 0xFF00 && e.usage === 0x01);
export function Validate(endpoint) { return usableInterface(endpoint) && !!identify(endpoint); }

const ORDERS = ["RGB", "RBG", "GRB", "GBR", "BRG", "BGR"];
export function ControllableParameters() {
	return [
		{ property: "LightingMode", group: "lighting", label: "Origem da cor", description: "Efeito: segue o efeito ativo. Fixa: usa a cor abaixo.", type: "combobox", values: ["Efeito", "Fixa"], default: "Efeito" },
		{ property: "fixedColor", group: "lighting", label: "Cor fixa", type: "color", default: "#ffffff" },
		{ property: "boardOrder", group: "avançado", label: "Ordem de cor dos LEDs da placa", type: "combobox", values: ORDERS, default: "RGB" },
		{ property: "headerOrder", group: "avançado", label: "Ordem de cor dos conectores RGB (JRGB)", type: "combobox", values: ORDERS, default: "RGB" },
		{ property: "argbOrder", group: "avançado", label: "Ordem de cor dos conectores ARGB (JRAINBOW/JARGB)", type: "combobox", values: ORDERS, default: "RGB" }
	];
}

// ---------- estado do aparelho aberto ----------
let drv = null;          // geração em uso: { frame(cores), ... } ou null (aparelho não reconhecido)
let layout = { board: [], heads: [], strips: [] }; // LEDs da placa · conectores de uma cor só · conectores ARGB
let sent = new Map();    // o que cada relatório mostrou por último
let heads = [];          // conectores criados como parte separada

function hex(c) {
	const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(c || "");
	return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [0, 0, 0];
}
function reorder(rgb, order) { return [...order].map(c => rgb["RGB".indexOf(c)]); }

/** Manda um relatório "feature" só se ele mudou. */
function push(key, data, force) {
	const k = data.join(",");
	if (!force && sent.get(key) === k) return false;
	sent.set(key, k);
	device.send_report(data, data.length);
	return true;
}
/** Igual, mas fora do Render: confere se a placa aceitou. */
function must(data, what) {
	if (device.send_report(data, data.length) < 0) throw new Error(`A placa MSI recusou ${what}.`);
}

// ---------- relatório 0x52 (zonas), gerações de 162 e 185 bytes ----------
// Zona = 10 bytes: efeito, R, G, B, velocidade/brilho, R2, G2, B2, sinalizadores de cor, 0
const FX_STATIC = 0x01, FX_DIRECT = 0x25;
const FULL_BRIGHT = 0x28;   // brilho 100 %, velocidade mínima
const CUSTOM_COLOR = 0x80;  // usa a cor da zona (e não o arco-íris da placa)
const SYNC_JRGB = 0x80;     // no byte de velocidade/brilho da zona "placa"
const SYNC_BASIC = CUSTOM_COLOR | 0x01 | 0x10 | 0x20;         // placa, JPIPE1 e JPIPE2 recebem as cores por LED
const SYNC_FULL = SYNC_BASIC | 0x02 | 0x04 | 0x08;            // e também JRAINBOW1, JRAINBOW2 e JCORSAIR

function putZone(pkt, at, rgb) {
	pkt[at] = FX_STATIC;
	for (let k = 0; k < 3; k++) { pkt[at + 1 + k] = rgb[k]; pkt[at + 5 + k] = rgb[k]; }
	pkt[at + 4] = FULL_BRIGHT;
	pkt[at + 8] = CUSTOM_COLOR;
	pkt[at + 9] = 0;
}

// posição de cada zona no relatório
const AT_162 = { R: 1, 1: 11, C: 21, board: 41, led: i => 51 + i * 10, 2: 141, S: 151, save: 161, size: 162 };
const AT_185 = { R: 1, pipe1: 11, pipe2: 21, 1: 31, 2: 42, C: 53, outer: 64, board: 74, led: i => 84 + i * 10, S: 174, save: 184, size: 185 };
const HEAD_NAMES = { R: "JRGB1", S: "JRGB2", 1: "JRAINBOW1", 2: "JRAINBOW2", 3: "JRAINBOW3", C: "JCORSAIR" };
const boardLeds = (n, name) => Array.from({ length: n }, (_, i) => `${name} ${i + 1}`);
const oneColor = conn => [...conn].map(c => ({ id: c, name: HEAD_NAMES[c], argb: !"RS".includes(c) }));

/** Geração de 162 bytes: uma cor por zona, tudo num relatório. */
function driver162(cfg, state) {
	const pkt = state.slice(0, AT_162.size);
	pkt[0] = 0x52; pkt[AT_162.save] = 0;
	layout = { board: boardLeds(cfg.leds, "LED da placa"), heads: oneColor(cfg.conn), strips: [] };
	return {
		fps: 15,
		frame(c, force) {
			c.board.forEach((rgb, i) => { if (i === 0) putZone(pkt, AT_162.board, rgb); putZone(pkt, AT_162.led(i), rgb); });
			layout.heads.forEach((hd, i) => putZone(pkt, AT_162[hd.id], c.heads[i]));
			push("zones", pkt, force);
		}
	};
}

/** Geração de 185 bytes sem cor por LED: zonas num relatório só (X570, A620M-B) ou modo fixo (poucas placas). */
function driver185Zones(cfg, code, state) {
	const direct = cfg.mode === "zone";
	// a partir da MS-7D03 o JRGB2 fica na posição do LED 6 da placa, e o LED 6 na posição do JCORSAIR LL120
	const mixed = code >= 0x7D03;
	const at = { ...AT_185, S: mixed ? AT_185.led(5) : AT_185.S, led: i => (mixed && i === 5 ? AT_185.outer : AT_185.led(i)) };
	const pkt = direct ? blank185() : state.slice(0, AT_185.size);
	pkt[0] = 0x52; pkt[AT_185.save] = 0;
	if (direct) {
		for (const z of [1, 11, 21, 31, 42, 74, 174, ...Array.from({ length: 9 }, (_, i) => AT_185.led(i))]) { pkt[z + 4] = FULL_BRIGHT; pkt[z + 8] = CUSTOM_COLOR; }
	} else {
		pkt[AT_185.board + 4] &= ~SYNC_JRGB;
		pkt[AT_185.board + 8] = CUSTOM_COLOR | 0x01;
	}
	const leds = cfg.showLeds ? cfg.leds : 0;
	const pipes = ["pipe1", "pipe2"].filter(p => cfg[p]);
	layout = {
		// no modo fixo a placa inteira tem uma cor só
		board: [...boardLeds(direct ? leds : Math.min(1, leds), "LED da placa"), ...boardLeds(pipes.length, "LED do dissipador")],
		heads: oneColor(cfg.conn), strips: []
	};
	const own = layout.board.length - pipes.length;
	return {
		fps: direct ? 30 : 10,
		frame(c, force) {
			if (direct) for (let i = 0; i < own; i++) putZone(pkt, at.led(i), c.board[i]);
			else if (own) for (const z of [at.board, ...Array.from({ length: cfg.leds }, (_, i) => at.led(i))]) {
				putZone(pkt, z, c.board[0]);
				if (z === at.board) pkt[z + 8] = CUSTOM_COLOR | 0x01;
			}
			pipes.forEach((p, i) => putZone(pkt, at[p], c.board[own + i]));
			layout.heads.forEach((hd, i) => putZone(pkt, at[hd.id], c.heads[i]));
			push("zones", pkt, force);
		}
	};
}

/** Relatório de 185 bytes com todas as zonas em cor fixa, apagadas. */
function blank185() {
	const pkt = new Array(AT_185.size).fill(0);
	pkt[0] = 0x52;
	for (const z of [1, 11, 21, 31, 42, 53, 64, 74, 174, ...Array.from({ length: 9 }, (_, i) => AT_185.led(i))]) pkt[z] = FX_STATIC;
	pkt[41] = 100; pkt[52] = 100;      // LEDs em JRAINBOW1 e 2 (valor de fábrica; o modo por LED troca)
	pkt[AT_185.C + 4] = FULL_BRIGHT;
	return pkt;
}

/** Relatório que liga o modo "cor por LED". sync: até 40/40/120 LEDs nos conectores vão todos num relatório só. */
function perLedMode(cfg, sync) {
	const pkt = blank185();
	const set = (z, speed, flags) => { pkt[z + 4] = speed; pkt[z + 8] = flags; };
	set(AT_185.R, 0x08, CUSTOM_COLOR);
	set(AT_185.pipe1, 0x2A, CUSTOM_COLOR); set(AT_185.pipe2, 0x2A, CUSTOM_COLOR);
	set(AT_185[1], 0x29, CUSTOM_COLOR); set(AT_185[2], 0x29, CUSTOM_COLOR);
	pkt[41] = 40; pkt[52] = 40;
	pkt[AT_185.C + 4] = 0x29; pkt[AT_185.C + 8] = 0x82; pkt[AT_185.C + 10] = 120;
	set(AT_185.outer, FULL_BRIGHT, CUSTOM_COLOR);
	pkt[AT_185.board] = FX_DIRECT;
	set(AT_185.board, 0x29 | SYNC_JRGB, sync ? SYNC_FULL : SYNC_BASIC);
	for (let i = 0; i < 9; i++) set(AT_185.led(i), FULL_BRIGHT, CUSTOM_COLOR);
	set(AT_185.S, 0x2A, CUSTOM_COLOR);
	if (!sync) {
		if (cfg.conn.includes("1")) { pkt[AT_185[1]] = FX_DIRECT; pkt[41] = 200; }
		if (cfg.conn.includes("2")) { pkt[AT_185[2]] = FX_DIRECT; pkt[52] = 240; }
		if (/[3C]/.test(cfg.conn)) { pkt[AT_185.C] = FX_DIRECT; pkt[AT_185.C + 10] = 240; }
	}
	return pkt;
}

// relatório 0x53: cabeçalho de 5 bytes e 240 LEDs. h1/h2 dizem o destino (6/0 = placa e conectores sincronizados)
const perLed = (h1, h2, rgb) => { const p = [0x53, 0x25, h1, h2, 0, ...rgb]; while (p.length < 725) p.push(0); p.length = 725; return p; };

/** Geração de 185 bytes com cor por LED (a maioria das placas, de B450 MAX a Z790/B650). */
function driver185Leds(cfg) {
	const leds = cfg.showLeds ? cfg.leds : 0;
	const strips = [...cfg.conn].filter(c => !"RS".includes(c));
	const TARGET = { 1: [4, 0, 200, 40], 2: [4, 1, 240, 40], 3: [5, 0, 240, 120], C: [5, 0, 240, 120] }; // h1, h2, máximo, máximo sincronizado
	layout = {
		board: [...boardLeds(leds, "LED da placa"), ...boardLeds(cfg.hiddenPipes ? 0 : cfg.pipe1 + cfg.pipe2, "LED do dissipador")],
		heads: oneColor(cfg.conn).filter(x => !x.argb),
		strips: strips.map(c => ({ id: c, name: HEAD_NAMES[c], limit: TARGET[c][2] }))
	};
	let sync = null;
	const pad = (rgb, n) => { const out = rgb.slice(0, n * 3); while (out.length < n * 3) out.push(0); return out; };
	return {
		fps: 30,
		begin() { sync = true; must(perLedMode(cfg, true), "o modo de cor por LED"); },
		frame(c, force) {
			const fits = layout.strips.every((s, i) => c.strips[i].length / 3 <= TARGET[s.id][3]);
			if (fits !== sync) { sync = fits; force = true; device.send_report(perLedMode(cfg, sync), AT_185.size); device.pause(13); }
			const strip = id => { const i = layout.strips.findIndex(s => s.id === id || (id === "C" && s.id === "3")); return i < 0 ? [] : c.strips[i]; };
			// ordem fixa: LEDs da placa (mesmo os que não aparecem), JPIPE1, JPIPE2, JRGBs e, no modo sincronizado, os conectores
			const own = cfg.showLeds ? c.board.slice(0, cfg.leds).flat() : pad([], cfg.leds);
			const all = own.concat(pad(c.board.slice(leds).flat(), cfg.pipe1 + cfg.pipe2), pad(c.heads.flat(), cfg.jrgb));
			if (sync) {
				push("sync", perLed(6, 0, all.concat(pad(strip("1"), 40), pad(strip("2"), 40), pad(strip("C"), 120))), force);
				return;
			}
			layout.strips.forEach((s, i) => { if (push(s.id, perLed(TARGET[s.id][0], TARGET[s.id][1], c.strips[i]), force)) device.pause(13); });
			push("sync", perLed(6, 0, all), force);
		}
	};
}

// ---------- geração nova (0x50 configuração, 0x51 cores) ----------
// linhas de 16 bytes da configuração: JARGB1, JARGB2, JARGB3, JAF, JPIPE1..5, JRGB1, JRGB2, LEDs 1..6, "todas"
const PORTS = [
	{ id: "A1", name: "JARGB1", row: 0, h: [4, 0] }, { id: "A2", name: "JARGB2", row: 1, h: [4, 1] },
	{ id: "A3", name: "JARGB3", row: 2, h: [4, 2] }, { id: "AF", name: "JAF", row: 3, h: [8, 0] }
];
function setupReport(cfg, counts) {
	const row = (on, options, count) => (on ? [0x09, 0xFF, 0, 0, 0, 0xFF, 0, 0, 0, 0xFF, 0xFF, 0xFF, 0xFF, 0x03, options, count] : [...new Array(15).fill(0), count]);
	const out = [0x50];
	for (let r = 0; r < 4; r++) out.push(...row(true, 0x15, counts[r] || 120));
	for (let r = 4; r < 17; r++) out.push(...row((r === 4 && cfg.pipe) || (r === 9 && cfg.jrgb), 0x95, 30));
	out.push(...row(true, 0x95, 30), 0x00); // último byte: não gravar
	return out;
}
const portReport = (h, count, rgb) => { const p = [0x51, 0x09, h[0], h[1], 0, 0, count, ...rgb]; while (p.length < 727) p.push(0); p.length = 727; return p; };
/** Comando curto (relatório 0x01, 64 bytes) com resposta. */
function ask(bytes) {
	device.write(bytes, 64);
	const r = device.read([0x01], 64, 50);
	return device.getLastReadSize() > 0 ? r : null;
}

function driverNew(cfg) {
	layout = {
		board: boardLeds(cfg.pipe || 0, "LED do dissipador"),
		heads: cfg.jrgb ? [{ id: "R", name: "JRGB1", argb: false }] : [],
		strips: PORTS.map(p => ({ id: p.id, name: p.name, limit: 240 }))
	};
	let counts = "";
	return {
		fps: 30,
		begin() {
			const r = ask([0x01, 0xBA]);                     // chave geral do RGB da placa
			if (r && r[1] === 0x5A && r[6] === 0) ask([0x01, 0xBB, 0, 0, 0, 0, 0x01]); // estava desligada: liga
			for (let port = 0; port < 4; port++) ask([0x01, 0x84, 0, 0, 0, 0, port, 0x00]); // conectores no modo ARGB comum (Gen1)
			must(setupReport(cfg, []), "a configuração dos conectores");
			device.pause(20);
		},
		frame(c, force) {
			const now = c.strips.map(s => Math.floor(s.length / 3));
			if (now.join() !== counts) {
				counts = now.join(); force = true;
				device.send_report(setupReport(cfg, now), 290);
				device.pause(20);
			}
			PORTS.forEach((p, i) => { if (now[i]) push(p.id, portReport(p.h, now[i], c.strips[i]), force); });
			if (cfg.jrgb) push("R", portReport([2, 0], 1, c.heads[0]), force);
			if (cfg.pipe) push("pipe", portReport([6, 0], cfg.pipe, c.board.flat()), force);
		}
	};
}

// ---------- ciclo do plugin ----------
function firmware() {
	const r = ask([0x01, 0xB0, ...new Array(62).fill(0xCC)]);
	return r ? r[2] : 0;
}

/** Descobre a geração pela resposta da placa. Só leituras. */
function choose(found) {
	const state = device.get_report([0x52], 200);
	const size = device.getLastReadSize();
	if (size >= 185 && size <= 186 && found.mid) {
		const cfg = found.mid, fw = firmware();
		if (fw) device.log(`Firmware ${fw >> 4}.${fw & 15}`);
		if (cfg.minFirmware && fw < cfg.minFirmware) throw new Error("O firmware de iluminação desta placa MSI é antigo demais: atualize pelo MSI Center.");
		return cfg.mode === "led" ? driver185Leds(cfg) : driver185Zones(cfg, found.code, state);
	}
	if (size >= 162 && size <= 163 && found.old) return driver162(found.old, state);
	if (!found.fresh || (size >= 112 && size <= 186)) return null;
	device.get_report([0x50], 290);
	return device.getLastReadSize() > 0 ? driverNew(found.fresh) : null;
}

function buildGeometry() {
	device.setSize([Math.max(1, layout.board.length), 1]);
	device.setControllableLeds(layout.board, layout.board.map((_, i) => [i, 0]));
	for (const n of heads) device.removeSubdevice(n);
	heads = layout.heads.map(hd => hd.name);
	for (const n of heads) {
		device.createSubdevice(n);
		device.setSubdeviceName(n, `Conector ${n}`);
		device.setSubdeviceSize(n, 3, 3);
		device.setSubdeviceLeds(n, [n], [[1, 1]]);
	}
	for (const s of layout.strips) device.addChannel(s.name, s.limit);
}

export function Initialize() {
	sent = new Map(); // (re)iniciado: a placa pode ter voltado ao padrão — manda tudo de novo
	drv = null;
	const info = device.getHidInfo();
	const found = identify(info);
	if (!found) { device.log("Nenhuma placa MSI conhecida.", { level: "warning" }); return; }
	const name = boardName();
	device.setName(`MSI ${name && name !== "Unknown" ? name.replace(/\s*\(MS-[0-9A-F]{4}\)$/i, "") : "MS-" + found.code.toString(16).toUpperCase()}`);

	// a mesma placa pode ter mais de uma interface: usa a que responder
	const options = [info, ...device.getHidEndpoints().filter(e => e.path !== info.path && usableInterface(e))];
	for (const ep of options) {
		if (ep !== info && !device.set_endpoint(ep.interface, ep.usage, ep.usage_page)) continue;
		drv = choose(found);
		if (drv) break;
	}
	if (!drv) throw new Error("A placa MSI não respondeu como o esperado para este modelo; nada foi alterado nela.");
	if (drv.begin) drv.begin();
	buildGeometry();
	device.setFrameRateTarget(drv.fps);
	device.log(`Modelo MS-${found.code.toString(16).toUpperCase()} · LEDs da placa: ${layout.board.length} · conectores: ${[...heads, ...layout.strips.map(s => s.name)].join(", ") || "nenhum"}`);
}

export function Render(override) {
	if (!drv) return;
	const fixed = override || (LightingMode === "Fixa" ? hex(fixedColor) : null);
	const board = layout.board.map((_, i) => reorder(fixed || device.color(i, 0), boardOrder));
	const single = layout.heads.map(hd => reorder(fixed || device.subdeviceColor(hd.name, 1, 1), hd.argb ? argbOrder : headerOrder));
	const strips = layout.strips.map(s => {
		const ch = device.channel(s.name);
		let count = Math.min(ch.LedCount(), s.limit);
		if (!override && ch.shouldPulseColors()) { count = 40; return device.createColorArray(device.getChannelPulseColor(s.name), count, "Inline", argbOrder); }
		const rgb = fixed ? [] : ch.getColors("Inline", argbOrder).slice(0, count * 3);
		if (fixed) for (let i = 0; i < count; i++) rgb.push(...reorder(fixed, argbOrder));
		return rgb;
	});
	drv.frame({ board, heads: single, strips }, false);
}

export function Shutdown(suspending) {
	// suspensão: apaga. Ao fechar, a placa fica com as últimas cores até o PC desligar (nada é gravado na memória dela)
	if (suspending) Render([0, 0, 0]);
}
