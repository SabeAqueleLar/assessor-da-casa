import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase, brl } from '../lib/supabase'
import type { Base } from '../lib/dados'
import { hoje, numero, provisaoMensal } from '../lib/dados'
import GruposCategorias from './GruposCategorias'
import type { Aba } from './Shell'
import { avisar } from '../lib/aviso'
import type { Espaco } from '../lib/projetos'
import { noEspaco, rendaCompartilhada } from '../lib/projetos'
import { usePlano } from './PlanoVale'

type Versao = 'principal' | 'alternativa' | 'personalizada'

const MESES = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro']

// mes_orcamento: mês em que a despesa conta (conta paga adiantada conta no mês do vencimento).
type Gasto = { categoria_id: string | null; valor: number; data: string; mes_orcamento: string; vencimento_id?: string | null }
type Receita = { id: string; descricao: string; pessoa: string; valor: number; dia: number | null }

// Semáforo da especificação: verde até 90% da meta, amarelo até 100%, vermelho acima.
function cor(proj: number, meta: number) {
  if (!meta) return 'neutro'
  const p = proj / meta
  return p <= 0.9 ? 'verde' : p <= 1 ? 'amarelo' : 'vermelho'
}

// Quanto da meta a projeção consome (1 = 100%). Sem meta, só entra no fim da lista.
function risco(proj: number, meta: number) { return meta > 0 ? proj / meta : proj > 0 ? 0.0001 : 0 }

function Barra({ gasto, meta, projecao, ritmo }: { gasto: number; meta: number; projecao: number; ritmo: number }) {
  const escala = Math.max(meta, gasto, projecao, 1)
  const c = cor(projecao, meta)
  return (
    <div className="barra" role="img" aria-label={`Gasto ${brl(gasto)} de ${brl(meta)}; projeção ${brl(projecao)}`}>
      <span className="proj" style={{ width: `${Math.min(100, (projecao / escala) * 100)}%` }} />
      <span className={`real ${c}`} style={{ width: `${Math.min(100, (gasto / escala) * 100)}%` }} />
      {meta > 0 && <span className="meta" style={{ left: `${Math.min(100, (meta / escala) * 100)}%` }} />}
      {meta > 0 && ritmo < 1 && <span className="ritmo" style={{ left: `${Math.min(100, ((meta * ritmo) / escala) * 100)}%` }} />}
    </div>
  )
}

function Variacao({ atual, base, rotulo }: { atual: number; base: number; rotulo: string }) {
  if (base <= 0) return atual > 0 ? <span>novo vs {rotulo}</span> : <span>= {rotulo}</span>
  const dif = atual - base
  const pct = Math.round((dif / base) * 100)
  if (Math.abs(pct) < 1) return <span>= {rotulo}</span>
  return <span className={dif > 0 ? 'sobe' : 'desce'}>{dif > 0 ? '▲' : '▼'} {brl(Math.abs(dif))} ({dif > 0 ? '+' : '−'}{Math.abs(pct)}%) vs {rotulo}</span>
}

function Comparativo({ atual, anterior, media, mesAtual, nomeMesAnt, nMeses }: { atual: number; anterior: number | null; media: number | null; mesAtual: boolean; nomeMesAnt: string; nMeses: number }) {
  if (anterior == null && media == null) return <p className="comp">Sem histórico para comparar ainda.</p>
  return (
    <p className="comp">
      {mesAtual && <span className="mut">Projeção </span>}
      {anterior != null && <Variacao atual={atual} base={anterior} rotulo={nomeMesAnt} />}
      {anterior != null && media != null && <span className="mut"> · </span>}
      {media != null && <Variacao atual={atual} base={media} rotulo={nMeses > 1 ? `média de ${nMeses} meses` : 'média'} />}
    </p>
  )
}

