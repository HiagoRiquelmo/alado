'use strict';
// Thread de escrita HID de UM dispositivo (worker_threads dentro do motor).
// As escritas do Render() de um plugin são síncronas e algumas controladoras levam dezenas de ms por quadro (a ASUS
// Aura ~45 ms): feitas na thread do motor, um dispositivo esperava o outro. Aqui cada dispositivo escreve sozinho.
// - "Mais recente vence": se chegam vários quadros enquanto um está sendo escrito, só o último é escrito depois.
// - busy[0] = 1 enquanto há quadro pendente ou em escrita (o motor marca antes de mandar; esta thread zera no fim).
//   O motor espera por ele antes de qualquer escrita síncrona (desligar, ajustes), para a ordem não se inverter.
const { parentPort, workerData } = require('worker_threads');
const HID = require('node-hid');
const { sleepSync } = require('../common/sleepSync');

const busy = new Int32Array(workerData.busy);
const handles = new Map();
const handle = path => { let h = handles.get(path); if (!h) { h = new HID.HID(path); handles.set(path, h); } return h; };

/**
 * Uma operação do quadro: escrita comum (bytes), relatório "feature" ({ feature }), pausa em ms ({ wait }) ou escrita que
 * espera a resposta do aparelho antes da próxima ({ write, reply: ms no máximo }). Devolve false se a resposta não veio.
 */
function run1(dev, op, waitReply) {
  if (op.wait) sleepSync(op.wait);
  else if (op.write) {
    dev.write(Buffer.from(op.write));
    if (waitReply) return dev.readTimeout(op.reply).length > 0;
  }
  else if (op.feature) dev.sendFeatureReport(Buffer.from(op.feature));
  else dev.write(op);
  return true;
}

function writeFrame(dev, ops) {
  // respostas velhas (de quadros anteriores ou de outra conexão) fariam a espera terminar antes da hora
  if (ops.some(op => op.reply)) for (let i = 0; i < 64 && dev.readTimeout(0).length; i++);
  let waitReply = true; // faltou uma resposta: não espera pelas outras deste quadro
  for (const op of ops) waitReply = run1(dev, op, waitReply) && waitReply;
}

let pending = null, scheduled = false;

function run() {
  scheduled = false;
  while (pending) {
    const b = pending; pending = null;
    let error = null;
    try { writeFrame(handle(b.path), b.bufs); }
    catch (e) { error = e.message; handles.get(b.path)?.close?.(); handles.delete(b.path); } // reabre no próximo
    parentPort.postMessage({ type: 'done', error });
  }
  Atomics.store(busy, 0, 0);
  Atomics.notify(busy, 0);
}

parentPort.on('message', m => {
  if (m.type === 'batch') {
    pending = m; // um quadro novo substitui o que ainda não começou
    // setImmediate: deixa chegar as outras mensagens na fila antes, para escrever só a mais recente
    if (!scheduled) { scheduled = true; setImmediate(run); }
  } else if (m.type === 'close') {
    for (const h of handles.values()) { try { h.close(); } catch {} }
    handles.clear();
    Atomics.store(busy, 0, 0); Atomics.notify(busy, 0);
    process.exit(0);
  }
});
