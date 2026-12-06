# Investigação 26.12.14 (fase 1, sem mudança de código)

Base: código-fonte 26.12.13 (zip da área de trabalho). Máquina: ASUS B850-F, Wooting 60HE, 2 pentes Corsair DDR5,
AURA GL360 LCD, RTX 5080, mouse Logitech PRO X 2. Os scripts de medição ficaram fora do repositório (pasta de rascunho).

**Referência medida agora** (Alado 26.12.13 instalado, minimizado, `scripts/measure.ps1 -Seconds 30 -Exe Alado`):
**CPU 2,9% de um núcleo, 113 MB privados, 7 processos.** O auxiliar da RAM (PID 11412) usa 9 MB e ~0% em repouso.
Essa é a linha de base da fase 2.

---

## 1. Mais aparelhos aceitos

### 1.1 Memórias: qual caminho está em uso
**Confirmado: a Corsair passa pelo caminho nativo.** Nada de OpenRGB nem de iCUE.
- `%APPDATA%\Alado\logs\memoria.log`, 05/12 17:16: "SMBus aberto (PIIX4)" e depois "Memória encontrada em 0x19 / 0x1b:
  Corsair Vengeance RGB DDR5 (10 LEDs, fw 2.1.9.0, protocolo 4)".
- O auxiliar é o próprio `Alado.exe`, elevado pela tarefa `HydraflowMemoriaRGB-ae9741cc` (`process.execPath` com os
  argumentos do `helperArgs`). O `smbus.json` aponta para o PID 11412, e o motor está conectado.
- O OpenRGB não está instalado e não está rodando (lista de processos conferida).

### 1.2 Patriot: como ela era controlada
**Não há registro nenhum.** Procurei em quatro lugares:
- no código atual e nos três documentos de histórico;
- no histórico do GitHub, que começa na 2.0.0 (24/11/2026);
- nas sessões anteriores guardadas neste PC, que vão até 02/12;
- em busca de "patriot" ou "viper" em todos esses lugares.

O controlador nativo de RAM só conhece Corsair. O cabeçalho do `corsairDram.js` diz "controlador próprio para
memórias Corsair", e as tabelas de modelo são todas Corsair.

O que os documentos mostram:
- Em 18/11 já existiam os provedores `plugin`, `openrgb` e `ram` (decisão A1).
- Na mesma data, a verificação diz "OpenRGB conectado: não testado (**não está instalado aqui**)".
- Em 19/11 o auxiliar já encontrava "os dois pentes Corsair DDR5" (auditoria, item 4).
- O provedor `openrgb` sumiu antes da 2.0.0, sem registro da remoção. Hoje sobram só o nome dele na lista
  `CONFLICTS` e o texto `ram.busBusy`.

Hipóteses, da mais provável para a menos:
1. **A Patriot só parecia funcionar.** Os pentes Patriot Viper RGB saem de fábrica num arco-íris próprio do controlador.
   O resto (placa ASUS, teclado) mudava com o Alado, e a memória "acompanhava" com o efeito dela. Isso combina com o
   OpenRGB nunca ter estado instalado e com não existir código Patriot em versão nenhuma que eu consiga ver.
2. **Ela era controlada pelo provedor `openrgb`, numa fase anterior a 18/11** (RGB Studio), com o OpenRGB aberto. Não há
   como confirmar: não existe cópia daquela época neste PC, e a pasta `RGBStudio-backups` citada nos documentos não
   está mais aqui.
3. **Armoury Crate / Aura da placa ASUS controlando a memória pelo SMBus.** Pouco provável: o Alado avisa sobre o
   Armoury Crate como conflito, e o "funcionava perfeitamente" não combina com duas ferramentas brigando.

**Para fechar a questão:** só você consegue dizer se, com a Patriot, a memória mudava de cor *junto* com os efeitos do
Alado (cor sólida azul → memória azul) ou fazia o próprio arco-íris. Se mudava junto, é a hipótese 2.

