import { rota, corpo, sessaoAtiva, HttpError, q } from './_lib.js';

const MAX_BYTES = 2 * 1024 * 1024, MAX_POR_SOLIC = 10;
const MIMES = { 'image/jpeg': [0xff, 0xd8, 0xff], 'image/png': [0x89, 0x50, 0x4e, 0x47] };
const bate = (buf, sig) => sig.every((b, i) => buf[i] === b);

// POST  → envia UMA foto de recibo (o Painel envia uma por vez; reenviar não duplica)
// GET ?id=123 → devolve a imagem (só o dono da solicitação)
export default rota(async (req, res) => {
  const { codigo: cod } = await sessaoAtiva(req);

  if (req.method === 'GET') {
    const id = Number(req.query?.id);
    if (!Number.isInteger(id) || id < 1) throw new HttpError(400, 'Recibo inválido.');
    const r = (await q(`SELECT r.mime, r.dados FROM reembolso.recibos r
                          JOIN reembolso.solicitacoes s ON s.id = r.solicitacao_id
                         WHERE r.id = $1 AND s.codigo = $2`, [id, cod]))[0];
    if (!r) throw new HttpError(404, 'Recibo não encontrado.');
    res.setHeader('Content-Type', r.mime);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    return res.status(200).send(r.dados);
  }

  if (req.method !== 'POST') throw new HttpError(405, 'Método não permitido.');
  const b = corpo(req);
  const protocolo = String(b.protocolo ?? '').trim();
  const nome = String(b.nome ?? '').trim();
  const mime = String(b.tipo ?? 'image/jpeg');
  if (!/^[\w.\-]{1,60}$/.test(nome)) throw new HttpError(400, 'Nome de arquivo inválido.');
  if (!MIMES[mime]) throw new HttpError(400, 'Formato de imagem não aceito (use JPG ou PNG).');
  const dados = Buffer.from(String(b.dados ?? ''), 'base64');
  if (dados.length < 100) throw new HttpError(400, 'Imagem vazia.');
  if (dados.length > MAX_BYTES) throw new HttpError(413, 'Imagem muito grande (máx. 2 MB).');
  if (!bate(dados, MIMES[mime])) throw new HttpError(400, 'O arquivo não é uma imagem válida.');

  const s = (await q(`SELECT id FROM reembolso.solicitacoes WHERE protocolo = $1 AND codigo = $2`, [protocolo, cod]))[0];
  if (!s) throw new HttpError(404, 'Solicitação não encontrada.');
  const n = (await q(`SELECT count(*)::int AS n FROM reembolso.recibos WHERE solicitacao_id = $1`, [s.id]))[0].n;
  if (n >= MAX_POR_SOLIC) throw new HttpError(400, `Máximo de ${MAX_POR_SOLIC} recibos por solicitação.`);

  const r = await q(`INSERT INTO reembolso.recibos (solicitacao_id, nome, mime, tamanho, dados)
                     VALUES ($1, $2, $3, $4, $5)
                     ON CONFLICT (solicitacao_id, nome) DO NOTHING RETURNING id`, [s.id, nome, mime, dados.length, dados]);
  res.status(200).json({ ok: true, id: r[0]?.id ?? null, duplicado: r.length === 0 });
});
