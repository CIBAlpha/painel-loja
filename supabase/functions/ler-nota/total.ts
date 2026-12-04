// Decide o valor total da nota a partir do que a IA leu.
// A IA às vezes pega o DINHEIRO ENTREGUE como total (cupom de R$ 17,75 pago com R$ 50 virava R$ 50),
// por isso pedimos os itens e as linhas do rodapé e a decisão final fica aqui, por regra.

export type Linha = { rotulo?: string | null; valor?: number | string | null };
export type Leitura = {
  itens?: { descricao?: string | null; valor?: number | string | null }[] | null;
  rodape?: Linha[] | null;
  valor_total?: number | string | null;
  valor_pago?: number | string | null;
  troco?: number | string | null;
};

// Número: se veio número, usa direto; só trata "1.234,56" quando vier texto (converter duas vezes transformava 11.88 em 1188)
export function num(v: unknown): number | null {
  if (typeof v === 'number') return isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  let t = v.replace(/[^\d,.-]/g, '');
  if (!t) return null;
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
  const n = Number(t);
  return isFinite(n) ? n : null;
}

const limpa = (t: unknown) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const PAGAMENTO = /dinheiro|cartao|credito|debito|pix|vale|ticket|troco|recebido|pago\b|entregue/;
const IGNORAR = /tribut|imposto|\blei\b|ibpt|aprox|qtd|quantidade|itens|desconto|acrescimo|economi/;
const TAXA = /servico|taxa|acrescimo|gorjeta|frete|entrega|couvert/;
const cent = (n: number) => Math.round(n * 100);
const igual = (a: number, b: number) => Math.abs(cent(a) - cent(b)) <= 1;

export function escolherTotal(l: Leitura): number | null {
  const rodape = (l.rodape || []).map((x) => ({ r: limpa(x?.rotulo), v: num(x?.valor) })).filter((x) => x.v != null && x.v > 0) as { r: string; v: number }[];
  const itens = (l.itens || []).map((x) => num(x?.valor)).filter((v): v is number => v != null && v > 0);
  const soma = itens.length ? itens.reduce((s, v) => s + v, 0) : null;
  const pago = num(l.valor_pago), troco = num(l.troco);

  // 1) pelas linhas do rodapé
  const validas = rodape.filter((x) => !PAGAMENTO.test(x.r) && !IGNORAR.test(x.r));
  let total: number | null =
    validas.find((x) => /(valor|total) a pagar/.test(x.r))?.v ??
    validas.find((x) => /total/.test(x.r) && !/sub ?total/.test(x.r))?.v ??
    validas.find((x) => /sub ?total/.test(x.r))?.v ?? null;

  // 2) o valor que a IA deu; se houver troco e esse valor for o pago, total = pago - troco
  if (total == null) {
    total = num(l.valor_total);
    if (total != null && troco != null && troco > 0 && pago != null && igual(total, pago)) total = pago - troco;
  }

  // 3) conferência pela soma dos itens (rodapé desalinhado: ao lado de TOTAL saiu o dinheiro entregue)
  if (total != null && soma != null && cent(total) > cent(soma) + 1) {
    const dif = total - soma;
    const ehTaxa = rodape.some((x) => TAXA.test(x.r) && igual(x.v, dif));
    // a diferença é exatamente um pagamento, troco ou número solto do rodapé? então o total certo é a soma
    const ehPagamento = [pago, troco].some((v) => v != null && igual(v, dif)) ||
      rodape.some((x) => !TAXA.test(x.r) && igual(x.v, dif));
    if (!ehTaxa && ehPagamento) total = soma;
  }

  // 4) sem total e com itens: a soma
  if (total == null && soma != null) total = soma;
  return total != null && total > 0 ? Math.round(total * 100) / 100 : null;
}

// Data: aceita aaaa-mm-dd ou dd/mm/aaaa; recusa futura (fuso de São Paulo) e muito antiga
export function dataValida(v: unknown, hoje: string): string | null {
  const t = String(v ?? '').trim();
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/), iso = '';
  if (m) iso = `${m[1]}-${m[2]}-${m[3]}`;
  else if ((m = t.match(/^(\d{2})\/(\d{2})\/(\d{2,4})/))) iso = `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[2]}-${m[1]}`;
  if (!iso) return null;
  const d = new Date(iso + 'T12:00:00Z');
  if (isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) return null;
  if (iso > hoje) return null;
  if (new Date(hoje + 'T12:00:00Z').getTime() - d.getTime() > 400 * 864e5) return null;
  return iso;
}