### 1.3 RAM: caminho nativo × OpenRGB
| | Nativo atual (PawnIO + auxiliar) | Cliente do OpenRGB |
|---|---|---|
| Instalação | nada além do Alado (PawnIO vai no instalador) | OpenRGB instalado **e aberto**, como administrador (o SMBus pede) |
| Memória | auxiliar: **9 MB** (medido) | OpenRGB (Qt): estimativa de 60–120 MB, mais o cliente no motor |
| CPU em repouso | ~0% (medido) | mais um processo com servidor TCP e laço próprio (estimativa: 0,5–2%) |
| Atraso até o pente | ~1 ms até o auxiliar (p50) | TCP local (~0,2–1 ms) mais a fila do OpenRGB. O SMBus custa o mesmo, porque o tempo é do hardware |
| Sob estresse | 19% no auxiliar, esperando o driver do SMBus | o mesmo trabalho de SMBus, feito dentro do OpenRGB |

**Recomendação:** o caminho nativo fica. Ele é mais leve em tudo e não exige nada aberto. O OpenRGB entra só como
alternativa opcional para memórias que o Alado não conhece (ver 1.5), e nunca para a Corsair.

### 1.4 Inventário real desta máquina
O inventário veio de `scripts/detect.js` e do `Get-PnpDevice`. Para o mouse, também perguntei ao aparelho que recursos
ele tem (consulta HID++ só de leitura: `IRoot.getFeature`, nada gravado).

| Aparelho | ID USB | Tem LED? | Alado hoje |
|---|---|---|---|
| Placa ASUS (AURA LED Controller) | 0B05:19AF | sim | ✔ plugin `ASUS_Aura_USB.js` |
| Teclado Wooting 60HE | 31E3:1310 | sim | ✔ plugin `Wooting_Keyboard.js` |
| 2× Corsair Vengeance RGB DDR5 | SMBus 0x19/0x1B | sim | ✔ nativo (PawnIO) |
| Tela do AURA GL360 LCD | 1B80:B547 (COM3) | tela | ✔ `coolerLcd.js` |
| RTX 5080 | PCI | **não** (0 zonas, já medido) | só informação |
| **Mouse Logitech PRO X 2** | 046D:C09B | **não** | — |
| 046D:C232 | — | — | teclado virtual criado pelo G HUB (não é aparelho físico) |
| Volt 2, áudio USB da placa | 2B5A:0021, 0B05:1B9B | não | — |

Sobre o mouse: ele responde que tem `FeatureSet`, `FwInfo`, `DeviceName` ("PRO X 2"), `UnifiedBattery` e
`OnboardProfiles`. **Não tem nenhum recurso de iluminação** (0x1300, 0x1990, 0x8070, 0x8071, 0x8080 e 0x8081 voltam
como "não tem"). É um mouse sem RGB. O G HUB está aqui por causa dele (DPI, botões), não por LED.

**Conclusão: todo aparelho RGB desta máquina já é reconhecido.** Nenhum plugin novo pode ser testado aqui.

### 1.5 Alternativas, da mais leve para a mais pesada
1. **Plugin HID próprio** (padrão ASUS/Wooting). É o mais leve, mas sem o aparelho na mão seria escrever protocolo
   às cegas. Logitech HID++ 0x8070/0x8071, Razer, periféricos Corsair, Gigabyte ITE e MSI por USB: nenhum está aqui.
   O protocolo de várias dessas marcas também não tem documento oficial público (Razer, Corsair, MSI e Gigabyte são
   engenharia reversa do OpenRGB). A regra do projeto (só protocolo documentado, nada de gravar às cegas) já barra a
   maioria. **Não recomendo agora.** Entra quando houver o aparelho para testar.
2. **SDK do fabricante** (Logitech LED SDK, Razer Chroma, iCUE SDK). Leve para o Alado, mas exige o programa da marca
   aberto, e nesta máquina não haveria nada para ele controlar. **Não recomendo.**
