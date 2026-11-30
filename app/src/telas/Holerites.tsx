import { useCallback, useEffect, useState } from 'react'
import { supabase, brl } from '../lib/supabase'
import type { Base } from '../lib/dados'
import { enviarAnexo, hoje, linkAnexo, numero } from '../lib/dados'

export type ReceitaH = { id: string; descricao: string; pessoa: string; tipo: 'regular' | 'pontual'; valor: number; conta_id: string | null; dia?: number | null; base_definida_em?: string | null }
type Item = { descricao: string; tipo: 'acrescimo' | 'desconto'; valor: number }
// Linha do holerite lida do PDF: provento ou desconto, e se é padrão CLT (salário, INSS, IR, adiantamento, VT, FGTS).
export type LinhaHolerite = { codigo: string | null; descricao: string; referencia: string | null; tipo: 'provento' | 'desconto'; valor: number; padrao: boolean }
// O que fugiu do padrão vira item variável da conferência (hora extra, coparticipação, faltas...).
export const variaveisDoHolerite = (linhas: LinhaHolerite[] | null | undefined): Item[] =>
  (linhas ?? []).filter((l) => !l.padrao).map((l) => ({ descricao: l.descricao, tipo: l.tipo === 'provento' ? 'acrescimo' : 'desconto', valor: Number(l.valor) }))
type Holerite = { id: string; competencia: string; valor_liquido: number; base_na_epoca: number | null; define_base: boolean; itens: Item[]; arquivo_path: string | null }

const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']
const fmtComp = (c: string) => `${MESES[Number(c.slice(5, 7)) - 1]}/${c.slice(2, 4)}`

// "Recebi": registra a entrada com o valor real e, se houver, o holerite do mês.
// Regra: o primeiro holerite de uma receita mensal define o salário-base; os seguintes servem para conferir acréscimos e descontos variáveis.
export type SugestaoHolerite = { valor_liquido?: number | null; competencia?: string | null; data_pagamento?: string | null; itens?: Item[]; detalhe?: LinhaHolerite[] }

