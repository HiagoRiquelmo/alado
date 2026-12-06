# Inventário de funções — Alado 26.12.15 (etapa de polimento)

Lista de conferência de todas as fases. Feita a partir do código da 26.12.14 (telas, IPC, store, textos dos três
idiomas, plugins), mais as duas mudanças pedidas antes da etapa (Intensidade até 125% e "Restaurar padrão" no painel).
Cada item tem um código (`IL-03`) que o plano de testes da fase 5 reaproveita.

## Janela e navegação (NAV)
- NAV-01 Barra lateral: Iluminação, Papel de Parede, Watercooler, Ambientação, Dispositivos; Ajustes no rodapé.
- NAV-02 "Pular para o conteúdo"; foco vai para o conteúdo quando a troca vem do teclado.
- NAV-03 Última aba aberta volta ao reabrir (`ui.view`); "effects" antigo abre Iluminação → Efeitos.
- NAV-04 Versículo na barra lateral (troca, ordem embaralhada `alado.verse`, liga/desliga em Ajustes).
- NAV-05 Marca d'água "ALADO" numa faixa própria sob a página.
- NAV-06 Janela estreita: abaixo de 1280 px a biblioteca desce; abaixo de 1100 px a barra vira só ícones; mínimo 720×560.
- NAV-07 Dicas ao passar o mouse (`initTooltips`) em todo elemento com `title`.
- NAV-08 Janela escondida na bandeja desmonta a tela atual (só efeito + envio aos dispositivos continuam); volta ao mostrar.
- NAV-09 Temas Preto/Branco, "Seguir o Windows" (troca ao vivo com o tema do sistema), troca sem transição.

## Iluminação — modo Efeitos (IL)
- IL-01 Seletor deslizante Efeitos/Layout (`ui.lightingTab`).
- IL-02 Prévia ao vivo do efeito (canvas 320×200); "Pausado — clique para continuar".
- IL-03 Ambientação ativa: cena Lo-Fi no lugar da prévia (troca de cena, cena guardada em `ui.lofiScene`).
- IL-04 Cartão "Tocando agora": nome, descrição, por {autor}, favoritar, ⋯ (adicionar à playlist, mostrar/ocultar console), Gravar.
- IL-05 Player: ordem aleatória, anterior, pausar/continuar, próximo; texto "próxima troca em…".
- IL-06 Troca automática: a cada N segundos/minutos/horas, fila (todos ou playlist), iniciar/parar, contagem regressiva.
- IL-07 Console do efeito (mostrar, limpar).
- IL-08 Painel "Ajustes do efeito": Intensidade **0–125%** (brilho geral), Velocidade (10–300%, quando o efeito não tem a sua), parâmetros do efeito (cor, número, lista, booleano, texto), **Restaurar padrão** à esquerda abaixo do último ajuste.
- IL-09 Preset (pop-up): salvar ajustes atuais com nome (confirma substituir), aplicar, excluir (confirma).
- IL-10 Gravar no dispositivo (pop-up hwsave): escolher dispositivos, modo (cores fixas, parecido com o efeito, cor média respirando, arco-íris), aviso de substituição, resultado por dispositivo.
- IL-11 Perfis por programa: adicionar (janelas abertas com ícone ou procurar .exe), editar efeito/preset/regra (aberto/em foco), remover, "ativo agora", "efeito não instalado"; troca e volta exata (`profiles.saved`), pausa a troca automática.
- IL-12 Ambientação ativa no modo Efeitos: só o atalho "Abrir Ambientação" + Gravar.

## Iluminação — biblioteca de efeitos (coluna direita) (LIB)
- LIB-01 Abas Descobrir | Favoritos | Playlists, ⋯ da barra (importar efeito .html, abrir pasta, fontes, atualizar, restaurar excluídos).
- LIB-02 Descobrir: instalados primeiro (clique aplica), depois o catálogo; busca, categoria, "Baixar todos (n)"/"Baixar estes", "Atualizar todos".
- LIB-03 Card: prévia animada (destaque) / miniatura, instalar, instalar e aplicar, pré-visualizar, atualizar, tocando.
- LIB-04 ⋯ do card: favoritar, adicionar à playlist, desinstalar (volta ao Descobrir), excluir do app (não instalados), restaurar excluídos.
- LIB-05 Fontes de efeitos: adicionar link https (index.json), remover, offline/erro.
- LIB-06 Favoritos (estrela).
- LIB-07 Playlists: criar, renomear, excluir, tocar/parar, adicionar efeitos (só instalados), mover para cima/baixo, remover, "efeito não está mais na biblioteca".
- LIB-08 Importar efeito .html (diálogo) → aparece no Descobrir; já importado avisa.
- LIB-09 Miniaturas geradas e guardadas (`effects:saveThumb`), fila sem repetição.

