// ============================================================
//  Robô de Mensagens iFood — roda dentro do Gestor de Pedidos web
// ============================================================
(() => {
  const CFG = window.ROBO_CONFIG;
  const LANE = '[data-testid="lane--ready-enRoute-finish"]';
  // ícone de chat DO PEDIDO (o do topo da tela é outro: ..._HEADER_ENTRY_POINT)
  const CHAT_ENTRY = '[data-test-id="CONSUMER_CHAT_REBORN_MESSAGING_ORDER_DETAILS_ENTRY_POINT"]';
  const CHAT_BOX = 'textarea[aria-label="Campo de mensagem"]';
  const TAB_ID = Math.random().toString(36).slice(2);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const store = {
    get: (k) => new Promise((r) => chrome.storage.local.get(k, (v) => r(v[k]))),
    set: (k, v) => new Promise((r) => chrome.storage.local.set({ [k]: v }, r)),
  };
  const hoje = () => new Date().toLocaleDateString("sv-SE"); // AAAA-MM-DD
  let ocupado = false;

  // ---------------- painel na tela ----------------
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

  // modo real/teste fica guardado no Chrome (botão na caixinha)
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
    $("#rb-info").textContent = teste ? `Testes feitos hoje: ${n}` : `Mensagens enviadas hoje: ${n}`;
    $("#rb-modo").textContent = teste ? "Ativar modo real (enviar de verdade)" : "Voltar para modo teste";
    if (ultimo) $("#rb-log").textContent = ultimo;
  }
  // avisa o Painel da Loja quando alguém mexe pela caixinha
  async function contarAoPainel() {
    chrome.runtime.sendMessage({ type: "definirPC", ligado: !(await store.get("pausado")), modo: (await emTeste()) ? "teste" : "real" });
  }
  $("#rb-toggle").onclick = async () => {
    await store.set("pausado", !(await store.get("pausado")));
    contarAoPainel();
    atualizarPainel();
  };
  // o Painel da Loja (web) pode ligar/desligar e trocar o modo: atualiza a caixinha na hora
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

  // ---------------- cliques e digitação "de verdade" ----------------
  const bg = (msg) => new Promise((r) => chrome.runtime.sendMessage(msg, (res) => r(res || { ok: false })));

  async function clicar(el) {
    if (!el || !el.isConnected) throw new Error("a tela mudou antes do clique");
    el.scrollIntoView({ block: "center", inline: "center" });
    await sleep(300);
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) throw new Error("a tela mudou antes do clique");
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const topo = document.elementFromPoint(x, y);
    const mesmoCard = topo && el.closest('[data-testid="card"]') &&
      topo.closest('[data-testid="card"]') === el.closest('[data-testid="card"]');
    const vizinho = topo && el.parentElement && el.parentElement.parentElement &&
      el.parentElement.parentElement.contains(topo);
    if (!topo || !(el === topo || el.contains(topo) || topo.contains(el) || mesmoCard || vizinho)) {
      const quem = topo ? (topo.getAttribute("aria-label") || topo.innerText || topo.tagName).trim().slice(0, 40) : "nada";
      throw new Error(`algo está na frente do botão ("${quem}")`);
    }
    const res = await bg({ type: "click", x, y });
    if (!res.ok) throw new Error(res.error || "falha no clique");
  }

  async function esperar(fn, ms = 8000) {
    const fim = Date.now() + ms;
    while (Date.now() < fim) {
      const v = fn();
      if (v) return v;
      await sleep(300);
    }
    return null;
  }

  const visivel = (el) => el && el.offsetParent !== null;

  // ---------------- ler as colunas ----------------
  function secao(titulo) {
    for (const lane of document.querySelectorAll('[data-testid^="lane--"]')) {
      const h3 = [...lane.querySelectorAll("h3")].find((h) => h.textContent.trim() === titulo);
      if (!h3) continue;
      let s = h3;
      while (s.parentElement && s.parentElement !== lane && s.parentElement.querySelectorAll("h3").length === 1) {
        s = s.parentElement;
      }
      return { el: s, h3 };
    }
    return null;
  }

  // minutos que faltam no cronômetro do card (negativo = atrasado); null se não der para ler
  function minutosRestantes(card) {
    const t = card.innerText.replace(/\s+/g, " ");
    if (/\bhá\s*\d/i.test(t)) return null;           // "há 5min" = tempo decorrido, não cronômetro
    const atraso = /atraso/i.test(t);
    const m = t.match(/(?:(\d+)\s*h\s*)?(\d+)\s*min/i);
    if (!m) return null;
    const total = (parseInt(m[1] || "0", 10) * 60) + parseInt(m[2], 10);
    return atraso ? -total : total;
  }

  function lerCards(titulo) {
    const s = secao(titulo);
    if (!s) return [];
    return [...s.el.querySelectorAll('[data-testid="card"]')].map((card) => {
      const spans = [...card.querySelectorAll("span")].map((x) => x.textContent.trim());
      const i = spans.findIndex((t) => /^\d{4}$/.test(t));
      const codigo = i >= 0 ? spans[i] : null;
      const nomeCard = i >= 0 ? spans[i + 1] || "" : "";
      const loja = card.querySelector("[title]")?.getAttribute("title") || "";
      const cancelado = /cancelad/i.test(card.innerText);
      const concluido = /conclu[ií]do|entregue/i.test(card.innerText);
      const restante = minutosRestantes(card);
      return { card, codigo, nomeCard, loja, cancelado, concluido, restante };
    }).filter((c) => c.codigo);
  }

  async function garantirAberta(titulo) {
    const s = secao(titulo);
    if (!s) return;
    const contador = parseInt(s.h3.parentElement?.innerText.replace(titulo, "").trim(), 10) || 0;
    if (contador > 0 && lerCards(titulo).length === 0) {
      const btn = s.h3.closest("button") || s.el.querySelector("button");
      if (btn) { try { await clicar(btn); await sleep(800); } catch (e) {} }
    }
  }

  function primeiroNome(n) {
    const p = (n || "").trim().split(/\s+/)[0] || "";
    if (!p || p.length < 2) return "cliente";
    return p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
  }

  const chave = (c, tipo) => `${c.loja}|${c.codigo}|${tipo}|${hoje()}`;

  // ---------------- fechar janelas que atrapalham ----------------
  // painel lateral aberto (chat de um pedido ou lista "Conversas")
  function painelLateral() {
    const ancora =
      [...document.querySelectorAll("h1")].find((h) => visivel(h) && h.textContent.trim() === "Conversas") ||
      [...document.querySelectorAll(CHAT_BOX)].find(visivel);
    if (!ancora) return null;
    // sobe até o maior bloco que ainda é só o painel da direita (não a tela toda)
    let d = ancora, melhor = null;
    while (d && d.getBoundingClientRect().width < window.innerWidth * 0.6) {
      const r = d.getBoundingClientRect();
      if (r.width > 300 && r.height > 300) melhor = d;
      d = d.parentElement;
    }
    return melhor;
  }

  async function fecharPainelLateral() {
    for (let i = 0; i < 2; i++) {
      const d = painelLateral();
      if (!d) return;
      const r = d.getBoundingClientRect();
      await bg({ type: "click", x: r.right - 37, y: r.top + 24 }); // o "X" no canto de cima
      await sleep(800);
    }
  }

  // esconde (só nesta aba) os avisos "Pedido #X poderá atrasar / atrasado" e
  // "Pedidos que poderão atrasar". Nunca clica neles: têm botões que mudam o status do pedido.
  function esconderAvisosDeAtraso() {
    const textos = [...document.querySelectorAll("body *")].filter(
      (e) => e.children.length === 0 && visivel(e) &&
        /você já enviou esse pedido|poderá atrasar|poderão atrasar|pedido #\d+ atrasado/i.test(e.textContent)
    );
    for (const t of textos) {
      // sobe só até a caixinha do aviso: a menor que tenha os botões do próprio aviso
      let box = t, achou = null;
      for (let i = 0; i < 8 && box && box !== document.body; i++, box = box.parentElement) {
        const r = box.getBoundingClientRect();
        if (r.width > 600 || r.height > 400) break;
        const botoes = [...box.querySelectorAll("button")].map((b) => b.textContent.trim());
        if (botoes.some((b) => /pedido despachado|fechar todas|ver todos/i.test(b))) { achou = box; break; }
      }
      if (achou && !painel.contains(achou)) achou.style.setProperty("display", "none", "important");
    }
  }
  setInterval(esconderAvisosDeAtraso, 1500);

  async function fecharTudo() {
    esconderAvisosDeAtraso();
    for (const b of [...document.querySelectorAll('[data-testid="dialog-content"] button[aria-label="Fechar"]')]) {
      if (visivel(b)) { try { await clicar(b); await sleep(400); } catch (e) {} }
    }
    await fecharPainelLateral();
    const det = [...document.querySelectorAll('button[aria-label="Fechar detalhes"]')].find(visivel);
    if (det) { try { await clicar(det); await sleep(600); } catch (e) {} }
  }

  // ---------------- enviar uma mensagem ----------------
  async function enviar(c, tipo) {
    const teste = await emTeste();
    const modelo = tipo === "rota" ? CFG.mensagemEmRota : tipo === "quase" ? CFG.mensagemQuasePronto : CFG.mensagemFinalizado;
    const texto = modelo.replace(/\{nome\}/g, primeiroNome(c.nomeCard)).replace(/\{loja\}/g, c.loja);

    await fecharTudo();

    // 1. abrir o pedido
    // procura o card DE NOVO agora (a tela se redesenha quando o cliente manda mensagem)
    const spanCodigo = [...document.querySelectorAll('[data-testid="card"] span')].find((x) => {
      if (x.textContent.trim() !== c.codigo) return false;
      const t = x.closest('[data-testid="card"]').querySelector("[title]")?.getAttribute("title") || "";
      return t === c.loja;
    });
    if (!spanCodigo) throw new Error("card do pedido " + c.codigo + " não está na tela agora");
    // abrir o card funciona com clique simples; se não abrir, tenta o clique "de verdade"
    spanCodigo.scrollIntoView({ block: "center", inline: "center" });
    spanCodigo.click();
    const abriu = await esperar(() => [...document.querySelectorAll("header h2")].some((h) => h.textContent.includes(c.codigo)), 4000);
    if (!abriu) await clicar(spanCodigo);
    const entrada = await esperar(() => {
      const h2 = [...document.querySelectorAll("header h2")].find((h) => h.textContent.includes(c.codigo));
      if (!h2) return null;
      let p = h2.parentElement;
      for (let i = 0; i < 4 && p; i++, p = p.parentElement) {
        const e = p.querySelector(CHAT_ENTRY);
        if (e && visivel(e)) return e;
      }
      return null;
    });
    if (!entrada) throw new Error("não abriu o pedido " + c.codigo);

    // 2. abrir o chat
    await clicar(entrada);
    const caixa = await esperar(() => {
      const t = document.querySelector(CHAT_BOX);
      return t && visivel(t) ? t : null;
    });
    if (!caixa) throw new Error("chat indisponível para o pedido " + c.codigo);

    // confere se o chat aberto é do pedido certo
    let area = caixa.parentElement;
    for (let i = 0; i < 15 && area && !area.innerText.includes("#" + c.codigo); i++) area = area.parentElement;
    if (!area || !area.innerText.includes("#" + c.codigo)) throw new Error("chat aberto não é do pedido " + c.codigo);

    // 3. digitar
    await clicar(caixa);
    await bg({ type: "type", text: texto });
    const digitou = await esperar(() => caixa.value.trim() === texto.trim(), 4000);
    if (!digitou) throw new Error("não consegui digitar no chat");

    if (teste) {
      await sleep(2500);
      await bg({ type: "clear" });
      await esperar(() => caixa.value === "", 3000);
    } else {
      // 4. enviar
      const botao = await esperar(() => {
        const b = [...area.querySelectorAll('button[aria-label="Enviar mensagem"]')].find(visivel);
        return b && !b.disabled ? b : null;
      }, 4000);
      if (!botao) throw new Error("botão de enviar não liberou");
      await clicar(botao);
      const foi = await esperar(() => caixa.value === "" && area.innerText.includes(texto.slice(0, 25)), 8000);
      if (!foi) throw new Error("não confirmei o envio do pedido " + c.codigo);
      // o iFood mostra a mensagem na hora, mas termina de enviar depois:
      // espera com o chat aberto e confere de novo antes de fechar
      await sleep(10000);
      const aindaLa = area.isConnected && area.innerText.includes(texto.slice(0, 25));
      const erro = /falha|não enviad|nao enviad|tentar novamente|tente novamente|erro ao enviar/i.test(area.innerText);
      if (!aindaLa || erro) throw new Error("o iFood não confirmou a mensagem do pedido " + c.codigo);
    }
    await sleep(500);
    await fecharTudo();
  }

  // ---------------- trava: só uma aba trabalha ----------------
  // só trabalha numa aba que está na tela de Pedidos; se houver mais de uma,
  // a aba visível tem preferência. Abas de outras automações são deixadas em paz.
  async function souODono() {
    if (!location.hash.startsWith("#/home/order-display")) return false;
    const visivelAgora = !document.hidden;
    const t = await store.get("trava");
    const preferida = await store.get("abaPreferida"); // a aba em que alguém clicou por último
    const livre = !t || t.id === TAB_ID || Date.now() - t.ts > 40000 ||
      preferida === TAB_ID || (visivelAgora && !t.visivel && t.id !== preferida);
    if (livre) {
      await store.set("trava", { id: TAB_ID, ts: Date.now(), visivel: visivelAgora });
      return true;
    }
    return false;
  }

  // quem clica numa aba do Gestor escolhe ela para o robô
  // (os cliques do próprio robô acontecem só na aba dele, então não atrapalham)
  document.addEventListener("pointerdown", () => {
    try { chrome.storage.local.set({ abaPreferida: TAB_ID }); } catch (e) {}
  }, true);

  // ---------------- ciclo principal ----------------
  async function ciclo() {
    if (ocupado) return;
    ocupado = true;
    try {
      if (location.hash.startsWith("#/home/order-display")) await store.set("vivo", Date.now()); // Painel: tela do Gestor aberta
      if (await store.get("pausado")) {
        const b = (await store.get("batida")) || {};
        if (!b.pausado) await store.set("batida", { ts: b.ts || 0, pausado: true });
        return atualizarPainel();
      }
      if (!location.hash.startsWith("#/home/order-display")) {
        return atualizarPainel("Parado: abra a tela de Pedidos nesta aba para o robô trabalhar aqui.");
      }
      if (!(await souODono())) return atualizarPainel("Outra aba do Gestor está com o robô. Clique em qualquer lugar desta aba para trazer o robô para cá.");
      await store.set("batida", { ts: Date.now(), pausado: false }); // sinal de vida para o vigia
      if (!document.querySelector(LANE)) return atualizarPainel("Aguardando a tela de pedidos…");

      await garantirAberta("Em rota");
      await garantirAberta("Finalizados");

      const enviados = (await store.get("enviados")) || {};
      const limiteQuase = CFG.minutosQuasePronto ?? 5;
      const quasePronto = CFG.mensagemQuasePronto
        ? [...lerCards("Em preparo"), ...lerCards("Pronto")].filter((c) => c.restante !== null && c.restante <= limiteQuase)
        : [];
      const tarefas = [
        ...quasePronto.map((c) => ({ c, tipo: "quase" })),
        ...lerCards("Em rota").filter((c) => !c.concluido).map((c) => ({ c, tipo: "rota" })),
        ...lerCards("Finalizados").map((c) => ({ c, tipo: "final" })),
      ].filter(({ c, tipo }) => !c.cancelado && !enviados[chave(c, tipo)]);

      // primeira vez: não manda para pedidos que já estavam na tela
      if (!(await store.get("inicializado"))) {
        tarefas.forEach(({ c, tipo }) => (enviados[chave(c, tipo)] = 1)); // 1 = só marcado, não enviado
        await store.set("enviados", enviados);
        await store.set("inicializado", true);
        return atualizarPainel("Robô iniciado. Vai agir nos próximos pedidos.");
      }

      for (const { c, tipo } of tarefas) {
        const nomeTipo = tipo === "rota" ? "saiu p/ entrega" : tipo === "quase" ? "quase pronto" : "avaliação";
        try {
          const eraTeste = await emTeste();
          await enviar(c, tipo);
          enviados[chave(c, tipo)] = eraTeste ? 2 : Date.now(); // 2 = teste, data = envio real
          await store.set("enviados", enviados);
          chrome.runtime.sendMessage({ type: "registrar", pedido: c.codigo, loja: c.loja, tipo: tipo === "final" ? "avaliacao" : tipo, modo: eraTeste ? "teste" : "real", ok: true });
          await atualizarPainel(`${(await emTeste()) ? "🧪 Teste OK" : "✅ Enviada"}: #${c.codigo} ${c.nomeCard} (${nomeTipo})`);
        } catch (e) {
          await atualizarPainel(`⚠️ #${c.codigo}: ${e.message}. Tento de novo depois.`);
          await fecharTudo();
          // se o chat não existe mais (pedido encerrado), desiste após 3 tentativas
          const kT = "tent|" + chave(c, tipo);
          const n = ((await store.get(kT)) || 0) + 1;
          await store.set(kT, n);
          if (n === 1) chrome.runtime.sendMessage({ type: "registrar", pedido: c.codigo, loja: c.loja, tipo: tipo === "final" ? "avaliacao" : tipo, modo: (await emTeste()) ? "teste" : "real", ok: false, erro: e.message });
          if (n >= 6) { enviados[chave(c, tipo)] = -1; await store.set("enviados", enviados); }
        }
        await store.set("trava", { id: TAB_ID, ts: Date.now(), visivel: !document.hidden });
      }

      // limpa registros com mais de 3 dias
      const limite = Date.now() - 3 * 86400000;
      const dLim = new Date(limite).toLocaleDateString("sv-SE");
      for (const k of Object.keys(enviados)) if (k.slice(-10) < dLim) delete enviados[k];
      await store.set("enviados", enviados);
      atualizarPainel();
    } catch (e) {
      if (/context invalidated/i.test(String(e && e.message))) { location.reload(); return; }
      atualizarPainel("⚠️ " + e.message);
    } finally {
      ocupado = false;
    }
  }

  // ajuste da versão 1.3: marcações antigas não contam como mensagem enviada
  (async () => {
    if (await store.get("v13")) return;
    const env = (await store.get("enviados")) || {};
    for (const k of Object.keys(env)) env[k] = 1;
    await store.set("enviados", env);
    await store.set("v13", true);
  })();

  // versão 1.8: tenta de novo os pedidos de hoje em que o robô tinha desistido
  (async () => {
    if (await store.get("v18")) return;
    const env = (await store.get("enviados")) || {};
    for (const k of Object.keys(env)) if (env[k] === -1) delete env[k];
    await store.set("enviados", env);
    const tudo = await new Promise((r) => chrome.storage.local.get(null, r));
    const tent = Object.keys(tudo).filter((k) => k.startsWith("tent|"));
    if (tent.length) await new Promise((r) => chrome.storage.local.remove(tent, r));
    await store.set("v18", true);
  })();

  atualizarPainel("Iniciando…");
  // se o robô foi reiniciado/atualizado, esta aba fica com a versão velha "solta":
  // percebe isso e recarrega a página para a versão nova assumir
  function soltaDoRobo() {
    try { return !chrome.runtime || !chrome.runtime.id; } catch (e) { return true; }
  }
  async function cicloSeguro() {
    if (soltaDoRobo()) { location.reload(); return; }
    try { await ciclo(); }
    catch (e) { if (/context invalidated/i.test(String(e && e.message))) location.reload(); }
  }
  setTimeout(cicloSeguro, 5000);
  setInterval(cicloSeguro, (CFG.intervaloSegundos || 15) * 1000);
})();
