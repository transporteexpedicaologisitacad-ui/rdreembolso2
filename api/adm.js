import { rota, corpo, HttpError, q, assinar, exigirAdm, senhaAdmOk, gerarSenha } from './_lib.js';

const STATUS = ['Pendente', 'Aprovado', 'Pago', 'Recusado'];
const espera = ms => new Promise(r => setTimeout(r, ms));

// ── validações de cadastro ──
const soDig = s => String(s ?? '').replace(/\D/g, '');
const txt = (v, max) => String(v ?? '').trim().slice(0, max);
function cpfOk(d) {
  if (d.length !== 11 || /^(\d)\1+$/.test(d)) return false;
  for (let t = 9; t < 11; t++) { let s = 0; for (let i = 0; i < t; i++) s += Number(d[i]) * (t + 1 - i); if (((s * 10) % 11) % 10 !== Number(d[t])) return false; }
  return true;
}
function cnpjOk(d) {
  if (d.length !== 14 || /^(\d)\1+$/.test(d)) return false;
  const dv = n => { let s = 0, p = n - 7; for (let i = 0; i < n; i++) { s += Number(d[i]) * p--; if (p < 2) p = 9; } const r = s % 11; return r < 2 ? 0 : 11 - r; };
  return dv(12) === Number(d[12]) && dv(13) === Number(d[13]);
}
const fmtDoc = d => d.length === 11 ? d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4') : d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');
const dtoMot = m => ({
  id: Number(m.id), codigo: m.codigo, nome: m.nome, tipo: m.tipo || '', cpf_cnpj: m.cpf_cnpj || '', placa: m.placa || '',
  veiculo: m.veiculo || '', fone: m.fone || '', codfornec: m.codfornec || '', situacao: m.situacao,
  solicitacoes: Number(m.solicitacoes ?? 0), senha: gerarSenha(m.codigo)
});

