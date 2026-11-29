import { useState } from 'react'
import { supabase } from '../lib/supabase'

// Aberta pelo link "Esqueci a senha" do e-mail: define a senha nova antes de seguir para o PIN.
export default function NovaSenha({ onFim }: { onFim: () => void }) {
  const [senha, setSenha] = useState('')
  const [repetir, setRepetir] = useState('')
  const [erro, setErro] = useState('')
  const [ocupado, setOcupado] = useState(false)

  async function salvar(e: React.FormEvent) {
    e.preventDefault(); setErro('')
    if (senha.length < 10) { setErro('Use pelo menos 10 caracteres.'); return }
    if (senha !== repetir) { setErro('As senhas não conferem.'); return }
    setOcupado(true)
    const { error } = await supabase.auth.updateUser({ password: senha })
    setOcupado(false)
    if (error) { setErro(error.message.includes('weak') || error.message.includes('pwned') ? 'Senha fraca ou vazada em outro site. Escolha outra.' : 'Não foi possível salvar a senha.'); return }
    // Senha trocada: derruba as sessões abertas em outros aparelhos (quem tinha a senha antiga sai).
    await supabase.auth.signOut({ scope: 'others' }).catch(() => {})
    onFim()
  }

  return (
    <main className="tela-centro">
      <div className="cartao pin">
        <h1>Crie uma senha nova</h1>
        <form onSubmit={salvar} className="form">
          <label>Senha nova<input type="password" autoComplete="new-password" required value={senha} onChange={(e) => setSenha(e.target.value)} /></label>
          <label>Repita a senha<input type="password" autoComplete="new-password" required value={repetir} onChange={(e) => setRepetir(e.target.value)} /></label>
          {erro && <p className="erro" role="alert">{erro}</p>}
          <button className="pri" disabled={ocupado}>Salvar</button>
        </form>
      </div>
    </main>
  )
}
