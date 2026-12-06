import { useCallback, useEffect, useState } from 'react'
import FormaPagamento from './FormaPagamento'
import { avisar } from '../lib/aviso'
import { supabase, brl } from '../lib/supabase'
import type { Base } from '../lib/dados'
import { fmtData, hoje, numero } from '../lib/dados'
import { faturaDaCompetencia, faturaDe } from '../lib/financas'
import Vencimentos, { gerarVencimentos } from './Vencimentos'
import type { Venc } from './Vencimentos'
import AcoesVenc from './AcoesVenc'
import { usePlano } from './PlanoVale'
import type { FixaResumo } from './AcoesVenc'

const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro']
type Item = { id: string; nome: string; valor: number | null; vencimento: string | null; pago: boolean; pago_em: string | null; tipo: 'conta' | 'fatura' | 'fixo' | 'lancado'; categoria_id?: string; atraso?: boolean; venc?: Venc }
type Informar = { categoria_id: string; nome: string; valor: string; vencimento: string; pago: boolean | null; sugValor: number | null; sugDatas: string[]; forma: string; pixChave: string; beneficiario: string }
const mesNome = (iso: string) => MESES[Number(iso.slice(5, 7)) - 1].toLowerCase()

// Visão do mês: tudo o que vence no mês (contas e faturas de cartão), o que já foi pago e o que falta.
export default function PagamentosMes({ base, recarregarBase, onVerCartoes, abrirFixas }: { base: Base; recarregarBase?: () => void; onVerCartoes?: () => void; abrirFixas?: boolean }) {
  const [menuFixo, setMenuFixo] = useState<string | null>(null)
  // Tira uma categoria das contas fixas do mês (continua no orçamento, só deixa de aparecer em A pagar).
  async function tirarDasFixas(categoriaId: string, nome: string) {
    await supabase.from('categorias').update({ conta_mensal: false }).eq('id', categoriaId)
    setMenuFixo(null); avisar(`${nome} saiu das contas fixas`); recarregarBase?.(); carregar()
  }
  const [mes, setMes] = useState(() => hoje().slice(0, 7))
  const [itens, setItens] = useState<Item[]>([])
  const [verPagas, setVerPagas] = useState<string | null>(null)
  const [abertoId, setAbertoId] = useState<string | null>(null)
  const [fixas, setFixas] = useState<FixaResumo[]>([])
  const [verFerramentas, setVerFerramentas] = useState(!!abrirFixas)
  const [informar, setInformar] = useState<Informar | null>(null)
  const [erro, setErro] = useState('')
  const hj = hoje()

  const carregar = useCallback(async () => {
    await gerarVencimentos()
    const [y, m] = mes.split('-').map(Number)
    const fim = `${mes}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`
    const ini3 = new Date(y, m - 4, 1)
    const desde = `${ini3.getFullYear()}-${String(ini3.getMonth() + 1).padStart(2, '0')}-01`
    const prox = new Date(y, m, 1)
    const mesProx = `${prox.getFullYear()}-${String(prox.getMonth() + 1).padStart(2, '0')}`
    const fimProx = `${mesProx}-${String(new Date(prox.getFullYear(), prox.getMonth() + 1, 0).getDate()).padStart(2, '0')}`
    const [v, f, l, g, vp, atr, fx] = await Promise.all([
      supabase.from('vencimentos').select('*').is('excluido_em', null).gte('vencimento', `${mes}-01`).lte('vencimento', fim),
      supabase.from('faturas').select('id,cartao_id,competencia,status,pago_em').is('excluido_em', null).eq('competencia', `${mes}-01`),
      base.cartoes.length
        ? supabase.from('lancamentos').select('cartao_id,valor,data,tipo').is('excluido_em', null).not('cartao_id', 'is', null).gte('data', desde).lte('data', fim)
        : Promise.resolve({ data: [] as { cartao_id: string; valor: number; data: string; tipo: string }[] }),
      supabase.from('lancamentos').select('categoria_id,valor,data').is('excluido_em', null).eq('tipo', 'despesa').is('vencimento_id', null).gte('data', `${mes}-01`).lte('data', fim),
      // Contas do mês seguinte que já chegaram (ex.: boleto de dezembro recebido em novembro).
      supabase.from('vencimentos').select('*').is('excluido_em', null).gte('vencimento', `${mesProx}-01`).lte('vencimento', fimProx),
      // Contas de meses anteriores: as que seguem sem pagar acompanham o mês atual até serem pagas; as pagas neste mês contam aqui.
      supabase.from('vencimentos').select('*').is('excluido_em', null).lt('vencimento', `${mes}-01`)
        .or(mes <= hoje().slice(0, 7) ? `status.eq.aberta,pago_em.gte.${mes}-01` : `pago_em.gte.${mes}-01`),
      supabase.from('contas_fixas').select('id,forma,conta_id,pix_chave,beneficiario').is('excluido_em', null),
    ])
    setFixas((fx.data ?? []) as FixaResumo[])
    const chegaram = (vp.data ?? []).filter((x) => x.criado_em && x.criado_em.slice(0, 10) <= fim)
    // Conta que vence no mês seguinte fica só na página daquele mês, mesmo que já tenha chegado.
    const lista: Item[] = (v.data ?? []).map((x) => ({ id: x.id, nome: x.descricao, valor: x.valor != null ? Number(x.valor) : null, vencimento: x.vencimento, pago: x.status === 'paga', pago_em: x.pago_em, tipo: 'conta', categoria_id: x.categoria_id ?? undefined, venc: x as Venc }))
    for (const x of atr.data ?? []) {
      if (x.status === 'paga' && !(x.pago_em && x.pago_em >= `${mes}-01` && x.pago_em <= fim)) continue
      lista.push({ id: x.id, nome: `${x.descricao} · ${mesNome(x.vencimento)}`, valor: x.valor != null ? Number(x.valor) : null, vencimento: x.vencimento, pago: x.status === 'paga', pago_em: x.pago_em, tipo: 'conta', categoria_id: x.categoria_id ?? undefined, atraso: true, venc: x as Venc })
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
        lista.push({ id: `lanc-${c.id}`, nome: c.nome, valor: lancs.reduce((s, x) => s + Number(x.valor), 0), vencimento: null, pago: true, pago_em: ult, tipo: 'lancado', categoria_id: c.id })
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
  const abertas = itens.filter((i) => !i.pago)
  // Atrasadas de meses anteriores ficam num bloco à parte; as do mês (mesmo vencidas) seguem na lista do mês.
  const atrasadas = abertas.filter((i) => i.atraso)
  const soma = (l: Item[]) => l.reduce((s, i) => s + (i.valor ?? 0), 0)
  const semValor = abertas.filter((i) => i.valor == null).length
  const dias = (iso: string | null) => iso == null ? 99 : Math.round((Date.parse(iso + 'T12:00') - Date.parse(hj + 'T12:00')) / 864e5)
  const quando = (i: Item) => {
    if (!i.vencimento) return 'falta informar valor e vencimento'
    const d = dias(i.vencimento)
    return d < 0 ? `venceu há ${-d} dia${d === -1 ? '' : 's'}` : d === 0 ? 'vence hoje' : d === 1 ? 'vence amanhã' : `vence ${fmtData(i.vencimento)}`
  }

  const fixaDe = (vv?: Venc) => fixas.find((f) => f.id === vv?.conta_fixa_id)
  const catDe = (i: Item) => i.categoria_id ? base.categorias.find((c) => c.id === i.categoria_id) : undefined
  // Etiqueta só quando muda a decisão: "opcional" (dá para adiar no aperto).
  const selo = (i: Item) => { const c = catDe(i); return c && i.tipo !== 'fatura' && c.essencial === false ? <span className="selo-op">opcional</span> : null }
  const linha = (i: Item, chegou = false) => (
    <li key={i.id} className={`${i.pago ? 'paga' : dias(i.vencimento) < 0 ? 'atrasada' : dias(i.vencimento) <= 3 ? 'proxima' : ''}${i.tipo === 'fixo' ? ' sem-info' : ''}`}>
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
        <div className="pm-topo">
          <span className={`pm-marca${i.pago ? ' ok' : ''}`} aria-hidden>{i.pago ? '✓' : ''}</span>
          <span className="pm-nome"><span>{i.nome} {selo(i)}</span><small className={i.atraso && !i.pago ? 'erro' : 'mut'}>
            {i.pago
              ? (i.tipo === 'lancado' ? `lançado${i.pago_em ? ` até ${fmtData(i.pago_em)}` : ''}` : `pago${i.pago_em ? ` em ${fmtData(i.pago_em)}` : ''}${i.tipo === 'conta' && i.vencimento ? ` · vencimento ${fmtData(i.vencimento)}` : ''}`)
              : `${i.atraso ? 'atrasada · ' : i.tipo === 'fatura' ? 'cartão · ' : ''}${quando(i)}${chegou ? ' · conta do mês que vem' : ''}`}
          </small></span>
          {i.tipo === 'fixo'
            ? <span className="venc-botoes"><button className="btn-acao leve" onClick={() => abrirInformar(i)}>Informar</button>
                <button type="button" className="icone-acao" aria-label="Mais ações" aria-expanded={menuFixo === i.id} onClick={() => setMenuFixo(menuFixo === i.id ? null : i.id)}>
                  <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="12" cy="19" r="1.8" /></svg>
                </button></span>
            : <span className="pm-valor">{i.valor != null ? brl(i.valor) : '—'}</span>}
          {i.tipo !== 'fixo' && !i.pago && (i.venc || i.tipo === 'fatura') && (
            <button type="button" className="pm-abrir" aria-expanded={abertoId === i.id} aria-label={`${abertoId === i.id ? 'Fechar' : 'Pagar ou ver'} ${i.nome}`} onClick={() => setAbertoId(abertoId === i.id ? null : i.id)} />
          )}
        </div>
        {menuFixo === i.id && i.categoria_id && <div className="menu-acoes" role="menu">
          <button type="button" role="menuitem" onClick={() => tirarDasFixas(i.categoria_id!, i.nome)}>Tirar das contas fixas</button>
        </div>}
        {i.venc && (i.pago || abertoId === i.id) && <div className="pm-acoes"><AcoesVenc v={i.venc} fixa={fixaDe(i.venc)} base={base} onMudou={carregar} /></div>}
        {i.tipo === 'fatura' && !i.pago && abertoId === i.id && onVerCartoes && <div className="pm-acoes"><div className="venc-linha"><span className="forma-info sm"><span className="etq">Cartão</span></span><button className="btn-acao leve" onClick={onVerCartoes}>Ver fatura</button></div></div>}
      </>}
    </li>
  )

  // Contas divididas pelo dinheiro que paga cada uma (salário, vale…), como no plano do mês.
  const plano = usePlano(base, mes)
  const diaDe = (i: Item): number | null => {
    if (i.vencimento) return Number(i.vencimento.slice(8, 10))
    const est = plano.contas.find((c) => c.estimada && c.categoria_id === i.categoria_id)
    return est ? Number(est.data.slice(8, 10)) : null
  }
  const atualIdx = Math.max(0, plano.atual)
  type Grupo = { chave: string; titulo: string; sub: string; renda: number | null; recebido: boolean; itens: Item[]; guardar: number; sobra: number; falta: number; diaProx: number; adiar: string }
  const grupos: Grupo[] = plano.etapas.length
    ? plano.etapas.map((e, k) => {
        const c = plano.calc[k]; const prox = plano.etapas[k + 1]
        const doGrupo = itens.filter((i) => {
          if (i.atraso && !i.pago) return k === atualIdx
          const d = diaDe(i)
          return d == null ? k === plano.etapas.length - 1 : d >= e.inicio && d <= e.fim
        })
        return {
          chave: `e${k}`, titulo: `Com o ${e.nome.toLowerCase()} de ${fmtData(e.data)}`, sub: `Contas do dia ${e.inicio} ao ${e.fim}`,
          renda: e.renda, recebido: (c?.recebidoAntes ?? 0) > 0, itens: doGrupo,
          guardar: c?.guardar ?? 0, sobra: c?.sobra ?? 0, diaProx: prox ? Number(prox.data.slice(8, 10)) : 0,
          // O que falta mesmo guardando aparece na parte seguinte, onde vai faltar.
          falta: k > 0 ? plano.calc[k - 1]?.faltaDepois ?? 0 : 0,
          adiar: k > 0 ? (() => { const pc = plano.calc[k - 1]; const o = e.contas.filter((x) => !x.essencial && !x.pago && (x.valor ?? 0) >= (pc?.faltaDepois ?? 0)).sort((a2, b2) => (a2.valor ?? 0) - (b2.valor ?? 0))[0]; return o ? `${o.nome} (${brl(o.valor)})` : '' })() : '',
        }
      })
    : [{ chave: 'mes', titulo: '', sub: '', renda: null, recebido: false, itens, guardar: 0, sobra: 0, falta: 0, diaProx: 0, adiar: '' }]

  return (
    <div className="cartao pagamentos-mes">
      <div className="cab">
        <button className="sec" onClick={() => mudar(-1)} aria-label="Mês anterior">‹</button>
        <h2 className="centro">A pagar · {MESES[m - 1].toLowerCase()}</h2>
        <button className="sec" onClick={() => mudar(1)} aria-label="Próximo mês">›</button>
      </div>
      {itens.length > 0 && (
        <div className="pm-falta">
          <span className="mut sm">Falta pagar em {MESES[m - 1].toLowerCase()}</span>
          <strong>{brl(soma(abertas))}</strong>
          <span className="mut sm">{[atrasadas.length ? `Inclui ${brl(soma(atrasadas))} de atrasadas` : '', semValor ? `${semValor} conta${semValor > 1 ? 's' : ''} ainda sem valor` : ''].filter(Boolean).join(' · ') || (abertas.length ? '' : '✓ Tudo pago neste mês')}</span>
        </div>
      )}
      {grupos.map((g, gi) => {
        const pagasG = g.itens.filter((i) => i.pago)
        const abertasG = g.itens.filter((i) => !i.pago)
        return (
          <section key={g.chave} className="pm-etapa">
            {g.titulo && <div className="pm-etapa-cab"><h3>{g.titulo}</h3>{g.renda != null && <span className="mut sm">{brl(g.renda)}{gi > 0 && g.recebido ? ' + guardado' : ''}</span>}</div>}
            {g.sub && <p className="mut sm pm-etapa-sub">{g.sub}</p>}
            <ul className="pm-lista">
              {abertasG.map((i) => linha(i))}
              {!abertasG.length && <li className="vazio mut sm">{pagasG.length ? 'Tudo pago nesta parte.' : 'Nenhuma conta nesses dias.'}</li>}
            </ul>
            {pagasG.length > 0 && <>
              <button className="pm-pagas" onClick={() => setVerPagas(verPagas === g.chave ? null : g.chave)} aria-expanded={verPagas === g.chave}>
                <span className="pm-marca ok" aria-hidden>✓</span>
                <span className="pm-pagas-txt">{pagasG.map((i) => i.nome.split(' · ')[0]).slice(0, 3).join(', ')}{pagasG.length > 3 ? '…' : ''} já pag{pagasG.length > 1 ? 'os' : 'o'}</span>
                <span>{brl(soma(pagasG))}</span>
              </button>
              {verPagas === g.chave && <ul className="pm-lista">{pagasG.map((i) => linha(i))}</ul>}
            </>}
            {g.guardar > 0 && <div className="pm-guardar">Sobram <strong>{brl(g.sobra)}</strong>. Guarde {g.guardar >= g.sobra ? 'tudo' : brl(g.guardar)} para o dia {g.diaProx}.</div>}
            {g.falta > 0 && <div className="pm-faltando">Mesmo guardando, faltam <strong className="erro">{brl(g.falta)}</strong>.{g.adiar ? ` Adiar ${g.adiar} resolve.` : ''}</div>}
          </section>
        )
      })}
      <div className="sub">
        <button className="link" onClick={() => setVerFerramentas(!verFerramentas)} aria-expanded={verFerramentas}>{verFerramentas ? 'Fechar' : 'Conta avulsa, contas fixas e boletos por e-mail'}</button>
        {verFerramentas && <Vencimentos base={base} onMudou={carregar} novaFixa={abrirFixas} recarregarBase={recarregarBase} />}
      </div>
    </div>
  )
}
