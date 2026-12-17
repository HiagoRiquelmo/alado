# Registro de decisões — refatoração "untangle-codebase" (18/11/2026)

Backup de antes: `%USERPROFILE%\RGBStudio-backups\hydraflow-antes-untangle-2026-11-18.zip`.
Extras escolhidos: **Comentários** e **Testes**.

## Correções (cada uma acima dos problemas que resolve)

- **A1. O motor trata todo dispositivo do mesmo jeito através de um "provedor" (`plugin`, `openrgb`, `ram`)** com os mesmos métodos (`publish`, `setEnabled`, `reload`), então a lista, o liga/desliga e o recarregar deixaram de ter um `if` por tipo.
  - `engine.js` `publicDevice`, `setEnabled` e `reload` tinham um ramo por provedor.
  - "Remover todos os dispositivos do provedor X" estava copiado 5 vezes → `removeProvider()`.
  - Limite de 33 ms copiado em `orgbRender` e `ramRender` → `throttled()`.
  - `if (rt.provider) continue` espalhado em `scan`, `rescan` e `shutdown`.

- **A2. Um módulo guarda o contrato do auxiliar de memória** (`src/smbus/protocol.js`: nome da tarefa, caminhos, cliente do soquete com autenticação).
  - Caminhos do auxiliar copiados em `main.js`, `helperMain.js` e `ramSupport.js`.
  - `TASK = 'HydraflowMemoriaRGB'` copiado em `ramSupport.js` e `helper.js`.
  - Cliente do soquete escrito duas vezes (`engine.js` e `ramSupport.stopHelper`).

- **A3. Um jeito só de rodar PowerShell e de pausar** (`src/common/powershell.js`, `src/common/sleepSync.js`).
  - `queryPowerShell` (main), `ps` (ramSupport) e `execFile('powershell.exe')` (helper).
  - Pausa com `Atomics.wait` copiada em `pluginHost.js` e `bus.js`.

- **A4. O catálogo de efeitos é dono dos seus arquivos** (miniaturas, importar, remover, extensões de imagem, URLs `file://` via `pathToFileURL`/`fileURLToPath`).
  - Nome SHA-1 da miniatura calculado em `main.js` e `effects.js`.
  - Conversões `'file:///' + …` feitas à mão em 4 lugares, e o inverso com `decodeURI` em 2.
  - Lista de extensões de imagem copiada 3 vezes.
  - Remoção de efeito dentro do handler IPC em vez do catálogo.

- **A5. Só o processo principal entende efeitos e ids**: itens do Explorar chegam com `effectId` e com os parâmetros já lidos; depois de obter/remover, a tela recarrega a lista.
  - `views/effects.js` remontava o id (`'user:' + arquivo`).
  - `js/effectMeta.js` era um segundo leitor de `<meta>` (removido).
  - `cat.items` era remendado à mão após instalar/desinstalar.

- **A6. O Store guarda todos os padrões e é a única fonte de configuração**, inclusive do que o motor precisa saber (`engineConfig` em `main.js`).
  - `main.js` lia o `config.json` direto para decidir a GPU.
  - Padrões do OpenRGB fora do Store; `ram.enabled` lido de dois jeitos.
  - Caso especial `virtualDevices` no canal `engine:cmd` (e gravação dupla em `app.js`).
  - Efeito padrão escolhido pelo nome (`'Onda Espectral'`) → padrão do Store.
  - Chaves mortas `pluginSource`, `ui.libraryTab`, `ui.effectSort`.

- **A7. Uma classe `EffectFrame` fala o protocolo do iframe de efeito** (efeito ativo, prévia e miniatura); o tamanho do canvas vai ao host como configuração.
  - `effectRunner.js` e `effectPreview.js` repetiam o handshake do iframe.
  - 320×200 fixo em `effectPreview.js`, `playback.js` e `effect-host.html`.
  - Geração do PNG da miniatura copiada → `framePng()`.

- **A8. A geometria dos componentes fica num lugar só** (`renderer/js/components.js`); o principal só carrega os `.json` do usuário.
  - Formato de fita montado em `autoSetup.js` e `main/components.js` (+ IPC `components:customStrip`).
  - Chave de item `dev::ch::canal::id` copiada → `componentKey()`.

- **A9. Navegação pelo barramento de estado** (`navigate()` em `state.js`) em vez de `window.__navigate`.

- **A10. O motor publica o estado inicial sozinho**: some o comando `openrgbStatus` e a mensagem `hello`; o caminho do log de desligamento vem do principal.

- **A11. Descoberta de plugins compartilhada** (`src/engine/discovery.js`) entre o motor e `scripts/detect.js`; uma só E/S "nula" (`nullIo`).

- **A12. Status da RAM chega como patch** e é mesclado — some o caso especial de mensagem só com `busy`.

- **A13. `modal()` expõe `close` e trata Enter**: `prompt` e o seletor de componente deixaram de procurar o diálogo no DOM.

- **A14. Sobras removidas**: espera por `pluginStatus` (nada definia), `uninstallTask`, `hasValidate`, `emit('brightness')` sem ouvinte, API do editor sem uso, exports sem uso, IPC sem uso (`folders:open`, `system:info`, `shell:openExternal`, `explore:installed`), remapeamento de telas antigas, `import()` dinâmico sem ciclo, ícones do player fora do registro de `ui.js`, cor antiga `#20d6c7` fixa no editor (agora classes CSS), layout vazio repetido 4 vezes, reescrita do autor antigo rodando a cada abertura (agora só na migração).

## Casos especiais que ficam (o sistema precisa deles)
- Alternativa que roda o auxiliar no próprio processo se o `spawn` falhar.
- Ignorar no OpenRGB controladores que já têm plugin próprio ou RAM nativa.
- "Piscar canal" sem componentes passa pelo motor (não há item no layout para amostrar).
- Checagem de `<canvas` ao instalar um efeito do catálogo.
- Migração RGB Studio → Hydraflow.
- Cópia do `config.json` para `.corrompido` se ele não puder ser lido.

## Extras
- **Testes:** `scripts/check.js` era a única verificação; a parte de efeitos só imprimia e nunca falhava. Agora falha se um efeito não for lido, se um padrão tiver o tipo errado ou estiver fora da lista de valores, e se um plugin tiver geometria inválida ou LED fora da grade.
- **Comentários:** 72 removidos (divisórias de seção e frases que repetiam a linha seguinte). Ficaram os que explicam algo de fora do código: fatos de hardware, protocolo, formato de arquivo, decisões de produto.

## Segunda rodada (revisão por subagentes)
Bugs corrigidos:
- Depois de suspender/retomar o PC, o motor ficava parado (laços e conexões não voltavam) e o auxiliar de memória não era reiniciado. Agora há a mensagem `resume`. (Bug antigo, de antes da refatoração.)
- `explore.js`: a variável local `fileUrl` escondia a função importada; um índice local com imagem quebraria o catálogo inteiro. (Introduzido nesta refatoração e corrigido.)
- RAM: erros do SMBus agora aparecem na interface; ao desconectar, as memórias do OpenRGB voltam a valer; cores são reenviadas após redetectar.
- Pastas extras de efeitos: ids estáveis (hash da pasta) em vez da posição na lista.
- Editor de layout: um clique sem arrastar apagava o histórico de refazer.
- Fila de miniaturas do Descobrir enfileirava o mesmo item várias vezes e repetia falhas para sempre.
- Diagnóstico mostrava "0x0000 / undefined" para dispositivos do OpenRGB e da RAM.
- Plugins que não carregam agora aparecem num aviso em Dispositivos (antes eram descartados).

Estrutura:
- `setConfig()` é o único caminho de gravação no principal, e avisa o motor (inclui as pastas de plugins).
- Ajustes de dispositivo têm um só escritor: o motor lê o que foi salvo e os comandos só aplicam ao dispositivo vivo.
- Linha de comando do auxiliar em `protocol.js` (`helperArgs` / `parseHelperArgs`); `safeId()` para ids que viram caminhos do store.
- Miniaturas do Descobrir derivadas pelo catálogo (`thumbId`/`thumb`); some a chave `exploreThumbs` do store.
- Interface: `pulse()`, `defaultTuning()`, `componentLabel()`, `onlyDefaults/replaceDefaults` em components.js, `statusChip()`, `setEffects()`, `closeAllModals()`, `EffectFrame` com opção `fit`, `runner.clearConsole()`, ícone `search` no registro, `moreButton` reaproveitado.
- Sobras removidas: `ram:disable`/`stopHelper` (sem tela que use), `ram:redetect` (passa direto pelo motor), `components:changed`, campos de status nunca lidos, eventos sem ouvinte (`presets`, `favorites`, `playlists`), `debounce`, `hasPrevious`, ramos inalcançáveis do painel do OpenRGB, `version` do store, `close()` do barramento.

Deixado de lado de propósito (baixo ganho): o evento `devices` usado para "lista do motor mudou" e "ajuste salvo"; espera fixa de 2,5 s antes de fotografar a miniatura do efeito ativo; botões do OpenRGB repetidos entre Ajustes e Dispositivos.

## Leveza em segundo plano (19/11/2026)
Medição: o JavaScript da janela e do efeito ficava 99% ocioso; o custo estava em mover o quadro inteiro
(320×200 RGBA = 256 KB, 30 vezes por segundo) do processo do efeito para o da janela.
- O host do efeito agora devolve só os pixels sob os LEDs (tabela `gather` montada pelo sampler): 912 bytes por quadro em vez de 256 KB.
- Quadros inteiros só enquanto alguém pede (`runner.wantFrames()`): a prévia da Iluminação e a miniatura.
- Prévias que ninguém lê (Descobrir) não capturam nada; efeito pausado não recaptura um quadro que não muda.
- Cores iguais às anteriores não são reenviadas, nem do efeito para a janela nem da janela para o motor (reenvio a cada 1 s, caso o motor reinicie).
- Captura lê direto do canvas 2D do efeito quando o tamanho bate (sem cópia intermediária).
- Testado e descartado (sem ganho mensurável): esconder o canvas da pintura; rodar a composição dentro do processo principal (`in-process-gpu`).

