import { rota, soMetodo, corpo, sessaoAtiva, HttpError, q } from './_lib.js';

const TIPOS = ['Descarga', 'Mercadoria', 'Strech', 'Boletos'];
const txt = (v, max) => String(v ?? '').trim().slice(0, max);

// Cria a solicitação + despesas numa única instrução (tudo ou nada).
// Reenviar o mesmo protocolo não duplica: devolve o que já existe.
export default rota(async (req, res) => {
  soMetodo(req, 'POST');
  const m = await sessaoAtiva(req);
  const b = corpo(req);

  const protocolo = txt(b.protocolo, 40);
  if (!/^Ticket: [A-Z0-9]{6}$/.test(protocolo)) throw new HttpError(400, 'Protocolo inválido.');

  const data = txt(b.data_solicitacao, 10);
  const d = new Date(data + 'T12:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || isNaN(d) || d.toISOString().slice(0, 10) !== data) throw new HttpError(400, 'Data inválida.');
  if (d.getTime() > Date.now() + 2 * 86400e3) throw new HttpError(400, 'A data não pode estar no futuro.');

  if (!Array.isArray(b.itens) || b.itens.length < 1 || b.itens.length > 6) throw new HttpError(400, 'Informe de 1 a 6 despesas.');
  const itens = b.itens.map((i, n) => {
    const valor = Math.round(Number(i.valor) * 100) / 100;
    if (!TIPOS.includes(i.tipo)) throw new HttpError(400, `Despesa ${n + 1}: tipo inválido.`);
    if (!(valor > 0 && valor <= 1000000)) throw new HttpError(400, `Despesa ${n + 1}: valor inválido.`);
    return { tipo: i.tipo, carga: txt(i.carga, 60), nf: txt(i.nf, 60), cliente: txt(i.cliente, 120), valor };
  });
  const total = Math.round(itens.reduce((a, i) => a + i.valor, 0) * 100) / 100;

  const ins = await q(`
    WITH s AS (
      INSERT INTO reembolso.solicitacoes (protocolo, motorista_id, codigo, motorista_nome, cpf_cnpj, tipo, data_solicitacao, total, observacoes)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      ON CONFLICT (protocolo) DO NOTHING
      RETURNING id)
    INSERT INTO reembolso.itens (solicitacao_id, tipo, carga, nf, cliente, valor)
    SELECT s.id, x.tipo, x.carga, x.nf, x.cliente, x.valor
      FROM s, jsonb_to_recordset($10::jsonb) AS x(tipo text, carga text, nf text, cliente text, valor numeric)
    RETURNING solicitacao_id`,
    [protocolo, m.id, m.codigo, m.nome, m.cpf_cnpj || '', m.tipo || '', data, total, txt(b.observacoes, 500), JSON.stringify(itens)]);

  if (ins.length) return res.status(200).json({ ok: true, protocolo, itens: ins.length, total, duplicado: false });

  const ex = await q(`SELECT codigo FROM reembolso.solicitacoes WHERE protocolo = $1`, [protocolo]);
  if (!ex.length || ex[0].codigo !== m.codigo) throw new HttpError(409, 'Protocolo já utilizado. Recarregue a página e tente de novo.');
  res.status(200).json({ ok: true, protocolo, itens: 0, total, duplicado: true });
});
