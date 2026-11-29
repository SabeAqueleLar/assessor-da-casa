import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

type Etapa = 'carregando' | 'verificar' | 'criar' | 'confirmar' | 'senha'

export default function Pin({ email, onOk }: { email: string; onOk: () => void }) {
  const [etapa, setEtapa] = useState<Etapa>('carregando')
  const [pin, setPin] = useState('')
  const [primeiro, setPrimeiro] = useState('')
  const [senha, setSenha] = useState('')
  const [erro, setErro] = useState('')
  const [ocupado, setOcupado] = useState(false)

  useEffect(() => {
    supabase.rpc('tem_pin').then(({ data, error }) => {
      if (error) { setErro('Sua conta ainda não tem acesso ao app.'); setEtapa('verificar'); return }
      setEtapa(data ? 'verificar' : 'criar')
    })
  }, [])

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

  function tecla(t: string) {
    if (ocupado) return
    if (t === '⌫') { setPin((p) => p.slice(0, -1)); return }
    // PIN de 4 dígitos: confere sozinho ao digitar o quarto, sem botão OK.
    const novo = (pin + t).slice(0, 4)
    setPin(novo)
    if (novo.length === 4) concluir(novo)
  }

  async function reconfirmarSenha(e: React.FormEvent) {
    e.preventDefault()
    setErro(''); setOcupado(true)
    const { error } = await supabase.auth.signInWithPassword({ email, password: senha })
    setOcupado(false); setSenha('')
    if (error) { setErro('Senha incorreta.'); return }
    setPin(''); setEtapa('criar')
  }

  const titulo = { carregando: '', verificar: 'Digite seu PIN', criar: 'Crie um PIN de 4 dígitos', confirmar: 'Repita o PIN', senha: 'Confirme sua senha' }[etapa]

  return (
    <main className="tela-centro">
      <div className="cartao pin">
        <h1>{titulo}</h1>
        {etapa === 'senha' ? (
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
                ? <button key={t} onClick={() => tecla(t)} disabled={ocupado} aria-label={t === '⌫' ? 'Apagar' : t}>{t}</button>
                : <span key={`vazio-${i}`} aria-hidden="true" />)}
            </div>
            <div className="links">
              {etapa === 'verificar' && <button className="link" onClick={() => { setErro(''); setEtapa('senha') }}>Esqueci o PIN</button>}
              <button className="link" onClick={() => supabase.auth.signOut()}>Sair da conta</button>
            </div>
          </>
        )}
      </div>
    </main>
  )
}
