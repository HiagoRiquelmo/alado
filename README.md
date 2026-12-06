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

## Instalar

1. Baixe o `Alado-Setup-26.12.15.exe` em [Releases](../../releases/latest) e rode.
2. Feche SignalRGB, iCUE, Armoury Crate, ZEUS CAST e OpenRGB antes de abrir.
3. O executável não é assinado: se o SmartScreen avisar, clique em **Mais informações → Executar assim mesmo**.

## Hardware suportado

- Placas-mãe ASUS Aura (LEDs da placa e canais ARGB)
- Teclados Wooting
- Memórias Corsair Vengeance/Dominator (via driver PawnIO oficial)
- Placas de vídeo NVIDIA (API oficial) e AMD com controlador conhecido
- Fitas WLED na rede (ESP32/ESP8266)
- Tela do watercooler Gamdias (AURA GL360 LCD, CHIONE LCD)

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

MIT — veja [LICENSE](LICENSE). Alado não é afiliado à ASUS, Corsair, Wooting, NVIDIA, AMD, Gamdias nem à WLED.
