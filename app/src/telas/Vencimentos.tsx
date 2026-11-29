import { useCallback, useEffect, useState } from 'react'
import { supabase, brl } from '../lib/supabase'
import type { Base } from '../lib/dados'
import { enviarAnexo, fmtData, hoje, linkAnexo, numero, ORIGENS } from '../lib/dados'
import { isoDe } from '../lib/financas'
import FormaPagamento, { nomeForma, tipoChavePix } from './FormaPagamento'

type Fixa = { id: string; descricao: string; valor: number | null; dia_vencimento: number; categoria_id: string | null; forma: string | null; conta_id: string | null; ativo: boolean; pix_chave?: string | null; beneficiario?: string | null }
export type Venc = {
  id: string; conta_fixa_id: string | null; descricao: string; valor: number | null; vencimento: string; categoria_id: string | null
  status: 'aberta' | 'paga'; linha_digitavel: string | null; boleto_path: string | null; comprovante_path: string | null; pago_em: string | null; lancamento_id: string | null
  beneficiario?: string | null; pix_copia_cola?: string | null; origem?: string | null; alerta?: string | null
  forma?: string | null; pix_chave?: string | null
}

const vazioFixa = { id: '', descricao: '', valor: '', dia: '10', categoria_id: '', forma: 'boleto', conta_id: '', pixChave: '', beneficiario: '' }
const vazioAvulso = { descricao: '', valor: '', vencimento: hoje(), categoria_id: '', linha: '', forma: 'boleto', pixChave: '', beneficiario: '' }

// Garante que cada conta fixa ativa tenha o vencimento do mês atual e do próximo.
export async function gerarVencimentos() {
  const { data: fixas } = await supabase.from('contas_fixas').select('*').is('excluido_em', null).eq('ativo', true)
  if (!fixas?.length) return
  const [y, m] = hoje().split('-').map(Number)
  const linhas = []
  for (const f of fixas as Fixa[]) {
    for (const k of [0, 1]) {
      linhas.push({ conta_fixa_id: f.id, descricao: f.descricao, valor: f.valor, vencimento: isoDe(y, m + k, f.dia_vencimento), categoria_id: f.categoria_id, forma: f.forma, pix_chave: f.pix_chave ?? null, beneficiario: f.beneficiario ?? null })
    }
  }
  await supabase.from('vencimentos').upsert(linhas, { onConflict: 'conta_fixa_id,vencimento', ignoreDuplicates: true })
}

export function situacaoVenc(v: Venc, hj = hoje()) {
  if (v.status === 'paga') return { rotulo: `Paga ${fmtData(v.pago_em ?? '')}`, classe: 'ok' }
  const dias = Math.round((new Date(v.vencimento + 'T12:00').getTime() - new Date(hj + 'T12:00').getTime()) / 864e5)
  if (dias < 0) return { rotulo: `Vencida há ${-dias} dia${dias === -1 ? '' : 's'}, sem comprovante`, classe: 'vermelho' }
  if (dias === 0) return { rotulo: 'Vence hoje', classe: 'vermelho' }
  if (dias <= 3) return { rotulo: `Vence em ${dias} dia${dias === 1 ? '' : 's'}`, classe: 'amarelo' }
  return { rotulo: `Vence ${fmtData(v.vencimento)}`, classe: 'mut' }
}

