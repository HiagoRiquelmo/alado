'use strict';
// Papel de parede animado: um processo à parte (src/wallpaper), reiniciado a cada mudança de ajuste. O principal só
// decide o que tocar e quando; aqui ficam o processo, a troca sem piscar, a cópia na resolução do monitor (videoFit)
// e a medição de memória da aba Papel de Parede.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { cleanTransform } = require('../common/transform.mjs');
const { kindOf } = require('./library');
const { processTreeMemory } = require('../common/winsys');

/**
 * deps: { store, library, videoFit, screen (electron), dataDir, t, lang() (idioma atual), send(canal, dados) para a
 *         janela, spawnArgs (argumentos antes do nosso: em desenvolvimento, a pasta do app) }
 */
function createWallpaperHost({ store, library, videoFit, screen, dataDir, t, lang, send, spawnArgs }) {
  let wallpaperProc = null;
  const wallpaperStatus = patch => send('wallpaper:status', patch);

  /** Quanto o ajuste da pessoa aumenta a imagem (esticada em 200% precisa do vídeo com o dobro de detalhe). */
  const zoomOf = w => { const tr = cleanTransform(w.transform); return Math.max(1, tr.sx, tr.sy); };
  /** Arquivo que o processo do papel de parede toca: o original ou a cópia na resolução do monitor (src/main/videoFit.js).
   *  Sem cópia ainda: toca o original e faz a cópia em segundo plano; pronta, o papel de parede troca para ela. */
  function wallpaperFile(w) {
    const pick = videoFit.pick(library.byPath(w.file), w.file, screen.getAllDisplays(), w.fit, zoomOf(w));
    if (pick.pending) {
      // logo depois de ligar o PC a cópia espera um pouco: o Windows ainda está abrindo os outros programas
      const delay = require('os').uptime() < 300 ? 30000 : 0;
      const wanted = () => { const cur = store.get('wallpaper'); return !!wallpaperProc && cur.file === w.file && cur.fit === w.fit; };
      setTimeout(() => videoFit.make(pick.pending, wanted).then(copy => { if (copy && wanted() && wallpaperProc.file !== copy) startWallpaper(); }), delay);
    }
    return pick.file;
  }
  // monitor trocado (outra resolução ou escala): o tamanho certo do vídeo pode ter mudado
  let displayTimer = null;
  function onDisplaysChanged() {
    clearTimeout(displayTimer);
    displayTimer = setTimeout(refitWallpaper, 3000);
  }
  /** O vídeo do tamanho certo mudou (outro monitor, ou a imagem aumentada na prévia)? Recomeça com o arquivo certo. */
  function refitWallpaper() {
    const w = store.get('wallpaper');
    if (wallpaperProc && w.enabled && w.file && videoFit.pick(library.byPath(w.file), w.file, screen.getAllDisplays(), w.fit, zoomOf(w)).file !== wallpaperProc.file) startWallpaper();
  }

  // ajuste da imagem (esticar, girar, mover) num arquivo que o processo do papel de parede acompanha: mexer na prévia
  // muda a área de trabalho na hora, sem fechar e abrir o processo (que piscaria a tela)
  const WALLPAPER_TRANSFORM = path.join(dataDir, 'papel-de-parede-ajuste.json');
  // run: de qual processo é o ajuste — na troca, o que ainda está na tela não pode receber o da imagem nova
  function writeWallpaperTransform(tr, run = wallpaperProc?.runFile) {
    try { fs.writeFileSync(WALLPAPER_TRANSFORM, JSON.stringify({ ...cleanTransform(tr), run: run && path.basename(run) })); } catch (e) { console.error('Papel de parede (ajuste):', e.message); }
  }

  /** Começa (ou recomeça) com o que está nos ajustes. Nunca lança: a falha vai para a aba. */
  function startWallpaper() {
    try { launch(); }
    catch (e) { console.error('Papel de parede:', e); wallpaperStatus({ running: !!wallpaperProc, error: e.message }); }
  }
  function launch() {
    const w = store.get('wallpaper');
    // troca sem piscar — o anterior continua tocando até o novo avisar que já está na tela ("pronto")
    const prev = wallpaperProc;
    if (!w.enabled || !w.file || !fs.existsSync(w.file)) {
      stopWallpaper();
      if (!w.enabled || !w.file) return wallpaperStatus({ running: false, error: null });
      return wallpaperStatus({ running: false, error: t('main.fileGone') });
    }
    // o processo do papel de parede sai quando este arquivo some (ou quando este processo morre); sobras de
    // execuções antigas saem, menos a do que ainda está tocando
    for (const f of fs.readdirSync(dataDir)) if (/^papel-de-parede-\d+\.run$/.test(f) && !(prev && path.join(dataDir, f) === prev.runFile)) fs.rmSync(path.join(dataDir, f), { force: true });
    const runFile = path.join(dataDir, `papel-de-parede-${Date.now()}.run`);
    fs.writeFileSync(runFile, '');
    const file = wallpaperFile(w);
    writeWallpaperTransform(w.transform, runFile);
    const cfg = Buffer.from(JSON.stringify({ file, transformFile: WALLPAPER_TRANSFORM, video: kindOf(path.extname(file).toLowerCase()) === 'video', fit: w.fit, pauseFullscreen: w.pauseFullscreen, pauseMaximized: !!w.pauseMaximized, runFile, parentPid: process.pid, lang: lang(), dataDir: dataDir })).toString('base64');
    const p = wallpaperProc = spawn(process.execPath, [...spawnArgs, `--alado-wallpaper=${cfg}`],
      { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    p.runFile = runFile;
    p.file = file;
    let error = null;
    // o anterior sai quando o novo está na tela, ou se o novo falhar, ou depois de 10 s de qualquer jeito
    let handedOff = !prev;
    const retire = how => { if (handedOff) return; handedOff = true; retireWallpaper(prev, how); };
    const retireTimer = prev ? setTimeout(() => retire('handoff'), 10000) : null;
    p.stdout.on('data', d => {
      const s = String(d), m = s.match(/^erro (.*)/m);
      if (m) error = m[1];
      if (/^pronto/m.test(s)) { clearTimeout(retireTimer); retire('handoff'); }
    });
    p.on('error', e => { error = e.message; p.emit('exit', 1); }); // nem chegou a abrir: não haveria 'exit'
    p.on('exit', code => {
      clearTimeout(retireTimer); retire('stop');
      if (wallpaperProc === p) { wallpaperProc = null; wallpaperStatus({ running: false, error: code ? (error || t('main.wallpaperStopped')) : null }); }
    });
    wallpaperStatus({ running: true, error: null });
  }

  /** Para o papel de parede. A promessa termina quando o processo saiu (e soltou o arquivo que estava tocando). */
  function stopWallpaper() {
    const p = wallpaperProc;
    wallpaperProc = null;
    return retireWallpaper(p, 'stop');
  }
  /** Encerra um processo de papel de parede. 'handoff': outro já está na tela por cima, então ele sai sem pedir ao
   *  Windows para redesenhar o fundo; 'stop': sai e o fundo normal do Windows volta. */
  function retireWallpaper(p, how) {
    if (!p) return Promise.resolve();
    if (how === 'handoff') { try { fs.writeFileSync(p.runFile, 'handoff'); } catch {} }
    else { try { fs.rmSync(p.runFile, { force: true }); } catch {} }
    return new Promise(resolve => {
      if (p.exitCode !== null) return resolve();
      p.once('exit', () => resolve());
      // se não sair sozinho em 3 s: encerra à força e pede ao Windows para redesenhar o papel de parede normal
      setTimeout(() => {
        if (p.exitCode !== null) return;
        try { p.kill(); } catch {}
        try { require('../wallpaper/desktop').refreshWallpaper(); } catch {}
      }, 3000);
    });
  }

  // ---- memória: quanto o papel de parede gasta, medido só enquanto a aba Papel de Parede está aberta.
  // O papel de parede é outro app Electron (processo próprio + GPU + renderer), então app.getAppMetrics() não o vê:
  // soma-se a árvore de processos de wallpaperProc pela API do Windows (winsys.processTreeMemory).
  let memoryTimer = null;
  function wallpaperMemory() {
    const p = wallpaperProc, w = store.get('wallpaper');
    const bytes = p && p.pid ? processTreeMemory(p.pid) : null;
    const video = !!w.file && kindOf(path.extname(w.file).toLowerCase()) === 'video';
    return {
      running: !!p, mb: bytes === null ? null : Math.round(bytes / 1048576), video, pauseFullscreen: !!w.pauseFullscreen,
      copy: video && p ? videoFit.state(library.byPath(w.file), w.file, screen.getAllDisplays(), w.fit, zoomOf(w), p.file) : null
    };
  }
  function watchWallpaperMemory(on) {
    clearInterval(memoryTimer); memoryTimer = null;
    if (!on) return;
    const tick = () => send('wallpaper:memory', wallpaperMemory());
    tick();
    memoryTimer = setInterval(tick, 5000);
  }

  return {
    start: startWallpaper, stop: stopWallpaper, refit: refitWallpaper, onDisplaysChanged,
    writeTransform: writeWallpaperTransform, watchMemory: watchWallpaperMemory,
    running: () => !!wallpaperProc, pid: () => wallpaperProc?.pid || null
  };
}

module.exports = { createWallpaperHost };
