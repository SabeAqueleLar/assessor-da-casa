import { useState } from 'react'
import { supabase } from '../lib/supabase'
import type { Base } from '../lib/dados'

// Organiza o orçamento: cria, renomeia e exclui grupos; cria, renomeia, move e exclui despesas (categorias) de cada grupo.
// Grupo novo entra com 0% em todas as versões (o total continua 100%); a % é definida em "A nossa".

export default function GruposCategorias({ base, recarregarBase, onAjustarPct, onFechar }: {
  base: Base; recarregarBase: () => void; onAjustarPct: () => void; onFechar: () => void
}) {
  const [novoGrupo, setNovoGrupo] = useState('')
  const [novaCat, setNovaCat] = useState<Record<string, string>>({})
  const [editando, setEditando] = useState<{ tipo: 'grupo' | 'cat'; id: string; nome: string } | null>(null)
  const [excluindoCat, setExcluindoCat] = useState<{ id: string; nome: string; usos: number; destino: string } | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; texto: string; pct?: boolean } | null>(null)
  const [ocupado, setOcupado] = useState(false)

  const despesas = base.categorias.filter((c) => c.tipo === 'despesa')
  const pctAtual = (g: Base['grupos'][number]) => Number(g.pct_personalizada ?? g.pct_principal)

  async function rodar(fn: () => Promise<string | null>, sucesso: string, pct = false) {
    setOcupado(true); setMsg(null)
    const falha = await fn().catch(() => 'Não foi possível salvar. Verifique a conexão.')
    setOcupado(false)
    if (falha) { setMsg({ ok: false, texto: falha }); return }
    setMsg({ ok: true, texto: sucesso, pct }); recarregarBase()
  }

  function criarGrupo(e: React.FormEvent) {
    e.preventDefault()
    const nome = novoGrupo.trim()
    if (!nome) return
    if (base.grupos.some((g) => g.nome.toLowerCase() === nome.toLowerCase())) { setMsg({ ok: false, texto: 'Já existe um grupo com esse nome.' }); return }
    rodar(async () => {
      // Nome igual a um grupo excluído: restaura em vez de duplicar.
      const { data: antigo } = await supabase.from('grupos').select('id').ilike('nome', nome).not('excluido_em', 'is', null).maybeSingle()
      const ordem = Math.max(0, ...base.grupos.map((g) => g.ordem)) + 1
      const { error } = antigo
        ? await supabase.from('grupos').update({ excluido_em: null, pct_principal: 0, pct_alternativa: 0, pct_personalizada: 0, ordem }).eq('id', antigo.id)
        : await supabase.from('grupos').insert({ nome, pct_principal: 0, pct_alternativa: 0, pct_personalizada: 0, ordem })
      if (error) return 'Não foi possível criar o grupo.'
      setNovoGrupo('')
      return null
    }, `Grupo "${nome}" criado com 0%. Defina a porcentagem dele em "A nossa".`, true)
  }

  function criarCat(grupoId: string) {
    const nome = (novaCat[grupoId] ?? '').trim()
    if (!nome) return
    if (despesas.some((c) => c.nome.toLowerCase() === nome.toLowerCase())) { setMsg({ ok: false, texto: `Já existe a despesa "${nome}".` }); return }
    rodar(async () => {
      const { error } = await supabase.from('categorias').insert({ nome, grupo_id: grupoId, tipo: 'despesa' })
      if (error) return 'Não foi possível criar a despesa.'
      setNovaCat({ ...novaCat, [grupoId]: '' })
      return null
    }, `Despesa "${nome}" criada.`)
  }

  function salvarNome() {
    if (!editando) return
    const nome = editando.nome.trim()
    if (!nome) return
    const lista = editando.tipo === 'grupo' ? base.grupos : despesas
    if (lista.some((x) => x.id !== editando.id && x.nome.toLowerCase() === nome.toLowerCase())) { setMsg({ ok: false, texto: 'Já existe outro com esse nome.' }); return }
    rodar(async () => {
      const { error } = await supabase.from(editando.tipo === 'grupo' ? 'grupos' : 'categorias').update({ nome }).eq('id', editando.id)
      if (error) return 'Não foi possível renomear.'
      setEditando(null)
      return null
    }, 'Nome atualizado.')
  }

  function mover(catId: string, grupoId: string) {
    rodar(async () => {
      const { error } = await supabase.from('categorias').update({ grupo_id: grupoId }).eq('id', catId)
      return error ? 'Não foi possível mover.' : null
    }, 'Despesa movida de grupo.')
  }

  function excluirGrupo(g: Base['grupos'][number]) {
    const cats = despesas.filter((c) => c.grupo_id === g.id)
    if (cats.length) { setMsg({ ok: false, texto: `Mova ou exclua as ${cats.length} despesa(s) de "${g.nome}" antes de excluir o grupo.` }); return }
    if (Number(g.pct_principal) > 0 || Number(g.pct_alternativa) > 0) { setMsg({ ok: false, texto: `"${g.nome}" faz parte do método e não pode ser excluído. Você pode renomear ou deixar com 0% em "A nossa".` }); return }
    if (pctAtual(g) > 0) { setMsg({ ok: false, texto: `Primeiro zere a porcentagem de "${g.nome}" em "A nossa", para o total continuar em 100%.`, pct: true }); return }
    rodar(async () => {
      const { error } = await supabase.from('grupos').update({ excluido_em: new Date().toISOString() }).eq('id', g.id)
      return error ? 'Não foi possível excluir.' : null
    }, `Grupo "${g.nome}" foi para a lixeira (30 dias).`)
  }

  async function pedirExclusaoCat(c: Base['categorias'][number]) {
    setMsg(null)
    const { count } = await supabase.from('lancamentos').select('id', { count: 'exact', head: true }).eq('categoria_id', c.id).is('excluido_em', null)
    setExcluindoCat({ id: c.id, nome: c.nome, usos: count ?? 0, destino: '' })
  }

  function confirmarExclusaoCat() {
    if (!excluindoCat) return
    const { id, nome, usos, destino } = excluindoCat
    if (usos > 0 && !destino) return
    rodar(async () => {
      // Leva lançamentos, regras e contas fixas para a despesa escolhida, para nada sumir do orçamento.
      if (destino) {
        for (const t of ['lancamentos', 'regras', 'contas_fixas', 'vencimentos'] as const) {
          const { error } = await supabase.from(t).update({ categoria_id: destino }).eq('categoria_id', id)
          if (error) return 'Não foi possível mover os lançamentos.'
        }
      }
      const { error } = await supabase.from('categorias').update({ excluido_em: new Date().toISOString() }).eq('id', id)
      if (error) return 'Não foi possível excluir.'
      setExcluindoCat(null)
      return null
    }, `Despesa "${nome}" foi para a lixeira (30 dias).`)
  }

  return (
    <div className="cartao organizar">
      <div className="cab"><h2>Grupos e despesas</h2><button className="sec" onClick={onFechar}>Fechar</button></div>
      <p className="mut sm">Crie grupos e as despesas de cada um. Tudo fica no histórico com quem alterou e quando.</p>

      {msg && (
        <div className={msg.ok ? 'ok sm' : 'erro sm'} role="status">
          {msg.texto} {msg.pct && <button className="link" onClick={onAjustarPct}>Ajustar porcentagens</button>}
        </div>
      )}

      <ul className="org-grupos">
        {base.grupos.map((g) => {
          const cats = despesas.filter((c) => c.grupo_id === g.id)
          return (
            <li key={g.id}>
              <div className="org-cab">
                {editando?.tipo === 'grupo' && editando.id === g.id ? (
                  <form className="org-edit" onSubmit={(e) => { e.preventDefault(); salvarNome() }}>
                    <input aria-label="Nome do grupo" value={editando.nome} onChange={(e) => setEditando({ ...editando, nome: e.target.value })} autoFocus />
                    <button className="pri" disabled={ocupado}>Salvar</button>
                    <button type="button" className="sec" onClick={() => setEditando(null)}>Cancelar</button>
                  </form>
                ) : (
                  <>
                    <strong>{g.nome} <span className="mut sm">{pctAtual(g)}%</span></strong>
                    <span className="linha">
                      <button className="link" onClick={() => setEditando({ tipo: 'grupo', id: g.id, nome: g.nome })}>Renomear</button>
                      <button className="link perigo-link" onClick={() => excluirGrupo(g)}>Excluir</button>
                    </span>
                  </>
                )}
              </div>
              <ul className="org-cats">
                {cats.map((c) => (
                  <li key={c.id}>
                    {editando?.tipo === 'cat' && editando.id === c.id ? (
                      <form className="org-edit" onSubmit={(e) => { e.preventDefault(); salvarNome() }}>
                        <input aria-label="Nome da despesa" value={editando.nome} onChange={(e) => setEditando({ ...editando, nome: e.target.value })} autoFocus />
                        <button className="pri" disabled={ocupado}>Salvar</button>
                        <button type="button" className="sec" onClick={() => setEditando(null)}>Cancelar</button>
                      </form>
                    ) : excluindoCat?.id === c.id ? (
                      <div className="alerta">
                        {excluindoCat.usos > 0 ? (
                          <>
                            <p className="sm">"{c.nome}" tem {excluindoCat.usos} lançamento(s). Para onde levar?</p>
                            <select value={excluindoCat.destino} onChange={(e) => setExcluindoCat({ ...excluindoCat, destino: e.target.value })}>
                              <option value="">Escolha a despesa</option>
                              {base.grupos.map((gg) => (
                                <optgroup key={gg.id} label={gg.nome}>
                                  {despesas.filter((x) => x.grupo_id === gg.id && x.id !== c.id).map((x) => <option key={x.id} value={x.id}>{x.nome}</option>)}
                                </optgroup>
                              ))}
                            </select>
                          </>
                        ) : <p className="sm">Excluir "{c.nome}"? Ela fica 30 dias na lixeira.</p>}
                        <div className="linha">
                          <button className="perigo" disabled={ocupado || (excluindoCat.usos > 0 && !excluindoCat.destino)} onClick={confirmarExclusaoCat}>Excluir</button>
                          <button className="sec" onClick={() => setExcluindoCat(null)}>Cancelar</button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <span className="org-nome">{c.nome}</span>
                        <select aria-label={`Grupo de ${c.nome}`} value={g.id} onChange={(e) => mover(c.id, e.target.value)}>
                          {base.grupos.map((gg) => <option key={gg.id} value={gg.id}>{gg.nome}</option>)}
                        </select>
                        <button className="link" onClick={() => setEditando({ tipo: 'cat', id: c.id, nome: c.nome })} aria-label={`Renomear ${c.nome}`}>Renomear</button>
                        <button className="link perigo-link" onClick={() => pedirExclusaoCat(c)} aria-label={`Excluir ${c.nome}`}>Excluir</button>
                      </>
                    )}
                  </li>
                ))}
                {!cats.length && <li className="mut sm">Nenhuma despesa neste grupo.</li>}
              </ul>
              <form className="org-nova" onSubmit={(e) => { e.preventDefault(); criarCat(g.id) }}>
                <input aria-label={`Nova despesa em ${g.nome}`} placeholder="+ Nova despesa neste grupo" value={novaCat[g.id] ?? ''} onChange={(e) => setNovaCat({ ...novaCat, [g.id]: e.target.value })} />
                <button className="sec" disabled={ocupado || !(novaCat[g.id] ?? '').trim()}>Adicionar</button>
              </form>
            </li>
          )
        })}
      </ul>

      <form className="org-nova grupo" onSubmit={criarGrupo}>
        <input aria-label="Novo grupo" placeholder="Nome do novo grupo (ex.: Pets, Filhos)" value={novoGrupo} onChange={(e) => setNovoGrupo(e.target.value)} />
        <button className="pri" disabled={ocupado || !novoGrupo.trim()}>Criar grupo</button>
      </form>
    </div>
  )
}
