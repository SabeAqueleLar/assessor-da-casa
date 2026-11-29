import { useEffect, useRef, useState } from 'react'
import type { Base, SugestaoIa } from '../lib/dados'
import { iaInterpretar } from '../lib/dados'
import FormLancamento from './FormLancamento'
import { ReceberForm } from './Holerites'
import type { ReceitaH, SugestaoHolerite } from './Holerites'
import { supabase, brl } from '../lib/supabase'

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

type Msg = { id: number; de: 'eu' | 'assessor'; texto?: string; imagem?: string; arquivo?: string; audio?: boolean; digitando?: boolean; tom?: 'ok' | 'erro' }

// Conversa guardada enquanto o app está aberto (troca de aba não apaga).
let conversa: Msg[] = []
let proximoId = 1

export default function Captura({ base, iaAtiva, onSalvo, meuNome }: { base: Base; iaAtiva: boolean; onSalvo: () => void; meuNome: string }) {
  const [texto, setTexto] = useState('')
  const [arquivo, setArquivo] = useState<File | null>(null)
  const [previa, setPrevia] = useState<string | null>(null)
  const [gravando, setGravando] = useState(false)
  const [segundos, setSegundos] = useState(0)
  const [arraste, setArraste] = useState(0)
  const [parcial, setParcial] = useState('')
  const [dica, setDica] = useState('')
  const [lendo, setLendo] = useState(false)
  const [menu, setMenu] = useState(false)
  const [msgs, setMsgs] = useState<Msg[]>(conversa)
  const [etapa, setEtapa] = useState<Etapa>({ modo: 'captura' })
  const rec = useRef<Reconhecedor | null>(null)
  const fala = useRef('')
  const fimGravacao = useRef<'enviar' | 'cancelar'>('enviar')
  const inicioToque = useRef({ x: 0, t: 0 })
  const fotoRef = useRef<HTMLInputElement>(null)
  const pdfRef = useRef<HTMLInputElement>(null)
  const holeriteRef = useRef<HTMLInputElement>(null)
  const fimRef = useRef<HTMLDivElement>(null)
  const [ehHolerite, setEhHolerite] = useState(false)
  const [receitas, setReceitas] = useState<ReceitaH[]>([])
  const [receitaId, setReceitaId] = useState('')
  const ultimaSugestao = useRef<SugestaoIa | null>(null)
  const temVoz = !!construtorVoz()

  useEffect(() => { conversa = msgs; fimRef.current?.scrollIntoView({ block: 'end' }) }, [msgs, etapa])
  useEffect(() => {
    if (!arquivo || !arquivo.type.startsWith('image/')) { setPrevia(null); return }
    const u = URL.createObjectURL(arquivo); setPrevia(u)
    return () => URL.revokeObjectURL(u)
  }, [arquivo])
  useEffect(() => () => { fimGravacao.current = 'cancelar'; rec.current?.stop() }, [])
  useEffect(() => {
    if (!gravando) return
    setSegundos(0)
    const t = setInterval(() => setSegundos((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [gravando])

  const add = (m: Omit<Msg, 'id'>) => setMsgs((v) => [...v.filter((x) => !x.digitando), { ...m, id: proximoId++ }])

  // ---------- áudio estilo WhatsApp: segure para gravar, solte para enviar, deslize para a esquerda para cancelar
  function iniciarGravacao(e: React.PointerEvent<HTMLButtonElement>) {
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    inicioToque.current = { x: e.clientX, t: Date.now() }
    setArraste(0); setDica(''); setMenu(false)
    const r = criarReconhecedor()
    if (!r) { setDica('Este navegador não grava voz aqui. Use o microfone do teclado.'); return }
    fala.current = ''; fimGravacao.current = 'enviar'
    r.lang = 'pt-BR'; r.continuous = true; r.interimResults = true
    r.onresult = (ev) => {
      let meio = ''
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const t = ev.results[i][0].transcript
        if (ev.results[i].isFinal) fala.current = (fala.current ? fala.current.trimEnd() + ' ' : '') + t.trim(); else meio += t
      }
      setParcial(meio)
    }
    r.onerror = (ev) => { if (ev.error === 'not-allowed') setDica('Permita o microfone para o app nas configurações do navegador.') }
    r.onend = () => {
      setGravando(false); setParcial('')
      const dito = fala.current.trim()
      if (fimGravacao.current === 'enviar') {
        if (dito) enviar(dito, true)
        else if (Date.now() - inicioToque.current.t < 700) setDica('Segure o microfone enquanto fala e solte para enviar.')
        else setDica('Não entendi o áudio. Tente de novo, mais perto do microfone.')
      }
    }
    rec.current = r
    try { r.start(); setGravando(true); navigator.vibrate?.(30) } catch { setDica('Não foi possível usar o microfone agora.') }
  }
  function moverGravacao(e: React.PointerEvent<HTMLButtonElement>) {
    if (!gravando) return
    const dx = Math.min(0, e.clientX - inicioToque.current.x)
    setArraste(dx)
    if (dx < -110) { fimGravacao.current = 'cancelar'; rec.current?.stop(); setArraste(0); navigator.vibrate?.(15) }
  }
  function soltarGravacao() {
    setArraste(0)
    if (!rec.current) return
    if (Date.now() - inicioToque.current.t < 400) fimGravacao.current = 'enviar'
    rec.current.stop()
  }

  function escolher(f: File | null, holerite = false) { setArquivo(f); setEhHolerite(holerite && !!f); setMenu(false); setDica('') }

  async function abrirHolerite(arq: File | null, sug: SugestaoHolerite | null, funcionario: string | null, aviso?: string) {
    const { data } = await supabase.from('receitas_previstas').select('id,descricao,pessoa,tipo,valor,conta_id,dia,base_definida_em')
      .is('excluido_em', null).eq('tipo', 'regular').eq('ativo', true).order('pessoa').order('dia')
    const lista = (data ?? []) as ReceitaH[]
    setReceitas(lista)
    setReceitaId(lista.length ? receitaProvavel(lista, funcionario, meuNome, sug?.data_pagamento).id : '')
    setEtapa({ modo: 'holerite', arquivo: arq, sugestao: sug, funcionario, aviso })
  }

  async function enviar(textoAudio?: string, audio = false) {
    const msg = (textoAudio ?? texto).trim()
    const arq = arquivo, holerite = ehHolerite
    if (!msg && !arq) return
    add({ de: 'eu', texto: msg || undefined, audio, imagem: previa && arq ? URL.createObjectURL(arq) : undefined, arquivo: arq && !previa ? (holerite ? 'Holerite · ' : '') + arq.name : undefined })
    setTexto(''); setDica('')
    if (!iaAtiva) {
      add({ de: 'assessor', texto: 'A leitura automática ainda está desligada. Abri o lançamento para você completar.' })
      if (holerite) { await abrirHolerite(arq, null, null, 'Informe o valor líquido e confira.'); return }
      ultimaSugestao.current = null
      setEtapa({ modo: 'form', sugestao: null, arquivo: arq, descricao: msg, aviso: 'Confira e complete os campos.' })
      return
    }
    setLendo(true)
    setMsgs((v) => [...v, { id: proximoId++, de: 'assessor', digitando: true }])
    const r = await iaInterpretar(msg, base, arq).catch(() => null)
    setLendo(false)
    if (holerite || r?.eh_holerite) {
      const h = r?.holerite
      add({ de: 'assessor', texto: r ? 'Li o holerite. Confira o recebimento.' : 'Não consegui ler o holerite agora. Informe o valor líquido.' })
      await abrirHolerite(arq, h ? { valor_liquido: h.valor_liquido ?? r?.valor, competencia: h.competencia, data_pagamento: h.data_pagamento, itens: h.itens } : null,
        h?.funcionario ?? null, r ? 'Confira o que o Assessor leu do holerite.' : undefined)
      return
    }
    ultimaSugestao.current = r
    if (r) {
      const partes = [r.descricao || r.estabelecimento, r.valor != null ? brl(r.valor) : null, r.categoria].filter(Boolean)
      add({ de: 'assessor', texto: `Entendi: ${partes.join(' · ')}. Confira antes de salvar.` })
    } else add({ de: 'assessor', texto: 'Não consegui ler agora. Complete os campos.', tom: 'erro' })
    setEtapa(r
      ? { modo: 'form', sugestao: r, arquivo: arq, aviso: 'Confira o que o Assessor entendeu e ajuste se precisar.' }
      : { modo: 'form', sugestao: null, arquivo: arq, descricao: msg })
  }

  function voltar(salvou: boolean) {
    setEtapa({ modo: 'captura' })
    setArquivo(null); setEhHolerite(false)
    if (salvou) { add({ de: 'assessor', texto: '✓ Lançamento salvo.', tom: 'ok' }); onSalvo() }
    else add({ de: 'assessor', texto: 'Tudo bem, não salvei nada.' })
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

  const vazio = !texto.trim() && !arquivo
  const tempo = `${Math.floor(segundos / 60)}:${String(segundos % 60).padStart(2, '0')}`
  return (
    <section className="chat">
      <div className="chat-msgs" aria-live="polite">
        <div className="bolha assessor">
          Oi{meuNome ? `, ${meuNome}` : ''}! Me conte o que entrou ou saiu: escreva, <strong>segure o microfone</strong> para falar, ou mande um print, comprovante, PDF ou holerite pelo clipe.
          {!iaAtiva && <span className="mut sm"> A leitura automática está desligada: eu abro o lançamento para você completar.</span>}
        </div>
        {msgs.map((m) => (
          <div key={m.id} className={`bolha ${m.de}${m.tom ? ' ' + m.tom : ''}`}>
            {m.digitando ? <span className="digitando" aria-label="Lendo"><i /><i /><i /></span> : <>
              {m.imagem && <img src={m.imagem} alt="Anexo enviado" />}
              {m.arquivo && <span className="arq">📄 {m.arquivo}</span>}
              {m.texto && <span>{m.audio && <span aria-label="Áudio">🎤 </span>}{m.texto}</span>}
            </>}
          </div>
        ))}
        <div ref={fimRef} />
      </div>

      <div className="composer">
        {menu && (
          <div className="clipe-menu" role="menu">
            <button role="menuitem" onClick={() => fotoRef.current?.click()}><span>📷</span>Print ou foto</button>
            <button role="menuitem" onClick={() => pdfRef.current?.click()}><span>📄</span>PDF</button>
            <button role="menuitem" onClick={() => holeriteRef.current?.click()}><span>🧾</span>Holerite</button>
            <button role="menuitem" onClick={() => { setMenu(false); ultimaSugestao.current = null; setEtapa({ modo: 'form', sugestao: null, arquivo: null }) }}><span>✏️</span>Campo a campo</button>
          </div>
        )}
        <input ref={fotoRef} type="file" accept="image/*" hidden onChange={(e) => { escolher(e.target.files?.[0] ?? null); e.target.value = '' }} />
        <input ref={pdfRef} type="file" accept="application/pdf" hidden onChange={(e) => { escolher(e.target.files?.[0] ?? null); e.target.value = '' }} />
        <input ref={holeriteRef} type="file" accept="image/*,application/pdf" hidden onChange={(e) => { escolher(e.target.files?.[0] ?? null, true); e.target.value = '' }} />

        {arquivo && (
          <div className="anexado">
            {previa ? <img src={previa} alt="Prévia do anexo" /> : <span className="pdf" aria-hidden>PDF</span>}
            <span className="sm">{ehHolerite ? 'Holerite · ' : ''}{arquivo.name}</span>
            <button type="button" className="link" onClick={() => escolher(null)} aria-label="Tirar anexo">✕</button>
          </div>
        )}
        {dica && <p className="dica sm" role="status">{dica}</p>}

        <div className="barra-msg">
          {gravando ? (
            <div className="gravacao" style={{ transform: `translateX(${Math.max(arraste, -110) / 3}px)` }}>
              <span className="ponto-rec" aria-hidden />
              <span className="tempo">{tempo}</span>
              <span className="transcricao">{(fala.current + ' ' + parcial).trim() || 'Ouvindo…'}</span>
              <span className="cancelar mut sm" style={{ opacity: 1 + arraste / 110 }}>‹ deslize para cancelar</span>
            </div>
          ) : (
            <>
              <button type="button" className="clipe" onClick={() => setMenu((v) => !v)} aria-label="Anexar" aria-expanded={menu}>
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12.5 12.6 21a5.5 5.5 0 0 1-7.8-7.8l8.9-8.9a3.7 3.7 0 0 1 5.2 5.2l-8.9 8.9a1.8 1.8 0 0 1-2.6-2.6L16 7.4" /></svg>
              </button>
              <textarea rows={1} value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Mensagem" aria-label="Mensagem"
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) { e.preventDefault(); enviar() } }} />
            </>
          )}
          {vazio && temVoz ? (
            <button type="button" className={`redondo mic ${gravando ? 'ativo' : ''}`} aria-label="Segure para gravar um áudio"
              onPointerDown={iniciarGravacao} onPointerMove={moverGravacao} onPointerUp={soltarGravacao} onPointerCancel={soltarGravacao}
              onContextMenu={(e) => e.preventDefault()}>
              <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true"><path d="M12 15a3.5 3.5 0 0 0 3.5-3.5v-6a3.5 3.5 0 1 0-7 0v6A3.5 3.5 0 0 0 12 15Zm6-3.5a1 1 0 1 0-2 0 4 4 0 0 1-8 0 1 1 0 1 0-2 0 6 6 0 0 0 5 5.9V20H8.5a1 1 0 1 0 0 2h7a1 1 0 1 0 0-2H13v-2.6a6 6 0 0 0 5-5.9Z" /></svg>
            </button>
          ) : (
            <button type="button" className="redondo" onClick={() => enviar()} disabled={lendo || vazio} aria-label="Enviar">
              <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true"><path d="M3.4 20.4 21 12 3.4 3.6 3.3 10l12.6 2-12.6 2z" /></svg>
            </button>
          )}
        </div>
      </div>
    </section>
  )
}
