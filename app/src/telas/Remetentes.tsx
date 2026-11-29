import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import type { Base } from '../lib/dados'

type Remetente = { id: string; email: string; pessoa: string }

// E-mails (além do Gmail de cada um) que podem mandar boletos e holerites para o e-mail de contas.
// O leitor confere a assinatura do e-mail (DKIM/DMARC), então um e-mail falso com o mesmo endereço é recusado.
export default function Remetentes({ base }: { base: Base }) {
  const [lista, setLista] = useState<Remetente[]>([])
  const [novo, setNovo] = useState({ email: '', pessoa: base.membros[0]?.nome ?? '' })
  const [erro, setErro] = useState('')
  const [confirma, setConfirma] = useState<string | null>(null)

  const carregar = useCallback(async () => {
    const { data } = await supabase.from('remetentes_autorizados').select('id,email,pessoa').is('excluido_em', null).order('pessoa')
    setLista((data ?? []) as Remetente[])
  }, [])
  useEffect(() => { carregar() }, [carregar])

  async function adicionar(e: React.FormEvent) {
    e.preventDefault(); setErro('')
    const email = novo.email.trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setErro('Digite um e-mail válido.'); return }
    if (lista.some((x) => x.email === email)) { setErro('Este e-mail já está na lista.'); return }
    const { error } = await supabase.from('remetentes_autorizados').insert({ email, pessoa: novo.pessoa })
    if (error) { setErro('Não foi possível salvar.'); return }
    setNovo({ ...novo, email: '' }); carregar()
  }

  async function remover(id: string) {
    await supabase.from('remetentes_autorizados').update({ excluido_em: new Date().toISOString() }).eq('id', id)
    setConfirma(null); carregar()
  }

  return (
    <div className="cartao">
      <h2>Quem pode mandar para o e-mail de contas</h2>
      <p className="mut sm">Boletos e holerites encaminhados para urcontas19@gmail.com só entram se vierem do Gmail de vocês ou de um e-mail desta lista (por exemplo, o da empresa). Holerite com "holerite" no assunto vira receita para conferir, nunca conta a pagar.</p>
      <ul className="itens">
        {lista.map((r) => (
          <li key={r.id}>
            <div className="item-txt"><strong>{r.email}</strong><span className="mut sm">{r.pessoa}</span></div>
            {confirma === r.id
              ? <button className="link perigo-txt" onClick={() => remover(r.id)}>Confirmar</button>
              : <button className="link" onClick={() => setConfirma(r.id)}>Remover</button>}
          </li>
        ))}
        {!lista.length && <li className="mut sm">Só os Gmails de vocês, por enquanto.</li>}
      </ul>
      <form className="form" onSubmit={adicionar}>
        <div className="duas">
          <label>E-mail<input type="email" inputMode="email" autoCapitalize="off" value={novo.email} onChange={(e) => setNovo({ ...novo, email: e.target.value })} placeholder="nome@empresa.com.br" /></label>
          <label>De quem é<select value={novo.pessoa} onChange={(e) => setNovo({ ...novo, pessoa: e.target.value })}>{base.membros.map((m) => <option key={m.user_id}>{m.nome}</option>)}</select></label>
        </div>
        {erro && <p className="erro sm">{erro}</p>}
        <button className="sec">Adicionar e-mail</button>
      </form>
    </div>
  )
}
