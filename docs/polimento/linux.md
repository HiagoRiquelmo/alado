# Relatório — versão para Linux (fase 4 da etapa de polimento)

Feito em 2026-12-06 **só por leitura do código** (sem máquina Linux disponível). Nada foi compilado nem testado em
Linux. Ambiente local: WSL não está instalado (`wsl -l -v` → não instalado), então o build Linux depende de uma
máquina Linux real/virtual ou do GitHub Actions (`ubuntu-latest`), que exige publicar — decisão pendente do dono.

## O que é específico do Windows hoje (contagem de arquivos que citam a API)

| Parte | Onde está | Situação no Linux |
|---|---|---|
| Papel de parede atrás dos ícones (Progman/WorkerW, koffi) | `src/wallpaper/desktop.js`, `wallpaperMain.js`, `src/main/wallpaperHost.js` | Sem equivalente direto. X11 dá para fazer com janela de área de trabalho (`_NET_WM_WINDOW_TYPE_DESKTOP`); Wayland não permite — escondido com explicação |
| Captura de tela (DXGI) | `src/main/main.js` (captura nativa), `src/renderer/js/screenSource.js` (`desktopCapturer`) | Captura por `desktopCapturer` funciona em X11; em Wayland pede permissão pelo PipeWire. A captura DXGI nativa só existe no Windows |
| Auxiliar da RAM (PawnIO, driver, tarefa agendada) | `src/smbus/*` (10 arquivos), `src/main/ramSupport.js`, `src/engine/providers/ram.js` | Driver PawnIO não existe no Linux. Alternativa: `i2c-dev` com permissão (grupo `i2c` ou regra udev). Sem permissão, desligado com explicação |
| NVIDIA (NVAPI) e AMD (ADL/I2C) | `src/engine/gpu/nvidiaIllum.js`, `amdAdl.js`, `amdControllers.js` | Não suportado no Linux hoje. AMD por I2C pode existir com `i2c-dev`; NVIDIA não tem API de iluminação equivalente |
| Media Foundation (`videoFit`) | `src/main/videoFit.js` | Cópia do vídeo na resolução do monitor via `transcode.ps1` (MediaTranscoder do Windows, PowerShell) | Trocar por `ffmpeg` (precisa ser empacotado ou pedido ao usuário); sem ffmpeg, a função some no Linux |
| `winsys` (PowerShell, schtasks, registro, CIM) | `src/common/winsys.js`, `src/main/main.js` | Protegido por `process.platform !== 'win32'` (informações do sistema, conflitos com outros programas, `trimMemory`). Não aparece na interface no Linux |
| Início com o sistema | `app.setLoginItemSettings` + tarefa agendada da RAM | Linux: entrada `.desktop` em `~/.config/autostart` (a implementar) |
| Eventos de janela para perfis por programa | `src/common/winEvents.js` (SetWinEventHook) | Sem equivalente simples; no Linux, perfis por programa podem ficar desligados (X11: `_NET_ACTIVE_WINDOW`, a implementar) |
| Instalador NSIS | `build` do electron-builder | Trocar por AppImage e `.deb` |

## O que funciona quase igual (já portátil)

- **USB HID** (`node-hid`, `src/engine/hidWorker.js`): funciona no Linux com regra **udev** para acesso sem root.
  Aparelhos: ASUS Aura (HW-01), Wooting (HW-02), telas Gamdias (HW-04, `1B80:B547`, `B53D`, `1D6B:0111`).
- **WLED pela rede** (HW-07, `src/engine/providers/wled.js`): não depende de sistema operacional.
- **Efeitos, layout, biblioteca, Ajustes, temas, playlists, troca automática**: código comum, em Electron.
- **Virtuais** (HW-08): sem dependência de sistema.

## Plano sugerido (para quando houver máquina Linux)

1. Criar `src/platform/win/` e `src/platform/linux/` com as mesmas funções (captura, papel de parede, RAM, GPU,
   início com o sistema). O código comum chama só a interface da plataforma. Funções sem suporte no Linux **somem
   da interface** (sem botão quebrado).
2. Primeiro entregar o mínimo: efeitos + HID (ASUS, Wooting, Gamdias) + WLED. Depois captura (X11), depois RAM por
   `i2c-dev`.
3. Pacotes: AppImage e `.deb` (electron-builder), compilados em Linux de verdade. Atenção: `node-hid` e `koffi`
   precisam de build nativo para Linux.
4. Teste em Ubuntu (X11 e Wayland): abrir, efeitos, layout, WLED, um aparelho USB.

## Decisão tomada nesta noite (recomendação aplicada)

- **Não** criar a camada de plataforma agora: é uma mudança grande, sem máquina para testar, e poderia quebrar o
  Windows que já está funcionando. Fica para uma etapa própria, com Linux disponível.
- Este relatório é o entregável da fase 4 desta noite.

## Pendências que dependem de você

- Ter uma máquina Linux (real ou VM) para testar, ou aprovar o uso do GitHub Actions `ubuntu-latest` (exige publicar
  código — é ação pública).
- Instalar o WSL, se preferir compilar localmente (`wsl --install`, reinicialização).
