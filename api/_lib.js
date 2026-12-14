// Utilitários compartilhados das funções da API (arquivos com "_" não viram rota no Vercel)
import pg from 'pg';
import crypto from 'node:crypto';

export class HttpError extends Error {
  constructor(status, msg, extra) { super(msg); this.status = status; this.extra = extra; }
}

// ── Banco (Neon) ─────────────────────────────────────────────────────────
let pool;
export function db() {
  if (!pool) {
    if (!process.env.DATABASE_URL) throw new HttpError(500, 'Servidor sem DATABASE_URL configurada.');
    pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1, idleTimeoutMillis: 10000, connectionTimeoutMillis: 10000 });
  }
  return pool;
}
export const q = async (text, params) => (await db().query(text, params)).rows;

// ── Sessão (token assinado, 12 h) ────────────────────────────────────────
function segredo() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 16) throw new HttpError(500, 'Servidor sem SESSION_SECRET configurada (mín. 16 caracteres).');
  return s;
}
const b64u = b => Buffer.from(b).toString('base64url');
export function assinar(payload, horas = 12) {
  const corpo = b64u(JSON.stringify({ ...payload, exp: Date.now() + horas * 3600e3 }));
  const sig = crypto.createHmac('sha256', segredo()).update(corpo).digest('base64url');
  return corpo + '.' + sig;
}
export function verificar(token) {
  const [corpo, sig] = String(token || '').split('.');
  if (!corpo || !sig) return null;
  const esperado = crypto.createHmac('sha256', segredo()).update(corpo).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(esperado);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(corpo, 'base64url').toString());
    return p.exp > Date.now() ? p : null;
  } catch { return null; }
}
// token no cabeçalho Authorization (ou ?t= para imagens)
export function exigirSessao(req) {
  const h = req.headers?.authorization || '';
  const t = h.startsWith('Bearer ') ? h.slice(7) : (req.query?.t || '');
  const p = verificar(t);
  if (!p || !p.cod) throw new HttpError(401, 'Sessão expirada. Entre novamente.', { motivo: 'sessao' });
  return p;
}

// ── Administrador (Painel ADM): token com adm:true, nunca aceito nas rotas de motorista ──
export function exigirAdm(req) {
  const h = req.headers?.authorization || '';
  const t = h.startsWith('Bearer ') ? h.slice(7) : (req.query?.t || '');
  const p = verificar(t);
  if (!p || p.adm !== true) throw new HttpError(401, 'Sessão expirada. Entre novamente.', { motivo: 'sessao' });
  return p;
}
export function senhaAdmOk(senha) {
  const esperada = process.env.ADMIN_SENHA;
  if (!esperada || esperada.length < 8) throw new HttpError(500, 'Servidor sem ADMIN_SENHA configurada (mín. 8 caracteres).');
  const h = x => crypto.createHash('sha256').update(String(x)).digest();
  return crypto.timingSafeEqual(h(senha), h(esperada));
}

// ── Regra de senha atual: DIS + 4 últimos dígitos do código ──────────────
export function gerarSenha(cod) {
  const s = String(cod).trim();
  return 'DIS' + (s.length >= 4 ? s.slice(-4) : s.padStart(4, '0'));
}
export function senhaOk(cod, senha) {
  const esperada = gerarSenha(cod).toLowerCase();
  const a = Buffer.from(String(senha).trim().toLowerCase()), b = Buffer.from(esperada);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ── Motorista ────────────────────────────────────────────────────────────
export async function motoristaAtivo(cod) {
  const r = await q(`SELECT id, codigo, nome, tipo, cpf_cnpj, placa, veiculo, fone, codfornec, situacao
                       FROM reembolso.motoristas WHERE codigo = $1`, [String(cod)]);
  const m = r[0];
  return m && String(m.situacao).trim().toUpperCase() === 'ATIVO' ? m : null;
}
// Token válido E motorista ainda ATIVO no banco (inativar na tabela derruba o acesso na hora)
export async function sessaoAtiva(req) {
  const { cod } = exigirSessao(req);
  const m = await motoristaAtivo(cod);
  if (!m) throw new HttpError(403, 'Seu cadastro não foi encontrado ou está inativo. Procure a empresa.', { motivo: 'inativo' });
  return m;
}
export const dtoMotorista = m => ({
  codigo: m.codigo, nome: m.nome, tipo: m.tipo || '', cpfcnpj: m.cpf_cnpj || '', placa: m.placa || '',
  veiculo: m.veiculo || '', fone: m.fone || '', codfornec: m.codfornec || ''
});

// ── HTTP ─────────────────────────────────────────────────────────────────
export function corpo(req) {
  const b = req.body;
  if (b == null || b === '') return {};
  if (typeof b === 'string') { try { return JSON.parse(b); } catch { throw new HttpError(400, 'Corpo da requisição inválido.'); } }
  return b;
}
export const rota = fn => async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    await fn(req, res);
  } catch (e) {
    const st = e instanceof HttpError ? e.status : 500;
    if (!(e instanceof HttpError)) console.error(e);
    res.status(st).json({ ok: false, msg: e instanceof HttpError ? e.message : 'Erro interno do servidor.', ...(e.extra || {}) });
  }
};
export const soMetodo = (req, m) => { if (req.method !== m) throw new HttpError(405, 'Método não permitido.'); };
