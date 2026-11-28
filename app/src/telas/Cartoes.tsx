import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase, brl } from '../lib/supabase'
import type { Base, Cartao } from '../lib/dados'
import { enviarAnexo, fmtData, hoje, linkAnexo, numero } from '../lib/dados'
import type { FaturaReg, Mov, ReceitaPrev } from '../lib/financas'
import { CONTAS_DISPONIVEIS, diaFechamento, faturaDaCompetencia, faturaDe, receitasAte, saldoConta } from '../lib/financas'

const vazio = {
  id: '', titular: 'Lucas', banco: '', apelido: '', final4: '', dia_vencimento: '10', dia_fechamento: '',
  limite: '', juros_rotativo_am: '', juros_parcelamento_am: '', multa_atraso_pct: '', juros_mora_am: '', iof_obs: '', anuidade_valor: '', anuidade_mes: '',
}
type Form = typeof vazio

export default function Cartoes({ base, recarregarBase }: { base: Base; recarregarBase: () => void }) {
  const [movs, setMovs] = useState<Mov[]>([])
  const [faturas, setFaturas] = useState<FaturaReg[]>([])
  const [receitas, setReceitas] = useState<ReceitaPrev[]>([])
  const [vencAbertos, setVencAbertos] = useState<{ valor: number | null; vencimento: string; forma: string | null }[]>([])
  const [form, setForm] = useState<Form | null>(null)
  const [maisCampos, setMaisCampos] = useState(false)
  const [aberta, setAberta] = useState<{ cartao: Cartao; competencia: string } | null>(null)
  const [pagar, setPagar] = useState<{ conta_id: string; valor: string; data: string; arquivo: File | null } | null>(null)
  const [erro, setErro] = useState('')
  const [confirma, setConfirma] = useState<string | null>(null)

  const carregar = useCallback(async () => {
    const d = new Date(); d.setMonth(d.getMonth() - 5)
    const desde = base.contas.reduce((m, c) => (c.data_saldo < m ? c.data_saldo : m), d.toISOString().slice(0, 10))
    const [l, f, r, v] = await Promise.all([
      supabase.from('lancamentos').select('id,tipo,valor,data,descricao,categoria_id,conta_id,conta_destino_id,cartao_id,receita_prevista_id,parcela_num,parcela_total').is('excluido_em', null).gte('data', desde),
      supabase.from('faturas').select('id,cartao_id,competencia,status,pago_em,comprovante_path').is('excluido_em', null),
      supabase.from('receitas_previstas').select('*').is('excluido_em', null),
      supabase.from('vencimentos').select('valor,vencimento,contas_fixas(forma)').is('excluido_em', null).eq('status', 'aberta'),
    ])
    setVencAbertos(((v.data ?? []) as unknown as { valor: number | null; vencimento: string; contas_fixas: { forma: string | null } | null }[])
      .map((x) => ({ valor: x.valor, vencimento: x.vencimento, forma: x.contas_fixas?.forma ?? null })))
    setMovs((l.data ?? []) as Mov[]); setFaturas((f.data ?? []) as FaturaReg[]); setReceitas((r.data ?? []) as ReceitaPrev[])
  }, [base.contas])
  useEffect(() => { carregar() }, [carregar])

  const hj = hoje()

  // Agrupa as compras de cada cartão por fatura (competência = mês do vencimento).
  const porFatura = useMemo(() => {
    const mapa: Record<string, Record<string, Mov[]>> = {}
    for (const m of movs) {
      if (m.tipo !== 'despesa' || !m.cartao_id) continue
      const c = base.cartoes.find((x) => x.id === m.cartao_id)
      if (!c) continue
      const comp = faturaDe(c, m.data).competencia
      ;((mapa[c.id] ??= {})[comp] ??= []).push(m)
    }
    return mapa
  }, [movs, base.cartoes])

  const reg = (cartaoId: string, comp: string) => faturas.find((f) => f.cartao_id === cartaoId && f.competencia === comp)
  const total = (cartaoId: string, comp: string) => (porFatura[cartaoId]?.[comp] ?? []).reduce((s, m) => s + Number(m.valor), 0)

  function situacao(c: Cartao, comp: string) {
    const r = reg(c.id, comp)
    const { fechamento, vencimento } = faturaDaCompetencia(c, comp)
    if (r?.status === 'paga') return { rotulo: `Paga em ${fmtData(r.pago_em ?? '')}`, classe: 'ok' }
    if (hj > vencimento) return { rotulo: 'Vencida sem comprovante', classe: 'vermelho' }
    if (hj >= fechamento) return { rotulo: 'Fechada', classe: 'amarelo' }
    return { rotulo: 'Aberta', classe: 'mut' }
  }

  // Faturas a exibir: anterior, atual e próximas que já têm compras (parcelas).
  function competencias(c: Cartao) {
    const atual = faturaDe(c, hj).competencia
    const [y, m] = atual.split('-').map(Number)
    const lista = new Set<string>()
    for (let i = -1; i <= 1; i++) { const d = new Date(y, m - 1 + i, 1); lista.add(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`) }
    for (const k of Object.keys(porFatura[c.id] ?? {})) if (k > atual) lista.add(k)
    for (const f of faturas) if (f.cartao_id === c.id && f.status !== 'paga' && f.competencia < atual) lista.add(f.competencia)
    return [...lista].sort()
  }

  // Previsão no dia do vencimento: saldo disponível + receitas previstas até lá − outras faturas não pagas que vencem antes − esta fatura.
  function previsao(c: Cartao, comp: string) {
    const { vencimento } = faturaDaCompetencia(c, comp)
    const saldo = base.contas.filter((x) => CONTAS_DISPONIVEIS.includes(x.tipo)).reduce((s, x) => s + saldoConta(x, movs), 0)
    const rec = receitasAte(receitas, movs, hj, vencimento)
    let outras = 0
    for (const k of base.cartoes) {
      for (const cp of Object.keys(porFatura[k.id] ?? {})) {
        if (k.id === c.id && cp === comp) continue
        const f = faturaDaCompetencia(k, cp)
        if (f.vencimento >= hj && f.vencimento <= vencimento && reg(k.id, cp)?.status !== 'paga') outras += total(k.id, cp)
      }
    }
    const esta = total(c.id, comp)
    // Contas fixas e avulsas em aberto que vencem até a fatura (as pagas no cartão já entram na fatura).
    const fixas = vencAbertos.filter((x) => x.forma !== 'cartao' && x.vencimento >= hj && x.vencimento <= vencimento).reduce((s, x) => s + Number(x.valor ?? 0), 0)
    return { saldo, receitas: rec.total, outras, fixas, esta, resultado: saldo + rec.total - outras - fixas - esta, vencimento }
  }

  function usado(c: Cartao) {
    return Object.entries(porFatura[c.id] ?? {}).filter(([cp]) => reg(c.id, cp)?.status !== 'paga').reduce((s, [, l]) => s + l.reduce((a, m) => a + Number(m.valor), 0), 0)
  }

  async function salvar(e: React.FormEvent) {
    e.preventDefault(); setErro('')
    if (!form) return
    if (!form.banco.trim() || !form.apelido.trim()) { setErro('Informe banco e apelido.'); return }
    const venc = parseInt(form.dia_vencimento)
    if (!(venc >= 1 && venc <= 31)) { setErro('Dia de vencimento entre 1 e 31.'); return }
    const fech = form.dia_fechamento ? parseInt(form.dia_fechamento) : null
    if (fech != null && !(fech >= 1 && fech <= 31)) { setErro('Dia de fechamento entre 1 e 31.'); return }
    if (form.final4 && !/^\d{4}$/.test(form.final4)) { setErro('Final do cartão: 4 números.'); return }
    const n = (v: string) => (v.trim() ? numero(v) : null)
    const dados = {
      titular: form.titular, banco: form.banco.trim(), apelido: form.apelido.trim(), final4: form.final4 || null,
      dia_vencimento: venc, dia_fechamento: fech, limite: n(form.limite),
      juros_rotativo_am: n(form.juros_rotativo_am), juros_parcelamento_am: n(form.juros_parcelamento_am),
      multa_atraso_pct: n(form.multa_atraso_pct), juros_mora_am: n(form.juros_mora_am), iof_obs: form.iof_obs.trim() || null,
      anuidade_valor: n(form.anuidade_valor), anuidade_mes: form.anuidade_mes ? parseInt(form.anuidade_mes) : null,
    }
    const { error } = form.id ? await supabase.from('cartoes').update(dados).eq('id', form.id) : await supabase.from('cartoes').insert(dados)
    if (error) { setErro('Não foi possível salvar.'); return }
    setForm(null); recarregarBase()
  }

  function editar(c: Cartao & Record<string, unknown>) {
    const s = (v: unknown) => (v == null ? '' : String(v).replace('.', ','))
    setForm({
      id: c.id, titular: c.titular, banco: c.banco, apelido: c.apelido, final4: c.final4 ?? '', dia_vencimento: String(c.dia_vencimento),
      dia_fechamento: s(c.dia_fechamento), limite: s(c.limite), juros_rotativo_am: s(c.juros_rotativo_am), juros_parcelamento_am: s(c.juros_parcelamento_am),
      multa_atraso_pct: s(c.multa_atraso_pct), juros_mora_am: s(c.juros_mora_am), iof_obs: s(c.iof_obs), anuidade_valor: s(c.anuidade_valor), anuidade_mes: s(c.anuidade_mes),
    })
    setMaisCampos(true)
  }

  async function excluir(id: string) {
    await supabase.from('cartoes').update({ excluido_em: new Date().toISOString() }).eq('id', id)
    setConfirma(null); recarregarBase()
  }

  // Pagar fatura: só conclui com comprovante. Vira transferência saindo da conta (não é gasto: as compras já foram contadas).
  async function confirmarPagamento() {
    if (!aberta || !pagar) return
    setErro('')
    const v = numero(pagar.valor)
    if (!v) { setErro('Informe o valor pago.'); return }
    if (!pagar.conta_id) { setErro('Escolha a conta de onde saiu o dinheiro.'); return }
    if (!pagar.arquivo) { setErro('Anexe o comprovante: sem ele a fatura não é marcada como paga.'); return }
    try {
      const caminho = await enviarAnexo(pagar.arquivo)
      const { cartao, competencia } = aberta
      const f = faturaDaCompetencia(cartao, competencia)
      const { error: e1 } = await supabase.from('faturas').upsert({
        cartao_id: cartao.id, competencia, fechamento: f.fechamento, vencimento: f.vencimento,
        status: 'paga', pago_em: pagar.data, comprovante_path: caminho, excluido_em: null,
      }, { onConflict: 'cartao_id,competencia' })
      if (e1) throw e1
      const { error: e2 } = await supabase.from('lancamentos').insert({
        tipo: 'transferencia', descricao: `Pagamento fatura ${cartao.apelido} (venc. ${fmtData(f.vencimento)})`,
        valor: v, data: pagar.data, conta_id: pagar.conta_id, cartao_id: cartao.id, origem: 'boleto', anexo_path: caminho,
      })
      if (e2) throw e2
      setPagar(null); carregar()
    } catch { setErro('Não foi possível registrar o pagamento.') }
  }

  async function verComprovante(caminho: string) {
    const url = await linkAnexo(caminho)
    if (url) window.open(url, '_blank', 'noopener')
  }

  // ---------- detalhe da fatura
  if (aberta) {
    const { cartao, competencia } = aberta
    const f = faturaDaCompetencia(cartao, competencia)
    const itens = [...(porFatura[cartao.id]?.[competencia] ?? [])].sort((a, b) => b.data.localeCompare(a.data))
    const tot = total(cartao.id, competencia)
    const sit = situacao(cartao, competencia)
    const r = reg(cartao.id, competencia)
    const pv = previsao(cartao, competencia)
    const juros = Number((cartao as unknown as Record<string, unknown>).juros_rotativo_am ?? 0)
    return (
      <section className="pilha">
        <button className="link volta" onClick={() => { setAberta(null); setPagar(null); setErro('') }}>← Voltar</button>
        <div className="cartao">
          <h2>{cartao.apelido} · vence {fmtData(f.vencimento)}</h2>
          <p className="mut sm">Fecha {fmtData(f.fechamento)}{diaFechamento(cartao).estimado ? ' (estimado: informe o dia de fechamento no cadastro)' : ''} · <span className={sit.classe}>{sit.rotulo}</span></p>
          <div className="totais"><div><span className="mut sm">Total da fatura</span><strong>{brl(tot)}</strong></div>
            {r?.status !== 'paga' && f.vencimento >= hj && (
              <div><span className="mut sm">Previsão no vencimento</span><strong className={pv.resultado < 0 ? 'vermelho' : 'verde'}>{pv.resultado < 0 ? `Faltam ${brl(-pv.resultado)}` : `Sobram ${brl(pv.resultado)}`}</strong></div>
            )}
          </div>
          {r?.status !== 'paga' && f.vencimento >= hj && (
            <p className="mut sm">Saldo disponível {brl(pv.saldo)} + receitas até {fmtData(pv.vencimento)} {brl(pv.receitas)} − outras faturas que vencem antes {brl(pv.outras)} − contas em aberto até lá {brl(pv.fixas)} − esta fatura {brl(pv.esta)}.</p>
          )}
          {juros > 0 && r?.status !== 'paga' && tot > 0 && (
            <p className="sm">Se a fatura inteira ficar para o mês seguinte no rotativo, os juros seriam cerca de <strong>{brl((tot * juros) / 100)}</strong> ({String(juros).replace('.', ',')}% a.m., sem IOF). Valor aproximado.</p>
          )}
          {r?.status === 'paga' && r.comprovante_path && <button className="sec" onClick={() => verComprovante(r.comprovante_path!)}>Ver comprovante</button>}
          {r?.status !== 'paga' && !pagar && <button className="pri" onClick={() => setPagar({ conta_id: base.contas[0]?.id ?? '', valor: String(tot.toFixed(2)).replace('.', ','), data: hj, arquivo: null })}>Registrar pagamento</button>}
          {pagar && (
            <div className="form bloco">
              <div className="duas">
                <label>Valor pago (R$)<input inputMode="decimal" value={pagar.valor} onChange={(e) => setPagar({ ...pagar, valor: e.target.value })} /></label>
                <label>Data<input type="date" value={pagar.data} onChange={(e) => setPagar({ ...pagar, data: e.target.value })} /></label>
              </div>
              <label>Saiu da conta<select value={pagar.conta_id} onChange={(e) => setPagar({ ...pagar, conta_id: e.target.value })}><option value="">Escolha</option>{base.contas.map((c) => <option key={c.id} value={c.id}>{c.apelido}</option>)}</select></label>
              <label>Comprovante (obrigatório)<input type="file" accept="image/*,application/pdf" onChange={(e) => setPagar({ ...pagar, arquivo: e.target.files?.[0] ?? null })} /></label>
              {erro && <p className="erro">{erro}</p>}
              <div className="linha"><button className="pri" onClick={confirmarPagamento}>Confirmar pagamento</button><button className="sec" onClick={() => { setPagar(null); setErro('') }}>Cancelar</button></div>
              <p className="mut sm">O pagamento não conta como gasto: as compras da fatura já foram contadas uma a uma.</p>
            </div>
          )}
        </div>
        <div className="cartao">
          <h2>Compras nesta fatura</h2>
          <ul className="itens">
            {itens.map((m) => (
              <li key={m.id}>
                <div className="item-txt"><strong>{m.descricao}</strong><span className="mut sm">{fmtData(m.data)} · {base.categorias.find((c) => c.id === m.categoria_id)?.nome ?? '—'}</span></div>
                <span className="valor">{brl(m.valor)}</span>
              </li>
            ))}
            {!itens.length && <li className="mut">Nenhuma compra lançada nesta fatura.</li>}
          </ul>
        </div>
      </section>
    )
  }

  // ---------- lista de cartões
  return (
    <div className="cartao">
      <div className="cab"><h2>Cartões de crédito</h2>
        {!form && <button className="sec" onClick={() => { setForm({ ...vazio }); setMaisCampos(false) }}>+ Cartão</button>}
      </div>
      {form && (
        <form className="form bloco" onSubmit={salvar}>
          <div className="duas">
            <label>Banco<input value={form.banco} onChange={(e) => setForm({ ...form, banco: e.target.value })} placeholder="Ex.: Nubank" /></label>
            <label>Apelido<input value={form.apelido} onChange={(e) => setForm({ ...form, apelido: e.target.value })} placeholder="Ex.: Nubank Lucas" /></label>
          </div>
          <div className="duas">
            <label>Titular<select value={form.titular} onChange={(e) => setForm({ ...form, titular: e.target.value })}><option>Lucas</option><option>Thayla</option></select></label>
            <label>Vencimento (dia)<input inputMode="numeric" value={form.dia_vencimento} onChange={(e) => setForm({ ...form, dia_vencimento: e.target.value.replace(/\D/g, '') })} /></label>
          </div>
          <button type="button" className="link" onClick={() => setMaisCampos(!maisCampos)}>{maisCampos ? 'Menos campos' : 'Mais campos (fechamento, limite, juros, anuidade)'}</button>
          {maisCampos && (
            <>
              <div className="duas">
                <label>Fechamento (dia)<input inputMode="numeric" value={form.dia_fechamento} onChange={(e) => setForm({ ...form, dia_fechamento: e.target.value.replace(/\D/g, '') })} placeholder="Define a fatura de cada compra" /></label>
                <label>Final (4 números)<input inputMode="numeric" maxLength={4} value={form.final4} onChange={(e) => setForm({ ...form, final4: e.target.value.replace(/\D/g, '') })} /></label>
              </div>
              <label>Limite (R$)<input inputMode="decimal" value={form.limite} onChange={(e) => setForm({ ...form, limite: e.target.value })} /></label>
              <div className="duas">
                <label>Juros rotativo (% a.m.)<input inputMode="decimal" value={form.juros_rotativo_am} onChange={(e) => setForm({ ...form, juros_rotativo_am: e.target.value })} /></label>
                <label>Juros parcelar fatura (% a.m.)<input inputMode="decimal" value={form.juros_parcelamento_am} onChange={(e) => setForm({ ...form, juros_parcelamento_am: e.target.value })} /></label>
              </div>
              <div className="duas">
                <label>Multa por atraso (%)<input inputMode="decimal" value={form.multa_atraso_pct} onChange={(e) => setForm({ ...form, multa_atraso_pct: e.target.value })} placeholder="Confira no contrato" /></label>
                <label>Juros de mora (% a.m.)<input inputMode="decimal" value={form.juros_mora_am} onChange={(e) => setForm({ ...form, juros_mora_am: e.target.value })} /></label>
              </div>
              <label>IOF (anotação)<input value={form.iof_obs} onChange={(e) => setForm({ ...form, iof_obs: e.target.value })} placeholder="As alíquotas mudam por decreto" /></label>
              <div className="duas">
                <label>Anuidade (R$)<input inputMode="decimal" value={form.anuidade_valor} onChange={(e) => setForm({ ...form, anuidade_valor: e.target.value })} /></label>
                <label>Mês da anuidade<select value={form.anuidade_mes} onChange={(e) => setForm({ ...form, anuidade_mes: e.target.value })}><option value="">—</option>{['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'].map((n, i) => <option key={n} value={i + 1}>{n}</option>)}</select></label>
              </div>
            </>
          )}
          {erro && <p className="erro">{erro}</p>}
          <div className="linha"><button className="pri">Salvar</button><button type="button" className="sec" onClick={() => { setForm(null); setErro('') }}>Cancelar</button></div>
        </form>
      )}
      <ul className="itens">
        {base.cartoes.map((c) => {
          const lim = Number((c as unknown as Record<string, unknown>).limite ?? 0)
          const u = usado(c)
          return (
            <li key={c.id} className="coluna">
              <div className="linha-item">
                <div className="item-txt"><strong>💳 {c.apelido}</strong><span className="mut sm">{c.banco} · {c.titular} · vence dia {c.dia_vencimento}{c.final4 ? ` · final ${c.final4}` : ''}</span></div>
                {lim > 0 && <span className="mut sm">{brl(u)} de {brl(lim)}</span>}
              </div>
              {lim > 0 && <div className="barra fina"><span className={`real ${u / lim > 0.9 ? 'vermelho' : u / lim > 0.7 ? 'amarelo' : ''}`} style={{ width: `${Math.min(100, (u / lim) * 100)}%` }} /></div>}
              <ul className="faturas">
                {competencias(c).map((cp) => {
                  const f = faturaDaCompetencia(c, cp)
                  const s = situacao(c, cp)
                  return (
                    <li key={cp} onClick={() => { setAberta({ cartao: c, competencia: cp }); setErro('') }} className="clicavel">
                      <span>Vence {fmtData(f.vencimento)} · <span className={s.classe}>{s.rotulo}</span></span>
                      <strong>{brl(total(c.id, cp))}</strong>
                    </li>
                  )
                })}
              </ul>
              <div className="linha acoes-item">
                <button className="link" onClick={() => editar(c as Cartao & Record<string, unknown>)}>Editar</button>
                {confirma === c.id ? <button className="link perigo-txt" onClick={() => excluir(c.id)}>Confirmar exclusão</button> : <button className="link" onClick={() => setConfirma(c.id)}>Excluir</button>}
              </div>
            </li>
          )
        })}
        {!base.cartoes.length && !form && <li className="mut">Nenhum cartão cadastrado.</li>}
      </ul>
    </div>
  )
}
