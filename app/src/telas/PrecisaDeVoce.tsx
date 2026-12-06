import { useEffect, useState } from 'react'
import { supabase, brl, num } from '../lib/supabase'
import type { Base } from '../lib/dados'
import { fmtData, hoje } from '../lib/dados'
import { usePlano } from './PlanoVale'

type Item = { id: string; titulo: string; valor: number | null; texto: string; tom: 'vermelho' | 'ambar' | ''; ir: 'pagar' | 'renda' }
type Ultimo = { id: string; descricao: string; valor: number; data: string; tipo: string; criado_por: string | null }

// Início: um número (quanto dá para gastar até o próximo dinheiro entrar), o que pede ação e os últimos registros.
export default function PrecisaDeVoce({ base, onIr }: { base: Base; onIr: (sub: 'pagar' | 'renda') => void }) {
  const [itens, setItens] = useState<Item[]>([])
  const [ultimos, setUltimos] = useState<Ultimo[]>([])
  const [aberto, setAberto] = useState(false)
  const plano = usePlano(base, hoje().slice(0, 7))

  useEffect(() => {
    const hj = hoje()
    const lim = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10)
    Promise.all([
      supabase.from('vencimentos').select('id,descricao,valor,vencimento').is('excluido_em', null).eq('status', 'aberta').lte('vencimento', lim).order('vencimento'),
      supabase.from('holerites_recebidos').select('id', { count: 'exact', head: true }).eq('status', 'pendente'),
      supabase.from('lancamentos').select('id,descricao,valor,data,tipo,criado_por').is('excluido_em', null).order('criado_em', { ascending: false }).limit(2),
    ]).then(([v, h, u]) => {
      const lista: Item[] = ((v.data ?? []) as { id: string; descricao: string; valor: number | null; vencimento: string }[]).map((x) => {
        const d = Math.round((Date.parse(x.vencimento + 'T12:00') - Date.parse(hj + 'T12:00')) / 864e5)
        return {
          id: x.id, titulo: x.descricao, valor: x.valor != null ? Number(x.valor) : null,
          texto: d < 0 ? 'Atrasada' : d === 0 ? 'Vence hoje' : d === 1 ? 'Vence amanhã' : `Vence ${fmtData(x.vencimento)}`,
          tom: d < 0 ? 'vermelho' : d <= 1 ? 'ambar' : '', ir: 'pagar',
        }
      })
      if (!h.error && (h.count ?? 0) > 0) lista.push({ id: 'holerite', titulo: `${h.count} holerite${h.count! > 1 ? 's' : ''} para conferir`, valor: null, texto: 'Chegou por e-mail', tom: '', ir: 'renda' })
      setItens(lista)
      setUltimos((u.data ?? []) as Ultimo[])
    })
  }, [])

  const k = Math.max(0, plano.atual)
  const e = plano.etapas[k]
  const c = plano.calc[k]
  const prox = plano.etapas[k + 1]
  const livre = c ? Math.max(0, Math.round((c.sobra - c.guardar) * 100) / 100) : null
  const visiveis = aberto ? itens : itens.slice(0, 3)
  const quem = (id: string | null) => base.membros.find((m) => m.user_id === id)?.nome ?? ''

  return (
    <div className="inicio-resumo">
      {e && c && livre != null && (
        <section className="ir-hero">
          <span className="mut sm">Livre até dia {e.fim}</span>
          <strong className={c.sobra < 0 ? 'erro' : ''}>{c.sobra < 0 ? `−${brl(-c.sobra)}` : brl(livre)}</strong>
          <p className="sm">
            {c.sobra < 0 ? `As contas até dia ${e.fim} passam do que entrou. `
              : c.guardar > 0 ? `${brl(c.guardar)} guardados para as contas do dia ${prox ? Number(prox.data.slice(8, 10)) : ''}. `
              : 'Já descontadas as contas até lá. '}
            <button className="link" onClick={() => onIr('pagar')}>Ver plano</button>
          </p>
        </section>
      )}
      {itens.length > 0 && (
        <section className="ir-bloco">
          <h2>Pede atenção</h2>
          <div className="ir-grupo">
            {visiveis.map((i) => (
              <button key={i.id} className="ir-linha" onClick={() => onIr(i.ir)}>
                <i className={`ponto ${i.tom}`} aria-hidden="true" />
                <span><span>{i.titulo}</span><small className="mut">{i.texto}</small></span>
                <span className="ir-valor">{i.valor != null ? num(i.valor) : ''}</span>
              </button>
            ))}
          </div>
          {itens.length > 3 && <button className="link" onClick={() => setAberto(!aberto)}>{aberto ? 'Mostrar menos' : `Ver mais ${itens.length - 3}`}</button>}
        </section>
      )}
      {ultimos.length > 0 && (
        <section className="ir-bloco">
          <h2>Últimos registros</h2>
          <div className="ir-grupo">
          {ultimos.map((u) => (
            <div key={u.id} className="ir-linha">
              <span><span>{u.descricao}</span><small className="mut">{u.data === hoje() ? 'Hoje' : fmtData(u.data)}{quem(u.criado_por) ? ` · ${quem(u.criado_por)}` : ''}</small></span>
              <span className="ir-valor">{u.tipo === 'receita' ? '+' : ''}{num(u.valor)}</span>
            </div>
          ))}
          </div>
        </section>
      )}
    </div>
  )
}
