import { useEffect, useRef, useState } from 'react'
import type { Base, SugestaoIa } from '../lib/dados'
import { iaInterpretar } from '../lib/dados'
import FormLancamento from './FormLancamento'
import { ReceberForm } from './Holerites'
import type { ReceitaH, SugestaoHolerite } from './Holerites'
import { supabase } from '../lib/supabase'

// Tela inicial: manda um print, comprovante, mensagem ou áudio e o Assessor monta o lançamento.
// O áudio vira texto no próprio celular (reconhecimento de voz do Android), sem custo de IA.

type Reconhecedor = {
  lang: string; continuous: boolean; interimResults: boolean
  start: () => void; stop: () => void
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null
  onend: (() => void) | null; onerror: ((e: { error: string }) => void) | null
}

function construtorVoz() {
  const w = window as unknown as { SpeechRecognition?: new () => Reconhecedor; webkitSpeechRecognition?: new () => Reconhecedor }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}
function criarReconhecedor(): Reconhecedor | null {
  const C = construtorVoz()
  return C ? new C() : null
}

type Etapa = { modo: 'captura' }
  | { modo: 'form'; sugestao: SugestaoIa | null; arquivo: File | null; descricao?: string; aviso?: string }
  | { modo: 'holerite'; arquivo: File | null; sugestao: SugestaoHolerite | null; funcionario: string | null; aviso?: string }

const semAcento = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

// Escolhe a receita do holerite: pela pessoa (nome no holerite ou quem está usando) e pelo pagamento (dia 15 ou último dia).
function receitaProvavel(lista: ReceitaH[], funcionario: string | null, meuNome: string, dataPag: string | null | undefined) {
  const nomes = [...new Set(lista.map((r) => r.pessoa))]
  const pessoa = (funcionario && nomes.find((n) => semAcento(funcionario).includes(semAcento(n)))) || nomes.find((n) => n === meuNome) || nomes[0]
  const dia = Number((dataPag ?? new Date().toISOString().slice(0, 10)).slice(8, 10))
  const daPessoa = lista.filter((r) => r.pessoa === pessoa)
  return [...daPessoa].sort((a, b) => Math.abs((a.dia ?? 31) - dia) - Math.abs((b.dia ?? 31) - dia))[0] ?? lista[0]
}

