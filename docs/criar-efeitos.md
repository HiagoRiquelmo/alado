# Como criar efeitos para o Alado

Um efeito do Alado é **um único arquivo `.html`** com um `<canvas>`. O app roda a animação e cada LED copia a cor
do ponto do canvas que fica na mesma posição dele no layout. Não precisa instalar nada: um editor de texto basta.

## 1. O efeito mínimo

Salve como `Onda Azul.html`:

```html
<head>
  <title>Onda Azul</title>
  <meta description="Uma faixa de luz que atravessa o setup da esquerda para a direita." />
  <meta publisher="Seu nome" />
  <meta property="cor" label="Cor" type="color" default="#00aaff" />
  <meta property="largura" label="Largura" type="number" min="5" max="100" default="30" />
</head>
<body style="margin:0;background:#000">
  <canvas id="exCanvas" width="320" height="200"></canvas>
</body>
<script>
  const ctx = document.getElementById('exCanvas').getContext('2d');
  function frame(t) {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, 320, 200);
    const x = (t / 8) % 420 - 50;          // posição da faixa (t = tempo em ms)
    ctx.fillStyle = cor;                   // os parâmetros viram variáveis globais
    ctx.fillRect(x, 0, largura, 200);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
</script>
```

Regras:

- O canvas tem **320 × 200** pixels e o id `exCanvas`. É essa área que o layout cobre.
- Anime com `requestAnimationFrame`. O controle **Velocidade** do app acelera ou desacelera o tempo sozinho, sem
  você fazer nada.
- Tudo o que fica na `<head>` é lido pelo app. O resto é o seu código.

## 2. Nome, descrição e autor

| Linha | Para que serve |
| --- | --- |
| `<title>Nome</title>` | Nome do efeito na biblioteca |
| `<meta description="..." />` | Texto que aparece abaixo do nome |
| `<meta publisher="..." />` | Autor |

**Capa:** coloque uma imagem com o mesmo nome do arquivo na mesma pasta (`Onda Azul.png`, `.jpg`, `.gif` ou `.webp`).
Sem capa, o app gera uma miniatura da própria animação.

## 3. Ajustes (parâmetros)

Cada `<meta property="...">` vira um controle no painel **Ajustes do efeito** e uma variável global com o mesmo
nome no seu código. Os presets e o **Restaurar padrão** funcionam com eles automaticamente.

| `type` | Controle | Atributos | Valor no código |
| --- | --- | --- | --- |
| `number` | Barra deslizante | `min`, `max`, `step`, `default` | número |
| `hue` | Barra de matiz (0–360) | `default` | número |
| `color` | Seletor de cor | `default="#rrggbb"` | texto `"#rrggbb"` |
| `boolean` | Liga/desliga | `default="true"` ou `"false"` | `true` / `false` |
| `combobox` | Lista | `values="A,B,C"`, `default="B"` | texto escolhido |
| `textfield` | Campo de texto | `default` | texto |

Atributos comuns: `label` (nome do controle) e `tooltip` (dica ao passar o mouse).

Para reagir na hora em que um ajuste muda, crie uma função `on<nome>Changed`:

```js
function oncorChanged() { console.log('nova cor:', cor); }
```

Evite nomes que o navegador já usa (`name`, `top`, `status`, `length`...): o app avisa no console do efeito quando
um nome não pode ser usado.

## 4. Testar

Jeito mais rápido (para quem está criando):

1. Em **Iluminação → Efeitos**, clique em **⋯ → Abrir pasta de efeitos** (`Documentos\Alado\Effects`).
2. Copie o seu `.html` (e a capa) para lá e reabra o Alado: o efeito aparece direto em **Todos**.
3. Aplique o efeito e use **⋯ → Mostrar console** (abaixo da prévia) para ver os `console.log` e os erros, com o
   número da linha.

Pelo botão de importar (como quem recebe o seu efeito faz):

1. **⋯ → Importar efeito (.html)…** e escolha o arquivo.
2. Ele aparece na aba **Descobrir**. Clique em **Baixar** para levá-lo à biblioteca.

Editou o arquivo? Aplique o efeito de novo para recarregar.

## 5. Limites

Os efeitos rodam isolados, por segurança:

- **Sem internet:** não dá para usar `fetch`, fontes nem imagens de sites. Imagens e fontes precisam estar dentro do
  arquivo (em `data:`).
- **Sem acesso ao PC ou ao resto do app:** só o próprio canvas.
- Use **canvas 2D** sempre que puder: é o que gasta menos CPU na hora de ler as cores para os LEDs.

Dicas para ficar leve:

- Desenhe só o que muda. Um efeito parado (cor sólida) quase não gasta nada, porque o app não reenvia cores
  iguais.
- Evite sombras (`shadowBlur`) e filtros grandes a cada quadro.
- Não precisa de mais detalhe do que a quantidade de LEDs consegue mostrar.

## 6. Compartilhar com outras pessoas

**Arquivo:** mande o `.html` (e a capa). Quem receber usa **Importar efeito** e depois **Baixar** no Descobrir.

**Fonte de efeitos (vários de uma vez, com atualizações):** publique num repositório do GitHub uma pasta assim:

```
meus-efeitos/
  index.json
  efeitos/onda-azul.html
  imagens/onda-azul.png
```

`index.json`:

```json
{
  "name": "Meus efeitos",
  "description": "Efeitos feitos por mim.",
  "effects": [
    {
      "id": "onda-azul",
      "name": "Onda Azul",
      "publisher": "Seu nome",
      "category": "Ambiente",
      "tags": ["suave"],
      "version": "1.0.0",
      "updated": "2026-12-05",
      "file": "efeitos/onda-azul.html",
      "image": "imagens/onda-azul.png",
      "description": "Uma faixa de luz que atravessa o setup."
    }
  ]
}
```

- `id`, `name` e `file` são obrigatórios. `file` e `image` são relativos ao `index.json`.
- Aumente `version` quando mudar um efeito: quem já baixou vê **Atualizar** no app.

Quem quiser os seus efeitos vai em **Iluminação → Efeitos → Descobrir → ⋯ → Fontes de efeitos… → Adicionar fonte** e cola o link
"raw" do `index.json`, por exemplo:
`https://raw.githubusercontent.com/usuario/repositorio/main/meus-efeitos/index.json`

Os efeitos que já vêm no app (pasta [`efeitos-extras`](../efeitos-extras)) seguem esse mesmo formato e servem de
exemplo.
