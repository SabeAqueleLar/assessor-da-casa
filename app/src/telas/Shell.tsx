import { useCallback, useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import type { Base } from '../lib/dados'
import { carregarBase, iaDisponivel } from '../lib/dados'
import FormLancamento from './FormLancamento'
import Lancamentos from './Lancamentos'
import Mais from './Mais'

type Aba = 'inicio' | 'lancar' | 'contas' | 'orcamento' | 'mais'

const ABAS: { id: Aba; nome: string }[] = [
  { id: 'inicio', nome: 'Início' },
  { id: 'lancar', nome: 'Lançar' },
  { id: 'contas', nome: 'Contas' },
  { id: 'orcamento', nome: 'Orçamento' },
  { id: 'mais', nome: 'Mais' },
]

export default function Shell({ sessao, onBloquear }: { sessao: Session; onBloquear: () => void }) {
  const [aba, setAba] = useState<Aba>('inicio')
  const [base, setBase] = useState<Base | null>(null)
  const [iaAtiva, setIaAtiva] = useState(false)
  const [erro, setErro] = useState('')

  const recarregarBase = useCallback(() => {
    carregarBase().then(setBase).catch(() => setErro('Não foi possível carregar os dados. Verifique a conexão.'))
  }, [])

  useEffect(() => { recarregarBase(); iaDisponivel().then(setIaAtiva).catch(() => setIaAtiva(false)) }, [recarregarBase])

  const nome = base?.membros.find((m) => m.user_id === sessao.user.id)?.nome ?? ''
  const semAcesso = base && !base.membros.some((m) => m.user_id === sessao.user.id)

  return (
    <div className="shell">
      <header className="topo">
        <div>
          <small className="mut">Assessor da Casa</small>
          <h1>{nome ? `Olá, ${nome}` : 'Olá'}</h1>
        </div>
        <div className="acoes">
          <button className="sec" onClick={onBloquear}>Bloquear</button>
        </div>
      </header>
      <main className="conteudo">
        {erro && <p className="erro">{erro}</p>}
        {semAcesso && <p className="erro">Sua conta não está na lista do lar.</p>}
        {!base ? <p className="mut">Carregando…</p> : (
          <>
            {aba === 'inicio' && <Lancamentos base={base} iaAtiva={iaAtiva} recarregarBase={recarregarBase} />}
            {aba === 'lancar' && (
              <section className="cartao">
                <h2>Novo lançamento</h2>
                <FormLancamento base={base} iaAtiva={iaAtiva} onSalvo={recarregarBase} />
              </section>
            )}
            {aba === 'contas' && <section className="cartao"><h2>Contas</h2><p className="mut">Em construção: contas bancárias, cartões, faturas e vencimentos (etapas 9 a 11).</p></section>}
            {aba === 'orcamento' && <section className="cartao"><h2>Orçamento</h2><p className="mut">Em construção: grupos AUVP, projeção e relatórios (etapa 14).</p></section>}
            {aba === 'mais' && <Mais base={base} recarregarBase={recarregarBase} iaAtiva={iaAtiva} />}
          </>
        )}
      </main>
      <nav className="abas" aria-label="Seções">
        {ABAS.map((a) => (
          <button key={a.id} className={a.id === aba ? 'ativa' : ''} onClick={() => setAba(a.id)} aria-current={a.id === aba ? 'page' : undefined}>{a.nome}</button>
        ))}
      </nav>
    </div>
  )
}

