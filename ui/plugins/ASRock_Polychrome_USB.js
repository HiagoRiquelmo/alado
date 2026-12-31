// Alado — plugin próprio: placas-mãe ASRock com Polychrome USB (LEDs da placa, conectores 12 V e ARGB).
// É o caso da maioria das ASRock desde 2020: Z490/B460, B550, A520 e as seguintes, até B650, X870 e Z890. As anteriores
// (B450 Pro4 e afins) têm o controlador no SMBus e são do src/smbus/asrockBoard.js.
// Protocolo (fatos de hardware conferidos com o projeto OpenRGB; implementação própria). Pedidos de 64 bytes, cada um com
// uma resposta que precisa ser esperada antes do próximo; a resposta repete o byte do assunto, não o comando:
//   0x14 lê uma tabela | 0x15 escreve uma tabela: 1 = zonas que existem (bits) · 2 = LEDs de cada zona · 3 = zonas com
//   vermelho e verde trocados (bits) | 0x10 zona + modo + cor; zona 0xFF = cores por LED, em pacotes (0xE3 e depois 0xE4)
// Segurança: o comando que grava na memória da placa (0x12) nunca é usado, e nada é escrito antes de as três tabelas
// serem lidas.
import systeminfo from "@rgb/systeminfo";

export function Name() { return "ASRock Polychrome (placa-mãe)"; }
export function Publisher() { return "Alado"; }
export function VendorId() { return 0x26CE; }
export function ProductId() { return [0x01A2, 0x01A6]; } // placas-mãe · fita do DeskMini
export function DeviceType() { return "motherboard"; }
export function Size() { return [1, 1]; }
export function DefaultPosition() { return [10, 10]; }
export function DefaultScale() { return 12; }
export function ImageUrl() { return ""; }
export function HardwareSaveReason() { return "board"; }
export function Validate(endpoint) { return endpoint.interface <= 0; }

const ORDERS = ["RGB", "RBG", "GRB", "GBR", "BRG", "BGR"];
export function ControllableParameters() {
	return [
		{ property: "LightingMode", group: "lighting", label: "Origem da cor", description: "Efeito: segue o efeito ativo. Fixa: usa a cor abaixo.", type: "combobox", values: ["Efeito", "Fixa"], default: "Efeito" },
		{ property: "fixedColor", group: "lighting", label: "Cor fixa", type: "color", default: "#ffffff" },
		{ property: "boardOrder", group: "avançado", label: "Ordem de cor dos LEDs da placa", type: "combobox", values: ORDERS, default: "RGB" },
		{ property: "headerOrder", group: "avançado", label: "Ordem de cor dos conectores 12 V", type: "combobox", values: ORDERS, default: "RGB" },
		{ property: "argbOrder", group: "avançado", label: "Ordem de cor dos conectores ARGB", type: "combobox", values: ORDERS, default: "RGB" }
	];
}

const CMD = { ZONE: 0x10, READ: 0x14, WRITE: 0x15 };
const TABLE = { ZONES: 0x01, COUNTS: 0x02, SWAP: 0x03 };
const MODE = { STATIC: 0x01, DIRECT: 0x0F, FIRST: 0xE3, NEXT: 0xE4 };
const ALL_ZONES = 0xFF;
const ABSENT = 0x1E;       // contagem que a placa usa para "esta zona não existe"
const MAX_STRIP = 100;     // LEDs por conector ARGB
const REFRESH_MS = 2000;   // quadro igual vai de novo só de tempos em tempos
// as 8 zonas, na ordem em que as cores vão (a última é o áudio nas placas antigas e o terceiro conector ARGB nas novas)
const ZONES = [
	{ kind: "header", name: "12V 1", label: "Conector 12 V 1" }, { kind: "header", name: "12V 2", label: "Conector 12 V 2" },
	{ kind: "argb", name: "ARGB 1" }, { kind: "argb", name: "ARGB 2" },
	{ kind: "board", name: "Chipset" }, { kind: "board", name: "Painel traseiro" }, { kind: "board", name: "Placa" },
	{ kind: "argb", name: "ARGB 3 / Áudio" }
];

