# Plano de testes — Alado 26.12.15 (fase 5)

Gerado a partir de docs/polimento/inventario.md: uma linha por função (ID do inventário).
Coluna **Como** diz quem testa: **script** (npm test ou capturas pixel a pixel pela cópia de teste), **cópia**
(passos pela porta de depuração, sem hardware), **manual** (precisa de clique seu ou de sistema real) e **hardware** (aparelho real).
Resultado em branco = não executado nesta noite.


## Janela e navegação (NAV)

| ID | Função | Como | Resultado |
|---|---|---|---|
| NAV-01 | Barra lateral: Iluminação, Papel de Parede, Watercooler, Ambientação, Dispositivos; Ajustes no rodapé. | hardware | |
| NAV-02 | "Pular para o conteúdo"; foco vai para o conteúdo quando a troca vem do teclado. | cópia | |
| NAV-03 | Última aba aberta volta ao reabrir (`ui.view`); "effects" antigo abre Iluminação → Efeitos. | cópia | |
| NAV-04 | Versículo na barra lateral (troca, ordem embaralhada `alado.verse`, liga/desliga em Ajustes). | cópia | |
| NAV-05 | Marca d'água "ALADO" numa faixa própria sob a página. | cópia | |
| NAV-06 | Janela estreita: abaixo de 1280 px a biblioteca desce; abaixo de 1100 px a barra vira só ícones; mínimo 720×560. | cópia | |
| NAV-07 | Dicas ao passar o mouse (`initTooltips`) em todo elemento com `title`. | cópia | |
| NAV-08 | Janela escondida na bandeja desmonta a tela atual (só efeito + envio aos dispositivos continuam); volta ao mostrar. | manual | |
| NAV-09 | Temas Preto/Branco, "Seguir o Windows" (troca ao vivo com o tema do sistema), troca sem transição. | manual | |

## Iluminação — modo Efeitos (IL)

| ID | Função | Como | Resultado |
|---|---|---|---|
| IL-01 | Seletor deslizante Efeitos/Layout (`ui.lightingTab`). | cópia | |
| IL-02 | Prévia ao vivo do efeito (canvas 320×200); "Pausado — clique para continuar". | cópia | |
| IL-03 | Ambientação ativa: cena Lo-Fi no lugar da prévia (troca de cena, cena guardada em `ui.lofiScene`). | cópia | |
| IL-04 | Cartão "Tocando agora": nome, descrição, por {autor}, favoritar, ⋯ (adicionar à playlist, mostrar/ocultar console), Gravar. | cópia | |
| IL-05 | Player: ordem aleatória, anterior, pausar/continuar, próximo; texto "próxima troca em…". | cópia | |
| IL-06 | Troca automática: a cada N segundos/minutos/horas, fila (todos ou playlist), iniciar/parar, contagem regressiva. | cópia | |
| IL-07 | Console do efeito (mostrar, limpar). | cópia | |
| IL-08 | Painel "Ajustes do efeito": Intensidade **0–125%** (brilho geral), Velocidade (10–300%, quando o efeito não tem a sua), parâmetros do efeito (cor, número, lista, booleano, texto),  | cópia | |
| IL-09 | Preset (pop-up): salvar ajustes atuais com nome (confirma substituir), aplicar, excluir (confirma). | cópia | |
| IL-10 | Gravar no dispositivo (pop-up hwsave): escolher dispositivos, modo (cores fixas, parecido com o efeito, cor média respirando, arco-íris), aviso de substituição, resultado por dispo | cópia | |
| IL-11 | Perfis por programa: adicionar (janelas abertas com ícone ou procurar .exe), editar efeito/preset/regra (aberto/em foco), remover, "ativo agora", "efeito não instalado"; troca e vo | manual | |
| IL-12 | Ambientação ativa no modo Efeitos: só o atalho "Abrir Ambientação" + Gravar. | cópia | |

## Iluminação — biblioteca de efeitos (coluna direita) (LIB)

