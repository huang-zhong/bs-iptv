' Launcher for the scheduled task: wscript is a GUI host, so the whole process
' tree has no console window. A console window owned by the task engine can be
' closed by session switches / window station changes, which delivers
' CTRL_CLOSE to every child (node exits with 0xC000013A halfway through a run).
'
' Usage: wscript.exe run-sync-hidden.vbs "<full command line>"
If WScript.Arguments.Count = 0 Then WScript.Quit 2
Dim fso, sh, root
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
sh.CurrentDirectory = root
sh.Run WScript.Arguments(0), 0, True