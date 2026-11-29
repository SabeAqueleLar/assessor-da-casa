import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { ativarBio, bioAtivaAqui, bioDisponivel, entrarComBio, ofertaRecusada, recusarOferta } from '../lib/biometria'

type Etapa = 'carregando' | 'verificar' | 'criar' | 'confirmar' | 'senha' | 'oferecer'

export default function Pin({ email, uid, onOk: liberar }: { email: string; uid: string; onOk: () => void }) {
  const [etapa, setEtapa] = useState<Etapa>('carregando')
  const [pin, setPin] = useState('')
  const [primeiro, setPrimeiro] = useState('')
  const [senha, setSenha] = useState('')
  const [erro, setErro] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [temBio, setTemBio] = useState(() => bioAtivaAqui(uid))
  const tentouBio = useRef(false)

  async function usarBio() {
    setErro(''); setOcupado(true)
    try { await entrarComBio(uid); liberar() }
    catch (e) {
      setTemBio(bioAtivaAqui(uid))
      const nome = (e as { name?: string })?.name
      if (nome !== 'NotAllowedError' && nome !== 'AbortError') setErro('Não foi possível usar a digital. Digite o PIN.')
    }
    finally { setOcupado(false) }
  }

  // Depois do PIN certo: oferece ativar a digital neste celular (uma vez).
  async function onOk() {
    if (!bioAtivaAqui(uid) && !ofertaRecusada(uid) && await bioDisponivel()) { setPin(''); setEtapa('oferecer'); return }
    liberar()
  }

  async function aceitarBio() {
    setErro(''); setOcupado(true)
    try { await ativarBio(uid); liberar() }
    catch (e) {
      const nome = (e as { name?: string })?.name
      setErro(nome === 'NotAllowedError' ? 'Ativação cancelada.' : 'Não foi possível ativar a digital neste celular.')
    }
    finally { setOcupado(false) }
  }

  useEffect(() => {
    supabase.rpc('tem_pin').then(({ data, error }) => {
      if (error) { setErro('Sua conta ainda não tem acesso ao app.'); setEtapa('verificar'); return }
      setEtapa(data ? 'verificar' : 'criar')
      // Abre a digital sozinha ao entrar na tela, se estiver ativa neste celular.
      if (data && bioAtivaAqui(uid) && !tentouBio.current) { tentouBio.current = true; usarBio() }
    })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  async function concluir(valor: string) {
    setErro('')
    if (etapa === 'verificar') {
      setOcupado(true)
      const { data, error } = await supabase.rpc('verificar_pin', { pin: valor })
      setOcupado(false)
      setPin('')
      if (error) { setErro('Não foi possível verificar. Tente de novo.'); return }
      const r = data as { ok: boolean; motivo?: string; ate?: string; restantes?: number }
      if (r.ok) onOk()
      else if (r.motivo === 'sair') {
        // 10 erros: encerra a sessão; para voltar é preciso entrar com e-mail e senha e criar um PIN novo.
        alert('Muitas tentativas de PIN. Por segurança, entre de novo com e-mail e senha.')
        await supabase.auth.signOut()
      }
      else if (r.motivo === 'bloqueado') {
        const min = r.ate ? Math.max(1, Math.ceil((Date.parse(r.ate) - Date.now()) / 60000)) : 1
        setErro(`Muitas tentativas. Aguarde ${min} minuto${min === 1 ? '' : 's'}.`)
      }
      else setErro(r.restantes != null && r.restantes <= 2 ? `PIN incorreto. Mais ${r.restantes} tentativa${r.restantes === 1 ? '' : 's'} antes do bloqueio.` : 'PIN incorreto.')
    } else if (etapa === 'criar') {
      setPrimeiro(valor); setPin(''); setEtapa('confirmar')
    } else if (etapa === 'confirmar') {
      if (valor !== primeiro) { setErro('Os PINs não conferem. Comece de novo.'); setPin(''); setPrimeiro(''); setEtapa('criar'); return }
      setOcupado(true)
      const { error } = await supabase.rpc('definir_pin', { novo_pin: valor })
      setOcupado(false)
      if (error) { setErro('Não foi possível salvar o PIN.'); setPin(''); return }
      onOk()
    }
  }

  // O valor digitado fica numa ref: toques rápidos em sequência não se perdem esperando a tela redesenhar.
  const pinRef = useRef('')
  useEffect(() => { pinRef.current = pin }, [pin])
  function tecla(t: string) {
    if (ocupado || pinRef.current.length >= 4) return
    try { navigator.vibrate?.(8) } catch { /* sem vibração */ }
    if (t === '⌫') { pinRef.current = pinRef.current.slice(0, -1); setPin(pinRef.current); return }
    // PIN de 4 dígitos: confere sozinho ao digitar o quarto, sem botão OK.
    pinRef.current = pinRef.current + t
    setPin(pinRef.current)
    if (pinRef.current.length === 4) concluir(pinRef.current)
  }

  async function reconfirmarSenha(e: React.FormEvent) {
    e.preventDefault()
    setErro(''); setOcupado(true)
    const { error } = await supabase.auth.signInWithPassword({ email, password: senha })
    setOcupado(false); setSenha('')
    if (error) { setErro('Senha incorreta.'); return }
    setPin(''); setEtapa('criar')
  }

  const titulo = { carregando: '', verificar: 'Digite seu PIN', criar: 'Crie um PIN de 4 dígitos', confirmar: 'Repita o PIN', senha: 'Confirme sua senha', oferecer: 'Desbloquear com a digital?' }[etapa]

  return (
    <main className="tela-centro">
      <div className="cartao pin">
        <h1>{titulo}</h1>
        {etapa === 'oferecer' ? (
          <div className="form">
            <p className="mut">Da próxima vez, abra o app com a digital deste celular. O PIN continua valendo se a digital falhar.</p>
            {erro && <p className="erro" role="alert">{erro}</p>}
            <button className="pri" disabled={ocupado} onClick={aceitarBio}>Ativar digital</button>
            <button className="link" disabled={ocupado} onClick={() => { recusarOferta(uid); liberar() }}>Agora não</button>
          </div>
        ) : etapa === 'senha' ? (
          <form onSubmit={reconfirmarSenha} className="form">
            <label>Senha da conta<input type="password" autoComplete="current-password" required value={senha} onChange={(e) => setSenha(e.target.value)} /></label>
            {erro && <p className="erro" role="alert">{erro}</p>}
            <button className="pri" disabled={ocupado}>Continuar</button>
            <button type="button" className="link" onClick={() => { setErro(''); setEtapa('verificar') }}>Voltar</button>
          </form>
        ) : etapa === 'carregando' ? <p className="mut">Carregando…</p> : (
          <>
            <div className="pontos" aria-label={`${pin.length} dígitos`}>
              {Array.from({ length: 4 }, (_, i) => <span key={i} className={i < pin.length ? 'cheio' : ''} />)}
            </div>
            {erro && <p className="erro" role="alert">{erro}</p>}
            <div className="teclado">
              {['1','2','3','4','5','6','7','8','9','','0','⌫'].map((t, i) => t
                ? <button key={t} type="button" disabled={ocupado} aria-label={t === '⌫' ? 'Apagar' : t}
                    onPointerDown={(e) => { e.preventDefault(); tecla(t) }}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); tecla(t) } }}>{t}</button>
                : <span key={`vazio-${i}`} aria-hidden="true" />)}
            </div>
            {etapa === 'verificar' && temBio && (
              <button type="button" className="bio-botao" disabled={ocupado} onClick={usarBio}>
                <svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
                  <path d="M6.5 5.2A9 9 0 0 1 21 12v1" /><path d="M3 12a9 9 0 0 1 1.3-4.7" /><path d="M3.5 16.5c.3-1.4.5-2.9.5-4.5a8 8 0 0 1 .2-1.7" />
                  <path d="M7 12a5 5 0 0 1 10 0c0 3-.4 5.8-1.3 8.3" /><path d="M7.6 20.5C8.5 18 9 15.2 9 12a3 3 0 0 1 6 0c0 1 0 2-.2 3" /><path d="M12 12c0 3.6-.7 6.9-2 9.6" /><path d="M14.5 18.8c-.2.8-.5 1.6-.8 2.4" />
                </svg>
                <span>Usar digital</span>
              </button>
            )}
            <div className="pin-rodape">
              {etapa === 'verificar' && <><button type="button" className="link" onClick={() => { setErro(''); setEtapa('senha') }}>Esqueci o PIN</button><span className="sep" aria-hidden="true" /></>}
              <button type="button" className="link" onClick={() => supabase.auth.signOut()}>Sair da conta</button>
            </div>
          </>
        )}
      </div>
    </main>
  )
}
