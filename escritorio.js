// =====================================================================
// Escritório em pixel art (visto de cima). Tudo desenhado por código,
// sem imagens. Cada sala é uma guia do Painel; os bonecos se mexem
// conforme o movimento real da loja (robô do iFood, etiquetas, mercado).
// Uso: Escritorio.iniciar(elementoContainer, aoEntrar)  ·  .atualizar(S)  ·  .parar()
// Balões de status dos robôs (🟢 trabalhando, 🔴 precisa de você, ⚪ desligado,
// 💤 dormindo): ideia inspirada no Habblaud (github.com/marmottajr/habblaud,
// licença MIT, © 2026 Márcio Junior). Desenho e código feitos aqui, nada copiado.
// =====================================================================
(function () {
  const T = 16, COLS = 32, ROWS = 20, W = COLS * T, H = ROWS * T;

  // ---------- Mapa ----------
  const PORTAS = [[5, 9], [15, 9], [26, 9], [7, 13], [19, 13], [27, 13]];
  const ehPorta = (x, y) => PORTAS.some(([a, b]) => a === x && b === y);
  function ehParede(x, y) {
    if (x < 0 || y < 0 || x >= COLS || y >= ROWS) return true;
    if (ehPorta(x, y)) return false;
    if (x === 0 || x === COLS - 1 || y <= 1 || y === ROWS - 1 || y === 9 || y === 13) return true;
    if (y >= 2 && y <= 8 && (x === 11 || x === 21)) return true;
    if (y >= 14 && y <= 18 && (x === 15 || x === 23)) return true;
    return false;
  }
  function zona(x, y) {
    if (y >= 2 && y <= 8) return x <= 10 ? 'ifood' : x <= 20 ? 'etiquetas' : 'mercado';
    if (y >= 9 && y <= 12) return 'corredor';
    if (y >= 13 && y <= 18) return x <= 14 ? 'vendas' : x <= 22 ? 'robos' : 'f2';
    return null;
  }
  const SALAS = {
    ifood: { nome: 'SALA iFOOD', x: 1, y: 2, w: 10, h: 7, cor: '#C8102E' },
    etiquetas: { nome: 'SALA ETIQUETA', x: 12, y: 2, w: 9, h: 7, cor: '#3B6FB6' },
    mercado: { nome: 'SALA MERCADO', x: 22, y: 2, w: 9, h: 7, cor: '#2E8B57' },
    vendas: { nome: 'SALA DO CHEFE', x: 1, y: 14, w: 14, h: 5, cor: '#231F20' },
    robos: { nome: 'SALA DOS ROBÔS', x: 16, y: 14, w: 7, h: 5, cor: '#4B5D82' },
    f2: { nome: 'EM BREVE', x: 24, y: 14, w: 7, h: 5, cor: '#8A817A' },
  };

  // ---------- Pixel helpers ----------
  let ctx;
  const R = (x, y, w, h, c) => { ctx.fillStyle = c; ctx.fillRect(Math.round(x), Math.round(y), w, h); };
  const ICONES = {
    msg: ['rrrrrrr', 'rwrrrwr', 'rrwrwrr', 'rrrwrrr', 'rrrrrrr'],
    estrela: ['...y...', '..yyy..', 'yyyyyyy', '.yyyyy.', '.yy.yy.'],
    agua: ['...b...', '..bbb..', '.bbbbb.', '.bbwbb.', '..bbb..'],
    zzz: ['kkkk...', '..k....', '.k..kkk', 'kkkk.k.', '....kkk'],
    alerta: ['...r...', '...r...', '...r...', '.......', '...r...'],
    cafe: ['.w..w..', 'nnnnnn.', 'nnnnn.n', 'nnnnnn.', '.nnnn..'],
    lista: ['.nnnnn.', '.wwwww.', '.wkkkw.', '.wwwww.', '.wkkkw.'],
    etq: ['kkkkkkk', 'kwwwwwk', 'kwkkkwk', 'kwwwwwk', 'kkkkkkk'],
    papo: ['.......', '.......', '.k.k.k.', '.......', '.......'],
    dinheiro: ['ggggggg', 'gwggwgg', 'gggwggg', 'ggwggwg', 'ggggggg'],
    // balões de status dos robôs
    st_ok: ['.GGG.', 'GGGGG', 'GGGGG', 'GGGGG', '.GGG.'],
    st_bad: ['..w..', '..w..', '..w..', '.....', '..w..'],
    st_off: ['.ccc.', 'c...c', 'c...c', 'c...c', '.ccc.'],
    st_zzz: ['zzzzz', '...z.', '..z..', '.z...', 'zzzzz'],
  };
  const CORES = { r: '#C8102E', w: '#FFFFFF', y: '#F2B33D', b: '#3B9BD9', k: '#231F20', n: '#7A4A2A', g: '#2E9E5B', G: '#2ECC71', c: '#9AA3AD', z: '#3B6FB6' };
  function icone(nome, x, y) {
    const m = ICONES[nome]; if (!m) return;
    m.forEach((linha, j) => [...linha].forEach((ch, i) => { if (ch !== '.') R(x + i, y + j, 1, 1, CORES[ch]); }));
  }
  function balao(nome, x, y) { // x,y = canto do boneco
    const bx = x + 3, by = y - 12;
    R(bx, by, 11, 9, '#231F20'); R(bx + 1, by + 1, 9, 7, '#FFFFFF');
    R(bx + 3, by + 9, 2, 1, '#231F20'); R(bx + 3, by + 8, 2, 1, '#FFFFFF'); R(bx + 4, by + 10, 1, 1, '#231F20');
    icone(nome, bx + 2, by + 2);
  }
  // Balão de status em cima da cabeça do robô (fica sempre visível)
  function balaoStatus(st, x, y) {
    if (!st) return;
    const ruim = st === 'bad', on = Math.floor(tempo * 3) % 2;
    const sobe = st === 'zzz' ? Math.round(Math.sin(tempo * 2) * 1) : ruim && on ? -1 : 0;
    const bx = x + 3, by = y - 13 + sobe;
    const fundo = ruim ? (on ? '#C8102E' : '#FF4D5E') : st === 'zzz' ? '#DCE8F7' : '#FFFFFF';
    if (ruim && on) R(bx - 1, by - 1, 11, 11, '#F2B33D'); // brilho amarelo piscando
    R(bx, by, 9, 9, '#231F20'); R(bx + 1, by + 1, 7, 7, fundo);
    R(bx + 3, by + 9, 3, 1, '#231F20'); R(bx + 4, by + 10, 1, 1, '#231F20'); R(bx + 4, by + 9, 1, 1, fundo);
    icone('st_' + st, bx + 2, by + 2);
  }

  // ---------- Fundo (desenhado uma vez) ----------
  const PISO = {
    ifood(x, y) { const a = '#F4E4DD', b = '#EBD3CA'; for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) R(x + i * 8, y + j * 8, 8, 8, (i + j) % 2 ? b : a); },
    etiquetas(x, y) { R(x, y, T, T, '#E0E9F2'); R(x, y + 15, T, 1, '#C9D6E4'); R(x + 15, y, 1, T, '#C9D6E4'); R(x + 3, y + 4, 1, 1, '#EEF3F8'); },
    mercado(x, y) { R(x, y, T, T, '#DDEBD7'); R(x, y + 15, T, 1, '#C5DCBD'); R(x + 15, y, 1, T, '#C5DCBD'); R(x + 9, y + 6, 1, 1, '#EAF3E6'); },
    corredor(x, y, tx, ty) { R(x, y, T, T, '#C8955C'); const o = (ty % 2) * 8; R(x, y + 7, T, 1, '#A87843'); R(x, y + 15, T, 1, '#A87843'); R(x + ((o + 4) % 16), y, 1, 7, '#A87843'); R(x + ((o + 12) % 16), y + 8, 1, 7, '#A87843'); R(x + 2, y + 3, 2, 1, '#D4A26B'); },
    vendas(x, y, tx, ty) { R(x, y, T, T, '#8A5A36'); const f = (tx + ty) % 2; for (let k = 0; k < 4; k++) R(x + (f ? k * 4 : 0), y + (f ? 0 : k * 4), f ? 1 : T, f ? T : 1, '#73492A'); R(x + 5, y + 5, 2, 1, '#9C6A42'); },
    robos(x, y, tx, ty) { R(x, y, T, T, '#3A4660'); R(x, y + 15, T, 1, '#2E384D'); R(x + 15, y, 1, T, '#2E384D'); if ((tx + ty) % 3 === 0) R(x + 7, y + 7, 2, 2, '#56A3E0'); },
    f(x, y, tx, ty) { R(x, y, T, T, '#CFCAC4'); R(x + ((tx * 7 + ty * 3) % 13), y + ((tx * 5 + ty) % 11), 1, 1, '#B9B2AA'); R(x + ((tx * 3 + ty * 11) % 14), y + ((tx + ty * 7) % 13), 1, 1, '#DEDAD5'); },
  };
  const FACE = { ifood: '#D98C80', etiquetas: '#8FA9C7', mercado: '#8FBF86', corredor: '#7C6A5A', vendas: '#B89466', robos: '#7F8FB0', f2: '#A39B93' };

  function desenharFundo(c) {
    const g = c.getContext('2d'); const antigo = ctx; ctx = g;
    R(0, 0, W, H, '#1E1918');
    for (let ty = 0; ty < ROWS; ty++) for (let tx = 0; tx < COLS; tx++) {
      const x = tx * T, y = ty * T;
      if (ehParede(tx, ty)) {
        const baixoPiso = !ehParede(tx, ty + 1) && ty + 1 < ROWS;
        const z = zona(tx, ty + 1) || zona(tx, ty + 2) || 'corredor';
        if (ty === 1 && baixoPiso) { // parede alta do fundo
          R(x, y - 6, T, 6 + T, FACE[z]); R(x, y - 6, T, 1, 'rgba(255,255,255,.18)'); R(x, y + 13, T, 3, 'rgba(0,0,0,.28)');
        } else if (baixoPiso) {
          R(x, y, T, 5, '#2E2636'); R(x, y + 5, T, 11, FACE[z]); R(x, y + 5, T, 1, 'rgba(255,255,255,.18)'); R(x, y + 14, T, 2, 'rgba(0,0,0,.28)');
        } else if (ty === 0) {
          R(x, y, T, 10, '#2E2636');
        } else {
          R(x, y, T, T, '#2E2636'); R(x + 7, y, 2, T, '#352C3E');
        }
        continue;
      }
      if (ehPorta(tx, ty)) {
        R(x, y, T, T, '#D6A86F'); R(x, y + 15, T, 1, '#B98A52'); R(x, y, 2, T, '#5E4A3A'); R(x + 14, y, 2, T, '#5E4A3A');
        continue;
      }
      const z = zona(tx, ty), f = PISO[z] || PISO[z && z[0] === 'f' ? 'f' : 'corredor'];
      f(x, y, tx, ty);
      if (ehParede(tx, ty - 1)) R(x, y, T, 3, 'rgba(0,0,0,.12)'); // sombra da parede
    }
    // tapete vermelho do corredor
    R(1 * T + 8, 11 * T + 2, 29 * T, 11, '#B20E28'); R(1 * T + 10, 11 * T + 4, 29 * T - 4, 7, '#C8102E');
    R(1 * T + 10, 11 * T + 4, 29 * T - 4, 1, '#F2B33D'); R(1 * T + 10, 11 * T + 10, 29 * T - 4, 1, '#F2B33D');
    // tapete da sala do chefe
    const rx = 6 * T; R(rx, 15 * T + 4, 8 * T, 3 * T + 8, '#7A1020'); R(rx + 3, 15 * T + 7, 8 * T - 6, 3 * T + 2, '#9A0C23');
    R(rx + 5, 15 * T + 9, 8 * T - 10, 1, '#F2B33D'); R(rx + 5, 18 * T + 6, 8 * T - 10, 1, '#F2B33D');
    R(rx + 5, 15 * T + 9, 1, 3 * T - 2, '#F2B33D'); R(rx + 8 * T - 6, 15 * T + 9, 1, 3 * T - 2, '#F2B33D');
    // decoração fixa nas paredes
    // iFood: placa "PEDIDOS"
    R(2 * T, T - 3, 3 * T, 11, '#C8102E'); R(2 * T + 1, T - 2, 3 * T - 2, 1, '#E23A52');
    for (let i = 0; i < 7; i++) R(2 * T + 5 + i * 6, T + 1, 4, 4, '#FFFFFF');
    // etiqueta: relógio e cartaz
    R(13 * T + 3, T - 2, 10, 10, '#FFFFFF'); R(13 * T + 3, T - 2, 10, 1, '#231F20'); R(13 * T + 3, T + 7, 10, 1, '#231F20'); R(13 * T + 3, T - 2, 1, 10, '#231F20'); R(13 * T + 12, T - 2, 1, 10, '#231F20'); R(13 * T + 8, T, 1, 4, '#231F20'); R(13 * T + 8, T + 3, 3, 1, '#231F20');
    R(17 * T + 2, T - 4, 26, 14, '#FFFFFF'); R(17 * T + 4, T - 2, 22, 2, '#C8102E'); R(17 * T + 4, T + 2, 18, 1, '#9AA9BB'); R(17 * T + 4, T + 5, 14, 1, '#9AA9BB');
    // mercado: janela
    R(28 * T, T - 4, 26, 14, '#FFFFFF'); R(28 * T + 2, T - 2, 22, 10, '#BFE3F5'); R(28 * T + 12, T - 2, 2, 10, '#FFFFFF'); R(28 * T + 18, T - 1, 3, 3, '#FFE07A');
    // corredor (parede da linha 9): quadros
    [[3, '#3B6FB6'], [9, '#F2B33D'], [20, '#2E8B57'], [23, '#C8102E']].forEach(([cx, cor]) => { R(cx * T + 3, 9 * T + 6, 10, 7, '#5E4A3A'); R(cx * T + 4, 9 * T + 7, 8, 5, cor); });
    // chefe (parede da linha 13): janela
    R(2 * T + 2, 13 * T + 6, 28, 8, '#FFFFFF'); R(2 * T + 3, 13 * T + 7, 26, 6, '#BFE3F5'); R(2 * T + 15, 13 * T + 7, 2, 6, '#FFFFFF');
    // salas futuras: caixas
    [[25, 15], [29, 17]].forEach(([cx, cy]) => { R(cx * T + 2, cy * T + 4, 12, 10, '#C99A66'); R(cx * T + 2, cy * T + 4, 12, 2, '#B5844F'); R(cx * T + 7, cy * T + 4, 2, 10, '#E2C9A0'); });
    ctx = antigo;
  }

  // ---------- Móveis ----------
  // Cada móvel: tiles que ocupa (bloqueiam), e um desenho. São ordenados pela base (y).
  const moveis = [];
  const solido = new Set();
  function movel(x, y, w, h, draw, bloqueia = true) {
    moveis.push({ x, y, w, h, draw, base: (y + h) * T });
    if (bloqueia) for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) solido.add((x + i) + ',' + (y + j));
  }
  function mesa(x, y, w, cor = '#B07A47', frente = '#8A5A34') {
    return () => {
      const px = x * T, py = y * T;
      R(px, py + 1, w * T, 10, cor); R(px, py + 1, w * T, 1, 'rgba(255,255,255,.25)');
      R(px, py + 11, w * T, 4, frente); R(px + 1, py + 15, 2, 1, '#4A2E1A'); R(px + w * T - 3, py + 15, 2, 1, '#4A2E1A');
    };
  }
  function cadeira(x, y, cor = '#3A3A44') {
    return () => { const px = x * T, py = y * T; R(px + 3, py + 1, 10, 6, cor); R(px + 4, py + 2, 8, 1, 'rgba(255,255,255,.15)'); R(px + 4, py + 7, 8, 5, cor); R(px + 7, py + 12, 2, 2, '#222'); };
  }
  function planta(x, y) {
    return () => { const px = x * T, py = y * T; R(px + 4, py + 10, 8, 6, '#C8102E'); R(px + 4, py + 10, 8, 1, '#9A0C23'); R(px + 3, py + 2, 10, 8, '#3E9A5B'); R(px + 5, py, 6, 4, '#4FB06B'); R(px + 2, py + 5, 3, 3, '#2C7444'); R(px + 11, py + 4, 3, 3, '#2C7444'); };
  }
  function estante(x, y, w, cores) {
    return () => {
      const px = x * T, py = y * T;
      R(px, py - 8, w * T, 24, '#6B4528'); R(px, py - 8, w * T, 1, '#8A5E3A');
      for (let s = 0; s < 3; s++) {
        R(px + 2, py - 6 + s * 7, w * T - 4, 6, '#4A2E1A');
        for (let i = 0; i < w * 4; i++) { const c = cores[(i * 7 + s * 3) % cores.length]; const hh = 3 + ((i + s) % 3); R(px + 3 + i * 3.6, py - 6 + s * 7 + (6 - hh), 3, hh, c); }
      }
    };
  }

  // estado compartilhado (vem do Painel)
  let S = { pode: {}, robo: {}, etq: {}, merc: {}, vendas: {}, robos: {} };
  let tempo = 0;

  // ----- Sala iFood -----
  movel(1, 2, 2, 1, () => { // prateleira com bags de entrega
    const px = T, py = 2 * T; R(px, py - 6, 2 * T, 20, '#6B4528');
    for (let i = 0; i < 3; i++) { R(px + 2 + i * 10, py - 3, 9, 8, '#C8102E'); R(px + 2 + i * 10, py - 3, 9, 2, '#9A0C23'); R(px + 4 + i * 10, py - 5, 5, 2, '#231F20'); }
    R(px + 2, py + 7, 28, 6, '#4A2E1A');
  });
  movel(4, 4, 1, 1, cadeira(4, 4, '#C8102E'), false);
  movel(3, 5, 3, 1, () => {
    mesa(3, 5, 3)();
    const px = 4 * T, py = 5 * T; R(px + 1, py - 4, 14, 8, '#2B2F36'); R(px + 6, py + 4, 4, 2, '#2B2F36'); // monitor (de costas)
    R(3 * T + 4, py + 4, 9, 4, '#4A4F57'); R(5 * T + 5, py + 3, 5, 5, '#FFFFFF'); R(5 * T + 6, py + 3, 3, 1, '#C8102E'); // teclado e caneca
  });
  movel(8, 7, 2, 1, () => { const px = 8 * T, py = 7 * T; R(px, py + 3, 2 * T, 7, '#5A8BD0'); R(px, py + 10, 2 * T, 3, '#3B6FB6'); R(px + 3, py, 9, 6, '#231F20'); R(px + 4, py + 1, 7, 2, '#555'); }); // banco + capacete
  movel(10, 2, 1, 1, planta(10, 2));
  movel(1, 8, 1, 1, planta(1, 8));
  // ----- Sala Etiqueta -----
  movel(12, 2, 1, 1, () => { const px = 12 * T, py = 2 * T; R(px + 1, py - 10, 14, 26, '#E8ECEF'); R(px + 1, py - 10, 14, 1, '#FFFFFF'); R(px + 1, py + 2, 14, 1, '#B9C3CF'); R(px + 12, py - 6, 1, 5, '#8B95A0'); R(px + 12, py + 5, 1, 5, '#8B95A0'); }); // geladeira
  movel(18, 2, 3, 1, estante(18, 2, 3, ['#F2B33D', '#3E9A5B', '#C8102E', '#FFFFFF', '#8B95A0']));
  movel(15, 4, 1, 1, cadeira(15, 4, '#3B6FB6'), false);
  movel(13, 5, 5, 1, () => {
    mesa(13, 5, 5, '#B9C3CF', '#97A3B1')();
    const px = 14 * T, py = 5 * T; R(px, py - 2, 14, 10, '#4A4F57'); R(px + 2, py, 10, 2, '#2B2F36'); R(px + 11, py + 5, 2, 2, '#3E9A5B');
    // etiqueta saindo da impressora (anima quando tem movimento)
    const sai = S.etq.ocioso ? 0 : Math.floor(((tempo * 6) % 24)) / 4;
    R(px + 3, py + 8 + Math.min(4, sai), 8, 4, '#FFFFFF'); R(px + 4, py + 9 + Math.min(4, sai), 6, 1, '#231F20');
    for (let i = 0; i < 3; i++) { R(16 * T + 1 + i * 9, py, 7, 8, '#F7F7F7'); R(16 * T + 2 + i * 9, py + 3, 5, 2, ['#F2B33D', '#3E9A5B', '#C8102E'][i]); }
  });
  movel(20, 8, 1, 1, planta(20, 8));
  // ----- Sala Mercado -----
  const PROD = ['#C8102E', '#F2B33D', '#3E9A5B', '#8B95A0', '#E8B48A', '#FFFFFF', '#3B6FB6'];
  movel(23, 3, 3, 1, estante(23, 3, 3, PROD)); movel(27, 3, 3, 1, estante(27, 3, 3, PROD));
  movel(23, 6, 3, 1, estante(23, 6, 3, PROD)); movel(27, 6, 3, 1, estante(27, 6, 3, PROD));
  movel(30, 8, 1, 1, () => { const px = 30 * T, py = 8 * T; R(px + 2, py + 3, 12, 7, '#8B95A0'); R(px + 3, py + 4, 10, 5, '#C9D1DA'); R(px + 4, py + 1, 3, 3, '#F2B33D'); R(px + 8, py, 3, 4, '#3E9A5B'); R(px + 3, py + 12, 2, 2, '#231F20'); R(px + 11, py + 12, 2, 2, '#231F20'); });
  movel(22, 2, 2, 1, () => { // quadro da lista na parede (linhas = itens faltando)
    const px = 22 * T + 4, py = T - 4; R(px, py, 24, 16, '#7A4A2A'); R(px + 2, py + 2, 20, 12, '#FFFFFF');
    const n = Math.min(4, S.merc.itens || 0); for (let i = 0; i < n; i++) R(px + 4, py + 4 + i * 3, 12 + ((i * 5) % 5), 1, '#C8102E');
    if (!n) R(px + 8, py + 6, 6, 3, '#3E9A5B');
  }, false);
  // ----- Corredor: bebedouro e café -----
  movel(13, 10, 1, 1, () => {
    const px = 13 * T, py = 10 * T; R(px + 3, py - 8, 10, 9, '#9FD6F5'); R(px + 4, py - 9, 8, 2, '#5FB3E3'); R(px + 4, py - 7, 1, 6, 'rgba(255,255,255,.6)');
    const b = Math.floor(tempo * 3) % 7; R(px + 8, py - 1 - b, 1, 1, '#FFFFFF'); R(px + 6, py - 1 - ((b + 3) % 7), 1, 1, '#FFFFFF');
    R(px + 2, py + 1, 12, 14, '#F4F6F8'); R(px + 2, py + 1, 12, 1, '#FFFFFF'); R(px + 4, py + 4, 2, 2, '#3B9BD9'); R(px + 10, py + 4, 2, 2, '#C8102E'); R(px + 4, py + 8, 8, 1, '#B9C3CF');
  });
  movel(16, 10, 2, 1, () => {
    const px = 16 * T, py = 10 * T; R(px, py + 2, 2 * T, 10, '#5E4A3A'); R(px, py + 2, 2 * T, 1, '#7A6350'); R(px, py + 12, 2 * T, 3, '#4A3A2E');
    R(px + 3, py - 7, 11, 11, '#2B2F36'); R(px + 4, py - 6, 9, 3, '#C8102E'); R(px + 7, py + 1, 3, 3, '#FFFFFF');
    R(px + 19, py - 1, 4, 4, '#FFFFFF'); R(px + 24, py - 1, 4, 4, '#FFFFFF'); // xícaras
    if (cafeFumaca > 0) { const f = Math.floor(tempo * 4) % 3; R(px + 8, py - 9 - f, 1, 2, 'rgba(255,255,255,.8)'); }
  });
  let cafeFumaca = 0;
  movel(1, 10, 1, 1, planta(1, 10)); movel(30, 10, 1, 1, planta(30, 10));
  // ----- Sala do Chefe -----
  movel(1, 14, 2, 1, estante(1, 14, 2, ['#C8102E', '#F2B33D', '#3E9A5B', '#3B6FB6', '#FFFFFF']));
  movel(10, 15, 1, 1, () => { const px = 10 * T, py = 15 * T; R(px + 1, py - 6, 14, 12, '#231F20'); R(px + 2, py - 5, 12, 2, '#3A3A44'); R(px + 3, py + 6, 10, 6, '#231F20'); }, false); // poltrona do chefe
  movel(8, 16, 5, 1, () => {
    mesa(8, 16, 5, '#5E3E24', '#4A2E1A')();
    const px = 8 * T, py = 16 * T; R(px + 22, py + 3, 12, 6, '#8B95A0'); R(px + 23, py + 2, 10, 1, '#4A4F57'); // notebook
    R(px + 50, py + 3, 5, 5, '#FFFFFF'); const f = Math.floor(tempo * 3) % 3; R(px + 52, py - f, 1, 2, 'rgba(255,255,255,.7)'); // café
    R(px + 34, py + 11, 12, 3, '#F2B33D'); // placa CHEFE
  });
  movel(3, 18, 3, 1, () => { const px = 3 * T, py = 18 * T; R(px, py + 1, 3 * T, 14, '#3B6FB6'); R(px + 2, py + 5, 3 * T - 4, 9, '#5A8BD0'); R(px + 4, py + 3, 8, 6, '#F2B33D'); R(px + 34, py + 3, 8, 6, '#FFFFFF'); });
  movel(14, 14, 1, 1, planta(14, 14)); movel(1, 17, 1, 1, planta(1, 17)); movel(14, 18, 1, 1, planta(14, 18));
  // ----- Sala dos Robôs (Robô do Gcom e Robô do Relatório) -----
  movel(22, 14, 1, 1, () => { // armário de servidor com luzinhas
    const px = 22 * T, py = 14 * T; R(px + 1, py - 10, 14, 26, '#1F2533'); R(px + 1, py - 10, 14, 1, '#3A4660');
    for (let i = 0; i < 5; i++) { R(px + 3, py - 7 + i * 4, 10, 3, '#2B3345'); const on = (Math.floor(tempo * 2) + i) % 3; R(px + 4, py - 6 + i * 4, 1, 1, on ? '#2ECC71' : '#1E6B40'); R(px + 6, py - 6 + i * 4, 1, 1, on === 1 ? '#F2B33D' : '#5A4A20'); }
  });
  movel(17, 16, 1, 1, cadeira(17, 16, '#3B6FB6'), false);
  movel(16, 17, 3, 1, () => { // mesa do Gcom: monitor com gráfico de vendas
    mesa(16, 17, 3, '#8B95A0', '#6E7883')();
    const px = 17 * T, py = 17 * T; R(px + 1, py - 4, 14, 8, '#2B2F36'); R(px + 6, py + 4, 4, 2, '#2B2F36');
    R(16 * T + 4, py + 4, 9, 4, '#4A4F57'); R(18 * T + 3, py + 2, 8, 6, '#FFFFFF'); R(18 * T + 4, py + 3, 6, 1, '#3B6FB6'); R(18 * T + 4, py + 5, 4, 1, '#9AA9BB');
  });
  movel(21, 16, 1, 1, cadeira(21, 16, '#2E9E5B'), false);
  movel(20, 17, 2, 1, () => { // mesa do Relatório: celular com o WhatsApp e papéis
    mesa(20, 17, 2, '#8B95A0', '#6E7883')();
    const px = 20 * T, py = 17 * T; R(px + 15, py - 4, 14, 8, '#2B2F36'); R(px + 20, py + 4, 4, 2, '#2B2F36');
    R(px + 3, py + 2, 5, 8, '#231F20'); R(px + 4, py + 3, 3, 5, '#2ECC71'); R(px + 5, py + 4, 1, 1, '#FFFFFF');
  });
  movel(16, 14, 1, 1, planta(16, 14)); movel(22, 18, 1, 1, planta(22, 18));

  // ----- Coisas na parede que mudam (desenhadas por cima do fundo) -----
  function paredesVivas() {
    // TV dos pedidos (iFood)
    const tvx = 6 * T, tvy = T - 4, st = S.robo.estado;
    R(tvx, tvy, 2 * T, 14, '#231F20');
    const ligado = st === 'ok' || st === 'teste';
    R(tvx + 2, tvy + 2, 2 * T - 4, 10, st === 'semsinal' || st === 'semaba' ? (Math.floor(tempo * 2) % 2 ? '#5A0A16' : '#C8102E') : ligado ? '#F7F7F7' : '#2B2F36');
    if (ligado && !S.robo.ocioso) {
      const o = Math.floor(tempo * 2) % 3;
      R(tvx + 4, tvy + 3, 12, 2, '#C8102E'); R(tvx + 14, tvy + 6, 12, 2, o ? '#2E9E5B' : '#9AD3B0'); if (o === 2) R(tvx + 4, tvy + 9, 9, 2, '#C8102E');
    }
    // luz de situação
    const cor = { ok: '#2ECC71', teste: '#F2B33D', semsinal: '#C8102E', semaba: '#C8102E', desligado: '#555', nunca: '#555' }[st] || '#555';
    R(9 * T + 2, T - 2, 10, 10, '#231F20');
    const pisca = (st === 'semsinal' || st === 'semaba') && Math.floor(tempo * 2) % 2;
    R(9 * T + 4, T, 6, 6, pisca ? '#5A0A16' : cor); R(9 * T + 5, T + 1, 2, 2, 'rgba(255,255,255,.5)');
    // TV do faturamento (chefe)
    R(9 * T, 13 * T + 3, 3 * T, 12, '#231F20'); R(9 * T + 2, 13 * T + 5, 3 * T - 4, 8, '#C8102E');
  }

  // ---------- Bonecos ----------
  function pessoa(x, y, dir, passo, p, sentado, piscar) {
    R(x + 4, y + 15, 8, 1, 'rgba(0,0,0,.22)');
    const dy = sentado ? 1 : 0;
    if (!sentado) {
      const a = passo ? 1 : 0;
      R(x + 5, y + 12 + a, 2, 3 - a, p.calca); R(x + 9, y + 12 + (1 - a), 2, 3 - (1 - a), p.calca);
      R(x + 5, y + 15, 2, 1, '#231F20'); R(x + 9, y + 15, 2, 1, '#231F20');
    }
    R(x + 4, y + 8 + dy, 8, 5, p.camisa); R(x + 4, y + 12 + dy, 8, 1, 'rgba(0,0,0,.18)');
    if (p.gravata && dir === 'baixo') { R(x + 7, y + 8 + dy, 2, 4, p.gravata); R(x + 6, y + 8 + dy, 4, 1, '#FFFFFF'); }
    if (dir !== 'esq') { R(x + 12, y + 9 + dy, 1, 3, p.camisa); R(x + 12, y + 12 + dy, 1, 1, p.pele); }
    if (dir !== 'dir') { R(x + 3, y + 9 + dy, 1, 3, p.camisa); R(x + 3, y + 12 + dy, 1, 1, p.pele); }
    // cabeça
    R(x + 4, y + 2 + dy, 8, 6, p.pele);
    if (dir === 'cima') { R(x + 4, y + 1 + dy, 8, 6, p.cabelo); }
    else {
      R(x + 4, y + 1 + dy, 8, 2, p.cabelo);
      if (dir === 'baixo') { R(x + 4, y + 3 + dy, 1, 2, p.cabelo); R(x + 11, y + 3 + dy, 1, 2, p.cabelo); if (!piscar) { R(x + 6, y + 5 + dy, 1, 1, '#231F20'); R(x + 9, y + 5 + dy, 1, 1, '#231F20'); } }
      if (dir === 'esq') { R(x + 9, y + 3 + dy, 3, 3, p.cabelo); if (!piscar) R(x + 5, y + 5 + dy, 1, 1, '#231F20'); }
      if (dir === 'dir') { R(x + 4, y + 3 + dy, 3, 3, p.cabelo); if (!piscar) R(x + 10, y + 5 + dy, 1, 1, '#231F20'); }
      if (p.longo) { R(x + 3, y + 2 + dy, 1, 6, p.cabelo); R(x + 12, y + 2 + dy, 1, 6, p.cabelo); }
    }
    if (p.coroa) { R(x + 5, y - 1 + dy, 6, 2, '#F2B33D'); R(x + 5, y - 2 + dy, 1, 1, '#F2B33D'); R(x + 7, y - 2 + dy, 2, 1, '#F2B33D'); R(x + 10, y - 2 + dy, 1, 1, '#F2B33D'); }
  }
  const CORPO = { ifood: ['#C8102E', '#9A0C23'], gcom: ['#3B6FB6', '#2A5290'], rel: ['#2E9E5B', '#227544'] };
  function robo(x, y, dir, passo, luz, olho, sentado, corpo = CORPO.ifood, preocupado = false) {
    R(x + 4, y + 15, 8, 1, 'rgba(0,0,0,.22)');
    const dy = sentado ? 1 : 0, b = passo ? 1 : 0;
    R(x + 4, y + 13, 3, 2, '#2B2F36'); R(x + 9, y + 13, 3, 2, '#2B2F36'); R(x + 5 + b, y + 14, 1, 1, '#8B95A0'); R(x + 10 + b, y + 14, 1, 1, '#8B95A0');
    R(x + 4, y + 8 + dy, 8, 5, corpo[0]); R(x + 4, y + 12 + dy, 8, 1, corpo[1]);
    if (dir === 'baixo') R(x + 7, y + 9 + dy, 2, 2, '#F2B33D');
    R(x + 2, y + 9 + dy, 2, 3, '#8B95A0'); R(x + 12, y + 9 + dy, 2, 3, '#8B95A0');
    R(x + 3, y + 2 + dy, 10, 6, '#D9DEE3'); R(x + 3, y + 7 + dy, 10, 1, '#8B95A0');
    if (dir === 'baixo' && preocupado) { // olhos baixos e sobrancelhas tortas
      R(x + 4, y + 3 + dy, 8, 4, '#2B2F36'); R(x + 5, y + 5 + dy, 2, 1, olho); R(x + 9, y + 5 + dy, 2, 1, olho);
      R(x + 5, y + 4 + dy, 1, 1, olho); R(x + 6, y + 3 + dy, 1, 1, olho); R(x + 9, y + 3 + dy, 1, 1, olho); R(x + 10, y + 4 + dy, 1, 1, olho);
    } else if (dir === 'baixo') { R(x + 4, y + 3 + dy, 8, 4, '#2B2F36'); R(x + 5, y + 4 + dy, 2, 2, olho); R(x + 9, y + 4 + dy, 2, 2, olho); }
    if (dir === 'esq') { R(x + 3, y + 3 + dy, 5, 4, '#2B2F36'); R(x + 4, y + 4 + dy, 2, 2, olho); }
    if (dir === 'dir') { R(x + 8, y + 3 + dy, 5, 4, '#2B2F36'); R(x + 10, y + 4 + dy, 2, 2, olho); }
    R(x + 7, y + dy, 2, 2, '#6E6866'); R(x + 7, y - 2 + dy, 2, 2, luz);
    if (preocupado) { const g = Math.floor(tempo * 3) % 4; R(x + 13, y + 2 + g + dy, 1, 2, '#9FD6F5'); } // gota de suor
  }

  // ---------- Caminhos (procura o caminho mais curto pelo mapa) ----------
  const livre = (x, y) => !ehParede(x, y) && !solido.has(x + ',' + y);
  function caminho(de, para) {
    const chave = (p) => p[0] + ',' + p[1], fila = [de], veio = new Map([[chave(de), null]]);
    while (fila.length) {
      const c = fila.shift(); if (c[0] === para[0] && c[1] === para[1]) break;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const n = [c[0] + dx, c[1] + dy], k = chave(n);
        if (veio.has(k) || !(livre(n[0], n[1]) || (n[0] === para[0] && n[1] === para[1]))) continue;
        veio.set(k, c); fila.push(n);
      }
    }
    if (!veio.has(chave(para))) return [];
    const out = []; let c = para; while (c && chave(c) !== chave(de)) { out.unshift(c); c = veio.get(chave(c)); }
    return out;
  }
  const sorteio = (a, b) => a + Math.random() * (b - a);
  const escolhe = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const CORREDOR = []; for (let x = 2; x <= 29; x++) for (let y = 11; y <= 12; y++) CORREDOR.push([x, y]);
  const BEBEDOURO = [[12, 11], [13, 11], [14, 11]], CAFE = [[16, 11], [17, 11]];

  class Boneco {
    constructor(o) { Object.assign(this, o); this.tx = o.casa[0]; this.ty = o.casa[1]; this.x = this.tx * T; this.y = this.ty * T; this.dir = 'baixo'; this.rota = []; this.espera = sorteio(1, 4); this.fila = []; this.balao = null; this.balaoAte = 0; this.sentado = true; this.piscaEm = sorteio(2, 6); }
    get emCasa() { return this.tx === this.casa[0] && this.ty === this.casa[1]; }
    ir(alvo) { this.sentado = false; this.rota = caminho([this.tx, this.ty], alvo); if (!this.rota.length && !(this.tx === alvo[0] && this.ty === alvo[1])) this.rota = []; }
    falar(icone, seg = 2.5) { this.balao = icone; this.balaoAte = tempo + seg; }
    // fila de tarefas: ['ir',[x,y]] ['esperar',s] ['olhar',dir] ['falar',icone,s] ['sentar']
    plano(...passos) { this.fila = passos; }
    atualizar(dt) {
      if (this.rota.length) {
        const [nx, ny] = this.rota[0], gx = nx * T, gy = ny * T, v = 34 * dt;
        const dx = gx - this.x, dy = gy - this.y;
        if (Math.abs(dx) > Math.abs(dy)) this.dir = dx > 0 ? 'dir' : 'esq'; else if (dy) this.dir = dy > 0 ? 'baixo' : 'cima';
        if (Math.abs(dx) <= v && Math.abs(dy) <= v) { this.x = gx; this.y = gy; this.tx = nx; this.ty = ny; this.rota.shift(); }
        else { this.x += Math.sign(dx) * Math.min(v, Math.abs(dx)); this.y += Math.sign(dy) * Math.min(v, Math.abs(dy)); }
        this.anda = (this.anda || 0) + dt; return;
      }
      if (this.espera > 0) { this.espera -= dt; return; }
      if (this.fila.length) {
        const [acao, a, b] = this.fila.shift();
        if (acao === 'ir') this.ir(a);
        else if (acao === 'esperar') this.espera = a;
        else if (acao === 'olhar') this.dir = a;
        else if (acao === 'falar') this.falar(a, b);
        else if (acao === 'sentar') { this.sentado = true; this.dir = 'baixo'; }
        else if (acao === 'cafe') cafeFumaca = 4;
        return;
      }
      this.pensar(this);
    }
    desenhar() {
      const andando = this.rota.length > 0, passo = andando && Math.floor((this.anda || 0) * 8) % 2;
      if (tempo > this.piscaEm + 0.15) this.piscaEm = tempo + sorteio(2.5, 6);
      const piscar = tempo > this.piscaEm;
      const respira = this.sentado && !andando ? (Math.floor(tempo * 1.2) % 2) : 0;
      const rs = statusDe(this), ruim = rs === 'bad';
      if (this.tipo === 'robo') {
        let luz, olho;
        if (this.rid === 'ifood' && !ruim) {
          const st = S.robo.estado; luz = { ok: '#2ECC71', teste: '#F2B33D', semsinal: '#C8102E', semaba: '#C8102E' }[st] || '#6E6866';
          olho = st === 'ok' ? (piscar ? '#2B2F36' : '#7CFFB2') : st === 'teste' ? '#FFE07A' : '#5C6570';
        } else {
          luz = ruim ? (Math.floor(tempo * 3) % 2 ? '#C8102E' : '#5A0A16') : { ok: '#2ECC71', zzz: '#3B6FB6' }[rs] || '#6E6866';
          olho = ruim ? '#FF8A8A' : rs === 'ok' ? (piscar ? '#2B2F36' : '#7CFFB2') : rs === 'zzz' ? '#2B2F36' : '#5C6570';
        }
        robo(this.x, this.y + (ruim ? 0 : respira), this.dir, passo, luz, olho, this.sentado, CORPO[this.rid], ruim);
      } else pessoa(this.x, this.y + respira, this.dir, passo, this.pal, this.sentado, piscar);
      balaoStatus(rs, this.x, this.y);
      if (this.balao && tempo < this.balaoAte) balao(this.balao, this.x + (rs ? 9 : 0), this.y + (rs ? 2 : 0));
    }
  }

  // Situação do robô para o balão (só robôs que o Painel mandou)
  const statusDe = (b) => (b.rid && S.robos && S.robos[b.rid] ? S.robos[b.rid].st : null);
  const visivel = (b) => !b.so || !!(S.robos && S.robos[b.rid]);
  // Robô que precisa de você, dorme ou está desligado: fica sentado no lugar, sem passear
  function roboParado(b) { voltarParaCasa(b, [['esperar', 4]]); }

  // Pausa para a água: vai ao bebedouro, conversa, dá uma volta e volta para o lugar
  function pausaAgua(b) {
    const spot = escolhe(BEBEDOURO);
    b.plano(['esperar', sorteio(2, 6)], ['ir', spot], ['olhar', 'cima'], ['falar', 'agua', 3], ['esperar', 3.5], ['olhar', escolhe(['esq', 'dir'])], ['falar', 'papo', 3], ['esperar', 4],
      ['ir', escolhe(CORREDOR)], ['esperar', sorteio(1, 3)], ['ir', b.casa], ['sentar'], ['esperar', sorteio(8, 16)]);
  }
  function voltarParaCasa(b, depois) {
    if (!b.emCasa) b.plano(['ir', b.casa], ['sentar'], ...depois); else { b.sentado = true; b.dir = 'baixo'; b.plano(...depois); }
  }

  const bonecos = [
    new Boneco({ id: 'robo', rid: 'ifood', nome: 'Robô iFood', sala: 'ifood', tipo: 'robo', casa: [4, 4], pensar(b) {
      const st = S.robo.estado;
      if (statusDe(b) === 'bad') return roboParado(b);
      if (st === 'ok' || st === 'teste') {
        if (S.robo.ocioso) return pausaAgua(b);
        return voltarParaCasa(b, [['falar', st === 'ok' ? escolhe(['msg', 'msg', 'estrela']) : 'msg', 2], ['esperar', sorteio(3, 6)]]);
      }
      voltarParaCasa(b, [['falar', st === 'desligado' ? 'zzz' : st === 'semsinal' || st === 'semaba' ? 'alerta' : 'zzz', 3], ['esperar', 3]]);
    } }),
    new Boneco({ id: 'etq', nome: 'Etiquetas', sala: 'etiquetas', tipo: 'pessoa', casa: [15, 4], pal: { pele: '#E8B48A', cabelo: '#2B211E', camisa: '#3B6FB6', calca: '#2B2F36' }, pensar(b) {
      if (S.etq.ocioso) return pausaAgua(b);
      voltarParaCasa(b, [['falar', 'etq', 2], ['esperar', sorteio(4, 8)]]);
    } }),
    new Boneco({ id: 'merc', nome: 'Gerente', sala: 'mercado', tipo: 'pessoa', casa: [26, 5], pal: { pele: '#C98F63', cabelo: '#5A3A22', camisa: '#2E8B57', calca: '#3A3A44', longo: true }, pensar(b) {
      if ((S.merc.itens || 0) > 0) {
        b.sentado = false;
        return b.plano(['ir', escolhe([[24, 4], [28, 4], [24, 5], [28, 5], [26, 8]])], ['olhar', 'cima'], ['falar', 'lista', 2.5], ['esperar', sorteio(2, 4)]);
      }
      if (Math.random() < 0.5) return pausaAgua(b);
      b.sentado = false; b.plano(['ir', escolhe([[24, 5], [28, 4], [26, 8], [22, 8]])], ['esperar', sorteio(4, 9)]);
    } }),
    new Boneco({ id: 'chefe', nome: 'Você', sala: 'vendas', tipo: 'pessoa', casa: [10, 15], pal: { pele: '#E8B48A', cabelo: '#231F20', camisa: '#231F20', calca: '#231F20', gravata: '#C8102E', coroa: true }, pensar(b) {
      if (!b.emCasa) return b.plano(['ir', b.casa], ['sentar']);
      b.sentado = true; b.dir = 'baixo';
      if (Math.random() < 0.25) {
        const spot = escolhe(CAFE);
        return b.plano(['esperar', sorteio(20, 40)], ['ir', spot], ['olhar', 'cima'], ['cafe'], ['falar', 'cafe', 3], ['esperar', 4], ['ir', b.casa], ['sentar']);
      }
      b.plano(['falar', S.vendas.fat ? 'dinheiro' : 'papo', 2], ['esperar', sorteio(10, 20)]);
    } }),
    new Boneco({ id: 'gcom', rid: 'gcom', so: true, nome: 'Robô do Gcom', sala: 'robos', tipo: 'robo', casa: [17, 16], pensar(b) {
      if (statusDe(b) !== 'ok') return roboParado(b);
      if (Math.random() < 0.2) return pausaAgua(b);
      voltarParaCasa(b, [['falar', escolhe(['dinheiro', 'dinheiro', 'lista']), 2], ['esperar', sorteio(5, 10)]]);
    } }),
    new Boneco({ id: 'rel', rid: 'rel', so: true, nome: 'Robô do Relatório', sala: 'robos', tipo: 'robo', casa: [21, 16], pensar(b) {
      if (statusDe(b) !== 'ok') return roboParado(b);
      if (Math.random() < 0.3) return pausaAgua(b);
      voltarParaCasa(b, [['falar', escolhe(['msg', 'estrela']), 2], ['esperar', sorteio(8, 16)]]);
    } }),
  ];

  // ---------- Laço do jogo ----------
  let cont, canvas, fundo, raf = null, ultimo = 0, aoEntrar = null, camada, faixa, dlg, rotulos = {};
  function quadro(ms) {
    const dt = Math.min(0.1, (ms - (ultimo || ms)) / 1000); ultimo = ms; tempo += dt;
    if (cafeFumaca > 0) cafeFumaca -= dt;
    bonecos.forEach((b) => { if (visivel(b)) b.atualizar(dt); });
    ctx.drawImage(fundo, 0, 0);
    paredesVivas();
    const lista = moveis.map((m) => ({ base: m.base, f: m.draw }))
      .concat(bonecos.filter(visivel).map((b) => ({ base: b.y + T + (b.sentado ? 0.5 : 0.6), f: () => b.desenhar() })))
      .sort((a, b) => a.base - b.base);
    lista.forEach((d) => d.f());
    // salas sem acesso ficam escuras
    for (const [id, s] of Object.entries(SALAS)) {
      if (id[0] === 'f' || S.pode[id]) continue;
      R(s.x * T, s.y * T, s.w * T, s.h * T, 'rgba(20,16,15,.55)');
      const cx = (s.x + s.w / 2) * T - 5, cy = (s.y + s.h / 2) * T - 6;
      R(cx + 2, cy, 6, 2, '#F2B33D'); R(cx + 1, cy + 1, 2, 4, '#F2B33D'); R(cx + 7, cy + 1, 2, 4, '#F2B33D'); R(cx, cy + 5, 10, 8, '#F2B33D'); R(cx + 4, cy + 8, 2, 3, '#231F20');
    }
    // nomes seguindo os bonecos
    bonecos.forEach((b) => {
      const el = rotulos[b.id]; if (!el) return;
      el.hidden = !visivel(b);
      const alto = statusDe(b) ? -15 : b.balao && tempo < b.balaoAte ? -14 : -2;
      el.style.left = ((b.x + 8) / W * 100) + '%'; el.style.top = ((b.y + alto) / H * 100) + '%';
    });
    raf = requestAnimationFrame(quadro);
  }

  function montar() {
    cont.innerHTML = '';
    canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H; canvas.className = 'px-canvas';
    canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', 'Escritório da loja em pixel art: Sala iFood, Sala Etiqueta, Sala Mercado, Sala do Chefe e Sala dos Robôs');
    ctx = canvas.getContext('2d'); ctx.imageSmoothingEnabled = false;
    fundo = document.createElement('canvas'); fundo.width = W; fundo.height = H; desenharFundo(fundo);
    camada = document.createElement('div'); camada.className = 'px-camada';
    const wrap = document.createElement('div'); wrap.className = 'px-wrap'; wrap.append(canvas, camada);
    faixa = document.createElement('div'); faixa.className = 'px-robos';
    dlg = document.createElement('div'); dlg.className = 'px-dialogo hidden'; dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-live', 'polite');
    cont.append(wrap, faixa, dlg);
    canvas.addEventListener('click', clicar);
    canvas.addEventListener('mousemove', (e) => { const p = ponto(e); canvas.style.cursor = (alvoEm(p.x, p.y)) ? 'pointer' : 'default'; });
    desenharRotulos();
  }
  function ponto(e) { const r = canvas.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width * W, y: (e.clientY - r.top) / r.height * H }; }
  function alvoEm(x, y) {
    let b = null, melhor = Infinity;
    bonecos.filter(visivel).forEach((k) => {
      if (x < k.x - 4 || x > k.x + 20 || y < k.y - 15 || y > k.y + 18) return;
      const d = Math.hypot(x - (k.x + 8), y - (k.y + 4)); if (d < melhor) { melhor = d; b = k; }
    });
    if (b) return { tipo: 'boneco', id: b.sala, b };
    const z = zona(Math.floor(x / T), Math.floor(y / T));
    return z && z !== 'corredor' ? { tipo: 'sala', id: z } : null;
  }
  function clicar(e) { const p = ponto(e), a = alvoEm(p.x, p.y); if (a) mostrarDialogo(a); else fecharDialogo(); }

  function desenharRotulos() {
    const salas = Object.entries(SALAS).map(([id, s]) => {
      const info = id === 'robos' ? salaRobos() : (S.textos && S.textos[id]) || {};
      return `<button type="button" class="px-sala" data-sala="${id}" style="left:${(s.x * T + 3) / W * 100}%;top:${((s.y > 9 ? s.y - 1 : s.y) * T + (s.y > 9 ? 4 : 2)) / H * 100}%;--cor:${s.cor}">${s.nome}${info.curto ? `<span class="px-st ${info.cls || ''}"><i></i>${esc(info.curto)}</span>` : ''}</button>`;
    }).join('');
    const nomes = bonecos.map((b) => `<span class="px-nome" data-b="${b.id}">${esc(b.id === 'chefe' ? (S.nome || 'Você') : b.nome)}</span>`).join('');
    const tv = S.pode.vendas && S.vendas.fatTxt ? `<span class="px-tv" style="left:${9 * T / W * 100}%;top:${(13 * T + 3) / H * 100}%;width:${3 * T / W * 100}%;height:${12 / H * 100}%">${esc(S.vendas.fatTxt)}</span>` : '';
    camada.innerHTML = salas + nomes + tv;
    const robs = bonecos.filter((b) => b.rid && S.robos && S.robos[b.rid]);
    faixa.innerHTML = robs.length ? robs.map((b) => { const r = S.robos[b.rid];
      return `<button type="button" class="px-rob st-${r.st}" data-rob="${b.id}"><i></i><span><b>${esc(r.nome)}</b><small>${esc(r.stTxt)}${r.modo && r.st !== 'off' ? ' · ' + esc(r.modo.split(' ')[0]) : ''}</small></span></button>`; }).join('')
      + (S.simulado ? '<p class="px-sim">Modo simulação: nada disso é real. Tire o <b>?simular=...</b> do endereço para voltar ao normal.</p>' : '') : '';
    faixa.querySelectorAll('[data-rob]').forEach((el) => el.addEventListener('click', () => { const b = bonecos.find((k) => k.id === el.dataset.rob); mostrarDialogo({ tipo: 'boneco', id: b.sala, b }); }));
    rotulos = {}; camada.querySelectorAll('[data-b]').forEach((el) => { rotulos[el.dataset.b] = el; });
    camada.querySelectorAll('[data-sala]').forEach((el) => el.addEventListener('click', () => mostrarDialogo({ tipo: 'sala', id: el.dataset.sala })));
  }
  function salaRobos() {
    const rs = ['gcom', 'rel'].map((k) => S.robos && S.robos[k]).filter(Boolean);
    if (!rs.length) return {};
    const ruins = rs.filter((r) => r.st === 'bad').length;
    return { curto: ruins ? `${ruins} precisa${ruins > 1 ? 'm' : ''} de você` : 'Tudo certo', cls: ruins ? 'bad' : 'ok' };
  }
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let dialogoAberto = null;
  function mostrarDialogo(a) {
    const d = dlg; if (!d) return;
    dialogoAberto = a;
    const r = a.tipo === 'boneco' && a.b.rid && S.robos && S.robos[a.b.rid];
    if (r) return dialogoRobo(r);
    if (a.tipo === 'sala' && a.id === 'robos' && S.pode.robos) return dialogoSalaRobos();
    const s = SALAS[a.id], info = (S.textos && S.textos[a.id]) || {};
    const futura = a.id[0] === 'f', pode = !futura && S.pode[a.id];
    const titulo = a.tipo === 'boneco' ? (a.b.id === 'chefe' ? (S.nome || 'Você') + ' · Chefe' : a.b.nome) : s.nome;
    const texto = futura ? 'Sala livre para a próxima novidade da loja. É só pedir o que você quer colocar aqui.'
      : !pode ? 'Você não tem acesso a esta sala. O administrador libera em Configurações.'
      : (a.tipo === 'boneco' && info.boneco) || info.texto || '';
    d.innerHTML = `<div class="px-dtop"><b>${esc(titulo)}</b><button type="button" class="px-x" aria-label="Fechar">×</button></div><p>${esc(texto)}</p>${pode ? `<button type="button" class="px-entrar">Entrar na sala →</button>` : ''}`;
    d.classList.remove('hidden');
    d.querySelector('.px-x').onclick = fecharDialogo;
    const en = d.querySelector('.px-entrar'); if (en) en.onclick = () => aoEntrar && aoEntrar(a.id);
  }
  function abrir(html, entrar) {
    dlg.innerHTML = html; dlg.classList.remove('hidden');
    dlg.querySelector('.px-x').onclick = fecharDialogo;
    const en = dlg.querySelector('.px-entrar'); if (en) en.onclick = () => aoEntrar && aoEntrar(entrar);
  }
  const selo = (r) => `<span class="px-rst st-${r.st}"><i></i>${esc(r.stTxt)}</span>`;
  function dialogoRobo(r) {
    const linhas = [['Último sinal', r.sinalTxt], r.modo ? ['Modo', r.modo] : null, ['Onde roda', r.onde], r.erro ? ['Último erro', r.erro] : null].filter(Boolean);
    const pode = S.pode[r.entrar];
    abrir(`<div class="px-dtop"><b>${esc(r.nome)}</b><button type="button" class="px-x" aria-label="Fechar">×</button></div>
      <p>${selo(r)} ${esc(r.txt)}</p>
      <dl class="px-dl">${linhas.map(([k, v]) => `<dt>${esc(k)}</dt><dd${k === 'Último erro' ? ' class="px-err"' : ''}>${esc(v)}</dd>`).join('')}</dl>
      ${r.simulado ? '<p class="px-sim">Simulação: os robôs de verdade não foram tocados.</p>' : ''}
      ${pode ? `<button type="button" class="px-entrar">Entrar na sala →</button>` : ''}`, r.entrar);
  }
  function dialogoSalaRobos() {
    const rs = ['gcom', 'rel'].map((k) => S.robos[k]).filter(Boolean);
    abrir(`<div class="px-dtop"><b>SALA DOS ROBÔS</b><button type="button" class="px-x" aria-label="Fechar">×</button></div>
      <p>Robôs que trabalham no PC da loja. Toque num robô para ver o resumo.</p>
      <dl class="px-dl">${rs.map((r) => `<dt>${esc(r.nome)}</dt><dd>${selo(r)} último sinal ${esc(r.sinalTxt)}</dd>`).join('')}</dl>`, null);
  }
  function fecharDialogo() { dialogoAberto = null; if (dlg) dlg.classList.add('hidden'); }

  window.Escritorio = {
    iniciar(el, entrar) {
      aoEntrar = entrar;
      if (cont !== el || !canvas) { cont = el; montar(); }
      if (!raf) { ultimo = 0; raf = requestAnimationFrame(quadro); }
    },
    parar() { if (raf) cancelAnimationFrame(raf); raf = null; },
    atualizar(novo) {
      const antes = S; S = novo;
      // mudou de situação: o boneco reage na hora
      bonecos.forEach((b) => {
        const mudou = (b.id === 'robo' && (antes.robo.estado !== S.robo.estado || antes.robo.ocioso !== S.robo.ocioso))
          || (b.id === 'etq' && antes.etq.ocioso !== S.etq.ocioso) || (b.id === 'merc' && !!antes.merc.itens !== !!S.merc.itens)
          || (b.rid && ((antes.robos || {})[b.rid] || {}).st !== ((S.robos || {})[b.rid] || {}).st);
        if (mudou) { b.fila = []; b.espera = 0; }
      });
      if (camada) { const aberto = dialogoAberto; desenharRotulos(); if (aberto) mostrarDialogo(aberto); }
    },
    // para testes
    _bonecos: bonecos, _avancar(seg) { for (let i = 0; i < seg * 20; i++) { tempo += 0.05; bonecos.forEach((b) => b.atualizar(0.05)); } },
  };
})();