export function ReceberForm({ r, base, onFim, onCancelar, arquivoInicial, sugestao, arquivoPath, onConfirmado }: {
  r: ReceitaH; base: Base; onFim: () => void; onCancelar?: () => void; arquivoInicial?: File | null; sugestao?: SugestaoHolerite | null
  // Holerite que chegou por e-mail: o PDF já está guardado; ao confirmar, marca o recebido como conferido.
  arquivoPath?: string | null; onConfirmado?: () => Promise<unknown>
}) {
  const primeiro = r.tipo === 'regular' && !r.base_definida_em
  const [valor, setValor] = useState(String(sugestao?.valor_liquido ?? r.valor).replace('.', ','))
  const [data, setData] = useState(sugestao?.data_pagamento && sugestao.data_pagamento <= hoje() ? sugestao.data_pagamento : hoje())
  const [competencia, setCompetencia] = useState(sugestao?.competencia && /^\d{4}-\d{2}$/.test(sugestao.competencia) ? sugestao.competencia : hoje().slice(0, 7))
  const [contaId, setContaId] = useState(r.conta_id ?? base.contas[0]?.id ?? '')
  const [arquivo, setArquivo] = useState<File | null>(arquivoInicial ?? null)
  const [itens, setItens] = useState<{ descricao: string; tipo: 'acrescimo' | 'desconto'; valor: string }[]>(
    (sugestao?.itens ?? []).filter((i) => i.descricao && i.valor).map((i) => ({ descricao: i.descricao, tipo: i.tipo === 'desconto' ? 'desconto' : 'acrescimo', valor: String(i.valor).replace('.', ',') })))
  const [erro, setErro] = useState('')
  const [ocupado, setOcupado] = useState(false)

  const v = numero(valor) ?? 0
  const diferenca = Math.round((v - Number(r.valor)) * 100) / 100
  const somaItens = itens.reduce((s, i) => s + (numero(i.valor) ?? 0) * (i.tipo === 'acrescimo' ? 1 : -1), 0)
  const naoExplicado = Math.round((diferenca - somaItens) * 100) / 100
  const detalhe = sugestao?.detalhe ?? []
  const [verLinhas, setVerLinhas] = useState(false)
  // Primeiro holerite com hora extra, coparticipação etc.: a base fica sem esses itens (valor aproximado, sem recalcular INSS/IR).
  const baseSemVariaveis = Math.round((v - somaItens) * 100) / 100

  async function salvar() {
    setErro('')
    if (!v) { setErro('Informe o valor que caiu na conta.'); return }
    setOcupado(true)
    try {
      const caminho = arquivo ? await enviarAnexo(arquivo) : arquivoPath ?? null
      const catNome = /13/.test(r.descricao) ? '13º salário' : /plr/i.test(r.descricao) ? 'PLR' : r.tipo === 'regular' ? 'Salário' : 'Outras receitas'
      const cat = base.categorias.find((c) => c.nome === catNome && c.tipo === 'receita')
      // Se esta receita já foi marcada como recebida no mesmo mês, só completa esse lançamento (sem duplicar a entrada).
      const mesData = data.slice(0, 7)
      const fimMes = new Date(Number(mesData.slice(0, 4)), Number(mesData.slice(5, 7)), 0).getDate()
      const { data: jaExiste } = await supabase.from('lancamentos').select('id,anexo_path').is('excluido_em', null)
        .eq('receita_prevista_id', r.id).gte('data', `${mesData}-01`).lte('data', `${mesData}-${fimMes}`).limit(1).maybeSingle()
      let lanc: { id: string }
      if (jaExiste) {
        const { error } = await supabase.from('lancamentos').update({ valor: v, data, conta_id: contaId || null, anexo_path: caminho ?? jaExiste.anexo_path }).eq('id', jaExiste.id)
        if (error) throw error
        lanc = { id: jaExiste.id }
      } else {
        const { data: novo, error: e1 } = await supabase.from('lancamentos').insert({
          tipo: 'receita', descricao: `${r.descricao} (${r.pessoa})`, valor: v, data, categoria_id: cat?.id ?? null,
          conta_id: contaId || null, origem: 'outro', receita_prevista_id: r.id, anexo_path: caminho,
        }).select('id').single()
        if (e1) throw e1
        lanc = novo
      }
      const defineBase = primeiro && !!caminho
      if (caminho || itens.length) {
        const { error: e2 } = await supabase.from('holerites').upsert({
          receita_prevista_id: r.id, competencia, valor_liquido: v, base_na_epoca: defineBase ? baseSemVariaveis : r.valor, define_base: defineBase,
          itens: itens.filter((i) => i.descricao.trim() && numero(i.valor)).map((i) => ({ descricao: i.descricao.trim(), tipo: i.tipo, valor: numero(i.valor) })),
          detalhe, arquivo_path: caminho, lancamento_id: lanc.id, excluido_em: null,
        }, { onConflict: 'receita_prevista_id,competencia' })
        if (e2) throw e2
      }
      if (defineBase) await supabase.from('receitas_previstas').update({ valor: baseSemVariaveis, base_definida_em: competencia }).eq('id', r.id)
      if (onConfirmado) await onConfirmado()
      onFim()
    } catch { setErro('Não foi possível registrar. Tente de novo.') } finally { setOcupado(false) }
  }

  return (
    <div className="form bloco">
      <div className="duas">
        <label>Valor que caiu (R$)<input inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value)} /></label>
        <label>Data<input type="date" value={data} onChange={(e) => setData(e.target.value)} /></label>
      </div>
      <div className="duas">
        <label>Caiu na conta<select value={contaId} onChange={(e) => setContaId(e.target.value)}><option value="">Escolha</option>{base.contas.map((c) => <option key={c.id} value={c.id}>{c.apelido}</option>)}</select></label>
        {r.tipo === 'regular' && <label>Mês do holerite<input type="month" value={competencia} onChange={(e) => setCompetencia(e.target.value)} /></label>}
      </div>
      <label>{r.tipo === 'regular' ? `Holerite do ${r.dia === 31 ? 'último dia' : `dia ${r.dia ?? ''}`} · ${r.pessoa} (foto ou PDF)` : 'Comprovante (opcional)'}<input type="file" accept="image/*,application/pdf" onChange={(e) => setArquivo(e.target.files?.[0] ?? null)} /></label>
      {arquivo && arquivo === arquivoInicial && <p className="dica">Anexo: {arquivo.name}</p>}
      {!arquivo && arquivoPath && <p className="dica">Holerite recebido por e-mail já anexado. <button type="button" className="link" onClick={async () => { const u = await linkAnexo(arquivoPath); if (u) window.open(u, '_blank', 'noopener') }}>Ver PDF</button></p>}
      {detalhe.length > 0 && (
        <div className="holerite-linhas">
          <p className="sm">
            {detalhe.some((l) => !l.padrao)
              ? <><strong>Fora do padrão CLT:</strong> {detalhe.filter((l) => !l.padrao).map((l) => `${l.tipo === 'provento' ? '+' : '−'} ${l.descricao} ${brl(l.valor)}`).join(' · ')}</>
              : <>Só itens do padrão CLT neste holerite (salário, INSS, IR, adiantamento…).</>}
          </p>
          <button type="button" className="link" onClick={() => setVerLinhas(!verLinhas)}>{verLinhas ? 'Esconder' : 'Ver'} todas as linhas ({detalhe.length})</button>
          {verLinhas && (
            <ul className="itens">
              {detalhe.map((l, i) => (
                <li key={i}>
                  <div className="item-txt"><span>{l.descricao}{l.referencia ? <span className="mut sm"> · {l.referencia}</span> : null}</span>
                    <span className={`sm ${l.padrao ? 'mut' : 'ambar'}`}>{l.padrao ? 'padrão CLT' : 'variável'}</span></div>
                  <span className={`valor ${l.tipo === 'provento' ? 'pos' : 'neg'}`}>{l.tipo === 'provento' ? '+' : '−'}{brl(l.valor)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {primeiro && <p className="dica">Primeiro holerite desta receita: o valor líquido{itens.length ? ' sem os itens variáveis' : ''} passa a ser o salário-base (usado nas metas do orçamento){itens.length ? `: ${brl(baseSemVariaveis)}, aproximado` : ''}.</p>}

      {r.tipo === 'regular' && (!primeiro || itens.length > 0) && (
        <>
          {!primeiro && <p className="sm">
            Salário-base {brl(r.valor)} · recebido {brl(v)} ·{' '}
            <strong className={diferenca > 0 ? 'verde' : diferenca < 0 ? 'vermelho' : ''}>{diferenca === 0 ? 'igual à base' : `${diferenca > 0 ? '+' : '−'}${brl(Math.abs(diferenca))}`}</strong>
          </p>}
          {!primeiro && diferenca !== 0 && <p className="mut sm">Opcional: explique a diferença com os itens variáveis do holerite (hora extra, coparticipação do plano de saúde…).</p>}
          {itens.map((it, i) => (
            <div key={i} className="item-var">
              <select aria-label="Tipo" value={it.tipo} onChange={(e) => setItens(itens.map((x, j) => j === i ? { ...x, tipo: e.target.value as Item['tipo'] } : x))}>
                <option value="acrescimo">+ Acréscimo</option><option value="desconto">− Desconto</option>
              </select>
              <input aria-label="Descrição" placeholder="Ex.: Hora extra" value={it.descricao} onChange={(e) => setItens(itens.map((x, j) => j === i ? { ...x, descricao: e.target.value } : x))} />
              <input aria-label="Valor" inputMode="decimal" placeholder="R$" value={it.valor} onChange={(e) => setItens(itens.map((x, j) => j === i ? { ...x, valor: e.target.value } : x))} />
              <button type="button" className="link" aria-label="Remover item" onClick={() => setItens(itens.filter((_, j) => j !== i))}>✕</button>
            </div>
          ))}
          <button type="button" className="link" onClick={() => setItens([...itens, { descricao: '', tipo: diferenca >= 0 ? 'acrescimo' : 'desconto', valor: '' }])}>+ Item variável</button>
          {!primeiro && itens.length > 0 && Math.abs(naoExplicado) >= 0.01 && <p className="mut sm">Ainda sem explicação: {brl(naoExplicado)}</p>}
        </>
      )}
      {erro && <p className="erro">{erro}</p>}
      <div className="linha"><button className="pri" disabled={ocupado} onClick={salvar}>{ocupado ? 'Salvando…' : 'Confirmar recebimento'}</button><button className="sec" onClick={onCancelar ?? onFim}>Cancelar</button></div>
    </div>
  )
}

// Histórico de holerites de uma receita: líquido de cada mês, diferença para a base e os itens variáveis.
export function HistoricoHolerites({ receitaId }: { receitaId: string }) {
  const [lista, setLista] = useState<Holerite[]>([])
  const carregar = useCallback(async () => {
    const { data } = await supabase.from('holerites').select('id,competencia,valor_liquido,base_na_epoca,define_base,itens,arquivo_path')
      .eq('receita_prevista_id', receitaId).is('excluido_em', null).order('competencia', { ascending: false })
    setLista((data ?? []) as Holerite[])
  }, [receitaId])
  useEffect(() => { carregar() }, [carregar])

  async function ver(c: string) { const u = await linkAnexo(c); if (u) window.open(u, '_blank', 'noopener') }

  if (!lista.length) return <p className="mut sm">Nenhum holerite anexado ainda.</p>
  return (
    <ul className="holerites">
      {lista.map((h) => {
        const dif = Math.round((Number(h.valor_liquido) - Number(h.base_na_epoca ?? h.valor_liquido)) * 100) / 100
        return (
          <li key={h.id}>
            <div className="linha-item">
              <strong>{fmtComp(h.competencia)}</strong>
              <span>{brl(h.valor_liquido)} {h.define_base ? <span className="mut sm">· definiu a base</span> : dif !== 0 ? <span className={`sm ${dif > 0 ? 'verde' : 'vermelho'}`}>({dif > 0 ? '+' : '−'}{brl(Math.abs(dif))})</span> : <span className="mut sm">· igual à base</span>}</span>
            </div>
            {h.itens.length > 0 && <span className="mut sm">{h.itens.map((i) => `${i.tipo === 'acrescimo' ? '+' : '−'} ${i.descricao} ${brl(i.valor)}`).join(' · ')}</span>}
            {h.arquivo_path && <button className="link" onClick={() => ver(h.arquivo_path!)}>Ver holerite</button>}
          </li>
        )
      })}
    </ul>
  )
}

// Salário de uma pessoa recebido em mais de um pagamento (ex.: adiantamento no dia 15 + saldo no último dia):
// cada mês aparece como um só, com o total e o que veio em cada pagamento.
export const nomePagamento = (dia: number | null | undefined, varios: boolean, primeiro: boolean) =>
  `${varios ? (primeiro ? 'Adiantamento' : 'Saldo') : 'Pagamento'} · ${dia === 31 ? 'último dia' : `dia ${dia ?? ''}`}`
export function HistoricoSalario({ pagamentos }: { pagamentos: ReceitaH[] }) {
  type H = { id: string; receita_prevista_id: string; competencia: string; valor_liquido: number; itens: Item[]; arquivo_path: string | null }
  const [lista, setLista] = useState<H[]>([])
  const ids = pagamentos.map((p) => p.id).join(',')
  const carregar = useCallback(async () => {
    const { data } = await supabase.from('holerites').select('id,receita_prevista_id,competencia,valor_liquido,itens,arquivo_path')
      .in('receita_prevista_id', ids.split(',')).is('excluido_em', null).order('competencia', { ascending: false })
    setLista((data ?? []) as H[])
  }, [ids])
  useEffect(() => { carregar() }, [carregar])
  async function ver(c: string) { const u = await linkAnexo(c); if (u) window.open(u, '_blank', 'noopener') }
  const meses = [...new Set(lista.map((h) => h.competencia))]
  const varios = pagamentos.length > 1
  if (!meses.length) return <p className="mut sm">Nenhum holerite registrado ainda.</p>
  return (
    <ul className="holerites">
      {meses.map((m) => {
        const doMes = pagamentos.map((p, i) => ({ p, i, h: lista.find((h) => h.competencia === m && h.receita_prevista_id === p.id) }))
        const total = doMes.reduce((s, x) => s + Number(x.h?.valor_liquido ?? 0), 0)
        const completo = doMes.every((x) => x.h)
        const variaveis = doMes.flatMap((x) => x.h?.itens ?? [])
        return (
          <li key={m}>
            <div className="linha-item">
              <strong>{fmtComp(m)}</strong>
              <span>{brl(total)}{!completo && <span className="mut sm"> · falta {doMes.filter((x) => !x.h).map((x) => nomePagamento(x.p.dia, varios, x.i === 0).split(' · ')[0].toLowerCase()).join(' e ')}</span>}</span>
            </div>
            {varios && <span className="mut sm">{doMes.filter((x) => x.h).map((x) => `${nomePagamento(x.p.dia, varios, x.i === 0).split(' · ')[0]} ${brl(x.h!.valor_liquido)}`).join(' + ')}</span>}
            {variaveis.length > 0 && <span className="mut sm">Fora do padrão: {variaveis.map((i) => `${i.tipo === 'acrescimo' ? '+' : '−'} ${i.descricao} ${brl(i.valor)}`).join(' · ')}</span>}
            <span className="linha">{doMes.filter((x) => x.h?.arquivo_path).map((x) => (
              <button key={x.p.id} className="link" onClick={() => ver(x.h!.arquivo_path!)}>{varios ? `Holerite ${nomePagamento(x.p.dia, varios, x.i === 0).split(' · ')[0].toLowerCase()}` : 'Ver holerite'}</button>
            ))}</span>
          </li>
        )
      })}
    </ul>
  )
}

export type HoleriteRecebido = { id: string; pessoa: string | null; receita_prevista_id: string | null; competencia: string | null; valor_liquido: number | null; data_pagamento: string | null; arquivo_path: string | null; assunto: string | null; status: string; itens?: LinhaHolerite[] }
// O assunto costuma trazer o mês ("HOLERITE ADTO 07/2026") e se é adiantamento: completa o que o PDF não deu.
export function pistasDoAssunto(assunto: string | null) {
  const a = assunto ?? ''
  const m = a.match(/\b(0?[1-9]|1[0-2])\s*\/\s*(20\d{2})\b/)
  return { competencia: m ? `${m[2]}-${m[1].padStart(2, '0')}` : null, adiantamento: /\badto\b|adiantamento|quinzena/i.test(a) }
}
// Dia do salário que este holerite paga: pela data do crédito; sem ela, adiantamento = 15, senão último dia (31).
export function diaDoSalario(dataPagamento: string | null | undefined, adiantamento: boolean) {
  const d = dataPagamento ? Number(dataPagamento.slice(8, 10)) : adiantamento ? 15 : 31
  return d >= 25 ? 31 : d >= 10 && d <= 20 ? 15 : d
}
// Salário cadastrado que bate com o dia (até 5 dias de diferença) e com a pessoa; sem isso, melhor criar o salário certo.
export function salarioCompativel(lista: ReceitaH[], dia: number, pessoa?: string | null, preferido?: string | null) {
  const ok = (x: ReceitaH) => x.tipo === 'regular' && (!pessoa || x.pessoa === pessoa) && Math.abs((x.dia ?? 31) - dia) <= 5
  const pref = lista.find((x) => x.id === preferido)
  if (pref && ok(pref)) return pref
  return lista.filter(ok).sort((a, b) => Math.abs((a.dia ?? 31) - dia) - Math.abs((b.dia ?? 31) - dia))[0]
}
export const marcarHolerite = async (id: string, status: 'confirmado' | 'descartado') => { await supabase.from('holerites_recebidos').update({ status }).eq('id', id) }

// Holerites encaminhados para o e-mail de contas que ainda não foram conferidos.
export function HoleritesRecebidos({ receitas, base, onMudou }: { receitas: ReceitaH[]; base: Base; onMudou: () => void }) {
  const [lista, setLista] = useState<HoleriteRecebido[]>([])
  const [aberto, setAberto] = useState<string | null>(null)
  const [escolha, setEscolha] = useState<Record<string, string>>({})
  const carregar = useCallback(async () => {
    const { data } = await supabase.from('holerites_recebidos').select('*').is('excluido_em', null).eq('status', 'pendente').order('criado_em', { ascending: false })
    setLista((data ?? []) as HoleriteRecebido[])
  }, [])
  useEffect(() => { carregar() }, [carregar])
  if (!lista.length) return null
  const regulares = receitas.filter((x) => x.tipo === 'regular')
  return (
    <div className="cartao destaque">
      <h2>Holerites recebidos por e-mail</h2>
      <p className="mut sm">Confira e confirme para registrar a receita. O primeiro holerite de cada salário define o salário-base.</p>
      <ul className="itens">
        {lista.map((h) => {
          const pistas = pistasDoAssunto(h.assunto)
          const comp = h.competencia ?? pistas.competencia
          const adto = pistas.adiantamento || (h.itens ?? []).some((i) => i.tipo === 'provento' && /adiant|quinzen/i.test(i.descricao))
          const diaEsperado = diaDoSalario(h.data_pagamento, adto)
          const sugerida = salarioCompativel(regulares, diaEsperado, h.pessoa, h.receita_prevista_id)?.id
          const rid = escolha[h.id] ?? sugerida ?? ''
          const r = regulares.find((x) => x.id === rid)
          return (
            <li key={h.id} className="coluna">
              <div className="linha-item">
                <div className="item-txt">
                  <strong>Holerite{comp ? ` ${fmtComp(comp)}` : ''}{adto ? ' · adiantamento' : ''}{h.pessoa ? ` · ${h.pessoa}` : ''}</strong>
                  <span className="mut sm">{h.assunto ?? 'Recebido por e-mail'}</span>
                </div>
                <span className="valor pos">{h.valor_liquido != null ? brl(h.valor_liquido) : '—'}</span>
              </div>
              {aberto === h.id ? (
                <>
                  {!h.arquivo_path && <p className="aviso-pdf sm">Este e-mail veio sem o PDF (só o aviso do portal). Baixe o holerite no portal da empresa e anexe abaixo para guardar junto.</p>}
                  <label className="form"><span className="mut sm">De qual salário é?</span>
                    <select value={rid} onChange={(e) => setEscolha({ ...escolha, [h.id]: e.target.value })}>
                      <option value="">Escolha</option>
                      {regulares.map((x) => <option key={x.id} value={x.id}>{x.descricao} · {x.pessoa}</option>)}
                    </select>
                  </label>
                  {r ? <ReceberForm key={r.id} r={r} base={base} arquivoPath={h.arquivo_path}
                    sugestao={{ valor_liquido: h.valor_liquido, competencia: comp, data_pagamento: h.data_pagamento ?? (comp && pistas.adiantamento ? `${comp}-15` : null), detalhe: h.itens ?? [], itens: variaveisDoHolerite(h.itens) }}
                    onConfirmado={() => marcarHolerite(h.id, 'confirmado')}
                    onFim={() => { setAberto(null); carregar(); onMudou() }} onCancelar={() => setAberto(null)} />
                    : <NovoSalario pessoa={h.pessoa} dia={diaEsperado} valor={h.valor_liquido} membros={base.membros.map((m) => m.nome)}
                        onCriado={(id) => { setEscolha({ ...escolha, [h.id]: id }); onMudou() }} />}
                </>
              ) : (
                <div className="linha acoes-item">
                  <button className="btn-acao" onClick={() => setAberto(h.id)}>Conferir</button>
                  {h.arquivo_path && <button className="link" onClick={async () => { const u = await linkAnexo(h.arquivo_path!); if (u) window.open(u, '_blank', 'noopener') }}>Ver PDF</button>}
                  <button className="link" onClick={async () => { await marcarHolerite(h.id, 'descartado'); carregar() }}>Descartar</button>
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

// Sem salário cadastrado: cria a receita recorrente a partir do próprio holerite e segue para a conferência.
export function NovoSalario({ pessoa, dia, valor, membros, onCriado }: { pessoa: string | null; dia: number; valor: number | null; membros: string[]; onCriado: (id: string) => void }) {
  const [f, setF] = useState({ pessoa: pessoa ?? membros[0] ?? '', dia: String(dia), valor: valor != null ? String(valor).replace('.', ',') : '' })
  const [erro, setErro] = useState('')
  const [ocupado, setOcupado] = useState(false)
  async function criar() {
    setErro('')
    const v = numero(f.valor)
    if (!v) { setErro('Informe o valor líquido deste pagamento (está no holerite).'); return }
    setOcupado(true)
    const d = Number(f.dia)
    const { data, error } = await supabase.from('receitas_previstas').insert({
      descricao: `Salário (${d === 31 ? 'último dia' : `dia ${d}`})`, pessoa: f.pessoa, tipo: 'regular', valor: v, dia: d, ativo: true,
    }).select('id').single()
    setOcupado(false)
    if (error || !data) { setErro('Não foi possível criar o salário.'); return }
    onCriado(data.id)
  }
  return (
    <div className="form bloco">
      <p className="sm">Ainda não há salário cadastrado{pessoa ? ` para ${pessoa}` : ''}. Crie a partir deste holerite:</p>
      <div className="duas">
        <label>Pessoa<select value={f.pessoa} onChange={(e) => setF({ ...f, pessoa: e.target.value })}>{membros.map((m) => <option key={m}>{m}</option>)}</select></label>
        <label>Pagamento<select value={f.dia} onChange={(e) => setF({ ...f, dia: e.target.value })}><option value="15">Dia 15 (adiantamento)</option><option value="31">Último dia</option></select></label>
      </div>
      <label>Valor líquido (R$)<input inputMode="decimal" value={f.valor} onChange={(e) => setF({ ...f, valor: e.target.value })} placeholder="o líquido do holerite" /></label>
      <p className="mut sm">O outro pagamento do mês (dia 15 ou último dia) você cria quando chegar o holerite dele, do mesmo jeito.</p>
      {erro && <p className="erro sm">{erro}</p>}
      <button className="pri" disabled={ocupado} onClick={criar}>{ocupado ? 'Criando…' : 'Criar salário e conferir'}</button>
    </div>
  )
}
