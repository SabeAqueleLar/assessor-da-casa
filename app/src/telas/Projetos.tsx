import { useState } from 'react'
import { supabase, brl } from '../lib/supabase'
import type { Base, RegraComp } from '../lib/dados'
import { numero } from '../lib/dados'
import { avisar } from '../lib/aviso'

// Projetos compartilhados: quem participa, convites e as regras do que cada um leva para o projeto.
const ITENS: { id: RegraComp['item']; nome: string; texto: string }[] = [
  { id: 'contas_casa', nome: 'Contas da casa', texto: 'Água, energia, internet, escola, boletos por e-mail' },
  { id: 'mercado', nome: 'Mercado, farmácia, pets', texto: 'Compras do dia a dia da casa' },
  { id: 'resto', nome: 'Todo o resto', texto: 'Alimentação fora, cuidados pessoais, cursos…' },
]

export default function Projetos({ base, uid, recarregarBase }: { base: Base; uid: string; recarregarBase: () => void }) {
  const meus = base.projetos.filter((p) => base.projetoMembros.some((m) => m.projeto_id === p.id && m.user_id === uid))
  const [sel, setSel] = useState(meus[0]?.id ?? '')
  const [novo, setNovo] = useState<string | null>(null)
  const [convite, setConvite] = useState('')
  const [renomear, setRenomear] = useState<string | null>(null)
  const [confirma, setConfirma] = useState<string | null>(null)
  const [erro, setErro] = useState('')
  const projeto = meus.find((p) => p.id === sel)
  const membros = base.projetoMembros.filter((m) => m.projeto_id === sel)
  const souDono = membros.some((m) => m.user_id === uid && m.papel === 'dono')
  const nome = (id: string) => base.membros.find((m) => m.user_id === id)?.nome ?? 'Pessoa'
  const regra = (item: RegraComp['item']) => base.regrasComp.find((r) => r.user_id === uid && r.projeto_id === sel && r.item === item)
  const rendaRegra = regra('renda')
  const [rendaValor, setRendaValor] = useState(rendaRegra?.valor != null ? String(rendaRegra.valor).replace('.', ',') : '')

  async function criar() {
    setErro('')
    const { data, error } = await supabase.rpc('criar_projeto', { n: novo ?? '' })
    if (error) { setErro(error.message.includes('nome') ? 'Dê um nome ao projeto.' : 'Não foi possível criar.'); return }
    setNovo(null); setSel(data as string); avisar('Projeto criado'); recarregarBase()
  }
  async function convidar() {
    setErro('')
    const { data, error } = await supabase.rpc('convidar_para_projeto', { p: sel, e: convite, n: '' })
    if (error) { setErro(error.message); return }
    setConvite(''); avisar(data === 'adicionado' ? 'Pessoa adicionada ao projeto' : 'Convite enviado'); recarregarBase()
  }
  async function salvarNome() {
    if (!renomear?.trim()) return
    const { error } = await supabase.from('projetos').update({ nome: renomear.trim() }).eq('id', sel)
    if (error) { setErro('Não foi possível renomear.'); return }
    setRenomear(null); recarregarBase()
  }
  async function mudarPapel(user: string, papel: 'dono' | 'editor') {
    const { error } = await supabase.from('projeto_membros').update({ papel }).eq('projeto_id', sel).eq('user_id', user)
    if (error) { setErro('Não foi possível mudar.'); return }
    recarregarBase()
  }
  async function remover(user: string) {
    const { error } = await supabase.from('projeto_membros').delete().eq('projeto_id', sel).eq('user_id', user)
    if (error) { setErro('Não foi possível remover.'); return }
    setConfirma(null); avisar(user === uid ? 'Você saiu do projeto' : 'Pessoa removida do projeto'); recarregarBase()
  }
  async function gravarRegra(item: RegraComp['item'], modo: string, valor: number | null = null) {
    setErro('')
    const { error } = await supabase.from('regras_compartilhamento').upsert({ user_id: uid, projeto_id: sel, item, modo, valor, atualizado_em: new Date().toISOString() })
    if (error) { setErro('Não foi possível salvar a regra.'); return }
    avisar('Regra salva'); recarregarBase()
  }

  const donos = membros.filter((m) => m.papel === 'dono').length
  const modoRenda = rendaRegra?.modo ?? 'inteira'

  return (
    <section className="pilha">
      <div className="cartao">
        <h2>Seus projetos</h2>
        <p className="mut sm">Cada pessoa tem o próprio espaço. Num projeto, cada um só vê o que o outro decidiu trazer para ele, nunca o espaço pessoal.</p>
        <div className="opcoes-grandes">
          {meus.map((p) => (
            <button key={p.id} className="opcao-grande" aria-pressed={p.id === sel} aria-checked={p.id === sel} role="radio" onClick={() => { setSel(p.id); setErro('') }}>
              <strong>{p.nome}</strong>
              <span className="mut sm">{base.projetoMembros.filter((m) => m.projeto_id === p.id).map((m) => nome(m.user_id)).join(' e ')}</span>
            </button>
          ))}
        </div>
        {novo == null
          ? <button className="sec" onClick={() => setNovo('')}>+ Novo projeto (viagem, reforma, casamento…)</button>
          : <div className="form bloco">
              <label>Nome do projeto<input autoFocus value={novo} onChange={(e) => setNovo(e.target.value)} placeholder="Ex.: Viagem de julho" /></label>
              <div className="linha"><button className="pri" onClick={criar}>Criar</button><button className="sec" onClick={() => setNovo(null)}>Cancelar</button></div>
            </div>}
      </div>

      {projeto && <>
        <div className="cartao">
          <div className="cab">
            {renomear == null ? <h2>{projeto.nome}</h2> : <input aria-label="Nome do projeto" value={renomear} onChange={(e) => setRenomear(e.target.value)} />}
            {souDono && (renomear == null ? <button className="link" onClick={() => setRenomear(projeto.nome)}>Renomear</button> : <button className="pri" onClick={salvarNome}>Salvar</button>)}
          </div>
          <h3 className="sm">Pessoas</h3>
          <ul className="itens">
            {membros.map((m) => (
              <li key={m.user_id} className="coluna">
                <div className="linha-item"><strong>{nome(m.user_id)}{m.user_id === uid ? ' (você)' : ''}</strong><span className="mut sm">{m.papel === 'dono' ? 'dono' : 'pode lançar e editar'}</span></div>
                {(souDono || m.user_id === uid) && (
                  <div className="linha acoes-item">
                    {souDono && m.user_id !== uid && <button className="link" onClick={() => mudarPapel(m.user_id, m.papel === 'dono' ? 'editor' : 'dono')}>{m.papel === 'dono' ? 'Tirar de dono' : 'Tornar dono'}</button>}
                    {!(m.user_id === uid && m.papel === 'dono' && donos === 1) && (confirma === m.user_id
                      ? <button className="link perigo-txt" onClick={() => remover(m.user_id)}>Confirmar</button>
                      : <button className="link" onClick={() => setConfirma(m.user_id)}>{m.user_id === uid ? 'Sair do projeto' : 'Remover'}</button>)}
                  </div>
                )}
                {confirma === m.user_id && <p className="mut sm">{m.user_id === uid ? 'Você deixa de ver o projeto. O que você lançou nele continua lá.' : `${nome(m.user_id)} deixa de ver o projeto. O que já foi lançado continua lá.`}</p>}
              </li>
            ))}
          </ul>
          {souDono && (
            <div className="form bloco">
              <label>Adicionar pessoa pelo e-mail<input type="email" inputMode="email" value={convite} onChange={(e) => setConvite(e.target.value)} placeholder="email@exemplo.com" /></label>
              <button className="sec" disabled={!convite.trim()} onClick={convidar}>Adicionar</button>
              <p className="mut sm">Por enquanto entra só quem já tem conta no app.</p>
            </div>
          )}
        </div>

        <div className="cartao">
          <h2>O que eu levo para {projeto.nome}</h2>
          <p className="mut sm">Vale para o que você lançar daqui em diante. Em cada lançamento dá para mudar.</p>
          <div className="regra-bloco">
            <strong>Minha renda</strong><span className="mut sm">Salário entra como contribuição para o projeto</span>
            <div className="segmento quatro" role="radiogroup" aria-label="Quanto da renda levar">
              {[['inteira', 'Inteira'], ['valor', 'Valor fixo'], ['percentual', '%'], ['nada', 'Nada']].map(([id, t]) => (
                <button key={id} type="button" role="radio" aria-checked={modoRenda === id} className={modoRenda === id ? 'on' : ''}
                  onClick={() => (id === 'valor' || id === 'percentual') ? gravarRegra('renda', id, numero(rendaValor) ?? (id === 'percentual' ? 50 : 0)) : gravarRegra('renda', id)}>{t}</button>
              ))}
            </div>
            {(modoRenda === 'valor' || modoRenda === 'percentual') && (
              <div className="linha">
                <input className="lim" inputMode="decimal" aria-label={modoRenda === 'valor' ? 'Valor por mês' : 'Percentual'} value={rendaValor} onChange={(e) => setRendaValor(e.target.value)} placeholder={modoRenda === 'valor' ? 'R$ por mês' : '% da renda'} />
                <button className="sec" onClick={() => gravarRegra('renda', modoRenda, numero(rendaValor))}>Salvar</button>
                <span className="mut sm">{modoRenda === 'valor' ? `Hoje: ${brl(rendaRegra?.valor ?? 0)} por mês` : `Hoje: ${Number(rendaRegra?.valor ?? 0)}%`}</span>
              </div>
            )}
          </div>
          {ITENS.map((it) => {
            const m = regra(it.id)?.modo ?? 'sempre'
            return (
              <div key={it.id} className="regra-bloco">
                <strong>{it.nome}</strong><span className="mut sm">{it.texto}</span>
                <div className="segmento duas-op" role="radiogroup" aria-label={it.nome}>
                  <button type="button" role="radio" aria-checked={m !== 'so_eu'} className={m !== 'so_eu' ? 'on' : ''} onClick={() => gravarRegra(it.id, 'sempre')}>Sempre no projeto</button>
                  <button type="button" role="radio" aria-checked={m === 'so_eu'} className={m === 'so_eu' ? 'on' : ''} onClick={() => gravarRegra(it.id, 'so_eu')}>Só eu</button>
                </div>
              </div>
            )
          })}
          {erro && <p className="erro sm">{erro}</p>}
        </div>
      </>}
      {!projeto && erro && <p className="erro sm">{erro}</p>}
    </section>
  )
}