export default function Vencimentos({ base }: { base: Base }) {
  const [fixas, setFixas] = useState<Fixa[]>([])
  const [vencs, setVencs] = useState<Venc[]>([])
  const [verFixas, setVerFixas] = useState(false)
  const [formFixa, setFormFixa] = useState<typeof vazioFixa | null>(null)
  const [avulso, setAvulso] = useState<typeof vazioAvulso & { arquivo: File | null; pago?: boolean | null } | null>(null)
  const [pagando, setPagando] = useState<{ v: Venc; valor: string; data: string; forma: string; conta_id: string; cartao_id: string; arquivo: File | null } | null>(null)
  const [editValor, setEditValor] = useState<{ id: string; valor: string; linha: string; arquivo: File | null; categoria_id: string; vencimento: string; forma: string; pixChave: string; beneficiario: string } | null>(null)
  const [msgEmail, setMsgEmail] = useState('')
  const [buscando, setBuscando] = useState(false)
  const [mostrarPagas, setMostrarPagas] = useState(false)
  const [erro, setErro] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [copiado, setCopiado] = useState('')
  const [confirma, setConfirma] = useState<string | null>(null)

  const carregar = useCallback(async () => {
    await gerarVencimentos()
    const [y, m] = hoje().split('-').map(Number)
    const ate = isoDe(y, m + 1, 31)
    const desde = isoDe(y, m - 3, 1)
    const [f, v] = await Promise.all([
      supabase.from('contas_fixas').select('*').is('excluido_em', null).order('dia_vencimento'),
      supabase.from('vencimentos').select('*').is('excluido_em', null).or(`vencimento.gte.${desde},status.eq.aberta`).lte('vencimento', ate).order('vencimento'),
    ])
    setFixas((f.data ?? []) as Fixa[]); setVencs((v.data ?? []) as Venc[])
  }, [])
  useEffect(() => { carregar() }, [carregar])

  const hj = hoje()
  const nomeCat = (id: string | null) => base.categorias.find((c) => c.id === id)?.nome ?? '—'
  const despesas = base.categorias.filter((c) => c.tipo === 'despesa')
  const mesAtual = hj.slice(0, 7)
  const visiveis = vencs.filter((v) => (v.status === 'aberta' ? true : mostrarPagas && v.vencimento.slice(0, 7) >= mesAtual))
  const fixaDe = (v: Venc) => fixas.find((f) => f.id === v.conta_fixa_id)
  const formaDe = (v: Venc) => v.forma ?? fixaDe(v)?.forma ?? (v.linha_digitavel || v.boleto_path ? 'boleto' : '')
  const pixDe = (v: Venc) => v.pix_chave ?? fixaDe(v)?.pix_chave ?? ''
  const pendentes = vencs.filter((v) => v.status === 'aberta' && v.vencimento <= hj).length

  async function salvarFixa(e: React.FormEvent) {
    e.preventDefault(); setErro('')
    if (!formFixa) return
    const dia = parseInt(formFixa.dia)
    if (!formFixa.descricao.trim()) { setErro('Informe a descrição.'); return }
    if (!(dia >= 1 && dia <= 31)) { setErro('Dia entre 1 e 31.'); return }
    if (!formFixa.categoria_id) { setErro('Escolha a categoria.'); return }
    if (formFixa.forma === 'pix' && !formFixa.pixChave.trim()) { setErro('Informe a chave Pix de quem recebe.'); return }
    const dados = {
      descricao: formFixa.descricao.trim(), valor: formFixa.valor.trim() ? numero(formFixa.valor) : null, dia_vencimento: dia,
      categoria_id: formFixa.categoria_id, forma: formFixa.forma, conta_id: formFixa.conta_id || null,
      pix_chave: formFixa.forma === 'pix' ? formFixa.pixChave.trim() : null,
      beneficiario: formFixa.forma === 'pix' || formFixa.forma === 'dinheiro' ? formFixa.beneficiario.trim() || null : null,
    }
    const { error } = formFixa.id ? await supabase.from('contas_fixas').update(dados).eq('id', formFixa.id) : await supabase.from('contas_fixas').insert(dados)
    if (error) { setErro('Não foi possível salvar.'); return }
    if (formFixa.id) {
      // Atualiza os vencimentos ainda em aberto desta conta (valor estimado, descrição e categoria).
      await supabase.from('vencimentos').update({ descricao: dados.descricao, valor: dados.valor, categoria_id: dados.categoria_id, forma: dados.forma, pix_chave: dados.pix_chave, beneficiario: dados.beneficiario })
        .eq('conta_fixa_id', formFixa.id).eq('status', 'aberta').gte('vencimento', hj)
    }
    setFormFixa(null); carregar()
  }

  async function excluirFixa(id: string) {
    await supabase.from('contas_fixas').update({ excluido_em: new Date().toISOString(), ativo: false }).eq('id', id)
    await supabase.from('vencimentos').update({ excluido_em: new Date().toISOString() }).eq('conta_fixa_id', id).eq('status', 'aberta').gt('vencimento', hj)
    setConfirma(null); carregar()
  }

  async function salvarAvulso() {
    if (!avulso) return
    setErro('')
    const v = numero(avulso.valor)
    if (!avulso.descricao.trim() || !v) { setErro('Informe descrição e valor.'); return }
    if (!avulso.categoria_id) { setErro('Escolha a categoria.'); return }
    if (avulso.vencimento < hj && avulso.pago == null) { setErro('Essa conta já foi paga? Escolha Sim ou Não.'); return }
    if (avulso.forma === 'pix' && !avulso.pago && !avulso.pixChave.trim()) { setErro('Informe a chave Pix de quem recebe.'); return }
    setOcupado(true)
    try {
      const boleto_path = avulso.arquivo ? await enviarAnexo(avulso.arquivo) : null
      if (avulso.pago) {
        // Já paga: vira um gasto lançado (não fica em aberto).
        const { error } = await supabase.from('lancamentos').insert({ tipo: 'despesa', descricao: avulso.descricao.trim(), estabelecimento: avulso.descricao.trim(), valor: v, data: avulso.vencimento, categoria_id: avulso.categoria_id, origem: avulso.forma, anexo_path: boleto_path, status_categoria: 'confirmada', categorizado_por: 'manual' })
        if (error) throw error
        setAvulso(null); carregar(); return
      }
      const { error } = await supabase.from('vencimentos').insert({
        descricao: avulso.descricao.trim(), valor: v, vencimento: avulso.vencimento, categoria_id: avulso.categoria_id,
        linha_digitavel: avulso.forma === 'boleto' ? avulso.linha.replace(/\D/g, '') || null : null, boleto_path,
        forma: avulso.forma, pix_chave: avulso.forma === 'pix' ? avulso.pixChave.trim() : null,
        beneficiario: avulso.forma === 'pix' || avulso.forma === 'dinheiro' ? avulso.beneficiario.trim() || null : null,
      })
      if (error) throw error
      setAvulso(null); carregar()
    } catch { setErro('Não foi possível salvar.') } finally { setOcupado(false) }
  }

  async function salvarValor() {
    if (!editValor) return
    if (editValor.forma === 'pix' && !editValor.pixChave.trim()) { setErro('Informe a chave Pix de quem recebe.'); return }
    setOcupado(true)
    try {
      const boleto_path = editValor.arquivo ? await enviarAnexo(editValor.arquivo) : undefined
      await supabase.from('vencimentos').update({
        valor: editValor.valor.trim() ? numero(editValor.valor) : null,
        linha_digitavel: editValor.forma === 'boleto' ? editValor.linha.replace(/\D/g, '') || null : null,
        forma: editValor.forma, pix_chave: editValor.forma === 'pix' ? editValor.pixChave.trim() : null,
        beneficiario: editValor.forma === 'pix' || editValor.forma === 'dinheiro' ? editValor.beneficiario.trim() || null : null,
        categoria_id: editValor.categoria_id || null, vencimento: editValor.vencimento, alerta: null,
        ...(boleto_path ? { boleto_path } : {}),
      }).eq('id', editValor.id)
      setEditValor(null); carregar()
    } finally { setOcupado(false) }
  }

  // "Paguei": só conclui com comprovante. Cria o gasto ligado ao vencimento e marca como paga.
  async function confirmarPagamento() {
    if (!pagando) return
    setErro('')
    const v = numero(pagando.valor)
    if (!v) { setErro('Informe o valor pago.'); return }
    if (!pagando.arquivo) { setErro('Anexe o comprovante (foto, print ou PDF). Sem ele a conta não é marcada como paga.'); return }
    if (pagando.forma === 'cartao' && !pagando.cartao_id) { setErro('Escolha o cartão.'); return }
    setOcupado(true)
    try {
      const caminho = await enviarAnexo(pagando.arquivo)
      const ehCartao = pagando.forma === 'cartao'
      const { data: lanc, error: e1 } = await supabase.from('lancamentos').insert({
        tipo: 'despesa', descricao: pagando.v.descricao, estabelecimento: pagando.v.descricao, valor: v, data: pagando.data,
        categoria_id: pagando.v.categoria_id, origem: pagando.forma, conta_id: ehCartao ? null : pagando.conta_id || null,
        cartao_id: ehCartao ? pagando.cartao_id : null, anexo_path: caminho, vencimento_id: pagando.v.id,
      }).select('id').single()
      if (e1) throw e1
      const { error: e2 } = await supabase.from('vencimentos').update({
        status: 'paga', pago_em: pagando.data, comprovante_path: caminho, lancamento_id: lanc.id,
      }).eq('id', pagando.v.id)
      if (e2) throw e2
      setPagando(null); carregar()
    } catch { setErro('Não foi possível registrar. Tente de novo.') } finally { setOcupado(false) }
  }

  async function abrirArquivo(caminho: string) {
    const url = await linkAnexo(caminho)
    if (url) window.open(url, '_blank', 'noopener')
  }

  // Lê agora a caixa de e-mail dos boletos (o agendador também faz isso a cada 15 minutos).
  async function buscarEmails() {
    setBuscando(true); setMsgEmail('')
    const { data, error } = await supabase.functions.invoke('boletos-email', { body: {} })
    setBuscando(false)
    if (error || data?.erro) { setMsgEmail(data?.erro === 'login_recusado' ? 'O Gmail recusou o acesso: confira a senha de app.' : 'Não consegui ler o e-mail agora.'); return }
    setMsgEmail(data.boletos ? `${data.boletos} boleto${data.boletos > 1 ? 's' : ''} novo${data.boletos > 1 ? 's' : ''}.` : 'Nenhum boleto novo.')
    if (data.boletos) carregar()
  }

  async function copiar(linha: string, id: string) {
    try { await navigator.clipboard.writeText(linha); setCopiado(id); setTimeout(() => setCopiado(''), 2000) } catch { /* sem permissão */ }
  }

  function iniciarPagamento(v: Venc) {
    const fixa = fixas.find((f) => f.id === v.conta_fixa_id)
    setErro('')
    setPagando({
      v, valor: v.valor != null ? String(v.valor).replace('.', ',') : '', data: hj,
      forma: v.forma ?? fixa?.forma ?? 'boleto', conta_id: fixa?.conta_id ?? base.contas[0]?.id ?? '', cartao_id: base.cartoes[0]?.id ?? '', arquivo: null,
    })
  }

  return (
    <div className="cartao">
      <div className="cab"><h2>Vencimentos{pendentes ? <span className="selo">{pendentes}</span> : null}</h2>
        {!avulso && <button className="sec" onClick={() => { setAvulso({ ...vazioAvulso, arquivo: null }); setErro('') }}>+ Avulso</button>}
      </div>
      <p className="mut sm">Uma conta só vira paga com comprovante anexado. Boletos encaminhados para urcontas19@gmail.com entram aqui sozinhos. <button className="link" disabled={buscando} onClick={buscarEmails}>{buscando ? 'Lendo e-mails…' : 'Buscar agora'}</button>{msgEmail && <span className="sm"> {msgEmail}</span>}</p>

      {avulso && (
        <div className="form bloco">
          <label>Descrição<input value={avulso.descricao} onChange={(e) => setAvulso({ ...avulso, descricao: e.target.value })} placeholder="Ex.: IPTU parcela 3" /></label>
          <div className="duas">
            <label>Valor (R$)<input inputMode="decimal" value={avulso.valor} onChange={(e) => setAvulso({ ...avulso, valor: e.target.value })} /></label>
            <label>Vencimento<input type="date" value={avulso.vencimento} onChange={(e) => setAvulso({ ...avulso, vencimento: e.target.value, pago: null })} /></label>
          </div>
          {avulso.vencimento && avulso.vencimento < hj && (
            <div className="opcoes"><span className="mut sm">Essa conta já foi paga?</span>
              <button type="button" className={avulso.pago === true ? 'on' : ''} onClick={() => setAvulso({ ...avulso, pago: true })}>Sim, já paguei</button>
              <button type="button" className={avulso.pago === false ? 'on' : ''} onClick={() => setAvulso({ ...avulso, pago: false })}>Não, está atrasada</button>
            </div>
          )}
          <label>Categoria<select value={avulso.categoria_id} onChange={(e) => setAvulso({ ...avulso, categoria_id: e.target.value })}><option value="">Escolha</option>{despesas.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}</select></label>
          <FormaPagamento forma={avulso.forma} pixChave={avulso.pixChave} beneficiario={avulso.beneficiario} onChange={(x) => setAvulso({ ...avulso, ...x })} />
          {avulso.forma === 'boleto' && <label>Código de barras (opcional)<input inputMode="numeric" value={avulso.linha} onChange={(e) => setAvulso({ ...avulso, linha: e.target.value })} /></label>}
          <label>{avulso.forma === 'boleto' ? 'Boleto (opcional)' : 'Conta ou recibo (opcional)'}<input type="file" accept="image/*,application/pdf" onChange={(e) => setAvulso({ ...avulso, arquivo: e.target.files?.[0] ?? null })} /></label>
          {erro && <p className="erro">{erro}</p>}
          <div className="linha"><button className="pri" disabled={ocupado} onClick={salvarAvulso}>Salvar</button><button className="sec" onClick={() => setAvulso(null)}>Cancelar</button></div>
        </div>
      )}

      <ul className="itens">
        {visiveis.map((v) => {
          const s = situacaoVenc(v, hj)
          return (
            <li key={v.id} className="coluna">
              <div className="linha-item">
                <div className="item-txt"><strong>{v.descricao}</strong><span className="mut sm">{v.origem === 'email' ? '📧 ' : ''}{nomeCat(v.categoria_id) || 'sem categoria'}{s.rotulo.includes(fmtData(v.vencimento)) ? '' : ` · vence ${fmtData(v.vencimento)}`} · <span className={s.classe}>{s.rotulo}</span></span></div>
                <span className="valor">{v.valor != null ? brl(v.valor) : '—'}</span>
              </div>

              {v.status === 'aberta' && (
                <p className="forma-info sm">
                  <span className={`etq etq-${formaDe(v)}`}>{nomeForma(formaDe(v)) || 'Forma não definida'}</span>
                  {formaDe(v) === 'pix' && pixDe(v) && <span className="chave">{v.beneficiario ?? fixaDe(v)?.beneficiario ? `${v.beneficiario ?? fixaDe(v)?.beneficiario} · ` : ''}{pixDe(v)}{tipoChavePix(pixDe(v)) ? <span className="mut"> ({tipoChavePix(pixDe(v))})</span> : null}</span>}
                  {formaDe(v) === 'dinheiro' && (v.beneficiario ?? fixaDe(v)?.beneficiario) && <span className="chave">para {v.beneficiario ?? fixaDe(v)?.beneficiario}</span>}
                </p>
              )}
              {v.alerta && v.status === 'aberta' && <p className="erro sm">⚠️ {v.alerta}</p>}
              {pagando?.v.id === v.id ? (
                <div className="form bloco">
                  <div className="duas">
                    <label>Valor pago (R$)<input inputMode="decimal" value={pagando.valor} onChange={(e) => setPagando({ ...pagando, valor: e.target.value })} /></label>
                    <label>Data<input type="date" value={pagando.data} onChange={(e) => setPagando({ ...pagando, data: e.target.value })} /></label>
                  </div>
                  <label>Como pagou<select value={pagando.forma} onChange={(e) => setPagando({ ...pagando, forma: e.target.value })}>{ORIGENS.map((o) => <option key={o.id} value={o.id}>{o.nome}</option>)}</select></label>
                  {pagando.forma === 'cartao'
                    ? <label>Cartão<select value={pagando.cartao_id} onChange={(e) => setPagando({ ...pagando, cartao_id: e.target.value })}><option value="">Escolha</option>{base.cartoes.map((c) => <option key={c.id} value={c.id}>{c.apelido}</option>)}</select></label>
                    : <label>Saiu da conta<select value={pagando.conta_id} onChange={(e) => setPagando({ ...pagando, conta_id: e.target.value })}><option value="">Escolha</option>{base.contas.map((c) => <option key={c.id} value={c.id}>{c.apelido}</option>)}</select></label>}
                  {pagando.forma === 'pix' && pixDe(pagando.v) && (
                    <p className="forma-info sm"><span className="chave">Chave Pix: {pixDe(pagando.v)}</span> <button type="button" className="link" onClick={() => copiar(pixDe(pagando.v), pagando.v.id + 'chave')}>{copiado === pagando.v.id + 'chave' ? 'Copiada' : 'Copiar'}</button></p>
                  )}
                  <label>Comprovante (obrigatório)<input type="file" accept="image/*,application/pdf" onChange={(e) => setPagando({ ...pagando, arquivo: e.target.files?.[0] ?? null })} /></label>
                  {erro && <p className="erro">{erro}</p>}
                  <div className="linha"><button className="pri" disabled={ocupado} onClick={confirmarPagamento}>{ocupado ? 'Salvando…' : 'Confirmar pagamento'}</button><button className="sec" onClick={() => setPagando(null)}>Cancelar</button></div>
                </div>
              ) : editValor?.id === v.id ? (
                <div className="form bloco">
                  <label>Valor (R$)<input inputMode="decimal" value={editValor.valor} onChange={(e) => setEditValor({ ...editValor, valor: e.target.value })} /></label>
                  <FormaPagamento forma={editValor.forma} pixChave={editValor.pixChave} beneficiario={editValor.beneficiario} onChange={(x) => setEditValor({ ...editValor, ...x })} />
                  {editValor.forma === 'boleto' && <label>Código de barras<input inputMode="numeric" value={editValor.linha} onChange={(e) => setEditValor({ ...editValor, linha: e.target.value })} /></label>}
                  <div className="duas">
                    <label>Vencimento<input type="date" value={editValor.vencimento} onChange={(e) => setEditValor({ ...editValor, vencimento: e.target.value })} /></label>
                    <label>Categoria<select value={editValor.categoria_id} onChange={(e) => setEditValor({ ...editValor, categoria_id: e.target.value })}><option value="">Escolha</option>{despesas.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}</select></label>
                  </div>
                  <label>{editValor.forma === 'boleto' ? 'Boleto' : 'Conta ou recibo'}<input type="file" accept="image/*,application/pdf" onChange={(e) => setEditValor({ ...editValor, arquivo: e.target.files?.[0] ?? null })} /></label>
                  {erro && <p className="erro">{erro}</p>}
                  <div className="linha"><button className="pri" disabled={ocupado} onClick={salvarValor}>Salvar</button><button className="sec" onClick={() => setEditValor(null)}>Cancelar</button></div>
                </div>
              ) : (
                <div className="linha acoes-item">
                  {v.status === 'aberta' && <button className="link" onClick={() => iniciarPagamento(v)}><strong>Paguei</strong></button>}
                  {v.status === 'aberta' && <button className="link" onClick={() => { setErro(''); setEditValor({ id: v.id, valor: v.valor != null ? String(v.valor).replace('.', ',') : '', linha: v.linha_digitavel ?? '', arquivo: null, categoria_id: v.categoria_id ?? '', vencimento: v.vencimento, forma: formaDe(v), pixChave: pixDe(v), beneficiario: v.beneficiario ?? fixaDe(v)?.beneficiario ?? '' }) }}>Editar</button>}
                  {v.linha_digitavel && <button className="link" onClick={() => copiar(v.linha_digitavel!, v.id)}>{copiado === v.id ? 'Copiado' : 'Copiar código'}</button>}
                  {formaDe(v) === 'pix' && pixDe(v) && v.status === 'aberta' && <button className="link" onClick={() => copiar(pixDe(v), v.id + 'chave')}>{copiado === v.id + 'chave' ? 'Copiada' : 'Copiar chave Pix'}</button>}
                  {v.pix_copia_cola && v.status === 'aberta' && <button className="link" onClick={() => copiar(v.pix_copia_cola!, v.id + 'pix')}>{copiado === v.id + 'pix' ? 'Copiado' : 'Copiar Pix'}</button>}
                  {v.boleto_path && <button className="link" onClick={() => abrirArquivo(v.boleto_path!)}>Ver boleto</button>}
                  {v.comprovante_path && <button className="link" onClick={() => abrirArquivo(v.comprovante_path!)}>Ver comprovante</button>}
                </div>
              )}
            </li>
          )
        })}
        {!visiveis.length && <li className="mut">Nenhum vencimento em aberto.</li>}
      </ul>
      <label className="mut sm check"><input type="checkbox" checked={mostrarPagas} onChange={(e) => setMostrarPagas(e.target.checked)} /> Mostrar as pagas deste mês</label>

      <div className="sub">
        <button className="link" onClick={() => setVerFixas(!verFixas)}>{verFixas ? 'Ocultar contas fixas' : `Contas fixas cadastradas (${fixas.length})`}</button>
        {verFixas && (
          <>
            {!formFixa && <button className="sec" onClick={() => { setFormFixa({ ...vazioFixa }); setErro('') }}>+ Conta fixa</button>}
            {formFixa && (
              <form className="form bloco" onSubmit={salvarFixa}>
                <label>Descrição<input value={formFixa.descricao} onChange={(e) => setFormFixa({ ...formFixa, descricao: e.target.value })} placeholder="Ex.: Energia" /></label>
                <div className="duas">
                  <label>Valor estimado (R$)<input inputMode="decimal" value={formFixa.valor} onChange={(e) => setFormFixa({ ...formFixa, valor: e.target.value })} placeholder="Opcional" /></label>
                  <label>Vence todo dia<input inputMode="numeric" value={formFixa.dia} onChange={(e) => setFormFixa({ ...formFixa, dia: e.target.value.replace(/\D/g, '') })} /></label>
                </div>
                <label>Categoria<select value={formFixa.categoria_id} onChange={(e) => setFormFixa({ ...formFixa, categoria_id: e.target.value })}><option value="">Escolha</option>{despesas.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}</select></label>
                <div className="duas">
                  <label>Conta<select value={formFixa.conta_id} onChange={(e) => setFormFixa({ ...formFixa, conta_id: e.target.value })}><option value="">Opcional</option>{base.contas.map((c) => <option key={c.id} value={c.id}>{c.apelido}</option>)}</select></label>
                </div>
                <FormaPagamento forma={formFixa.forma} pixChave={formFixa.pixChave} beneficiario={formFixa.beneficiario} onChange={(x) => setFormFixa({ ...formFixa, ...x })} />
                {erro && <p className="erro">{erro}</p>}
                <div className="linha"><button className="pri">Salvar</button><button type="button" className="sec" onClick={() => setFormFixa(null)}>Cancelar</button></div>
              </form>
            )}
            <ul className="itens">
              {fixas.map((f) => (
                <li key={f.id} className="coluna">
                  <div className="linha-item">
                    <div className="item-txt"><strong>{f.descricao}</strong><span className="mut sm">Todo dia {f.dia_vencimento} · {nomeCat(f.categoria_id)} · {nomeForma(f.forma)}{f.forma === 'pix' && f.pix_chave ? ` · ${f.beneficiario ? f.beneficiario + ' · ' : ''}${f.pix_chave}` : ''}</span></div>
                    <span className="valor">{f.valor != null ? brl(f.valor) : '—'}</span>
                  </div>
                  <div className="linha acoes-item">
                    <button className="link" onClick={() => setFormFixa({ id: f.id, descricao: f.descricao, valor: f.valor != null ? String(f.valor).replace('.', ',') : '', dia: String(f.dia_vencimento), categoria_id: f.categoria_id ?? '', forma: f.forma ?? 'boleto', conta_id: f.conta_id ?? '', pixChave: f.pix_chave ?? '', beneficiario: f.beneficiario ?? '' })}>Editar</button>
                    {confirma === f.id ? <button className="link perigo-txt" onClick={() => excluirFixa(f.id)}>Confirmar exclusão</button> : <button className="link" onClick={() => setConfirma(f.id)}>Excluir</button>}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  )
}
