import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase, brl } from '../lib/supabase'
import type { Base, Lancamento } from '../lib/dados'
import { fmtData, fmtDataHora, hoje, linkAnexo, normalizar } from '../lib/dados'
import { lerComprovante } from '../lib/comprovante'
import { avisar } from '../lib/aviso'
import type { Espaco } from '../lib/projetos'
import { noEspaco, nomeProjeto } from '../lib/projetos'

const MESES_NOME = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
import FormLancamento from './FormLancamento'

const MESES = ['janeiro','fevereiro','março','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro']

type Hist = { id: number; acao: string; alteracoes: Record<string, unknown> | null; usuario: string | null; em: string }

const NOMES_CAMPOS: Record<string, string> = {
  valor: 'valor', data: 'data', descricao: 'descrição', estabelecimento: 'estabelecimento', categoria_id: 'categoria',
  conta_id: 'conta', cartao_id: 'cartão', origem: 'forma de pagamento', status_categoria: 'confirmação',
  reembolso: 'reembolso', anexo_path: 'anexo', tipo: 'tipo', conferido: 'conferência', excluido_em: 'lixeira',
}

export default function Lancamentos({ base, iaAtiva, recarregarBase, espaco, uid = '' }: { base: Base; iaAtiva: boolean; recarregarBase: () => void; espaco?: Espaco; uid?: string }) {
  const [mes, setMes] = useState(() => new Date().toISOString().slice(0, 7))
  const [lista, setLista] = useState<Lancamento[]>([])
  const [pendentes, setPendentes] = useState<Lancamento[]>([])
  const [busca, setBusca] = useState('')
  const [aberto, setAberto] = useState<Lancamento | null>(null)
  const [historico, setHistorico] = useState<Hist[]>([])
  const [carregando, setCarregando] = useState(true)
  const [confirmaExcluir, setConfirmaExcluir] = useState(false)
  const [semGasto, setSemGasto] = useState<string[]>([])

  const nomeCat = (id: string | null) => base.categorias.find((c) => c.id === id)?.nome ?? '—'
  const quem = (id: string | null) => base.membros.find((m) => m.user_id === id)?.nome ?? '—'

  const carregar = useCallback(async () => {
    setCarregando(true)
    const [l, p] = await Promise.all([
      noEspaco(supabase.from('lancamentos').select('*').is('excluido_em', null).eq('mes_orcamento', `${mes}-01`), espaco, uid).order('data', { ascending: false }).order('criado_em', { ascending: false }),
      noEspaco(supabase.from('lancamentos').select('*').is('excluido_em', null).neq('status_categoria', 'confirmada'), espaco, uid).order('data', { ascending: false }).limit(50),
    ])
    setLista((l.data ?? []) as Lancamento[])
    const { data: dsg } = await supabase.from('dias_sem_gasto').select('user_id').eq('data', hoje())
    setSemGasto((dsg ?? []).map((d) => d.user_id as string))
    setPendentes((p.data ?? []) as Lancamento[])
    setCarregando(false)
  }, [mes, espaco, uid]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { carregar() }, [carregar])

  // Atualiza ao vivo quando o outro lança ou edita.
  useEffect(() => {
    const canal = supabase.channel('lancamentos-mudancas')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'lancamentos' }, () => carregar())
      .subscribe()
    return () => { supabase.removeChannel(canal) }
  }, [carregar])

  async function abrir(l: Lancamento) {
    setAberto(l); setConfirmaExcluir(false); setLeitura(undefined)
    const { data } = await supabase.from('historico').select('id,acao,alteracoes,usuario,em').eq('tabela', 'lancamentos').eq('registro_id', l.id).order('em', { ascending: false })
    setHistorico((data ?? []) as Hist[])
  }

  async function confirmar(l: Lancamento, categoria_id?: string) {
    const nova = categoria_id ?? l.categoria_id
    await supabase.from('lancamentos').update({ status_categoria: 'confirmada', categoria_id: nova }).eq('id', l.id)
    const padrao = normalizar(l.estabelecimento || l.descricao)
    if (padrao.length >= 3 && nova) {
      await supabase.from('regras').upsert({ padrao, tipo_match: 'contem', categoria_id: nova, excluido_em: null }, { onConflict: 'padrao,tipo_match' })
      recarregarBase()
    }
    carregar()
  }

  async function confirmarTodos() {
    for (const l of pendentes.filter((p) => p.status_categoria === 'a_confirmar')) await confirmar(l)
  }

  // Lê a data escrita no comprovante anexado e oferece corrigir a data do lançamento (e o "pago em" da conta).
  const [leitura, setLeitura] = useState<{ status: 'lendo' | 'pronto' | 'falhou'; data?: string | null }>()
  async function lerData() {
    if (!aberto?.anexo_path) return
    setLeitura({ status: 'lendo' })
    try {
      const { data: arq, error } = await supabase.storage.from('anexos').download(aberto.anexo_path)
      if (error || !arq) throw error
      const r = await lerComprovante(arq)
      setLeitura({ status: 'pronto', data: r.data })
    } catch { setLeitura({ status: 'falhou' }) }
  }
  async function aplicarData(data: string) {
    if (!aberto) return
    await supabase.from('lancamentos').update({ data }).eq('id', aberto.id)
    if (aberto.vencimento_id) await supabase.from('vencimentos').update({ pago_em: data }).eq('id', aberto.vencimento_id)
    avisar('Data corrigida'); setLeitura(undefined); setAberto(null); carregar()
  }

  async function excluir() {
    if (!aberto) return
    await supabase.from('lancamentos').update({ excluido_em: new Date().toISOString() }).eq('id', aberto.id)
    setAberto(null); carregar()
  }

  async function mudarOnde(soEu: boolean) {
    if (!aberto) return
    const { error } = await supabase.from('lancamentos').update({ so_eu: soEu }).eq('id', aberto.id)
    if (error) { avisar('Não foi possível mudar. Tente de novo.'); return }
    setAberto({ ...aberto, so_eu: soEu }); avisar(soEu ? 'Agora só você vê' : `Agora aparece em ${nomeProjeto(base, aberto.projeto_id)}`); carregar()
  }

  async function marcarSemGasto() {
    await supabase.from('dias_sem_gasto').upsert({ data: hoje() }, { onConflict: 'data,user_id', ignoreDuplicates: true })
    carregar()
  }

  async function verAnexo(caminho: string) {
    const url = await linkAnexo(caminho)
    if (url) window.open(url, '_blank', 'noopener')
  }

  const filtrada = useMemo(() => {
    const q = busca.trim().toLowerCase()
    return q ? lista.filter((l) => `${l.descricao} ${l.estabelecimento ?? ''} ${nomeCat(l.categoria_id)}`.toLowerCase().includes(q)) : lista
  }, [lista, busca]) // eslint-disable-line react-hooks/exhaustive-deps

  const totais = useMemo(() => {
    let gasto = 0, receita = 0
    for (const l of lista) {
      if (l.tipo === 'despesa' && l.reembolso !== 'reembolsado') gasto += Number(l.valor)
      if (l.tipo === 'receita' && nomeCat(l.categoria_id) !== 'Reembolso') receita += Number(l.valor)
    }
    return { gasto, receita }
  }, [lista]) // eslint-disable-line react-hooks/exhaustive-deps

  function mudarMes(k: number) {
    const [y, m] = mes.split('-').map(Number)
    const d = new Date(y, m - 1 + k, 1)
    setMes(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`)
  }

  function descreverAlteracao(h: Hist) {
    if (h.acao === 'criado') return 'criou o lançamento'
    if (h.acao === 'excluido') return 'mandou para a lixeira'
    if (h.acao === 'restaurado') return 'restaurou da lixeira'
    const partes = Object.entries(h.alteracoes ?? {}).map(([k, v]) => {
      const { de, para } = (v ?? {}) as { de: unknown; para: unknown }
      const fmt = (x: unknown) => k === 'categoria_id' ? nomeCat(x as string) : k === 'valor' ? brl(Number(x)) : x == null ? '—' : String(x)
      if (k === 'status_categoria' && para === 'confirmada') return 'confirmou a categoria'
      if (k === 'anexo_path') return 'trocou o anexo'
      return `${NOMES_CAMPOS[k] ?? k}: ${fmt(de)} → ${fmt(para)}`
    })
    return partes.join('; ') || 'editou'
  }

  if (aberto) {
    return (
      <section className="pilha">
        <button className="link volta" onClick={() => setAberto(null)}>← Voltar</button>
        <div className="cartao">
          <h2>Editar lançamento</h2>
          <FormLancamento base={base} iaAtiva={iaAtiva} existente={aberto} onSalvo={() => { setAberto(null); carregar(); recarregarBase() }} onCancelar={() => setAberto(null)} />
          {aberto.anexo_path && <div className="linha">
            <button className="sec" onClick={() => verAnexo(aberto.anexo_path!)}>Ver anexo</button>
            <button className="sec" disabled={leitura?.status === 'lendo'} onClick={lerData}>{leitura?.status === 'lendo' ? 'Lendo…' : 'Ler data do comprovante'}</button>
          </div>}
          {leitura?.status === 'falhou' && <p className="dica">Não consegui ler o comprovante.</p>}
          {leitura?.status === 'pronto' && (!leitura.data ? <p className="dica">Não achei a data no comprovante.</p>
            : leitura.data === aberto.data ? <p className="dica">A data do comprovante ({fmtData(leitura.data)}) já é a do lançamento.</p>
            : <p className="dica">O comprovante diz {fmtData(leitura.data)} (está {fmtData(aberto.data)}). <button className="link" onClick={() => aplicarData(leitura.data!)}>Corrigir para {fmtData(leitura.data)}</button></p>)}
        </div>
        {aberto.criado_por === uid && (
          <div className="cartao">
            <h2>Onde aparece</h2>
            <div className="segmento duas-op" role="radiogroup" aria-label="Onde este lançamento aparece">
              <button type="button" role="radio" aria-checked={!!aberto.so_eu} className={aberto.so_eu ? 'on' : ''} onClick={() => mudarOnde(true)}>Só no meu espaço</button>
              <button type="button" role="radio" aria-checked={!aberto.so_eu} className={!aberto.so_eu ? 'on' : ''} onClick={() => mudarOnde(false)}>{nomeProjeto(base, aberto.projeto_id)}</button>
            </div>
            <p className="mut sm">{aberto.so_eu ? 'Ninguém mais vê este lançamento.' : 'Quem participa do projeto vê e ele conta no orçamento do projeto.'}</p>
          </div>
        )}
        <div className="cartao">
          <h2>Histórico</h2>
          <ul className="hist">
            {historico.map((h) => (
              <li key={h.id}><strong>{quem(h.usuario)}</strong>, {fmtDataHora(h.em)}: {descreverAlteracao(h)}</li>
            ))}
            {!historico.length && <li className="mut">Sem registros.</li>}
          </ul>
        </div>
        <div className="cartao">
          {confirmaExcluir ? (
            <div className="linha"><span>Mandar para a lixeira? Dá para recuperar por 30 dias.</span>
              <button className="perigo" onClick={excluir}>Sim, excluir</button>
              <button className="sec" onClick={() => setConfirmaExcluir(false)}>Não</button></div>
          ) : <button className="perigo" onClick={() => setConfirmaExcluir(true)}>Excluir lançamento</button>}
        </div>
      </section>
    )
  }

  return (
    <section className="pilha">
      {!lista.some((l) => l.data === hoje()) && (
        <div className="cartao compacto">
          {semGasto.length
            ? <p className="ok sm">Hoje marcado como dia sem gastos por {semGasto.map((id) => quem(id)).join(' e ')}.</p>
            : <div className="linha"><span className="mut sm">Nenhum lançamento hoje.</span><button className="sec" onClick={marcarSemGasto}>Dia sem gastos</button></div>}
        </div>
      )}

      {pendentes.length > 0 && (
        <div className="cartao destaque">
          <div className="cab"><h2>{pendentes.length} a confirmar</h2>
            {pendentes.some((p) => p.status_categoria === 'a_confirmar') && <button className="sec" onClick={confirmarTodos}>Confirmar todos</button>}
          </div>
          <ul className="itens">
            {pendentes.map((l) => (
              <li key={l.id} className={l.status_categoria === 'duvida' ? 'duvida' : ''}>
                <div className="item-txt" onClick={() => abrir(l)}>
                  <strong>{l.descricao}</strong><span className="mut sm">{fmtData(l.data)} · {brl(l.valor)}{l.status_categoria === 'duvida' ? ' · confira esta' : ''}</span>
                </div>
                <select aria-label="Categoria" value={l.categoria_id ?? ''} onChange={(e) => confirmar(l, e.target.value)}>
                  {base.categorias.filter((c) => c.tipo === (l.tipo === 'receita' ? 'receita' : 'despesa')).map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
                </select>
                <button className="ok-btn" onClick={() => confirmar(l)} aria-label="Confirmar categoria">✓</button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="cartao">
        <div className="cab">
          <button className="sec" onClick={() => mudarMes(-1)} aria-label="Mês anterior">‹</button>
          <h2 className="centro">{(() => { const n = MESES[Number(mes.slice(5)) - 1]; return n[0].toUpperCase() + n.slice(1) })()} de {mes.slice(0, 4)}</h2>
          <button className="sec" onClick={() => mudarMes(1)} aria-label="Próximo mês">›</button>
        </div>
        <div className="totais">
          <div><span className="mut sm">Gastos</span><strong>{brl(totais.gasto)}</strong></div>
          <div><span className="mut sm">Receitas</span><strong className="pos">{brl(totais.receita)}</strong></div>
        </div>
        <input className="busca" type="search" placeholder="Buscar" value={busca} onChange={(e) => setBusca(e.target.value)} />
        {carregando ? <p className="mut">Carregando…</p> : filtrada.length ? (
          <ul className="itens">
            {filtrada.map((l) => (
              <li key={l.id} onClick={() => abrir(l)} className="clicavel">
                <div className="item-txt">
                  <strong>{l.descricao}</strong>
                  <span className="mut sm">
                    {l.competencia ? `Conta de ${MESES_NOME[Number(l.competencia.slice(5, 7)) - 1]}, paga em ${fmtData(l.data)}` : fmtData(l.data)} · {l.tipo === 'transferencia' ? 'Transferência' : nomeCat(l.categoria_id)}
                    {l.cartao_id ? ` · 💳 ${base.cartoes.find((c) => c.id === l.cartao_id)?.apelido ?? 'Cartão'}` : l.origem ? ` · ${l.origem}` : ''}
                    {' · '}{quem(l.criado_por)}
                    {l.so_eu ? <span className="etq-eu"> só eu</span> : espaco?.tipo === 'eu' ? <span className="etq-proj"> {nomeProjeto(base, l.projeto_id)}</span> : null}
                    {l.status_categoria !== 'confirmada' ? ' · a confirmar' : ''}
                    {l.reembolso ? ` · reembolso: ${l.reembolso}` : ''}
                  </span>
                </div>
                <span className={`valor ${l.tipo === 'receita' ? 'pos' : ''}`}>{l.tipo === 'receita' ? '+' : ''}{brl(l.valor)}</span>
              </li>
            ))}
          </ul>
        ) : <p className="mut">Nenhum lançamento neste mês.</p>}
      </div>
    </section>
  )
}
