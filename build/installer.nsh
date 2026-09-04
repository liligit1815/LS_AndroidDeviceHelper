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
