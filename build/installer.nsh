; LaunchPad NSIS 定制脚本
; 行为区分：
; - 安装模式：始终默认“仅为我安装”（per-user），跳过“为哪位用户安装”选择页。
; - 首次安装：保留目录选择页 → 安装进度 → 完成页，完成页默认不勾选“运行 LaunchPad”。
; - 更新（检测到已安装旧版本）：跳过许可/目录/完成页，直接进入安装进度界面，
;   在原安装路径上更新，装完自动结束，不启动应用；
;   用户数据（LaunchPadData / userData / 注册表配置）始终保留。

; 旧卸载器会清空安装目录。先备份到安装目录之外，完成安装后恢复；备份留在本地。
!macro customHeader
 !include "getProcessInfo.nsh"
 Var pid
 !ifndef BUILD_UNINSTALLER
  Var launchpadPreviousInstall
  Var launchpadPreservedRoot

  Function launchpadCheckAndPreserve
    !insertmacro _CHECK_APP_RUNNING
    Call launchpadPreserveLocalData
  FunctionEnd

  Function launchpadPreserveLocalData
    ReadRegStr $launchpadPreviousInstall SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${if} $launchpadPreviousInstall == ""
      StrCpy $launchpadPreviousInstall $INSTDIR
    ${endif}
    StrCpy $launchpadPreservedRoot ""
    ${if} ${FileExists} "$launchpadPreviousInstall\models\*.*"
    ${orIf} ${FileExists} "$launchpadPreviousInstall\LaunchPadData\*.*"
      StrCpy $R8 0
      launchpadBackupName:
        StrCpy $launchpadPreservedRoot "$launchpadPreviousInstall.local-backup-${VERSION}-$R8"
        IntOp $R8 $R8 + 1
        IfFileExists "$launchpadPreservedRoot" launchpadBackupName
      CreateDirectory "$launchpadPreservedRoot"
      ClearErrors
      ${if} ${FileExists} "$launchpadPreviousInstall\models\*.*"
        CopyFiles /SILENT "$launchpadPreviousInstall\models" "$launchpadPreservedRoot"
        IfErrors launchpadBackupFailed
      ${endif}
      ${if} ${FileExists} "$launchpadPreviousInstall\LaunchPadData\*.*"
        CopyFiles /SILENT "$launchpadPreviousInstall\LaunchPadData" "$launchpadPreservedRoot"
        IfErrors launchpadBackupFailed
      ${endif}
    ${endif}
    Return
    launchpadBackupFailed:
      MessageBox MB_OK|MB_ICONSTOP "Could not back up local data. Installation stopped; original files are unchanged."
      Abort
  FunctionEnd

  Function launchpadRestoreLocalData
    ${if} $launchpadPreservedRoot != ""
      ClearErrors
      CopyFiles /SILENT "$launchpadPreservedRoot\*.*" "$INSTDIR"
      ${if} ${Errors}
        MessageBox MB_OK|MB_ICONSTOP "Could not restore local data. Your backup is at: $launchpadPreservedRoot"
        Abort
      ${endif}
    ${endif}
  FunctionEnd
 !endif
!macroend

!macro customCheckAppRunning
  !ifdef BUILD_UNINSTALLER
    !insertmacro _CHECK_APP_RUNNING
  !else
    Call launchpadCheckAndPreserve
  !endif
!macroend

; 提权后的安装进程会跳过 installSection 的 CHECK_APP_RUNNING，必须在它自己的初始化中备份。
!macro customInit
  ${if} ${UAC_IsInnerInstance}
    !insertmacro CHECK_APP_RUNNING
  ${endif}
!macroend

; 强制“仅为我安装”，跳过安装模式选择页（被 multiUserUi.nsh 的 pre 回调调用）。
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

; 完成页：更新时整体跳过；首次安装显示完成页但默认不运行应用。
!macro customFinishPage
  Function StartApp
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endif}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd

  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  ; 首次安装也默认不勾选“运行 LaunchPad”。
  !define MUI_FINISHPAGE_RUN_NOTCHECKED
  ; 提前展开接口宏，声明 $mui.FinishPage.Run 变量（宏有守卫，可重复调用）。
  !insertmacro MUI_FINISHPAGE_INTERFACE

  Function launchpadFinishPre
    ; 更新时跳过整个完成页：安装进度结束后直接结束，无任何向导页。
    ${if} ${isUpdated}
      Abort
    ${endif}
  FunctionEnd

  !define MUI_PAGE_CUSTOMFUNCTION_PRE launchpadFinishPre
  !insertmacro MUI_PAGE_FINISH
!macroend

; 安装完成后不删除任何用户数据（升级/覆盖安装保留工作空间与设置）；
; 更新（覆盖安装）完成后自动启动应用；首次安装不自动启动。
!macro customInstall
  Call launchpadRestoreLocalData
  ${if} ${isUpdated}
    Exec '"$INSTDIR\LaunchPad.exe"'
  ${endif}
!macroend

; 卸载时保留用户数据。
!macro customUnInstall
!macroend