3. **Cliente do OpenRGB opcional** (protocolo SDK, TCP 127.0.0.1:6742):
   - conecta só se o OpenRGB já estiver aberto. A cada abertura do app e a cada "Procurar", tenta uma conexão TCP
     (falha em <1 ms se ninguém escuta). Sem laço e sem processo novo;
   - ignora os controladores que já têm caminho nativo (ASUS, Wooting, memória Corsair, a regra antiga);
   - o protocolo é público e estável: `REQUEST_CONTROLLER_COUNT`, `REQUEST_CONTROLLER_DATA` e `UPDATELEDS`. Fica num
     provedor novo, `src/engine/providers/openrgb.js`, com a mesma interface dos outros, e usa só o `net` do Node;
   - testável aqui sem tocar no hardware: o OpenRGB tem dispositivos de depuração (configuração `Debug Devices`) e
     dá para usar um servidor falso no `npm run check`;
   - devolve à Patriot, e a qualquer aparelho que o OpenRGB conheça, um caminho para quem quiser abrir o OpenRGB.

   **Recomendado.**

| Aparelho | Caminho recomendado | Precisa instalar algo? | Custo medido/estimado | Dá para testar aqui? |
|---|---|---|---|---|
| Memória Corsair DDR4/DDR5 | nativo (fica como está) | não | 9 MB, ~0% em repouso, ~1 ms (medido) | ✔ (já em uso) |
| Placa ASUS / Wooting | plugins atuais | não | já medido (61 / 17 ms p50) | ✔ |
| Memória Patriot (e outras não Corsair) | cliente OpenRGB opcional | OpenRGB aberto | cliente: estimativa <1 MB e ~0% no motor, mais o próprio OpenRGB | só com dispositivos de depuração do OpenRGB |
| Logitech com LED (HID++ 0x8070/71) | futuro plugin HID | não | ~0 (estimado) | ✘ (o PRO X 2 não tem LED) |
| Razer, periféricos Corsair, MSI, Gigabyte | cliente OpenRGB opcional (plugin só com o aparelho na mão) | OpenRGB aberto | como acima | ✘ |
| Mouse PRO X 2 | nenhum (sem LED) | — | — | — |

---

## 2. Perfil por programa (aba Iluminação)

### 2.1 O que existe
`src/wallpaper/desktop.js` tem `onForegroundChange`: `SetWinEventHook` fora de contexto (FOREGROUND, MINIMIZE e
LOCATIONCHANGE), com o callback entregue na thread principal pelo laço de mensagens. É seguro com o koffi porque a
chamada volta na mesma thread. Hoje ele roda só no processo do papel de parede.

**Proposta:** levar a parte de eventos para `src/common/winEvents.js`. O `desktop.js` passa a importar dali, e o
principal também, sem duplicar. A função ganha um filtro de eventos: o papel de parede continua com os três, e os
perfis só precisam de FOREGROUND.

### 2.2 Descobrir o programa de uma janela (medido)
`GetWindowThreadProcessId` + `OpenProcess(QUERY_LIMITED)` + `QueryFullProcessImageNameW`, via koffi:
**22 µs por consulta** (Node) e **24 µs** (Electron). Sem PowerShell, sem `tasklist`.

### 2.3 Descobrir que o programa fechou (medido)
| Alternativa | Atraso | CPU parado | Resultado |
|---|---|---|---|
| `process.kill(pid, 0)` a cada 2 s | até 2 s | 7,5 µs por chamada, mas acorda o processo a cada 2 s | funciona |
| `RegisterWaitForSingleObject` (callback numa thread do Windows) | 0,1 ms | 0 | **descartado:** num teste de repetição o processo caiu com `FATAL ERROR: napi_throw`. A documentação do koffi só garante callback vindo de outra thread em casos específicos |
| **`WaitForMultipleObjects.async`** (thread do libuv; espera todos os PIDs vigiados e mais um evento para acordar quando a lista muda) | imediato | **0,0 ms em 5 s** (Electron) | **50 ciclos sem falha** (25 terminados, 25 cancelados), em Node e no Electron |

**Recomendado: `WaitForMultipleObjects.async`.** É evento do Windows, sem polling, e sem callback de thread estranha.
Ocupa uma thread do libuv só enquanto houver perfil ativo, com até 63 programas.

### 2.4 Descobrir que o programa abriu
- **"Enquanto estiver em foco":** o próprio evento FOREGROUND.
- **"Enquanto estiver aberto":** o evento FOREGROUND (um jogo vai para a frente ao abrir), mais uma foto da lista de
  processos (`CreateToolhelp32Snapshot`, já no `winsys.js`, ~5 ms). A foto é tirada na partida, ao mudar a lista de
  perfis e a cada troca de janela da frente, e só se houver perfil "aberto" cadastrado.
  - Limite: um programa que abre escondido e nunca vai para a frente só é visto na próxima troca de janela.

