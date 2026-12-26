; "Open when Windows starts" is a registry entry the app makes itself. An update puts it back when the app reopens.
!macro customUnInstall
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "TallyBridge"
!macroend
