import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase, brl } from '../lib/supabase'
import type { Base } from '../lib/dados'
import { fmtData, hoje } from '../lib/dados'
import { faturaDaCompetencia, faturaDe, isoDe } from '../lib/financas'
import { avisar } from '../lib/aviso'

// Plano do mês por etapa de recebimento (ex.: vale no dia 15 e salário no último dia).
// Regra: cada conta é paga pelo último dinheiro que entrou antes do vencimento.
// O salário do último dia paga as contas do começo do mês seguinte; atrasadas entram na etapa atual.

type Forma = 'mensal' | 'vale_salario' | 'outro'
type Receita = { id: string; descricao: string; pessoa: string; valor: number; dia: number | null }
export type Conta = { categoria_id?: string | null; id: string; nome: string; valor: number | null; data: string; pago: boolean; atrasada?: boolean; essencial: boolean; estimada?: boolean }
export type Etapa = { chave: number; nome: string; data: string; renda: number; contas: Conta[]; deMesAnterior: boolean; inicio: number; fim: number }

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
const r2 = (n: number) => Math.round(n * 100) / 100

// Cálculo do plano (usado no Início, em A pagar e no Mês).
export function usePlano(base: Base, mes: string) {
  const [receitas, setReceitas] = useState<Receita[] | null>(null)
  const [formas, setFormas] = useState<Record<string, Forma>>({})
  const [contas, setContas] = useState<Conta[]>([])
  const [perguntar, setPerguntar] = useState(false)
  const hj = hoje()
  const [y, m] = mes.split('-').map(Number)
  const ultimoDia = new Date(y, m, 0).getDate()

  const carregar = useCallback(async () => {
    const fim = `${mes}-${String(ultimoDia).padStart(2, '0')}`
    const ini3 = new Date(y, m - 4, 1)
    const desde = `${ini3.getFullYear()}-${String(ini3.getMonth() + 1).padStart(2, '0')}-01`
    const atual = mes === hj.slice(0, 7)
    const [r, f, v, atr, ult, l, fat] = await Promise.all([
      supabase.from('receitas_previstas').select('id,descricao,pessoa,valor,dia').is('excluido_em', null).eq('tipo', 'regular').eq('ativo', true),
      supabase.from('recebimento_pessoa').select('pessoa,forma'),
      supabase.from('vencimentos').select('id,descricao,valor,vencimento,status,categoria_id').is('excluido_em', null).gte('vencimento', `${mes}-01`).lte('vencimento', fim),
      atual ? supabase.from('vencimentos').select('id,descricao,valor,vencimento,status,categoria_id').is('excluido_em', null).eq('status', 'aberta').lt('vencimento', `${mes}-01`) : Promise.resolve({ data: [] }),
      supabase.from('vencimentos').select('categoria_id,vencimento').is('excluido_em', null).lt('vencimento', `${mes}-01`).order('vencimento', { ascending: false }).limit(200),
      base.cartoes.length
        ? supabase.from('lancamentos').select('cartao_id,valor,data,tipo').is('excluido_em', null).not('cartao_id', 'is', null).gte('data', desde).lte('data', fim)
        : Promise.resolve({ data: [] as { cartao_id: string; valor: number; data: string; tipo: string }[] }),
      supabase.from('faturas').select('cartao_id,status').is('excluido_em', null).eq('competencia', `${mes}-01`),
    ])
    const recs = (r.data ?? []) as Receita[]
    const fm = Object.fromEntries((f.data ?? []).map((x: { pessoa: string; forma: Forma }) => [x.pessoa, x.forma])) as Record<string, Forma>
    setReceitas(recs); setFormas(fm)
    setPerguntar([...new Set(recs.map((x) => x.pessoa))].some((p) => !fm[p]))
    const ess = (cat: string | null) => base.categorias.find((c) => c.id === cat)?.essencial !== false
    const lista: Conta[] = []
    for (const x of (v.data ?? []) as { id: string; descricao: string; valor: number | null; vencimento: string; status: string; categoria_id: string | null }[])
      lista.push({ id: x.id, nome: x.descricao, valor: x.valor != null ? Number(x.valor) : null, data: x.vencimento, pago: x.status === 'paga', essencial: ess(x.categoria_id), categoria_id: x.categoria_id })
    for (const x of (atr.data ?? []) as { id: string; descricao: string; valor: number | null; vencimento: string; categoria_id: string | null }[])
      lista.push({ id: x.id, nome: `${x.descricao} · ${MESES[Number(x.vencimento.slice(5, 7)) - 1]}`, valor: x.valor != null ? Number(x.valor) : null, data: x.vencimento, pago: false, atrasada: true, essencial: ess(x.categoria_id) })
    // Contas fixas que ainda não chegaram: entram no dia do último vencimento, sem valor.
    const fixos = base.grupos.filter((g) => /custos? fixos?/i.test(g.nome)).map((g) => g.id)
    for (const c of base.categorias.filter((x) => x.tipo === 'despesa' && x.conta_mensal !== false && x.grupo_id && fixos.includes(x.grupo_id))) {
      if ((v.data ?? []).some((x: { categoria_id: string | null }) => x.categoria_id === c.id)) continue
      const u = (ult.data ?? []).find((x: { categoria_id: string | null }) => x.categoria_id === c.id) as { vencimento: string } | undefined
      if (!u) continue
      lista.push({ id: `est-${c.id}`, nome: c.nome, valor: null, data: isoDe(y, m, Number(u.vencimento.slice(8, 10))), pago: false, essencial: c.essencial !== false, estimada: true, categoria_id: c.id })
    }
    for (const c of base.cartoes) {
      const fv = faturaDaCompetencia(c, `${mes}-01`)
      const total = ((l.data ?? []) as { cartao_id: string; valor: number; data: string; tipo: string }[]).filter((x) => x.cartao_id === c.id && faturaDe(c, x.data).competencia === `${mes}-01`)
        .reduce((s, x) => s + (x.tipo === 'receita' ? -1 : 1) * Number(x.valor), 0)
      if (total <= 0) continue
      const pago = ((fat.data ?? []) as { cartao_id: string; status: string }[]).some((x) => x.cartao_id === c.id && x.status === 'paga')
      lista.push({ id: `fat-${c.id}`, nome: `Fatura ${c.apelido}`, valor: r2(total), data: fv.vencimento, pago, essencial: true })
    }
    setContas(lista)
  }, [mes, y, m, ultimoDia, hj, base.categorias, base.grupos, base.cartoes])

  useEffect(() => { carregar() }, [carregar])

  const pessoas = useMemo(() => [...new Set((receitas ?? []).map((x) => x.pessoa))], [receitas])
  const formaGeral: Forma = pessoas.some((p) => formas[p] === 'vale_salario') ? 'vale_salario' : pessoas.every((p) => formas[p] === 'mensal') ? 'mensal' : 'outro'

  // Etapas: a chave é o dia em que o dinheiro entra; o último dia do mês vira 0 (paga o começo do mês seguinte).
  const etapas = useMemo<Etapa[]>(() => {
    if (!receitas?.length) return []
    const chaveDe = (d: number | null) => (d == null || d >= 28 ? 0 : d)
    const porChave = new Map<number, number>()
    if (formaGeral === 'mensal') porChave.set(chaveDe(Math.max(...receitas.map((x) => x.dia ?? 31))), receitas.reduce((s, x) => s + Number(x.valor), 0))
    else for (const x of receitas) porChave.set(chaveDe(x.dia), (porChave.get(chaveDe(x.dia)) ?? 0) + Number(x.valor))
    const chaves = [...porChave.keys()].sort((a, b) => a - b)
    // Contas antes do primeiro pagamento do mês são pagas pelo último pagamento do mês anterior.
    const lista: { chave: number; inicio: number; anterior: boolean }[] = []
    if (chaves[0] > 1) lista.push({ chave: chaves[chaves.length - 1], inicio: 1, anterior: true })
    for (const k of chaves) lista.push({ chave: k, inicio: Math.max(1, k), anterior: k === 0 })
    const unicas = lista
    const doisTipos = formaGeral === 'vale_salario' && chaves.length === 2
    const nome = (k: number) => doisTipos ? (k === Math.min(...chaves.filter((c) => c > 0), 99) && k !== 0 ? 'Vale' : 'Salário') : chaves.length === 1 ? 'Salário' : `Pagamento ${k === 0 ? 'do último dia' : `do dia ${k}`}`
    const prevMes = new Date(y, m - 2, 1)
    return unicas.map((e, i) => {
      const fim = i + 1 < unicas.length ? unicas[i + 1].inicio - 1 : ultimoDia
      const data = e.anterior
        ? isoDe(prevMes.getFullYear(), prevMes.getMonth() + 1, e.chave === 0 ? 31 : e.chave)
        : isoDe(y, m, e.chave === 0 ? 31 : e.chave)
      return { chave: e.chave, nome: nome(e.chave), data, renda: r2(porChave.get(e.chave) ?? 0), contas: [], deMesAnterior: e.anterior, inicio: e.inicio, fim }
    }).map((e, i, arr) => {
      // Atrasadas entram na etapa de hoje (ou na primeira, fora do mês atual).
      const diaHoje = Number(hj.slice(8, 10))
      const idxHoje = mes === hj.slice(0, 7) ? arr.findIndex((x) => diaHoje >= x.inicio && diaHoje <= x.fim) : 0
      return {
        ...e,
        contas: contas.filter((c) => c.atrasada ? i === Math.max(0, idxHoje) : Number(c.data.slice(8, 10)) >= e.inicio && Number(c.data.slice(8, 10)) <= e.fim)
          .sort((a2, b2) => Number(!!b2.atrasada) - Number(!!a2.atrasada) || a2.data.localeCompare(b2.data)),
      }
    })
  }, [receitas, contas, formaGeral, y, m, ultimoDia, hj, mes])

  // Quanto cada etapa precisa receber guardado da anterior (de trás para frente).
  const calc = useMemo(() => {
    const totais = etapas.map((e) => r2(e.contas.reduce((s, c) => s + (c.valor ?? 0), 0)))
    const precisa: number[] = new Array(etapas.length + 1).fill(0)
    for (let i = etapas.length - 1; i >= 0; i--) precisa[i] = Math.max(0, r2(totais[i] - etapas[i].renda + precisa[i + 1]))
    let carry = 0
    return etapas.map((e, i) => {
      const disponivel = r2(e.renda + carry)
      const sobra = r2(disponivel - totais[i])
      const guardar = i + 1 < etapas.length ? Math.max(0, Math.min(sobra, precisa[i + 1])) : 0
      const faltaDepois = i + 1 < etapas.length ? Math.max(0, r2(precisa[i + 1] - Math.max(0, sobra))) : 0
      // Passa para a etapa seguinte só o que o plano mandou guardar; o resto é livre para gastar.
      carry = guardar
      return { total: totais[i], disponivel, recebidoAntes: r2(disponivel - e.renda), sobra, guardar, faltaDepois }
    })
  }, [etapas])

  const atual = mes === hj.slice(0, 7) ? etapas.findIndex((e) => Number(hj.slice(8, 10)) >= e.inicio && Number(hj.slice(8, 10)) <= e.fim) : -1

  async function salvarForma(f: Forma) {
    const linhas = pessoas.map((p) => ({ pessoa: p, forma: f, atualizado_em: new Date().toISOString() }))
    const { error } = await supabase.from('recebimento_pessoa').upsert(linhas)
    if (error) { avisar('Não foi possível salvar. Tente de novo.'); return }
    setPerguntar(false); carregar()
  }

  return { receitas, formas, contas, pessoas, formaGeral, etapas, calc, atual, perguntar, setPerguntar, salvarForma, carregar, y, m }
}

