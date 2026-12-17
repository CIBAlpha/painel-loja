' Roda os Agentes da Loja sem abrir janela (Agendador de Tarefas "Agentes Loja", a cada 10 minutos)
Set sh = CreateObject("WScript.Shell")
Set fs = CreateObject("Scripting.FileSystemObject")
sh.CurrentDirectory = "C:\pc-loja"
node = "node"
If fs.FileExists("C:\Program Files\nodejs\node.exe") Then node = """C:\Program Files\nodejs\node.exe"""
sh.Run "cmd /c " & node & " agentes.mjs > ultimo-agentes.txt 2>&1", 0, True
