import { useCallback, useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import type { Base } from '../lib/dados'
import { carregarBase, iaDisponivel } from '../lib/dados'
import { marcarRelatorioVisto } from '../lib/notificacoes'
import Captura from './Captura'
import Central from './Central'
import Mais from './Mais'
import Mes from './Mes'
import PrecisaDeVoce from './PrecisaDeVoce'
import type { Espaco } from '../lib/projetos'
import { espacoSalvo, salvarEspaco } from '../lib/projetos'
import Contas from './Contas'
import type { SubContas } from './Contas'
import Toast from './Toast'

export type Aba = 'inicio' | 'mes' | 'contas' | 'mais'
// Endereços antigos (notificações já enviadas): lancar → Início, orcamento → Mês.
const ANTIGAS: Record<string, Aba> = { lancar: 'inicio', orcamento: 'mes', inicio: 'inicio', mes: 'mes', contas: 'contas', mais: 'mais' }

// 4 abas: Início (conversa com o Assessor + o que pede ação), Mês (resumo + lançamentos), Contas, Mais.
const I = (d: string) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
const ABAS: { id: Aba; nome: string; icone: React.ReactNode }[] = [
  { id: 'inicio', nome: 'Início', icone: I('M3 11l9-7 9 7M5 10v10h14V10M10 20v-6h4v6') },
  { id: 'mes', nome: 'Mês', icone: I('M4 20V10M10 20V4M16 20v-7M22 20H2') },
  { id: 'contas', nome: 'Contas', icone: I('M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7zM3 10h18M7 15h4') },
  { id: 'mais', nome: 'Mais', icone: I('M5 12h.01M12 12h.01M19 12h.01') },
]

export default function Shell({ sessao, onBloquear }: { sessao: Session; onBloquear: () => void }) {
  // Abre sempre no Assessor, salvo quando a notificação pede outra aba (?aba=contas, ?aba=orcamento...).
  const [aba, setAba] = useState<Aba>(() => {
    const a = new URLSearchParams(window.location.search).get('aba')
    return (a && ANTIGAS[a]) || 'inicio'
  })
  const [base, setBase] = useState<Base | null>(null)
  const [espaco, setEspaco] = useState<Espaco | null>(null)
  const [menuEspaco, setMenuEspaco] = useState(false)
  useEffect(() => { if (base && !espaco) setEspaco(espacoSalvo(base)) }, [base, espaco])
  const trocarEspaco = (e: Espaco) => { setEspaco(e); salvarEspaco(e); setMenuEspaco(false) }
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
  useEffect(() => { if (aba !== 'inicio') { window.scrollTo(0, 0); document.querySelector('.conteudo')?.scrollTo?.(0, 0) } }, [aba])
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
    <div className={`shell${topoOculto && aba !== 'inicio' ? ' topo-oculto' : ''}`}>
      <header className="topo">
        <div className="ola">
          <img src="/icon-192.png" alt="" width={38} height={38} />
          <div>
            {base && espaco ? (
              <button className="espaco-btn" onClick={() => setMenuEspaco(!menuEspaco)} aria-expanded={menuEspaco} aria-haspopup="menu">
                {espaco.tipo === 'eu' ? 'Meu espaço' : base.projetos.find((p) => p.id === espaco.id)?.nome ?? 'Projeto'} ▾
              </button>
            ) : <small className="mut">Assessor da Casa</small>}
            <h1>{nome ? `Olá, ${nome}` : 'Olá'}</h1>
          </div>
        </div>
        <div className="acoes">
          <Central onIr={(a) => { if (ANTIGAS[a]) setAba(ANTIGAS[a]) }} />
          <button className="icone-btn" onClick={onBloquear} aria-label="Bloquear" title="Bloquear">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
          </button>
        </div>
      </header>
      {menuEspaco && base && (
        <div className="menu-espaco" role="menu">
          <small className="mut">PESSOAL</small>
          <button role="menuitemradio" aria-checked={espaco?.tipo === 'eu'} onClick={() => trocarEspaco({ tipo: 'eu' })}>
            <strong>Meu espaço</strong><span className="mut sm">Só você vê · tudo o que você registra</span></button>
          <small className="mut">PROJETOS COMPARTILHADOS</small>
          {base.projetos.map((p) => {
            const pessoas = base.projetoMembros.filter((m) => m.projeto_id === p.id).map((m) => base.membros.find((x) => x.user_id === m.user_id)?.nome ?? '').filter(Boolean)
            return (
              <button key={p.id} role="menuitemradio" aria-checked={espaco?.tipo === 'projeto' && espaco.id === p.id} onClick={() => trocarEspaco({ tipo: 'projeto', id: p.id })}>
                <strong>{p.nome}</strong><span className="mut sm">{pessoas.join(' e ')} · {pessoas.length} pessoa{pessoas.length > 1 ? 's' : ''}</span></button>
            )
          })}
          <button className="link" onClick={() => { setMenuEspaco(false); irPara('mais', 'projetos') }}>Projetos e compartilhamento</button>
        </div>
      )}
      <main className="conteudo">
        {erro && <p className="erro">{erro}</p>}
        {semAcesso && <p className="erro">Sua conta não está na lista do lar.</p>}
        {!base ? <p className="mut">Carregando…</p> : (
          <>
            {aba === 'inicio' && <>
              <PrecisaDeVoce onIr={(sub) => irPara('contas', sub)} />
              <Captura base={base} iaAtiva={iaAtiva} onSalvo={recarregarBase} meuNome={nome} meuId={sessao.user.id} />
            </>}
            {aba === 'contas' && <Contas base={base} recarregarBase={recarregarBase} inicial={subContas?.sub} />}
            {aba === 'mes' && espaco && <Mes key={espaco.tipo === 'eu' ? 'eu' : espaco.id} base={base} iaAtiva={iaAtiva} recarregarBase={recarregarBase} irPara={irPara} espaco={espaco} uid={sessao.user.id} meuNome={nome} />}
            {aba === 'mais' && <Mais base={base} recarregarBase={recarregarBase} iaAtiva={iaAtiva} inicial={secaoMais?.secao} uid={sessao.user.id} />}
          </>
        )}
      </main>
      <nav className="abas" aria-label="Seções">
        {ABAS.map((a) => (
          <button key={a.id} className={a.id === aba ? 'ativa' : ''} onClick={() => { setSubContas(undefined); setSecaoMais(undefined); setAba(a.id) }} aria-current={a.id === aba ? 'page' : undefined}>{a.icone}<span>{a.nome}</span></button>
        ))}
      </nav>
      <Toast topo={aba === 'inicio'} />
    </div>
  )
}

