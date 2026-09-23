!macro customInit
  ${If} ${IsServerOS}
    MessageBox MB_ICONSTOP|MB_TOPMOST "当前 Windows Server 系统不受支持。AndroidDrviceHelper V1 仅支持 Windows 11 x64。"
    Quit
  ${EndIf}
  ${IfNot} ${AtLeastBuild} 22000
    MessageBox MB_ICONSTOP|MB_TOPMOST "当前 Windows 版本不受支持。AndroidDrviceHelper V1 仅支持 Windows 11 x64（系统内部版本 22000 及以上）。"
    Quit
  ${EndIf}
!macroend

!macro customInstall
  Push $0
  Push $1
  DetailPrint "正在安装 OPLUS 驱动（ADB、Fastboot、9008 COM），请允许 Windows 管理员授权…"
  ; Use native PowerShell from the 32-bit NSIS installer on Windows x64.
  StrCpy $1 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  IfFileExists "$1" +2 0
    StrCpy $1 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  nsExec::ExecToLog '"$1" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\tool\drivers\windows\automatic\install-drivers.ps1"'
  Pop $0
  ${If} $0 == 0
    DetailPrint "OPLUS 驱动安装流程已完成。"
  ${ElseIf} $0 == 3010
    SetRebootFlag true
    DetailPrint "驱动已安装；Windows 要求重启电脑后生效。"
    MessageBox MB_OK|MB_ICONINFORMATION "驱动已安装。请在方便时重启电脑，使驱动完全生效。" /SD IDOK
  ${Else}
    DetailPrint "驱动自动安装未完成（代码 $0）。"
    MessageBox MB_OK|MB_ICONEXCLAMATION "软件已安装，但驱动自动安装未完成（代码 $0）。请重新运行安装器并允许管理员授权。详细记录位于当前用户 LocalAppData 下的 AndroidDrviceHelper\driver-install.log。" /SD IDOK
  ${EndIf}
  Pop $1
  Pop $0
!macroend
