import { useState } from 'react'
import { supabase } from '../lib/supabase'
import type { Base } from '../lib/dados'
import { enviarAnexo, hoje, linkAnexo, numero, ORIGENS } from '../lib/dados'
import type { Venc } from './Vencimentos'
import FormaPagamento, { nomeForma, tipoChavePix } from './FormaPagamento'
import { avisar } from '../lib/aviso'
import { lerComprovante } from '../lib/comprovante'

export type FixaResumo = { id: string; forma: string | null; conta_id: string | null; pix_chave?: string | null; beneficiario?: string | null }

// Ações de uma conta a pagar, dentro da lista "A pagar": forma de pagamento, Paguei (com comprovante), Editar, copiar código/chave, ver arquivos.
export default function AcoesVenc({ v, fixa, base, onMudou }: { v: Venc; fixa?: FixaResumo; base: Base; onMudou: () => void }) {
  const hj = hoje()
  const despesas = base.categorias.filter((c) => c.tipo === 'despesa')
  const forma = v.forma ?? fixa?.forma ?? (v.linha_digitavel || v.boleto_path ? 'boleto' : '')
  const pix = v.pix_chave ?? fixa?.pix_chave ?? ''
  const quem = v.beneficiario ?? fixa?.beneficiario ?? ''
  const [pagando, setPagando] = useState<{ valor: string; data: string; forma: string; conta_id: string; cartao_id: string; arquivo: File | null } | null>(null)
  const [edit, setEdit] = useState<{ valor: string; linha: string; arquivo: File | null; categoria_id: string; vencimento: string; forma: string; pixChave: string; beneficiario: string } | null>(null)
  const [erro, setErro] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [copiado, setCopiado] = useState('')
  const [menu, setMenu] = useState(false)
  // Leitura do comprovante: preenche a data do pagamento (e o valor, se mudou) com o que está escrito nele.
  const [leitura, setLeitura] = useState<'' | 'lendo' | string>('')
  async function anexarComprovante(arq: File | null) {
    if (!pagando) return
    const atual = { ...pagando, arquivo: arq }
    setPagando(atual)
    if (!arq) { setLeitura(''); return }
    setLeitura('lendo')
    try {
      const r = await lerComprovante(arq)
      const usarData = !!r.data && r.data <= hj
      const usarValor = !!r.valor && Math.abs(r.valor - (numero(atual.valor) ?? 0)) >= 0.01
      setPagando((p) => p && ({ ...p, ...(usarData ? { data: r.data! } : {}), ...(usarValor ? { valor: String(r.valor).replace('.', ',') } : {}) }))
      const partes = [usarData && `data ${r.data!.slice(8, 10)}/${r.data!.slice(5, 7)}/${r.data!.slice(0, 4)}`,
        usarValor && `valor ${r.valor!.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}`].filter(Boolean)
      setLeitura(usarData ? `Lido do comprovante: ${partes.join(' e ')}. Confira.` : 'Não achei a data no comprovante: confira o campo Data.')
    } catch { setLeitura('Não consegui ler o comprovante: confira o campo Data.') }
  }

  async function copiar(texto: string, qual: string) {
    try { await navigator.clipboard.writeText(texto); setCopiado(qual); setTimeout(() => setCopiado(''), 2000) } catch { /* sem permissão */ }
  }
  async function abrir(caminho: string) {
    const url = await linkAnexo(caminho)
    if (url) window.open(url, '_blank', 'noopener')
  }

  async function confirmarPagamento() {
    if (!pagando) return
    setErro('')
    const valor = numero(pagando.valor)
    if (!valor) { setErro('Informe o valor pago.'); return }
    if (!pagando.arquivo) { setErro('Anexe o comprovante (foto, print ou PDF). Sem ele a conta não é marcada como paga.'); return }
    if (pagando.forma === 'cartao' && !pagando.cartao_id) { setErro('Escolha o cartão.'); return }
    setOcupado(true)
    try {
      const caminho = await enviarAnexo(pagando.arquivo)
      const ehCartao = pagando.forma === 'cartao'
      const { data: lanc, error: e1 } = await supabase.from('lancamentos').insert({
        tipo: 'despesa', descricao: v.descricao, estabelecimento: v.descricao, valor, data: pagando.data,
        categoria_id: v.categoria_id, origem: pagando.forma, conta_id: ehCartao ? null : pagando.conta_id || null,
        cartao_id: ehCartao ? pagando.cartao_id : null, anexo_path: caminho, vencimento_id: v.id,
      }).select('id').single()
      if (e1) throw e1
      const { error: e2 } = await supabase.from('vencimentos').update({ status: 'paga', pago_em: pagando.data, comprovante_path: caminho, lancamento_id: lanc.id }).eq('id', v.id)
      if (e2) throw e2
      setPagando(null); onMudou()
      avisar(`${v.descricao} paga`)
    } catch { setErro('Não foi possível registrar. Tente de novo.') } finally { setOcupado(false) }
  }

  async function salvarEdicao() {
    if (!edit) return
    if (edit.forma === 'pix' && !edit.pixChave.trim()) { setErro('Informe a chave Pix de quem recebe.'); return }
    setOcupado(true)
    try {
      const boleto_path = edit.arquivo ? await enviarAnexo(edit.arquivo) : undefined
      await supabase.from('vencimentos').update({
        valor: edit.valor.trim() ? numero(edit.valor) : null,
        linha_digitavel: edit.forma === 'boleto' ? edit.linha.replace(/\D/g, '') || null : null,
        forma: edit.forma, pix_chave: edit.forma === 'pix' ? edit.pixChave.trim() : null,
        beneficiario: edit.forma === 'pix' || edit.forma === 'dinheiro' ? edit.beneficiario.trim() || null : null,
        categoria_id: edit.categoria_id || null, vencimento: edit.vencimento, alerta: null,
        ...(boleto_path ? { boleto_path } : {}),
      }).eq('id', v.id)
      setEdit(null); onMudou(); avisar('Conta atualizada')
    } finally { setOcupado(false) }
  }

  if (pagando) return (
    <div className="form bloco">
      <div className="duas">
        <label>Valor pago (R$)<input inputMode="decimal" value={pagando.valor} onChange={(e) => setPagando({ ...pagando, valor: e.target.value })} /></label>
        <label>Data<input type="date" value={pagando.data} onChange={(e) => setPagando({ ...pagando, data: e.target.value })} /></label>
      </div>
      <label>Como pagou<select value={pagando.forma} onChange={(e) => setPagando({ ...pagando, forma: e.target.value })}>{ORIGENS.map((o) => <option key={o.id} value={o.id}>{o.nome}</option>)}</select></label>
      {pagando.forma === 'cartao'
        ? <label>Cartão<select value={pagando.cartao_id} onChange={(e) => setPagando({ ...pagando, cartao_id: e.target.value })}><option value="">Escolha</option>{base.cartoes.map((c) => <option key={c.id} value={c.id}>{c.apelido}</option>)}</select></label>
        : <label>Saiu da conta<select value={pagando.conta_id} onChange={(e) => setPagando({ ...pagando, conta_id: e.target.value })}><option value="">Escolha</option>{base.contas.map((c) => <option key={c.id} value={c.id}>{c.apelido}</option>)}</select></label>}
      {pagando.forma === 'pix' && pix && (
        <p className="forma-info sm"><span className="chave">Chave Pix: {pix}</span> <button type="button" className="link" onClick={() => copiar(pix, 'chave')}>{copiado === 'chave' ? 'Copiada' : 'Copiar'}</button></p>
      )}
      <label>Comprovante (obrigatório)<input type="file" accept="image/*,application/pdf" onChange={(e) => anexarComprovante(e.target.files?.[0] ?? null)} /></label>
      {leitura && <p className="dica">{leitura === 'lendo' ? 'Lendo a data do comprovante…' : leitura}</p>}
      {erro && <p className="erro">{erro}</p>}
      <div className="linha"><button className="pri" disabled={ocupado || leitura === 'lendo'} onClick={confirmarPagamento}>{ocupado ? 'Salvando…' : 'Confirmar pagamento'}</button><button className="sec" onClick={() => setPagando(null)}>Cancelar</button></div>
    </div>
  )

  if (edit) return (
    <div className="form bloco">
      <label>Valor (R$)<input inputMode="decimal" value={edit.valor} onChange={(e) => setEdit({ ...edit, valor: e.target.value })} /></label>
      <FormaPagamento forma={edit.forma} pixChave={edit.pixChave} beneficiario={edit.beneficiario} onChange={(x) => setEdit({ ...edit, ...x })} />
      {edit.forma === 'boleto' && <label>Código de barras<input inputMode="numeric" value={edit.linha} onChange={(e) => setEdit({ ...edit, linha: e.target.value })} /></label>}
      <div className="duas">
        <label>Vencimento<input type="date" value={edit.vencimento} onChange={(e) => setEdit({ ...edit, vencimento: e.target.value })} /></label>
        <label>Categoria<select value={edit.categoria_id} onChange={(e) => setEdit({ ...edit, categoria_id: e.target.value })}><option value="">Escolha</option>{despesas.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}</select></label>
      </div>
      <label>{edit.forma === 'boleto' ? 'Boleto' : 'Conta ou recibo'}<input type="file" accept="image/*,application/pdf" onChange={(e) => setEdit({ ...edit, arquivo: e.target.files?.[0] ?? null })} /></label>
      {erro && <p className="erro">{erro}</p>}
      <div className="linha"><button className="pri" disabled={ocupado} onClick={salvarEdicao}>Salvar</button><button className="sec" onClick={() => setEdit(null)}>Cancelar</button></div>
    </div>
  )

  // Conta já paga: lê a data escrita no comprovante e corrige o "pago em" e a data do lançamento.
  async function corrigirDataPeloComprovante() {
    if (!v.comprovante_path) return
    avisar('Lendo a data do comprovante…')
    try {
      const { data: arq, error } = await supabase.storage.from('anexos').download(v.comprovante_path)
      if (error || !arq) throw error
      const r = await lerComprovante(arq)
      if (!r.data || r.data > hj) { avisar('Não achei a data no comprovante.'); return }
      const br = `${r.data.slice(8, 10)}/${r.data.slice(5, 7)}/${r.data.slice(0, 4)}`
      if (r.data === v.pago_em) { avisar(`A data já está certa: ${br}.`); return }
      await supabase.from('vencimentos').update({ pago_em: r.data }).eq('id', v.id)
      if (v.lancamento_id) await supabase.from('lancamentos').update({ data: r.data }).eq('id', v.lancamento_id)
      avisar(`Data corrigida para ${br}, como está no comprovante.`); onMudou()
    } catch { avisar('Não consegui ler o comprovante.') }
  }
  const iniciarPagamento = () => { setErro(''); setLeitura(''); setMenu(false); setPagando({ valor: v.valor != null ? String(v.valor).replace('.', ',') : '', data: hj, forma: forma || 'boleto', conta_id: fixa?.conta_id ?? base.contas[0]?.id ?? '', cartao_id: base.cartoes[0]?.id ?? '', arquivo: null }) }
  const iniciarEdicao = () => { setErro(''); setMenu(false); setEdit({ valor: v.valor != null ? String(v.valor).replace('.', ',') : '', linha: v.linha_digitavel ?? '', arquivo: null, categoria_id: v.categoria_id ?? '', vencimento: v.vencimento, forma: forma || 'boleto', pixChave: pix, beneficiario: quem }) }
  // O que copiar para pagar: chave Pix, Pix copia e cola ou código de barras.
  const copia = v.status !== 'aberta' ? null
    : forma === 'pix' && pix ? { texto: pix, rotulo: 'Copiar chave Pix', ok: 'Chave copiada' }
    : v.pix_copia_cola ? { texto: v.pix_copia_cola, rotulo: 'Copiar Pix copia e cola', ok: 'Pix copiado' }
    : v.linha_digitavel ? { texto: v.linha_digitavel, rotulo: 'Copiar código de barras', ok: 'Código copiado' } : null
  const extras: { rotulo: string; fazer: () => void }[] = [
    ...(v.status === 'aberta' ? [{ rotulo: 'Editar conta', fazer: iniciarEdicao }] : []),
    ...(v.status === 'aberta' && v.linha_digitavel && copia?.texto !== v.linha_digitavel ? [{ rotulo: 'Copiar código de barras', fazer: () => copiar(v.linha_digitavel!, 'linha') }] : []),
    ...(v.status === 'aberta' && v.pix_copia_cola && copia?.texto !== v.pix_copia_cola ? [{ rotulo: 'Copiar Pix copia e cola', fazer: () => copiar(v.pix_copia_cola!, 'pixcc') }] : []),
    ...(v.boleto_path ? [{ rotulo: 'Ver boleto', fazer: () => abrir(v.boleto_path!) }] : []),
    ...(v.comprovante_path && v.status === 'aberta' ? [{ rotulo: 'Ver comprovante', fazer: () => abrir(v.comprovante_path!) }] : []),
    ...(v.comprovante_path && v.status === 'paga' ? [{ rotulo: 'Corrigir data pelo comprovante', fazer: corrigirDataPeloComprovante }] : []),
  ]

  return (
    <>
      {v.status === 'aberta' && forma === 'pix' && pix && <p className="chave-linha sm">{quem ? <strong>{quem}</strong> : null}{quem ? ' · ' : ''}{pix}{tipoChavePix(pix) ? <span className="mut"> ({tipoChavePix(pix)})</span> : null}</p>}
      {v.status === 'aberta' && forma === 'dinheiro' && quem && <p className="chave-linha sm">Pagar para <strong>{quem}</strong></p>}
      <div className="venc-linha">
        <span className="forma-info sm">
          {forma && <span className={`etq etq-${forma}`}>{nomeForma(forma)}</span>}
        </span>
        <span className="venc-botoes">
          {copia && (
            <button type="button" className="icone-acao" onClick={() => copiar(copia.texto, 'principal')} aria-label={copia.rotulo} title={copia.rotulo}>
              {copiado === 'principal'
                ? <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
                : <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" /></svg>}
            </button>
          )}
          {v.status === 'aberta'
            ? <button type="button" className="btn-acao" onClick={iniciarPagamento}>Paguei</button>
            : v.comprovante_path ? <button type="button" className="btn-acao leve" onClick={() => abrir(v.comprovante_path!)}>Comprovante</button> : null}
          {extras.length > 0 && (
            <button type="button" className="icone-acao" onClick={() => setMenu(!menu)} aria-label="Mais ações" aria-expanded={menu}>
              <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="12" cy="19" r="1.8" /></svg>
            </button>
          )}
        </span>
      </div>
      {copiado && copia && copiado === 'principal' && <p className="ok sm">{copia.ok}</p>}
      {(copiado === 'linha' || copiado === 'pixcc') && <p className="ok sm">Copiado</p>}
      {v.alerta && v.status === 'aberta' && <p className="erro sm">{v.alerta}</p>}
      {menu && (
        <div className="menu-acoes" role="menu">
          {extras.map((x) => <button key={x.rotulo} type="button" role="menuitem" onClick={() => { x.fazer(); setMenu(false) }}>{x.rotulo}</button>)}
        </div>
      )}
    </>
  )
}
