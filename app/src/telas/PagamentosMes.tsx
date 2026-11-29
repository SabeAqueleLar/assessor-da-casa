import { useCallback, useEffect, useState } from 'react'
import { supabase, brl } from '../lib/supabase'
import type { Base } from '../lib/dados'
import { fmtData, hoje } from '../lib/dados'
import { faturaDaCompetencia, faturaDe } from '../lib/financas'

const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro']
type Item = { id: string; nome: string; valor: number | null; vencimento: string; pago: boolean; pago_em: string | null; tipo: 'conta' | 'fatura' }

// Visão do mês: tudo o que vence no mês (contas e faturas de cartão), o que já foi pago e o que falta.
export default function PagamentosMes({ base }: { base: Base }) {
  const [mes, setMes] = useState(() => hoje().slice(0, 7))
  const [itens, setItens] = useState<Item[]>([])
  const [verPagas, setVerPagas] = useState(false)
  const hj = hoje()

  const carregar = useCallback(async () => {
    const [y, m] = mes.split('-').map(Number)
    const fim = `${mes}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`
    const ini3 = new Date(y, m - 4, 1)
    const desde = `${ini3.getFullYear()}-${String(ini3.getMonth() + 1).padStart(2, '0')}-01`
    const [v, f, l] = await Promise.all([
      supabase.from('vencimentos').select('id,descricao,valor,vencimento,status,pago_em').is('excluido_em', null).gte('vencimento', `${mes}-01`).lte('vencimento', fim),
      supabase.from('faturas').select('id,cartao_id,competencia,status,pago_em').is('excluido_em', null).eq('competencia', `${mes}-01`),
      base.cartoes.length
        ? supabase.from('lancamentos').select('cartao_id,valor,data,tipo').is('excluido_em', null).not('cartao_id', 'is', null).gte('data', desde).lte('data', fim)
        : Promise.resolve({ data: [] as { cartao_id: string; valor: number; data: string; tipo: string }[] }),
    ])
    const lista: Item[] = (v.data ?? []).map((x) => ({ id: x.id, nome: x.descricao, valor: x.valor != null ? Number(x.valor) : null, vencimento: x.vencimento, pago: x.status === 'paga', pago_em: x.pago_em, tipo: 'conta' }))
    for (const c of base.cartoes) {
      const fat = faturaDaCompetencia(c, `${mes}-01`)
      const total = (l.data ?? []).filter((x) => x.cartao_id === c.id && faturaDe(c, x.data).competencia === `${mes}-01`)
        .reduce((s, x) => s + (x.tipo === 'receita' ? -1 : 1) * Number(x.valor), 0)
      const reg = (f.data ?? []).find((x) => x.cartao_id === c.id)
      if (!reg && total <= 0) continue
      lista.push({ id: `fat-${c.id}`, nome: `Fatura ${c.apelido}`, valor: Math.round(total * 100) / 100, vencimento: fat.vencimento, pago: reg?.status === 'paga', pago_em: reg?.pago_em ?? null, tipo: 'fatura' })
    }
    setItens(lista.sort((a, b) => a.vencimento.localeCompare(b.vencimento)))
  }, [mes, base.cartoes])

  useEffect(() => { carregar() }, [carregar])

  const [y, m] = mes.split('-').map(Number)
  const mudar = (k: number) => { const d = new Date(y, m - 1 + k, 1); setMes(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`) }
  const pagas = itens.filter((i) => i.pago)
  const abertas = itens.filter((i) => !i.pago)
  const atrasadas = abertas.filter((i) => i.vencimento < hj)
  const soma = (l: Item[]) => l.reduce((s, i) => s + (i.valor ?? 0), 0)
  const semValor = abertas.filter((i) => i.valor == null).length
  const pct = itens.length ? Math.round((pagas.length / itens.length) * 100) : 0
  const dias = (iso: string) => Math.round((Date.parse(iso + 'T12:00') - Date.parse(hj + 'T12:00')) / 864e5)
  const quando = (i: Item) => {
    const d = dias(i.vencimento)
    return d < 0 ? `venceu há ${-d} dia${d === -1 ? '' : 's'}` : d === 0 ? 'vence hoje' : d === 1 ? 'vence amanhã' : `vence ${fmtData(i.vencimento)}`
  }

  return (
    <div className="cartao pagamentos-mes">
      <div className="cab">
        <button className="sec" onClick={() => mudar(-1)} aria-label="Mês anterior">‹</button>
        <h2 className="centro">Pagamentos de {MESES[m - 1].toLowerCase()}</h2>
        <button className="sec" onClick={() => mudar(1)} aria-label="Próximo mês">›</button>
      </div>
      {!itens.length ? <p className="mut sm">Nenhuma conta ou fatura vence neste mês.</p> : <>
        <div className="pm-resumo">
          <div><strong>{pagas.length} de {itens.length}</strong><span className="mut sm">pagas</span></div>
          <div><strong className="ok">{brl(soma(pagas))}</strong><span className="mut sm">já pago</span></div>
          <div><strong className={atrasadas.length ? 'erro' : ''}>{brl(soma(abertas))}</strong><span className="mut sm">falta pagar{semValor ? ` (+${semValor} sem valor)` : ''}</span></div>
        </div>
        <div className="pm-barra" role="img" aria-label={`${pct}% das contas pagas`}><span style={{ width: `${pct}%` }} /></div>
        {atrasadas.length > 0 && <p className="erro sm">⚠️ {atrasadas.length} conta{atrasadas.length > 1 ? 's' : ''} vencida{atrasadas.length > 1 ? 's' : ''} sem pagamento.</p>}
        {!abertas.length && <p className="ok sm">✓ Tudo pago neste mês.</p>}
        <ul className="pm-lista">
          {abertas.map((i) => (
            <li key={i.id} className={dias(i.vencimento) < 0 ? 'atrasada' : dias(i.vencimento) <= 3 ? 'proxima' : ''}>
              <span className="pm-marca" aria-hidden>○</span>
              <span className="pm-nome">{i.nome}<small className="mut">{i.tipo === 'fatura' ? 'cartão · ' : ''}{quando(i)}</small></span>
              <span className="pm-valor">{i.valor != null ? brl(i.valor) : '—'}</span>
            </li>
          ))}
          {verPagas && pagas.map((i) => (
            <li key={i.id} className="paga">
              <span className="pm-marca" aria-hidden>✓</span>
              <span className="pm-nome">{i.nome}<small className="mut">pago{i.pago_em ? ` em ${fmtData(i.pago_em)}` : ''}</small></span>
              <span className="pm-valor">{i.valor != null ? brl(i.valor) : '—'}</span>
            </li>
          ))}
        </ul>
        {pagas.length > 0 && <button className="link" onClick={() => setVerPagas(!verPagas)}>{verPagas ? 'Ocultar as pagas' : `Ver as ${pagas.length} pagas`}</button>}
        {abertas.length > 0 && <p className="mut sm">Para marcar como paga, use "Paguei" em Vencimentos ou na fatura do cartão, com o comprovante.</p>}
      </>}
    </div>
  )
}
