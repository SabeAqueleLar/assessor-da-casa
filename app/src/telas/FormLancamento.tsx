import { useEffect, useMemo, useState } from 'react'
import { supabase, brl } from '../lib/supabase'
import type { Base, Lancamento, SugestaoIa } from '../lib/dados'
import { avisar } from '../lib/aviso'
import { acharRegra, enviarAnexo, hoje, iaInterpretar, normalizar, numero, somarMeses, ORIGENS, fmtData } from '../lib/dados'

type Props = {
  base: Base
  iaAtiva: boolean
  existente?: Lancamento
  onSalvo: () => void
  onCancelar?: () => void
  // Vindo da tela do Assessor: sugestão da IA e/ou anexo já escolhido.
  sugestao?: SugestaoIa | null
  arquivoInicial?: File | null
  descricaoInicial?: string
}

type Fonte = 'manual' | 'regra' | 'ia'

export default function FormLancamento({ base, iaAtiva, existente, onSalvo, onCancelar, sugestao, arquivoInicial, descricaoInicial }: Props) {
  const [texto, setTexto] = useState('')
  const [tipo, setTipo] = useState<Lancamento['tipo']>(existente?.tipo ?? 'despesa')
  const [valor, setValor] = useState(existente ? String(existente.valor).replace('.', ',') : '')
  const [descricao, setDescricao] = useState(existente?.descricao ?? descricaoInicial ?? '')
  const [estab, setEstab] = useState(existente?.estabelecimento ?? '')
  const [data, setData] = useState(existente?.data ?? hoje())
  const [origem, setOrigem] = useState(existente?.origem ?? 'pix')
  const [contaId, setContaId] = useState(existente?.conta_id ?? '')
  const [contaDestino, setContaDestino] = useState(existente?.conta_destino_id ?? '')
  const [cartaoId, setCartaoId] = useState(existente?.cartao_id ?? '')
  const [parcelas, setParcelas] = useState('1')
  const [categoriaId, setCategoriaId] = useState(existente?.categoria_id ?? '')
  const [fonte, setFonte] = useState<Fonte>(existente ? (existente.categorizado_por === 'regra' ? 'regra' : existente.categorizado_por === 'ia' ? 'ia' : 'manual') : 'manual')
  const [duvidaIa, setDuvidaIa] = useState(false)
  const [reembolso, setReembolso] = useState<Lancamento['reembolso']>(existente?.reembolso ?? null)
  const [sazonalId, setSazonalId] = useState<string>((existente as unknown as { sazonal_id?: string } | undefined)?.sazonal_id ?? '')
  const [arquivo, setArquivo] = useState<File | null>(arquivoInicial ?? null)
  const [erro, setErro] = useState('')
  const [aviso, setAviso] = useState('')
  const [duplicado, setDuplicado] = useState<string | null>(null)
  const [perguntaRegra, setPerguntaRegra] = useState<{ padrao: string; categoria_id: string; nome: string } | null>(null)
  const [ocupado, setOcupado] = useState(false)
  const [lendo, setLendo] = useState(false)
  // Campos secundários ficam recolhidos; abrem sozinhos ao editar ou quando já vêm preenchidos.
  const [maisOpcoes, setMaisOpcoes] = useState(() => !!existente)

  const resumoOpcoes = [
    data === hoje() ? 'hoje' : fmtData(data),
    estab.trim() || null,
    reembolso ? 'reembolso' : null,
    arquivo ? 'com anexo' : null,
  ].filter(Boolean).join(' · ')
  const categoriasTipo = useMemo(() => base.categorias.filter((c) => c.tipo === (tipo === 'receita' ? 'receita' : 'despesa')), [base.categorias, tipo])
  const nomeCat = (id: string) => base.categorias.find((c) => c.id === id)?.nome ?? ''

  // Regra por estabelecimento: aplica enquanto o usuário digita (sem IA, sem custo).
  useEffect(() => {
    if (existente || fonte === 'ia' || tipo === 'transferencia') return
    const alvo = estab || descricao
    const r = acharRegra(base.regras, alvo)
    if (r) { setCategoriaId(r.categoria_id); setFonte('regra') }
    else if (fonte === 'regra') { setFonte('manual'); setCategoriaId('') }
  }, [estab, descricao, base.regras, existente, fonte, tipo])

  useEffect(() => { if (origem === 'cartao' && !cartaoId && base.cartoes.length === 1) setCartaoId(base.cartoes[0].id) }, [origem, cartaoId, base.cartoes])

  async function interpretar() {
    if (!texto.trim()) return
    setLendo(true); setErro('')
    const r = await iaInterpretar(texto, base)
    setLendo(false)
    if (!r) { setErro('A IA não respondeu. Preencha abaixo.'); return }
    aplicar(r)
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (sugestao) aplicar(sugestao) }, [])

  function aplicar(r: SugestaoIa) {
    setTipo(r.tipo)
    if (r.valor != null) setValor(String(r.valor).replace('.', ','))
    setDescricao(r.descricao || '')
    setEstab(r.estabelecimento || '')
    if (r.data) setData(r.data)
    if (r.origem) setOrigem(r.origem)
    const regra = acharRegra(base.regras, r.estabelecimento || r.descricao || '')
    if (regra) { setCategoriaId(regra.categoria_id); setFonte('regra'); setDuvidaIa(false) }
    else {
      const cat = base.categorias.find((c) => c.nome === r.categoria)
      if (cat) { setCategoriaId(cat.id); setFonte('ia'); setDuvidaIa(!!r.duvida) }
    }
  }

  async function verificarDuplicado(v: number): Promise<string | null> {
    const ini = somarMeses(data, 0)
    const d = new Date(ini + 'T12:00')
    const menos = new Date(d); menos.setDate(d.getDate() - 1)
    const mais = new Date(d); mais.setDate(d.getDate() + 1)
    const iso = (x: Date) => x.toISOString().slice(0, 10)
    let q = supabase.from('lancamentos').select('id,descricao,valor,data,criado_por')
      .is('excluido_em', null).eq('valor', v).gte('data', iso(menos)).lte('data', iso(mais)).limit(1)
    if (existente) q = q.neq('id', existente.id)
    const { data: achados } = await q
    if (!achados?.length) return null
    const a = achados[0]
    const quem = base.membros.find((m) => m.user_id === a.criado_por)?.nome ?? 'alguém'
    return `Parece que ${quem} já lançou este gasto: ${a.descricao}, ${brl(a.valor)} em ${fmtData(a.data)}.`
  }

  async function salvar(ignorarDuplicado = false) {
    setErro(''); setAviso('')
    const v = numero(valor)
    if (!v || v <= 0) { setErro('Informe um valor maior que zero.'); return }
    if (!descricao.trim()) { setErro('Informe uma descrição.'); return }
    if (tipo !== 'transferencia' && !categoriaId) { setErro('Escolha uma categoria.'); return }
    if (tipo === 'transferencia' && (!contaId || !contaDestino)) { setErro('Escolha a conta de origem e a de destino.'); return }
    if (origem === 'cartao' && tipo === 'despesa' && !cartaoId) { setErro('Escolha o cartão.'); return }
    if (!existente && !ignorarDuplicado) {
      const dup = await verificarDuplicado(v)
      if (dup) { setDuplicado(dup); return }
    }
    setDuplicado(null); setOcupado(true)
    try {
      const anexo_path = arquivo ? await enviarAnexo(arquivo) : existente?.anexo_path ?? null
      const comum = {
        tipo, descricao: descricao.trim(), estabelecimento: estab.trim() || null,
        categoria_id: tipo === 'transferencia' ? null : categoriaId,
        conta_id: origem === 'cartao' && tipo === 'despesa' ? null : contaId || null,
        conta_destino_id: tipo === 'transferencia' ? contaDestino : null,
        cartao_id: origem === 'cartao' && tipo === 'despesa' ? cartaoId : null,
        origem: tipo === 'transferencia' ? 'pix' : origem,
        reembolso, anexo_path, sazonal_id: tipo === 'despesa' && sazonalId ? sazonalId : null,
      }
      const statusCat = fonte === 'ia' ? (duvidaIa ? 'duvida' : 'a_confirmar') : 'confirmada'
      if (existente) {
        const mudouCategoria = existente.categoria_id !== categoriaId
        const { error } = await supabase.from('lancamentos').update({
          ...comum, valor: v, data,
          status_categoria: mudouCategoria || existente.status_categoria !== 'confirmada' ? 'confirmada' : existente.status_categoria,
          categorizado_por: mudouCategoria ? 'manual' : existente.categorizado_por,
        }).eq('id', existente.id)
        if (error) throw error
        if (mudouCategoria) await sugerirRegra()
        else onSalvo()
        return
      }
      const n = origem === 'cartao' && tipo === 'despesa' ? Math.max(1, Math.min(48, parseInt(parcelas) || 1)) : 1
      const compra_id = n > 1 ? crypto.randomUUID() : null
      const parcela = Math.floor((v / n) * 100) / 100
      const linhas = Array.from({ length: n }, (_, i) => ({
        ...comum,
        valor: i === n - 1 ? Math.round((v - parcela * (n - 1)) * 100) / 100 : parcela,
        data: somarMeses(data, i),
        descricao: n > 1 ? `${descricao.trim()} (${i + 1}/${n})` : descricao.trim(),
        parcela_num: n > 1 ? i + 1 : null, parcela_total: n > 1 ? n : null, compra_id,
        status_categoria: statusCat,
        categorizado_por: tipo === 'transferencia' ? 'manual' : fonte,
      }))
      const { data: inseridos, error } = await supabase.from('lancamentos').insert(linhas).select('id')
      if (error) throw error
      const ids = (inseridos ?? []).map((x: { id: string }) => x.id)
      avisar(n > 1 ? `Lançado em ${n} parcelas` : `${tipo === 'receita' ? 'Receita lançada' : tipo === 'transferencia' ? 'Transferência lançada' : 'Lançado'}: ${brl(v)}`, async () => {
        await supabase.from('lancamentos').update({ excluido_em: new Date().toISOString() }).in('id', ids)
        avisar('Lançamento desfeito')
        onSalvo()
      })
      if (fonte === 'manual' && tipo !== 'transferencia') await sugerirRegra()
      else { limpar(); onSalvo() }
    } catch {
      setErro('Não foi possível salvar. Verifique a conexão e tente de novo.')
    } finally { setOcupado(false) }
  }

  async function sugerirRegra() {
    const padrao = normalizar(estab || descricao)
    if (!padrao || padrao.length < 3) { limpar(); onSalvo(); return }
    const existe = base.regras.find((r) => r.padrao === padrao)
    if (existe && existe.categoria_id === categoriaId) { limpar(); onSalvo(); return }
    setPerguntaRegra({ padrao, categoria_id: categoriaId, nome: nomeCat(categoriaId) })
  }

  async function responderRegra(sim: boolean) {
    if (sim && perguntaRegra) {
      await supabase.from('regras').upsert(
        { padrao: perguntaRegra.padrao, tipo_match: 'contem', categoria_id: perguntaRegra.categoria_id, excluido_em: null },
        { onConflict: 'padrao,tipo_match' },
      )
    }
    setPerguntaRegra(null); limpar(); onSalvo()
  }

  function limpar() {
    if (existente) return
    setTexto(''); setValor(''); setDescricao(''); setEstab(''); setData(hoje()); setParcelas('1')
    setCategoriaId(''); setFonte('manual'); setDuvidaIa(false); setReembolso(null); setArquivo(null); setSazonalId('')
    setMaisOpcoes(false)
  }

  if (perguntaRegra) {
    return (
      <div className="cartao destaque">
        <p>Sempre colocar <strong>{perguntaRegra.padrao}</strong> em <strong>{perguntaRegra.nome}</strong>?</p>
        <p className="mut sm">Assim os próximos lançamentos desse lugar entram categorizados sozinhos.</p>
        <div className="linha">
          <button className="pri" onClick={() => responderRegra(true)}>Sim, sempre</button>
          <button className="sec" onClick={() => responderRegra(false)}>Só desta vez</button>
        </div>
      </div>
    )
  }

  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); salvar() }}>
      {!existente && iaAtiva && !sugestao && !arquivoInicial && descricaoInicial === undefined && (
        <div className="ia">
          <label>Descreva com suas palavras
            <textarea rows={2} value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Ex.: 87,40 no Assaí no débito" />
          </label>
          <button type="button" className="sec" onClick={interpretar} disabled={lendo || !texto.trim()}>{lendo ? 'Lendo…' : 'Preencher com IA'}</button>
        </div>
      )}
      <div className="segmento" role="radiogroup" aria-label="Tipo">
        {(['despesa', 'receita', 'transferencia'] as const).map((t) => (
          <button type="button" key={t} role="radio" aria-checked={tipo === t} className={tipo === t ? 'on' : ''}
            onClick={() => { setTipo(t); setCategoriaId(''); setFonte('manual') }}>
            {t === 'despesa' ? 'Gasto' : t === 'receita' ? 'Receita' : 'Transferência'}
          </button>
        ))}
      </div>
      <div className="duas">
        <label>Valor (R$)<input inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value)} placeholder="0,00" required /></label>
        <label>Descrição<input value={descricao} onChange={(e) => setDescricao(e.target.value)} placeholder="Ex.: Mercado" required /></label>
      </div>

      {tipo === 'transferencia' ? (
        <div className="duas">
          <label>De<select value={contaId} onChange={(e) => setContaId(e.target.value)}><option value="">Escolha</option>{base.contas.map((c) => <option key={c.id} value={c.id}>{c.apelido}</option>)}</select></label>
          <label>Para<select value={contaDestino} onChange={(e) => setContaDestino(e.target.value)}><option value="">Escolha</option>{base.contas.map((c) => <option key={c.id} value={c.id}>{c.apelido}</option>)}</select></label>
        </div>
      ) : (
        <>
          <label>Categoria
            <select value={categoriaId} onChange={(e) => { setCategoriaId(e.target.value); setFonte('manual'); setDuvidaIa(false) }}>
              <option value="">Escolha</option>
              {tipo === 'despesa'
                ? base.grupos.map((g) => (
                    <optgroup key={g.id} label={g.nome}>
                      {categoriasTipo.filter((c) => c.grupo_id === g.id).map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
                    </optgroup>
                  ))
                : categoriasTipo.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
            </select>
          </label>
          {fonte === 'regra' && categoriaId && <p className="dica">Categoria pela regra salva.</p>}
          {fonte === 'ia' && categoriaId && <p className="dica">{duvidaIa ? 'A IA ficou em dúvida: confira esta.' : 'Sugerida pela IA. Fica "a confirmar".'}</p>}
          <label>{tipo === 'receita' ? 'Como entrou' : 'Como foi pago'}
            <select value={origem} onChange={(e) => setOrigem(e.target.value)}>
              {ORIGENS.filter((o) => tipo === 'despesa' || o.id !== 'cartao').map((o) => <option key={o.id} value={o.id}>{o.nome}</option>)}
            </select>
          </label>
          {origem === 'cartao' && tipo === 'despesa' && (
            <div className="duas">
              <label>Cartão<select value={cartaoId} onChange={(e) => setCartaoId(e.target.value)}><option value="">{base.cartoes.length ? 'Escolha' : 'Cadastre em Contas'}</option>{base.cartoes.map((c) => <option key={c.id} value={c.id}>{c.apelido} ({c.titular})</option>)}</select></label>
              {!existente && <label>Parcelas<input inputMode="numeric" value={parcelas} onChange={(e) => setParcelas(e.target.value.replace(/\D/g, ''))} /></label>}
            </div>
          )}
        </>
      )}

      <button type="button" className="mais-opcoes" onClick={() => setMaisOpcoes(!maisOpcoes)} aria-expanded={maisOpcoes}>
        <span>{maisOpcoes ? 'Menos opções' : 'Mais opções'}</span>
        <small className="mut">{maisOpcoes ? '' : resumoOpcoes}</small>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ transform: maisOpcoes ? 'rotate(180deg)' : 'none' }}><path d="m6 9 6 6 6-6" /></svg>
      </button>
      {maisOpcoes && (
        <div className="opcoes-extras form">
          <label>Data<input type="date" value={data} onChange={(e) => setData(e.target.value)} required /></label>
          {tipo !== 'transferencia' && (
            <label>Estabelecimento ou favorecido<input value={estab} onChange={(e) => setEstab(e.target.value)} placeholder="Ex.: Assaí" /></label>
          )}
          {tipo !== 'transferencia' && !(origem === 'cartao' && tipo === 'despesa') && (
            <label>Conta<select value={contaId} onChange={(e) => setContaId(e.target.value)}><option value="">{base.contas.length ? 'Escolha (opcional)' : 'Cadastre em Contas (opcional)'}</option>{base.contas.map((c) => <option key={c.id} value={c.id}>{c.apelido} ({c.titular})</option>)}</select></label>
          )}
          {tipo === 'despesa' && base.sazonais.length > 0 && (
            <label>É um gasto sazonal?
              <select value={sazonalId} onChange={(e) => setSazonalId(e.target.value)}>
                <option value="">Não</option>
                {base.sazonais.map((z) => <option key={z.id} value={z.id}>{z.nome}</option>)}
              </select>
            </label>
          )}
          {tipo === 'despesa' && (
            <label>Reembolso
              <select value={reembolso ?? ''} onChange={(e) => setReembolso((e.target.value || null) as Lancamento['reembolso'])}>
                <option value="">Não é reembolsável</option>
                <option value="solicitar">Solicitar reembolso</option>
                <option value="aguardando">Aguardando reembolso</option>
                <option value="reembolsado">Reembolsado</option>
              </select>
            </label>
          )}
          <label>Comprovante ou foto (opcional)
            <input type="file" accept="image/*,application/pdf" capture="environment" onChange={(e) => setArquivo(e.target.files?.[0] ?? null)} />
          </label>
          {existente?.anexo_path && !arquivo && <p className="dica">Já tem anexo. Escolha outro arquivo só se quiser trocar.</p>}
        </div>
      )}
      {arquivo && arquivoInicial === arquivo && <p className="dica">Anexo: {arquivo.name}</p>}

      {duplicado && (
        <div className="alerta">
          <p>{duplicado}</p>
          <div className="linha">
            <button type="button" className="pri" onClick={() => salvar(true)}>Não, é outro gasto</button>
            <button type="button" className="sec" onClick={() => setDuplicado(null)}>É o mesmo, cancelar</button>
          </div>
        </div>
      )}
      {erro && <p className="erro" role="alert">{erro}</p>}
      {aviso && <p className="ok" role="status">{aviso}</p>}
      {!duplicado && (
        <div className="linha">
          <button className="pri grande" disabled={ocupado}>{ocupado ? 'Salvando…' : existente ? 'Salvar alterações' : 'Lançar'}</button>
          {onCancelar && <button type="button" className="sec" onClick={onCancelar}>Cancelar</button>}
        </div>
      )}
    </form>
  )
}
