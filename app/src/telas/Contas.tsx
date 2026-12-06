import { useCallback, useEffect, useState } from 'react'
import { supabase, brl } from '../lib/supabase'
import type { Base, Conta } from '../lib/dados'
import { fmtData, hoje, numero } from '../lib/dados'
import Cartoes from './Cartoes'
import PagamentosMes from './PagamentosMes'
import PlanoVale from './PlanoVale'
import { HistoricoSalario, HoleritesRecebidos, ReceberForm, nomePagamento } from './Holerites'

type Receita = {
  id: string; descricao: string; pessoa: string; tipo: 'regular' | 'pontual'; valor: number
  dia: number | null; data: string | null; conta_id: string | null; destino_deposito: string | null; ativo: boolean; base_definida_em?: string | null
}
type Mov = { tipo: string; valor: number; data: string; conta_id: string | null; conta_destino_id: string | null; cartao_id: string | null; receita_prevista_id: string | null }

const vazioConta = { id: '', banco: '', apelido: '', titular: 'Lucas', tipo: 'corrente', final4: '', saldo: '', data_saldo: hoje() }
const vazioReceita = {
  id: '', descricao: '', pessoa: 'Lucas', tipo: 'regular' as 'regular' | 'pontual', valor: '', dia: '15', data: hoje(), conta_id: '', destino_deposito: '',
  pagamentos: [{ dia: '15', valor: '' }, { dia: '31', valor: '' }] as { dia: string; valor: string }[],
}
const DIAS_PADRAO: Record<number, string[]> = { 1: ['31'], 2: ['15', '31'], 3: ['10', '20', '31'], 4: ['7', '15', '22', '31'] }
const nomeDia = (d: string | number) => (String(d) === '31' ? 'último dia' : `dia ${d}`)

export type SubContas = 'pagar' | 'plano' | 'cartoes' | 'bancos' | 'renda' | 'fixas'
const SUBS: { id: SubContas; nome: string }[] = [{ id: 'pagar', nome: 'A pagar' }, { id: 'plano', nome: 'Vale e salário' }, { id: 'renda', nome: 'Renda' }, { id: 'cartoes', nome: 'Cartões e bancos' }]
// "Bancos" e "Cartões" agora ficam juntos.
const normSub = (x?: SubContas): SubContas => (x === 'fixas' || !x ? 'pagar' : x === 'bancos' ? 'cartoes' : x)

