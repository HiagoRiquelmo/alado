; Passos extras do instalador (incluído pelo electron-builder: package.json → build.nsis.include).
; WebView2: só baixa (da Microsoft) no PC em que ela falta.
; Memórias: o próprio app instala o driver oficial PawnIO e registra o auxiliar com uma única permissão do Windows,
; usando os arquivos que vêm no instalador. Se a pessoa recusar, o app instala normalmente e o botão "Ativar" continua lá.
!macro customInstall
  DetailPrint "Conferindo o WebView2..."
  ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --setup-webview2'
  DetailPrint "Preparando o RGB das memorias..."
  ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --setup-ram'
!macroend

; Desinstalar de verdade (não a troca de versão, que também passa por aqui): o app tira o próprio item de "Iniciar com o
; Windows" e a tarefa agendada do RGB das memórias. O driver PawnIO fica, porque outros programas podem usá-lo.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DetailPrint "Removendo a inicializacao com o Windows e a tarefa das memorias..."
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --uninstall'
  ${endIf}
!macroend
