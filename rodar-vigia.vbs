' Roda o vigia do botao "Atualizar agora" sem abrir janela (Agendador de Tarefas, a cada 1 minuto)
Set sh = CreateObject("WScript.Shell")
Set fs = CreateObject("Scripting.FileSystemObject")
sh.CurrentDirectory = "C:\pc-loja"
node = "node"
If fs.FileExists("C:\Program Files\nodejs\node.exe") Then node = """C:\Program Files\nodejs\node.exe"""
sh.Run "cmd /c " & node & " --env-file=config.env vigia.mjs > ultimo-vigia.txt 2>&1", 0, True