export default function Captura({ base, iaAtiva, onSalvo, meuNome }: { base: Base; iaAtiva: boolean; onSalvo: () => void; meuNome: string }) {
  const [texto, setTexto] = useState('')
  const [arquivo, setArquivo] = useState<File | null>(null)
  const [previa, setPrevia] = useState<string | null>(null)
  const [ouvindo, setOuvindo] = useState(false)
  const [parcial, setParcial] = useState('')
  const [lendo, setLendo] = useState(false)
  const [erro, setErro] = useState('')
  const [ok, setOk] = useState('')
  const [etapa, setEtapa] = useState<Etapa>({ modo: 'captura' })
  const rec = useRef<Reconhecedor | null>(null)
  const fotoRef = useRef<HTMLInputElement>(null)
  const pdfRef = useRef<HTMLInputElement>(null)
  const holeriteRef = useRef<HTMLInputElement>(null)
  const [ehHolerite, setEhHolerite] = useState(false)
  const [receitas, setReceitas] = useState<ReceitaH[]>([])
  const [receitaId, setReceitaId] = useState('')
  const temVoz = !!construtorVoz()

  useEffect(() => {
    if (!arquivo || !arquivo.type.startsWith('image/')) { setPrevia(null); return }
    const u = URL.createObjectURL(arquivo); setPrevia(u)
    return () => URL.revokeObjectURL(u)
  }, [arquivo])

  useEffect(() => () => rec.current?.stop(), [])

  function falar() {
    if (ouvindo) { rec.current?.stop(); return }
    const r = criarReconhecedor()
    if (!r) { setErro('Este navegador não grava voz aqui. Use o microfone do teclado.'); return }
    setErro(''); setOk('')
    r.lang = 'pt-BR'; r.continuous = true; r.interimResults = true
    r.onresult = (e) => {
      let final = '', meio = ''
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript
        if (e.results[i].isFinal) final += t; else meio += t
      }
      if (final) setTexto((v) => (v ? v.trimEnd() + ' ' : '') + final.trim())
      setParcial(meio)
    }
    r.onerror = (e) => { if (e.error === 'not-allowed') setErro('Permita o microfone para o app nas configurações do navegador.') }
    r.onend = () => { setOuvindo(false); setParcial('') }
    rec.current = r
    r.start(); setOuvindo(true)
  }

  function escolher(f: File | null, holerite = false) { setArquivo(f); setEhHolerite(holerite && !!f); setErro(''); setOk('') }

  async function abrirHolerite(arq: File | null, sug: SugestaoHolerite | null, funcionario: string | null, aviso?: string) {
    const { data } = await supabase.from('receitas_previstas').select('id,descricao,pessoa,tipo,valor,conta_id,dia,base_definida_em')
      .is('excluido_em', null).eq('tipo', 'regular').eq('ativo', true).order('pessoa').order('dia')
    const lista = (data ?? []) as ReceitaH[]
    setReceitas(lista)
    setReceitaId(lista.length ? receitaProvavel(lista, funcionario, meuNome, sug?.data_pagamento).id : '')
    setEtapa({ modo: 'holerite', arquivo: arq, sugestao: sug, funcionario, aviso })
  }

  async function enviar() {
    if (ouvindo) rec.current?.stop()
    if (!texto.trim() && !arquivo) { setErro('Escreva, fale ou anexe algo.'); return }
    setErro(''); setOk('')
    if (!iaAtiva) {
      if (ehHolerite) { await abrirHolerite(arquivo, null, null, 'A leitura automática está aguardando a liberação da IA. Informe o valor líquido e confira.'); return }
      setEtapa({ modo: 'form', sugestao: null, arquivo, descricao: texto.trim(), aviso: 'A leitura automática está aguardando a liberação da IA. Confira e complete os campos.' })
      return
    }
    setLendo(true)
    const r = await iaInterpretar(texto.trim(), base, arquivo).catch(() => null)
    setLendo(false)
    if (ehHolerite || r?.eh_holerite) {
      const h = r?.holerite
      await abrirHolerite(arquivo, h ? { valor_liquido: h.valor_liquido ?? r?.valor, competencia: h.competencia, data_pagamento: h.data_pagamento, itens: h.itens } : null,
        h?.funcionario ?? null, r ? 'Confira o que o Assessor leu do holerite.' : 'Não consegui ler o holerite agora. Informe o valor líquido.')
      return
    }
    setEtapa(r
      ? { modo: 'form', sugestao: r, arquivo, aviso: 'Confira o que o Assessor entendeu e ajuste se precisar.' }
      : { modo: 'form', sugestao: null, arquivo, descricao: texto.trim(), aviso: 'Não consegui ler agora. Complete os campos.' })
  }

  function voltar(salvou: boolean) {
    setEtapa({ modo: 'captura' })
    if (salvou) { setTexto(''); setArquivo(null); setEhHolerite(false); setOk('Lançamento salvo.'); onSalvo() }
  }

  if (etapa.modo === 'holerite') {
    const r = receitas.find((x) => x.id === receitaId)
    return (
      <section className="cartao">
        <div className="cab"><h2>Holerite · confirmar recebimento</h2></div>
        {etapa.aviso && <p className="mut sm">{etapa.aviso}</p>}
        {!receitas.length ? (
          <div className="form">
            <p className="sm">Ainda não há salário cadastrado. Cadastre em <strong>Contas › Receitas previstas</strong> (recorrente, 2 vezes por mês) para o holerite definir o salário-base.</p>
            <div className="linha">
              <button className="pri" onClick={() => setEtapa({ modo: 'form', arquivo: etapa.arquivo, aviso: 'Lançando como receita avulsa.', descricao: 'Salário',
                sugestao: { tipo: 'receita', descricao: 'Salário', estabelecimento: null, valor: etapa.sugestao?.valor_liquido ?? null, data: etapa.sugestao?.data_pagamento ?? null, categoria: null, origem: null, duvida: false } })}>Lançar como receita avulsa</button>
              <button className="sec" onClick={() => voltar(false)}>Voltar</button>
            </div>
          </div>
        ) : (
          <>
            <label className="form"><span className="mut sm">De qual salário é este holerite?{etapa.funcionario ? ` (no holerite: ${etapa.funcionario})` : ''}</span>
              <select value={receitaId} onChange={(e) => setReceitaId(e.target.value)}>
                {receitas.map((x) => <option key={x.id} value={x.id}>{x.descricao} · {x.pessoa}</option>)}
              </select>
            </label>
            {r && <ReceberForm key={r.id} r={r} base={base} arquivoInicial={etapa.arquivo} sugestao={etapa.sugestao} onFim={() => voltar(true)} onCancelar={() => voltar(false)} />}
          </>
        )}
      </section>
    )
  }

  if (etapa.modo === 'form') {
    return (
      <section className="cartao">
        <div className="cab"><h2>Confirmar lançamento</h2></div>
        {etapa.aviso && <p className="mut sm">{etapa.aviso}</p>}
        <FormLancamento base={base} iaAtiva={iaAtiva} sugestao={etapa.sugestao} arquivoInicial={etapa.arquivo}
          descricaoInicial={etapa.descricao ?? ''} onSalvo={() => voltar(true)} onCancelar={() => voltar(false)} />
      </section>
    )
  }

  return (
    <section className="pilha">
      <div className="cartao captura">
        <h2>O que entrou ou saiu?</h2>
        <p className="mut sm">Mande um print, a foto do comprovante, um PDF, o holerite, escreva ou fale. {iaAtiva ? 'O Assessor preenche e você confere.' : 'Enquanto a IA não é liberada, você confere e completa os campos.'}</p>

        <div className="anexar">
          <button type="button" className="anexo-btn" onClick={() => fotoRef.current?.click()}><span aria-hidden>📷</span>Print ou foto</button>
          <button type="button" className="anexo-btn" onClick={() => pdfRef.current?.click()}><span aria-hidden>📄</span>PDF</button>
          <button type="button" className="anexo-btn" onClick={() => holeriteRef.current?.click()}><span aria-hidden>🧾</span>Holerite</button>
          <button type="button" className={`anexo-btn ${ouvindo ? 'gravando' : ''}`} onClick={falar} disabled={!temVoz} aria-pressed={ouvindo}>
            <span aria-hidden>{ouvindo ? '⏹' : '🎤'}</span>{ouvindo ? 'Parar' : 'Áudio'}
          </button>
        </div>
        <input ref={fotoRef} type="file" accept="image/*" hidden onChange={(e) => { escolher(e.target.files?.[0] ?? null); e.target.value = '' }} />
        <input ref={pdfRef} type="file" accept="application/pdf" hidden onChange={(e) => { escolher(e.target.files?.[0] ?? null); e.target.value = '' }} />
        <input ref={holeriteRef} type="file" accept="image/*,application/pdf" hidden onChange={(e) => { escolher(e.target.files?.[0] ?? null, true); e.target.value = '' }} />

        {arquivo && (
          <div className="anexado">
            {previa ? <img src={previa} alt="Prévia do anexo" /> : <span className="pdf" aria-hidden>PDF</span>}
            <span className="sm">{ehHolerite ? 'Holerite · ' : ''}{arquivo.name}</span>
            <button type="button" className="sec" onClick={() => escolher(null)}>Tirar</button>
          </div>
        )}

        <label className="msg">
          <span className="sr">Mensagem</span>
          <textarea rows={3} value={texto + (parcial ? (texto ? ' ' : '') + parcial : '')} onChange={(e) => setTexto(e.target.value)}
            placeholder="Ex.: 87,40 no Assaí no débito · Paguei a conta de luz · Recebi o reembolso do plano" />
        </label>
        {ouvindo && <p className="ok sm" role="status">Ouvindo… fale e toque em Parar quando terminar.</p>}

        {erro && <p className="erro" role="alert">{erro}</p>}
        {ok && <p className="ok" role="status">{ok}</p>}
        <button className="pri" onClick={enviar} disabled={lendo}>{lendo ? 'Lendo…' : 'Enviar'}</button>
        <button className="link" onClick={() => setEtapa({ modo: 'form', sugestao: null, arquivo: null })}>Lançar sem anexo, campo a campo</button>
      </div>
    </section>
  )
}
