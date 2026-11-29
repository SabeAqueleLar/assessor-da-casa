import { useCallback, useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import type { Base } from '../lib/dados'
import { carregarBase, iaDisponivel } from '../lib/dados'
import { marcarRelatorioVisto } from '../lib/notificacoes'
import Captura from './Captura'
import Central from './Central'
import Lancamentos from './Lancamentos'
import Mais from './Mais'
import Orcamento from './Orcamento'
import Contas from './Contas'
import type { SubContas } from './Contas'
import Toast from './Toast'

export type Aba = 'inicio' | 'lancar' | 'contas' | 'orcamento' | 'mais'

// 1ª tela: Assessor (print, comprovante, mensagem ou áudio). 2ª: Painel (orçamento em barras).
const I = (d: string) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
const ABAS: { id: Aba; nome: string; icone: React.ReactNode }[] = [
  { id: 'lancar', nome: 'Assessor', icone: I('M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3zM19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z') },
  { id: 'orcamento', nome: 'Painel', icone: I('M4 20V10M10 20V4M16 20v-7M22 20H2') },
  { id: 'inicio', nome: 'Extrato', icone: I('M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01') },
  { id: 'contas', nome: 'Contas', icone: I('M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7zM3 10h18M7 15h4') },
  { id: 'mais', nome: 'Mais', icone: I('M5 12h.01M12 12h.01M19 12h.01') },
]

export default function Shell({ sessao, onBloquear }: { sessao: Session; onBloquear: () => void }) {
  // Abre sempre no Assessor, salvo quando a notificação pede outra aba (?aba=contas, ?aba=orcamento...).
  const [aba, setAba] = useState<Aba>(() => {
    const a = new URLSearchParams(window.location.search).get('aba')
    return (['inicio', 'lancar', 'contas', 'orcamento', 'mais'] as const).includes(a as Aba) ? (a as Aba) : 'lancar'
  })
  const [base, setBase] = useState<Base | null>(null)
  const [iaAtiva, setIaAtiva] = useState(false)
  const [erro, setErro] = useState('')
  const [subContas, setSubContas] = useState<{ sub: SubContas } | undefined>(undefined)
  const [secaoMais, setSecaoMais] = useState<{ secao: string } | undefined>(undefined)
  // Navegação vinda de outras telas (Primeiros passos, atalhos do Painel).
  const irPara = useCallback((a: Aba, sub?: string) => {
    if (a === 'contas' && sub) setSubContas({ sub: sub as SubContas })
    if (a === 'mais' && sub) setSecaoMais({ secao: sub })
    setAba(a)
  }, [])

  const recarregarBase = useCallback(() => {
    carregarBase().then(setBase).catch(() => setErro('Não foi possível carregar os dados. Verifique a conexão.'))
  }, [])

  // Cada aba abre no topo (o chat rola sozinho até a última mensagem).
  useEffect(() => { if (aba !== 'lancar') { window.scrollTo(0, 0); document.querySelector('.conteudo')?.scrollTo?.(0, 0) } }, [aba])
  useEffect(() => { recarregarBase(); iaDisponivel().then(setIaAtiva).catch(() => setIaAtiva(false)) }, [recarregarBase])
  useEffect(() => {
    marcarRelatorioVisto().catch(() => {})
    if (window.location.search) window.history.replaceState(null, '', '/')
  }, [])

  // Cabeçalho some ao rolar para baixo e volta ao rolar para cima (sobra mais espaço para as listas).
  const [topoOculto, setTopoOculto] = useState(false)
  useEffect(() => {
    let ultimo = window.scrollY
    const rolar = () => {
      const y = window.scrollY
      if (Math.abs(y - ultimo) < 8) return
      setTopoOculto(y > ultimo && y > 80)
      ultimo = y
    }
    window.addEventListener('scroll', rolar, { passive: true })
    return () => window.removeEventListener('scroll', rolar)
  }, [])
  useEffect(() => setTopoOculto(false), [aba])

  const nome = base?.membros.find((m) => m.user_id === sessao.user.id)?.nome ?? ''
  const semAcesso = base && !base.membros.some((m) => m.user_id === sessao.user.id)

  return (
    <div className={`shell${topoOculto && aba !== 'lancar' ? ' topo-oculto' : ''}`}>
      <header className="topo">
        <div className="ola">
          <img src="/icon-192.png" alt="" width={38} height={38} />
          <div>
            <small className="mut">Assessor da Casa</small>
            <h1>{nome ? `Olá, ${nome}` : 'Olá'}</h1>
          </div>
        </div>
        <div className="acoes">
          <Central onIr={(a) => { if ((['inicio', 'lancar', 'contas', 'orcamento', 'mais'] as const).includes(a as Aba)) setAba(a as Aba) }} />
          <button className="icone-btn" onClick={onBloquear} aria-label="Bloquear" title="Bloquear">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
          </button>
        </div>
      </header>
      <main className="conteudo">
        {erro && <p className="erro">{erro}</p>}
        {semAcesso && <p className="erro">Sua conta não está na lista do lar.</p>}
        {!base ? <p className="mut">Carregando…</p> : (
          <>
            {aba === 'inicio' && <Lancamentos base={base} iaAtiva={iaAtiva} recarregarBase={recarregarBase} />}
            {aba === 'lancar' && <Captura base={base} iaAtiva={iaAtiva} onSalvo={recarregarBase} meuNome={nome} meuId={sessao.user.id} />}
            {aba === 'contas' && <Contas base={base} recarregarBase={recarregarBase} inicial={subContas?.sub} />}
            {aba === 'orcamento' && <Orcamento base={base} recarregarBase={recarregarBase} irPara={irPara} />}
            {aba === 'mais' && <Mais base={base} recarregarBase={recarregarBase} iaAtiva={iaAtiva} inicial={secaoMais?.secao} />}
          </>
        )}
      </main>
      <nav className="abas" aria-label="Seções">
        {ABAS.map((a) => (
          <button key={a.id} className={a.id === aba ? 'ativa' : ''} onClick={() => { setSubContas(undefined); setSecaoMais(undefined); setAba(a.id) }} aria-current={a.id === aba ? 'page' : undefined}>{a.icone}<span>{a.nome}</span></button>
        ))}
      </nav>
      <Toast topo={aba === 'lancar'} />
    </div>
  )
}

