import { useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from '../lib/supabase'

type Aba = 'inicio' | 'lancar' | 'contas' | 'orcamento' | 'mais'

const ABAS: { id: Aba; nome: string; etapa: string }[] = [
  { id: 'inicio', nome: 'Início', etapa: '14' },
  { id: 'lancar', nome: 'Lançar', etapa: '8' },
  { id: 'contas', nome: 'Contas', etapa: '9 a 11' },
  { id: 'orcamento', nome: 'Orçamento', etapa: '14' },
  { id: 'mais', nome: 'Mais', etapa: '12 e 13' },
]

export default function Shell({ sessao, onBloquear }: { sessao: Session; onBloquear: () => void }) {
  const [aba, setAba] = useState<Aba>('inicio')
  const [nome, setNome] = useState('')
  const [membros, setMembros] = useState<string[]>([])

  useEffect(() => {
    supabase.from('membros').select('user_id,nome').then(({ data }) => {
      if (!data) return
      setMembros(data.map((m) => m.nome))
      setNome(data.find((m) => m.user_id === sessao.user.id)?.nome ?? '')
    })
  }, [sessao.user.id])

  const atual = ABAS.find((a) => a.id === aba)!

  return (
    <div className="shell">
      <header className="topo">
        <div>
          <small className="mut">Assessor da Casa</small>
          <h1>{nome ? `Olá, ${nome}` : 'Olá'}</h1>
        </div>
        <div className="acoes">
          <button className="sec" onClick={onBloquear}>Bloquear</button>
          <button className="sec" onClick={() => supabase.auth.signOut()}>Sair</button>
        </div>
      </header>
      <main className="conteudo">
        <section className="cartao">
          <h2>{atual.nome}</h2>
          <p className="mut">Em construção — entra na etapa {atual.etapa} do plano.</p>
          {aba === 'inicio' && (
            <p>Acesso confirmado. Membros do lar: <strong>{membros.join(' e ') || '—'}</strong>.</p>
          )}
        </section>
      </main>
      <nav className="abas" aria-label="Seções">
        {ABAS.map((a) => (
          <button key={a.id} className={a.id === aba ? 'ativa' : ''} onClick={() => setAba(a.id)} aria-current={a.id === aba ? 'page' : undefined}>{a.nome}</button>
        ))}
      </nav>
    </div>
  )
}