Resultado (janela minimizada, CPU somando todos os processos):
| Situação | Antes | Depois |
|---|---|---|
| Efeito estático (Cor Sólida) | ~8% (custo fixo do quadro) | 1,5% |
| Efeito pesado (Lâmpada de Lava) | 8,7% | 5–7% (varia com o próprio efeito) |

O que sobra é o desenho do próprio efeito. Reduzir de 60 para 30 chamadas por segundo deixaria lentos os efeitos que avançam "por quadro", então ficou como está.

## Versão 0.8 (19/11/2026)
- **Efeitos para baixar em vez de pré-instalados.** Só a Cor Sólida (e o Ambiente da Tela, que é um modo do app) ficam em `effects/`; os outros foram para o pacote `efeitos-extras/`, que aparece no Descobrir. "Todos" mostra só o que está instalado; o Descobrir tem filtro por categoria e "Baixar todos" (IPC `explore:installMany`, que relê a biblioteca uma vez só).
  - Cada item movido guarda `formerId` (a id antiga). `migrateBuiltinToExtras()` instala, na abertura, só os efeitos que a pessoa usava (tocando, favoritos, playlists, presets) e troca as ids com `renameEffectIds()`, o mesmo caminho da migração anterior. Uma falha ali nunca impede o app de abrir.
  - `scripts/check.js` valida o pacote: índice, arquivos, capas, ids únicas e parâmetros.
- **Ambiente da Tela.** Uma fonte de cores com a mesma interface do `EffectFrame` (`screenSource.js`); o `EffectRunner` escolhe a fonte pela linha `<meta screen-capture="true" />` do efeito, então o resto do app (amostragem, prévia, pausa, parâmetros) não sabe a diferença. A captura usa a tela principal (`screen:source`), já reduzida pelo Windows; reduzir para uma miniatura e ampliar com suavização dá a média de cada região ("Detalhe"). A imagem nunca sai da janela.
  - Laço por timer: com a janela minimizada o Chromium segura `requestVideoFrameCallback` em ~1 por segundo.
  - Custo medido (minimizado): ~10% de um núcleo, quase todo na captura do Windows; parecido com um efeito animado.
- **Revisão por subagentes (estrutura, bugs, leveza) — corrigido:**
  - "É o modo tela?" decidido uma vez, no catálogo (`fx.screen`, só para efeitos que vêm com o app — um efeito baixado não liga a captura). Sai a detecção solta de `tags` que ninguém lia.
  - Efeito sumido cai na Cor Sólida (`fallbackEffect()`), nunca no Ambiente da Tela; o timer/próximo/aleatório sem playlist pula o modo tela; o modo tela não gera miniatura (seria uma foto da área de trabalho) nem mostra o controle de velocidade.
  - Modo tela: processa uma vez mesmo pausado quando algo muda (layout, ajuste, efeito novo); média de verdade na redução (dois passos, qualidade alta); LEDs leem a miniatura com mistura suave entre regiões, a imagem 320×200 só existe com a prévia aberta; suavização em ponto flutuante; captura que termina (monitor, bloqueio) recomeça sozinha; padrões só no `<meta>` do efeito.
  - Trocar de efeito limpa as cores do anterior (se o novo falhar, os LEDs não ficam presos nelas).
  - Instalações em fila dentro do `Explore` (antes, duas ao mesmo tempo criavam "Efeito (2)" ou perdiam registros); a lista de itens é trocada inteira no fim da busca; "Baixar todos" trava os outros botões e respeita busca/categoria; ajustes feitos antes (id antiga) passam para a id nova ao baixar (`adoptSettings`); preset vazio não conta como "em uso".
  - Tamanho do canvas em `canvas.js` (geometria não importa mais o executor de efeitos).
  - **Motor só escreve no hardware quando as cores mudam** (quadro novo, piscada ou comando); antes regravava tudo ~30 vezes por segundo mesmo parado. A janela já reenviava as cores a cada 1 s, o que serve de "mantenha vivo".
  - Status do OpenRGB/RAM só vai à janela quando muda (com o OpenRGB fechado, a tela de Dispositivos abria um PowerShell a cada 5 s).
  - Host do efeito não captura quando não há LEDs; bolinha "Tocando" anima 3 vezes e para; corretor ortográfico desligado; aviso de erro do motor some quando ele reinicia; aviso de HID duplicado removido.
  - Cópias de backup que estavam dentro de `src/` foram para `RGBStudio-backups\backups-de-dentro-do-src`.
  - Medido (minimizado): Cor Sólida 1,35%; Ambiente da Tela com a tela parada 1,8% (antes ~11%).
- **Deixado de lado de propósito** (muito trabalho para o ganho, ou risco no hardware): mover o efeito para uma janela oculta separada da interface; canal direto janela↔motor (`MessageChannelMain`); listagem de HID assíncrona; leitura só da região dos LEDs no host do efeito; juntar as camadas antigas do CSS e remover classes sem uso; mensagens do motor marcadas como estado/evento; avisar a janela quando o principal grava no store; unificar os construtores de descritor de dispositivo e o protocolo do auxiliar de memória.
- **Tela do watercooler (Gamdias AURA GL360 LCD):** não implementado. O cooler aparece no Windows como "Unknown USB Device (Port Reset Failed)" e o protocolo da tela não é público.

## Versão 0.8.1 (19/11/2026)
- **Descobrir mostra só o que não está instalado** (ou tem versão nova); baixar move o efeito para "Todos". O Ambiente da Tela saiu da biblioteca (`library()` em views/effects.js) e ganhou aba própria.
- **Abas novas abaixo de Iluminação:** Ambiente da Tela, Papel de Parede, Watercooler.
- **Ambiente da Tela reage a jogos pelo som** (`soundReact.js`): o som do Windows vem junto com a captura da tela (`chromeMediaSource: 'desktop'` no áudio). "Som do PC" faz o brilho seguir o volume; "Valorant (spike)" reconhece bipes (tom puro, curto, sempre na mesma altura, 1,2–6 kHz), muda a cor do amarelo ao vermelho conforme o ritmo acelera e segura vermelho no estrondo que vem logo depois dos bipes rápidos. Nada lê dados do jogo. Testado com sinal sintético (bipes acelerando + ruído); no jogo de verdade, ainda não. A reação entra depois da suavização, para as piscadas ficarem secas.
- **Papel de parede animado** (`src/wallpaper`): processo separado com a placa de vídeo ligada (o app principal continua sem GPU), uma janela por monitor pendurada atrás dos ícones (Progman/WorkerW, com o caminho do Windows 11 24H2+ e o antigo), via `koffi`. Pausa quando um app em tela cheia está na frente. O app o encerra apagando um arquivo de controle (`papel-de-parede-*.run`; app Electron no Windows não tem entrada padrão utilizável) e ele também sai se o app morrer; ao sair, pede ao Windows para redesenhar o papel de parede normal. Medido: ~6,5% de um núcleo com um vídeo visível.
- **Watercooler:** aba com diagnóstico do USB (Get-PnpDevice) e a imagem escolhida (rotação, brilho) guardada no store. O envio para a tela não existe: o Windows não lê o cooler deste PC e o protocolo não é público.

## Versão 0.9.0 (19/11/2026)
- **Tela do watercooler funcionando de verdade (código pronto; falta o USB do cooler voltar):** protocolo das telas
  Gamdias levantado do ZEUS CAST (docs/protocolo-tela-gamdias.md) e implementado em `src/main/coolerLcd.js`
  (HID via node-hid; serial via kernel32/koffi, sem módulo extra). O histórico de dispositivos do Windows confirma
  que o cooler deste PC é o `1B80:B547`. `coolerStream.js` manda imagem parada (a cada 3 s) ou GIF quadro a quadro;
  nada é decodificado enquanto não há cooler (procura a cada 15 s pelo registro, ~100 ms, sem PowerShell).
  `scripts/check.js` confere moldura, soma, escape e pedaços HID.
- **Papel de parede cobre a tela inteira:** o Chromium reservava ~7 px de margem invisível em janelas sem moldura.
  A página informa os pixels que recebeu e a janela cresce o que faltou (vale para qualquer resolução/escala);
  estilos de moldura removidos com `SWP_FRAMECHANGED`; vigia a cada 3 s (Explorer reiniciado, resolução trocada).
  Novo ajuste "Esticar" (cobre sem cortar).
- **Captura nativa DXGI** (`src/capture/dxgiCapture.js`, utilityProcess): Desktop Duplication + mipmaps na placa;
  só ~120×68 vem para a CPU. Quadros só quando a tela muda, processados na chegada. Volta à captura do Chromium
  se falhar. O som (reação a jogos) é capturado à parte, descartando a imagem.
- **WLED** no motor: controladoras de fita na rede como dispositivos (DNRGB/UDP 21324), adicionadas por IP em
  Dispositivos → Fita WLED (o app confere em `/json/info`). Testado com um WLED simulado.
- Medido: captura nativa ~3% de um núcleo (tela mudando); o GIF do cooler era decodificado 15x/s sem cooler
  conectado — corrigido.

## Etapa 0.10, fases A e B (19/11/2026)
Plano completo em `docs/auditoria-etapa-0.10.md`. Backup antes: `RGBStudio-backups\hydraflow-antes-etapa-0.10-2026-11-19.zip`.
Medição de referência (app 0.9.0 instalado, 30 s, `scripts/measure.ps1`): 15,7% de um núcleo, 459 MB privados, 13 processos.