let counts = [];   // LEDs de cada uma das 8 zonas, como a placa informa
let zones = [];    // zonas que existem: { ...ZONES[i], index, count, at (primeiro LED na linha da placa) }
let swapMask = 0;  // zonas com vermelho e verde trocados de fábrica
let sentKey = "", sentAt = 0;
let last = [];     // última cor média de cada zona (para deixar fixa ao fechar)
let subs = [];

function hex(c) {
	const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(c || "");
	return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [0, 0, 0];
}
function reorder(rgb, order) { return [...order].map(c => rgb["RGB".indexOf(c)]); }
const orderOf = kind => (kind === "board" ? boardOrder : kind === "header" ? headerOrder : argbOrder);
/** No fio, a placa espera verde antes do vermelho, menos nas zonas marcadas como trocadas. */
const wire = (zone, c) => ((swapMask >> zone.index) & 1 ? c : [c[1], c[0], c[2]]);

/** Um pedido: o primeiro byte é o número do relatório (0); o comando vem no byte 1 e o assunto no 3. */
const send = (cmd, subject, data) => device.write_reply([0, cmd, 0, subject, ...data], 65, 100);

/** Lê uma tabela da placa. A resposta de outro pedido (ou de outro programa) é descartada. */
function readTable(table) {
	for (let tries = 0; tries < 3; tries++) {
		device.flush();
		let r = send(CMD.READ, table, []);
		for (let i = 0; i < 4 && r && r[3] !== table; i++) {
			r = device.read([0], 64, 100);
			if (!device.getLastReadSize()) r = null;
		}
		if (r && r.length >= 12) return r.slice(4, 12);
	}
	throw new Error("A placa ASRock não respondeu; nada foi alterado nela.");
}

const writeZone = (zone, mode, rgb) => send(CMD.ZONE, zone.index, [mode, ...wire(zone, rgb), 0xE0, 0xFF]);

function buildGeometry() {
	const names = [];
	for (const z of zones) {
		if (z.kind !== "board") continue;
		z.at = names.length;
		for (let i = 0; i < z.count; i++) names.push(z.count > 1 ? `${z.name} ${i + 1}` : z.name);
	}
	device.setSize([Math.max(1, names.length), 1]);
	device.setControllableLeds(names, names.map((_, i) => [i, 0]));
	for (const n of subs) device.removeSubdevice(n);
	subs = zones.filter(z => z.kind === "header").map(z => z.name);
	for (const z of zones) {
		if (z.kind === "argb") device.addChannel(z.name, MAX_STRIP);
		if (z.kind !== "header") continue;
		device.createSubdevice(z.name);
		device.setSubdeviceName(z.name, z.label);
		device.setSubdeviceSize(z.name, 3, 3);
		device.setSubdeviceLeds(z.name, ["12 V"], [[1, 1]]);
	}
}

export function Initialize() {
	sentKey = ""; last = []; zones = []; // (re)iniciada: a placa pode ter voltado ao padrão
	if (device.vendorId() !== VendorId()) { device.log("Nenhuma placa ASRock conectada.", { level: "warning" }); return; }
	const present = readTable(TABLE.ZONES)[0];
	counts = readTable(TABLE.COUNTS);
	// a troca de fábrica é desligada enquanto o Alado manda cor por LED (com ela ligada a placa pisca): se o app não fechou
	// normalmente, a placa já não sabe dizer qual era, e vale a que foi guardada
	swapMask = readTable(TABLE.SWAP)[0] | (Number(device.memory("swap")) || 0);
	device.log(`Tabelas da placa: zonas 0x${present.toString(16)} · LEDs ${counts.join("/")} · trocadas 0x${swapMask.toString(16)}`);
	zones = ZONES.map((z, index) => ({ ...z, index, count: counts[index] }))
		.filter(z => (present >> z.index) & 1 && z.count !== ABSENT && (z.count > 0 || z.kind === "argb"));
	if (!zones.length) throw new Error("A placa ASRock não informou nenhuma zona de iluminação; nada foi alterado nela.");

	const board = String(systeminfo.GetMotherboardInfo().model || "").trim();
	if (board && board !== "Unknown") device.setName(`ASRock ${board}`);
	buildGeometry();
	if (swapMask) { device.memory("swap", swapMask); send(CMD.WRITE, TABLE.SWAP, [0]); }
	for (const z of zones) writeZone(z, MODE.DIRECT, [0, 0, 0]);
	device.setFrameRateTarget(20);
	device.log(`Zonas: ${zones.map(z => `${z.name} (${z.count})`).join(", ")}`);
}

