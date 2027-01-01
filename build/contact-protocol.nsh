!macro customUnInstall
  ${IfNot} ${isUpdated}
    Push $0
    Push $1
    Push $2
    ; The command starts with the program in quotes. What follows is Electron's own spelling.
    ReadRegStr $0 HKCU "Software\Classes\agenc\shell\open\command" ""
    StrCpy $1 '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
    StrLen $2 $1
    StrCpy $0 $0 $2
    ${If} $0 == $1
      DeleteRegKey HKCU "Software\Classes\agenc"
    ${EndIf}
    Pop $2
    Pop $1
    Pop $0
  ${EndIf}
!macroend
