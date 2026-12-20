<div align="center">

<img src="docs/img/icon.png" width="112" alt="Alado" />

# Alado

Iluminação RGB open source para Windows 10/11.

**[Baixar o instalador](../../releases/latest)**

</div>

![Alado](docs/img/iluminacao.png)

## O que faz

- Efeitos animados nos LEDs do PC, com presets e troca automática
- LEDs que seguem a tela (Ambiente da Tela) e a música
- Papel de parede animado (GIF, WebP ou vídeo) atrás dos ícones
- Imagem ou GIF na tela do watercooler
- Grava o efeito na memória do próprio hardware, para continuar com o app fechado

Sem conta, sem nuvem e sem telemetria: tudo fica no seu PC (`%APPDATA%\Alado`).

## Aparelhos compatíveis

- **Placas-mãe ASUS** com Aura USB
- **Placas-mãe MSI** com Mystic Light USB: mais de 130 modelos, da B450 MAX e Z390 às B650, B850, X870, Z790 e Z890
- **Placas-mãe ASRock** com Polychrome USB (a maioria desde 2020: Z490, B550, A520, Z690, B650, X670, B850, X870, Z890): aparecem sozinhas
- **Placas-mãe ASRock** mais antigas, com Polychrome ou ASR LED no SMBus (séries 300 e 400 AM4 e 1151, como a B450 Pro4): ative em **Dispositivos → Memórias RGB e placas ASRock**
- **Memórias** Corsair e as "compatíveis com Aura Sync" (controlador ENE)
- **Placas de vídeo** NVIDIA e AMD, **teclados** Wooting, fitas **WLED**

## Instalar

1. Baixe o `Alado-Setup-v2.19.5.exe` em [Releases](../../releases/latest) e rode.
2. Feche SignalRGB, iCUE, Armoury Crate, MSI Center (Mystic Light), ASRock Polychrome, ZEUS CAST e OpenRGB antes de abrir.
3. O executável não é assinado: se o SmartScreen avisar, clique em **Mais informações → Executar assim mesmo**.

## Criar efeitos

Cada efeito é um arquivo `.html` com um canvas. Veja o guia: [Como criar efeitos](docs/criar-efeitos.md).

## Compilar

Requer Node.js 20+.

```powershell
npm install
npm start       # modo de desenvolvimento
npm run dist    # gera o instalador em dist\
```

## Licença

MIT — veja [LICENSE](LICENSE). Alado não é afiliado à ASUS, ASRock, MSI, Corsair, Wooting, NVIDIA, AMD, Gamdias nem à WLED.
