// Aparelho de teste: escreve o que recebe, de um jeito que não depende da hora.
export function Name() { return "Piscar"; }
export function VendorId() { return [0x1111, 0x2222]; }
export function ProductId() { return [1, 2]; }
export function Publisher() { return "Teste"; }
export function Size() { return [3, 1]; }
export function LedNames() { return ["a", "b", "c"]; }
export function LedPositions() { return [[0, 0], [1, 0], [2, 0]]; }
export function DefaultPosition() { return [1, 2]; }
export function Validate(ep) { return ep.usage_page === 0xff00; }
export function ControllableParameters() { return [{ property: "modo", type: "combobox", default: "A", values: ["A", "B"] }, { property: "n", type: "number", default: "3" }]; }
export function HardwareSaveModes() { return ["static", "auto"]; }
export function SaveToDevice(p) { device.write([0, 0x5A, p.mode.length], 8); if (modo === "B") return { ok: false, error: "não deu" }; return { ok: true, detail: "gravado " + p.mode, params: { n: 9 } }; }
let vezes = 0;
export function Initialize() {
  device.addChannel("C1", 4); device.memory("aberturas", (device.memory("aberturas") || 0) + 1);
  device.log("aberto " + device.memory("aberturas") + " " + modo); console.warn("aviso", 1); device.log({ a: 1 }); device.write([0, 1, device.memory("aberturas")], 8);
  device.log("lido " + JSON.stringify(device.read([0], 8, 30)) + device.getLastReadSize()); device.naoExiste();
  setTimeout(() => device.write([0, 0x77], 8), 40);
}
export function onmodoChanged() { device.write([0, 2, modo.charCodeAt(0)], 8); if (modo === "B") device.addProperty({ property: "extra", type: "boolean", default: "true" }); }
export function Render() {
  if (n === 13) throw new Error("azar");
  const c = device.channel("C1");
  device.write([0, 3, n, c.shouldPulseColors() ? 1 : 0, ...device.color(1, 0), c.LedCount()], 16);
  device.write_reply([0, 4, ...c.getColors()], 24, 30);
  if (n === 5) { device.send_report([9, 1], 4); device.pause(3); device.send_report([9, 2], 4); if (++vezes === 1) device.write([1, ...device.get_report([9], 6)], 8); }
}
export function Shutdown(suspending) { device.write([0, 0xFF, suspending ? 1 : 0], 8); }