/** Cores de uma zona, [r,g,b] por LED, já na ordem escolhida pela pessoa. */
function colorsOf(zone, fixed) {
	const order = orderOf(zone.kind);
	if (zone.kind === "board") return Array.from({ length: zone.count }, (_, i) => reorder(fixed || device.color(zone.at + i, 0), order));
	if (zone.kind === "header") { const c = reorder(fixed || device.subdeviceColor(zone.name, 1, 1), order); return new Array(zone.count).fill(c); }
	const ch = device.channel(zone.name);
	const pulse = !fixed && ch.shouldPulseColors();
	const count = pulse ? zone.count : Math.min(ch.LedCount(), MAX_STRIP);
	if (fixed || pulse) { const c = reorder(fixed || hex(device.getChannelPulseColor(zone.name)), order); return new Array(count).fill(c); }
	const flat = ch.getColors("Inline", order);
	return Array.from({ length: count }, (_, i) => [flat[i * 3], flat[i * 3 + 1], flat[i * 3 + 2]]);
}

/** Todas as zonas numa sequência só: 18 LEDs no primeiro pacote e 19 nos seguintes. */
function sendLeds(bytes) {
	let at = 0;
	const take = n => { const p = bytes.slice(at, at + n); while (p.length < n) p.push(0); at += n; return p; };
	send(CMD.ZONE, ALL_ZONES, [MODE.FIRST, 0, 0, 0xFF, 0, ...take(54), 0, 0x65]);
	while (at < bytes.length) send(CMD.ZONE, ALL_ZONES, [MODE.NEXT, ...take(57), 0, 0, 0x65]);
}

export function Render(override) {
	if (!zones.length) return;
	const fixed = override || (LightingMode === "Fixa" ? hex(fixedColor) : null);
	const all = zones.map(z => colorsOf(z, fixed));

	// fita maior que a contagem da placa: sem aumentar, os LEDs do fim não acendem. Nunca diminui, e não é gravado na
	// memória da placa. A contagem que significa "não existe" é pulada.
	let grew = false;
	zones.forEach((z, i) => {
		if (z.kind !== "argb" || all[i].length <= z.count) return;
		z.count = counts[z.index] = all[i].length === ABSENT ? ABSENT + 1 : all[i].length;
		grew = true;
	});
	if (grew) { send(CMD.WRITE, TABLE.COUNTS, counts); sentKey = ""; }

	const bytes = [];
	let room = 8; // a placa espera a sequência no tamanho máximo, com esta folga
	zones.forEach((z, i) => {
		room += z.kind === "argb" ? Math.max(MAX_STRIP, z.count) : z.count;
		for (let k = 0; k < z.count; k++) bytes.push(...wire(z, all[i][k] || [0, 0, 0]));
	});
	while (bytes.length < room * 3) bytes.push(0);
	if (!override) last = all.map(list => [0, 1, 2].map(k => (list.length ? Math.round(list.reduce((s, c) => s + c[k], 0) / list.length) : 0)));

	const key = bytes.join();
	if (key === sentKey && Date.now() - sentAt < REFRESH_MS) return;
	sentKey = key; sentAt = Date.now();
	sendLeds(bytes);
}

export function Shutdown(suspending) {
	if (!zones.length) return;
	if (suspending) { Render([0, 0, 0]); return; }
	// ao fechar: devolve a troca de fábrica e deixa cada zona com a última cor até o PC desligar (nada é gravado)
	if (swapMask) send(CMD.WRITE, TABLE.SWAP, [swapMask]);
	zones.forEach((z, i) => writeZone(z, MODE.STATIC, last[i] || [0, 0, 0]));
}