export type Plano = ReturnType<typeof usePlano>

export default function PlanoVale({ base, onVerRenda }: { base: Base; onVerRenda?: () => void }) {
  const [mes, setMes] = useState(() => hoje().slice(0, 7))
  const { receitas, formas, pessoas, formaGeral, etapas, calc, atual, perguntar, setPerguntar, salvarForma, y, m } = usePlano(base, mes)
  const hj = hoje()
  const mudar = (k: number) => { const d = new Date(y, m - 1 + k, 1); setMes(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`) }
  if (receitas == null) return <div className="cartao"><p className="mut">Carregando…</p></div>
  if (!receitas.length) return (
    <div className="cartao">
      <h2>Vale e salário</h2>
      <p className="mut sm">Cadastre a renda (dia e valor de cada pagamento) para o app dividir as contas entre o que cada dinheiro paga.</p>
      {onVerRenda && <button className="pri" onClick={onVerRenda}>Cadastrar renda</button>}
    </div>
  )

  const opcoes: { id: Forma; t: string; d: string }[] = [
    { id: 'mensal', t: 'Uma vez por mês', d: 'O salário inteiro cai num dia só' },
    { id: 'vale_salario', t: 'Vale + salário', d: 'Uma parte no meio do mês e o restante no fim' },
    { id: 'outro', t: 'Outro jeito', d: 'Semanal, por quinzena ou em datas próprias' },
  ]

  return (
    <section className="pilha">
      {perguntar ? (
        <div className="cartao">
          <h2>Como você recebe?</h2>
          <p className="mut sm">Com isso o app divide as contas do mês entre o que cada pagamento cobre.</p>
          <div className="opcoes-grandes" role="radiogroup" aria-label="Forma de recebimento">
            {opcoes.map((o) => (
              <button key={o.id} role="radio" aria-checked={formaGeral === o.id && !!formas[pessoas[0]]} className="opcao-grande" onClick={() => salvarForma(o.id)}>
                <strong>{o.t}</strong><span className="mut sm">{o.d}</span>
              </button>
            ))}
          </div>
          <ul className="itens">
            {[...receitas].sort((a, b) => (a.dia ?? 31) - (b.dia ?? 31)).map((r) => (
              <li key={r.id} className="linha-item"><span>{r.descricao} · {r.pessoa}<span className="mut sm"> · {r.dia == null || r.dia >= 28 ? 'último dia' : `dia ${r.dia}`}</span></span><strong>{brl(r.valor)}</strong></li>
            ))}
          </ul>
          <p className="mut sm">Valores da sua renda cadastrada (atualizados pelos holerites). {onVerRenda && <button className="link" onClick={onVerRenda}>Corrigir</button>}</p>
        </div>
      ) : <>
        <div className="mes-barra">
          <button className="sec" onClick={() => mudar(-1)} aria-label="Mês anterior">‹</button>
          <div className="centro"><strong>O que cada dinheiro paga</strong><small className="mut">{MESES[m - 1]} de {y}</small></div>
          <button className="sec" onClick={() => mudar(1)} aria-label="Próximo mês">›</button>
        </div>
        {etapas.map((e, i) => {
          const c = calc[i]
          const prox = etapas[i + 1]
          const opcAdiaveis = prox ? prox.contas.filter((x) => !x.essencial && !x.pago && x.valor) : []
          const umaResolve = opcAdiaveis.filter((x) => (x.valor ?? 0) >= c.faltaDepois).sort((a, b) => (a.valor ?? 0) - (b.valor ?? 0))[0]
          return (
            <div key={i} className={`cartao etapa${i === atual ? ' atual' : ''}`}>
              <div className="cab">
                <span className={`etq${i === atual ? ' etq-pix' : ''}`}>{i === atual ? 'Etapa atual' : atual >= 0 && i < atual ? 'Etapa passada' : 'Próxima etapa'}</span>
                <span className="mut sm">contas do dia {e.inicio} ao {e.fim}</span>
              </div>
              <div className="linha-item etapa-cab">
                <h2>{e.nome} · {e.data <= hj ? 'caiu' : 'cai'} {fmtData(e.data)}</h2>
                <strong className="ok">{brl(e.renda)}</strong>
              </div>
              <ul className="etapa-contas">
                {e.contas.map((x) => (
                  <li key={x.id} className={x.pago ? 'paga' : ''}>
                    <span>{x.nome}{!x.atrasada && <span className="mut"> · {fmtData(x.data)}</span>}
                      {x.atrasada && <span className="erro sm"> atrasada</span>}
                      {x.pago && <span className="ok sm"> já paga</span>}
                      {!x.essencial && <span className="mut sm"> opcional</span>}</span>
                    <span className={x.valor == null ? 'mut sm' : ''}>{x.valor == null ? (x.estimada ? 'ainda não chegou' : 'sem valor') : brl(x.valor)}</span>
                  </li>
                ))}
                {!e.contas.length && <li className="mut sm">Nenhuma conta nesses dias.</li>}
              </ul>
              <div className="etapa-totais sm">
                <div><span className="mut">Contas da etapa</span><span>{brl(c.total)}</span></div>
                {c.recebidoAntes > 0 && <div><span className="mut">{e.nome} + o que foi guardado</span><span>{brl(c.disponivel)}</span></div>}
                <div className="forte"><span>{c.sobra < 0 ? 'Ainda faltam' : c.guardar > 0 ? 'Sobra depois das contas (antes de guardar)' : 'Livre depois das contas'}</span><span className={c.sobra >= 0 ? 'ok' : 'erro'}>{brl(Math.abs(c.sobra))}</span></div>
              </div>
              {c.guardar > 0 && prox && (
                <div className="aviso-guardar">
                  <strong>Guarde {brl(c.guardar)} para o dia {Number(prox.data.slice(8, 10))}</strong>
                  <p className="sm">As contas da etapa do {prox.nome.toLowerCase()} passam do {prox.nome.toLowerCase()} em {brl(r2(calc[i + 1].total - prox.renda))}. Se esse dinheiro for gasto agora, vai faltar depois.</p>
                </div>
              )}
              {c.faltaDepois > 0 && prox && (
                <div className="aviso-falta">
                  <strong>Mesmo guardando, faltam {brl(c.faltaDepois)} na etapa do {prox.nome.toLowerCase()}</strong>
                  <p className="mut sm">{umaResolve ? `Adiar ${umaResolve.nome} (${brl(umaResolve.valor)}), que é uma fixa opcional, resolve sozinho.` : opcAdiaveis.length ? `Fixas opcionais que dá para adiar: ${opcAdiaveis.map((x) => `${x.nome} (${brl(x.valor)})`).join(', ')}.` : 'Não há fixa opcional para adiar nessa etapa: vale rever os gastos do dia a dia ou trazer outra renda.'}</p>
                </div>
              )}
            </div>
          )
        })}
        <p className="mut sm">Mercado e gastos do dia a dia não entram nesta lista: o que sobra em cada etapa, menos o que é para guardar, é o que dá para gastar. <button className="link" onClick={() => setPerguntar(true)}>Mudar forma de recebimento</button></p>
      </>}
    </section>
  )
}

// Em Renda: como a pessoa recebe (divide A pagar entre salário e vale).
export function FormaRecebimento({ base }: { base: Base }) {
  const plano = usePlano(base, hoje().slice(0, 7))
  const ops: { id: Forma; t: string }[] = [{ id: 'mensal', t: 'Uma vez por mês' }, { id: 'vale_salario', t: 'Vale + salário' }, { id: 'outro', t: 'Outro jeito' }]
  if (!plano.pessoas.length) return null
  const atual = plano.pessoas.every((p) => plano.formas[p]) ? plano.formaGeral : null
  return (
    <div className="cartao">
      <h2>Como você recebe</h2>
      <p className="mut sm">A pagar divide as contas pelo dinheiro que paga cada uma.</p>
      <div className="segmento" role="radiogroup" aria-label="Forma de recebimento">
        {ops.map((o) => <button key={o.id} type="button" role="radio" aria-checked={atual === o.id} className={atual === o.id ? 'on' : ''} onClick={() => plano.salvarForma(o.id)}>{o.t}</button>)}
      </div>
    </div>
  )
}
