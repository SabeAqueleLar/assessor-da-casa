import { useCallback, useEffect, useState } from 'react'
import { supabase, brl } from '../lib/supabase'
import type { Base } from '../lib/dados'
import { fmtData, fmtDataHora } from '../lib/dados'
import Reembolsos from './Reembolsos'
import Sazonais from './Sazonais'
import Arquivo, { carregarArquivo } from './Arquivo'
import Remetentes from './Remetentes'
import Projetos from './Projetos'
import Central from './Central'

const TABELAS_LIXEIRA = ['lancamentos', 'regras', 'contas_bancarias', 'receitas_previstas', 'sazonais', 'cartoes', 'contas_fixas', 'grupos', 'categorias'] as const
import { ativarPush, desativarPush, enviarTeste, estadoPush } from '../lib/notificacoes'
import { ativarBio, bioAtivaAqui, bioDisponivel, desativarBio } from '../lib/biometria'

type ItemLixeira = { tabela: 'lancamentos' | 'regras' | 'contas_bancarias' | 'receitas_previstas' | 'sazonais' | 'cartoes' | 'contas_fixas' | 'grupos' | 'categorias'; id: string; tipo: string; titulo: string; sub: string; excluido_em: string }

type Secao = 'menu' | 'lixeira' | 'regras' | 'reembolsos' | 'sazonais' | 'arquivo' | 'projetos'
export default function Mais({ base, recarregarBase, iaAtiva, inicial, uid: meuId = '', irPara }: { base: Base; recarregarBase: () => void; iaAtiva: boolean; inicial?: string; uid?: string; irPara?: (aba: string) => void }) {
  const [secao, setSecao] = useState<Secao>((inicial as Secao) ?? 'menu')
  useEffect(() => { if (inicial) setSecao(inicial as Secao) }, [inicial])
  // Contadores do menu: o que está pendente aparece sem precisar abrir.
  const [cont, setCont] = useState<{ reembolsos: number; lixeira: number; arquivo: number } | null>(null)
  useEffect(() => {
    if (secao !== 'menu') return
    const limite = new Date(Date.now() - 30 * 864e5).toISOString()
    Promise.all([
      supabase.from('lancamentos').select('id', { count: 'exact', head: true }).is('excluido_em', null).in('reembolso', ['solicitar', 'aguardando']),
      carregarArquivo(base),
      ...TABELAS_LIXEIRA.map((t) => supabase.from(t).select('id', { count: 'exact', head: true }).not('excluido_em', 'is', null).gte('excluido_em', limite)),
    ]).then(([r, docs, ...lix]) => setCont({
      reembolsos: (r as { count: number | null }).count ?? 0,
      arquivo: (docs as unknown[]).length,
      lixeira: (lix as unknown as { count: number | null }[]).reduce((s2, x) => s2 + (x.count ?? 0), 0),
    })).catch(() => {})
  }, [secao, base])
  const [lixeira, setLixeira] = useState<ItemLixeira[]>([])
  const [confirmaApagar, setConfirmaApagar] = useState<string | null>(null)
  const [push, setPush] = useState<string>('…')
  const [msgPush, setMsgPush] = useState('')
  const [uid, setUid] = useState('')
  const [bio, setBio] = useState<'…' | 'ativa' | 'inativa' | 'sem_suporte'>('…')
  const [msgBio, setMsgBio] = useState('')
  useEffect(() => {
    supabase.auth.getUser().then(async ({ data }) => {
      const id = data.user?.id ?? ''
      setUid(id)
      setBio(bioAtivaAqui(id) ? 'ativa' : (await bioDisponivel()) ? 'inativa' : 'sem_suporte')
    })
  }, [])
  async function ligarBio() {
    setMsgBio('')
    try { await ativarBio(uid); setBio('ativa') }
    catch (e) { setMsgBio((e as { name?: string })?.name === 'NotAllowedError' ? 'Ativação cancelada.' : 'Não foi possível ativar a digital.') }
  }
  async function desligarBio() { await desativarBio(uid); setBio('inativa') }
  // Se o celular já está inscrito, reenvia a inscrição ao servidor (garante que ela exista lá).
  useEffect(() => { estadoPush().then(async (e) => { if (e === 'ativo') await ativarPush(); setPush(e) }).catch(() => setPush('sem_suporte')) }, [])
  async function ligar() { setMsgPush(''); const e = await ativarPush(); setMsgPush(e ?? 'Notificações ativadas neste celular.'); setPush(await estadoPush()) }
  async function desligar() { await desativarPush(); setPush(await estadoPush()); setMsgPush('Notificações desativadas neste celular.') }
  async function teste() { setMsgPush('Enviando…'); const r = await enviarTeste(); setMsgPush(r.ok ? 'Teste enviado. Deve chegar em segundos.' : `Não chegou. ${r.detalhe}`) }

  const carregarLixeira = useCallback(async () => {
    const limite = new Date(Date.now() - 30 * 864e5).toISOString()
    const [l, r, cb, rp, sz, ca, cf, gr, ct] = await Promise.all([
      supabase.from('lancamentos').select('id,descricao,valor,data,excluido_em').not('excluido_em', 'is', null).gte('excluido_em', limite),
      supabase.from('regras').select('id,padrao,categoria_id,excluido_em').not('excluido_em', 'is', null).gte('excluido_em', limite),
      supabase.from('contas_bancarias').select('id,apelido,banco,excluido_em').not('excluido_em', 'is', null).gte('excluido_em', limite),
      supabase.from('receitas_previstas').select('id,descricao,pessoa,valor,excluido_em').not('excluido_em', 'is', null).gte('excluido_em', limite),
      supabase.from('sazonais').select('id,nome,valor_previsto,excluido_em').not('excluido_em', 'is', null).gte('excluido_em', limite),
      supabase.from('cartoes').select('id,apelido,banco,excluido_em').not('excluido_em', 'is', null).gte('excluido_em', limite),
      supabase.from('contas_fixas').select('id,descricao,valor,excluido_em').not('excluido_em', 'is', null).gte('excluido_em', limite),
      supabase.from('grupos').select('id,nome,excluido_em').not('excluido_em', 'is', null).gte('excluido_em', limite),
      supabase.from('categorias').select('id,nome,grupo_id,excluido_em').not('excluido_em', 'is', null).gte('excluido_em', limite),
    ])
    const nomeCat = (id: string) => base.categorias.find((c) => c.id === id)?.nome ?? ''
    const itens: ItemLixeira[] = [
      ...(l.data ?? []).map((x) => ({ tabela: 'lancamentos' as const, id: x.id, tipo: 'Lançamento', titulo: x.descricao, sub: `${fmtData(x.data)} · ${brl(x.valor)}`, excluido_em: x.excluido_em! })),
      ...(r.data ?? []).map((x) => ({ tabela: 'regras' as const, id: x.id, tipo: 'Regra', titulo: x.padrao, sub: `→ ${nomeCat(x.categoria_id)}`, excluido_em: x.excluido_em! })),
      ...(cb.data ?? []).map((x) => ({ tabela: 'contas_bancarias' as const, id: x.id, tipo: 'Conta', titulo: x.apelido, sub: x.banco, excluido_em: x.excluido_em! })),
      ...(rp.data ?? []).map((x) => ({ tabela: 'receitas_previstas' as const, id: x.id, tipo: 'Receita prevista', titulo: `${x.descricao} · ${x.pessoa}`, sub: brl(x.valor), excluido_em: x.excluido_em! })),
      ...(sz.data ?? []).map((x) => ({ tabela: 'sazonais' as const, id: x.id, tipo: 'Sazonal', titulo: x.nome, sub: brl(x.valor_previsto), excluido_em: x.excluido_em! })),
      ...(ca.data ?? []).map((x) => ({ tabela: 'cartoes' as const, id: x.id, tipo: 'Cartão', titulo: x.apelido, sub: x.banco, excluido_em: x.excluido_em! })),
      ...(gr.data ?? []).map((x) => ({ tabela: 'grupos' as const, id: x.id, tipo: 'Grupo', titulo: x.nome, sub: 'volta com 0%', excluido_em: x.excluido_em! })),
      ...(ct.data ?? []).map((x) => ({ tabela: 'categorias' as const, id: x.id, tipo: 'Despesa', titulo: x.nome, sub: base.grupos.find((g) => g.id === x.grupo_id)?.nome ?? 'grupo excluído', excluido_em: x.excluido_em! })),
      ...(cf.data ?? []).map((x) => ({ tabela: 'contas_fixas' as const, id: x.id, tipo: 'Conta fixa', titulo: x.descricao, sub: x.valor != null ? brl(x.valor) : '—', excluido_em: x.excluido_em! })),
    ].sort((a, b) => b.excluido_em.localeCompare(a.excluido_em))
    setLixeira(itens)
  }, [base.categorias])

  useEffect(() => { if (secao === 'lixeira') carregarLixeira() }, [secao, carregarLixeira])

  async function restaurar(item: ItemLixeira) {
    await supabase.from(item.tabela).update(item.tabela === 'contas_fixas' ? { excluido_em: null, ativo: true } : { excluido_em: null }).eq('id', item.id)
    if (item.tabela !== 'lancamentos') recarregarBase()
    carregarLixeira()
  }

  async function mudarRegra(id: string, categoria_id: string) {
    await supabase.from('regras').update({ categoria_id }).eq('id', id)
    recarregarBase()
  }

  async function apagarRegra(id: string) {
    await supabase.from('regras').update({ excluido_em: new Date().toISOString() }).eq('id', id)
    setConfirmaApagar(null)
    recarregarBase()
  }

  if (secao === 'lixeira') {
    return (
      <section className="pilha">
        <button className="link volta" onClick={() => setSecao('menu')}>← Voltar</button>
        <div className="cartao">
          <h2>Lixeira</h2>
          <p className="mut sm">Itens excluídos nos últimos 30 dias.</p>
          <ul className="itens">
            {lixeira.map((l) => (
              <li key={l.tabela + l.id}>
                <div className="item-txt"><strong>{l.titulo}</strong><span className="mut sm">{l.tipo} · {l.sub} · excluído {fmtDataHora(l.excluido_em)}</span></div>
                <button className="sec" onClick={() => restaurar(l)}>Restaurar</button>
              </li>
            ))}
            {!lixeira.length && <li className="mut">A lixeira está vazia.</li>}
          </ul>
        </div>
      </section>
    )
  }

  if (secao === 'arquivo') {
    return (
      <section className="pilha">
        <button className="link volta" onClick={() => setSecao('menu')}>← Voltar</button>
        <Arquivo base={base} />
      </section>
    )
  }

  if (secao === 'projetos') {
    return (
      <section className="pilha">
        <button className="link volta" onClick={() => setSecao('menu')}>← Voltar</button>
        <Projetos base={base} uid={meuId || uid} recarregarBase={recarregarBase} />
      </section>
    )
  }

  if (secao === 'reembolsos' || secao === 'sazonais') {
    return (
      <section className="pilha">
        <button className="link volta" onClick={() => setSecao('menu')}>← Voltar</button>
        {secao === 'reembolsos' ? <Reembolsos base={base} /> : <Sazonais base={base} recarregarBase={recarregarBase} />}
      </section>
    )
  }

  if (secao === 'regras') {
    const despesas = base.categorias.filter((c) => c.tipo === 'despesa')
    return (
      <section className="pilha">
        <button className="link volta" onClick={() => setSecao('menu')}>← Voltar</button>
        <div className="cartao">
          <h2>Regras de categorização</h2>
          <p className="mut sm">Quando a descrição ou o estabelecimento contém o texto, o app usa a categoria. As regras nascem quando vocês categorizam um lançamento.</p>
          <ul className="itens">
            {[...base.regras].sort((a, b) => a.padrao.localeCompare(b.padrao)).map((r) => (
              <li key={r.id}>
                <div className="item-txt"><strong>{r.padrao}</strong></div>
                <select aria-label={`Categoria de ${r.padrao}`} value={r.categoria_id} onChange={(e) => mudarRegra(r.id, e.target.value)}>
                  {despesas.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
                </select>
                {confirmaApagar === r.id
                  ? <button className="perigo" onClick={() => apagarRegra(r.id)}>Confirmar</button>
                  : <button className="sec" onClick={() => setConfirmaApagar(r.id)} aria-label={`Apagar regra ${r.padrao}`}>Apagar</button>}
              </li>
            ))}
            {!base.regras.length && <li className="mut">Nenhuma regra ainda.</li>}
          </ul>
        </div>
      </section>
    )
  }

  return (
    <section className="pilha">
      <h2 className="titulo-secao">Do dia a dia</h2>
      <div className="cartao menu">
        <button onClick={() => setSecao('reembolsos')}><span className="menu-txt">Reembolsos{cont?.reembolsos ? <small className="pendente">{cont.reembolsos} pendente{cont.reembolsos > 1 ? 's' : ''}</small> : <small className="mut">nada pendente</small>}</span></button>
        <button onClick={() => setSecao('arquivo')}><span className="menu-txt">Arquivo de boletos e comprovantes{cont ? <small className="mut">{cont.arquivo} ite{cont.arquivo === 1 ? 'm' : 'ns'}</small> : null}</span></button>
        <button onClick={() => setSecao('sazonais')}><span className="menu-txt">Gastos sazonais<small className="mut">{base.sazonais.length} cadastrado{base.sazonais.length === 1 ? '' : 's'}</small></span></button>
        <button onClick={() => setSecao('regras')}><span className="menu-txt">Regras de categorização<small className="mut">{base.regras.length} regra{base.regras.length === 1 ? '' : 's'}</small></span></button>
        <button onClick={() => setSecao('lixeira')}><span className="menu-txt">Lixeira{cont ? <small className="mut">{cont.lixeira} ite{cont.lixeira === 1 ? 'm' : 'ns'} para restaurar</small> : null}</span></button>
      </div>
      <h2 className="titulo-secao">Configurações</h2>
      <div className="cartao menu">
        <button onClick={() => setSecao('projetos')}><span className="menu-txt">Projetos e compartilhamento<small className="mut">{base.projetos.length} projeto{base.projetos.length === 1 ? '' : 's'} · pessoas e o que cada um leva</small></span></button>
      </div>
      <Remetentes base={base} />
      <div className="cartao">
        <div className="cab"><h2>Notificações</h2><Central onIr={(a) => irPara?.(a)} /></div>
        <p className="mut sm">8h30: contas vencendo ou vencidas e reembolsos. 20h30: aviso se ninguém lançou nada e contas que vencem hoje. Domingo 19h: relatório da semana, repetido até você abrir o app.</p>
        {push === 'ativo' && <div className="linha"><span className="ok sm">Ativas neste celular</span><button className="sec" onClick={teste}>Enviar teste</button><button className="link" onClick={desligar}>Desativar</button></div>}
        {push === 'inativo' && <button className="pri" onClick={ligar}>Ativar notificações neste celular</button>}
        {push === 'bloqueado' && <p className="erro sm">Bloqueadas no navegador. Libere em Configurações do Android › Apps › Chrome (ou Assessor) › Notificações.</p>}
        {push === 'sem_suporte' && <p className="mut sm">Este navegador não suporta notificações. No Android, abra pelo Chrome ou pelo app instalado.</p>}
        {msgPush && <p className="sm">{msgPush}</p>}
      </div>
      <div className="cartao">
        <h2>Digital</h2>
        <p className="mut sm">Abre o app com a digital deste celular. O PIN continua valendo se a digital falhar.</p>
        {bio === 'ativa' && <div className="linha"><span className="ok sm">Ativa neste celular</span><button className="link" onClick={desligarBio}>Desativar</button></div>}
        {bio === 'inativa' && <button className="pri" onClick={ligarBio}>Ativar digital neste celular</button>}
        {bio === 'sem_suporte' && <p className="mut sm">Este celular ou navegador não oferece desbloqueio por digital.</p>}
        {msgBio && <p className="sm">{msgBio}</p>}
      </div>
      <div className="cartao">
        <h2>Inteligência artificial</h2>
        <p className="mut">{iaAtiva ? 'Ativa, com limite de US$ 2 por mês.' : 'Desligada: aguardando liberação da API. O app funciona com lançamento manual e regras.'}</p>
      </div>
      <div className="cartao">
        <p className="mut sm">Em construção: avisos por e-mail e exportação para planilha.</p>
        <button className="sec" onClick={() => supabase.auth.signOut()}>Sair da conta</button>
      </div>
    </section>
  )
}
