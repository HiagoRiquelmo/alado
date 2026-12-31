// Plugin de teste no estilo de terceiros: passa por todas as formas de import/export e pela API device inteira.
import systeminfo from "@SignalRGB/systeminfo";
import { Assert, ContextError as CE } from "@SignalRGB/Errors.js";
import permissions from "@SignalRGB/permissions";
import LCD from "@SignalRGB/lcd";
import * as aux from "./apoio.js";
import soma from "./apoio.js";
import { dobro as d2 } from "./apoio.js";
export function Name() { return "Terceiro"; }
export const VendorId = () => 0x1234;
export function ProductId() { return 0x5678; }
export function Size() { return [7, 3]; }
export function LedNames() { return ["a", "b"]; }
export function LedPositions() { return [[0, 0], [6, 2]]; }
export function ControllableParameters() { return [{ property: "nivel", type: "number", default: "3" }, { property: "liga", type: "boolean", default: "true" }, { property: "cor", type: "color", default: "#0a141e" }]; }
export class Pacote { #n = 0; static tam = 32; push(...v) { this.b = [...(this.b ?? []), ...v]; this.#n++; return this; } get n() { return this.#n; } }
var mudou = 0;
export function onnivelChanged() { mudou++; device.log("nivel " + nivel); }
export function Initialize() {
  device.addProperty({ property: "extra", type: "combobox", default: "x" }); device.addFeature("battery"); battery.setBatteryLevel(50);
  device.addChannel("C1", 40); device.addChannel("C2"); device.createSubdevice("s"); device.setSubdeviceSize("s", 2, 2); device.setSubdeviceName("s", "Sub"); device.setSubdeviceLeds("s", ["k"], [[1, 1]]);
  device.set_endpoint(0, 1, 2); LCD.initialize(); device.metodoInexistente(1);
  const m = device.memory("vezes"); device.memory("vezes", (m || 0) + 1);
  device.log(JSON.stringify([systeminfo.GetMotherboardInfo(), typeof permissions.pedir, device.getSubdevices(), device.getChannelNames(), device.memory("vezes"), extra]));
  try { Assert.isOk(false, "falhou de propósito"); } catch (e) { device.log(e.message + (e instanceof CE)); }
}
export function Render() {
  const p = new Pacote().push(1, nivel, liga ? 1 : 0, mudou);
  for (let y = 0; y < 3; y++) for (let x = 0; x < 7; x++) p.push(...device.color(x, y));
  p.push(...device.subdeviceColor("s", 1, 1), ...device.color(-1, 0), ...device.color(99, 0), soma(1, 2), d2(4), aux.K, p.n);
  device.write(p.b, 65);
  for (const o of ["RGB", "RBG", "BGR", "BRG", "GBR", "GRB"]) { device.send_report([2, ...device.channel("C1").getColors("Inline", o)], 129); const [r, g, b] = device.channel("C2").getColors("Separate", o); device.write([...r, ...g, ...b]); }
  device.write(device.createColorArray(cor, 5, "Inline", "GRB")); device.write(new Uint8Array([1, 300 & 255, 7])); device.write([256, -1, 3.7, "9", undefined, NaN], 8);
  device.write(device.get_report([5], 16), 16); device.write(device.read([0], 20, 5)); device.write([device.getLastReadSize(), device.channel("C1").LedCount(), device.channel("nada").LedCount()]);
  const h = device.getChannelPulseColor("C1"); device.write([parseInt(h.slice(1, 3), 16)]); device.pause(2); device.flush();
  device.write([..."ação"].map(c => c.charCodeAt(0) & 255)); device.log((1234.5678).toFixed(2) + " " + (0.1 + 0.2) + " " + 1e21 + " " + [3, 10, 2].sort() + " " + "é".localeCompare("f"));
}
export function Shutdown() { device.write([255], 4); }
export { mudou as contador };
