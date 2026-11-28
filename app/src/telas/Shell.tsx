import { useCallback, useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import type { Base } from '../lib/dados'
import { carregarBase, iaDisponivel } from '../lib/dados'
import { marcarRelatorioVisto } from '../lib/notificacoes'
import FormLancamento from './FormLancamento'
import Central from './Central'
import Lancamentos from './Lancamentos'
import Mais from './Mais'
import Orcamento from './Orcamento'
import Contas from './Contas'

type Aba = 'inicio' | 'lancar' | 'contas' | 'orcamento' | 'mais'

const ABAS: { id: Aba; nome: string }[] = [
  { id: 'inicio', nome: 'Início' },
  { id: 'lancar', nome: 'Lançar' },
  { id: 'contas', nome: 'Contas' },
  { id: 'orcamento', nome: 'Orçamento' },
  { id: 'mais', nome: 'Mais' },
]

export default function Shell({ sessao, onBloquear }: { sessao: Session; onBloquear: () => void }) {
  // Abre na aba pedida pela notificação (?aba=contas, ?aba=orcamento, ?aba=lancar).
  const [aba, setAba] = useState<Aba>(() => {
    const a = new URLSearchParams(window.location.search).get('aba')
    return (['inicio', 'lancar', 'contas', 'orcamento', 'mais'] as const).includes(a as Aba) ? (a as Aba) : 'inicio'
  })
  const [base, setBase] = useState<Base | null>(null)
  const [iaAtiva, setIaAtiva] = useState(false)
  const [erro, setErro] = useState('')

  const recarregarBase = useCallback(() => {
    carregarBase().then(setBase).catch(() => setErro('Não foi possível carregar os dados. Verifique a conexão.'))
  }, [])

  useEffect(() => { recarregarBase(); iaDisponivel().then(setIaAtiva).catch(() => setIaAtiva(false)) }, [recarregarBase])
  useEffect(() => {
    marcarRelatorioVisto().catch(() => {})
    if (window.location.search) window.history.replaceState(null, '', '/')
  }, [])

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
          <Central onIr={(a) => { if ((['inicio', 'lancar', 'contas', 'orcamento', 'mais'] as const).includes(a as Aba)) setAba(a as Aba) }} />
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
            {aba === 'contas' && <Contas base={base} recarregarBase={recarregarBase} />}
            {aba === 'orcamento' && <Orcamento base={base} recarregarBase={recarregarBase} />}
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

