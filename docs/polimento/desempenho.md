# Desempenho — fase 2 da etapa de polimento (26.12.15)

Medido em 2026-12-05/06 com `scripts/measure.ps1` (soma dos processos da cópia de teste, `electron.exe`, 30 s por
rodada; ocioso 10 min). Cópia isolada, `--no-hardware`, perfil novo. Base = commit `fbd2cb3` (26.12.14, antes do
polimento). Atual = 26.12.15. Rodadas alternadas (base, atual) para cada cenário.

## Resultados brutos

| Cenário | Versão | CPU (% de 1 núcleo) por rodada | Média | Memória privada (MB) por rodada | Média |
|---|---|---|---|---|---|
| Janela aberta, prévia animada | base | 5,11 · 5,85 · 9,96 | 6,97 | 52 · 73 · 151 | 92 |
| Janela aberta, prévia animada | atual | 10,68 · 7,23 · 10,80 | 9,57 | 149 · 184 · 153 | 162 |
| Bandeja (janela escondida), 30 s | base | 0,54 · 0,47 · 0,10 | 0,37 | 73 · 72 · 72 | 72 |
| Bandeja (janela escondida), 30 s | atual | 0,26 · 0,21 · 0,41 | 0,29 | 75 · 69 · 69 | 71 |
| Bandeja, ocioso 10 min | base | 0,24 (1 rodada, 610 s) | 0,24 | 71 | 71 |
| Bandeja, ocioso 10 min | atual | 0,16 (1 rodada, 606 s) | 0,16 | 69 | 69 |

Rodadas anteriores ao lote (mesmo cenário, script `medir.sh`, prévia animada ligada): base 4,74 / 3,82 / 3,55 de CPU;
atual 6,44 / 4,70 / 5,59 / 3,71. Mesma conclusão: a diferença fica dentro da variação entre rodadas.

## Leitura

1. **Escondido na bandeja e ocioso: sem diferença mensurável.** Cerca de 0,2–0,4% de um núcleo e ~70 MB, nas duas
   versões. Não há o que otimizar aqui.
2. **Janela aberta com a prévia animada: não dá para afirmar diferença.** A variação entre rodadas da mesma versão é
   maior que a diferença entre as médias (base vai de 5 a 10%; atual de 7 a 11%). A memória também oscila de 52 a
   184 MB. Com 3 rodadas por versão, o resultado é ruído.
3. **Onde está o custo com a janela aberta:** o processo de janela (renderer que desenha a prévia 320×200 e o
   painel) e o processo de GPU (3–4% de um núcleo em algumas rodadas, por compor a prévia). É o custo da própria
   prévia animada, que é uma função do app. Não vai ser tirada.
4. **Principal (processo do Electron):** ~0 a 1% na janela, ~0 na bandeja. Não é o gargalo.

## Decisão

Nenhuma otimização foi aplicada nesta fase. Motivos:

- O motor já tinha sido otimizado antes (laço de 66 para 30 Hz; `sameDeviceFrame` evita reenviar cores iguais ao
  hardware). Não há mais um candidato grande com ganho medido.
- Cada candidato da lista do roteiro que sobrou (cache do Chromium, gravações do store, logs) fica abaixo do ruído
  destas medições, ou exige mudança que não dá para validar sem as máquinas de hardware.
- Mexer no desenho da prévia para ganhar uns pontos percentuais feriria a função em si (regra do roteiro: não tirar
  nenhuma função).

## Não medido ainda (pendente)

- Cenário (c) Ambiente da Tela ligado (captura de tela + Tela/Som).
- Cenário (d) papel de parede em vídeo (processo do papel de parede não está incluído nas medições acima).
- GPU e gravação em disco (bytes/s e arquivos gravados) por processo.
- Mais rodadas da janela aberta, se for preciso um número confiável.

Estes cenários ficam para uma próxima passada, com mais rodadas e o cenário (d) pronto, se você quiser.
