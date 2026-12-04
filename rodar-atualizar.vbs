' Roda o atualizador dos robos sem abrir janela (Agendador de Tarefas, todo dia as 4h)
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = "C:\pc-loja"
sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""C:\pc-loja\atualizar.ps1""", 0, True