### 2.5 Comportamento (para a fase 2)
- **Nada roda sem perfil cadastrado:** nem gancho, nem foto, nem espera. O gancho entra com o primeiro perfil e sai com o
  último.
- **Pilha de perfis ativos:** vale o último aberto. Ao entrar no primeiro, guarda no store (`profiles.saved`) o que
  estava tocando: efeito, preset e estado da troca automática ou da playlist. A troca automática fica pausada enquanto
  houver perfil ativo. Quando a pilha esvazia, restaura exatamente o que estava guardado.
  - Guardar no store faz um app fechado no meio de um perfil restaurar na próxima abertura.
- A janela é só escondida ao ir para a bandeja (`win.hide()`), então o efeito continua sendo trocado pela janela. O
  principal detecta e manda `profile:on/off` para ela.
- **"Adicionar programa":**
  - lista as janelas visíveis agora (`EnumWindows`, filtrando janelas com dono e ferramentas), com nome e ícone do
    `.exe` (`app.getFileIcon`, sem custo contínuo);
  - ou abre o diálogo para escolher um `.exe`;
  - a comparação é pelo caminho do `.exe`, sem diferenciar maiúsculas.

---

## 3. Aviso de programas que brigam pelo hardware

### 3.1 Como é hoje e quanto custa (medido)
A lista de processos já não usa PowerShell: `processNames()` em `winsys.js` usa `CreateToolhelp32Snapshot` via koffi,
com cache de 2 s. Medido agora: **14,5 ms na primeira chamada** (inclui carregar o koffi) e **4,7 ms depois**, para 88
processos. É chamada na partida (`app.js`) e no botão "Verificar de novo", sem laço.

**Mudança:** só acrescentar uma consulta ao abrir a aba Dispositivos (uma foto, ~5 ms).

### 3.2 Quem briga com quem
O que decide é o que o Alado controla nesta máquina. Um programa de outra marca só é conflito se o Alado estiver
controlando um aparelho daquela marca.

| Programa | Processos (nome sem .exe) | Serviço do Windows? | Briga com | Avisa aqui? |
|---|---|---|---|---|
| SignalRGB | `signalrgb` | não | tudo (USB e SMBus) | sim |
| iCUE | `icue`; serviço `corsair.service` | sim (o serviço controla o hardware) | memória Corsair (SMBus) | sim |
| Armoury Crate / Aura | `armourycrate`; serviço `lightingservice` | sim | placa ASUS (USB), memória (SMBus) | sim |
| OpenRGB | `openrgb` | não | tudo, **exceto quando o Alado for cliente dele** (1.5) | sim, até existir o cliente |
| MSI Center / Mystic Light | `msi center`, `ledkeeper2`; serviço `msi.centralserver` | sim | memória (SMBus) | só se aberto |
| Gigabyte Control Center / RGB Fusion | `gcc`, `rgbfusion` | parte é serviço | memória (SMBus) | só se aberto |
| NZXT CAM | `nzxt cam` | não | aparelhos NZXT, memória | só se aberto |
| Razer Synapse | `razerappengine`; serviço `razer synapse service` | sim | só aparelhos Razer | não (o Alado não controla Razer) |
| Logitech G HUB | `lghub`, `lghub_agent`, `lghub_system_tray`; serviços `lghub_updater`, `logi_lamparray_service` | sim (parte) | só aparelhos Logitech | **não** (o mouse daqui não tem LED; vira conflito só se um plugin Logitech controlar um aparelho conectado) |
| ZEUS CAST (Gamdias) | `zeus cast` | não | tela do cooler (porta COM exclusiva) | sim. O `coolerLcd` já mostra "porta ocupada", e o aviso passa a dizer quem é |

Os nomes de processo de MSI, Gigabyte, NZXT e Razer vêm de documentação pública e de relatos. Não há esses programas
aqui para conferir, então eles ficam numa tabela fácil de corrigir.