- **Tela do watercooler funcionando.** O AURA GL360 deste PC aparece como `1B80:B547` com a interface `MI_00` como
  **porta serial (COM3)**, e o app só procurava esse ID como HID (serial só em `1D6B:0111`). Agora procura as portas COM
  de qualquer interface dos modelos conhecidos (`GAMDIAS_MODELS`) e também o HID.
  - Cada comando confere a resposta `200` (`parseReply`: moldura, escape, soma). Modelo, firmware, hardware e app da
    tela são lidos do `conn` e aparecem na aba.
  - Diagnósticos separados (`LcdError.code`): busy (porta aberta por outro programa: erro 5 do `CreateFile`; a porta COM
    é sempre exclusiva no Windows), gone, open, no-response, protocol, send; além de usb-error, incompatible e missing.
  - Reconexão: 3 s depois de uma queda (antes 15 s). "Mostrar no cooler" desligado: o principal recusa quadros e a
    verificação só detecta, sem abrir a porta.
  - GIF em loop: cada quadro é codificado em JPEG uma vez e reaproveitado (antes: decodificar + codificar 15x/s para sempre).
  - Testado no hardware (`scripts/cooler-test.js`): detecção, aperto de mão em ~290 ms, imagem de 16 KB em 2 ms,
    60 quadros a 15/s sem falha, brilho, fechar e reabrir, porta ocupada → "busy" e volta quando liberada; no app:
    reiniciar reconecta sozinho. A tela não confirma quadros (nenhuma resposta depois de um JPEG), mas continua
    respondendo `200` aos comandos depois de 60 quadros.
- **RAM: botão "Ativar" voltando.** Duas causas:
  1. O `Iniciar Hydraflow.cmd` (electron.exe) e o app instalado (Hydraflow.exe) usavam a mesma tarefa agendada, que só
     valia para um executável: cada troca invalidava a permissão, o auxiliar não subia na abertura e o painel pedia
     "Ativar" (e o UAC) de novo. Agora cada executável tem a sua tarefa (`taskName(exe)`); a de nome antigo continua
     valendo para quem ela aponta.
  2. "Auxiliar de pé" era decidido pelo PID do `smbus.json`: arquivo que sobrou + PID reaproveitado = app achando que
     estava tudo certo, sem nunca conectar. Agora é uma conexão autenticada (`probeHelper`); arquivo órfão é apagado.
  - Tarefa registrada por XML com o SID do usuário (o `Register-ScheduledTask` com os cmdlets `New-ScheduledTask*`
    falhou duas vezes com "The parameter is incorrect" no `memoria.log`).
  - Ativação não roda duas vezes; na abertura o painel mostra "Conectando" em vez do botão.
  - Testado: auxiliar real responde em 3 ms; arquivo velho com PID vivo e token errado são recusados; app reiniciado
    reconecta aos 2 pentes. **Falta:** ativação do zero com o UAC na versão de desenvolvimento (precisa de você).
- **Papel de parede preto ao voltar do navegador.** Uma janela maximizada no Windows 11 passa ~8 px de cada borda e era
  tratada como tela cheia: o vídeo era escondido (`visibility: hidden`) e só voltava na conferência seguinte (a cada 2 s).
  - Agora `coveredMonitors()` distingue tela cheia (sem moldura, do tamanho do monitor, ou `SHQueryUserNotificationState`)
    de maximizada; a pausa é por monitor e reage na hora à troca de janela (`SetWinEventHook`). Pausado, o último quadro
    continua na tela (vídeo: `pause()`; GIF: quadro copiado num canvas). Ajuste novo opcional: pausar também atrás de
    janela maximizada.
  - O Chromium do processo do papel de parede não descarta mais a janela coberta (`CalculateNativeWinOcclusion` desligado).
  - Medido pela captura DXGI: o brilho da área do papel de parede volta ao normal 10–25 ms depois de fechar a janela da
    frente (antes: segundos de preto). CPU do papel de parede: 0% atrás de tela cheia, continua tocando atrás de maximizada.

## Etapa 0.10, fase C — idiomas (19/11/2026)
- **pt-BR (padrão), English e Español**, escolhidos em Ajustes → Aplicativo → Idioma; troca na hora (janela, bandeja,
  motor, captura e papel de parede), guardada em `app.language`.
- Textos em `src/locales/<idioma>/<área>.json` (chave `área.nome`, variáveis `{x}`, plural `{one, other}` por `n`).
  Um módulo só lê e formata: `src/common/i18n.js` (principal, motor, auxiliar, captura, papel de parede); a janela
  recebe o dicionário pelo preload (`window.api.i18n`) e usa `src/renderer/js/i18n.js` (`t`, `setLanguage`, evento
  `lang`, textos fixos do index.html por `data-i18n`).
- Valores guardados não mudam com o idioma (layout "Padrão", nomes dos componentes genéricos, opções dos parâmetros
  como "Som do PC"): são traduzidos só ao mostrar (marcados `// i18n-dado`). Configurações antigas aparecem traduzidas.
- Traduzidos também: parâmetros dos efeitos e plugins que vêm com o app (`fx.json`), os 40 efeitos do pacote do
  Descobrir, inclusive depois de baixados (`extras.json`, o principal marca `extrasId`), e as mensagens de erro do
  cooler, da RAM, do motor, da captura e do papel de parede (os módulos recebem o tradutor ou devolvem uma chave).
- `npm run check` falha se uma chave usada no código não existir, se en/es tiverem chaves, variáveis ou plurais
  diferentes do pt-BR, se um efeito do pacote ficar sem tradução, ou se sobrar texto em português fixo na interface.
- Testado no app: troca pelos Ajustes para en e es em todas as abas (incluindo nomes dos pentes vindos do motor),
  reinício mantendo o idioma, outro ajuste depois da troca não desfaz o idioma, nenhum erro no console.
- Ficam no idioma original de propósito: efeitos e plugins de terceiros (texto do autor), o `memoria.log` e os
  consoles de diagnóstico dos plugins. O auxiliar elevado lê o idioma ao iniciar (uma troca vale no próximo início).
  O instalador (NSIS) continua só em português — entra na fase do ícone/empacotamento.

## Etapa 0.10, fase D — Ambiente da Tela: atraso tela → LEDs (19/11/2026)
**Medição embutida** (antes de mudar qualquer coisa): cada quadro de tela leva o `LastPresentTime` do DXGI (relógio QPC,
`src/common/clock.js`) até o motor, que mede captura, amostragem, transporte entre processos, fila do dispositivo,
escrita no hardware e o total. Painel "Diagnóstico de atraso" na aba Ambiente da Tela (só mede com ele aberto);
o auxiliar da RAM informa o tempo do SMBus (`stats`).

Antes (medido no app, conteúdo normal da tela): **total 104 ms (p50) / 166 ms (p95)**. Onde estava:
- escrita HID síncrona na thread do motor: a ASUS Aura leva 45 ms por quadro e o Wooting 16 ms, um esperando o
  outro (fila de 60 ms no teclado) — e o motor travado também atrasava a chegada das mensagens (13 ms / 60 ms p95);
- laço de captura dormindo até completar 1/30 s: 18 ms (p50) entre o Windows apresentar e o quadro ser lido.

Mudanças:
- **Uma thread de escrita por dispositivo HID** (`src/engine/hidWorker.js`): as escritas do `Render()` vão para ela;
  "mais recente vence" (quadros que chegam durante uma escrita viram um só); o ritmo é o do próprio hardware.
  Fora do `Render()` (inicializar, ler resposta, desligar, ajustes) a E/S continua síncrona, esperando a thread
  terminar — os dois plugins incluídos só escrevem no `Render()` (conferido). Sem `worker_threads`, volta ao síncrono.
- **Motor por evento**: quadro novo ou thread livre renderiza na hora (`scheduleRender`), sem esperar o tique de 15 ms.
- **Captura sem espera fixa**: cada volta espera o próximo quadro do Windows e lê na hora (teto de 125/s).
- Amostragem da janela deixa passar todo quadro de tela (antes descartava os que chegavam a menos de 30 ms).
- ASUS: canal sem mudança não é reenviado (o modo direto mantém a cor); envio completo a cada 2 s.

Depois (pior caso: janela de teste em tela cheia trocando de cor 60×/s, todos os LEDs mudando a cada quadro):
| | p50 | p95 | gravações/s |
|---|---|---|---|
| Teclado Wooting | 17 ms | 18 ms | 36 |
| Memórias (até o auxiliar) | 0,9 ms | 32 ms | 27 (limite de 33 ms do SMBus) |
| Placa ASUS | 61 ms | 79 ms | 21 (hardware: ~4,5 ms por pacote de 20 LEDs) |
| Captura + amostragem + transporte | 0,8 ms | 1 ms | — |
Conteúdo normal da tela: total 104 → 17–19 ms (p50), 166 → 74 ms (p95).

Consumo (app minimizado): em repouso 8,7% de um núcleo, dos quais 6,3% são o vídeo do papel de parede (núcleo do
Hydraflow ~2,4%); GPU da captura ~0%. No estresse: ~8% o app + 19% o auxiliar da RAM (SMBus a 27 gravações/s por
pente — fica para a fase H). GPU da captura: 0,3%.

Avaliado e **não feito**, com o número na mão:
- Canais diretos (MessageChannel) captura→janela→motor: o transporte caiu para 0,35 ms sozinho quando o motor
  deixou de travar; não há ganho mensurável para a complexidade.
- Staging duplo / compute shader por zona / Windows Graphics Capture: captura inteira em 0,33 ms (p50).
- O que sobra é o hardware: a ASUS aceita ~1 pacote a cada 4,5 ms; com fitas padrão de 60 LEDs nos 3 canais ARGB
  são 10 pacotes. Escolher os componentes reais (menos LEDs) reduz o atraso dela na mesma proporção.

Pendente: tempo do SMBus da RAM (o auxiliar rodando é o da versão instalada; aparece depois que ele for reiniciado
pelo app novo). Eventos de jogo (spike do Valorant por imagem/som, APIs oficiais de CS2/LoL) ficam para depois,
como no plano.

## Etapa 0.10, fase E — biblioteca de mídia (19/11/2026)
- **`src/main/library.js`**: imagens, GIFs e vídeos são **copiados** para `%APPDATA%\Hydraflow\biblioteca`, com o nome
  pelo conteúdo (SHA-256): importar o mesmo arquivo de novo não duplica; mover ou apagar o original não afeta o app.
  Índice `biblioteca.json` (nome, tipo, tamanho, data); arquivo apagado por fora some da lista.
- O papel de parede e a tela do watercooler guardam o caminho do arquivo **dentro** da biblioteca (`wallpaper.file`,
  `cooler.image`); a lista antiga `wallpaper.list` (só caminhos para os originais) acabou. Migração na abertura:
  o que estava configurado é copiado e passa a apontar para a cópia (os originais não são tocados).
