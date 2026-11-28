import { useCallback, useEffect, useState } from 'react'
import { supabase, brl } from '../lib/supabase'
import type { Base, Lancamento } from '../lib/dados'
import { fmtData, fmtDataHora } from '../lib/dados'

export default function Mais({ base, recarregarBase, iaAtiva }: { base: Base; recarregarBase: () => void; iaAtiva: boolean }) {
  const [secao, setSecao] = useState<'menu' | 'lixeira' | 'regras'>('menu')
  const [lixeira, setLixeira] = useState<Lancamento[]>([])

  const carregarLixeira = useCallback(async () => {
    const limite = new Date(Date.now() - 30 * 864e5).toISOString()
    const { data } = await supabase.from('lancamentos').select('*').not('excluido_em', 'is', null).gte('excluido_em', limite).order('excluido_em', { ascending: false })
    setLixeira((data ?? []) as Lancamento[])
  }, [])

  useEffect(() => { if (secao === 'lixeira') carregarLixeira() }, [secao, carregarLixeira])

  async function restaurar(id: string) {
    await supabase.from('lancamentos').update({ excluido_em: null }).eq('id', id)
    carregarLixeira()
  }

  async function mudarRegra(id: string, categoria_id: string) {
    await supabase.from('regras').update({ categoria_id }).eq('id', id)
    recarregarBase()
  }

  async function apagarRegra(id: string) {
    await supabase.from('regras').update({ excluido_em: new Date().toISOString() }).eq('id', id)
    recarregarBase()
  }

  if (secao === 'lixeira') {
    return (
      <section className="pilha">
        <button className="link volta" onClick={() => setSecao('menu')}>← Voltar</button>
        <div className="cartao">
          <h2>Lixeira</h2>
          <p className="mut sm">Itens excluídos nos últimos 30 dias.</p>
          <ul className="itens">
            {lixeira.map((l) => (
              <li key={l.id}>
                <div className="item-txt"><strong>{l.descricao}</strong><span className="mut sm">{fmtData(l.data)} · {brl(l.valor)} · excluído {fmtDataHora(l.excluido_em!)}</span></div>
                <button className="sec" onClick={() => restaurar(l.id)}>Restaurar</button>
              </li>
            ))}
            {!lixeira.length && <li className="mut">A lixeira está vazia.</li>}
          </ul>
        </div>
      </section>
    )
  }

  if (secao === 'regras') {
    const despesas = base.categorias.filter((c) => c.tipo === 'despesa')
    return (
      <section className="pilha">
        <button className="link volta" onClick={() => setSecao('menu')}>← Voltar</button>
        <div className="cartao">
          <h2>Regras de categorização</h2>
          <p className="mut sm">Quando a descrição ou o estabelecimento contém o texto, o app usa a categoria. As regras nascem quando vocês categorizam um lançamento.</p>
          <ul className="itens">
            {[...base.regras].sort((a, b) => a.padrao.localeCompare(b.padrao)).map((r) => (
              <li key={r.id}>
                <div className="item-txt"><strong>{r.padrao}</strong></div>
                <select aria-label={`Categoria de ${r.padrao}`} value={r.categoria_id} onChange={(e) => mudarRegra(r.id, e.target.value)}>
                  {despesas.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
                </select>
                <button className="sec" onClick={() => apagarRegra(r.id)} aria-label={`Apagar regra ${r.padrao}`}>Apagar</button>
              </li>
            ))}
            {!base.regras.length && <li className="mut">Nenhuma regra ainda.</li>}
          </ul>
        </div>
      </section>
    )
  }

  return (
    <section className="pilha">
      <div className="cartao menu">
        <button onClick={() => setSecao('regras')}>Regras de categorização <span className="mut">{base.regras.length}</span></button>
        <button onClick={() => setSecao('lixeira')}>Lixeira</button>
      </div>
      <div className="cartao">
        <h2>Inteligência artificial</h2>
        <p className="mut">{iaAtiva ? 'Ativa, com limite de US$ 2 por mês.' : 'Desligada: aguardando liberação da API. O app funciona com lançamento manual e regras.'}</p>
      </div>
      <div className="cartao">
        <p className="mut sm">Em construção: reembolsos, sazonais (etapa 13), avisos (etapa 15) e exportação para planilha.</p>
        <button className="sec" onClick={() => supabase.auth.signOut()}>Sair da conta</button>
      </div>
    </section>
  )
}