| ID | Função | Como | Resultado |
|---|---|---|---|
| LIB-01 | Abas Descobrir / Favoritos / Playlists, ⋯ da barra (importar efeito .html, abrir pasta, fontes, atualizar, restaurar excluídos). | manual | |
| LIB-02 | Descobrir: instalados primeiro (clique aplica), depois o catálogo; busca, categoria, "Baixar todos (n)"/"Baixar estes", "Atualizar todos". | manual | |
| LIB-03 | Card: prévia animada (destaque) / miniatura, instalar, instalar e aplicar, pré-visualizar, atualizar, tocando. | manual | |
| LIB-04 | ⋯ do card: favoritar, adicionar à playlist, desinstalar (volta ao Descobrir), excluir do app (não instalados), restaurar excluídos. | manual | |
| LIB-05 | Fontes de efeitos: adicionar link https (index.json), remover, offline/erro. | cópia | |
| LIB-06 | Favoritos (estrela). | cópia | |
| LIB-07 | Playlists: criar, renomear, excluir, tocar/parar, adicionar efeitos (só instalados), mover para cima/baixo, remover, "efeito não está mais na biblioteca". | manual | |
| LIB-08 | Importar efeito .html (diálogo) → aparece no Descobrir; já importado avisa. | cópia | |
| LIB-09 | Miniaturas geradas e guardadas (`effects:saveThumb`), fila sem repetição. | cópia | |

## Iluminação — modo Layout (LY)