export default function Orcamento({ base, recarregarBase, irPara, espaco, uid = '', meuNome = '' }: { base: Base; recarregarBase: () => void; irPara?: (aba: Aba, sub?: string) => void; espaco?: Espaco; uid?: string; meuNome?: string }) {
  const [verLegenda] = useState(false)
  const [passosAbertos, setPassosAbertos] = useState(false)
  const [verAtencao, setVerAtencao] = useState(false)
  const [reembolsosPend, setReembolsosPend] = useState(0)
  const [nFixas, setNFixas] = useState<number | null>(null)
  const [passosPulados, setPassosPulados] = useState(() => { try { return localStorage.getItem('assessor-passos-pulados') === '1' } catch { return false } })
  useEffect(() => {
    supabase.from('lancamentos').select('id', { count: 'exact', head: true }).is('excluido_em', null).in('reembolso', ['solicitar', 'aguardando']).then(({ count }) => setReembolsosPend(count ?? 0))
    supabase.from('contas_fixas').select('id', { count: 'exact', head: true }).is('excluido_em', null).then(({ count }) => setNFixas(count ?? 0))
  }, [])
  function pularPassos() { setPassosPulados(true); try { localStorage.setItem('assessor-passos-pulados', '1') } catch { /* sem armazenamento */ } }
  const [mes, setMes] = useState(() => new Date().toISOString().slice(0, 7))
  const [gastos, setGastos] = useState<Gasto[]>([])
  const [anteriores, setAnteriores] = useState<Gasto[]>([])
  const [abertos, setAbertos] = useState<{ categoria_id: string | null; valor: number | null }[]>([])
  const [receitas, setReceitas] = useState<Receita[]>([])
  const [versao, setVersao] = useState<Versao>('principal')
  const [editPct, setEditPct] = useState<Record<string, string> | null>(null)
  const [aberto, setAberto] = useState<string | null>(null)
  const [editando, setEditando] = useState(false)
  const [limites, setLimites] = useState<Record<string, string>>({})
  const [organizar, setOrganizar] = useState(false)
  const [ajustes, setAjustes] = useState<Record<string, number>>({})
  const [reajuste, setReajuste] = useState<null | { fontes: Record<string, boolean> }>(null)
  const plano = usePlano(base, mes)

  const carregar = useCallback(async () => {
    const [y, m] = mes.split('-').map(Number)
    const fim = new Date(y, m, 0).getDate()
    const ini3 = new Date(y, m - 4, 1)
    const iniAnt = `${ini3.getFullYear()}-${String(ini3.getMonth() + 1).padStart(2, '0')}-01`
    const [g, r, c, a, v, aj] = await Promise.all([
      noEspaco(supabase.from('lancamentos').select('categoria_id,valor,data,mes_orcamento,vencimento_id').is('excluido_em', null).eq('tipo', 'despesa')
        .or('reembolso.is.null,reembolso.neq.reembolsado').eq('mes_orcamento', `${mes}-01`), espaco, uid),
      espaco?.tipo === 'eu'
        ? supabase.from('receitas_previstas').select('id,descricao,pessoa,valor,dia').is('excluido_em', null).eq('tipo', 'regular').eq('ativo', true).eq('pessoa', meuNome)
        : espaco ? supabase.from('receitas_previstas').select('id,descricao,pessoa,valor,dia').is('excluido_em', null).eq('tipo', 'regular').eq('ativo', true).eq('projeto_id', espaco.id)
        : supabase.from('receitas_previstas').select('id,descricao,pessoa,valor,dia').is('excluido_em', null).eq('tipo', 'regular').eq('ativo', true),
      supabase.from('config').select('valor').eq('chave', 'orcamento_versao').maybeSingle(),
      noEspaco(supabase.from('lancamentos').select('categoria_id,valor,data,mes_orcamento,vencimento_id').is('excluido_em', null).eq('tipo', 'despesa')
        .or('reembolso.is.null,reembolso.neq.reembolsado').gte('mes_orcamento', iniAnt).lt('mes_orcamento', `${mes}-01`), espaco, uid),
      // Contas atrasadas de meses anteriores entram na projeção do mês atual (contam no mês em que forem pagas).
      noEspaco(supabase.from('vencimentos').select('categoria_id,valor').is('excluido_em', null).eq('status', 'aberta').gte('vencimento', mes === hoje().slice(0, 7) ? '1900-01-01' : `${mes}-01`).lte('vencimento', `${mes}-${fim}`), espaco, uid),
      supabase.from('orcamento_ajustes').select('grupo_id,delta').is('excluido_em', null).eq('competencia', mes),
    ])
    setAjustes(Object.fromEntries((aj.data ?? []).map((x: { grupo_id: string; delta: number }) => [x.grupo_id, Number(x.delta)])))
    setReajuste(null)
    setAbertos((v.data ?? []) as { categoria_id: string | null; valor: number | null }[])
    setGastos((g.data ?? []) as Gasto[])
    setAnteriores((a.data ?? []) as Gasto[])
    setReceitas((r.data ?? []) as Receita[])
    if (c.data?.valor === 'alternativa' || c.data?.valor === 'personalizada') setVersao(c.data.valor)
  }, [mes, espaco, uid, meuNome]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { carregar() }, [carregar])

  const [y, m] = mes.split('-').map(Number)
  const diasMes = new Date(y, m, 0).getDate()
  const hojeD = new Date()
  const mesAtual = hojeD.getFullYear() === y && hojeD.getMonth() + 1 === m
  const passado = new Date(y, m - 1, 1) < new Date(hojeD.getFullYear(), hojeD.getMonth(), 1)
  const diasCorridos = mesAtual ? hojeD.getDate() : passado ? diasMes : 0
  const ritmo = diasCorridos / diasMes
  const projetar = (v: number) => (mesAtual && diasCorridos > 0 ? (v / diasCorridos) * diasMes : v)

  const r2 = (n: number) => Math.round(n * 100) / 100
  // No projeto, cada pessoa entra com a parte da renda que decidiu compartilhar.
  const renda = espaco?.tipo === 'projeto'
    ? [...new Set(receitas.map((x) => x.pessoa))].reduce((s, p) => s + rendaCompartilhada(base, espaco.id, p, receitas.filter((x) => x.pessoa === p).reduce((t, x) => t + Number(x.valor), 0)), 0)
    : receitas.reduce((s, r) => s + Number(r.valor), 0)

  const porCategoria = useMemo(() => {
    const mapa: Record<string, number> = {}
    for (const g of gastos) { const k = g.categoria_id ?? 'sem'; mapa[k] = (mapa[k] ?? 0) + Number(g.valor) }
    return mapa
  }, [gastos])

  // Média mensal do gasto do dia a dia (sem contas fixas) por categoria, nos meses anteriores com lançamento.
  const mediaVar = useMemo(() => {
    const meses = new Set(anteriores.map((g) => g.mes_orcamento.slice(0, 7)))
    const soma: Record<string, number> = {}
    for (const g of anteriores) { if (g.vencimento_id) continue; const k = g.categoria_id ?? 'sem'; soma[k] = (soma[k] ?? 0) + Number(g.valor) }
    const n = meses.size || 1
    return Object.fromEntries(Object.entries(soma).map(([k, v]) => [k, v / n])) as Record<string, number>
  }, [anteriores])
  const temHistorico = anteriores.length > 0
  const inicioMes = mesAtual && diasCorridos <= 7
  // Histórico dos 3 meses anteriores, por mês e categoria. Só contam na média os meses que têm algum lançamento.
  const hist = useMemo(() => {
    const porMes: Record<string, Record<string, number>> = {}
    for (const g of anteriores) {
      const k = g.mes_orcamento.slice(0, 7)
      porMes[k] ??= {}
      const c = g.categoria_id ?? 'sem'
      porMes[k][c] = (porMes[k][c] ?? 0) + Number(g.valor)
    }
    return porMes
  }, [anteriores])
  const dAnt = new Date(y, m - 2, 1)
  const mesAnt = `${dAnt.getFullYear()}-${String(dAnt.getMonth() + 1).padStart(2, '0')}`
  const nomeMesAnt = MESES[dAnt.getMonth()].slice(0, 3).toLowerCase()
  const mesesComDados = Object.keys(hist)

  function comparativo(catIds: string[], atual: number) {
    const soma = (mapa?: Record<string, number>) => catIds.reduce((s, id) => s + (mapa?.[id] ?? 0), 0)
    const anterior = hist[mesAnt] ? soma(hist[mesAnt]) : null
    const media = mesesComDados.length ? mesesComDados.reduce((s, k) => s + soma(hist[k]), 0) / mesesComDados.length : null
    return { atual, anterior, media }
  }

  // Projeção: gastos variáveis seguem o ritmo do mês; contas fixas entram pelo valor (pagas pelo real, em aberto pelo previsto).
  const projCat = useMemo(() => {
    const variavel: Record<string, number> = {}, fixo: Record<string, number> = {}
    for (const g of gastos) {
      const k = g.categoria_id ?? 'sem'
      if (g.vencimento_id) fixo[k] = (fixo[k] ?? 0) + Number(g.valor)
      else variavel[k] = (variavel[k] ?? 0) + Number(g.valor)
    }
    for (const a of abertos) { const k = a.categoria_id ?? 'sem'; fixo[k] = (fixo[k] ?? 0) + Number(a.valor ?? 0) }
    // Até o dia 7 o ritmo dos primeiros dias engana: o gasto do dia a dia é projetado pela média dos meses anteriores (quando há histórico).
    return (k: string) => {
      const v = variavel[k] ?? 0
      const media = mediaVar[k]
      const varProj = inicioMes && temHistorico ? Math.max(v, media ?? 0) : projetar(v)
      return varProj + (fixo[k] ?? 0)
    }
  }, [gastos, abertos, mesAtual, diasCorridos, diasMes, mediaVar, inicioMes, temHistorico]) // eslint-disable-line react-hooks/exhaustive-deps

  const grupos = base.grupos.map((g) => {
    const cats = base.categorias.filter((c) => c.grupo_id === g.id && c.tipo === 'despesa')
    const gasto = cats.reduce((s, c) => s + (porCategoria[c.id] ?? 0), 0)
    const pct = Number(versao === 'principal' ? g.pct_principal : versao === 'alternativa' ? g.pct_alternativa : (g.pct_personalizada ?? g.pct_principal))
    const metaMetodo = (renda * pct) / 100
    // Meta do grupo = soma das metas das categorias, quando elas existem; senão, a % do método sobre a renda.
    const somaCats = cats.reduce((s, c) => s + Number(c.limite ?? 0), 0)
    const metaBase = somaCats > 0 ? somaCats : metaMetodo
    const ajuste = ajustes[g.id] ?? 0
    const meta = Math.max(0, metaBase + ajuste)
    const projecao = cats.reduce((s, c) => s + projCat(c.id), 0)
    return { ...g, pct, metaBase, metaMetodo, somaCats, ajuste, meta, gasto, projecao, risco: risco(projecao, meta), cats }
  }).sort((a, b) => b.risco - a.risco || a.ordem - b.ordem)

  // Itens que pedem atenção: grupos e categorias com meta cuja projeção passa de 90% dela.
  const atencao = [
    ...grupos.filter((g) => g.meta > 0 && g.risco > 0.9).map((g) => ({ id: g.id, nome: g.nome, tipo: 'grupo' as const, proj: g.projecao, meta: g.meta, risco: g.risco })),
    ...base.categorias.filter((c) => c.tipo === 'despesa' && Number(c.limite ?? 0) > 0).map((c) => ({ id: c.id, nome: c.nome, tipo: 'categoria' as const, proj: projCat(c.id), meta: Number(c.limite), risco: risco(projCat(c.id), Number(c.limite)) })).filter((c) => c.risco > 0.9),
  ].sort((a, b) => b.risco - a.risco)

  const chipsAtencao = atencao.slice(0, 2).map((a) => ({
    id: a.tipo + a.id, classe: cor(a.proj, a.meta),
    texto: a.proj > a.meta ? `${a.nome} acima da meta` : `${a.nome} perto da meta`,
  }))
  // Reajuste para fechar o mês: o que falta nos grupos estourados sai da folga dos que vão sobrar.
  const LIBERDADE = (nome: string) => /liberdade/i.test(nome)
  const deficits = grupos.filter((g) => g.meta > 0 && g.projecao > g.meta).map((g) => ({ id: g.id, falta: r2(g.projecao - g.meta) }))
  const faltaTotal = deficits.reduce((s, d) => s + d.falta, 0)
  const folgas = grupos.filter((g) => g.meta > 0 && g.projecao < g.meta).map((g) => ({ id: g.id, nome: g.nome, folga: r2(g.meta - g.projecao) }))
  function proposta(fontes: Record<string, boolean>) {
    const usadas = folgas.filter((f) => fontes[f.id])
    const disponivel = usadas.reduce((s, f) => s + f.folga, 0)
    const cobrir = Math.min(faltaTotal, disponivel)
    const deltas: Record<string, number> = {}
    // Tira de cada fonte proporcionalmente à folga dela; entrega a cada grupo estourado proporcionalmente ao que falta.
    for (const f of usadas) deltas[f.id] = -r2(disponivel ? (f.folga / disponivel) * cobrir : 0)
    for (const d of deficits) deltas[d.id] = r2(faltaTotal ? (d.falta / faltaTotal) * cobrir : 0)
    const soma = r2(Object.values(deltas).reduce((a, b) => a + b, 0))
    if (soma !== 0 && deficits[0]) deltas[deficits[0].id] = r2(deltas[deficits[0].id] - soma)
    return { deltas, cobrir, resta: r2(faltaTotal - cobrir) }
  }
  function abrirReajuste() {
    setReajuste({ fontes: Object.fromEntries(folgas.map((f) => [f.id, !LIBERDADE(f.nome)])) })
  }
  async function aplicarReajuste() {
    if (!reajuste) return
    const { deltas } = proposta(reajuste.fontes)
    // Soma com um reajuste já existente no mês.
    const linhas = Object.entries(deltas).filter(([, d]) => d !== 0).map(([grupo_id, d]) => ({ competencia: mes, grupo_id, delta: r2((ajustes[grupo_id] ?? 0) + d), excluido_em: null }))
    const { error } = await supabase.from('orcamento_ajustes').upsert(linhas, { onConflict: 'competencia,grupo_id' })
    if (error) { avisar('Não foi possível salvar o reajuste'); return }
    carregar(); avisar('Reajuste aplicado', desfazerReajuste)
  }
  async function desfazerReajuste() {
    await supabase.from('orcamento_ajustes').update({ excluido_em: new Date().toISOString() }).eq('competencia', mes).is('excluido_em', null)
    carregar()
  }
  const temAjuste = Object.values(ajustes).some((d) => d !== 0)
  const semGrupo = porCategoria['sem'] ?? 0
  const totalGasto = gastos.reduce((s, g) => s + Number(g.valor), 0)
  const totalProj = [...new Set([...gastos.map((g) => g.categoria_id ?? 'sem'), ...abertos.map((a) => a.categoria_id ?? 'sem')])].reduce((s, k) => s + projCat(k), 0)
  const livre = Math.round(((mesAtual ? renda - totalProj : renda - totalGasto)) * 100) / 100
  // Primeiros passos: somem quando tudo estiver feito (ou quando pularem).
  const passos = [
    { id: 'metas', titulo: 'Categorias e metas', texto: 'As metas de cada despesa do mês.', feito: base.categorias.some((c) => Number(c.limite ?? 0) > 0), acao: 'Definir metas', ir: () => { setEditando(true); document.querySelector('.grupos')?.scrollIntoView({ behavior: 'smooth' }) } },
    { id: 'renda', titulo: 'Renda dos dois', texto: 'Salário do dia 15 e do último dia, de cada um. É a base de todas as metas.', feito: renda > 0, acao: 'Cadastrar a renda', ir: () => irPara?.('contas', 'renda') },
    { id: 'bancos', titulo: 'Bancos e cartões', texto: 'Onde o dinheiro entra e sai, com o dia de fechamento de cada cartão.', feito: base.contas.length > 0, acao: 'Cadastrar bancos', ir: () => irPara?.('contas', 'bancos') },
    { id: 'fixas', titulo: 'Contas fixas', texto: 'Luz, água, internet: o app lembra o vencimento e cobra o comprovante.', feito: (nFixas ?? 0) > 0, acao: 'Cadastrar contas fixas', ir: () => irPara?.('contas', 'fixas') },
  ]
  const passosFeitos = passos.filter((p) => p.feito).length
  const proximoPasso = passos.find((p) => !p.feito)
  const passosVisiveis = !passosPulados && nFixas !== null && passosFeitos < passos.length

  async function trocarVersao(v: Versao) {
    setVersao(v)
    await supabase.from('config').update({ valor: v }).eq('chave', 'orcamento_versao')
  }

  function abrirEdicaoPct() {
    const atual: Record<string, string> = {}
    for (const g of grupos) atual[g.id] = String(g.pct).replace('.', ',')
    setEditPct(atual)
  }

  const somaPct = editPct ? Object.values(editPct).reduce((s, v) => s + (numero(v) ?? 0), 0) : 0

  const [grupoDiferenca, setGrupoDiferenca] = useState('')
  const fechado = Math.abs(somaPct - 100) < 0.005
  const fmtPct = (n: number) => String(r2(n)).replace('.', ',')

  // Distribui a diferença proporcionalmente ao peso de cada grupo; o resíduo do arredondamento vai para o maior grupo.
  function ajustarProporcional() {
    if (!editPct || somaPct <= 0) return
    const ids = Object.keys(editPct)
    const novos = ids.map((id) => r2(((numero(editPct[id]) ?? 0) / somaPct) * 100))
    const resto = r2(100 - novos.reduce((a, b) => a + b, 0))
    const maior = novos.indexOf(Math.max(...novos))
    novos[maior] = r2(novos[maior] + resto)
    setEditPct(Object.fromEntries(ids.map((id, i) => [id, fmtPct(novos[i])])))
  }

  // Coloca toda a diferença (falta ou sobra) num grupo escolhido.
  function ajustarNoGrupo() {
    if (!editPct || !grupoDiferenca) return
    const atual = numero(editPct[grupoDiferenca]) ?? 0
    const novo = r2(atual + (100 - somaPct))
    if (novo < 0) return
    setEditPct({ ...editPct, [grupoDiferenca]: fmtPct(novo) })
  }

  async function salvarPct() {
    if (!editPct || !fechado) return
    for (const [id, v] of Object.entries(editPct)) {
      await supabase.from('grupos').update({ pct_personalizada: numero(v) ?? 0 }).eq('id', id)
    }
    setEditPct(null)
    await trocarVersao('personalizada')
    recarregarBase()
  }

  async function salvarLimites() {
    for (const [id, v] of Object.entries(limites)) {
      const n = v.trim() ? numero(v) : null
      await supabase.from('categorias').update({ limite: n }).eq('id', id)
    }
    setEditando(false); setLimites({}); recarregarBase()
  }

  function mudarMes(k: number) {
    const d = new Date(y, m - 1 + k, 1)
    setMes(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`)
  }

  return (
    <section className="pilha">
      <div className="mes-barra">
        <button className="sec" onClick={() => mudarMes(-1)} aria-label="Mês anterior">‹</button>
        <div className="centro"><strong>{MESES[m - 1]} de {y}</strong>{mesAtual && <small className="mut">dia {diasCorridos} de {diasMes}</small>}</div>
        <button className="sec" onClick={() => mudarMes(1)} aria-label="Próximo mês">›</button>
      </div>

      {passosVisiveis && !passosAbertos && proximoPasso && (
        <div className="passo-linha">
          <button className="passo-abrir" onClick={proximoPasso.ir}>
            <span className="passo-cont" aria-hidden>{passosFeitos}/{passos.length}</span>
            <span className="item-txt"><strong>Próximo passo: {proximoPasso.acao.toLowerCase()}</strong><small className="mut">Primeiros passos · toque para continuar</small></span>
            <span aria-hidden className="seta">›</span>
          </button>
          <button className="link" onClick={() => setPassosAbertos(true)}>Ver todos</button>
        </div>
      )}
      {passosVisiveis && passosAbertos && (
        <div className="cartao passos">
          <div className="cab"><span className="rotulo-verde">Primeiros passos · {passosFeitos} de {passos.length}</span><span className="linha"><button className="link" onClick={() => setPassosAbertos(false)}>Recolher</button><button className="link" onClick={pularPassos}>Pular</button></span></div>
          <ul className="lista-passos">
            {passos.map((p) => (
              <li key={p.id} className={p.feito ? 'feito' : p.id === proximoPasso?.id ? 'atual' : ''}>
                <span className="marca-passo" aria-hidden>{p.feito ? '✓' : ''}</span>
                <span className="item-txt"><strong>{p.titulo}</strong><span className="mut sm">{p.texto}</span></span>
              </li>
            ))}
          </ul>
          {proximoPasso && <button className="pri" onClick={proximoPasso.ir}>{proximoPasso.acao}</button>}
        </div>
      )}

      {espaco?.tipo !== 'eu' && plano.etapas.length > 0 ? (() => {
        // Mesmo número de A pagar: renda do mês menos todas as contas do mês (pagas e por pagar).
        const contasMes = Math.round(plano.calc.reduce((t, x) => t + x.total, 0) * 100) / 100
        const resultado = Math.round((renda - contasMes) * 100) / 100
        const opc = plano.contas.filter((x) => !x.essencial && !x.pago && (x.valor ?? 0) >= -resultado).sort((a2, b2) => (a2.valor ?? 0) - (b2.valor ?? 0))[0]
        const pessoas = [...new Set(receitas.map((x) => x.pessoa))]
        return (
          <section className="mes-hero" id="numeros-mes">
            <span className="mut sm">{resultado < 0 ? 'Falta para fechar as contas do mês' : 'Sobra depois das contas do mês'}</span>
            <strong className={resultado < 0 ? 'erro' : ''}>{resultado < 0 ? `−${brl(-resultado)}` : brl(resultado)}</strong>
            <div className="mes-linhas sm">
              <div><span className="mut">Renda</span><span>{brl(renda)}</span></div>
              <div><span className="mut">Contas do mês</span><span>−{brl(contasMes)}</span></div>
              <div><span className="mut">Gasto registrado até agora</span><span>{brl(totalGasto)}</span></div>
            </div>
            {(resultado < 0 || pessoas.length === 1) && <p className="sm">
              {resultado < 0 && opc ? `Adiar ${opc.nome} (${brl(opc.valor)}) fecha o mês no azul. ` : ''}
              {pessoas.length === 1 && base.membros.length > 1 ? `Só a renda de ${pessoas[0]} está no projeto.` : ''}
            </p>}
            {(chipsAtencao.length > 0 || reembolsosPend > 0 || temAjuste) && (
          <div className="chips">
            {chipsAtencao.map((c) => (
              <button key={c.id} className={`chip ${c.classe}`} onClick={() => setVerAtencao(!verAtencao)} aria-expanded={verAtencao}>{c.texto}</button>
            ))}
            {atencao.length > chipsAtencao.length && <button className="chip" onClick={() => setVerAtencao(!verAtencao)}>+{atencao.length - chipsAtencao.length}</button>}
            {temAjuste && !atencao.length && <button className="chip" onClick={() => setVerAtencao(!verAtencao)}>Reajuste ativo</button>}
            {reembolsosPend > 0 && <button className="chip amarelo" onClick={() => irPara?.('mais', 'reembolsos')}>{reembolsosPend} reembolso{reembolsosPend > 1 ? 's' : ''} pendente{reembolsosPend > 1 ? 's' : ''}</button>}
          </div>
        )}
                  </section>
        )
      })() : (
      <div className="cartao hero" id="numeros-mes">
        <span className="mut sm">{mesAtual ? 'Livre para gastar até o fim do mês' : passado ? 'Sobrou no mês' : 'Previsto para o mês'}</span>
        {renda > 0
          ? <strong className={`livre ${livre < 0 ? 'vermelho' : 'verde'}`}>{livre < 0 ? '−' : ''}{brl(Math.abs(livre))}</strong>
          : <strong className="livre mut">—</strong>}
        <p className="mut sm">
          {renda === 0 ? 'Cadastre a renda para o Painel calcular quanto ainda dá para gastar.'
            : mesAtual && inicioMes && temHistorico ? `Já contando as contas fixas. Até o dia 7, o gasto do dia a dia é estimado pela média dos meses anteriores, porque o ritmo dos primeiros dias engana.`
            : mesAtual ? `Já contando as contas fixas que ainda vão vencer. No ritmo de hoje, o mês fecha usando ${Math.round((totalProj / renda) * 100)}% da renda.`
            : `Gasto do mês: ${Math.round((totalGasto / renda) * 100)}% da renda.`}
        </p>
        {(chipsAtencao.length > 0 || reembolsosPend > 0 || temAjuste) && (
          <div className="chips">
            {chipsAtencao.map((c) => (
              <button key={c.id} className={`chip ${c.classe}`} onClick={() => setVerAtencao(!verAtencao)} aria-expanded={verAtencao}>{c.texto}</button>
            ))}
            {atencao.length > chipsAtencao.length && <button className="chip" onClick={() => setVerAtencao(!verAtencao)}>+{atencao.length - chipsAtencao.length}</button>}
            {temAjuste && !atencao.length && <button className="chip" onClick={() => setVerAtencao(!verAtencao)}>Reajuste ativo</button>}
            {reembolsosPend > 0 && <button className="chip amarelo" onClick={() => irPara?.('mais', 'reembolsos')}>{reembolsosPend} reembolso{reembolsosPend > 1 ? 's' : ''} pendente{reembolsosPend > 1 ? 's' : ''}</button>}
          </div>
        )}
        <p className="detalhes sm">Renda {brl(renda)} · gasto até agora {brl(totalGasto)}{mesAtual ? ` · projeção ${brl(totalProj)}` : ''}</p>
      </div>
      )}

      {(verAtencao || reajuste) && (atencao.length > 0 || temAjuste) && (
        <div className="cartao atencao">
          <h2>{atencao.length ? 'Pedem atenção' : 'Orçamento do mês'}</h2>
          {atencao.length > 0 && (
            <ul className="lista-atencao">
              {atencao.map((a) => (
                <li key={a.tipo + a.id} className={cor(a.proj, a.meta)}>
                  <span>{a.nome}{a.tipo === 'categoria' && <span className="mut sm"> · categoria</span>}</span>
                  <span className="sm">{a.proj > a.meta ? `passa ${brl(a.proj - a.meta)} da meta` : `usa ${Math.round(a.risco * 100)}% da meta`}</span>
                </li>
              ))}
            </ul>
          )}
          {temAjuste && (
            <p className="mut sm">Este mês tem reajuste: {grupos.filter((g) => g.ajuste).map((g) => `${g.nome} ${g.ajuste > 0 ? '+' : '−'}${brl(Math.abs(g.ajuste))}`).join(' · ')}. <button className="link" onClick={desfazerReajuste}>Desfazer</button></p>
          )}
          {mesAtual && faltaTotal > 0 && !reajuste && (
            folgas.length
              ? <button className="pri" onClick={abrirReajuste}>Reajustar para fechar o mês</button>
              : <p className="sm erro">Nenhum grupo tem folga para remanejar: o mês tende a fechar {brl(faltaTotal)} acima das metas.</p>
          )}
          {reajuste && (() => {
            const p = proposta(reajuste.fontes)
            return (
              <div className="bloco form">
                <p className="sm">Faltam <strong>{brl(faltaTotal)}</strong> nos grupos estourados. De onde tirar? (vale só para {MESES[m - 1].toLowerCase()}; as porcentagens não mudam)</p>
                {folgas.map((f) => (
                  <label key={f.id} className="check">
                    <input type="checkbox" checked={!!reajuste.fontes[f.id]} onChange={(e) => setReajuste({ fontes: { ...reajuste.fontes, [f.id]: e.target.checked } })} />
                    <span>{f.nome} <span className="mut sm">folga prevista {brl(f.folga)}{LIBERDADE(f.nome) ? ' · reduz o que iria para investimento' : ''}</span></span>
                  </label>
                ))}
                <ul className="previa">
                  {grupos.filter((g) => p.deltas[g.id]).map((g) => (
                    <li key={g.id}><span>{g.nome}</span><span className={p.deltas[g.id] > 0 ? 'sobe' : 'desce'}>{brl(g.meta)} → {brl(g.meta + p.deltas[g.id])}</span></li>
                  ))}
                </ul>
                {p.resta > 0 && <p className="sm erro">Mesmo assim faltam {brl(p.resta)}: o mês fecha acima da renda se o ritmo continuar.</p>}
                <div className="linha">
                  <button className="pri" disabled={!p.cobrir} onClick={aplicarReajuste}>Aplicar reajuste</button>
                  <button className="sec" onClick={() => setReajuste(null)}>Cancelar</button>
                </div>
                <p className="mut sm">A projeção segue o ritmo de gastos do mês; no começo do mês ela oscila mais.</p>
              </div>
            )
          })()}
        </div>
      )}

      {organizar && (
        <GruposCategorias base={base} recarregarBase={recarregarBase} onFechar={() => setOrganizar(false)}
          onAjustarPct={() => { setOrganizar(false); trocarVersao('personalizada'); abrirEdicaoPct(); document.getElementById('numeros-mes')?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }} />
      )}

      <div className="cartao">
        <div className="cab"><h2>Para onde vai</h2>
          {editando ? <button className="pri" onClick={salvarLimites}>Salvar metas</button> : <button className="sec" onClick={() => setEditando(true)}>Metas por categoria</button>}
        </div>
        <div className="linha">
          {!organizar && <button className="link" onClick={() => setOrganizar(true)}>+ Grupos e despesas</button>}
        </div>
        {verLegenda && <>
          <div className="legenda sm">
          <span><i className="l-real" /> gasto</span><span><i className="l-proj" /> projeção</span><span><i className="l-meta" /> meta</span>{mesAtual && <span><i className="l-ritmo" /> onde deveria estar hoje</span>}
        </div>
          <p className="mut sm">A barra cheia é o que já foi gasto; a parte clara, a projeção até o fim do mês; o traço, a meta{mesAtual ? '; o tracejado, onde o gasto deveria estar hoje' : ''}.</p>
        </>}
        <ul className="grupos">
          {grupos.map((g) => (
            <li key={g.id}>
              <button className="grupo-cab" onClick={() => setAberto(aberto === g.id ? '' : g.id)} aria-expanded={aberto === g.id || (aberto === null && g.risco > 1)}>
                <span className="g-nome">{g.nome} <span className="mut sm">{g.pct}%{g.pct !== Number(g.pct_principal) ? <span className="ideal"> · ideal {Number(g.pct_principal)}%</span> : null}</span></span>
                <span className="g-val">{brl(g.gasto)} <span className="mut sm">de {brl(g.meta)}{g.ajuste ? ' (reajustada)' : ''}</span></span>
              </button>
              {aberto === g.id && g.somaCats > 0 && g.metaMetodo > 0 && Math.abs(g.somaCats - g.metaMetodo) >= 1 && (
                <p className={`sm ${g.somaCats > g.metaMetodo ? 'erro' : 'mut'}`}>Suas metas: {brl(g.somaCats)} = {(g.somaCats / renda * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% da renda · Deveria ser: {g.pct}% = {brl(g.metaMetodo)}{g.somaCats > g.metaMetodo ? ` (${brl(g.somaCats - g.metaMetodo)} acima)` : ` (sobram ${brl(g.metaMetodo - g.somaCats)})`}</p>
              )}
              {aberto === g.id && <Comparativo {...comparativo(g.cats.map((c) => c.id), g.projecao)} mesAtual={mesAtual} nomeMesAnt={nomeMesAnt} nMeses={mesesComDados.length} />}
              <Barra gasto={g.gasto} meta={g.meta} projecao={g.projecao} ritmo={mesAtual ? ritmo : 1} />
              {/custos? fixos?/i.test(g.nome) && (() => {
                // Contas fixas do mês divididas em essenciais (não podem deixar de ser pagas) e opcionais (dá para adiar no aperto).
                const fixas = g.cats.filter((c) => c.conta_mensal !== false)
                const ess = r2(fixas.filter((c) => c.essencial !== false).reduce((s2, c) => s2 + projCat(c.id), 0))
                const opc = r2(fixas.filter((c) => c.essencial === false).reduce((s2, c) => s2 + projCat(c.id), 0))
                if (!ess && !opc) return null
                return (
                  <div className="fixas-split">
                    <div><span className="selo-ess">Fixas essenciais</span><strong>{brl(ess)}</strong></div>
                    <div><span className="selo-op">Fixas opcionais</span><strong>{brl(opc)}</strong></div>
                    {renda > 0 && <p className={`sm ${renda >= ess ? 'mut' : 'erro'}`}>{renda >= ess ? `A renda cobre as essenciais e ainda sobram ${brl(renda - ess)}.` : `As essenciais passam da renda em ${brl(ess - renda)}.`}</p>}
                  </div>
                )
              })()}
              {(aberto === g.id || editando || (aberto === null && g.risco > 1)) && (
                <ul className="cats">
                  {[...g.cats].sort((a, b) => risco(projCat(b.id), Number(b.limite ?? 0)) - risco(projCat(a.id), Number(a.limite ?? 0)) || projCat(b.id) - projCat(a.id)).map((c) => {
                    const gc = porCategoria[c.id] ?? 0
                    const lim = Number(c.limite ?? 0)
                    const cmp = comparativo([c.id], projCat(c.id))
                    if (!editando && !gc && !lim && !cmp.anterior && !cmp.media) return null
                    return (
                      <li key={c.id}>
                        <div className="cat-cab">
                          <span>{c.nome}</span>
                          {editando
                            ? <input className="lim" inputMode="decimal" aria-label={`Meta de ${c.nome}`} placeholder="sem meta" defaultValue={c.limite != null ? String(c.limite).replace('.', ',') : ''} onChange={(e) => setLimites({ ...limites, [c.id]: e.target.value })} />
                            : <span>{brl(gc)}{lim ? <span className="mut sm"> de {brl(lim)}</span> : ''}</span>}
                        </div>
                        {!editando && <Barra gasto={gc} meta={lim} projecao={projCat(c.id)} ritmo={mesAtual ? ritmo : 1} />}
                        {!editando && <Comparativo {...cmp} mesAtual={mesAtual} nomeMesAnt={nomeMesAnt} nMeses={mesesComDados.length} />}
                      </li>
                    )
                  })}
                </ul>
              )}
            </li>
          ))}
        </ul>
        {semGrupo > 0 && <p className="mut sm">Sem categoria: {brl(semGrupo)}</p>}
        {base.sazonais.length > 0 && (
          <p className="mut sm">Reserva para gastos sazonais sugerida este mês: <strong>{brl(base.sazonais.filter((z) => z.data_estimada.slice(0, 7) >= mes).reduce((s, z) => s + provisaoMensal(Number(z.valor_previsto), z.data_estimada, `${mes}-01`).porMes, 0))}</strong> (detalhe em Mais › Gastos sazonais).</p>
        )}
        <p className="mut sm">As comparações usam a projeção do mês em curso contra o total do mês anterior e a média dos até 3 meses anteriores com lançamentos.</p>
        <p className="mut sm">Na projeção, as contas fixas entram pelo valor (pagas pelo valor real, em aberto pelo previsto); só os demais gastos seguem o ritmo do mês.</p>
      </div>

      <div className="cartao">
        <h2>Divisão da renda</h2>
        <p className="mut sm">Qual % da renda vai para cada grupo.</p>
        <div className="segmento" role="radiogroup" aria-label="Divisão do orçamento">
          <button role="radio" aria-checked={versao === 'principal'} className={versao === 'principal' ? 'on' : ''} onClick={() => trocarVersao('principal')}>Principal</button>
          <button role="radio" aria-checked={versao === 'alternativa'} className={versao === 'alternativa' ? 'on' : ''} onClick={() => trocarVersao('alternativa')}>Alternativa</button>
          <button role="radio" aria-checked={versao === 'personalizada'} className={versao === 'personalizada' ? 'on' : ''} onClick={() => trocarVersao('personalizada')}>A nossa</button>
        </div>
        {!editPct && <button className="link" onClick={abrirEdicaoPct}>Ajustar as porcentagens</button>}
        {editPct && (
          <div className="bloco form">
            <p className="mut sm">Defina a divisão de vocês. O ideal do método fica ao lado como referência.</p>
            {base.grupos.map((g) => (
              <div key={g.id} className="pct-linha">
                <span>{g.nome}<small className="ideal">ideal {Number(g.pct_principal)}%{Number(g.pct_alternativa) !== Number(g.pct_principal) ? ` · alt. ${Number(g.pct_alternativa)}%` : ''}</small></span>
                <span className="pct-campo"><input inputMode="decimal" aria-label={`Porcentagem de ${g.nome}`} value={editPct[g.id] ?? ''} onChange={(e) => setEditPct({ ...editPct, [g.id]: e.target.value })} />%</span>
              </div>
            ))}
            <p className={`sm ${fechado ? 'ok' : 'erro'}`} role="status">
              Total: {fmtPct(somaPct)}%{fechado ? ' ✓' : somaPct < 100 ? ` · faltam ${fmtPct(100 - somaPct)}%` : ` · sobram ${fmtPct(somaPct - 100)}%`}
            </p>
            {!fechado && (
              <div className="ajuste-pct">
                <p className="sm">Para salvar, o total precisa fechar em 100%. Ajuste os campos ou use uma das opções:</p>
                <button type="button" className="sec" onClick={ajustarProporcional}>Distribuir a diferença proporcionalmente</button>
                <div className="linha">
                  <select aria-label="Grupo que recebe a diferença" value={grupoDiferenca} onChange={(e) => setGrupoDiferenca(e.target.value)}>
                    <option value="">Colocar a diferença em…</option>
                    {base.grupos.map((g) => <option key={g.id} value={g.id}>{g.nome}</option>)}
                  </select>
                  <button type="button" className="sec" disabled={!grupoDiferenca} onClick={ajustarNoGrupo}>Aplicar</button>
                </div>
              </div>
            )}
            <div className="linha"><button className="pri" disabled={!fechado} onClick={salvarPct}>Salvar e usar</button><button className="sec" onClick={() => setEditPct(null)}>Cancelar</button></div>
          </div>
        )}
      </div>
    </section>
  )
}
