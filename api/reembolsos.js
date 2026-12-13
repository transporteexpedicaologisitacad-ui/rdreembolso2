import { rota, soMetodo, sessaoAtiva, q } from './_lib.js';

// Lista SOMENTE as despesas do motorista logado (uma linha por despesa, como a planilha)
export default rota(async (req, res) => {
  soMetodo(req, 'GET');
  const { codigo: cod } = await sessaoAtiva(req);
  const rows = await q(`
    SELECT s.protocolo, s.motorista_nome, s.codigo, s.cpf_cnpj, s.tipo AS tipo_pf_pj,
           to_char(s.data_solicitacao, 'YYYY-MM-DD') AS data_solicitacao, s.enviado_em,
           s.total, s.observacoes,
           i.id AS item_id, i.tipo AS despesa, i.carga, i.nf, i.cliente, i.valor, i.status,
           COALESCE((SELECT json_agg(json_build_object('id', r.id, 'nome', r.nome, 'kb', round(r.tamanho / 1024.0)) ORDER BY r.id)
                       FROM reembolso.recibos r WHERE r.solicitacao_id = s.id), '[]'::json) AS recibos
      FROM reembolso.solicitacoes s
      JOIN reembolso.itens i ON i.solicitacao_id = s.id
     WHERE s.codigo = $1
     ORDER BY s.enviado_em DESC, i.id`, [cod]);
  res.status(200).json({
    ok: true,
    registros: rows.map(r => ({
      id: Number(r.item_id), protocolo: r.protocolo, motorista: r.motorista_nome, codigo: r.codigo,
      cpf_cnpj: r.cpf_cnpj || '', tipo: r.tipo_pf_pj || '',
      data_solicitacao: r.data_solicitacao, data_envio: r.enviado_em,
      despesa: r.despesa, carga: r.carga || '', nf: r.nf || '', cliente: r.cliente || '',
      valor: Number(r.valor), total_formulario: Number(r.total),
      observacoes: r.observacoes || '', status: r.status, recibos: r.recibos
    })),
    total: rows.length
  });
});