- **Processo comum × serviço:** `ProcessIdToSessionId` via koffi, só para os PIDs que casaram. Sessão 0 = serviço.
- **"Fechar":**
  - `OpenProcess(PROCESS_TERMINATE)` + `TerminateProcess`, depois de uma confirmação.
  - O próprio Windows recusa processos de outro usuário ou elevados. Assim o app nunca pede administrador, e quando
    não consegue explica o motivo.
  - Para serviço (sessão 0), não tenta: explica que precisa ser parado em Serviços ou desinstalado. No iCUE e no
    Armoury Crate o aviso diz que fechar a janela não basta, porque o serviço continua com o hardware.
- **"Não avisar de novo":** guardado por programa em `ui.conflictsIgnored`.

---

## 4. Assinatura digital do instalador
Pesquisado em 05/12/2026: Microsoft Learn ("Code signing options", atualizada em 10/11/2026), termos da SignPath
Foundation, quickstart do Artifact Signing e lojas da Certum.

| Opção | Preço | Pessoa física no Brasil? | Editor que aparece | SmartScreen | Observações |
|---|---|---|---|---|---|
| **SignPath Foundation** | grátis | sim (é para o projeto, não para a pessoa) | "SignPath Foundation" (não o seu nome) | reputação se acumula | licença OSI (MIT serve); **build verificável no GitHub Actions**; MFA no GitHub; página "Code signing policy" no site; aprovação manual de cada release; exige reputação verificável do projeto e pode recusar sem recurso. Os binários de terceiros (PawnIO) vão sem assinatura deles |
| **Azure Artifact Signing** (ex-Trusted Signing) | US$ 9,99/mês | **não**: pessoa física só nos EUA e Canadá | — | reputação se acumula | fora para você |
| **Certificado OV comum** (Sectigo, DigiCert, Certum…) | ~US$ 99–300/ano | sim | seu nome | reputação se acumula | chave em token de hardware ou HSM na nuvem, obrigatório desde 06/2023; verificação de identidade |
| **Certum Open Source (nuvem, SimplySign)** | **a partir de €49** (1º ano) | sim (só pessoa física, projeto open source não comercial) | "Open Source Developer, seu nome" | reputação se acumula | chave na nuvem da Certum; assina pelo `signtool` com o SimplySign Desktop e o código do celular |
| **Certificado EV** | US$ 400+/ano | só empresa | empresa | **igual ao OV desde 2024** | a Microsoft tirou a reputação imediata. Não vale o preço |

**Como a reputação do SmartScreen funciona:**
- Ela vem do hash do arquivo e, quando há assinatura, também do certificado (o editor).
- Sem assinatura, cada versão nova começa do zero, porque o hash é outro.
- Com assinatura, a reputação dos downloads e instalações se acumula no certificado e passa para as versões seguintes.
- Nenhuma opção dá aviso zero no primeiro dia.
- O aviso "O Windows protegeu o computador" diminui conforme as pessoas baixam e executam sem denúncia.

**Envio para análise (grátis):** em `https://www.microsoft.com/wdsi/filesubmission`, como "Software developer", envia
o instalador de cada versão e pede a revisão do aviso do SmartScreen ou do Defender. Ajuda com aquele arquivo
específico, mas não substitui a assinatura.

**Recomendação: Certum Open Source na nuvem.**
- É a opção mais barata com o seu nome como editor.
- Aceita pessoa física no Brasil.
- Funciona com o build local de hoje (`subst W:`, `npm run dist`), sem levar o build para o GitHub Actions.
- A SignPath é a alternativa grátis, mas pede outro fluxo de publicação. O repositório público hoje está na 26.12.4 e
  as versões novas não são publicadas. A aprovação também é incerta, e o editor seria a fundação.

**Configuração preparada para a fase 2** (só texto comentado; nada assina enquanto o certificado não existir):
- `build/assinatura.md` com o passo a passo, mais o bloco `win.signtoolOptions` pronto para colar:
  - `certificateSubjectName`, `publisherName: ["<seu nome>"]` e `signingHashAlgorithms: ["sha256"]`;
  - `rfc3161TimeStampServer: "http://time.certum.pl"`;
  - `sign: "build/sign.js"`.
