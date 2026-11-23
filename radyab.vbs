' Starts Radyab out of sight: no console window; Chrome stays off the screen (it comes forward
' only when you are needed). The panel is at http://127.0.0.1:4777 in your own browser.
' What the bot prints goes to data\bot.log. Starting it twice does nothing (it is already running).
' The folder carries its own Node.js and ffmpeg in runtime\ (the portable copy); without them, the
' ones installed on Windows are used. It runs boot.js, the watchdog that starts the bot and puts in
' remote updates (see boot.js and src/updater.js).
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir
If Not fso.FolderExists(dir & "\data") Then fso.CreateFolder(dir & "\data")
node = "node"
If fso.FileExists(dir & "\runtime\node.exe") Then node = """" & dir & "\runtime\node.exe"""
sh.Run "cmd /c chcp 65001 >nul & set ""PATH=" & dir & "\runtime;%PATH%"" & " & node & " boot.js >> data\bot.log 2>&1", 0, False