export default function Contas({ base, recarregarBase, inicial }: { base: Base; recarregarBase: () => void; inicial?: SubContas }) {
  const [sub, setSub] = useState<SubContas>(normSub(inicial))
  useEffect(() => { if (inicial) setSub(normSub(inicial)) }, [inicial])
  const [movs, setMovs] = useState<Mov[]>([])
  const [receitas, setReceitas] = useState<Receita[]>([])
  const [formConta, setFormConta] = useState<typeof vazioConta | null>(null)
  const [formReceita, setFormReceita] = useState<typeof vazioReceita | null>(null)
  const [ajuste, setAjuste] = useState<{ id: string; valor: string } | null>(null)
  const [erro, setErro] = useState('')
  const [confirmaExcluir, setConfirmaExcluir] = useState<string | null>(null)
  const [recebendo, setRecebendo] = useState<string | null>(null)
  const [verHolerites, setVerHolerites] = useState<string | null>(null)

  const carregar = useCallback(async () => {
    const menor = base.contas.reduce((m, c) => (c.data_saldo < m ? c.data_saldo : m), hoje())
    const [l, r] = await Promise.all([
      supabase.from('lancamentos').select('tipo,valor,data,conta_id,conta_destino_id,cartao_id,receita_prevista_id').is('excluido_em', null).gte('data', menor),
      supabase.from('receitas_previstas').select('*').is('excluido_em', null).order('tipo').order('dia'),
    ])
    setMovs((l.data ?? []) as Mov[])
    setReceitas((r.data ?? []) as Receita[])
  }, [base.contas])

  useEffect(() => { carregar() }, [carregar])

  // Saldo = saldo informado (fim do dia data_saldo) + entradas − saídas depois dessa data. Cartão não mexe no saldo até a fatura ser paga.
  function saldoAtual(c: Conta) {
    let s = Number(c.saldo_inicial)
    for (const m of movs) {
      if (m.data <= c.data_saldo) continue
      const v = Number(m.valor)
      if (m.tipo === 'receita' && m.conta_id === c.id) s += v
      if (m.tipo === 'despesa' && m.conta_id === c.id && !m.cartao_id) s -= v
      if (m.tipo === 'transferencia' && m.conta_id === c.id) s -= v
      if (m.tipo === 'transferencia' && m.conta_destino_id === c.id) s += v
    }
    return Math.round(s * 100) / 100
  }

  async function salvarConta(e: React.FormEvent) {
    e.preventDefault(); setErro('')
    if (!formConta) return
    if (!formConta.apelido.trim() || !formConta.banco.trim()) { setErro('Informe banco e apelido.'); return }
    if (formConta.final4 && !/^\d{4}$/.test(formConta.final4)) { setErro('Final da conta: 4 números.'); return }
    const saldo = numero(formConta.saldo) ?? 0
    const dados = {
      banco: formConta.banco.trim(), apelido: formConta.apelido.trim(), titular: formConta.titular, tipo: formConta.tipo,
      final4: formConta.final4 || null, saldo_inicial: saldo, data_saldo: formConta.data_saldo,
    }
    const { error } = formConta.id
      ? await supabase.from('contas_bancarias').update(dados).eq('id', formConta.id)
      : await supabase.from('contas_bancarias').insert(dados)
    if (error) { setErro('Não foi possível salvar.'); return }
    setFormConta(null); recarregarBase()
  }

  async function ajustarSaldo() {
    if (!ajuste) return
    const v = numero(ajuste.valor)
    if (v == null) return
    await supabase.from('contas_bancarias').update({ saldo_inicial: v, data_saldo: hoje() }).eq('id', ajuste.id)
    setAjuste(null); recarregarBase()
  }

  async function excluirConta(id: string) {
    await supabase.from('contas_bancarias').update({ excluido_em: new Date().toISOString() }).eq('id', id)
    setConfirmaExcluir(null); recarregarBase()
  }

  async function salvarReceita(e: React.FormEvent) {
    e.preventDefault(); setErro('')
    if (!formReceita) return
    // Receita recorrente nova com vários pagamentos no mês: cria uma receita por pagamento (cada uma com seu holerite e sua base).
    if (!formReceita.id && formReceita.tipo === 'regular') {
      const pags = formReceita.pagamentos
      if (pags.some((p) => !numero(p.valor))) { setErro('Informe o valor líquido de cada pagamento.'); return }
      if (new Set(pags.map((p) => p.dia)).size !== pags.length) { setErro('Cada pagamento precisa de um dia diferente.'); return }
      const desc = formReceita.descricao.trim() || 'Salário'
      const linhas = pags.map((p) => ({
        descricao: pags.length > 1 ? `${desc} (${nomeDia(p.dia)})` : desc, pessoa: formReceita.pessoa, tipo: 'regular', valor: numero(p.valor),
        dia: Number(p.dia), data: null, conta_id: formReceita.conta_id || null, destino_deposito: null,
      }))
      const { error } = await supabase.from('receitas_previstas').insert(linhas)
      if (error) { setErro('Não foi possível salvar.'); return }
      setFormReceita(null); carregar(); return
    }
    const v = numero(formReceita.valor)
    if (!v) { setErro('Informe o valor.'); return }
    const dados = {
      descricao: formReceita.descricao.trim() || (formReceita.tipo === 'regular' ? 'Salário' : 'Receita'),
      pessoa: formReceita.pessoa, tipo: formReceita.tipo, valor: v,
      dia: formReceita.tipo === 'regular' ? Number(formReceita.dia) : null,
      data: formReceita.tipo === 'pontual' ? formReceita.data : null,
      conta_id: formReceita.conta_id || null, destino_deposito: formReceita.destino_deposito.trim() || null,
    }
    const { error } = formReceita.id
      ? await supabase.from('receitas_previstas').update(dados).eq('id', formReceita.id)
      : await supabase.from('receitas_previstas').insert(dados)
    if (error) { setErro('Não foi possível salvar.'); return }
    setFormReceita(null); carregar()
  }

  async function excluirReceita(id: string) {
    await supabase.from('receitas_previstas').update({ excluido_em: new Date().toISOString() }).eq('id', id)
    setConfirmaExcluir(null); carregar()
  }

  const mesAtual = hoje().slice(0, 7)
  const recebidaNoMes = (r: Receita) => movs.some((m) => m.receita_prevista_id === r.id && m.data.startsWith(mesAtual))
  const recebidaPontual = (r: Receita) => movs.some((m) => m.receita_prevista_id === r.id)
  const totalSaldo = base.contas.reduce((s, c) => s + saldoAtual(c), 0)
  const rendaRegular = receitas.filter((r) => r.tipo === 'regular' && r.ativo).reduce((s, r) => s + Number(r.valor), 0)

  return (
    <section className="pilha">
      <div className="subabas" role="group" aria-label="Seções de Contas">
        {SUBS.map((x) => <button key={x.id} aria-pressed={sub === x.id} className={sub === x.id ? 'on' : ''} onClick={() => setSub(x.id)}>{x.nome}</button>)}
      </div>
      {sub === 'pagar' && <PagamentosMes base={base} recarregarBase={recarregarBase} onVerCartoes={() => setSub('cartoes')} abrirFixas={inicial === 'fixas'} />}

      {sub === 'plano' && <PlanoVale base={base} onVerRenda={() => setSub('renda')} />}
      {sub === 'cartoes' && <Cartoes base={base} recarregarBase={recarregarBase} />}
      {sub === 'cartoes' && <div className="cartao">
        <div className="cab"><h2>Contas bancárias</h2>
          {!formConta && <button className="sec" onClick={() => setFormConta({ ...vazioConta })}>+ Conta</button>}
        </div>
        <p className="mut sm">Saldo somado: <strong>{brl(totalSaldo)}</strong></p>
        {formConta && (
          <form className="form bloco" onSubmit={salvarConta}>
            <div className="duas">
              <label>Banco<input value={formConta.banco} onChange={(e) => setFormConta({ ...formConta, banco: e.target.value })} placeholder="Ex.: Nubank" /></label>
              <label>Apelido<input value={formConta.apelido} onChange={(e) => setFormConta({ ...formConta, apelido: e.target.value })} placeholder="Ex.: Nubank Lucas" /></label>
            </div>
            <div className="duas">
              <label>Titular<select value={formConta.titular} onChange={(e) => setFormConta({ ...formConta, titular: e.target.value })}><option>Lucas</option><option>Thayla</option><option>Conjunta</option></select></label>
              <label>Tipo<select value={formConta.tipo} onChange={(e) => setFormConta({ ...formConta, tipo: e.target.value })}>
                <option value="corrente">Conta corrente</option><option value="poupanca">Poupança</option><option value="caixinha">Caixinha</option>
                <option value="investimento">Investimento</option><option value="carteira">Carteira (dinheiro)</option></select></label>
            </div>
            <div className="duas">
              <label>Saldo (R$)<input inputMode="decimal" value={formConta.saldo} onChange={(e) => setFormConta({ ...formConta, saldo: e.target.value })} placeholder="0,00" /></label>
              <label>Saldo no fim do dia<input type="date" value={formConta.data_saldo} onChange={(e) => setFormConta({ ...formConta, data_saldo: e.target.value })} /></label>
            </div>
            <label>Final da conta (opcional, 4 números)<input inputMode="numeric" maxLength={4} value={formConta.final4} onChange={(e) => setFormConta({ ...formConta, final4: e.target.value.replace(/\D/g, '') })} /></label>
            {erro && <p className="erro">{erro}</p>}
            <div className="linha"><button className="pri">Salvar</button><button type="button" className="sec" onClick={() => { setFormConta(null); setErro('') }}>Cancelar</button></div>
          </form>
        )}
        <ul className="itens">
          {base.contas.map((c) => (
            <li key={c.id} className="coluna">
              <div className="linha-item">
                <div className="item-txt"><strong>{c.apelido}</strong><span className="mut sm">{c.banco} · {c.titular}{c.final4 ? ` · final ${c.final4}` : ''}</span></div>
                <span className={`valor ${saldoAtual(c) < 0 ? 'vermelho' : ''}`}>{brl(saldoAtual(c))}</span>
              </div>
              {ajuste?.id === c.id ? (
                <div className="linha">
                  <input className="lim" inputMode="decimal" autoFocus aria-label="Saldo real hoje" placeholder="Saldo real hoje" value={ajuste.valor} onChange={(e) => setAjuste({ ...ajuste, valor: e.target.value })} />
                  <button className="pri" onClick={ajustarSaldo}>Ajustar</button><button className="sec" onClick={() => setAjuste(null)}>Cancelar</button>
                </div>
              ) : (
                <div className="linha acoes-item">
                  <button className="link" onClick={() => setAjuste({ id: c.id, valor: '' })}>Ajustar saldo</button>
                  <button className="link" onClick={() => setFormConta({ id: c.id, banco: c.banco, apelido: c.apelido, titular: c.titular, tipo: c.tipo, final4: c.final4 ?? '', saldo: String(c.saldo_inicial).replace('.', ','), data_saldo: c.data_saldo })}>Editar</button>
                  {confirmaExcluir === c.id
                    ? <button className="link perigo-txt" onClick={() => excluirConta(c.id)}>Confirmar exclusão</button>
                    : <button className="link" onClick={() => setConfirmaExcluir(c.id)}>Excluir</button>}
                </div>
              )}
            </li>
          ))}
          {!base.contas.length && !formConta && <li className="mut">Nenhuma conta cadastrada. Inclua a carteira para gastos em dinheiro.</li>}
        </ul>
      </div>}


      {sub === 'renda' && <HoleritesRecebidos receitas={receitas} base={base} onMudou={carregar} />}
      {sub === 'renda' && <div className="cartao">
        <div className="cab"><h2>Receitas previstas</h2>
          {!formReceita && <button className="sec" onClick={() => setFormReceita({ ...vazioReceita })}>+ Receita</button>}
        </div>
        <p className="mut sm">Renda do mês: <strong>{brl(rendaRegular)}</strong> (soma dos salários). É a base das metas do orçamento; 13º, PLR e eventuais ficam fora.</p>
        {formReceita && (
          <form className="form bloco" onSubmit={salvarReceita}>
            <div className="segmento duas-op" role="radiogroup" aria-label="Tipo de receita">
              <button type="button" role="radio" aria-checked={formReceita.tipo === 'regular'} className={formReceita.tipo === 'regular' ? 'on' : ''} onClick={() => setFormReceita({ ...formReceita, tipo: 'regular' })}>Recorrente</button>
              <button type="button" role="radio" aria-checked={formReceita.tipo === 'pontual'} className={formReceita.tipo === 'pontual' ? 'on' : ''} onClick={() => setFormReceita({ ...formReceita, tipo: 'pontual' })}>Pontual (13º, PLR…)</button>
            </div>
            <div className="duas">
              <label>Descrição<input value={formReceita.descricao} onChange={(e) => setFormReceita({ ...formReceita, descricao: e.target.value })} placeholder={formReceita.tipo === 'regular' ? 'Salário' : 'Ex.: PLR'} /></label>
              <label>Pessoa<select value={formReceita.pessoa} onChange={(e) => setFormReceita({ ...formReceita, pessoa: e.target.value })}><option>Lucas</option><option>Thayla</option><option>Conjunta</option></select></label>
            </div>
            {formReceita.tipo === 'regular' && !formReceita.id ? (
              <>
                <label>Quantas vezes por mês
                  <select value={formReceita.pagamentos.length} onChange={(e) => {
                    const n = Number(e.target.value)
                    setFormReceita({ ...formReceita, pagamentos: DIAS_PADRAO[n].map((d, i) => ({ dia: d, valor: formReceita.pagamentos[i]?.valor ?? '' })) })
                  }}>
                    {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n === 1 ? '1 vez' : `${n} vezes`}</option>)}
                  </select>
                </label>
                {formReceita.pagamentos.map((p, i) => (
                  <div className="duas" key={i}>
                    <label>{formReceita.pagamentos.length > 1 ? `${i + 1}º pagamento: dia` : 'Dia'}
                      <select value={p.dia} onChange={(e) => setFormReceita({ ...formReceita, pagamentos: formReceita.pagamentos.map((x, j) => j === i ? { ...x, dia: e.target.value } : x) })}>
                        <option value="31">Último dia</option>{Array.from({ length: 28 }, (_, k) => k + 1).map((d) => <option key={d} value={d}>Dia {d}</option>)}
                      </select>
                    </label>
                    <label>Valor líquido (R$)<input inputMode="decimal" value={p.valor} onChange={(e) => setFormReceita({ ...formReceita, pagamentos: formReceita.pagamentos.map((x, j) => j === i ? { ...x, valor: e.target.value } : x) })} placeholder="Estimado" /></label>
                  </div>
                ))}
                <p className="mut sm">Cada pagamento vira uma receita com o seu holerite. O primeiro holerite de cada uma define o valor-base.</p>
              </>
            ) : (
            <div className="duas">
              <label>Valor líquido (R$)<input inputMode="decimal" value={formReceita.valor} onChange={(e) => setFormReceita({ ...formReceita, valor: e.target.value })} /></label>
              {formReceita.tipo === 'regular'
                ? <label>Dia<select value={formReceita.dia} onChange={(e) => setFormReceita({ ...formReceita, dia: e.target.value })}><option value="15">Dia 15</option><option value="31">Último dia</option>{Array.from({ length: 28 }, (_, i) => i + 1).filter((d) => d !== 15).map((d) => <option key={d} value={d}>Dia {d}</option>)}</select></label>
                : <label>Data estimada<input type="date" value={formReceita.data} onChange={(e) => setFormReceita({ ...formReceita, data: e.target.value })} /></label>}
            </div>
            )}
            <label>Cai na conta<select value={formReceita.conta_id} onChange={(e) => setFormReceita({ ...formReceita, conta_id: e.target.value })}><option value="">Escolha</option>{base.contas.map((c) => <option key={c.id} value={c.id}>{c.apelido}</option>)}</select></label>
            {formReceita.tipo === 'pontual' && (
              <label>Onde o dinheiro foi colocado<input value={formReceita.destino_deposito} onChange={(e) => setFormReceita({ ...formReceita, destino_deposito: e.target.value })} placeholder="Ex.: Caixinha reserva" /></label>
            )}
            {erro && <p className="erro">{erro}</p>}
            <div className="linha"><button className="pri">Salvar</button><button type="button" className="sec" onClick={() => { setFormReceita(null); setErro('') }}>Cancelar</button></div>
          </form>
        )}
        <ul className="itens">
          {/* Salário: um cartão por pessoa, somando os pagamentos do mês (adiantamento + saldo). */}
          {[...new Set(receitas.filter((r) => r.tipo === 'regular').map((r) => r.pessoa))].map((pessoa) => {
            const pags = receitas.filter((r) => r.tipo === 'regular' && r.pessoa === pessoa).sort((a, b) => (a.dia ?? 31) - (b.dia ?? 31))
            const varios = pags.length > 1
            const chave = `sal-${pessoa}`
            return (
              <li key={chave} className="coluna salario">
                <div className="linha-item">
                  <div className="item-txt"><strong>Salário · {pessoa}</strong>
                    <span className="mut sm">{varios ? `${pags.length} pagamentos por mês` : nomePagamento(pags[0].dia, false, true)}{pags[0].conta_id ? ` · ${base.contas.find((c) => c.id === pags[0].conta_id)?.apelido ?? ''}` : ''}</span></div>
                  <span className="valor pos">{brl(pags.reduce((s2, r) => s2 + Number(r.valor), 0))}<small className="mut"> /mês</small></span>
                </div>
                {pags.map((r, i) => {
                  const recebida = recebidaNoMes(r)
                  return (
                    <div key={r.id} className="pagamento">
                      <div className="linha-item">
                        <span className="sm">{nomePagamento(r.dia, varios, i === 0)}</span>
                        <span className="sm">{brl(r.valor)}</span>
                      </div>
                      <div className="linha acoes-item">
                        {recebida ? <span className="ok sm">Recebido este mês</span> : <button className="link" onClick={() => setRecebendo(r.id)}><strong>Recebi</strong></button>}
                        {recebida && <button className="link" onClick={() => setRecebendo(r.id)}>Anexar holerite</button>}
                        <button className="link" onClick={() => setFormReceita({ id: r.id, descricao: r.descricao, pessoa: r.pessoa, tipo: r.tipo, valor: String(r.valor).replace('.', ','), dia: String(r.dia ?? 15), data: r.data ?? hoje(), conta_id: r.conta_id ?? '', destino_deposito: r.destino_deposito ?? '', pagamentos: [] })}>Editar</button>
                        {confirmaExcluir === r.id
                          ? <button className="link perigo-txt" onClick={() => excluirReceita(r.id)}>Confirmar exclusão</button>
                          : <button className="link" onClick={() => setConfirmaExcluir(r.id)}>Excluir</button>}
                      </div>
                      {recebendo === r.id && <ReceberForm r={r} base={base} onFim={() => { setRecebendo(null); carregar() }} onCancelar={() => setRecebendo(null)} />}
                    </div>
                  )
                })}
                <button className="link" onClick={() => setVerHolerites(verHolerites === chave ? null : chave)}>{verHolerites === chave ? 'Esconder holerites' : 'Holerites por mês'}</button>
                {verHolerites === chave && <HistoricoSalario pagamentos={pags} />}
              </li>
            )
          })}
          {receitas.filter((r) => r.tipo !== 'regular').map((r) => {
            const recebida = recebidaPontual(r)
            return (
              <li key={r.id} className="coluna">
                <div className="linha-item">
                  <div className="item-txt">
                    <strong>{r.descricao} · {r.pessoa}</strong>
                    <span className="mut sm">
                      {`Previsto ${fmtData(r.data!)}`}
                      {r.conta_id ? ` · ${base.contas.find((c) => c.id === r.conta_id)?.apelido ?? ''}` : ''}
                      {r.destino_deposito ? ` · vai para ${r.destino_deposito}` : ''}
                    </span>
                  </div>
                  <span className="valor pos">{brl(r.valor)}</span>
                </div>
                {recebendo === r.id && <ReceberForm r={r} base={base} onFim={() => { setRecebendo(null); carregar() }} />}
                <div className="linha acoes-item">
                  {recebida ? <span className="ok sm">Recebida</span> : <button className="link" onClick={() => setRecebendo(r.id)}><strong>Recebi</strong></button>}
                  <button className="link" onClick={() => setFormReceita({ id: r.id, descricao: r.descricao, pessoa: r.pessoa, tipo: r.tipo, valor: String(r.valor).replace('.', ','), dia: String(r.dia ?? 15), data: r.data ?? hoje(), conta_id: r.conta_id ?? '', destino_deposito: r.destino_deposito ?? '', pagamentos: [] })}>Editar</button>
                  {confirmaExcluir === r.id
                    ? <button className="link perigo-txt" onClick={() => excluirReceita(r.id)}>Confirmar exclusão</button>
                    : <button className="link" onClick={() => setConfirmaExcluir(r.id)}>Excluir</button>}
                </div>
              </li>
            )
          })}
          {!receitas.length && !formReceita && <li className="mut">Nenhuma receita cadastrada.</li>}
        </ul>
      </div>}

    </section>
  )
}