## Iluminação — modo Layout (LY)
- LY-01 Editor sobre a prévia: arrastar, seleção por retângulo, Ctrl+clique, setas (Shift=10), Alt encaixa 5 px, Q/E gira ±15°, Shift giro livre, Ctrl+Z/Y, Ctrl+C/V (escala, rotação, inversão), Ctrl+A, Esc, botão direito (menu).
- LY-02 Menu do item: inverter X/Y, frente/trás, ocultar os demais, copiar/colar, centralizar, resetar posição, alinhar H/V, abrir dispositivo, escala.
- LY-03 Layouts: trocar (confirma descartar não salvo), salvar, salvar como, novo vazio, descartar, organizar automaticamente, atalhos, excluir; "Padrão" traduzido.
- LY-04 Brilho (Intensidade 0–125%) e Brilho do layout; Mostrar LEDs, Mostrar grade.
- LY-05 Itens (n): grupos por dispositivo recolhíveis (`ui.layoutCollapsed`), mostrar/ocultar item, mostrar/ocultar todos, brilho por dispositivo/seleção.
- LY-06 Fitas moldáveis (clicar e moldar).

## Papel de Parede (WP)
- WP-01 Ligar/desligar papel de parede animado (atrás dos ícones, Progman/WorkerW).
- WP-02 Biblioteca de mídia (escopo papel de parede): filtros Animadas/Imagens, busca, adicionar (diálogo e arrastar), usados recentemente primeiro, selo "Na área de trabalho".
- WP-03 ⋯ do arquivo: usar como papel de parede, mover para o Watercooler, renomear, excluir (aviso "em uso").
- WP-04 "Para instalar" (mídia que vem com o app): instalar, excluir do app, restaurar excluídos.
- WP-05 Prévia com editor de ajuste: esticar largura/altura, girar (botão e alça), mover, roda aumenta, centralizar, restaurar; aplica ao vivo (`papel-de-parede-ajuste.json`).
- WP-06 Ajuste à tela: preencher / esticar / inteira; pausar em jogos e tela cheia; pausar atrás de janelas maximizadas.
- WP-07 Linha de memória (a cada 5 s com a aba aberta) + estado da cópia na resolução do monitor (`videoFit`) + dica acima de 300 MB.
- WP-08 Troca sem piscar (handoff), espaço ocupado pela biblioteca, abrir pasta.

## Watercooler (CL)
- CL-01 Biblioteca (escopo cooler, aceita imagens e GIF, vídeo recusado), "Para instalar", ⋯ (mostrar no cooler, mover para Papel de Parede, renomear, excluir).
- CL-02 Prévia redonda com editor (esticar, girar, mover), girar 90°, preencher/mostrar inteira.
- CL-03 Mostrar no cooler (liga/desliga), brilho da tela.
- CL-04 Conexão: estados (procurando, conectado, desligado, ocupado, desconectou, sem resposta, protocolo, incompatível, erro USB, não encontrado), verificar de novo, modelo, firmware, resolução.
- CL-05 Envio contínuo de quadros (GIF animado) pela porta COM ou HID; tamanho conforme o modelo.

## Ambientação (SC)
- SC-01 Ligado (liga o efeito Ambientação e guarda o anterior em `screenPrevEffect`; desligar volta a ele).
- SC-02 Tela/Som (parâmetro `react`).
- SC-03 Tela: captura nativa DXGI (com alternativa `desktopCapturer` se falhar), detalhe (uma cor/baixo/médio/alto), saturação, brilho, suavização.
- SC-04 Som: som do PC, mixer de faixas ("Ouvindo agora"), brilho, intensidade do pulso, emoção musical (tom maior/menor, cores agora), calibração Triste↔Alegre e Calmo↔Raiva.
- SC-05 Desligada: cenas Lo-Fi com aviso "Desligado".

## Dispositivos (DV)
- DV-01 Grade por grupos (internos, periféricos, virtuais), selo de status só fora do normal, procurar dispositivos, aviso de conflito com outro software de RGB (SignalRGB, iCUE, LightingService, Armoury Crate, OpenRGB), plugins que falharam, HID indisponível.
- DV-02 Detalhe: ativar/desativar, renomear (apelido), piscar para identificar, abrir no Layout.
- DV-03 Aba Iluminação: brilho do dispositivo, parâmetros do plugin (traduzidos por plugin), ajuste de cor R/G/B e limiar mínimo, copiar/colar/restaurar ajuste.
- DV-04 Aba Componentes: por canal, adicionar componente (anel, anel duplo, fita, fita personalizada com N LEDs), piscar canal, fitas padrão de exemplo, limite do canal.
- DV-05 Aba Pintura de LEDs (pintar LED a LED).
- DV-06 Aba Diagnóstico (VID/PID, logs do plugin, console, recarregar plugin).
- DV-07 RAM: ativar (baixa driver PawnIO e módulo SMBus oficial, instala com UAC, cria tarefa agendada `HydraflowMemoriaRGB`), estados, procurar de novo, reiniciar.
- DV-08 WLED: adicionar por IP (confere `leds.count`), já existe, remover.
- DV-09 Placas de vídeo: NVIDIA (NVAPI, zonas), AMD (ADL, 100 modelos de 7 famílias), mensagens sem RGB/silenciosa.