- Excluir: se o arquivo está em uso (papel de parede ligado, imagem do cooler), o app avisa onde; confirmando, desliga
  quem usa, espera o processo do papel de parede soltar o arquivo e apaga (testado com o vídeo tocando: 167 ms).
- Miniaturas pelo Windows (`nativeImage.createThumbnailFromPath`, as mesmas do Explorer — vídeo, GIF e imagem),
  geradas uma vez e guardadas: a grade não toca GIFs nem vídeos.
- Tela: a aba Papel de Parede tem os ajustes e a biblioteca (filtros Tudo/Vídeos/Animadas/Imagens, busca, espaço
  usado, renomear, usar como papel de parede, mostrar no watercooler, excluir, arrastar arquivos do Explorer para
  importar). A aba Watercooler escolhe a imagem na mesma biblioteca (com "Adicionar do PC" e arrastar).
- Corrigido junto: em `wled:probe` uma variável `t` (timer) escondia o tradutor desde a fase C — as mensagens
  "não parece um WLED" / "sem resposta" quebrariam.
- Testado no app: migração (vídeo de 33 MB + GIF do cooler), duplicata recusada, formato não suportado recusado,
  miniaturas dos três tipos, aviso de uso, exclusão forçada desligando o papel de parede, papel de parede devolvido,
  filtros, seletor do cooler só com imagens, nenhum erro no console.

## Etapa 0.10, fase F — salvar no dispositivo e placas de vídeo (19/11/2026)
**Salvar no dispositivo** (botão no painel de efeito da Iluminação): grava na memória do próprio hardware o que está
tocando. O motor publica em cada dispositivo `hardwareSave` = `{ supported, modes }` ou `{ supported: false, reason }`;
nada é simulado — só grava onde o hardware tem memória e o protocolo é conhecido:
| Dispositivo | Grava? | Como |
|---|---|---|
| Placa ASUS Aura USB | sim | o mesmo caminho que o app já usava ao fechar: `0x35` modo + `0x36` cores + `0x3F 0x55` grava na placa. "Cores de agora" ou "modo parecido com o efeito"; volta ao modo direto em seguida; "Ao fechar o app" vira "Gravado no dispositivo" (o fechamento regrava o mesmo plano, em vez de outro) |
| WLED | sim | API JSON oficial: estado (Solid/Breathe/Rainbow com a cor média) → `psave` no preset 250 "Hydraflow" → preset de inicialização (`cfg.def.ps`) |
| Placa de vídeo NVIDIA com zonas | sim | API oficial, `bDefault` (padrão da placa) |
| Memória Corsair (controladora "Corsair DRAM") | **não** | sem gravação documentada; o OpenRGB também não grava (tabela oficial: Save ❌). O "Device Memory Mode" do iCUE usa protocolo fechado — gravar às cegas na memória do pente arrisca o hardware |
| Teclado Wooting | **não** | o SDK de RGB é volátil; os perfis do Wootility usam protocolo não público. Ao fechar, ele já volta à iluminação própria |
Contrato para plugins: `export function HardwareSaveModes()` e `export function SaveToDevice({ mode })` → `{ ok, detail, params }`
(params: ajustes que o plugin mudou; o motor aplica e o principal grava). Parâmetro com `hidden: true` não aparece na tela.

**Placas de vídeo sem OpenRGB** (`src/engine/gpu/`): primeiro módulo é a **API oficial de iluminação da NVIDIA**
(NVAPI "Client Illumination Zones", a mesma do app da NVIDIA; layout das estruturas pelos cabeçalhos públicos), via koffi.
Não escreve em endereço I2C nenhum: o driver da NVIDIA fala com o controlador da placa. Placa com zonas RGB vira
dispositivo (cores ao vivo a até 30/s, só quando mudam); sem zonas, aparece só como informação em Dispositivos.
- Testado na RTX 5080 deste PC (só leitura): driver carregado, placa listada com nome e IDs PCI, **0 zonas** (a placa
  não tem RGB). A escrita não pôde ser testada (sem hardware com LEDs).
- Pesquisado e **não implementado** (sem hardware para validar, e escrever no barramento I2C da placa errada pode
  mexer em outros chips): os protocolos I2C por fabricante que o OpenRGB usa (ASUS Aura GPU, MSI, Gigabyte RGB Fusion,
  EVGA, Zotac…, pela `NvAPI_I2CWriteEx` / `ADL2_Display_WriteAndReadI2C`), e as placas AMD (não há API oficial de
  iluminação da AMD). Entram como novos módulos em `src/engine/gpu/` (cada um: lista de placas pelo ID PCI de
  subsistema antes de qualquer acesso → zonas → cores); até lá, o OpenRGB continua opcional para elas.

Testado no app: capacidade de cada dispositivo (ASUS sim, Wooting/RAM não com o motivo), gravação no WLED contra um
WLED simulado (os 3 POSTs certos), janela "Salvar no dispositivo" aberta e cancelada, painel de placas de vídeo,
nenhum erro no console. **Falta (precisa de autorização):** gravar de verdade na placa ASUS.

## Etapa 0.10, fase G — lentidão, cenas Lo-Fi e ícone novo (19/11/2026)
**Lentidão (medida antes de mexer).** A interface em si estava rápida (troca de aba 5–33 ms, quadros a 16,6 ms);
o que travava era o processo principal esperando o Windows:
| O quê | Antes | Depois | Causa e correção |
|---|---|---|---|
| Janela começa a carregar | 1,2–1,7 s após abrir | 129 ms | consulta CIM do PowerShell (placa-mãe, Windows) antes de criar a janela → janela primeiro, dados lidos do registro (`reg.exe`) em seguida |
| `ram.status` | 1064 ms | 55 ms (15 ms em cache) | `schtasks` + PowerShell a cada chamada → `src/common/winsys.js` (tarefa em XML, cache) |
| Aplicativos em conflito | 219 ms | 4 ms | `tasklist` → lista de processos pela API do Windows (koffi, cache de 2 s) |
| `openrgb.info` | 207 ms | 0 ms | mesma lista de processos |
| Modo Layout da Iluminação (prévia ao vivo) | 75,8% de um núcleo | 28,1% | `backdrop-filter: blur` nas ilhas fixas (menu, painel lateral, player): cada quadro da prévia obrigava o Chromium a refazer o desfoque (processo da GPU 56% → 7,6%). Fundo quase opaco no lugar, visualmente igual |
Medido isolando cada suspeito com CSS injetado: sem desfoque 22,8%; sem o SVG do editor 78,5% (o SVG não pesa).
Corrigido junto: com o Ambiente da Tela ligado, reiniciar o app (troca de idioma) derrubava o processo principal
("Object has been destroyed") — os quadros da captura iam para a janela já destruída; agora passam por `toRenderer()`.

**Cenas Lo-Fi** (`src/renderer/js/lofi.js`): 5 cenas em SVG desenhadas para o app (estudo, música, sono, chuva,
computador), animadas só com CSS (`steps()` para o ar "desenho animado" e menos quadros). Aparecem na Iluminação no
lugar da prévia quando o efeito é o Ambiente da Tela, com troca suave e botão "Outra cena" (lembrada em
`ui.lofiScene`); pausam com a janela escondida. Custo: **5,4%** de um núcleo no total contra **75,8%** da prévia ao
vivo — a cena não pede quadros ao motor, a prévia sim.

**Ícone novo** (`build/icon.svg`, `build/icon-small.svg`): fone Lo-Fi com o arco em degradê RGB (menta → azul → lilás
→ rosa), uma onda d'água entre as conchas (o "flow") e lua com estrelas, sobre o quadrado escuro do tema. Versão
simplificada desenhada à parte para 16–32 px (traços grossos, sem detalhes). `npm run icon` gera tudo no Electron do
próprio projeto (sem dependência nova): `build/icon.ico` (16, 20, 24, 32, 40, 48, 64, 96, 128, 256 px, entradas PNG),
`build/icon.png` (512) e `build/icons/*.png`. Usado na janela, bandeja (o Windows escolhe o tamanho certo do .ico, em
vez de encolher o PNG de 512), executável, instalador, desinstalador e atalhos (`build.win.icon`). O instalador só
recebe o ícone novo no próximo `npm run dist`.

## Etapa 0.10, fase H — organização do código (Untangle, só limpeza) e otimização (19/11/2026)
Método da skill Untangle: três agentes mapearam o código inteiro (sistema, motor, janela) perguntando "estas peças
mudam juntas?"; as correções saíram desse mapa; um quarto agente revisou o resultado contra o código antigo.
Backup antes de mexer: `RGBStudio-backups\antes-fase-H-20261119-1800.zip`.

**Uma correção por trás de vários problemas — o motor:**
- *Problemas:* cada fonte de dispositivos (plugins HID, OpenRGB, RAM, WLED, placa de vídeo) era ligada à mão em ~15
  lugares do `engine.js` (render, init, resume, rescan, shutdown, gravar no dispositivo, logs, ajustes, piscar, quem é
  dono de um controlador do OpenRGB); logs, ajustes e piscar só funcionavam para plugins; o formato das ids e do
  descritor estava copiado em cinco lugares; amostrar as cores do quadro, em cinco; "só manda se mudou", em três.
- *Correção:* `src/engine/providers/*.js`, um provedor por fonte, todos com a mesma interface (documentada em
  `devices.js`). O `engine.js` passou de 848 para ~170 linhas e só percorre os provedores. Peças comuns em
  `devices.js` (`deviceId`, `lineDescriptor`, `sampleLeds`, `rateLimit`, `changeTracker`, `statusHolder`).
- *Bugs que caíram junto:* id de fita WLED com os pontos do IP (`wled:192.168.0.5` virava caminho aninhado no store:
  os ajustes dela nunca eram achados — migração `wledIds` leva a posição nos layouts para a id nova); todo
  dispositivo HID contava como "com thread de escrita" mesmo quando a thread não subiu (ia a cada 8 ms em vez do
  ritmo do plugin); erro de gravação da placa de vídeo nunca era limpo; nomes de WLED e zonas da placa de vídeo
  não mudavam de idioma; trocar o idioma refazia a varredura de dispositivos; um controlador do OpenRGB podia ser
  controlado junto com a placa NVIDIA pela API oficial.

