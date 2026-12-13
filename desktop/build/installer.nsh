; Custom source builds must use an independent application identifier.
!define REIGNIX_VC_RUNTIME_HELP "https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist/"
!include "FileFunc.nsh"
!include "LogicLib.nsh"
!include "StdUtils.nsh"

; The custom include can precede electron-builder's asynchronously generated
; !addplugindir. Expand executable plugin instructions only in customHeader,
; after all header includes/plugin paths and the UAC macros are established.
!macro customHeader
; The default NSIS templates overwrite links by filename. Our helper checks
; the exact target before creating, migrating or removing any shortcut.
!ifndef DO_NOT_CREATE_DESKTOP_SHORTCUT
!define DO_NOT_CREATE_DESKTOP_SHORTCUT
!endif
!ifndef DO_NOT_CREATE_START_MENU_SHORTCUT
!define DO_NOT_CREATE_START_MENU_SHORTCUT
!endif
!ifndef BUILD_UNINSTALLER
Var mobiShortcutSnapshot
Var mobiPreviousInstall
Var mobiCreateMissing
Var mobiVcReady
Var mobiVcInstalled
Var mobiVcExit
Var mobiVcOutput
Var mobiProfileToken
Var mobiProfileArgs
Var mobiProfileCount
Var mobiProfileIndex
Var mobiProfileLength
Var mobiProfilePrefix
Var mobiProfileChar
Var mobiProfileAlphabetIndex
Var mobiProfileAllowedChar
Var mobiSystemDrive
Var mobiPreferredInstall

; Called by the builder's mode setters only for a fresh, implicit path.
; Prefer the installer volume if suitable, then inspect the other fixed drives.
Function MobiConsiderInstallDrive
  Exch $0
  Push $1
  ${If} $0 != $mobiSystemDrive
    System::Call 'kernel32::GetDriveTypeW(w r0) i .r1'
    ${If} $1 == 3
      ${DriveSpace} "$0" "/D=F /S=M" $1
      ${If} $1 >= 2048
      ${AndIfNot} ${FileExists} "$0Programs\${APP_FILENAME}\*.*"
        StrCpy $mobiPreferredInstall "$0Programs\${APP_FILENAME}"
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Pop $1
  Pop $0
FunctionEnd

