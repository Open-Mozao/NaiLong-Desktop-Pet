; S6：卸载时清理开机自启与本地数据。
; autostart 插件把值名写成应用名（Cargo package name），同时兼容中文产品名。
!macro NSIS_HOOK_PREUNINSTALL
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "nailong-pet"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "奶龙桌宠"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "nailong-pet"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "奶龙桌宠"
!macroend

; 默认清理本地设置与 WebView2 数据；README 已说明卸载会清除这些数据。
!macro NSIS_HOOK_POSTUNINSTALL
  RMDir /r "$APPDATA\com.nailong.pet"
  RMDir /r "$LOCALAPPDATA\com.nailong.pet"
!macroend
