// ============================================================
//  Robô de Mensagens iFood — versão 4 "por trás"
//  Roda dentro do programa Gestor de Pedidos, mas NÃO mexe na tela:
//  não clica, não abre pedido, não abre chat, não digita.
//   - Os pedidos são lidos da memória do próprio Gestor (a mesma lista
//     que ele usa para desenhar as colunas).
//   - As mensagens saem pela conexão de chat que o Gestor já mantém aberta.
//     Se o pedido ainda não tem chat, o robô pede ao iFood para criar o chat
//     já com a mensagem (é o mesmo que o Gestor faz na 1ª mensagem).
// ============================================================
(() => {
  const CFG = window.ROBO_CONFIG;
  const TAB_ID = Math.random().toString(36).slice(2);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const store = {
    get: (k) => new Promise((r) => chrome.storage.local.get(k, (v) => r(v[k]))),
    set: (k, v) => new Promise((r) => chrome.storage.local.set({ [k]: v }, r)),
  };
  const hoje = () => new Date().toLocaleDateString("sv-SE"); // AAAA-MM-DD
  // só manda "saiu para entrega" / "avaliação" se a mudança de situação foi há pouco
  const JANELA_MIN = 60;
  let ocupado = false, ocupadoDesde = 0;

  // ---------------- caixinha na tela (só informa; o trabalho é por trás) ----------------
  const painel = document.createElement("div");
  painel.style.cssText =
    "position:fixed;left:12px;bottom:34px;z-index:2147483647;background:#fff;border:2px solid #ea1d2c;" +
    "border-radius:10px;padding:8px 10px;font:12px Arial,sans-serif;color:#222;box-shadow:0 2px 8px #0003;max-width:300px";
  painel.innerHTML =
    '<div style="display:flex;gap:8px;align-items:center"><b>🤖 Robô de mensagens</b>' +
    '<span id="rb-status"></span><button id="rb-toggle" style="margin-left:auto;cursor:pointer"></button></div>' +
    '<div id="rb-info" style="margin-top:4px"></div><div id="rb-log" style="margin-top:4px;color:#555"></div>' +
    '<div style="margin-top:6px"><a href="#" id="rb-modo" style="color:#ea1d2c;font-size:11px"></a>' +
    ' · <a href="#" id="rb-cfg-aviso" style="color:#555;font-size:11px">Aviso no celular</a></div>' +
    '<div id="rb-form" style="display:none;margin-top:6px;border-top:1px solid #eee;padding-top:6px;font-size:11px">' +
    '<div>Avisar por: <select id="rb-canal"><option value="nenhum">Desligado</option>' +
    '<option value="whatsapp">WhatsApp</option><option value="telegram">Telegram</option></select></div>' +
    '<div class="rb-wa" style="margin-top:4px">Celular: <input id="rb-tel" placeholder="+5511999998888" style="width:130px"><br>' +
    'Apikey: <input id="rb-key" placeholder="ex: 123456" style="width:130px"></div>' +
    '<div class="rb-tg" style="margin-top:4px">Token: <input id="rb-tok" style="width:170px"><br>' +
    'Chat ID: <input id="rb-chat" style="width:130px"></div>' +
    '<div style="margin-top:6px"><button id="rb-salvar">Salvar</button> <button id="rb-teste-aviso">Testar</button></div></div>';
  document.documentElement.appendChild(painel);
  const $ = (id) => painel.querySelector(id);

  async function emTeste() {
    const real = await store.get("modoReal");
    return real === undefined ? CFG.modoTeste : !real;
  }

  async function atualizarPainel(ultimo) {
    const pausado = await store.get("pausado");
    const teste = await emTeste();
    const env = (await store.get("enviados")) || {};
    const n = Object.entries(env).filter(([k, v]) => k.endsWith(hoje()) && (teste ? v === 2 : v > 2)).length;
    $("#rb-status").textContent = pausado ? "⏸ PAUSADO" : teste ? "🧪 MODO TESTE" : "✅ LIGADO";
    $("#rb-toggle").textContent = pausado ? "Ligar" : "Pausar";
    $("#rb-info").textContent = (teste ? `Testes feitos hoje: ${n}` : `Mensagens enviadas hoje: ${n}`) + " · trabalha por trás";
    $("#rb-modo").textContent = teste ? "Ativar modo real (enviar de verdade)" : "Voltar para modo teste";
    if (ultimo) $("#rb-log").textContent = ultimo;
  }
  async function contarAoPainel() {
    chrome.runtime.sendMessage({ type: "definirPC", ligado: !(await store.get("pausado")), modo: (await emTeste()) ? "teste" : "real" });
  }
  $("#rb-toggle").onclick = async () => {
    await store.set("pausado", !(await store.get("pausado")));
    contarAoPainel();
    atualizarPainel();
  };
  chrome.storage.onChanged.addListener((mud) => {
    if (mud.pausado || mud.modoReal) atualizarPainel(mud.pausado ? (mud.pausado.newValue ? "Pausado pelo Painel." : "Ligado pelo Painel.") : "Modo trocado pelo Painel.");
  });
  function mostrarCampos() {
    const c = $("#rb-canal").value;
    painel.querySelectorAll(".rb-wa").forEach((e) => (e.style.display = c === "whatsapp" ? "" : "none"));
    painel.querySelectorAll(".rb-tg").forEach((e) => (e.style.display = c === "telegram" ? "" : "none"));
  }
  $("#rb-cfg-aviso").onclick = async (ev) => {
    ev.preventDefault();
    const f = $("#rb-form");
    if (f.style.display === "none") {
      const cfg = (await store.get("avisoConfig")) || {};
      $("#rb-canal").value = cfg.canal || "nenhum";
      $("#rb-tel").value = cfg.whatsappTelefone || "";
      $("#rb-key").value = cfg.whatsappApikey || "";
      $("#rb-tok").value = cfg.telegramToken || "";
      $("#rb-chat").value = cfg.telegramChatId || "";
      mostrarCampos();
      f.style.display = "";
    } else f.style.display = "none";
  };
  $("#rb-canal").onchange = mostrarCampos;
  $("#rb-salvar").onclick = async () => {
    await store.set("avisoConfig", {
      canal: $("#rb-canal").value,
      whatsappTelefone: $("#rb-tel").value.replace(/[^+\d]/g, ""),
      whatsappApikey: $("#rb-key").value.trim(),
      telegramToken: $("#rb-tok").value.trim(),
      telegramChatId: $("#rb-chat").value.trim(),
    });
    atualizarPainel("Aviso salvo. Clique em Testar para conferir.");
  };
  $("#rb-teste-aviso").onclick = (ev) => {
    ev.preventDefault();
    atualizarPainel("Enviando aviso de teste…");
    chrome.runtime.sendMessage({ type: "testeAviso" }, (r) =>
      atualizarPainel(r && r.ok ? "✅ Aviso de teste enviado. Confira o celular." : "⚠️ Aviso não saiu: " + ((r && r.error) || "erro"))
    );
  };
  $("#rb-modo").onclick = async (ev) => {
    ev.preventDefault();
    const teste = await emTeste();
    if (teste && !window.confirm("Ativar o modo real? A partir de agora o robô vai ENVIAR as mensagens para os clientes.")) return;
    await store.set("modoReal", teste);
    contarAoPainel();
    atualizarPainel(teste ? "Modo real ativado." : "Voltou para modo teste.");
  };

  const bg = (msg) => new Promise((r) => chrome.runtime.sendMessage(msg, (res) => r(res || { ok: false })));

  // ---------------- ler a memória do Gestor (sem tocar na tela) ----------------
  const ehPedido = (o) => o && typeof o === "object" && typeof o.id === "string" && typeof o.displayId === "string" &&
    o.currentStatus && typeof o.currentStatus.value === "string" && o.merchant && typeof o.merchant.id === "string";
  const ehChat = (o) => o && typeof o === "object" && o.groupChannel && typeof o.groupChannel.getChannel === "function" && o.currentUser;

  function raizReact() {
    for (const el of [document.getElementById("root"), document.body && document.body.firstElementChild]) {
      if (!el) continue;
      const k = Object.keys(el).find((x) => x.startsWith("__reactContainer"));
      if (k) return el[k];
    }
    return null;
  }

  // percorre a memória das telas e junta: todos os pedidos (por id) e a conexão de chat
  function varrer() {
    const pedidos = new Map();
    const agrupados = new Map(); // pedidos agrupados (cartão azul "agrupado"): ficam em outro lugar da memória
    let chat = null;
    const vistos = new Set();
    const guardar = (o) => {
      const atual = pedidos.get(o.id);
      const t = (x) => Date.parse(x.currentStatus.createdAt || "") || 0;
      if (!atual || t(o) > t(atual)) pedidos.set(o.id, o);
    };
    function olhar(v, prof) {
      if (!v || typeof v !== "object" || vistos.has(v) || prof > 5) return;
      vistos.add(v);
      if (v instanceof Node || v.$$typeof || v === window) return;
      if (ehPedido(v)) { guardar(v); return; }
      if (ehChat(v)) { if (!chat || (v.connectionState === "OPEN" && chat.connectionState !== "OPEN")) chat = v; return; }
      if (Array.isArray(v)) { for (let i = 0; i < v.length && i < 600; i++) olhar(v[i], prof + 1); return; }
      const ks = Object.keys(v);
      for (let i = 0; i < ks.length && i < 60; i++) { try { olhar(v[ks[i]], prof + 1); } catch (e) {} }
    }
    const raiz = raizReact();
    const pilha = raiz ? [raiz] : [];
    let n = 0;
    while (pilha.length && n < 50000) {
      const f = pilha.pop(); n++;
      let st = f.memoizedState, i = 0;
      while (st && typeof st === "object" && i < 40) { olhar(st.memoizedState, 0); st = st.next; i++; }
      const p = f.memoizedProps;
      if (p && typeof p === "object") {
        if (p.value) olhar(p.value, 0);
        if (p.order) olhar(p.order, 0);
        if (ehPedido(p.groupedOrder)) agrupados.set(p.groupedOrder.id, p.groupedOrder);
      }
      if (f.child) pilha.push(f.child);
      if (f.sibling) pilha.push(f.sibling);
    }
    return { pedidos, chat, agrupados };
  }
  // todos os pedidos: os da lista + os agrupados (o da lista vale quando aparece nos dois)
  const todosPedidos = (v) => new Map([...v.agrupados, ...v.pedidos]);

  // ---------------- cronômetro dos cartões (só leitura do texto da tela) ----------------
  function secao(titulo) {
    for (const lane of document.querySelectorAll('[data-testid^="lane--"]')) {
      const h3 = [...lane.querySelectorAll("h3")].find((h) => h.textContent.trim() === titulo);
      if (!h3) continue;
      let s = h3;
      while (s.parentElement && s.parentElement !== lane && s.parentElement.querySelectorAll("h3").length === 1) s = s.parentElement;
      return s;
    }
    return null;
  }
  // minutos que faltam no cronômetro do card (negativo = atrasado); null se não der para ler
  function minutosRestantes(card) {
    const t = card.innerText.replace(/\s+/g, " ");
    if (/\bhá\s*\d/i.test(t)) return null;
    const atraso = /atraso/i.test(t);
    const m = t.match(/(?:(\d+)\s*h\s*)?(\d+)\s*min/i);
    if (!m) return null;
    const total = (parseInt(m[1] || "0", 10) * 60) + parseInt(m[2], 10);
    return atraso ? -total : total;
  }
  // id do pedido de um cartão, lido da memória do cartão (sem clicar)
  function idDoCartao(card) {
    const k = Object.keys(card).find((x) => x.startsWith("__reactFiber"));
    let f = k && card[k];
    for (let i = 0; f && i < 10; i++, f = f.return) {
      const p = f.memoizedProps;
      if (p && ehPedido(p.order)) return p.order.id;
      if (p && ehPedido(p.groupedOrder)) return p.groupedOrder.id; // cartão agrupado
    }
    return null;
  }
  function cronometros() {
    const r = new Map();
    for (const titulo of ["Em preparo", "Pronto"]) {
      const s = secao(titulo);
      if (!s) continue;
      for (const card of s.querySelectorAll('[data-testid="card"]')) {
        const id = idDoCartao(card), min = minutosRestantes(card);
        if (id && min !== null) r.set(id, min);
      }
    }
    return r;
  }

  // ---------------- pedidos em preparo (para o Painel) ----------------
  // Conta, por loja, os pedidos que estão na coluna "Em preparo" do Gestor (situação CONFIRMED).
  // Agendado que ainda não começou a ser preparado não entra.
  const quando = (x) => (typeof x === "number" ? x : Date.parse((x && x.__value) || x || "") || 0);
  // Também manda a lista (número, nome curto como no cartão "Felipe O." e o horário-limite da entrega),
  // para o Painel mostrar o tempo de cada pedido igual ao Gestor. Nada de telefone ou endereço.
  const nomeCurto = (n) => {
    const p = String(n || "").trim().split(/\s+/).filter(Boolean);
    if (!p.length) return "";
    const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
    return (cap(p[0]) + (p.length > 1 ? " " + p[p.length - 1].charAt(0).toUpperCase() + "." : "")).slice(0, 30);
  };
  const isoDe = (x) => { const t = quando(x); return t ? new Date(t).toISOString() : null; };
  function contarPreparo(pedidos, agrupados) {
    const agora = Date.now(), r = {};
    for (const o of pedidos.values()) {
      if (o.isTest || o.currentStatus.value !== "CONFIRMED") continue;
      const ini = quando(o.preparationStartDateTime);
      if (o.isScheduled && ini > agora) continue;
      const L = r[o.merchant.id] || (r[o.merchant.id] = { n: 0, desde: 0, pedidos: [] });
      L.n++;
      const t = quando(o.createdAt) || ini;
      if (t && (!L.desde || t < L.desde)) L.desde = t;
      if (L.pedidos.length < 60) L.pedidos.push({
        p: String(o.displayId), c: nomeCurto(o.customer && o.customer.name),
        prazo: isoDe(o.delivery && o.delivery.deliveryDateTime), desde: isoDe(o.createdAt) || isoDe(o.preparationStartDateTime),
        ag: !!(agrupados && agrupados.has(o.id)), quem: String((o.delivery && o.delivery.deliveredBy) || ""),
      });
    }
    return r;
  }

  function primeiroNome(n) {
    const p = (n || "").trim().split(/\s+/)[0] || "";
    if (!p || p.length < 2) return "cliente";
    return p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
  }
  const lojaDe = (o) => String((o.merchant && o.merchant.name) || "").trim();
  const chave = (o, tipo) => `${lojaDe(o)}|${o.displayId}|${tipo}|${hoje()}`;
  const recente = (o) => Date.now() - (Date.parse(o.currentStatus.createdAt || "") || 0) < JANELA_MIN * 60000;

  function montarTarefas(pedidos, crono) {
    const limiteQuase = CFG.minutosQuasePronto ?? 5;
    const t = [];
    for (const o of pedidos.values()) {
      if (o.isTest) continue;
      const s = o.currentStatus.value;
      if (s === "CANCELLED" || s === "CANCELLATION_REQUESTED") continue;
      if (CFG.mensagemQuasePronto && crono.has(o.id) && crono.get(o.id) <= limiteQuase &&
          !["DISPATCHED", "CONCLUDED"].includes(s)) t.push({ o, tipo: "quase" });
      if (s === "DISPATCHED" && recente(o)) t.push({ o, tipo: "rota" });
      if (s === "CONCLUDED" && recente(o)) t.push({ o, tipo: "final" });
    }
    return t;
  }

  // ---------------- enviar uma mensagem (por trás) ----------------
  const urlDoChat = (o) => `sendbird_gc_cm_${o.id}_${o.merchant.id}`;
  const comLimite = (p, ms, msg) => Promise.race([p, new Promise((_, erro) => setTimeout(() => erro(new Error(msg)), ms))]);

  async function acharCanal(chat, url) {
    try { return await comLimite(chat.groupChannel.getChannel(url), 15000, "o chat do iFood não respondeu"); }
    catch (e) {
      if (e && (e.code === 400201 || /not found|não encontrad/i.test(String(e.message)))) return null; // pedido ainda sem chat
      throw e;
    }
  }
  async function jaEnviada(canal, texto) {
    const q = canal.createPreviousMessageListQuery({ limit: 20 });
    const msgs = await comLimite(q.load(), 15000, "o chat do iFood não respondeu");
    return msgs.some((m) => typeof m.message === "string" && m.message.trim() === texto.trim());
  }

  function textoDe(o, tipo) {
    const modelo = tipo === "rota" ? CFG.mensagemEmRota : tipo === "quase" ? CFG.mensagemQuasePronto : CFG.mensagemFinalizado;
    return modelo.replace(/\{nome\}/g, primeiroNome(o.customer && o.customer.name)).replace(/\{loja\}/g, lojaDe(o));
  }

  async function enviar(o, tipo, chat, teste) {
    const texto = textoDe(o, tipo);
    if (!chat) throw new Error("conexão de chat do Gestor não encontrada");
    if (chat.connectionState !== "OPEN") throw new Error("chat do Gestor desconectado");
    const url = urlDoChat(o);
    let canal = await acharCanal(chat, url);
    if (teste) return canal ? "chat já existe" : "chat seria criado";
    if (canal && (await jaEnviada(canal, texto))) return "já estava no chat";
    if (canal) {
      await comLimite(new Promise((ok, erro) => {
        canal.sendUserMessage({ message: texto }).onSucceeded(ok).onFailed((e) => erro(new Error("o iFood recusou: " + ((e && e.message) || e))));
      }), 20000, "o iFood não confirmou a mensagem");
      return "enviada";
    }
    // pedido ainda sem chat: o iFood cria o chat já com a mensagem
    const r = await bg({ type: "criarChat", pedido: o.id, cliente: o.customer && o.customer.id, texto });
    if (!r.ok) throw new Error(r.error || "não consegui criar o chat");
    for (let i = 0; i < 6; i++) {
      await sleep(2500);
      canal = await acharCanal(chat, url);
      if (canal && (await jaEnviada(canal, texto))) return "enviada (chat novo)";
    }
    throw new Error("o chat foi criado, mas a mensagem ainda não apareceu");
  }

  // simulação (para conferir sem enviar nada): window.__roboSimular()
  window.__roboSimular = async () => {
    const v = varrer(), chat = v.chat, pedidos = todosPedidos(v);
    const crono = cronometros();
    const env = (await store.get("enviados")) || {};
    const tarefas = [];
    for (const { o, tipo } of montarTarefas(pedidos, crono)) {
      let canal = "?";
      try { const c = chat && (await acharCanal(chat, urlDoChat(o))); canal = !c ? "sem chat" : (await jaEnviada(c, textoDe(o, tipo))) ? "chat, msg já lá" : "chat, msg não"; } catch (e) { canal = "erro: " + e.message; }
      tarefas.push({ pedido: o.displayId, loja: lojaDe(o), tipo, situacao: o.currentStatus.value, jaFeito: env[chave(o, tipo)] ?? null, canal });
    }
    return JSON.stringify({ pedidos: pedidos.size, chat: chat ? chat.connectionState : null, cronometros: [...crono.values()], tarefas });
  };

  // ---------------- ciclo principal ----------------
  async function ciclo() {
    // trava de segurança: um ciclo nunca segura o robô por mais de 5 min
    if (ocupado && Date.now() - ocupadoDesde < 5 * 60000) return;
    ocupado = true; ocupadoDesde = Date.now();
    try {
      const naTela = location.hash.startsWith("#/home/order-display");
      if (naTela) await store.set("vivo", Date.now()); // Painel: tela do Gestor aberta
      const vista = naTela ? varrer() : null;
      // quantos pedidos em preparo (vale mesmo com o robô pausado: é só leitura)
      // só conta com a coluna "Em preparo" já desenhada (logo depois de abrir, a lista ainda está vazia)
      if (vista && document.querySelector('[data-testid="lane--preparation"]'))
        chrome.runtime.sendMessage({ type: "preparo", lojas: contarPreparo(todosPedidos(vista), vista.agrupados) });
      if (await store.get("pausado")) {
        const b = (await store.get("batida")) || {};
        if (!b.pausado) await store.set("batida", { ts: b.ts || 0, pausado: true });
        return atualizarPainel();
      }
      const v = vista || varrer(), chat = v.chat, pedidos = todosPedidos(v);
      if (!pedidos.size) return atualizarPainel("Aguardando a lista de pedidos do Gestor…");
      await store.set("batida", { ts: Date.now(), pausado: false }); // sinal de vida para o vigia
      if (!chat) return atualizarPainel("Aguardando a conexão de chat do Gestor…");

      const enviados = (await store.get("enviados")) || {};
      const tarefas = montarTarefas(pedidos, cronometros()).filter(({ o, tipo }) => !enviados[chave(o, tipo)]);

      // 1ª vez nesta versão: não manda para o que já estava acontecendo
      if (!(await store.get("v4"))) {
        tarefas.forEach(({ o, tipo }) => (enviados[chave(o, tipo)] = 1)); // 1 = só marcado, não enviado
        await store.set("enviados", enviados);
        await store.set("inicializado", true);
        await store.set("v4", true);
        return atualizarPainel("Robô (por trás) iniciado. Vai agir nos próximos pedidos.");
      }

      for (const { o, tipo } of tarefas) {
        const nomeTipo = tipo === "rota" ? "saiu p/ entrega" : tipo === "quase" ? "quase pronto" : "avaliação";
        const tipoReg = tipo === "final" ? "avaliacao" : tipo;
        const eraTeste = await emTeste();
        try {
          await enviar(o, tipo, chat, eraTeste);
          enviados[chave(o, tipo)] = eraTeste ? 2 : Date.now(); // 2 = teste, data = envio real
          await store.set("enviados", enviados);
          chrome.runtime.sendMessage({ type: "registrar", pedido: o.displayId, loja: lojaDe(o), tipo: tipoReg, modo: eraTeste ? "teste" : "real", ok: true });
          await atualizarPainel(`${eraTeste ? "🧪 Teste OK" : "✅ Enviada"}: #${o.displayId} ${primeiroNome(o.customer && o.customer.name)} (${nomeTipo})`);
        } catch (e) {
          await atualizarPainel(`⚠️ #${o.displayId}: ${e.message}. Tento de novo depois.`);
          const kT = "tent|" + chave(o, tipo);
          const n = ((await store.get(kT)) || 0) + 1;
          await store.set(kT, n);
          if (n === 1) chrome.runtime.sendMessage({ type: "registrar", pedido: o.displayId, loja: lojaDe(o), tipo: tipoReg, modo: eraTeste ? "teste" : "real", ok: false, erro: e.message });
          if (n >= 6) { enviados[chave(o, tipo)] = -1; await store.set("enviados", enviados); }
        }
        await sleep(1000);
      }

      // limpa registros com mais de 3 dias
      const dLim = new Date(Date.now() - 3 * 86400000).toLocaleDateString("sv-SE");
      for (const k of Object.keys(enviados)) if (k.slice(-10) < dLim) delete enviados[k];
      await store.set("enviados", enviados);
      atualizarPainel();
    } catch (e) {
      atualizarPainel("⚠️ " + e.message);
    } finally {
      ocupado = false;
    }
  }

  atualizarPainel("Iniciando…");
  setTimeout(ciclo, 5000);
  setInterval(ciclo, (CFG.intervaloSegundos || 15) * 1000);
})();
