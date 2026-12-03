' Desktop pet launcher. Double-click to start (no console window).
' ASCII-only on purpose: Windows Script Host reads .vbs as ANSI unless it sees
' a UTF-16 BOM, so non-ASCII text here breaks with error 800A0408.
'
' Diagnostics, because a hidden launch that dies leaves nothing behind:
'   launcher.log      resolved folder, exact command, exit code
'   start-output.log  whatever node/Electron printed (Chromium FATAL lines
'                     end up here; the shell redirect avoids pipes, which some
'                     sandboxes deny)
Option Explicit

Dim sh, fso, here, up, baseDir, nodeExe, inner, cmd, code

Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

here = fso.GetParentFolderName(WScript.ScriptFullName)
up = fso.GetParentFolderName(here)

' Find the project folder even if this launcher was copied to the Desktop or
' moved somewhere else. VBScript will not coerce a string to a condition, so
' every check compares against "".
baseDir = FindBase(here)
If baseDir = "" Then baseDir = FindBase(up)
If baseDir = "" Then baseDir = FindBase("E:\zhuochong")

If baseDir = "" Then
  MsgBox "Cannot find scripts\start.js." & vbCrLf & vbCrLf & _
         "Looked in:" & vbCrLf & _
         "  " & here & vbCrLf & _
         "  " & up & vbCrLf & _
         "  E:\zhuochong", 16, "Desktop Pet"
  WScript.Quit 1
End If

sh.CurrentDirectory = baseDir

nodeExe = "node"
If fso.FileExists("E:\nodejs\node.exe") Then
  nodeExe = """" & "E:\nodejs\node.exe" & """"
End If

inner = nodeExe & " """ & baseDir & "\scripts\start.js"""
cmd = "cmd /c """ & inner & " > """ & baseDir & "\start-output.log"" 2>&1"""

WriteLog "---- launch " & Now & " ----"
WriteLog "  here    = " & here
WriteLog "  baseDir = " & baseDir
WriteLog "  cmd     = " & cmd

On Error Resume Next
code = sh.Run(cmd, 0, True)
If Err.Number <> 0 Then
  WriteLog "  Run failed: " & Err.Number & " " & Err.Description
  MsgBox "Failed to run node." & vbCrLf & vbCrLf & Err.Description, 16, "Desktop Pet"
  WScript.Quit 1
End If
On Error Goto 0

WriteLog "  exit code = " & code

' Writes one line to launcher.log next to the pet.
Sub WriteLog(text)
  On Error Resume Next
  Dim f
  Set f = fso.OpenTextFile(baseDir & "\launcher.log", 8, True)
  If Err.Number = 0 Then
    f.WriteLine text
    f.Close
  End If
  On Error Goto 0
End Sub

' Returns the folder if it contains scripts\start.js, otherwise "".
Function FindBase(folder)
  FindBase = ""
  If folder = "" Then Exit Function
  If fso.FileExists(folder & "\scripts\start.js") Then
    FindBase = folder
  End If
End Function
