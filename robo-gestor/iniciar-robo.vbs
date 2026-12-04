' Liga o Robo de Mensagens (programa Gestor de Pedidos) sem abrir janela.
' Chamado pelo Agendador de Tarefas a cada 5 min: se o robo ja estiver rodando, nao faz nada.
Set sh = CreateObject("WScript.Shell")
Set fs = CreateObject("Scripting.FileSystemObject")
sh.CurrentDirectory = "C:\pc-loja\robo-gestor"
node = "node"
If fs.FileExists("C:\Program Files\nodejs\node.exe") Then node = """C:\Program Files\nodejs\node.exe"""
sh.Run "cmd /c " & node & " robo-gestor.mjs > saida.txt 2>&1", 0, False