- `build/sign.js`, um gancho do electron-builder que:
  - assina com `signtool` cada arquivo que o builder entregar: `Alado.exe` (que também é o auxiliar elevado da RAM),
    o desinstalador, o instalador NSIS e o `Alado-Portatil-*.exe`;
  - **pula arquivos que já têm assinatura válida de terceiros**, como o `PawnIO_setup.exe` (assinado por namazso.eu).
    Reassinar trocaria o editor do driver.
- O `npm run check` passa a conferir que o bloco só fica ativo com a variável `ALADO_ASSINAR=1`, para nenhum build
  quebrar sem o certificado.
- Na compra, confirmar a validade máxima do certificado. As regras novas da CA/B Forum vêm encurtando esse prazo.

---

## 5. Atalhos de teclado e bandeja

### 5.1 Atalhos (medido)
`globalShortcut.register` usa o `RegisterHotKey` do Windows: não tem polling, e o retorno diz se a combinação já tem
dono. Teste neste PC:

| Livres | Ocupadas (detectadas) |
|---|---|
| Ctrl+Alt+→ ← ↑ ↓, Ctrl+Alt+End, Ctrl+Alt+PgUp/PgDn, Ctrl+Shift+Alt+(as mesmas) | Win+Alt+→, Ctrl+Alt+Del, Win+L, Ctrl+Shift+Esc, Alt+F4 |

O que o teste **não** detecta: atalhos internos de outros programas e jogos. O `RegisterHotKey` "rouba" a combinação
do sistema inteiro. Ctrl+Alt+↑/↓ são do VS Code (cursor extra acima/abaixo), e Ctrl+Alt+End vira Ctrl+Alt+Del dentro
da Área de Trabalho Remota.

**Recomendação:**
- **desligados por padrão**;
- ao ligar, sugere Ctrl+Alt+→/← (efeito), Ctrl+Alt+↑/↓ (brilho) e Ctrl+Alt+End (desligar tudo), editáveis em Ajustes;
- se o registro falhar, a linha mostra "em uso por outro programa" e o atalho fica desligado, sem tentar de novo
  sozinho;
- os atalhos saem do registro quando o app fecha.

### 5.2 Bandeja
Hoje: Abrir, Próximo, Pausar, Sair. O menu só é refeito ao trocar o idioma.

Proposta:
- itens novos: Anterior, Próximo, submenu Brilho (25/50/75/100%, marcado), "Desligar tudo"/"Religar" e
  "Pausar"/"Continuar";
- a janela avisa o principal só quando um desses estados muda, e só então o menu é refeito;
- **"Desligar tudo":**
  - o motor recebe um comando novo, `blackout` (declarado em `protocol.js`), manda preto uma vez e ignora quadros;
  - a janela pausa o efeito para não gastar CPU;
  - "Religar" devolve o brilho, o efeito e o estado de pausa de antes;
  - nada é gravado na configuração além da marca "desligado", para sobreviver a reinício.

---

## Resumo das recomendações
1. **RAM: manter o caminho nativo.** Ele está em uso e é o mais leve. **Acrescentar um cliente opcional do OpenRGB**,
   que só conecta se o OpenRGB estiver aberto e ignora o que já é nativo. Nenhum plugin HID novo agora: não há
   aparelho para testar (o Logitech daqui não tem LED).
2. **Perfis por programa:** gancho FOREGROUND num módulo comum, `.exe` pela API (22 µs) e fim do programa por
   `WaitForMultipleObjects.async` (0 CPU). Nada roda sem perfil cadastrado.
3. **Conflitos:** a lista já é leve (4,7 ms, sem PowerShell). Acrescentar a tabela por aparelho, serviço × processo,
   "Fechar" sem elevação e "Não avisar de novo".
4. **Assinatura: Certum Open Source na nuvem** (€49, seu nome, build local), com a configuração preparada e desligada.
   SignPath como alternativa grátis se o build for para o GitHub Actions.
5. **Atalhos desligados por padrão**, com aviso de "em uso"; a bandeja ganha brilho, anterior e "Desligar tudo", e o
   menu só é refeito quando algo muda.