**Mensagens entre processos:** os tipos do motor estavam listados à mão no principal (`ENGINE_EVENTS`) e a janela
podia mandar qualquer comando ao motor, inclusive `init` e `shutdown`. Agora `src/engine/protocol.js` declara tudo,
o principal só repassa os comandos da janela que estão na lista, e o `npm run check` confere os três lados.

**Processo principal:** migrações de versões antigas (0.7–0.9, ~130 linhas) foram para `src/main/migrations.js`;
o diagnóstico do cooler (estado + USB pelo Windows) foi para `CoolerLcd.status()`, onde estão os modelos (a lista
de IDs USB estava duplicada no `main.js`); `powershell.js` juntou-se ao `winsys.js`; o principal não lê mais o
formato interno do Descobrir (`Explore.installedExtras()`); listas de extensões de vídeo e o idioma padrão vêm de
uma fonte só. *Bugs:* parar e religar a captura de tela em menos de 500 ms deixava o processo novo órfão e mostrava
"captura parou"; `explore-installed.json` ilegível era tratado como vazio e a instalação seguinte apagava o
registro de tudo (agora fica guardado como `.bad`); desligar o OpenRGB mostrava "conexão encerrada" como erro.

**Janela:** playlists saíram de dentro da tela Efeitos para `js/playlists.js` (a Iluminação importava de outra
tela); o editor de layout foi para `js/` (é um componente, não uma tela); validador de nome (4 cópias) e preencher
console (2 cópias) em `ui.js`; os ajustes do cooler mudam num lugar só (`setCooler`, antes 3 cópias que gravavam o
store à mão); exports mortos e 32 regras de CSS de classes que nenhum código produz (2,6 KB). Texto fixo em
português que escapava da tradução ("Tocando playlist …") corrigido.

**Medido (Iluminação no modo Efeito, mesmo papel de parede de vídeo):** CPU total 8,6% → 7,6% de um núcleo
(igual, dentro da variação); motor e janela sem mudança mensurável de memória — a diferença no total (384 → 531 MB)
está no processo de vídeo do papel de parede (135 → 241 MB, não mexido nesta fase, varia com o vídeo) e na medida
"antes" ter sido feita com a memória já devolvida ao Windows. Entrega das cores igual à fase F: Wooting 17 ms,
RAM ~1 ms até o auxiliar, ASUS 61 ms (p50, tela mudando 60×/s). Modo Layout: 75,8% → 28,1% (fase G). O auxiliar da
RAM (19% sob estresse) gasta o tempo dentro do driver do SMBus, esperando o hardware: só cairia mandando menos
atualizações às memórias, então ficou.

**Ficou de fora, de propósito ou para depois:**
- Regras de CSS antigas sobrescritas por camadas novas (v2 → v5) com seletores mais fortes: removê-las muda
  detalhes visuais (ex.: botão de ícone 36×32 em vez de 36×36), então pede uma revisão visual com você.
- Sufixo com o nome do plugin na id HID só quando há dois plugins para o mesmo aparelho: mudar trocaria ids salvas.
- `hidRealtimeChunks` (tela Gamdias por HID) conta pedaços com `floor(n/1000)+1`, que erra para tamanhos múltiplos
  de 1000; veio do ZEUS CAST e não há cooler HID aqui para conferir — fica como está.
- Esperas por tempo que dependem de hardware/sistema (reconectar a cada 5 s, 15 s sem cooler, 2 s para o motor
  parar): são o comportamento pedido, não remendos.

Testado no app: 4 dispositivos de volta após cada mudança, entrega de cores por dispositivo (com a tela piscando
60×/s), Rescan sem apagar as cores, troca de idioma renomeando os pentes, cooler conectado, biblioteca, Descobrir,
comando proibido recusado, todas as abas, editor de layout, console de dispositivo, nenhum erro no console.

## Verificação
- Sintaxe de todos os arquivos, `npm run check` e o app rodando: mesmos 4 dispositivos de antes (ASUS, Wooting, 2 pentes de RAM via o novo cliente), quadros e cores chegando aos itens de layout, sem erros no console.
- Fluxos testados no app: navegação, Descobrir (com `effectId`), prévia, `prompt` com Enter e validação, `modal().close()`, detalhe de dispositivo (componentes e diagnóstico), modo Layout.
- Não testado: ativação da RAM do zero (driver, módulo e permissão), importar efeito pelo diálogo de arquivo, OpenRGB conectado (não está instalado aqui).

# Passagem 26.12.4

## Bugs corrigidos
- Nova busca de dispositivos (10/30/60 s depois do boot e ao desbloquear) chamava o `Shutdown` dos plugins: no ASUS isso
  grava a flash da placa, no Wooting manda reset. Agora a busca só fecha as conexões; `Shutdown` fica para sair/suspender.
- RAM: um erro passageiro ficava na tela para sempre; barramento SMBus ocupado agora aparece traduzido (`ram.busBusy`).
- Placa AMD era sondada de novo a cada busca; vários `pulse` deixavam timers soltos; "Salvar no hardware" sem quadro
  gravava preto.
- Cooler: a imagem era montada em 480×480 para qualquer tela (BOREAS é 272×480); um erro de IPC ou GIF corrompido
  matava o laço de envio calado. Agora usa o tamanho da tela conectada e tenta de novo em 5 s.
- Embaralhar com a playlist só com o mesmo efeito repetido travava a janela (laço infinito).
- Salvar preset com nome que já existe substituía sem perguntar.
- Dois pedidos de captura seguidos: o primeiro caía em "sem resposta".
- `installed.json` do Descobrir era gravado direto (app fechando no meio = arquivo cortado) e um arquivo ilegível
  derrubava a lista; caminhos comparados com maiúsculas/minúsculas em `idForFile`.
- `scripts/check.js` lia linhas com `\r` (CRLF) e acusava 7 falhas falsas.

## Desempenho
- Busca USB assíncrona (`HID.devicesAsync`): o motor não trava mais ~94 ms a cada busca.
- O motor só marca para reenvio o dispositivo cujo quadro mudou (mais um reenvio a cada 900 ms para manter o
  controle); GPU e RAM respeitam essa marca.
- Papel de parede em vídeo maior que o monitor toca uma cópia na resolução do monitor (`src/main/videoFit.js`, Media
  Foundation do Windows): 4K num monitor 1080p, 203 MB → 63 MB.
- A mídia que vem com o app entra depois do papel de parede começar; troca automática na hora exata (setTimeout).

## Limpeza (untangle)
- Regras das prateleiras (o que o Liquid Cooler aceita, o que é vídeo) só em `src/main/library.js` (`accepts`,
  `scopeOf`, `isMp4`, `kindOf`); antes estavam repetidas em 7 lugares do principal, das telas e do papel de parede.
- Um `libraryPanel` para Papel de Parede e Watercooler (antes duas cópias de ~70 linhas); `emptyState` em `ui.js`.
- `src/common/files.js`: `samePath`, `readJson`, `writeJson` (antes copiados em biblioteca, Descobrir e RAM).
- Removidos: `pickFromLibrary` e o parâmetro `onlyImages`, painel Presets antigo, `sleep` sem uso, comentários
  obsoletos e textos de tradução sem uso.

## Verificação
- `npm run check`, testes automáticos no app (todas as abas, todos os efeitos e parâmetros, presets e restaurar
  padrão, favoritos, próximo/anterior, playlist e troca automática medida em 5,03 s, idiomas, biblioteca: importar,
  filtros, busca, usar, mover, renomear, excluir, vídeo recusado no cooler), sem erros no console.
- Hardware real: ASUS e Wooting encontrados e rodando, continuam rodando depois de uma nova busca.
- Não testado no hardware: RAM (a permissão dela vale só para o app instalado) e AMD (não há placa AMD aqui).

# Passagem 26.12.12

- **Iluminação → Layout:** o texto de ajuda diz que as fitas de LED podem ser moldadas (clicar na fita e moldar).
- **Ambiente da Tela → Som:** "Reagir ao som" numa faixa horizontal de largura inteira logo abaixo da tela;
  embaixo, "Ouvindo agora" à esquerda e "Calibração da emoção" à direita (empilham abaixo de 760 px).
- **Ambiente da Tela desligado** (Tela ou Som): as cenas Lo-Fi aparecem no lugar da prévia parada, com o aviso
  "Desligado" por cima. O tocador das cenas virou um só (`createLofiPlayer` em `js/lofi.js`), usado também pela Iluminação.
- **Janela encaixada em meia tela (Win+←/→ ou arrastando para a borda):** a largura mínima era 1100 px, maior que
  meia tela num monitor 1080p (960 px) — o Windows não conseguia encaixar e a grade da Iluminação esmagava a prévia
  para ~165 px com a biblioteca por cima. Agora o mínimo é 720×560; abaixo de 1280 px a biblioteca desce para baixo
  da prévia e abaixo de 1100 px a barra lateral vira só ícones. Conferido em 944 e 720 px: nada passa da largura.
- **Piscada ao colocar um papel de parede:** o app fechava o processo antigo (aparecia o fundo do Windows), abria o
  novo e mostrava a janela preta antes do primeiro quadro do vídeo. Agora a janela nova entra escondida logo abaixo do
  fundo do Windows (já tocando — a oclusão nativa está desligada no processo), sobe só quando a página avisa que o
  primeiro quadro foi pintado (`requestVideoFrameCallback` / `img.decode()`), e só então o processo anterior sai
  ("handoff": sem redesenhar o fundo do Windows). Medido: "pronto" ~0,35 s depois de abrir.
- **Piscada ao trocar de efeito:** `runner.load` zerava a imagem e as cores na hora — a prévia e os LEDs ficavam pretos
  até o efeito novo mandar o primeiro quadro. Agora o anterior fica até o novo chegar (1,5 s no máximo). A prévia do
  papel de parede/cooler também mantém a imagem anterior até a nova carregar.
