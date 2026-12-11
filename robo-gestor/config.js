// ============================================================
//  CONFIGURAÇÃO DO ROBÔ — pode editar os textos abaixo
//  {nome} = primeiro nome do cliente   {loja} = nome da loja
// ============================================================
window.ROBO_CONFIG = {
  // true  = MODO TESTE: digita a mensagem mas NÃO envia (apaga depois)
  // false = MODO REAL: envia de verdade para o cliente
  modoTeste: true,

  // enviada quando o cronômetro do pedido chega a X minutos e ele ainda não saiu
  // (para desligar esta mensagem, deixe o texto vazio: "")
  mensagemQuasePronto:
    "{nome}, seu pedido está nos últimos detalhes aqui na cozinha! 👨‍🍳 Em instantes ele sai para entrega. Obrigado pela preferência! {loja} 🥢",
  minutosQuasePronto: 5,

  mensagemEmRota:
    "Seu pedido saiu para entrega, {nome}! 🛵 Obrigado por escolher o {loja} 🥡",

  // enviada logo em seguida, no mesmo chat (para desligar, deixe vazio: "")
  mensagemEmRota2:
    "Fique de olho aqui no chat do iFood, {nome}! 👀 Se o entregador não conseguir falar com você quando chegar, avisamos por aqui. 📲",

  mensagemFinalizado:
    "Oi, {nome}! Tudo certo com seu pedido? 😊 Se gostou, sua avaliação no iFood ajuda demais a nossa loja ⭐ E se algo não saiu como esperado, fale com a gente pelo chat do pedido no iFood, que a gente resolve! {loja} 🥡",

  // de quanto em quanto tempo o robô olha a tela (segundos)
  intervaloSegundos: 15
};