Function MobiPreferNonSystemInstall
  Push $0
  Push $1
  Push $2
  ; Respect a non-system location already selected by Windows.
  System::Call 'kernel32::GetWindowsDirectoryW(w .r0, i ${NSIS_MAX_STRLEN}) i .r1'
  ${If} $1 > 0
    StrCpy $mobiSystemDrive $0 3
    StrCpy $0 $INSTDIR 3
    ${If} $0 == $mobiSystemDrive
      StrCpy $mobiPreferredInstall ""
      StrCpy $0 $EXEDIR 3
      Push $0
      Call MobiConsiderInstallDrive
      StrCpy $1 0
      ${While} $1 < 26
        ${If} $mobiPreferredInstall != ""
          ${Break}
        ${EndIf}
        StrCpy $2 "ABCDEFGHIJKLMNOPQRSTUVWXYZ" 1 $1
        Push "$2:\"
        Call MobiConsiderInstallDrive
        IntOp $1 $1 + 1
      ${EndWhile}
      ${If} $mobiPreferredInstall != ""
        StrCpy $INSTDIR $mobiPreferredInstall
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; Carry only a bounded base64url path through the existing shell launch. Raw
; paths, quotes and command fragments never enter shortcut arguments.
Function MobiReadUpdateProfile
  StrCpy $mobiProfileToken ""
  ; NSIS strings may already be truncated at NSIS_MAX_STRLEN - 1. Inspect the
  ; original complete command line before stripping the executable or allowing
  ; the no-profile case, otherwise truncation could hide the profile flag.
  StrLen $mobiProfileLength $CMDLINE
  IntCmp $mobiProfileLength 1023 mobi_profile_invalid 0 mobi_profile_invalid
  ${GetParameters} $mobiProfileArgs
  StrLen $mobiProfileLength $mobiProfileArgs
  StrCpy $mobiProfileCount 0
  StrCpy $mobiProfileIndex 0
  mobi_profile_scan:
    IntCmp $mobiProfileIndex $mobiProfileLength mobi_profile_scanned 0 mobi_profile_scanned
    StrCpy $mobiProfilePrefix $mobiProfileArgs 13 $mobiProfileIndex
    ; GetOptions is case-insensitive; counting must use the same matching rule
    ; so a mixed-case duplicate cannot change the value that it extracts.
    StrCmp $mobiProfilePrefix "/MOBI_PROFILE" 0 mobi_profile_next
    IntOp $mobiProfileCount $mobiProfileCount + 1
    IntOp $mobiProfileAlphabetIndex $mobiProfileIndex + 13
    StrCpy $mobiProfileChar $mobiProfileArgs 1 $mobiProfileAlphabetIndex
    StrCmpS $mobiProfileChar "=" 0 mobi_profile_invalid
  mobi_profile_next:
    IntOp $mobiProfileIndex $mobiProfileIndex + 1
    Goto mobi_profile_scan
  mobi_profile_scanned:
    StrCmp $mobiProfileCount 0 mobi_profile_done
    StrCmp $mobiProfileCount 1 0 mobi_profile_invalid
    ${IfNot} ${isUpdated}
      Goto mobi_profile_invalid
    ${EndIf}
    ; Match the updater's conservative NSIS command-line cap. Refuse any
    ; possibly truncated parameter string rather than opening another profile.
    IntCmp $mobiProfileLength 1023 mobi_profile_invalid 0 mobi_profile_invalid
    ClearErrors
    ${GetOptions} $mobiProfileArgs "/MOBI_PROFILE=" $mobiProfileToken
    IfErrors mobi_profile_invalid
    StrLen $mobiProfileLength $mobiProfileToken
    IntCmp $mobiProfileLength 0 mobi_profile_invalid mobi_profile_invalid 0
    IntCmp $mobiProfileLength 768 0 0 mobi_profile_invalid
    StrCpy $mobiProfileIndex 0
  mobi_profile_token_loop:
    IntCmp $mobiProfileIndex $mobiProfileLength mobi_profile_done 0 mobi_profile_done
    StrCpy $mobiProfileChar $mobiProfileToken 1 $mobiProfileIndex
    StrCpy $mobiProfileAlphabetIndex 0
  mobi_profile_alphabet_loop:
    IntCmp $mobiProfileAlphabetIndex 64 mobi_profile_invalid 0 mobi_profile_invalid
    StrCpy $mobiProfileAllowedChar "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_" 1 $mobiProfileAlphabetIndex
    StrCmpS $mobiProfileChar $mobiProfileAllowedChar mobi_profile_char_ok
    IntOp $mobiProfileAlphabetIndex $mobiProfileAlphabetIndex + 1
    Goto mobi_profile_alphabet_loop
  mobi_profile_char_ok:
    IntOp $mobiProfileIndex $mobiProfileIndex + 1
    Goto mobi_profile_token_loop
  mobi_profile_invalid:
    MessageBox MB_OK|MB_ICONEXCLAMATION "独立资料目录更新参数无效或过长。安装已停止，未回退到默认资料目录。请使用原启动方式重新打开软件。" /SD IDOK
    SetErrorLevel 2
    Abort
  mobi_profile_done:
FunctionEnd

Function MobiCheckSpeechRuntime
  StrCpy $mobiVcReady "0"
  StrCpy $mobiVcInstalled "0"
  SetRegView 64
  ClearErrors
  ReadRegDWORD $mobiVcInstalled HKLM "SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64" "Installed"
  SetRegView lastused
  ${If} $mobiVcInstalled == "1"
    StrCpy $mobiVcReady "1"
  ${EndIf}
FunctionEnd

