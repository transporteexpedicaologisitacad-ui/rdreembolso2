import { rota, soMetodo, sessaoAtiva, dtoMotorista } from './_lib.js';

// Cadastro atual do motorista logado (relido do banco a cada chamada)
export default rota(async (req, res) => {
  soMetodo(req, 'GET');
  const m = await sessaoAtiva(req);
  res.status(200).json({ ok: true, motorista: dtoMotorista(m) });
});
