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

Sem conta, sem nuvem e sem telemetria: tudo fica no seu PC (`%APPDATA%\Alado Rust`).

## Aparelhos compatíveis

- **Placas-mãe ASUS** com Aura USB
- **Placas-mãe MSI** com Mystic Light USB: mais de 130 modelos, da B450 MAX e Z390 às B650, B850, X870, Z790 e Z890
- **Placas-mãe ASRock** com Polychrome USB (a maioria desde 2020: Z490, B550, A520, Z690, B650, X670, B850, X870, Z890): aparecem sozinhas
- **Placas-mãe ASRock** mais antigas, com Polychrome ou ASR LED no SMBus (séries 300 e 400 AM4 e 1151, como a B450 Pro4): ative em **Dispositivos → Memórias RGB e placas ASRock**
- **Memórias** Corsair e as "compatíveis com Aura Sync" (controlador ENE)
- **Placas de vídeo** NVIDIA e AMD, **teclados** Wooting, fitas **WLED**

## Instalar

1. Baixe o `Alado-Rust-Setup-v2.19.7.exe` em [Releases](../../releases/latest) e rode. Há também uma versão portátil.
2. Feche SignalRGB, iCUE, Armoury Crate, MSI Center (Mystic Light), ASRock Polychrome, ZEUS CAST e OpenRGB antes de abrir.
3. O executável não é assinado: se o SmartScreen avisar, clique em **Mais informações → Executar assim mesmo**.

### Já usa o Alado 2.19.5 ou mais antigo?

O programa foi reescrito em Rust e se instala como **Alado Rust**, separado do antigo. Feche o Alado antigo antes de abrir o novo: dois programas comandando as mesmas luzes causam piscadas. Na primeira abertura ele copia seus ajustes, efeitos e biblioteca. Depois de conferir que está tudo certo, desinstale o antigo.

O código da versão antiga (Electron) continua na tag [v2.19.5](../../tree/v2.19.5).

## Criar efeitos

Cada efeito é um arquivo `.html` com um canvas. Veja o guia: [Como criar efeitos](docs/criar-efeitos.md).

## Onde está cada coisa

| Pasta | Conteúdo |
|---|---|
| `src/app` | janela, bandeja, atalhos, ajustes, biblioteca, explorar, perfis, watercooler |
| `src/engine` | motor dos aparelhos: plugins, USB, memórias, placas de vídeo, WLED |
| `src/cooler`, `src/capture` | tela do watercooler; captura de tela e som da Ambientação |
| `src/smbus` | auxiliar das memórias e o driver PawnIO |
| `src/wallpaper` | papel de parede |
| `src/base` | arquivos, Windows, rede e idiomas |
| `ui` | interface, textos, efeitos, plugins e biblioteca inicial (do original) |
| `vendor/hidapi` | acesso USB, na mesma versão do original |
| `instalador` | montagem do instalador e da versão portátil |
| `tests`, `testes`, `src/bin/teste_*` | testes e comparações com o original |

## Compilar

Precisa do [Rust](https://rustup.rs) e das ferramentas de C++ da Microsoft (Visual Studio Build Tools com o Windows SDK).

```powershell
cargo build --release
$env:ALADO_UI = "$PWD\ui"; .\target\release\alado.exe --profile=C:\alguma\pasta --no-hardware
```

`--profile` usa uma pasta de teste no lugar dos seus dados; `--no-hardware` não toca em placa-mãe, teclado, memórias, placas de vídeo nem na tela do watercooler.

## Gerar o instalador e a versão portátil

Precisa também do Node.js. O electron-builder só empacota: nada do Electron vai para o programa.

```powershell
cd instalador
npm install
node montar.mjs
```

Os arquivos saem em `instalador\saida`.

## Testes

`cargo test --release` roda os testes próprios. Os de `testes/` comparam com o original e esperam o código dele e uma pasta de trabalho em `PASTA`; o começo de cada arquivo diz o que ele faz.

## Licença

MIT — veja [LICENSE](LICENSE). Alado não é afiliado à ASUS, ASRock, MSI, Corsair, Wooting, NVIDIA, AMD, Gamdias nem à WLED. As licenças das bibliotecas usadas vão junto do programa, em `LICENCAS-DE-TERCEIROS.txt`.
