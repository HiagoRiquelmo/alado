export function Name() { return "Falha"; }
export function VendorId() { return 0x3333; }
export function ProductId() { return 7; }
export function Initialize() { device.write([0, 1], 4); throw new Error("Initialize de propósito"); }
export function Render() {}