## Ajustes (modal) (ST)
- ST-01 Cor da interface (Branco/Preto), Seguir o Windows, Idioma (pt-BR/en/es, troca na hora), Mostrar versículo.
- ST-02 Iniciar com o Windows (minimizado na bandeja), Fechar mantém na bandeja.
- ST-03 Memória do Alado (janela, motor, papel de parede, total; a cada 5 s com Ajustes aberto).
- ST-04 Atalhos de teclado: atalhos globais (desligados por padrão), editar combinação, estados (ativo, em uso, inválida, repetida), restaurar padrões.
- ST-05 Avançado: aceleração por GPU (reiniciar), pasta do usuário, pastas extras de plugins/componentes/efeitos, dispositivos virtuais.

## Bandeja e controles rápidos (TR)
- TR-01 Abrir, anterior, próximo, pausar/continuar, Brilho (25/50/75/100/**125**), Desligar tudo/Religar, Sair.
- TR-02 "Desligar tudo" = brilho 0 só na memória + pausa; persiste entre reinícios (`lightsOff`).
- TR-03 Atalhos globais Ctrl+Alt+→/←/↑/↓/End (brilho ±10, limitado a 5–125).

## Sistema (SY)
- SY-01 Uma instância só; abrir de novo mostra a janela.
- SY-02 Inicialização com o Windows (e limpeza dos itens antigos Hydraflow).
- SY-03 Suspender/retomar: motor recebe `resume`, auxiliar da RAM reinicia.
- SY-04 Migrações: RGB Studio → Hydraflow → Alado (cópia única, marca `.migrado-do-hydraflow`), migrações 0.7–0.9, ids WLED.
- SY-05 Config com gravação atrasada (400 ms) e atômica; arquivo ilegível vira `.corrompido`.
- SY-06 Cópia de teste isolada `--profile`, `--no-hardware`, porta de depuração.
- SY-07 Log `alado.log`.
- SY-08 Instalador NSIS (GUID fixo 8c00c0d8-…, atualiza por cima) e executável portátil.

## Motor de dispositivos (EN)
- EN-01 Processo separado, provedores `plugin` (HID), `ram`, `wled`, `gpu`; protocolo declarado (`src/engine/protocol.js`), comandos da janela filtrados.
- EN-02 Só reenvia o que mudou (+ reenvio periódico ~0,9–1 s), limites por aparelho (RAM 33 ms).
- EN-03 Thread de escrita HID (`hidWorker.js`).
- EN-04 Nova busca 10/30/60 s após o boot e ao desbloquear, sem `Shutdown` dos plugins.
- EN-05 API de plugins compatível (`@SignalRGB/`, `@rgb/`, `@RGBStudio/`, `@Hydraflow/`, `@Alado/`).

## Aparelhos aceitos (HW)
- HW-01 ASUS Aura USB (0B05: 1867, 1872, 18A3, 18A5, 18F3, 1939, 19AF, 1AA6) — **disponível aqui**.
- HW-02 Teclados Wooting (31E3, 12 bases × 3) — **disponível aqui**.
- HW-03 Memórias Corsair Vengeance RGB DDR4/DDR5 pelo SMBus (PawnIO) — **disponível aqui (DDR5)**.
- HW-04 Telas Gamdias: AURA GL360 (1B80:B547, **disponível aqui**), CHIONE (B53D), BOREAS 272×480 (B53B, não testado), 1D6B:0111.
- HW-05 NVIDIA com API de iluminação (NVAPI).
- HW-06 AMD por ADL/I2C: 100 modelos (ASUS Aura, Gigabyte Fusion2, MSI, Red Devil v1/v2, Sapphire v1/v3).
- HW-07 WLED pela rede (ESP32/ESP8266).
- HW-08 Virtuais: Teclado Virtual, Controladora ARGB Virtual.

## Efeitos (FX)
- FX-01 Embutidos: Cor Sólida, Ambientação.
- FX-02 Extras do pacote (`efeitos-extras`, 40 no Descobrir) e `meus-efeitos`.
- FX-03 Efeitos do usuário: importados, pastas extras, catálogo por fontes https.
- FX-04 Host de efeito isolado (iframe), parâmetros por `<meta>`, velocidade geral, só os pixels sob os LEDs voltam (`gather`).