- **Interface Branco:** fundo e ilhas em cinzas claros (antes quase branco puro) e fios de contorno bem mais visíveis
  (botões, campos, abas, cartões).
- **Ícone novo** (anjo entre nuvens): `build/icon-source.png` refeito a partir da imagem enviada (244 px, ampliada) e
  `npm run icon`.

# Passagem 26.12.13

## Nome "Hydraflow" (item 1)

- **appId `com.alado.app` com GUID fixo.** O electron-builder calcula o GUID do instalador a partir do appId
  (UUID v5 no namespace `50e065bc-3134-11e6-9bab-38c9862bdaf3`), e é por esse GUID (`Software\{GUID}` e a chave de
  desinstalação) que o instalador acha a versão já instalada. Trocar só o appId geraria um GUID novo: o 26.12.13
  instalaria um segundo Alado ao lado do 26.12.12. Por isso `build.nsis.guid` ficou fixo em
  `8c00c0d8-9215-5b21-afc9-245a29e4696a`, o GUID de `com.hydraflow.app`, o mesmo que a chave de desinstalação do
  26.12.12 instalado neste PC. O `npm run check` confere esse valor e que o `productName` continua `Alado` (é ele que
  decide `%APPDATA%\Alado`, que não muda).
- **setAppUserModelId:** o principal não chama. O AUMI dos atalhos vem do appId (o electron-builder grava no atalho).
  O item de inicialização usa o nome explícito `Alado`. Nada a acompanhar.
- **Papel de parede:** o processo do papel de parede agora abre com `--alado-wallpaper=`. O principal e o
  `wallpaperMain.js` ainda aceitam `--hydraflow-wallpaper=` nesta versão, com um comentário mandando remover na
  26.12.14. O processo do papel de parede também recebe a pasta de dados (`cfg.dataDir`): numa cópia de teste com
  `--profile` ele não escreve mais em `%APPDATA%\Alado\papel-de-parede`. Na instalação normal o caminho é o mesmo de antes.
- **Logs:** `alado.log` e `[alado]`. O arquivo temporário do auxiliar da RAM passa a se chamar `alado-task-<pid>.xml`.
- **Ficou com o nome antigo de propósito, sempre com um comentário "compatibilidade" do lado:**
  - `migrations.js`: pastas, chaves e marcas das instalações antigas. Ganhou um comentário no topo.
  - `setLoginItemSettings` com `electron.app.Hydraflow` e `Hydraflow`: limpa os itens de inicialização antigos.
  - `LEGACY_TASK = 'HydraflowMemoriaRGB'` (`smbus/protocol.js`): a tarefa agendada que dá à RAM a permissão de
    administrador. Renomear faria quem já instalou perder a permissão.
  - `hydraflow.verse` (`verses.js`): a ordem embaralhada dos versículos. É lida uma vez e copiada para `alado.verse`.
  - `@Hydraflow/` nos imports de efeitos e plugins, ao lado de `@SignalRGB/`, `@rgb/` e `@RGBStudio/`. O nome atual é
    `@Alado/`, e os outros prefixos continuam valendo.
  - `scripts/measure.ps1`: reconhece os dois parâmetros, para medir uma instalação antiga.
  - `docs/index.html`: o repositório no GitHub ainda se chama `hydraflow`, então os links continuam com esse nome.
  - Os documentos de histórico (este, `auditoria-etapa-0.10.md` e `relatorio-etapa-0.10.md`) não mudaram.
  - Plugins, efeitos de exemplo (`publisher`), `criar-efeitos.md`, `protocolo-tela-gamdias.md` e `cooler-test.js`
    foram renomeados.

## Folha de estilo sem camadas (item 2)

- **Antes e depois:** 1306 → 1221 linhas, 92,6 → 75,3 KB e 812 → 564 regras. Antes, 129 seletores apareciam mais de
  uma vez no mesmo contexto; agora são 0. As seções ficaram nesta ordem: Variáveis · Base · Barra lateral ·
  Componentes · Telas · Tema branco · Janela estreita · Movimento reduzido. O tema branco e a janela estreita (um
  `@media` só) ficam no fim, em blocos únicos.
- **Método:** a folha não foi reescrita à mão. Um script leu todas as regras e juntou as de cada seletor numa só,
  mantendo para cada propriedade o valor que vence hoje (especificidade, `!important` e ordem). As propriedades
  abreviadas foram abertas nas longhands do Chromium, para comparar `border` com `border-color` etc.
  - Uma regra só pode mudar de lugar se isso não inverter quem vence em nenhum elemento possível. "Possível" quer dizer
    combinações de classes que existem no código (literais `class:`, `classList.add/toggle` com o alvo conferido) ou na
    interface viva.
  - Os pares que o script não conseguia provar sozinho, mas que nunca caem no mesmo elemento, foram conferidos à mão.
    São 34, como `.btn svg` × `.pbtn svg` e `.lt-head h1` × `.page-head h1`.
  - Os comentários perderam o número da versão em que cada regra entrou: o histórico está aqui.
- **Removido:**
  - Regras sobrescritas por inteiro.
  - Classes que nenhum código usa: `lt-fx`, `lt-side`, `player-title`, `in-panel` e `lt-actions`. Também saíram das
    listas `:is()`.
  - `color` de `.modal-x`: o botão sempre tem `.btn`, que vencia.
- **Botão de ícone: 36×36, não 36×32.** O `.btn.icon` tinha `height: 32px` de uma camada antiga e `width: var(--h-md)`
  de outra. Mas o `.btn` já tem `min-height` de 36 px, então ele aparecia com 36×36 de qualquer jeito (medido: o
  `.modal-x` tem 36×36 e o `.btn.sm.icon` tem 30×30). A altura de 32 px saiu porque não fazia efeito nenhum e só
  confundia. Fica valendo 36×36, um círculo na altura dos outros controles: nada muda na tela.
- **Regra nova `.pbtn.on:hover`** (cor de destaque e fundo `#ffffff12`): é exatamente o que já aparecia, só que
  antes saía da ordem entre `.pbtn:hover` e `.pbtn.on`, e essa ordem não existe mais.