// Painel ADM — uma função com várias ações:
//   POST ?acao=login   {senha}                       → token (8 h)
//   GET  ?acao=listar                                → todas as despesas de todos os motoristas
//   POST ?acao=status  {id, status, todos?}          → muda o status de uma despesa (ou de todas do protocolo)
//   GET  ?acao=motoristas                            → cadastro de motoristas (com senha de acesso)
//   POST ?acao=motorista_salvar {id?, codigo, nome, cpf_cnpj, ...} → cadastra ou edita motorista
//   POST ?acao=motorista_situacao {id, situacao}     → ATIVO / INATIVO
//   POST ?acao=excluir {solicitacao_id}              → apaga a solicitação inteira (despesas + recibos)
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
             i.id AS item_id, i.tipo AS despesa, i.carga, i.nf, i.cliente, i.valor, i.status, i.motivo_recusa,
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
        status: r.status, motivo_recusa: r.motivo_recusa || '', recibos: r.recibos
      }))
    });
  }

  if (acao === 'status') {
    if (req.method !== 'POST') throw new HttpError(405, 'Método não permitido.');
    const b = corpo(req);
    const id = Number(b.id);
    if (!Number.isInteger(id) || id < 1) throw new HttpError(400, 'Despesa inválida.');
    if (!STATUS.includes(b.status)) throw new HttpError(400, 'Status inválido.');
    // Recusar exige o motivo (o motorista vai ler). Qualquer outro status limpa o motivo.
    const motivo = String(b.motivo ?? '').trim();
    if (b.status === 'Recusado' && motivo.length < 3) throw new HttpError(400, 'Informe o motivo da recusa (mínimo 3 caracteres).');
    if (motivo.length > 300) throw new HttpError(400, 'Motivo muito longo (máximo 300 caracteres).');
    const mot = b.status === 'Recusado' ? motivo : null;
    const r = b.todos === true
      ? await q(`UPDATE reembolso.itens SET status = $1, motivo_recusa = $3, atualizado_em = now()
                  WHERE solicitacao_id = (SELECT solicitacao_id FROM reembolso.itens WHERE id = $2) RETURNING id`, [b.status, id, mot])
      : await q(`UPDATE reembolso.itens SET status = $1, motivo_recusa = $3, atualizado_em = now() WHERE id = $2 RETURNING id`, [b.status, id, mot]);
    if (!r.length) throw new HttpError(404, 'Despesa não encontrada.');
    return res.status(200).json({ ok: true, status: b.status, ids: r.map(x => Number(x.id)) });
  }

  if (acao === 'motoristas') {
    if (req.method !== 'GET') throw new HttpError(405, 'Método não permitido.');
    const rows = await q(`SELECT m.id, m.codigo, m.nome, m.tipo, m.cpf_cnpj, m.placa, m.veiculo, m.fone, m.codfornec, m.situacao,
                                 (SELECT count(*)::int FROM reembolso.solicitacoes s WHERE s.motorista_id = m.id) AS solicitacoes
                            FROM reembolso.motoristas m ORDER BY m.nome`);
    return res.status(200).json({ ok: true, total: rows.length, motoristas: rows.map(dtoMot) });
  }

  // Cadastrar (sem id) ou editar (com id). O código de acesso não muda depois de criado.
  if (acao === 'motorista_salvar') {
    if (req.method !== 'POST') throw new HttpError(405, 'Método não permitido.');
    const b = corpo(req);
    const id = b.id ? Number(b.id) : null;
    if (b.id && (!Number.isInteger(id) || id < 1)) throw new HttpError(400, 'Motorista inválido.');

    const nome = txt(b.nome, 120).replace(/\s+/g, ' ').toUpperCase();
    if (nome.length < 3) throw new HttpError(400, 'Informe o nome completo do motorista.');

    const doc = soDig(b.cpf_cnpj);
    if (doc.length !== 11 && doc.length !== 14) throw new HttpError(400, 'Informe um CPF (11 dígitos) ou CNPJ (14 dígitos).');
    const atual = id ? (await q(`SELECT codigo, cpf_cnpj FROM reembolso.motoristas WHERE id = $1`, [id]))[0] : null;
    if (id && !atual) throw new HttpError(404, 'Motorista não encontrado.');
    const docMudou = !atual || soDig(atual.cpf_cnpj) !== doc;          // só confere os dígitos verificadores se o documento é novo/alterado
    if (docMudou && !(doc.length === 11 ? cpfOk(doc) : cnpjOk(doc))) throw new HttpError(400, doc.length === 11 ? 'CPF inválido. Confira os números.' : 'CNPJ inválido. Confira os números.');
    const tipo = doc.length === 11 ? 'PF' : 'PJ';                      // o tipo vem do documento
    const dup = (await q(`SELECT nome, codigo FROM reembolso.motoristas WHERE regexp_replace(coalesce(cpf_cnpj,''), '\\D', '', 'g') = $1 AND ($2::int IS NULL OR id <> $2) LIMIT 1`, [doc, id]))[0];
    if (dup) throw new HttpError(409, `Este CPF/CNPJ já está cadastrado para ${dup.nome} (código ${dup.codigo}).`);

    const placa = txt(b.placa, 10).toUpperCase();
    if (!/^[A-Z0-9-]{0,10}$/.test(placa)) throw new HttpError(400, 'Placa inválida (use só letras, números e hífen).');
    const fone = txt(b.fone, 25);
    if (!/^[0-9 ()+-]{0,25}$/.test(fone)) throw new HttpError(400, 'Telefone inválido (use só números, espaço, parênteses, + e -).');
    const veiculo = txt(b.veiculo, 40).toUpperCase() || 'AGREGADO';
    const codfornec = txt(b.codfornec, 20);
    const situacao = b.situacao === 'INATIVO' ? 'INATIVO' : 'ATIVO';
    const docF = fmtDoc(doc);

    let row;
    if (!id) {
      const codigo = txt(b.codigo, 20);
      if (!/^[A-Za-z0-9]{1,20}$/.test(codigo)) throw new HttpError(400, 'Código inválido: use só letras e números (até 20).');
      row = (await q(`INSERT INTO reembolso.motoristas (codigo, nome, tipo, cpf_cnpj, placa, veiculo, fone, codfornec, situacao)
                      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (codigo) DO NOTHING RETURNING *`,
                     [codigo, nome, tipo, docF, placa, veiculo, fone, codfornec, situacao]))[0];
      if (!row) throw new HttpError(409, `Já existe um motorista com o código ${codigo}.`);
    } else {
      row = (await q(`UPDATE reembolso.motoristas SET nome=$2, tipo=$3, cpf_cnpj=$4, placa=$5, veiculo=$6, fone=$7, codfornec=$8, situacao=$9, atualizado_em=now()
                       WHERE id=$1 RETURNING *`, [id, nome, tipo, docF, placa, veiculo, fone, codfornec, situacao]))[0];
    }
    return res.status(200).json({ ok: true, criado: !id, motorista: dtoMot(row) });
  }

  // Bloquear / liberar o acesso (INATIVO derruba também quem já está logado)
  if (acao === 'motorista_situacao') {
    if (req.method !== 'POST') throw new HttpError(405, 'Método não permitido.');
    const b = corpo(req);
    const id = Number(b.id);
    if (!Number.isInteger(id) || id < 1) throw new HttpError(400, 'Motorista inválido.');
    if (b.situacao !== 'ATIVO' && b.situacao !== 'INATIVO') throw new HttpError(400, 'Situação inválida.');
    const r = await q(`UPDATE reembolso.motoristas SET situacao = $2, atualizado_em = now() WHERE id = $1 RETURNING id, situacao`, [id, b.situacao]);
    if (!r.length) throw new HttpError(404, 'Motorista não encontrado.');
    return res.status(200).json({ ok: true, id: Number(r[0].id), situacao: r[0].situacao });
  }

  if (acao === 'excluir') {
    if (req.method !== 'POST') throw new HttpError(405, 'Método não permitido.');
    const id = Number(corpo(req).solicitacao_id);
    if (!Number.isInteger(id) || id < 1) throw new HttpError(400, 'Solicitação inválida.');
    // apaga recibos + despesas + a solicitação, tudo em uma única instrução (tudo ou nada)
    const r = (await q(`
      WITH rc AS (DELETE FROM reembolso.recibos WHERE solicitacao_id = $1 RETURNING 1),
           it AS (DELETE FROM reembolso.itens    WHERE solicitacao_id = $1 RETURNING 1),
           so AS (DELETE FROM reembolso.solicitacoes WHERE id = $1 RETURNING protocolo)
      SELECT (SELECT protocolo FROM so) AS protocolo, (SELECT count(*) FROM it)::int AS itens, (SELECT count(*) FROM rc)::int AS recibos`, [id]))[0];
    if (!r || !r.protocolo) throw new HttpError(404, 'Solicitação não encontrada (talvez já tenha sido excluída).');
    return res.status(200).json({ ok: true, protocolo: r.protocolo, itens: r.itens, recibos: r.recibos });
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
