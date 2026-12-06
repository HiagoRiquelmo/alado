# Latência — fase 3 da etapa de polimento (26.12.15)

Medido em 2026-12-06 na cópia de teste (`--no-hardware`, janela aberta na Iluminação, perfil novo).
Monitor de **60 Hz**: um quadro dura ~16,7 ms, e o método abaixo mede "clique até dois quadros de animação
depois", então tem resolução de ~33 ms. Diferenças menores que isso **não são visíveis por este método**.

## Medido

| Cadeia | Método | n | p50 | p95 |
|---|---|---|---|---|
| Clique numa aba da barra lateral → quadro pintado | `requestAnimationFrame` ×2 (`latencia.mjs`) | 24 | 33,7 ms | 82,8 ms |
| Clique em "Ajustes" → modal pintado | idem | 12 | 33,5 ms | 37,4 ms |
| Abrir o app → janela pronta | linha `janela pronta N ms depois de abrir` no log (`alado.log`) | ~16 execuções de teste | ~150 ms | ~200 ms (uma execução a frio: 1077 ms) |

Leitura: a interface responde dentro de 2 quadros na maior parte das vezes. O p95 de 82,8 ms na troca de aba tem causa não investigada nesta noite (não há amostra suficiente para separar ruído de uma troca específica).

## Não medido (precisa de hardware ou de captura de tela real)

- Tela muda → LED muda (Ambiente da Tela, captura nativa): precisa de tela real e aparelho.
- Som → LED (modo Som): precisa de áudio real.
- Mexer num ajuste (brilho, cor, velocidade) → LED: precisa de aparelho.
- Trocar de efeito → primeiro quadro no aparelho: precisa de aparelho.
- Aplicar papel de parede → vídeo na tela: precisa de tela e de área de trabalho real.

## Decisão

- Nenhuma otimização de latência foi feita. Os números de interface estão dentro do que o método consegue
  distinguir; mexer no código para ganhar menos de 1 quadro não se justifica sem medição melhor.
- Os valores de referência da documentação (Wooting 17 ms, RAM ~1 ms até o auxiliar, ASUS 61 ms, p50) continuam
  valendo e não foram remedidos aqui.
