# Motor musical novo (Ambiente da Tela → "Som do PC")

Refeito do zero, em substituição ao motor de emoção anterior (`soundReact.js` + `audio/analysis.js`,
`audio/emotion.js`, `audio/lighting.js`, removidos nesta cópia). Tudo roda no PC; nada é enviado para fora; nenhuma
dependência nova.

## Arquitetura

| Parte | Arquivo | Onde roda | Ritmo | O que faz |
|---|---|---|---|---|
| Núcleo de análise | `src/renderer/js/music/core.js` | thread de áudio | a cada ~5,3 ms (FFT 1024 em 40 faixas log); harmonia a cada ~85 ms (FFT 8192) | ataques por instrumento (bumbo, caixa, chimbal) classificados pela assinatura dos primeiros ~10 ms; curva de ataques para o ritmo; volume, timbre, distorção, energia por região; cromagrama e melodia; 16 faixas do mixer |
| Processador | `music/worklet.js` | thread de áudio (AudioWorklet) | por bloco de 128 amostras | passa o som ao núcleo e manda os registros na hora quando há ataque |
| Ritmo | `music/rhythm.js` | thread principal | ataques: na hora; andamento: 2×/s | andamento (autocorrelação), fase (pente de impulsos + malha de fase a cada bumbo), compasso (bumbo, caixa e troca de acorde), confiança, **previsão da próxima batida** |
| Cena | `music/scene.js` | thread principal | fatias de 0,25 s | trechos (novidade do som recente contra o normal da música), subida, drop (conferido a cada bumbo), nível do trecho, emoção (valência, energia, tensão → as duas réguas) |
| Expressão | `music/expression.js` | thread principal | 60 quadros/s + na hora de cada evento | camadas: clima/paleta, dinâmica, pulso do bumbo, onda da caixa, brilhos do chimbal, ponto da melodia, subida, explosão do drop |
| Regras de cor | `music/palette.js` | — | — | as do dono do projeto, sem mudança: azul↔amarelo, ciano→carmesim→roxo, nada de rosa claro, escurecer entre cores distantes |
| Ponto de entrada | `music/engine.js` | — | — | `MusicEngine` (liga ao Web Audio; reserva com ScriptProcessor se o AudioWorklet falhar) e `MusicBrain` (toda a lógica, testável no Node) |

Diferenças de estrutura em relação ao motor anterior:

- A análise saiu do timer de 20 ms da thread principal e foi para a thread de áudio, com passo de ~5 ms.
- A batida não espera o quadro: `onWake` faz o `screenSource` mandar aos LEDs na hora. O quadro de música vai como
  "tempo real": o limite de ~33 envios/s dos efeitos descartava justamente o quadro da batida.
- Com o ritmo firme, o pulso do bumbo sai **antes** da batida prevista (`LEAD_MS`, 30 ms, em `engine.js`) para
  compensar o caminho até o LED. Bumbos fora do tempo previsto (contratempo, virada) disparam na hora.
- A troca de paleta acontece **no tempo forte** depois de uma mudança de trecho (0,45 s; drop: 0,12 s com explosão).
  O motor anterior arrastava a cor em ~4 s a qualquer momento.
- A emoção é medida sobre o trecho: ao mudar de trecho, ela se acomoda em ~1 s.

## Bancada (`node scripts/bancada-musical.mjs`)

Música sintética de 48 s com gabarito: verso menor (0–16 s), refrão maior com guitarra distorcida (16–28 s), subida
com caixa acelerando e ruído (28–32 s), drop com grave pesado (32–46 s), silêncio.

| Medida | Resultado |
|---|---|
| Bumbo | 98% encontrados, 91% de precisão, atraso mediano de 5,9 ms |
| Caixa | 77% encontradas, 100% de precisão, 6,1 ms |
| Andamento | 124 BPM certo; ritmo travado em 6,5 s |
| Previsão da próxima batida | erro mediano de 1,1 ms (90% ≤ 3,1 ms) |
| Drop | detectado no primeiro bumbo dele (32,42 s) |
| Subida | detectada em 28,6 s; cor troca no tempo forte de 29,03 s |
| Refrão (16 s) | detectado com ~5 s de atraso (fraco; ver limitações) |
| Emoção | verso menor: Triste↔Alegre 0,03 (tom menor); drop maior: 0,78 (tom maior); subida: Calmo↔Raiva 0,59 |
| Custo | núcleo: 6 ms por segundo de música (0,6% de um núcleo, na thread de áudio); restante: ~3,4 ms/s com 300 LEDs a 60 quadros/s |

Teste dentro do Electron, sem dispositivos (`electron scripts/teste-electron/main.js`): AudioWorklet carregado,
120 BPM travado, previsão ligada.

## Limitações conhecidas (teste inicial)

- Os limiares (classificação de instrumentos, trechos, subida/drop) foram ajustados com som sintético. Falta a
  bancada com **músicas reais** e a comparação lado a lado com o motor anterior.
- A detecção de trecho só pega bem as mudanças fortes (subida, drop, refrão com muito mais energia). Um refrão
  sutil demora segundos.
- A emoção continua sendo uma estimativa acústica com fórmulas (sem o modelo treinado planejado). No refrão
  sintético maior com distorção, a valência demorou a sair do lado triste.
- `LEAD_MS` (30 ms) é um palpite: precisa ser medido com uma faixa de cliques e os LEDs reais.
- O chimbal sintético foi pouco detectado quando cai junto com o bumbo (só aparece como bumbo).
