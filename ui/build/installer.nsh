; Passos extras do instalador do Alado (incluído pelo electron-builder: package.json → build.nsis.include).
; Depois de copiar os arquivos, deixa o RGB das memórias pronto: o próprio app (--setup-ram) instala o driver
; oficial PawnIO e registra o auxiliar com uma única permissão do Windows, usando os arquivos que vêm no instalador
; (resources\pawnio). Se a pessoa recusar a permissão, o app instala normalmente e o botão "Ativar" continua lá.
!macro customInstall
  DetailPrint "Preparando o RGB das memorias..."
  ExecWait '"$INSTDIR\Alado.exe" --setup-ram'
!macroend

; Desinstalar de verdade (não a troca de versão, que também passa por aqui): o app tira o próprio item de "Iniciar com o
; Windows" e a tarefa agendada do RGB das memórias. O driver PawnIO fica, porque outros programas podem usá-lo.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DetailPrint "Removendo a inicializacao com o Windows e a tarefa das memorias..."
    ExecWait '"$INSTDIR\Alado.exe" --uninstall'
  ${endIf}
!macroend
