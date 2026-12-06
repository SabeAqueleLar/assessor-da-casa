import { supabase } from './supabase'

export type Grupo = { id: string; nome: string; pct_principal: number; pct_alternativa: number; pct_personalizada: number | null; ordem: number }
export type Categoria = { id: string; nome: string; grupo_id: string | null; tipo: 'despesa' | 'receita'; limite: number | null; conta_mensal?: boolean; essencial?: boolean }
export type Conta = { id: string; banco: string; apelido: string; titular: string; tipo: string; final4: string | null; saldo_inicial: number; data_saldo: string }
export type Cartao = { id: string; titular: string; banco: string; apelido: string; final4: string | null; dia_vencimento: number; dia_fechamento: number | null; limite?: number | null; juros_rotativo_am?: number | null }
export type Regra = { id: string; padrao: string; tipo_match: 'contem' | 'igual'; categoria_id: string; tipo_lancamento: string | null }
export type Membro = { user_id: string; nome: string }
export type Sazonal = { id: string; nome: string; valor_previsto: number; data_estimada: string; grupo_id: string | null }

export type Lancamento = {
  id: string
  tipo: 'despesa' | 'receita' | 'transferencia'
  descricao: string
  estabelecimento: string | null
  valor: number
  competencia?: string | null
  vencimento_id?: string | null   // conta paga adiantada: mês do vencimento (conta no orçamento desse mês)
  data: string
  categoria_id: string | null
  conta_id: string | null
  conta_destino_id: string | null
  cartao_id: string | null
  origem: string | null
  parcela_num: number | null
  parcela_total: number | null
  compra_id: string | null
  status_categoria: 'confirmada' | 'a_confirmar' | 'duvida'
  categorizado_por: 'manual' | 'regra' | 'ia' | 'extrato'
  conferido: boolean
  reembolso: 'solicitar' | 'aguardando' | 'reembolsado' | null
  anexo_path: string | null
  criado_por: string | null
  criado_em: string
  atualizado_por: string | null
  atualizado_em: string
  excluido_em: string | null
  projeto_id?: string | null
  so_eu?: boolean | null
}

export type Projeto = { id: string; nome: string; criado_por: string | null; criado_em: string }
export type ProjetoMembro = { projeto_id: string; user_id: string; papel: 'dono' | 'editor' }
export type RegraComp = { user_id: string; projeto_id: string; item: 'renda' | 'contas_casa' | 'mercado' | 'resto'; modo: string; valor: number | null }
export type Base = {
  grupos: Grupo[]; categorias: Categoria[]; contas: Conta[]; cartoes: Cartao[]; regras: Regra[]; membros: Membro[]; sazonais: Sazonal[]
  projetos: Projeto[]; projetoMembros: ProjetoMembro[]; regrasComp: RegraComp[]
}

export async function carregarBase(): Promise<Base> {
  const [g, c, ct, cr, r, m, sz, pj, pm, rc] = await Promise.all([
    supabase.from('grupos').select('*').is('excluido_em', null).order('ordem'),
    supabase.from('categorias').select('*').is('excluido_em', null).order('nome'),
    supabase.from('contas_bancarias').select('*').is('excluido_em', null).order('apelido'),
    supabase.from('cartoes').select('*').is('excluido_em', null).order('apelido'),
    supabase.from('regras').select('*').is('excluido_em', null),
    supabase.from('membros').select('user_id,nome'),
    supabase.from('sazonais').select('*').is('excluido_em', null).order('data_estimada'),
    supabase.from('projetos').select('id,nome,criado_por,criado_em').is('arquivado_em', null).order('criado_em'),
    supabase.from('projeto_membros').select('projeto_id,user_id,papel'),
    supabase.from('regras_compartilhamento').select('user_id,projeto_id,item,modo,valor'),
  ])
  return {
    grupos: (g.data ?? []) as Grupo[],
    categorias: (c.data ?? []) as Categoria[],
    contas: (ct.data ?? []) as Conta[],
    cartoes: (cr.data ?? []) as Cartao[],
    regras: (r.data ?? []) as Regra[],
    membros: (m.data ?? []) as Membro[],
    sazonais: (sz.data ?? []) as Sazonal[],
    projetos: (pj.data ?? []) as Projeto[],
    projetoMembros: (pm.data ?? []) as ProjetoMembro[],
    regrasComp: (rc.data ?? []) as RegraComp[],
  }
}

// Normaliza nomes de estabelecimento: minúsculas, sem acento, sem números de loja e símbolos.
export function normalizar(t: string) {
  return t
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\*/g, ' ')
    .replace(/\b\d{2,}\b/g, ' ')
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function acharRegra(regras: Regra[], texto: string): Regra | undefined {
  const n = normalizar(texto)
  if (!n) return undefined
  const iguais = regras.find((r) => r.tipo_match === 'igual' && r.padrao === n)
  if (iguais) return iguais
  // a regra "contém" mais específica (padrão mais longo) vence
  return regras
    .filter((r) => r.tipo_match === 'contem' && r.padrao && n.includes(r.padrao))
    .sort((a, b) => b.padrao.length - a.padrao.length)[0]
}

