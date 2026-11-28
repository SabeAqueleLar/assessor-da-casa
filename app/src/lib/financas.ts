// Cálculos de saldo, fatura e previsão, usados nas telas de Contas e Cartões.
import type { Cartao, Conta } from './dados'

export type Mov = {
  id?: string; tipo: string; valor: number; data: string; descricao?: string; categoria_id?: string | null
  conta_id: string | null; conta_destino_id: string | null; cartao_id: string | null; receita_prevista_id: string | null
  parcela_num?: number | null; parcela_total?: number | null
}
export type ReceitaPrev = { id: string; descricao: string; pessoa: string; tipo: 'regular' | 'pontual'; valor: number; dia: number | null; data: string | null; conta_id: string | null; ativo: boolean }
export type FaturaReg = { id: string; cartao_id: string; competencia: string; status: string; pago_em: string | null; comprovante_path: string | null }

const p2 = (n: number) => String(n).padStart(2, '0')
const ultimoDia = (y: number, m: number) => new Date(y, m, 0).getDate()   // m = 1..12
export const isoDe = (y: number, m: number, d: number) => {
  const dt = new Date(y, m - 1, 1)
  const yy = dt.getFullYear(), mm = dt.getMonth() + 1
  return `${yy}-${p2(mm)}-${p2(Math.min(d, ultimoDia(yy, mm)))}`
}

// Saldo = saldo informado (fim do dia data_saldo) + entradas − saídas depois dessa data.
// Gasto no cartão não mexe no saldo; o pagamento da fatura (transferência saindo da conta) mexe.
export function saldoConta(c: Conta, movs: Mov[]) {
  let s = Number(c.saldo_inicial)
  for (const m of movs) {
    if (m.data <= c.data_saldo) continue
    const v = Number(m.valor)
    if (m.tipo === 'receita' && m.conta_id === c.id) s += v
    if (m.tipo === 'despesa' && m.conta_id === c.id && !m.cartao_id) s -= v
    if (m.tipo === 'transferencia' && m.conta_id === c.id) s -= v
    if (m.tipo === 'transferencia' && m.conta_destino_id === c.id) s += v
  }
  return Math.round(s * 100) / 100
}

export function diaFechamento(c: Cartao): { dia: number; estimado: boolean } {
  if (c.dia_fechamento) return { dia: c.dia_fechamento, estimado: false }
  const d = c.dia_vencimento - 7
  return { dia: d >= 1 ? d : d + 30, estimado: true }
}

// Compra no dia do fechamento ou depois vai para a fatura seguinte.
export function faturaDe(c: Cartao, dataCompra: string) {
  const [y, m, d] = dataCompra.split('-').map(Number)
  const F = diaFechamento(c).dia
  const V = c.dia_vencimento
  const mesFech = d < F ? m : m + 1
  const fechamento = isoDe(y, mesFech, F)
  const mesVenc = V > F ? mesFech : mesFech + 1
  const vencimento = isoDe(y, mesVenc, V)
  return { competencia: vencimento.slice(0, 7) + '-01', fechamento, vencimento }
}

// Fatura cujo vencimento cai no mês informado (competência = 1º dia do mês do vencimento).
export function faturaDaCompetencia(c: Cartao, competencia: string) {
  const [y, m] = competencia.split('-').map(Number)
  const F = diaFechamento(c).dia
  const V = c.dia_vencimento
  const vencimento = isoDe(y, m, V)
  const mesFech = V > F ? m : m - 1
  const fechamento = isoDe(y, mesFech, F)
  return { competencia, fechamento, vencimento }
}

// Receitas previstas que ainda vão entrar depois de hoje e até a data limite (inclusive).
export function receitasAte(receitas: ReceitaPrev[], movs: Mov[], hoje: string, limite: string) {
  let total = 0
  const itens: { descricao: string; data: string; valor: number }[] = []
  for (const r of receitas) {
    if (!r.ativo) continue
    if (r.tipo === 'pontual') {
      if (r.data && r.data > hoje && r.data <= limite && !movs.some((m) => m.receita_prevista_id === r.id)) {
        total += Number(r.valor); itens.push({ descricao: r.descricao, data: r.data, valor: Number(r.valor) })
      }
      continue
    }
    let [y, m] = hoje.split('-').map(Number)
    for (let i = 0; i < 14; i++) {
      const data = isoDe(y, m, r.dia === 31 ? 31 : r.dia ?? 1)
      if (data > limite) break
      const jaRecebida = movs.some((mv) => mv.receita_prevista_id === r.id && mv.data.slice(0, 7) === data.slice(0, 7))
      if (data > hoje && !jaRecebida) { total += Number(r.valor); itens.push({ descricao: `${r.descricao} (${r.pessoa})`, data, valor: Number(r.valor) }) }
      m++; if (m > 12) { m = 1; y++ }
    }
  }
  return { total, itens }
}

export const CONTAS_DISPONIVEIS = ['corrente', 'carteira', 'poupanca', 'caixinha']
