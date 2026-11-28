import { useState } from 'react'
import { supabase } from '../lib/supabase'

type Modo = 'entrar' | 'criar' | 'esqueci'

function traduzir(msg: string) {
  const m = msg.toLowerCase()
  if (m.includes('invalid login')) return 'E-mail ou senha incorretos.'
  if (m.includes('email not confirmed')) return 'Confirme seu e-mail pelo link que enviamos antes de entrar.'
  if (m.includes('database error') || m.includes('não permitido')) return 'Este e-mail não foi convidado para o app.'
  if (m.includes('already registered')) return 'Este e-mail já tem conta. Use "Entrar".'
  if (m.includes('password should be')) return 'A senha precisa ter pelo menos 8 caracteres.'
  if (m.includes('rate limit')) return 'Muitas tentativas. Aguarde alguns minutos.'
  return 'Não foi possível concluir. Tente de novo.'
}

export default function Login() {
  const [modo, setModo] = useState<Modo>('entrar')
  const [email, setEmail] = useState('')
  const [senha, setSenha] = useState('')
  const [senha2, setSenha2] = useState('')
  const [msg, setMsg] = useState('')
  const [erro, setErro] = useState('')
  const [ocupado, setOcupado] = useState(false)

  async function enviar(e: React.FormEvent) {
    e.preventDefault()
    setErro(''); setMsg(''); setOcupado(true)
    try {
      if (modo === 'entrar') {
        const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password: senha })
        if (error) setErro(traduzir(error.message))
      } else if (modo === 'criar') {
        if (senha.length < 8) { setErro('A senha precisa ter pelo menos 8 caracteres.'); return }
        if (senha !== senha2) { setErro('As senhas não conferem.'); return }
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(), password: senha, options: { emailRedirectTo: window.location.origin },
        })
        if (error) setErro(traduzir(error.message))
        else if (!data.session) setMsg('Conta criada. Abra o e-mail de confirmação e toque no link para ativar.')
      } else {
        const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: window.location.origin + '/?nova-senha=1' })
        if (error) setErro(traduzir(error.message))
        else setMsg('Se o e-mail tiver conta, você receberá um link para criar nova senha.')
      }
    } finally { setOcupado(false) }
  }

  return (
    <main className="tela-centro">
      <div className="cartao login">
        <div className="marca"><img src="/icon-192.png" alt="" width={48} height={48} /><h1>Assessor da Casa</h1></div>
        <p className="mut">{modo === 'entrar' ? 'Entre com sua conta.' : modo === 'criar' ? 'Primeiro acesso: crie sua senha. Só e-mails convidados conseguem.' : 'Vamos enviar um link para criar nova senha.'}</p>
        <form onSubmit={enviar} className="form">
          <label>E-mail<input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          {modo !== 'esqueci' && (
            <label>Senha<input type="password" autoComplete={modo === 'criar' ? 'new-password' : 'current-password'} required value={senha} onChange={(e) => setSenha(e.target.value)} /></label>
          )}
          {modo === 'criar' && (
            <label>Repita a senha<input type="password" autoComplete="new-password" required value={senha2} onChange={(e) => setSenha2(e.target.value)} /></label>
          )}
          {erro && <p className="erro" role="alert">{erro}</p>}
          {msg && <p className="ok" role="status">{msg}</p>}
          <button className="pri" disabled={ocupado}>{ocupado ? 'Aguarde…' : modo === 'entrar' ? 'Entrar' : modo === 'criar' ? 'Criar conta' : 'Enviar link'}</button>
        </form>
        <div className="links">
          {modo !== 'entrar' && <button className="link" onClick={() => { setModo('entrar'); setErro(''); setMsg('') }}>Já tenho conta</button>}
          {modo !== 'criar' && <button className="link" onClick={() => { setModo('criar'); setErro(''); setMsg('') }}>Primeiro acesso</button>}
          {modo !== 'esqueci' && <button className="link" onClick={() => { setModo('esqueci'); setErro(''); setMsg('') }}>Esqueci a senha</button>}
        </div>
      </div>
    </main>
  )
}
