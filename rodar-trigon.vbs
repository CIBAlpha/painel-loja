' Roda o robo dos Indicadores do TrigON sem abrir janela (usado pelo Agendador de Tarefas)
' Uso: wscript rodar-trigon.vbs rotina   (8h)   |   wscript rodar-trigon.vbs rebusca   (9h-13h)
Set sh = CreateObject("WScript.Shell")
Set fs = CreateObject("Scripting.FileSystemObject")
sh.CurrentDirectory = "C:\pc-loja"
modo = "rotina"
If WScript.Arguments.Count > 0 Then modo = WScript.Arguments(0)
If modo <> "rotina" And modo <> "rebusca" And modo <> "manual" Then modo = "rotina"
node = "node"
If fs.FileExists("C:\Program Files\nodejs\node.exe") Then node = """C:\Program Files\nodejs\node.exe"""
sh.Run "cmd /c " & node & " --env-file=config.env --env-file=trigon.env trigon.mjs " & modo & " >> trigon-log.txt 2>&1", 0, True