Function MobiShowSpeechRuntimeHelp
  ; Remove only this installation's old shortcuts to the bundled executable.
  nsExec::ExecToStack /TIMEOUT=30000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\mobi-migrate-shortcuts.ps1" -InstallDir "$INSTDIR" -PreviousInstallDir "$mobiPreviousInstall" -AppExe "$appExe" -DesktopDir "$DESKTOP" -ProgramsDir "$SMPROGRAMS" -RemoveRepairOnly'
  Pop $mobiVcExit
  Pop $mobiVcOutput
  ${If} $mobiVcExit != "0"
    DetailPrint "旧口播转写修复快捷方式未能清理。"
  ${EndIf}
  ; Never run binaries from an application directory during installation.
  ; The application's self-check tests the actual speech engine after launch.
  Call MobiCheckSpeechRuntime
  ${If} $mobiVcReady == "1"
    Return
  ${EndIf}
  DetailPrint "口播转写需要 Microsoft Visual C++ x64 运行库，可在软件环境自检打开 Microsoft 官方下载页。"
  MessageBox MB_YESNO|MB_ICONINFORMATION "离线口播转写需要安装 Microsoft Visual C++ x64 运行库。其他功能可继续使用。现在打开 Microsoft 官方下载页吗？" /SD IDNO IDNO mobi_vc_help_done
  ExecShell "open" "${REIGNIX_VC_RUNTIME_HELP}"
  mobi_vc_help_done:
FunctionEnd
!endif
!macroend

!macro customInit
  Call MobiReadUpdateProfile
  InitPluginsDir
  File /oname=$PLUGINSDIR\mobi-migrate-shortcuts.ps1 "${BUILD_RESOURCES_DIR}\migrate-shortcuts.ps1"
  StrCpy $mobiShortcutSnapshot "$PLUGINSDIR\reignix-shortcuts.json"
  StrCpy $mobiPreviousInstall "$INSTDIR"
  ; Capture owned shortcuts before the old-version uninstaller can remove them
  ; during the executable rename. A deleted shortcut is never recreated by an update.
  ${If} ${isUpdated}
    ; /D may already point at an empty new directory. Read the old registered
    ; installation before uninstallOldVersion clears it, not from the new EXE.
    ReadRegStr $mobiPreviousInstall SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${IfNot} ${FileExists} "$mobiPreviousInstall\REIGNIX.exe"
    ${AndIfNot} ${FileExists} "$mobiPreviousInstall\墨鲤.exe"
    ${AndIfNot} ${FileExists} "$mobiPreviousInstall\墨笔出海.exe"
    ${AndIfNot} ${FileExists} "$mobiPreviousInstall\生姜自媒体.exe"
      StrCpy $mobiPreviousInstall "$INSTDIR"
    ${EndIf}
    ${If} ${FileExists} "$mobiPreviousInstall\REIGNIX.exe"
    ${OrIf} ${FileExists} "$mobiPreviousInstall\墨鲤.exe"
    ${OrIf} ${FileExists} "$mobiPreviousInstall\墨笔出海.exe"
    ${OrIf} ${FileExists} "$mobiPreviousInstall\生姜自媒体.exe"
      nsExec::ExecToStack /TIMEOUT=30000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\mobi-migrate-shortcuts.ps1" -InstallDir "$INSTDIR" -PreviousInstallDir "$mobiPreviousInstall" -AppExe "$INSTDIR\${APP_EXECUTABLE_FILENAME}" -DesktopDir "$DESKTOP" -ProgramsDir "$SMPROGRAMS" -SnapshotFile "$mobiShortcutSnapshot" -CaptureOnly'
      Pop $mobiVcExit
      Pop $mobiVcOutput
      ${If} $mobiVcExit != "0"
        MessageBox MB_OK|MB_ICONEXCLAMATION "未能安全保留现有快捷方式，更新已停止，请重新运行安装包。" /SD IDOK
        SetErrorLevel 2
        Abort
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