- **Conferência:** capturas de todas as abas nos temas preto e branco, em 1440×900, 944×1000 e 720×760, mais modal e
  menu de contexto (72 capturas). Cada estado foi fotografado com a folha antiga e com a nova na mesma janela, trocando
  só a folha. Também foi comparado o estilo computado de cada elemento.
  - Resultado: o estilo computado é igual em todos os elementos. A exceção é a linha nova de memória do papel de
    parede (`.wp-mem`), que não existe na folha antiga.
  - Sobraram uns poucos pixels soltos nos cantos arredondados (antisserrilhado). Eles aparecem igual numa comparação
    da folha nova com ela mesma, então são da rasterização e não do CSS.
  - Ficaram de fora da comparação os conteúdos vivos: prévias em canvas e vídeo, cenas Lo-Fi, avisos e os números de
    memória, que mudam a cada 5 s.
  - Diferenças intencionais entre as capturas de antes e de depois: as linhas novas em Ajustes ("Mostrar versículo na
    barra lateral" e "Memória do Alado") e a linha de memória na aba Papel de parede.

## Versículo (item 3)

- Ajustes → "Mostrar versículo na barra lateral", ligado por padrão (`ui.showVerse`), em pt-BR, en e es.
- Desligado: `#verse` fica oculto e o `mountVerse` não desenha nem agenda nada. Religar mostra o próximo versículo na
  hora, sem reiniciar.
- A ordem embaralhada (`alado.verse`) não é apagada. No teste, desligar e religar avançou a posição de 5 para 6, com a
  mesma ordem.

## Memória do papel de parede (item 4)

- **Por que não `getAppMetrics`:** o papel de parede é outra instância do Electron, aberta com `spawn`. O
  `app.getAppMetrics()` só lista os processos do próprio app, então ele não aparece.
- **Como é medido:** o principal pega a árvore de processos do papel de parede (`CreateToolhelp32Snapshot`) e soma o
  conjunto de trabalho privado de cada um (`K32GetProcessMemoryInfo` com `PROCESS_MEMORY_COUNTERS_EX2`). É o número
  da coluna "Memória" do Gerenciador de Tarefas e o mesmo contador que o `measure.ps1` lê, só que direto da API, via
  `koffi`, sem abrir PowerShell.
  - Um filho só conta se tiver sido criado depois do pai. O Windows guarda o PID do pai mesmo depois que ele fecha, e
    os PIDs voltam a ser usados.
  - No teste, um `msedge.exe` antigo "tinha como pai" um processo do papel de parede e a soma passava de 1,3 GB. Com
    esse filtro, deu 206,8 MB, igual ao contador do Windows.
- **Quando mede:** a cada 5 s, só com a aba Papel de parede aberta (`wallpaper:watchMemory`). Para quando a aba fecha
  ou a página recarrega.
- **Na tela:** "Usando ~N MB de memória", seguido do estado da cópia na resolução do monitor (do `videoFit`: em uso,
  pronta, preparando, na fila, falhou ou não precisa).
  - A partir de 300 MB aparece uma dica. Ela fala da cópia que está sendo preparada, de um vídeo menor, de "Pausar em
    jogos e tela cheia" ou, se tudo isso já estiver no mais leve, de usar uma imagem parada.
- **Ajustes → "Memória do Alado":** janela, motor, papel de parede, resto e total, atualizado a cada 5 s enquanto
  Ajustes está aberto.
- **Conferido:**
  - Leituras simultâneas do app e do contador do Windows: 198,3/198,2, 198,2/198,3 e 214,5/214,9 MB.
  - Resumo de Ajustes: 269 MB, contra 276 MB do contador no mesmo momento.
  - Com a aba fechada, nenhuma medição em 12 s. Ao reabrir, a medição volta.

# Passagem 26.12.14

Pedido em duas fases: investigar (docs/investigacao-26.12.14.md) e implementar só o aprovado. Aprovados: perfis por
programa (item 2) e atalhos/controles rápidos (item 5, desligados por padrão, em Ajustes). Recusados: assinatura do
instalador (item 4) e mudanças em aparelhos (item 1, fica como está). Item 3 (conflitos): só conferir, sem código.
Pedidos extras: aba "Ambientação" e "Excluir do app" em Iluminação, Papel de Parede e Watercooler.

## Ambientação

- A aba "Ambiente da Tela" passa a se chamar "Ambientação" (en "Ambience", es "Ambientación") e fica logo acima de
  Dispositivos. Textos que falam dela foram para o feminino ("ligada", "a Ambientação").
- O arquivo do efeito continua `effects/Basicos/Ambiente da Tela.html`: o nome do arquivo é o id do efeito, e trocar
  quebraria playlists, presets e configurações já gravadas.

## Excluir do app

- **Iluminação (Descobrir):** ⋯ do card de um efeito não instalado → "Excluir do app". A chave vai para
  `explore-removidos.json` (pasta de dados) e o card some; no app instalado o arquivo do pacote e a imagem também são
  apagados. ⋯ da barra do Descobrir → "Restaurar excluídos (n)".
- **Papel de Parede e Watercooler ("Para instalar"):** mesmo ⋯ (Instalar / Excluir do app) e "Restaurar excluídos" no
  ⋯ da biblioteca. A lista fica em `starterRemoved` no config.json; cada prateleira conta e restaura só os seus.
- **No desenvolvimento nada é apagado** (`app.isPackaged` falso): a pasta do pacote é o próprio repositório. Só esconde.
- **Restaurar no app instalado:** desfaz a exclusão, mas o arquivo já apagado só volta na próxima atualização (o
  instalador repõe os arquivos). Os textos dizem isso; a exclusão sobrevive a atualizações porque a chave fica gravada.

## Perfis por programa

- Painel "Perfis por programa" na Iluminação (modo Efeitos), ao lado dos ajustes do efeito. "Adicionar" lista as
  janelas abertas (nome, título e ícone do Windows) ou "Procurar .exe". Cada perfil: efeito, preset opcional e regra
  "Enquanto estiver aberto" ou "Enquanto estiver em foco".
- **Quem decide:** `src/main/appProfiles.js` (principal). Pilha: vale o último perfil que entrou; o da janela da frente
  entra por último. **Quem troca o efeito:** `src/renderer/js/appProfiles.js` (janela), onde o efeito roda.
- **Volta exata:** ao entrar o primeiro perfil, a janela grava `profiles.saved` = efeito, troca automática e os ajustes
  do efeito do perfil antes de mexer. A troca automática pausa enquanto houver perfil. Quando o último sai, tudo volta.
  App fechado no meio de um perfil restaura na próxima abertura.
- **Leve:**
  - sem perfil cadastrado nada é carregado (nem o módulo de eventos);
  - troca de janela da frente: `SetWinEventHook` (evento), com 120 ms de espera para juntar trocas rápidas;
  - exe da janela: `QueryFullProcessImageNameW` (~20 µs); "aberto": uma foto da lista de processos (~5 ms) só ao
    mudar a lista de perfis ou a janela da frente;
  - fim do processo: `WaitForMultipleObjects` numa thread do libuv (`.async`) + evento de acordar. Sem polling.
- **Medido** (cópia isolada, `--no-hardware`, mesma máquina): 15 s com perfis ativos = 2 avaliações. CPU do principal
  alternando sem/com perfis, 20 s cada: 3,42 / 0,00 / 0,00 / 0,39 % (ruído, sem diferença). Memória 107–113 MB nos dois.

### BOOL do Windows ≠ `bool` do koffi (bug encontrado e corrigido)

- O primeiro teste dentro do Electron deu 122% de um núcleo no principal: a espera voltava na hora, sem parar.
- Causa: parâmetros `BOOL` do Win32 têm 4 bytes; declarados como `bool` (1 byte) no koffi, os 3 bytes de cima do
  registrador ficam com o que havia lá. No Node puro eles estavam zerados (o teste da fase 1 passou); no principal do
  Electron, não. `CreateEventW(…, FALSE, FALSE, …)` virava "manual e já sinalizado".
- Correção: `int` em todo parâmetro BOOL de `src/common/winEvents.js` e no `OpenProcess` de `src/common/winsys.js`.
  Conferido no principal do Electron: a espera bloqueia, acorda com `SetEvent` (índice 0) e com o fim do processo
  (índice 1, 6 ms depois). Retornos `bool` não têm o problema.
- **Risco anotado, não mexido** (aparelhos ficam como estão): `src/smbus/pawnio.js` cria o mutex compartilhado do SMBus
  com `CreateMutexW(null, false, …)` declarado como `bool`. Se o lixo do registrador virar TRUE, o Alado nasce dono do
  mutex que outros programas de RGB usam. Trocar o tipo para `int` é uma linha; fica para quando aparelhos forem
  liberados.

## Controles rápidos e atalhos

- **Bandeja:** Abrir · Anterior · Próximo · Pausar/Continuar · Brilho (25/50/75/100) · Desligar tudo/Religar · Sair. O
  menu só é refeito quando o estado muda.
- **"Desligar tudo":** brilho geral 0 só na memória (o config.json guarda o brilho de verdade) e efeito pausado. A marca
  `lightsOff` fica gravada: reiniciar com tudo apagado continua apagado. "Religar", "brilho +/−" ou mexer no brilho na
  tela religam com o brilho e o estado de pausa de antes. Próximo/anterior/pausar com tudo apagado não fazem nada.
- **Atalhos (Ajustes → Atalhos de teclado):** desligados por padrão; ligados, Ctrl+Alt+→/←/↑/↓/End (editáveis:
  clique e aperte a combinação; Esc cancela, Backspace apaga). `globalShortcut` = `RegisterHotKey` do Windows, sem
  polling. Cada combinação mostra "ativo", "em uso por outro programa", "combinação inválida" ou "repetida". Durante a
  gravação de uma combinação os atalhos são soltos. Desligados, nenhuma tecla fica registrada (conferido com
  `isRegistered`).

## Compatibilidade removida

- `--hydraflow-wallpaper=` (nome até a 26.12.12) não é mais aceito em `main.js` nem em `wallpaperMain.js`, como
  combinado na 26.12.13. O `measure.ps1` continua reconhecendo os dois nomes para medir instalações antigas.

## Item 3: ligar um dispositivo sobrescreve outros programas? (conferido no código, sem mudança)

- **USB/HID (placa-mãe ASUS, Wooting…):** no Windows o HID é compartilhado; o Alado não bloqueia ninguém. Ligado, ele
  põe a controladora no modo direto ao iniciar e reenvia as cores sem parar (motor: quadro parado reenviado a cada
  ~1 s; ASUS: envio completo a cada 2 s; Wooting: quadro inteiro a cada render). Na prática ele retoma o controle em até
  1–2 s, mas se outro programa também estiver escrevendo os dois brigam (pisca/alterna). Não é exclusivo.
- **Memórias (SMBus):** acesso pelo mutex global compartilhado; as escritas se intercalam, mesma "briga".
- **Tela do watercooler (porta COM):** exclusiva. Quem abrir primeiro fica; se outro programa estiver com ela, o
  Alado mostra "porta em uso" e não toma.
- Conclusão: "ligar = o Alado assume" vale para HID e memórias enquanto nenhum outro programa insistir; não há
  bloqueio. A exceção é a tela do watercooler. Não testado com dois programas disputando o mesmo aparelho de verdade.

## Medições (measure.ps1, cópia isolada, `--no-hardware`, 30 s, janela aberta na Iluminação)

| Versão | CPU (% de um núcleo) | Processos | Memória privada |
|---|---|---|---|
| 26.12.13 | 10,30 | 6 | 194 MB |
| 26.12.14 sem perfis | 10,09 | 6 | 161 MB |
| 26.12.14 com 2 perfis ativos | 12,45 (principal 2,07) | 6 | 188 MB |

- Os ~10% dos dois são a prévia animada do card "Em destaque" do Descobrir com a janela aberta (já existia). A cópia
  da 26.12.13 usada na primeira medição estava sem `efeitos-extras/index.json` (Descobrir vazio, 3%); refeita com o
  arquivo.
- A linha "com perfis" variou de 1 a 4% no principal entre rodadas; a comparação alternada acima (mesma cópia, 20 s
  cada) não mostrou diferença.

# Etapa de polimento para distribuição (26.12.15)

Antes da etapa: Intensidade (brilho geral) vai até **125%** no Ajustes do efeito, no Brilho do modo Layout, no menu da
bandeja (opção 125%) e nos atalhos (`layoutModel.MAX_BRIGHTNESS`). Acima de 100% o amostrador multiplica as cores e
corta em 255: clareia tons médios e escuros; cor já no máximo não passa disso. "Restaurar padrão" saiu do pop-up de
Preset e fica à esquerda, abaixo do último ajuste (`.fx-reset`).

Inventário de funções (lista de conferência de todas as fases): `docs/polimento/inventario.md`.

## Fase 1 — limpeza do código, com juiz independente

A skill `untangle` não estava disponível: o mesmo método foi feito à mão (análise estática de exports, IPC, preload,
classes CSS e textos de tradução sem uso; procura de trechos repetidos; leitura do `main.js`).

**Rede de segurança, antes de mexer:**
- `npm test` (novo, `node --test test/`, também chamado pelo `npm run check`): 27 testes de comportamento das funções
  puras — `layoutModel` (geometria, forma livre, organizar, layouts, brilho), regra do ajuste de imagem, biblioteca
  (prateleiras, duplicados, usados primeiro, renomear, remover), `videoFit` (`targetSize`, `pick`, arrumação),
  protocolo do motor e do auxiliar da RAM, peças dos provedores, conversão de plugins, store e mídia "Para instalar".
- 142 capturas de referência: 13 estados (Iluminação Efeitos/Preset/menu/Layout, Papel de Parede, Watercooler,
  Ambientação Tela/Som, Dispositivos e as 4 abas do detalhe, Ajustes com Avançado aberto) × temas Preto e Branco ×
  1440×900, 944×1000 e 720×760, mais o fim das páginas que rolam. Conteúdo vivo mascarado (canvas, vídeo, cenas Lo-Fi,
  miniaturas geradas, versículo, números de memória), foco e mouse neutros, perfil de teste "dourado" com as miniaturas
  já geradas. Duas rodadas sem mudança nenhuma: 0 diferenças, então a comparação pixel a pixel é confiável.

**Lotes** (cada um: testes, 142 capturas comparadas com a referência, console sem erros, revisão por um subagente sem
o contexto de quem limpou):

| Lote | O quê | Capturas | Juiz |
|---|---|---|---|
| 1 | Código morto: IPC `explore:deleteLocal` + preload (a janela usa `removeFromApp`), export `activeProfile`, chave padrão `librarySeeded`, 6 textos sem uso nos 3 idiomas (`cooler.chosenImage/noImage`, `effects.subDiscover/moreInDiscover/moreTitle/tab.all`), exports internos, comentário obsoleto | 0 diferenças | aprovado |
| 2 | Regra do ajuste de imagem (esticar/girar/mover) num módulo só, `src/common/transform.mjs`: antes uma cópia no principal, outra na janela ("mudou lá, muda aqui") e a formatação no papel de parede. O principal carrega com `require()` (Node 24 do Electron 45); `wallpaper.js` virou módulo | 0 diferenças | aprovado (comparou antiga × nova em 200 mil entradas) |
| 3 | Mídia "Para instalar" fora do `main.js` (`src/main/starterMedia.js`), com o mesmo `contentId` (SHA-256) da biblioteca em vez de um segundo cálculo; `trimMemory` usa `winsys.trimWorkingSet` | 0 diferenças | aprovado |
| 4 | Processo do papel de parede fora do `main.js` (`src/main/wallpaperHost.js`): iniciar, troca sem piscar, ajuste ao vivo, cópia na resolução do monitor, memória | 0 diferenças | aprovado (diff mecânico: só os nomes injetados mudaram) |
| 5 | Controle de Intensidade escrito uma vez (`intensityParam`) | 0 diferenças | aprovado (conferiu o limite 125 em todos os caminhos) |

**Bug latente corrigido junto (lote 3):** o `trimMemory` declarava o `BOOL` do `OpenProcess` como `bool` no koffi — o
mesmo erro da 26.12.14 (lixo nos bytes de cima do registrador no principal do Electron). Agora passa pelo `winsys`,
que declara `int`. Medido: a memória das cópias de teste caiu de 555 para 318 MB depois de esconder a janela.

**Testado no app além das capturas:** fluxo "Para instalar" (instalar com o nome bonito, excluir do app, restaurar);
ajuste fora dos limites pelo IPC do papel de parede e do cooler (limitado igual a antes); papel de parede de verdade
(ligar, ajuste ao vivo, trocar o encaixe sem parar, memória 239–250 MB, desligar sem sobrar processo nem `.run`);
página do papel de parede como módulo aplicando o ajuste; Intensidade 120% gravada e igual nos dois painéis.

**`main.js`:** 1019 → 801 linhas. **Diferença total em `src/`:** +360 / −354 linhas (contando os 3 módulos novos).

**CSS em camadas (pendência antiga):** já resolvida na 26.12.13 e conferida de novo: nenhum seletor repetido no mesmo
contexto, nenhum bloco por versão; as únicas classes "sem uso" (`te-l/r/t`) são montadas no código (`te-${side}`).

**Não mexido, de propósito:** migrações, limpeza dos itens de inicialização com nomes antigos, apelidos `@SignalRGB/`
etc., `HydraflowMemoriaRGB`, protocolos de hardware, `src/smbus/pawnio.js` (`CreateMutexW` com `bool`, já anotado
na 26.12.14 como risco de aparelho). Repetições pequenas entre processos diferentes (o `set` com caminho do store no
principal e na janela; o percurso de pastas de plugins e de efeitos) ficaram: juntar exigiria um módulo comum entre
CommonJS e ES por poucas linhas.

# Limpeza e desempenho da 2.16.0

Cada lote passou por um juiz independente; o que ele apontou foi corrigido no lote seguinte.

- **Quadros por canal direto** (`MessageChannelMain`, `main.js` → `linkDirect`): janela → motor e captura → janela não
  passam mais pelo processo principal. O principal só entrega o canal de novo quando um dos lados reinicia.
- **USB por evento** (`WM_DEVICECHANGE`) em vez de listar os aparelhos a cada poucos segundos.
- **Ambientação com a tela parada:** não chega quadro novo, então a própria fonte termina a transição (`settling`) e manda
  a cor final exata. Sem isso o LED parava no meio do caminho.
- **Coberto por tela cheia** (`watchCover`): vale o mesmo que escondido, mas só se a janela da frente cobrir todos os
  monitores que o Alado toca. O aviso de "tela cheia" do Windows não serve aqui: pode ser de outro monitor.
- **Prévia de vídeo** (`transformEditor.js` → `firstFrame`): fica só o primeiro quadro num canvas. O `<video>` parado de um
  4K segurava ~350 MB.
- **"Para instalar" por hardlink** (`library.js` → `bringIn`): a mídia que vem com o app não ocupa o disco duas vezes. Em
  outro disco, copia.
- **Auxiliar da RAM** sai 15 s depois que o Alado fecha (eram 90 s): elevado, ele prendia o `Alado.exe` na troca de versão.
- **Desinstalar** (`Alado.exe --uninstall`) tira o item de inicialização e a tarefa da RAM. Não roda na troca de versão. O
  driver PawnIO e os dados da pessoa ficam.
- **Não mexido:** `dxcompiler.dll` (25 MB) continua no pacote, porque um efeito que use WebGPU precisaria dela.

# Correções da 2.16.1

- **"O teclado não conecta":** ele estava conectado e recebendo preto. No Chama Neon o fogo morria na metade da tela, e a
  organização automática põe o teclado e as memórias em cima. Medido com o layout real: teclado 0 de 255 com o efeito
  ligado. As labaredas agora vão até o topo, e o Caleidoscópio chega às laterais (as colunas das pontas ficavam em 0).
  Efeito novo: confira que nenhuma região do canvas fica sempre apagada.
- **Efeito do pacote corrigido chega à cópia instalada** (`explore.js` → `refreshExtras`): só se ela for idêntica a uma
  versão já publicada (`replaces` no índice, SHA-1). Ao corrigir um efeito do pacote: subir `version` e pôr em
  `replaces` o SHA-1 do arquivo antigo (com fim de linha \n).
- **HID** (`providers/plugin.js`): ligar/desligar e recarregar abrem uma conexão nova (a antiga morre quando o aparelho é
  tirado e recolocado na mesma porta); quando a escrita volta depois de falhar, o plugin inicializa de novo, sem
  Shutdown; dispositivo em erro é tentado de novo sozinho até 6 vezes, cada vez mais espaçado.
- **Ambientação → Som:** saiu a linha do tom, BPM e momento da música. O motor continua usando o tom na emoção.

# Memórias ENE e placas AMD na 2.17.0

Origem: o primeiro PC de fora (ASUS TUF B550M-Plus, RX 7600 8 GB, 2×8 GB Asgard DDR4 3200) — o OpenRGB controlava
tudo e o Alado não: memória sem cor nenhuma, placa de vídeo mudou no começo e depois parou.

- **Memórias ENE ("compatíveis com Aura Sync")** — `src/common/ene.js` (protocolo) e `src/smbus/eneDram.js` (pentes).
  O motor de RAM só conhecia o protocolo da Corsair; Asgard, ASUS, G.Skill, TeamGroup, Geil e outras usam o chip ENE.
  Mesmo caminho do OpenRGB: todos os pentes nascem em 0x77; cada um recebe um endereço livre (0x70–0x77, 0x4F, 0x66,
  0x67, 0x39–0x3D) pelo slot, depois assinatura (0xA0..0xAF = 0..15), versão do firmware (0x1000) e tabela de
  configuração (0x1C00) dizem quantos LEDs e onde ficam as cores. Modo direto (0x8020 + aplicar 0x80A0), nada gravado
  na flash. Travas a mais que o OpenRGB: só troca endereço se o que responde em 0x77 for ENE; em 0x4F (onde fica o
  Aura de placas-mãe ASUS antigas) só aceita chip com canal de memória. O SMBus ganhou os protocolos BYTE e WORD_DATA.
  Cores vão em blocos de 3 bytes e só os blocos que mudaram.
- **Gigabyte RGB Fusion2 (RX 7600 GAMING OC e as outras 24 Radeon Gigabyte)**: o chip só aplica a cor que vem depois
  do pacote de modo (0x88). O Alado mandava o modo só no primeiro quadro; o OpenRGB manda modo + cor em toda
  atualização. Agora igual ao OpenRGB (por zona que mudou).
- **Controlador AMD mais resistente** (`amdControllers.js`): falha de escrita refaz o init e reenvia a cor mais nova;
  reenvio completo a cada 3 s mesmo com a cor parada (chip que reiniciou volta sozinho); 10 falhas seguidas = contexto
  novo da ADL e nova busca (no máximo a cada 30 s).
- **ADL na inicialização com o Windows** (`amdAdl.js`): falha ao abrir a ADL não fica mais gravada até fechar o app;
  o provedor tenta de novo em 5, 10, 20, 40, 60 e 120 s se o driver da AMD existe mas não abriu, ou se a placa é
  conhecida e o chip ainda não respondeu. `reset()` só abandona o contexto antigo: `ADL2_Main_Control_Destroy`
  derrubou o processo nos testes.
- **Mais placas na lista** (`amdCards.json`, 100 → 128): 26 Radeon ASUS TUF/ROG STRIX com ENE (RX 6000/7000/9000,
  família `ene`, LEDs lidos do chip), Gigabyte RX 6800 GAMING OC e PowerColor Red Devil RX 7800 XT.
- Sem o hardware aqui: validado com um chip ENE simulado (`test/ene.test.js`). Para conferir num PC de usuário:
  `%APPDATA%\Alado\logs\memoria.log` mostra "slot N → 0x7?" e "Memória encontrada em 0x7?: ENE …"; o
  `alado.log` mostra "[engine] GPU AMD: <placa> (<família>, I2C 0x.., N LED(s))" e as novas buscas da AMD.
