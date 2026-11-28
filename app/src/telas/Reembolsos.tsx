import { useCallback, useEffect, useState } from 'react'
import { supabase, brl } from '../lib/supabase'
import type { Base, Lancamento } from '../lib/dados'
import { fmtData, hoje } from '../lib/dados'

// Fluxo da especificação: Solicitar reembolso → Aguardando reembolso → Reembolsado.
// Só "Reembolsado" anula o custo; ao receber, a entrada do dinheiro é registrada ligada ao gasto.
export default function Reembolsos({ base, onMudou }: { base: Base; onMudou?: () => void }) {
  const [lista, setLista] = useState<Lancamento[]>([])
  const [recebendo, setRecebendo] = useState<{ l: Lancamento; conta_id: string; data: string } | null>(null)
  const [mostrarRecebidos, setMostrarRecebidos] = useState(false)

  const carregar = useCallback(async () => {
    let q = supabase.from('lancamentos').select('*').is('excluido_em', null).not('reembolso', 'is', null).order('data', { ascending: false })
    if (!mostrarRecebidos) q = q.neq('reembolso', 'reembolsado')
    const { data } = await q.limit(100)
    setLista((data ?? []) as Lancamento[])
  }, [mostrarRecebidos])
  useEffect(() => { carregar() }, [carregar])

  async function mudar(l: Lancamento, reembolso: 'aguardando' | 'solicitar') {
    await supabase.from('lancamentos').update({ reembolso }).eq('id', l.id)
    carregar(); onMudou?.()
  }

  async function confirmarRecebido() {
    if (!recebendo) return
    const { l, conta_id, data } = recebendo
    const cat = base.categorias.find((c) => c.nome === 'Reembolso' && c.tipo === 'receita')
    await supabase.from('lancamentos').insert({
      tipo: 'receita', descricao: `Reembolso: ${l.descricao}`, valor: l.valor, data,
      categoria_id: cat?.id ?? null, conta_id: conta_id || null, origem: 'outro',
    })
    await supabase.from('lancamentos').update({ reembolso: 'reembolsado' }).eq('id', l.id)
    setRecebendo(null); carregar(); onMudou?.()
  }

  const rotulo = { solicitar: 'Solicitar reembolso', aguardando: 'Aguardando reembolso', reembolsado: 'Reembolsado' } as const
  const pendente = lista.filter((l) => l.reembolso !== 'reembolsado').reduce((s, l) => s + Number(l.valor), 0)

  return (
    <div className="cartao">
      <h2>Reembolsos</h2>
      <p className="mut sm">Pendente de receber: <strong>{brl(pendente)}</strong>. O gasto só deixa de contar no orçamento quando vira "Reembolsado".</p>
      <ul className="itens">
        {lista.map((l) => (
          <li key={l.id} className="coluna">
            <div className="linha-item">
              <div className="item-txt"><strong>{l.descricao}</strong>
                <span className="mut sm">{fmtData(l.data)} · <span className={l.reembolso === 'solicitar' ? 'vermelho' : l.reembolso === 'aguardando' ? 'amarelo' : 'ok'}>{rotulo[l.reembolso!]}</span></span></div>
              <span className="valor">{brl(l.valor)}</span>
            </div>
            {recebendo?.l.id === l.id ? (
              <div className="form bloco">
                <div className="duas">
                  <label>Caiu na conta<select value={recebendo.conta_id} onChange={(e) => setRecebendo({ ...recebendo, conta_id: e.target.value })}><option value="">Escolha</option>{base.contas.map((c) => <option key={c.id} value={c.id}>{c.apelido}</option>)}</select></label>
                  <label>Data<input type="date" value={recebendo.data} onChange={(e) => setRecebendo({ ...recebendo, data: e.target.value })} /></label>
                </div>
                <div className="linha"><button className="pri" onClick={confirmarRecebido}>Confirmar recebimento</button><button className="sec" onClick={() => setRecebendo(null)}>Cancelar</button></div>
              </div>
            ) : l.reembolso !== 'reembolsado' && (
              <div className="linha acoes-item">
                {l.reembolso === 'solicitar' && <button className="link" onClick={() => mudar(l, 'aguardando')}><strong>Já solicitei</strong></button>}
                {l.reembolso === 'aguardando' && <button className="link" onClick={() => setRecebendo({ l, conta_id: l.conta_id ?? base.contas[0]?.id ?? '', data: hoje() })}><strong>Recebi</strong></button>}
                {l.reembolso === 'aguardando' && <button className="link" onClick={() => mudar(l, 'solicitar')}>Voltar para "solicitar"</button>}
              </div>
            )}
          </li>
        ))}
        {!lista.length && <li className="mut">Nenhum reembolso pendente. Marque um gasto como reembolsável no lançamento.</li>}
      </ul>
      <label className="mut sm check"><input type="checkbox" checked={mostrarRecebidos} onChange={(e) => setMostrarRecebidos(e.target.checked)} /> Mostrar os já reembolsados</label>
    </div>
  )
}
