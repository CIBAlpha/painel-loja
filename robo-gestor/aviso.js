// ============================================================
//  AVISO DE ROBÔ PARADO — configure aqui por onde quer ser avisado
// ============================================================
self.AVISO_CONFIG = {
  // "whatsapp", "telegram" ou "nenhum"
  canal: "nenhum",

  // --- WhatsApp (pelo CallMeBot) ---
  whatsappTelefone: "",   // seu celular com +55 e DDD, ex: "+5511999998888"
  whatsappApikey: "",     // o número que o CallMeBot te mandou no WhatsApp

  // --- Telegram ---
  telegramToken: "",      // o "token" que o BotFather te deu
  telegramChatId: "",     // o seu número de conversa (eu te ajudo a achar)

  // horário em que o robô deveria estar funcionando (fora disso não avisa)
  horaInicio: "11:00",
  horaFim: "23:00",

  // depois de quantos minutos parado ele avisa
  minutosParado: 10
};
