import { useCallback, useEffect, useRef, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from './lib/supabase'
import Login from './telas/Login'
import Pin from './telas/Pin'
import Shell from './telas/Shell'
import NovaSenha from './telas/NovaSenha'

const BLOQUEIO_MS = 5 * 60 * 1000

export default function App() {
  const [sessao, setSessao] = useState<Session | null | undefined>(undefined)
  const [desbloqueado, setDesbloqueado] = useState(false)
  const [recuperando, setRecuperando] = useState(false)
  const ultimaAtividade = useRef(Date.now())

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSessao(data.session))
    const { data } = supabase.auth.onAuthStateChange((e, s) => {
      setSessao(s)
      if (e === 'PASSWORD_RECOVERY') setRecuperando(true)
      if (!s) setDesbloqueado(false)
    })
    return () => data.subscription.unsubscribe()
  }, [])

  const bloquear = useCallback(() => setDesbloqueado(false), [])

  // Bloqueio automático: 5 minutos sem uso ou app em segundo plano por 5 minutos.
  useEffect(() => {
    if (!desbloqueado) return
    const marcar = () => { ultimaAtividade.current = Date.now() }
    const eventos = ['pointerdown', 'keydown', 'scroll', 'touchstart']
    eventos.forEach((ev) => window.addEventListener(ev, marcar, { passive: true }))
    const timer = setInterval(() => {
      if (Date.now() - ultimaAtividade.current > BLOQUEIO_MS) bloquear()
    }, 15000)
    const vis = () => {
      if (document.visibilityState === 'visible' && Date.now() - ultimaAtividade.current > BLOQUEIO_MS) bloquear()
      if (document.visibilityState === 'hidden') marcar()
    }
    document.addEventListener('visibilitychange', vis)
    return () => {
      eventos.forEach((ev) => window.removeEventListener(ev, marcar))
      clearInterval(timer)
      document.removeEventListener('visibilitychange', vis)
    }
  }, [desbloqueado, bloquear])

  if (sessao === undefined) return <div className="carregando">Carregando…</div>
  if (!sessao) return <Login />
  if (recuperando) return <NovaSenha onFim={() => setRecuperando(false)} />
  if (!desbloqueado)
    return <Pin email={sessao.user.email ?? ''} uid={sessao.user.id} onOk={() => { ultimaAtividade.current = Date.now(); setDesbloqueado(true) }} />
  return <Shell sessao={sessao} onBloquear={bloquear} />
}
