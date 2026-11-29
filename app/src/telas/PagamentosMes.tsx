import { useCallback, useEffect, useState } from 'react'
import FormaPagamento from './FormaPagamento'
import { supabase, brl } from '../lib/supabase'
import type { Base } from '../lib/dados'
import { fmtData, hoje, numero } from '../lib/dados'
import { faturaDaCompetencia, faturaDe } from '../lib/financas'

const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro']
type Item = { id: string; nome: string; valor: number | null; vencimento: string | null; pago: boolean; pago_em: string | null; tipo: 'conta' | 'fatura' | 'fixo' | 'lancado'; categoria_id?: string; atraso?: boolean }
type Informar = { categoria_id: string; nome: string; valor: string; vencimento: string; pago: boolean | null; sugValor: number | null; sugDatas: string[]; forma: string; pixChave: string; beneficiario: string }
const mesNome = (iso: string) => MESES[Number(iso.slice(5, 7)) - 1].toLowerCase()

// Visão do mês: tudo o que vence no mês (contas e faturas de cartão), o que já foi pago e o que falta.
export default function PagamentosMes({ base }: { base: Base }) {
  const [mes, setMes] = useState(() => hoje().slice(0, 7))
  const [itens, setItens] = useState<Item[]>([])
  const [verPagas, setVerPagas] = useState(false)
  const [proximos, setProximos] = useState<Item[]>([])
  const [informar, setInformar] = useState<Informar | null>(null)
  const [erro, setErro] = useState('')
  const hj = hoje()

  const carregar = useCallback(async () => {
    const [y, m] = mes.split('-').map(Number)
    const fim = `${mes}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`
    const ini3 = new Date(y, m - 4, 1)
    const desde = `${ini3.getFullYear()}-${String(ini3.getMonth() + 1).padStart(2, '0')}-01`
    const prox = new Date(y, m, 1)
    const mesProx = `${prox.getFullYear()}-${String(prox.getMonth() + 1).padStart(2, '0')}`
    const fimProx = `${mesProx}-${String(new Date(prox.getFullYear(), prox.getMonth() + 1, 0).getDate()).padStart(2, '0')}`
    const [v, f, l, g, vp, atr] = await Promise.all([
      supabase.from('vencimentos').select('id,descricao,valor,vencimento,status,pago_em,categoria_id').is('excluido_em', null).gte('vencimento', `${mes}-01`).lte('vencimento', fim),
      supabase.from('faturas').select('id,cartao_id,competencia,status,pago_em').is('excluido_em', null).eq('competencia', `${mes}-01`),
      base.cartoes.length
        ? supabase.from('lancamentos').select('cartao_id,valor,data,tipo').is('excluido_em', null).not('cartao_id', 'is', null).gte('data', desde).lte('data', fim)
        : Promise.resolve({ data: [] as { cartao_id: string; valor: number; data: string; tipo: string }[] }),
      supabase.from('lancamentos').select('categoria_id,valor,data').is('excluido_em', null).eq('tipo', 'despesa').is('vencimento_id', null).gte('data', `${mes}-01`).lte('data', fim),
      // Contas do mês seguinte que já chegaram (ex.: boleto de dezembro recebido em novembro).
      supabase.from('vencimentos').select('id,descricao,valor,vencimento,status,pago_em,categoria_id,criado_em').is('excluido_em', null).gte('vencimento', `${mesProx}-01`).lte('vencimento', fimProx),
      // Contas de meses anteriores: as que seguem sem pagar acompanham o mês atual até serem pagas; as pagas neste mês contam aqui.
      supabase.from('vencimentos').select('id,descricao,valor,vencimento,status,pago_em,categoria_id').is('excluido_em', null).lt('vencimento', `${mes}-01`)
        .or(mes <= hoje().slice(0, 7) ? `status.eq.aberta,pago_em.gte.${mes}-01` : `pago_em.gte.${mes}-01`),
    ])
    const chegaram = (vp.data ?? []).filter((x) => x.criado_em && x.criado_em.slice(0, 10) <= fim)
    setProximos(chegaram.map((x) => ({ id: x.id, nome: x.descricao, valor: x.valor != null ? Number(x.valor) : null, vencimento: x.vencimento, pago: x.status === 'paga', pago_em: x.pago_em, tipo: 'conta' as const })))
    const lista: Item[] = (v.data ?? []).map((x) => ({ id: x.id, nome: x.descricao, valor: x.valor != null ? Number(x.valor) : null, vencimento: x.vencimento, pago: x.status === 'paga', pago_em: x.pago_em, tipo: 'conta' }))
    for (const x of atr.data ?? []) {
      if (x.status === 'paga' && !(x.pago_em && x.pago_em >= `${mes}-01` && x.pago_em <= fim)) continue
      lista.push({ id: x.id, nome: `${x.descricao} · ${mesNome(x.vencimento)}`, valor: x.valor != null ? Number(x.valor) : null, vencimento: x.vencimento, pago: x.status === 'paga', pago_em: x.pago_em, tipo: 'conta', atraso: true })
    }
    for (const c of base.cartoes) {
      const fat = faturaDaCompetencia(c, `${mes}-01`)
      const total = (l.data ?? []).filter((x) => x.cartao_id === c.id && faturaDe(c, x.data).competencia === `${mes}-01`)
        .reduce((s, x) => s + (x.tipo === 'receita' ? -1 : 1) * Number(x.valor), 0)
      const reg = (f.data ?? []).find((x) => x.cartao_id === c.id)
      if (!reg && total <= 0) continue
      lista.push({ id: `fat-${c.id}`, nome: `Fatura ${c.apelido}`, valor: Math.round(total * 100) / 100, vencimento: fat.vencimento, pago: reg?.status === 'paga', pago_em: reg?.pago_em ?? null, tipo: 'fatura' })
    }
    // Tudo o que está no grupo Custos fixos aparece no mês, mesmo sem valor e vencimento informados.
    const fixos = base.grupos.filter((x) => /custos? fixos?/i.test(x.nome)).map((x) => x.id)
    for (const c of base.categorias.filter((x) => x.tipo === 'despesa' && x.conta_mensal !== false && x.grupo_id && fixos.includes(x.grupo_id))) {
      if ((v.data ?? []).some((x) => x.categoria_id === c.id)) continue
      // Já chegou a conta desta categoria para o mês seguinte: não pede para informar de novo.
      if (chegaram.some((x) => x.categoria_id === c.id)) continue
      const lancs = (g.data ?? []).filter((x) => x.categoria_id === c.id)
      if (lancs.length) {
        const ult = lancs.map((x) => x.data).sort().at(-1)!
        lista.push({ id: `lanc-${c.id}`, nome: c.nome, valor: lancs.reduce((s, x) => s + Number(x.valor), 0), vencimento: null, pago: true, pago_em: ult, tipo: 'lancado' })
      } else lista.push({ id: `fixo-${c.id}`, nome: c.nome, valor: null, vencimento: null, pago: false, pago_em: null, tipo: 'fixo', categoria_id: c.id })
    }
    setItens(lista.sort((a, b) => (a.vencimento ?? '9999').localeCompare(b.vencimento ?? '9999') || a.nome.localeCompare(b.nome)))
  }, [mes, base.cartoes, base.grupos, base.categorias])

  async function salvarInformado() {
    if (!informar) return
    setErro('')
    const valor = informar.valor.trim() ? numero(informar.valor) : null
    if (!informar.vencimento) { setErro('Escolha o vencimento.'); return }
    // Vencimento já passou: precisa saber se foi paga.
    if (informar.vencimento < hj && informar.pago == null) { setErro('Essa conta já foi paga? Escolha Sim ou Não.'); return }
    if (informar.forma === 'pix' && !informar.pago && !informar.pixChave.trim()) { setErro('Informe a chave Pix de quem recebe.'); return }
    if (informar.pago) {
      if (!valor) { setErro('Para registrar como paga, informe o valor.'); return }
      const { error } = await supabase.from('lancamentos').insert({ tipo: 'despesa', descricao: informar.nome, estabelecimento: informar.nome, valor, data: informar.vencimento, categoria_id: informar.categoria_id, origem: informar.forma, status_categoria: 'confirmada', categorizado_por: 'manual' })
      if (error) { setErro('Não foi possível salvar.'); return }
      setInformar(null); carregar(); return
    }
    const { error } = await supabase.from('vencimentos').insert({ descricao: informar.nome, valor, vencimento: informar.vencimento, categoria_id: informar.categoria_id, status: 'aberta', forma: informar.forma, pix_chave: informar.forma === 'pix' ? informar.pixChave.trim() : null, beneficiario: informar.forma === 'pix' || informar.forma === 'dinheiro' ? informar.beneficiario.trim() || null : null })
    if (error) { setErro('Não foi possível salvar.'); return }
    setInformar(null); carregar()
  }

  useEffect(() => { carregar() }, [carregar])

  // Abre o "Informar" já com opções para tocar: o valor da última conta e datas no mesmo dia do último vencimento.
  async function abrirInformar(i: Item) {
    setErro('')
    const ini: Informar = { categoria_id: i.categoria_id!, nome: i.nome, valor: '', vencimento: '', pago: null, sugValor: null, sugDatas: [], forma: 'boleto', pixChave: '', beneficiario: '' }
    setInformar(ini)
    const { data } = await supabase.from('vencimentos').select('valor,vencimento,forma,pix_chave,beneficiario').is('excluido_em', null).eq('categoria_id', i.categoria_id!).order('vencimento', { ascending: false }).limit(1)
    const ult = data?.[0]
    const [yy, mm] = mes.split('-').map(Number)
    const dia = ult ? Number(ult.vencimento.slice(8, 10)) : null
    const naData = (k: number) => { const d = new Date(yy, mm - 1 + k, 1); const ultimo = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(Math.min(dia!, ultimo)).padStart(2, '0')}` }
    setInformar((x) => x && x.categoria_id === ini.categoria_id ? { ...x, sugValor: ult?.valor != null ? Number(ult.valor) : null, sugDatas: dia ? [naData(0), naData(-1)] : [], forma: ult?.forma ?? x.forma, pixChave: ult?.pix_chave ?? x.pixChave, beneficiario: ult?.beneficiario ?? x.beneficiario } : x)
  }

  const [y, m] = mes.split('-').map(Number)
  const mudar = (k: number) => { const d = new Date(y, m - 1 + k, 1); setMes(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`) }
  const pagas = itens.filter((i) => i.pago)
  const abertas = itens.filter((i) => !i.pago)
  const atrasadas = abertas.filter((i) => i.vencimento && i.vencimento < hj)
  const soma = (l: Item[]) => l.reduce((s, i) => s + (i.valor ?? 0), 0)
  const semValor = abertas.filter((i) => i.valor == null).length
  const semInfo = abertas.filter((i) => i.tipo === 'fixo').length
  const pct = itens.length ? Math.round((pagas.length / itens.length) * 100) : 0
  const dias = (iso: string | null) => iso == null ? 99 : Math.round((Date.parse(iso + 'T12:00') - Date.parse(hj + 'T12:00')) / 864e5)
  const quando = (i: Item) => {
    if (!i.vencimento) return 'falta informar valor e vencimento'
    const d = dias(i.vencimento)
    return d < 0 ? `venceu há ${-d} dia${d === -1 ? '' : 's'}` : d === 0 ? 'vence hoje' : d === 1 ? 'vence amanhã' : `vence ${fmtData(i.vencimento)}`
  }

  return (
    <div className="cartao pagamentos-mes">
      <div className="cab">
        <button className="sec" onClick={() => mudar(-1)} aria-label="Mês anterior">‹</button>
        <h2 className="centro">Pagamentos de {MESES[m - 1].toLowerCase()}</h2>
        <button className="sec" onClick={() => mudar(1)} aria-label="Próximo mês">›</button>
      </div>
      {!itens.length ? <p className="mut sm">Nenhuma conta ou fatura vence neste mês.</p> : <>
        <div className="pm-resumo">
          <div><strong>{pagas.length} de {itens.length}</strong><span className="mut sm">pagas</span></div>
          <div><strong className="ok">{brl(soma(pagas))}</strong><span className="mut sm">já pago</span></div>
          <div><strong className={atrasadas.length ? 'erro' : ''}>{brl(soma(abertas))}</strong><span className="mut sm">falta pagar{semValor ? ` (+${semValor} sem valor)` : ''}</span></div>
        </div>
        <div className="pm-barra" role="img" aria-label={`${pct}% das contas pagas`}><span style={{ width: `${pct}%` }} /></div>
        {atrasadas.length > 0 && <p className="erro sm">⚠️ {atrasadas.length} conta{atrasadas.length > 1 ? 's' : ''} vencida{atrasadas.length > 1 ? 's' : ''} sem pagamento.</p>}
        {!abertas.length && <p className="ok sm">✓ Tudo pago neste mês.</p>}
        {semInfo > 0 && <p className="mut sm">{semInfo} custo{semInfo > 1 ? 's' : ''} fixo{semInfo > 1 ? 's' : ''} ainda sem valor e vencimento neste mês. Toque em "Informar" quando souber.</p>}
        <ul className="pm-lista">
          {abertas.map((i) => (
            <li key={i.id} className={`${dias(i.vencimento) < 0 ? 'atrasada' : dias(i.vencimento) <= 3 ? 'proxima' : ''}${i.tipo === 'fixo' ? ' sem-info' : ''}`}>
              {informar && i.tipo === 'fixo' && informar.categoria_id === i.categoria_id ? (
                <div className="form pm-informar">
                  <strong>{i.nome}</strong>
                  {informar.sugValor != null && (
                    <div className="opcoes"><span className="mut sm">Valor:</span>
                      <button type="button" className={informar.valor === String(informar.sugValor).replace('.', ',') ? 'on' : ''} onClick={() => setInformar({ ...informar, valor: String(informar.sugValor).replace('.', ',') })}>{brl(informar.sugValor)} (última)</button>
                    </div>
                  )}
                  {informar.sugDatas.length > 0 && (
                    <div className="opcoes"><span className="mut sm">Vencimento:</span>
                      {informar.sugDatas.map((d) => <button key={d} type="button" className={informar.vencimento === d ? 'on' : ''} onClick={() => setInformar({ ...informar, vencimento: d, pago: d < hj ? informar.pago : null })}>{fmtData(d)}</button>)}
                    </div>
                  )}
                  <div className="duas">
                    <label>Valor (R$)<input inputMode="decimal" value={informar.valor} onChange={(e) => setInformar({ ...informar, valor: e.target.value })} placeholder="se já souber" /></label>
                    <label>Vencimento<input type="date" value={informar.vencimento} onChange={(e) => setInformar({ ...informar, vencimento: e.target.value, pago: e.target.value < hj ? informar.pago : null })} /></label>
                  </div>
                  {informar.vencimento && informar.vencimento < hj && (
                    <div className="opcoes"><span className="mut sm">Essa conta já foi paga?</span>
                      <button type="button" className={informar.pago === true ? 'on' : ''} onClick={() => setInformar({ ...informar, pago: true })}>Sim, já paguei</button>
                      <button type="button" className={informar.pago === false ? 'on' : ''} onClick={() => setInformar({ ...informar, pago: false })}>Não, está atrasada</button>
                    </div>
                  )}
                  <FormaPagamento forma={informar.forma} pixChave={informar.pixChave} beneficiario={informar.beneficiario} onChange={(x) => setInformar({ ...informar, ...x })} />
                  {erro && <p className="erro sm">{erro}</p>}
                  <div className="linha"><button className="pri" onClick={salvarInformado}>Salvar</button><button className="sec" onClick={() => setInformar(null)}>Cancelar</button></div>
                </div>
              ) : <>
                <span className="pm-marca" aria-hidden>○</span>
                <span className="pm-nome">{i.nome}<small className={i.atraso ? 'erro' : 'mut'}>{i.atraso ? 'atrasada · ' : i.tipo === 'fatura' ? 'cartão · ' : ''}{quando(i)}</small></span>
                {i.tipo === 'fixo'
                  ? <button className="link" onClick={() => abrirInformar(i)}>Informar</button>
                  : <span className="pm-valor">{i.valor != null ? brl(i.valor) : '—'}</span>}
              </>}
            </li>
          ))}
          {verPagas && pagas.map((i) => (
            <li key={i.id} className="paga">
              <span className="pm-marca" aria-hidden>✓</span>
              <span className="pm-nome">{i.nome}<small className="mut">{i.atraso ? 'atrasada · ' : ''}{i.tipo === 'lancado' ? `lançado${i.pago_em ? ` até ${fmtData(i.pago_em)}` : ''}` : `pago${i.pago_em ? ` em ${fmtData(i.pago_em)}` : ''}`}</small></span>
              <span className="pm-valor">{i.valor != null ? brl(i.valor) : '—'}</span>
            </li>
          ))}
        </ul>
        {proximos.length > 0 && <>
          <p className="mut sm pm-sub">Já chegaram para {MESES[m % 12].toLowerCase()} (contam no mês que vem):</p>
          <ul className="pm-lista">
            {proximos.map((i) => (
              <li key={i.id} className={i.pago ? 'paga' : ''}>
                <span className="pm-marca" aria-hidden>{i.pago ? '✓' : '○'}</span>
                <span className="pm-nome">{i.nome}<small className="mut">{i.pago ? `pago${i.pago_em ? ` em ${fmtData(i.pago_em)}` : ''}` : `vence ${fmtData(i.vencimento!)}${i.valor == null ? ' · falta o valor' : ''}`}</small></span>
                <span className="pm-valor">{i.valor != null ? brl(i.valor) : '—'}</span>
              </li>
            ))}
          </ul>
        </>}
        {pagas.length > 0 && <button className="link" onClick={() => setVerPagas(!verPagas)}>{verPagas ? 'Ocultar as pagas' : `Ver as ${pagas.length} pagas`}</button>}
        {abertas.length > 0 && <p className="mut sm">Para marcar como paga, use "Paguei" em Vencimentos ou na fatura do cartão, com o comprovante.</p>}
      </>}
    </div>
  )
}