export const hoje = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function somarMeses(iso: string, n: number) {
  const [y, m, d] = iso.split('-').map(Number)
  const alvo = new Date(y, m - 1 + n, 1)
  const ultimo = new Date(alvo.getFullYear(), alvo.getMonth() + 1, 0).getDate()
  alvo.setDate(Math.min(d, ultimo))
  return `${alvo.getFullYear()}-${String(alvo.getMonth() + 1).padStart(2, '0')}-${String(alvo.getDate()).padStart(2, '0')}`
}

export const fmtData = (iso: string) => iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : ''
export const fmtDataHora = (iso: string) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

export function numero(v: string): number | null {
  const s = v.replace(/[^\d,.-]/g, '')
  const t = s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s
  const n = parseFloat(t)
  return isNaN(n) ? null : Math.round(n * 100) / 100
}

export const ORIGENS: { id: string; nome: string }[] = [
  { id: 'pix', nome: 'Pix' }, { id: 'debito', nome: 'Débito' }, { id: 'cartao', nome: 'Cartão' },
  { id: 'dinheiro', nome: 'Dinheiro' }, { id: 'boleto', nome: 'Boleto' }, { id: 'outro', nome: 'Outro' },
]

export async function enviarAnexo(arquivo: File): Promise<string> {
  const ext = (arquivo.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '')
  const caminho = `${new Date().toISOString().slice(0, 7)}/${crypto.randomUUID()}.${ext}`
  const { error } = await supabase.storage.from('anexos').upload(caminho, arquivo, { contentType: arquivo.type || undefined })
  if (error) throw error
  return caminho
}

export async function linkAnexo(caminho: string) {
  const { data } = await supabase.storage.from('anexos').createSignedUrl(caminho, 300)
  return data?.signedUrl ?? null
}

// Chama a função de IA no servidor. Sem chave configurada, devolve null (o app segue no modo manual).
export type SugestaoIa = {
  tipo: 'despesa' | 'receita' | 'transferencia'; descricao: string; estabelecimento: string | null; valor: number | null;
  data: string | null; categoria: string | null; origem: string | null; duvida: boolean
  eh_holerite?: boolean
  holerite?: null | { funcionario?: string | null; valor_liquido?: number | null; competencia?: string | null; data_pagamento?: string | null; itens?: { descricao: string; tipo: 'acrescimo' | 'desconto'; valor: number }[] }
}

// Prepara um anexo para a IA: imagens são reduzidas (máx. 1600 px, JPEG) para gastar menos; PDF vai como está.
export async function anexoParaIa(arquivo: File): Promise<{ tipo: string; base64: string } | null> {
  const paraB64 = (b: Blob) => new Promise<string>((ok, falha) => {
    const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] ?? ''); r.onerror = falha; r.readAsDataURL(b)
  })
  if (arquivo.type === 'application/pdf') return arquivo.size < 4_000_000 ? { tipo: 'application/pdf', base64: await paraB64(arquivo) } : null
  if (!arquivo.type.startsWith('image/')) return null
  try {
    const img = await createImageBitmap(arquivo)
    const esc = Math.min(1, 1600 / Math.max(img.width, img.height))
    const c = document.createElement('canvas'); c.width = Math.round(img.width * esc); c.height = Math.round(img.height * esc)
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height)
    const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/jpeg', 0.85))
    return blob ? { tipo: 'image/jpeg', base64: await paraB64(blob) } : null
  } catch { return null }
}

export async function iaInterpretar(texto: string, base: Base, arquivo?: File | null): Promise<null | SugestaoIa> {
  const anexo = arquivo ? await anexoParaIa(arquivo) : null
  const { data, error } = await supabase.functions.invoke('ia', {
    body: { acao: 'interpretar', texto, arquivo: anexo, hoje: hoje(), categorias: base.categorias.filter((c) => c.tipo === 'despesa').map((c) => c.nome) },
  })
  if (error || !data || data.erro) return null
  return data.resultado
}

export async function iaDisponivel(): Promise<boolean> {
  const { data, error } = await supabase.functions.invoke('ia', { body: { acao: 'status' } })
  return !error && !!data?.ativa
}

// Provisão mensal de um gasto sazonal: valor previsto dividido pelos meses que faltam (contando o mês atual).
export function provisaoMensal(valor: number, dataEstimada: string, referencia = hoje()) {
  const [y1, m1] = referencia.split('-').map(Number)
  const [y2, m2] = dataEstimada.split('-').map(Number)
  const meses = (y2 - y1) * 12 + (m2 - m1) + 1
  if (meses <= 0) return { meses: 0, porMes: 0 }
  return { meses, porMes: Math.round((valor / meses) * 100) / 100 }
}
