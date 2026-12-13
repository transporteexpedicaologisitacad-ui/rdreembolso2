import { rota, soMetodo, corpo, HttpError, senhaOk, motoristaAtivo, dtoMotorista, assinar } from './_lib.js';

export default rota(async (req, res) => {
  soMetodo(req, 'POST');
  const { cod, senha } = corpo(req);
  const c = String(cod ?? '').trim(), s = String(senha ?? '').trim();
  if (!c || !s) throw new HttpError(400, 'Informe código e senha.');
  if (!/^[A-Za-z0-9]{1,20}$/.test(c) || !senhaOk(c, s)) throw new HttpError(401, 'Código ou senha incorretos.', { motivo: 'senha' });
  const m = await motoristaAtivo(c);
  if (!m) throw new HttpError(403, 'Código não cadastrado ou inativo. Procure a empresa.', { motivo: 'inativo' });
  res.status(200).json({ ok: true, token: assinar({ cod: m.codigo }), motorista: dtoMotorista(m) });
});