!macro customInstall
  InitPluginsDir
  File /oname=$PLUGINSDIR\mobi-migrate-shortcuts.ps1 "${BUILD_RESOURCES_DIR}\migrate-shortcuts.ps1"
  ; Manual installation creates missing entries, auto-updates preserve deletion.
  StrCpy $mobiCreateMissing ""
  ${IfNot} ${isUpdated}
    StrCpy $mobiCreateMissing "-CreateMissing"
  ${EndIf}
  ; Read .lnk targets before migrating. Names alone never authorize removal.
  ${IfNot} ${isNoDesktopShortcut}
    nsExec::ExecToStack /TIMEOUT=30000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\mobi-migrate-shortcuts.ps1" -InstallDir "$INSTDIR" -PreviousInstallDir "$mobiPreviousInstall" -AppExe "$appExe" -DesktopDir "$DESKTOP" -ProgramsDir "$SMPROGRAMS" -NewStartMenuLink "$newStartMenuLink" -OldStartMenuLink "$oldStartMenuLink" -SnapshotFile "$mobiShortcutSnapshot" $mobiCreateMissing'
  ${Else}
    nsExec::ExecToStack /TIMEOUT=30000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\mobi-migrate-shortcuts.ps1" -InstallDir "$INSTDIR" -PreviousInstallDir "$mobiPreviousInstall" -AppExe "$appExe" -DesktopDir "$DESKTOP" -ProgramsDir "$SMPROGRAMS" -NewStartMenuLink "$newStartMenuLink" -OldStartMenuLink "$oldStartMenuLink" -SnapshotFile "$mobiShortcutSnapshot" $mobiCreateMissing -SkipDesktop'
  ${EndIf}
  Pop $mobiVcExit
  Pop $mobiVcOutput
  ${If} $mobiVcExit != "0"
    DetailPrint "旧快捷方式未全部迁移，已保留原文件：$mobiVcOutput"
  ${EndIf}
  ; Set the stable app ID only after checking the newly written exact target.
  nsExec::ExecToStack /TIMEOUT=30000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\mobi-migrate-shortcuts.ps1" -InstallDir "$INSTDIR" -AppExe "$appExe" -DesktopDir "$DESKTOP" -ProgramsDir "$SMPROGRAMS" -NewStartMenuLink "$newStartMenuLink" -VerifyLink "$newStartMenuLink"'
  Pop $mobiVcExit
  Pop $mobiVcOutput
  ${If} $mobiVcExit == "0"
    WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
    ClearErrors
  ${EndIf}
  ${IfNot} ${isNoDesktopShortcut}
    nsExec::ExecToStack /TIMEOUT=30000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\mobi-migrate-shortcuts.ps1" -InstallDir "$INSTDIR" -AppExe "$appExe" -DesktopDir "$DESKTOP" -ProgramsDir "$SMPROGRAMS" -VerifyLink "$newDesktopLink"'
    Pop $mobiVcExit
    Pop $mobiVcOutput
    ${If} $mobiVcExit == "0"
      WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
      ClearErrors
    ${EndIf}
  ${EndIf}
  ; A same-named foreign shortcut must never become the app launch target.
  StrCpy $launchLink "$appExe"
  Call MobiShowSpeechRuntimeHelp
  ${If} $mobiProfileToken != ""
    ; Do not change the user's permanent desktop/Start Menu shortcuts. The
    ; existing StartApp macro adds --updated and executes this temporary link.
    ClearErrors
    CreateShortCut "$PLUGINSDIR\mobi-profile-launch.lnk" "$appExe" "--mobi-profile=$mobiProfileToken" "$appExe" 0
    ${If} ${Errors}
      MessageBox MB_OK|MB_ICONEXCLAMATION "软件已更新，但独立资料目录启动入口未能创建。未启动默认资料目录，请使用原启动方式重新打开。" /SD IDOK
      SetErrorLevel 2
      Abort
    ${EndIf}
    StrCpy $launchLink "$PLUGINSDIR\mobi-profile-launch.lnk"
  ${EndIf}
  System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
!macroend

!macro customUnInstall
  InitPluginsDir
  File /oname=$PLUGINSDIR\mobi-migrate-shortcuts.ps1 "${BUILD_RESOURCES_DIR}\migrate-shortcuts.ps1"
  ; Only links whose target belongs to this installation can be removed.
  ${IfNot} ${isKeepShortcuts}
    nsExec::ExecToStack /TIMEOUT=30000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\mobi-migrate-shortcuts.ps1" -InstallDir "$INSTDIR" -AppExe "$INSTDIR\${APP_EXECUTABLE_FILENAME}" -DesktopDir "$DESKTOP" -ProgramsDir "$SMPROGRAMS" -NewStartMenuLink "$newStartMenuLink" -OldStartMenuLink "$oldStartMenuLink" -RemoveAppOnly'
    Pop $0
    Pop $1
  ${EndIf}
  nsExec::ExecToStack /TIMEOUT=30000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\mobi-migrate-shortcuts.ps1" -InstallDir "$INSTDIR" -AppExe "$INSTDIR\${APP_EXECUTABLE_FILENAME}" -DesktopDir "$DESKTOP" -ProgramsDir "$SMPROGRAMS" -RemoveRepairOnly'
  Pop $0
  Pop $1
!macroend
