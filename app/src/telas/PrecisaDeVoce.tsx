import { useEffect, useState } from 'react'
import { supabase, brl } from '../lib/supabase'
import { fmtData, hoje } from '../lib/dados'

type Item = { id: string; titulo: string; texto: string; tom: 'vermelho' | 'ambar' | ''; ir: 'pagar' | 'renda' }

// Início: só o que pede ação (contas atrasadas, contas que vencem em até 3 dias, holerite para conferir).
export default function PrecisaDeVoce({ onIr }: { onIr: (sub: 'pagar' | 'renda') => void }) {
  const [itens, setItens] = useState<Item[]>([])
  const [aberto, setAberto] = useState(false)
  useEffect(() => {
    const hj = hoje()
    const lim = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10)
    Promise.all([
      supabase.from('vencimentos').select('id,descricao,valor,vencimento').is('excluido_em', null).eq('status', 'aberta').lte('vencimento', lim).order('vencimento'),
      supabase.from('holerites_recebidos').select('id', { count: 'exact', head: true }).eq('status', 'pendente'),
    ]).then(([v, h]) => {
      const lista: Item[] = ((v.data ?? []) as { id: string; descricao: string; valor: number | null; vencimento: string }[]).map((x) => {
        const d = Math.round((Date.parse(x.vencimento + 'T12:00') - Date.parse(hj + 'T12:00')) / 864e5)
        return {
          id: x.id, titulo: `${x.descricao}${x.valor != null ? ` · ${brl(x.valor)}` : ''}`,
          texto: d < 0 ? `Atrasada · venceu ${fmtData(x.vencimento)}` : d === 0 ? 'Vence hoje' : d === 1 ? 'Vence amanhã' : `Vence ${fmtData(x.vencimento)}`,
          tom: d < 0 ? 'vermelho' : d <= 1 ? 'ambar' : '', ir: 'pagar',
        }
      })
      if (!h.error && (h.count ?? 0) > 0) lista.push({ id: 'holerite', titulo: `${h.count} holerite${h.count! > 1 ? 's' : ''} para conferir`, texto: 'Chegou por e-mail', tom: '', ir: 'renda' })
      setItens(lista)
    })
  }, [])
  if (!itens.length) return null
  const visiveis = aberto ? itens : itens.slice(0, 2)
  return (
    <div className="precisa">
      <h2>Precisa de você</h2>
      {visiveis.map((i) => (
        <button key={i.id} className={`pv-item ${i.tom}`} onClick={() => onIr(i.ir)}>
          <span><strong>{i.titulo}</strong><small>{i.texto}</small></span><span aria-hidden>›</span>
        </button>
      ))}
      {itens.length > 2 && <button className="link" onClick={() => setAberto(!aberto)}>{aberto ? 'Mostrar menos' : `Ver mais ${itens.length - 2}`}</button>}
    </div>
  )
}
