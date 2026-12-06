// Espaços: "Meu espaço" (tudo o que eu lancei, compartilhado ou não) ou um projeto compartilhado
// (o que cada participante trouxe para ele). As regras abaixo espelham a função aplicar_compartilhamento do banco.
import type { Base, RegraComp } from './dados'

export type Espaco = { tipo: 'eu' } | { tipo: 'projeto'; id: string }
const CHAVE = 'assessor-espaco'

export function espacoSalvo(base: Base): Espaco {
  let v: string | null = null
  try { v = localStorage.getItem(CHAVE) } catch { /* sem armazenamento */ }
  if (v === 'eu') return { tipo: 'eu' }
  const p = base.projetos.find((x) => x.id === v) ?? base.projetos[0]
  return p ? { tipo: 'projeto', id: p.id } : { tipo: 'eu' }
}
export function salvarEspaco(e: Espaco) {
  try { localStorage.setItem(CHAVE, e.tipo === 'eu' ? 'eu' : e.id) } catch { /* sem armazenamento */ }
}
export const projetoPadrao = (base: Base, uid: string) =>
  base.projetos.find((p) => base.projetoMembros.some((m) => m.projeto_id === p.id && m.user_id === uid))?.id ?? base.projetos[0]?.id ?? null

// Filtro para consultas de lançamentos/receitas/contas conforme o espaço.
type ComEq = { eq: (coluna: string, valor: string | boolean) => ComEq }
export function noEspaco<T>(q: T, e: Espaco | undefined, uid: string): T {
  if (!e) return q
  const x = q as unknown as ComEq
  return (e.tipo === 'eu' ? x.eq('criado_por', uid) : x.eq('projeto_id', e.id).eq('so_eu', false)) as unknown as T
}

type Item = RegraComp['item']
export function itemDe(base: Base, tipo: string, categoriaId: string | null): Item {
  if (tipo === 'receita') return 'renda'
  const c = base.categorias.find((x) => x.id === categoriaId)
  const g = base.grupos.find((x) => x.id === c?.grupo_id)
  if (c && g && /custos? fixos?/i.test(g.nome) && c.conta_mensal !== false) return 'contas_casa'
  if (c && /^(mercado|farm[aá]cia|pets?)$/i.test(c.nome)) return 'mercado'
  return 'resto'
}
export function regraDe(base: Base, uid: string, projetoId: string | null, item: Item) {
  return base.regrasComp.find((r) => r.user_id === uid && r.projeto_id === projetoId && r.item === item)
}
// Onde um registro novo vai aparecer se ninguém escolher: true = só eu.
export function soEuPadrao(base: Base, uid: string, tipo: string, categoriaId: string | null) {
  const r = regraDe(base, uid, projetoPadrao(base, uid), itemDe(base, tipo, categoriaId))
  return r ? r.modo === 'so_eu' || r.modo === 'nada' : false
}

// Quanto da renda de uma pessoa entra no projeto (inteira, valor fixo, percentual ou nada).
export function rendaCompartilhada(base: Base, projetoId: string, pessoa: string, total: number) {
  const uid = base.membros.find((m) => m.nome === pessoa)?.user_id
  const r = uid ? regraDe(base, uid, projetoId, 'renda') : undefined
  if (!r || r.modo === 'inteira' || r.modo === 'sempre') return total
  if (r.modo === 'nada' || r.modo === 'so_eu') return 0
  if (r.modo === 'valor') return Math.min(total, Number(r.valor ?? 0))
  if (r.modo === 'percentual') return Math.round(total * Number(r.valor ?? 0)) / 100
  return total
}
export const nomeProjeto = (base: Base, id: string | null | undefined) => base.projetos.find((p) => p.id === id)?.nome ?? 'Projeto'
