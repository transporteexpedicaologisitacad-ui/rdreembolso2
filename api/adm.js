import { rota, corpo, HttpError, q, assinar, exigirAdm, senhaAdmOk } from './_lib.js';

const STATUS = ['Pendente', 'Aprovado', 'Pago', 'Recusado'];
const espera = ms => new Promise(r => setTimeout(r, ms));

// Painel ADM — uma função com várias ações:
//   POST ?acao=login   {senha}                       → token (8 h)
//   GET  ?acao=listar                                → todas as despesas de todos os motoristas
//   POST ?acao=status  {id, status, todos?}          → muda o status de uma despesa (ou de todas do protocolo)
//   GET  ?acao=recibo&id=123                         → imagem do recibo
export default rota(async (req, res) => {
  const acao = String(req.query?.acao ?? '');

  if (acao === 'login') {
    if (req.method !== 'POST') throw new HttpError(405, 'Método não permitido.');
    const { senha } = corpo(req);
    if (!senhaAdmOk(String(senha ?? ''))) { await espera(800); throw new HttpError(401, 'Senha incorreta.', { motivo: 'senha' }); }
    return res.status(200).json({ ok: true, token: assinar({ adm: true }, 8) });
  }

  exigirAdm(req);

  if (acao === 'listar') {
    if (req.method !== 'GET') throw new HttpError(405, 'Método não permitido.');
    const rows = await q(`
      SELECT s.id AS solicitacao_id, s.protocolo, s.motorista_nome, s.codigo, s.cpf_cnpj, s.tipo AS tipo_pf_pj,
             to_char(s.data_solicitacao, 'YYYY-MM-DD') AS data_solicitacao, s.enviado_em, s.total, s.observacoes,
             i.id AS item_id, i.tipo AS despesa, i.carga, i.nf, i.cliente, i.valor, i.status,
             COALESCE((SELECT json_agg(json_build_object('id', r.id, 'nome', r.nome, 'kb', round(r.tamanho / 1024.0)) ORDER BY r.id)
                         FROM reembolso.recibos r WHERE r.solicitacao_id = s.id), '[]'::json) AS recibos
        FROM reembolso.solicitacoes s
        JOIN reembolso.itens i ON i.solicitacao_id = s.id
       ORDER BY s.enviado_em DESC, i.id`);
    return res.status(200).json({
      ok: true, total: rows.length,
      registros: rows.map(r => ({
        id: Number(r.item_id), solicitacao_id: Number(r.solicitacao_id), protocolo: r.protocolo, motorista: r.motorista_nome,
        codigo: r.codigo, cpf_cnpj: r.cpf_cnpj || '', tipo: r.tipo_pf_pj || '',
        data_solicitacao: r.data_solicitacao, data_envio: r.enviado_em,
        despesa: r.despesa, carga: r.carga || '', nf: r.nf || '', cliente: r.cliente || '',
        valor: Number(r.valor), total_formulario: Number(r.total), observacoes: r.observacoes || '',
        status: r.status, recibos: r.recibos
      }))
    });
  }

  if (acao === 'status') {
    if (req.method !== 'POST') throw new HttpError(405, 'Método não permitido.');
    const b = corpo(req);
    const id = Number(b.id);
    if (!Number.isInteger(id) || id < 1) throw new HttpError(400, 'Despesa inválida.');
    if (!STATUS.includes(b.status)) throw new HttpError(400, 'Status inválido.');
    const r = b.todos === true
      ? await q(`UPDATE reembolso.itens SET status = $1, atualizado_em = now()
                  WHERE solicitacao_id = (SELECT solicitacao_id FROM reembolso.itens WHERE id = $2) RETURNING id`, [b.status, id])
      : await q(`UPDATE reembolso.itens SET status = $1, atualizado_em = now() WHERE id = $2 RETURNING id`, [b.status, id]);
    if (!r.length) throw new HttpError(404, 'Despesa não encontrada.');
    return res.status(200).json({ ok: true, status: b.status, ids: r.map(x => Number(x.id)) });
  }

  if (acao === 'recibo') {
    if (req.method !== 'GET') throw new HttpError(405, 'Método não permitido.');
    const id = Number(req.query?.id);
    if (!Number.isInteger(id) || id < 1) throw new HttpError(400, 'Recibo inválido.');
    const r = (await q(`SELECT mime, dados FROM reembolso.recibos WHERE id = $1`, [id]))[0];
    if (!r) throw new HttpError(404, 'Recibo não encontrado.');
    res.setHeader('Content-Type', r.mime);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    return res.status(200).send(r.dados);
  }

  throw new HttpError(400, 'Ação inválida.');
});
