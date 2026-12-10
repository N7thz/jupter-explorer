; Ao desinstalar o app, para e remove o serviço de busca (o desinstalador já roda como admin: instalação perMachine).
!macro NSIS_HOOK_PREUNINSTALL
  nsExec::Exec '"$INSTDIR\jupter-indexer.exe" uninstall'
!macroend