| ID | Função | Como | Resultado |
|---|---|---|---|
| LY-01 | Editor sobre a prévia: arrastar, seleção por retângulo, Ctrl+clique, setas (Shift=10), Alt encaixa 5 px, Q/E gira ±15°, Shift giro livre, Ctrl+Z/Y, Ctrl+C/V (escala, rotação, inver | cópia | |
| LY-02 | Menu do item: inverter X/Y, frente/trás, ocultar os demais, copiar/colar, centralizar, resetar posição, alinhar H/V, abrir dispositivo, escala. | cópia | |
| LY-03 | Layouts: trocar (confirma descartar não salvo), salvar, salvar como, novo vazio, descartar, organizar automaticamente, atalhos, excluir; "Padrão" traduzido. | cópia | |
| LY-04 | Brilho (Intensidade 0–125%) e Brilho do layout; Mostrar LEDs, Mostrar grade. | cópia | |
| LY-05 | Itens (n): grupos por dispositivo recolhíveis (`ui.layoutCollapsed`), mostrar/ocultar item, mostrar/ocultar todos, brilho por dispositivo/seleção. | cópia | |
| LY-06 | Fitas moldáveis (clicar e moldar). | cópia | |

## Papel de Parede (WP)

| ID | Função | Como | Resultado |
|---|---|---|---|
| WP-01 | Ligar/desligar papel de parede animado (atrás dos ícones, Progman/WorkerW). | cópia | |
| WP-02 | Biblioteca de mídia (escopo papel de parede): filtros Animadas/Imagens, busca, adicionar (diálogo e arrastar), usados recentemente primeiro, selo "Na área de trabalho". | cópia | |
| WP-03 | ⋯ do arquivo: usar como papel de parede, mover para o Watercooler, renomear, excluir (aviso "em uso"). | hardware | |
| WP-04 | "Para instalar" (mídia que vem com o app): instalar, excluir do app, restaurar excluídos. | manual | |
| WP-05 | Prévia com editor de ajuste: esticar largura/altura, girar (botão e alça), mover, roda aumenta, centralizar, restaurar; aplica ao vivo (`papel-de-parede-ajuste.json`). | cópia | |
| WP-06 | Ajuste à tela: preencher / esticar / inteira; pausar em jogos e tela cheia; pausar atrás de janelas maximizadas. | manual | |
| WP-07 | Linha de memória (a cada 5 s com a aba aberta) + estado da cópia na resolução do monitor (`videoFit`) + dica acima de 300 MB. | cópia | |
| WP-08 | Troca sem piscar (handoff), espaço ocupado pela biblioteca, abrir pasta. | cópia | |

## Watercooler (CL)

| ID | Função | Como | Resultado |
|---|---|---|---|
| CL-01 | Biblioteca (escopo cooler, aceita imagens e GIF, vídeo recusado), "Para instalar", ⋯ (mostrar no cooler, mover para Papel de Parede, renomear, excluir). | hardware | |
| CL-02 | Prévia redonda com editor (esticar, girar, mover), girar 90°, preencher/mostrar inteira. | cópia | |
| CL-03 | Mostrar no cooler (liga/desliga), brilho da tela. | hardware | |
| CL-04 | Conexão: estados (procurando, conectado, desligado, ocupado, desconectou, sem resposta, protocolo, incompatível, erro USB, não encontrado), verificar de novo, modelo, firmware, res | cópia | |
| CL-05 | Envio contínuo de quadros (GIF animado) pela porta COM ou HID; tamanho conforme o modelo. | cópia | |

## Ambientação (SC)

| ID | Função | Como | Resultado |
|---|---|---|---|
| SC-01 | Ligado (liga o efeito Ambientação e guarda o anterior em `screenPrevEffect`; desligar volta a ele). | cópia | |
| SC-02 | Tela/Som (parâmetro `react`). | cópia | |
| SC-03 | Tela: captura nativa DXGI (com alternativa `desktopCapturer` se falhar), detalhe (uma cor/baixo/médio/alto), saturação, brilho, suavização. | cópia | |
| SC-04 | Som: som do PC, mixer de faixas ("Ouvindo agora"), brilho, intensidade do pulso, emoção musical (tom maior/menor, cores agora), calibração Triste↔Alegre e Calmo↔Raiva. | cópia | |
| SC-05 | Desligada: cenas Lo-Fi com aviso "Desligado". | cópia | |

## Dispositivos (DV)

| ID | Função | Como | Resultado |
|---|---|---|---|
| DV-01 | Grade por grupos (internos, periféricos, virtuais), selo de status só fora do normal, procurar dispositivos, aviso de conflito com outro software de RGB (SignalRGB, iCUE, LightingS | cópia | |
| DV-02 | Detalhe: ativar/desativar, renomear (apelido), piscar para identificar, abrir no Layout. | cópia | |
| DV-03 | Aba Iluminação: brilho do dispositivo, parâmetros do plugin (traduzidos por plugin), ajuste de cor R/G/B e limiar mínimo, copiar/colar/restaurar ajuste. | cópia | |
| DV-04 | Aba Componentes: por canal, adicionar componente (anel, anel duplo, fita, fita personalizada com N LEDs), piscar canal, fitas padrão de exemplo, limite do canal. | cópia | |
| DV-05 | Aba Pintura de LEDs (pintar LED a LED). | cópia | |
| DV-06 | Aba Diagnóstico (VID/PID, logs do plugin, console, recarregar plugin). | cópia | |
| DV-07 | RAM: ativar (baixa driver PawnIO e módulo SMBus oficial, instala com UAC, cria tarefa agendada `HydraflowMemoriaRGB`), estados, procurar de novo, reiniciar. | manual | |
| DV-08 | WLED: adicionar por IP (confere `leds.count`), já existe, remover. | hardware | |
| DV-09 | Placas de vídeo: NVIDIA (NVAPI, zonas), AMD (ADL, 100 modelos de 7 famílias), mensagens sem RGB/silenciosa. | cópia | |

## Ajustes (modal) (ST)

| ID | Função | Como | Resultado |
|---|---|---|---|
| ST-01 | Cor da interface (Branco/Preto), Seguir o Windows, Idioma (pt-BR/en/es, troca na hora), Mostrar versículo. | manual | |
| ST-02 | Iniciar com o Windows (minimizado na bandeja), Fechar mantém na bandeja. | manual | |
| ST-03 | Memória do Alado (janela, motor, papel de parede, total; a cada 5 s com Ajustes aberto). | cópia | |
| ST-04 | Atalhos de teclado: atalhos globais (desligados por padrão), editar combinação, estados (ativo, em uso, inválida, repetida), restaurar padrões. | cópia | |
| ST-05 | Avançado: aceleração por GPU (reiniciar), pasta do usuário, pastas extras de plugins/componentes/efeitos, dispositivos virtuais. | cópia | |

## Bandeja e controles rápidos (TR)

| ID | Função | Como | Resultado |
|---|---|---|---|
| TR-01 | Abrir, anterior, próximo, pausar/continuar, Brilho (25/50/75/100/**125**), Desligar tudo/Religar, Sair. | cópia | |
| TR-02 | "Desligar tudo" = brilho 0 só na memória + pausa; persiste entre reinícios (`lightsOff`). | cópia | |
| TR-03 | Atalhos globais Ctrl+Alt+→/←/↑/↓/End (brilho ±10, limitado a 5–125). | cópia | |

## Sistema (SY)

| ID | Função | Como | Resultado |
|---|---|---|---|
| SY-01 | Uma instância só; abrir de novo mostra a janela. | cópia | |
| SY-02 | Inicialização com o Windows (e limpeza dos itens antigos Hydraflow). | manual | |
| SY-03 | Suspender/retomar: motor recebe `resume`, auxiliar da RAM reinicia. | manual | |
| SY-04 | Migrações: RGB Studio → Hydraflow → Alado (cópia única, marca `.migrado-do-hydraflow`), migrações 0.7–0.9, ids WLED. | hardware | |
| SY-05 | Config com gravação atrasada (400 ms) e atômica; arquivo ilegível vira `.corrompido`. | cópia | |
| SY-06 | Cópia de teste isolada `--profile`, `--no-hardware`, porta de depuração. | cópia | |
| SY-07 | Log `alado.log`. | cópia | |
| SY-08 | Instalador NSIS (GUID fixo 8c00c0d8-…, atualiza por cima) e executável portátil. | manual | |

## Motor de dispositivos (EN)

| ID | Função | Como | Resultado |
|---|---|---|---|
| EN-01 | Processo separado, provedores `plugin` (HID), `ram`, `wled`, `gpu`; protocolo declarado (`src/engine/protocol.js`), comandos da janela filtrados. | cópia | |
| EN-02 | Só reenvia o que mudou (+ reenvio periódico ~0,9–1 s), limites por aparelho (RAM 33 ms). | hardware | |
| EN-03 | Thread de escrita HID (`hidWorker.js`). | cópia | |
| EN-04 | Nova busca 10/30/60 s após o boot e ao desbloquear, sem `Shutdown` dos plugins. | cópia | |
| EN-05 | API de plugins compatível (`@SignalRGB/`, `@rgb/`, `@RGBStudio/`, `@Hydraflow/`, `@Alado/`). | cópia | |

## Aparelhos aceitos (HW)

| ID | Função | Como | Resultado |
|---|---|---|---|
| HW-01 | ASUS Aura USB (0B05: 1867, 1872, 18A3, 18A5, 18F3, 1939, 19AF, 1AA6) — **disponível aqui**. | hardware | |
| HW-02 | Teclados Wooting (31E3, 12 bases × 3) — **disponível aqui**. | hardware | |
| HW-03 | Memórias Corsair Vengeance RGB DDR4/DDR5 pelo SMBus (PawnIO) — **disponível aqui (DDR5)**. | hardware | |
| HW-04 | Telas Gamdias: AURA GL360 (1B80:B547, **disponível aqui**), CHIONE (B53D), BOREAS 272×480 (B53B, não testado), 1D6B:0111. | hardware | |
| HW-05 | NVIDIA com API de iluminação (NVAPI). | hardware | |
| HW-06 | AMD por ADL/I2C: 100 modelos (ASUS Aura, Gigabyte Fusion2, MSI, Red Devil v1/v2, Sapphire v1/v3). | hardware | |
| HW-07 | WLED pela rede (ESP32/ESP8266). | hardware | |
| HW-08 | Virtuais: Teclado Virtual, Controladora ARGB Virtual. | hardware | |

## Efeitos (FX)

| ID | Função | Como | Resultado |
|---|---|---|---|
| FX-01 | Embutidos: Cor Sólida, Ambientação. | cópia | |
| FX-02 | Extras do pacote (`efeitos-extras`, 40 no Descobrir) e `meus-efeitos`. | cópia | |
| FX-03 | Efeitos do usuário: importados, pastas extras, catálogo por fontes https. | cópia | |
| FX-04 | Host de efeito isolado (iframe), parâmetros por `<meta>`, velocidade geral, só os pixels sob os LEDs voltam (`gather`). | cópia | |

---

## Resultados da execução noturna (2026-12-06)

**Executado:**
- `npm run check` (validação do projeto + 27 testes de comportamento): **código de saída 0**, 27/27 passando.
- Capturas de regressão: 142 capturas da base (`fbd2cb3`, 26.12.14) e da atual (26.12.15), mesmo perfil, mesmo
  cenário. Console da cópia de teste: **0 erros** nas duas.
  - **10 diferenças**, todas na linha que mostra o caminho da pasta do plugin virtual (`…\base-fbd2cb3\plugins\…` na
    base; `…\worklado\plugins\…` na atual). É texto dinâmico causado pela pasta de origem do teste, não mudança visual.
    Conferido visualmente em 2 das 10 (Ajustes e Dispositivos 720×760); as outras 8 têm as caixas de diferença nas
    mesmas linhas do caminho, mas não foram olhadas uma a uma.
  - 2 capturas "quase" (`amb-som`, fim da página), com diferença abaixo do limiar de 16 por canal: 0 pixels
    acima do limiar.
  - Conclusão: nenhuma regressão visual encontrada nas 142 telas.
- Latência e desempenho: ver `latencia.md` e `desempenho.md`.

**Não executado nesta noite** (precisa de você ou de sistema real):
- Instalar do zero, atualizar por cima da 26.12.14 instalada, desinstalar.
- Suspender e voltar, desligar o monitor, reiniciar o Explorer (papel de parede), sem internet.
- Aparelhos reais: ASUS Aura, Wooting, Corsair DDR5, Gamdias (`HW-01` a `HW-08`).
- Ambiente da Tela com tela real (captura nativa) e modo Som com áudio real.
- Fluxo completo de papel de parede em vídeo (cenário d da fase 2).

**Bugs achados nesta noite:** nenhum. Nenhum teste falhou.
