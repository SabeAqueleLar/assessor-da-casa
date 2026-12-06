import { useEffect, useRef, useState } from 'react'
import type { Base, SugestaoIa } from '../lib/dados'
import { acharRegra, enviarAnexo, fmtData, hoje, iaInterpretar, linkAnexo, normalizar, numero, somarMeses, ORIGENS } from '../lib/dados'
import CartaoChat from './CartaoChat'
import type { Campo, LancChat, Rascunho } from './CartaoChat'
import FormLancamento from './FormLancamento'
import { nomeProjeto, projetoPadrao } from '../lib/projetos'
import { Icone } from '../lib/icones'
import { NovoSalario, ReceberForm, diaDoSalario, marcarHolerite, pistasDoAssunto, salarioCompativel, variaveisDoHolerite } from './Holerites'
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
  | { modo: 'holerite'; arquivo: File | null; sugestao: SugestaoHolerite | null; funcionario: string | null; aviso?: string; arquivoPath?: string | null; recebidoId?: string; msgId?: number }

const semAcento = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

// Escolhe a receita do holerite: pela pessoa (nome no holerite ou quem está usando) e pelo pagamento (dia 15 ou último dia).
function receitaProvavel(lista: ReceitaH[], funcionario: string | null, meuNome: string, dataPag: string | null | undefined) {
  const nomes = [...new Set(lista.map((r) => r.pessoa))]
  const pessoa = (funcionario && nomes.find((n) => semAcento(funcionario).includes(semAcento(n)))) || nomes.find((n) => n === meuNome) || nomes[0]
  const dia = Number((dataPag ?? new Date().toISOString().slice(0, 10)).slice(8, 10))
  const daPessoa = lista.filter((r) => r.pessoa === pessoa)
  return [...daPessoa].sort((a, b) => Math.abs((a.dia ?? 31) - dia) - Math.abs((b.dia ?? 31) - dia))[0] ?? lista[0]
}

type Botao = { rotulo: string; acao: string }
// Mensagem salva no banco (tabela chat_mensagens), compartilhada entre os dois. autor nulo = Assessor.
export type Linha = {
  id: number; autor: string | null; texto: string | null; audio: boolean; anexo_path: string | null; anexo_nome: string | null
  lanc: LancChat | null; botoes: Botao[] | null; tom: string | null; criado_em: string; excluido_em: string | null; para?: 'assessor' | 'conversa'; ref?: number | null
}
type NovaMsg = { de?: 'assessor'; texto?: string | null; tom?: string; botoes?: Botao[]; lanc?: LancChat; ref?: number }

// Cache enquanto o app está aberto: trocar de aba não recarrega tudo.
let cache: Linha[] = []
const lancCache = new Map<number, LancChat>()
const POR_PAGINA = 50
const ehImagem = (p: string | null) => !!p && /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(p)

function rotuloDia(dia: string) {
  const d = new Date(), iso = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`
  if (dia === iso(d)) return 'Hoje'
  d.setDate(d.getDate() - 1)
  if (dia === iso(d)) return 'Ontem'
  return `${dia.slice(8, 10)}/${dia.slice(5, 7)}${dia.slice(0, 4) !== String(new Date().getFullYear()) ? '/' + dia.slice(0, 4) : ''}`
}

function AnexoImg({ caminho }: { caminho: string }) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => { linkAnexo(caminho).then(setUrl).catch(() => setUrl(null)) }, [caminho])
  return url ? <img src={url} alt="Anexo enviado" /> : <span className="arq">🖼️ Imagem</span>
}

// Lido ao carregar o app (antes do PIN e antes de a URL ser limpa): o app foi aberto pelo "Compartilhar"?
let veioDeCompartilhar = new URLSearchParams(window.location.search).has('compartilhado')

export default function Captura({ base, iaAtiva, onSalvo, meuNome, meuId, compacto = false }: { base: Base; iaAtiva: boolean; onSalvo: () => void; meuNome: string; meuId: string; compacto?: boolean }) {
  // No Início a conversa aparece resumida (últimas mensagens), com a opção de abrir inteira.
  const [verTudo, setVerTudo] = useState(!compacto)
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
  const [linhas, setLinhas] = useState<Linha[]>(cache)
  const [digitando, setDigitando] = useState(false)
  const [temMais, setTemMais] = useState(false)
  const [selecionada, setSelecionada] = useState<number | null>(null)
  const [buscando, setBuscando] = useState(false)
  const [termo, setTermo] = useState('')
  const [achados, setAchados] = useState<Linha[] | null>(null)
  // Com quem estou falando: o Assessor (lança e responde) ou o outro membro (conversa, o Assessor ignora).
  const [modo, setModo] = useState<'assessor' | 'conversa'>('assessor')
  const outros = base.membros.filter((x) => x.user_id !== meuId)
  const nomeOutro = outros.map((x) => x.nome).join(' e ') || 'Conversa'
  const lancRef = useRef(lancCache)
  const fila = useRef<Promise<unknown>>(Promise.resolve())
  const rolarFim = useRef(true)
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
  // Dicas de primeiro uso: uma de cada vez, somem quando a pessoa usa o recurso ou fecha a dica.
  const [dicasVistas, setDicasVistas] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem('assessor-dicas') ?? '[]') } catch { return [] } })
  const marcarDica = (id: string) => setDicasVistas((v) => {
    if (v.includes(id)) return v
    const n = [...v, id]
    try { localStorage.setItem('assessor-dicas', JSON.stringify(n)) } catch { /* sem armazenamento */ }
    return n
  })
  const dicaUso = [
    { id: 'anexar', texto: 'Toque no clipe para mandar print, foto, PDF ou holerite.' },
    ...(temVoz ? [{ id: 'audio', texto: 'Segure o microfone para gravar um áudio. Solte para enviar, arraste para o lado para cancelar.' }] : []),
    { id: 'conversa', texto: `Toque em ${nomeOutro} para conversar sem lançar nada.` },
  ].find((d) => !dicasVistas.includes(d.id))

  // ---------- conversa no banco: carrega, recebe em tempo real e grava em ordem
  function aplicar(rows: Linha[]) {
    // O eco do realtime pode chegar com uma versão antiga do cartão (ex.: ainda "pendente" depois de lançado).
    // Só aceita o que vier do servidor se for igual ou mais novo que o que está na tela.
    const maisNovo = (r: Linha) => !r.lanc || (r.lanc.v ?? 0) >= (lancRef.current.get(r.id)?.v ?? 0)
    rows = rows.map((r) => (maisNovo(r) ? r : { ...r, lanc: lancRef.current.get(r.id)! }))
    for (const r of rows) if (r.lanc) lancRef.current.set(r.id, r.lanc)
    setLinhas((prev) => {
      const m = new Map(prev.map((x) => [x.id, x]))
      // Mensagem apagada some do chat (nos dois celulares).
      for (const r of rows) { if (r.excluido_em) m.delete(r.id); else m.set(r.id, r) }
      const n = [...m.values()].sort((a, b) => a.id - b.id)
      cache = n
      return n
    })
  }
  useEffect(() => {
    let vivo = true
    supabase.from('chat_mensagens').select('*').is('excluido_em', null).order('id', { ascending: false }).limit(POR_PAGINA).then(({ data }) => {
      if (!vivo || !data) return
      setTemMais(data.length === POR_PAGINA)
      rolarFim.current = !compacto
      aplicar(data as Linha[])
    })
    const canal = supabase.channel('chat-casa')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_mensagens' }, (p) => {
        if (p.new && (p.new as Linha).id) { rolarFim.current = true; aplicar([p.new as Linha]) }
      })
      .subscribe()
    return () => { vivo = false; supabase.removeChannel(canal) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (rolarFim.current) fimRef.current?.scrollIntoView({ block: 'end' }); rolarFim.current = false }, [linhas, etapa, digitando])

  async function carregarAnteriores() {
    const menor = linhas[0]?.id
    if (!menor) return
    const { data } = await supabase.from('chat_mensagens').select('*').is('excluido_em', null).lt('id', menor).order('id', { ascending: false }).limit(POR_PAGINA)
    setTemMais((data ?? []).length === POR_PAGINA)
    aplicar((data ?? []) as Linha[])
  }

  // Grava mensagens em fila, para a ordem da conversa ficar certa.
  function inserir(campos: Partial<Linha>): Promise<number> {
    const tarefa = fila.current.then(async () => {
      const { data, error } = await supabase.from('chat_mensagens').insert(campos).select('*').single()
      if (error || !data) throw error ?? new Error('sem retorno')
      rolarFim.current = true
      aplicar([data as Linha])
      return (data as Linha).id
    })
    fila.current = tarefa.catch(() => undefined)
    return tarefa
  }
  const add = (m: NovaMsg) => { setDigitando(false); return inserir({ autor: null, texto: m.texto ?? null, tom: m.tom ?? null, botoes: m.botoes ?? null, lanc: m.lanc ?? null, ...(m.ref ? { ref: m.ref } : {}) }).catch(() => 0) }
  // Atualiza o cartão de lançamento no banco (os dois celulares veem a mudança).
  function sync(id: number) {
    const l = lancRef.current.get(id)
    if (!l) return
    l.v = (l.v ?? 0) + 1
    const copia = JSON.parse(JSON.stringify(l)) as LancChat
    setLinhas((prev) => { const n = prev.map((x) => (x.id === id ? { ...x, lanc: copia } : x)); cache = n; return n })
    fila.current = fila.current.then(() => supabase.from('chat_mensagens').update({ lanc: copia }).eq('id', id)).catch(() => undefined)
  }
  function perguntaAtual() {
    let achado: { msgId: number; campo: 'valor' | 'categoria' | 'cartao' } | null = null
    for (const [id, l] of lancRef.current) {
      if (l.estado === 'pendente' && l.aberta && l.falta && l.autor === meuId && (!achado || id > achado.msgId)) achado = { msgId: id, campo: l.falta as 'valor' | 'categoria' | 'cartao' }
    }
    return achado
  }
  async function apagarMensagem(id: number) {
    setSelecionada(null)
    const quando = new Date().toISOString()
    await supabase.from('chat_mensagens').update({ excluido_em: quando }).eq('id', id).eq('autor', meuId)
    aplicar(linhas.filter((x) => x.id === id).map((x) => ({ ...x, excluido_em: quando })))
  }
  async function buscar(e?: React.FormEvent) {
    e?.preventDefault()
    const t = termo.trim().replace(/[%,()*]/g, ' ')
    if (!t) { setAchados(null); return }
    const { data } = await supabase.from('chat_mensagens').select('*').is('excluido_em', null)
      .or(`texto.ilike.*${t}*,lanc->r->>descricao.ilike.*${t}*`).order('id', { ascending: false }).limit(40)
    setAchados((data ?? []) as Linha[])
  }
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


  // ---------- áudio estilo WhatsApp: segure para gravar, solte para enviar, deslize para a esquerda para cancelar
  function iniciarGravacao(e: React.PointerEvent<HTMLButtonElement>) {
    e.preventDefault()
    marcarDica('audio')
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

  // Arquivo recebido pelo "Compartilhar" do celular: anexa e manda direto para o Assessor ler e conferir se já foi lançado.
  const [enviarCompartilhado, setEnviarCompartilhado] = useState(false)
  useEffect(() => {
    if (!veioDeCompartilhar || !('caches' in window)) return
    veioDeCompartilhar = false
    ;(async () => {
      const cache = await caches.open('compartilhado')
      const rArq = await cache.match('/compartilhado/arquivo'), rTxt = await cache.match('/compartilhado/texto')
      const txt = rTxt ? (await rTxt.text()).trim() : ''
      if (rArq) {
        const blob = await rArq.blob()
        const nome = decodeURIComponent(rArq.headers.get('X-Nome') ?? 'arquivo')
        setArquivo(new File([blob], nome, { type: blob.type || rArq.headers.get('Content-Type') || '' }))
      }
      for (const k of await cache.keys()) await cache.delete(k)
      // Texto que outros apps mandam junto com o arquivo ("Enviado pelo Acrobat… https://…") não é informação do gasto.
      if (txt && !(rArq && (/https?:\/\//.test(txt) || txt.length > 80)) && !/^https?:\/\/\S+$/.test(txt)) setTexto(txt.slice(0, 500))
      if (rArq || txt) { setModo('assessor'); setEnviarCompartilhado(true) }
    })().catch(() => {})
  }, [])
  useEffect(() => {
    if (!enviarCompartilhado) return
    setEnviarCompartilhado(false)
    enviar()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enviarCompartilhado])

  function escolher(f: File | null, holerite = false) { setArquivo(f); setEhHolerite(holerite && !!f); setMenu(false); setDica('') }

  async function abrirHolerite(arq: File | null, sug: SugestaoHolerite | null, funcionario: string | null, aviso?: string, extra?: { arquivoPath?: string | null; recebidoId?: string; msgId?: number; receitaId?: string | null }) {
    const { data } = await supabase.from('receitas_previstas').select('id,descricao,pessoa,tipo,valor,conta_id,dia,base_definida_em')
      .is('excluido_em', null).eq('tipo', 'regular').eq('ativo', true).order('pessoa').order('dia')
    const lista = (data ?? []) as ReceitaH[]
    setReceitas(lista)
    // Holerite do e-mail: só usa um salário que bata com o dia do crédito; senão oferece criar o salário certo.
    const dia = diaDoSalario(sug?.data_pagamento, (sug?.detalhe ?? []).some((i) => i.tipo === 'provento' && /adiant|quinzen/i.test(i.descricao)))
    setReceitaId(extra?.recebidoId ? salarioCompativel(lista, dia, funcionario, extra.receitaId)?.id ?? ''
      : extra?.receitaId && lista.some((x) => x.id === extra.receitaId) ? extra.receitaId : lista.length ? receitaProvavel(lista, funcionario, meuNome, sug?.data_pagamento).id : '')
    setEtapa({ modo: 'holerite', arquivo: arq, sugestao: sug, funcionario, aviso, arquivoPath: extra?.arquivoPath, recebidoId: extra?.recebidoId, msgId: extra?.msgId })
  }

  // ---------- lançamento dentro do chat
  const nomeCat = (id: string | null) => base.categorias.find((c) => c.id === id)?.nome ?? ''
  const tirarBotoes = (id: number) => {
    setLinhas((prev) => prev.map((x) => (x.id === id ? { ...x, botoes: null } : x)))
    fila.current = fila.current.then(() => supabase.from('chat_mensagens').update({ botoes: null }).eq('id', id)).catch(() => undefined)
  }

  function rascunhoDe(r: SugestaoIa, anexo_path: string | null): Rascunho {
    const tipo = r.tipo === 'receita' ? 'receita' : 'despesa'
    const regra = acharRegra(base.regras, r.estabelecimento || r.descricao || '')
    const cat = regra?.categoria_id ?? base.categorias.find((c) => c.nome === r.categoria && c.tipo === tipo)?.id ?? null
    const origem = r.origem && ORIGENS.some((o) => o.id === r.origem) ? r.origem : 'pix'
    return {
      tipo, valor: r.valor != null && r.valor > 0 ? r.valor : null, descricao: r.descricao || r.estabelecimento || 'Lançamento', estab: r.estabelecimento,
      data: r.data || hoje(), origem, categoria_id: cat,
      cartao_id: origem === 'cartao' && tipo === 'despesa' && base.cartoes.length === 1 ? base.cartoes[0].id : null,
      parcelas: 1, fonte: regra ? 'regra' : cat ? 'ia' : 'manual', duvida: !regra && !!cat && !!r.duvida, anexo_path,
    }
  }
  const faltando = (r: Rascunho) => (!r.valor ? 'valor' : !r.categoria_id ? 'categoria' : r.origem === 'cartao' && r.tipo === 'despesa' && !r.cartao_id ? 'cartao' : null)

  function linhasDe(r: Rascunho) {
    const ehCartao = r.origem === 'cartao' && r.tipo === 'despesa'
    const n = ehCartao ? r.parcelas : 1
    const v = r.valor ?? 0
    const parcela = Math.floor((v / n) * 100) / 100
    const compra_id = n > 1 ? crypto.randomUUID() : null
    return Array.from({ length: n }, (_, i) => ({
      tipo: r.tipo, descricao: n > 1 ? `${r.descricao} (${i + 1}/${n})` : r.descricao, estabelecimento: r.estab,
      valor: i === n - 1 ? Math.round((v - parcela * (n - 1)) * 100) / 100 : parcela, data: somarMeses(r.data, i),
      categoria_id: r.categoria_id, cartao_id: ehCartao ? r.cartao_id : null, conta_id: null, origem: r.origem,
      anexo_path: r.anexo_path, parcela_num: n > 1 ? i + 1 : null, parcela_total: n > 1 ? n : null, compra_id,
      ...(r.so_eu !== undefined ? { so_eu: r.so_eu } : {}),
      status_categoria: r.fonte === 'ia' ? (r.duvida ? 'duvida' : 'a_confirmar') : 'confirmada', categorizado_por: r.fonte,
    }))
  }

  async function duplicado(r: Rascunho) {
    const d = new Date(r.data + 'T12:00')
    const iso = (x: Date) => x.toISOString().slice(0, 10)
    const menos = new Date(d); menos.setDate(d.getDate() - 1)
    const mais = new Date(d); mais.setDate(d.getDate() + 1)
    const { data } = await supabase.from('lancamentos').select('descricao,valor,data,criado_por').is('excluido_em', null)
      .eq('valor', r.valor).gte('data', iso(menos)).lte('data', iso(mais)).limit(1)
    const a = data?.[0]
    if (!a) return null
    const quem = base.membros.find((m) => m.user_id === a.criado_por)?.nome ?? 'alguém'
    return `Parece que ${quem} já lançou isso: ${a.descricao}, ${brl(a.valor)} em ${fmtData(a.data)}. Lanço mesmo assim?`
  }

  // Confere o que falta; se estiver completo, lança.
  async function avancar(msgId: number, ignorarDuplicado = false) {
    const l = lancRef.current.get(msgId)
    if (!l || l.estado !== 'pendente') return
    const falta = faltando(l.r)
    l.falta = falta; sync(msgId)
    if (falta) {
      l.aberta = true; sync(msgId)
      add({ ref: msgId, de: 'assessor', texto: falta === 'valor' ? 'Qual foi o valor?' : falta === 'categoria' ? 'Em qual categoria entra? Toque em "Categoria?" acima ou escreva o nome.' : 'Em qual cartão? Toque em "Qual cartão?" acima.' })
      return
    }
    // Conta do mês (água, luz, escola…): pergunta se já foi paga, com opções para tocar.
    if (l.r.tipo === 'despesa' && l.r.origem !== 'cartao' && l.r.pago !== true && contaMensal(l.r.categoria_id)) {
      if (l.r.pago !== undefined) return
      l.r = { ...l.r, pago: null }; sync(msgId)
      add({ ref: msgId, de: 'assessor', texto: `Essa conta de ${nomeCat(l.r.categoria_id)} já foi paga?`, botoes: [{ rotulo: '✅ Já paguei', acao: `pago-sim:${msgId}` }, { rotulo: '⏳ Ainda não', acao: `pago-nao:${msgId}` }] })
      return
    }
    if (!ignorarDuplicado) {
      const dup = await duplicado(l.r)
      if (dup) { add({ ref: msgId, de: 'assessor', texto: dup, botoes: [{ rotulo: 'Lançar mesmo assim', acao: `dup-sim:${msgId}` }, { rotulo: 'Não lançar', acao: `dup-nao:${msgId}` }] }); return }
    }
    l.estado = 'salvando'; sync(msgId)
    const { data, error } = await supabase.from('lancamentos').insert(linhasDe(l.r)).select('id')
    if (error) { l.estado = 'pendente'; sync(msgId); add({ ref: msgId, de: 'assessor', texto: 'Não consegui salvar. Verifique a conexão e toque em qualquer informação para tentar de novo.', tom: 'erro' }); return }
    l.ids = (data ?? []).map((x: { id: string }) => x.id); l.estado = 'salvo'; l.falta = null; sync(msgId)
    if (l.r.duvida) add({ ref: msgId, de: 'assessor', texto: `Lancei em ${nomeCat(l.r.categoria_id)}, mas fiquei na dúvida. Se não for, toque na categoria para trocar.` })
    onSalvo()
  }

  function contaMensal(catId: string | null) {
    const c = base.categorias.find((x) => x.id === catId)
    const g = base.grupos.find((x) => x.id === c?.grupo_id)
    return !!c && c.conta_mensal !== false && !!g && /custos? fixos?/i.test(g.nome)
  }

  // Conta ainda não paga: oferece datas de vencimento para tocar (mesmo dia da última conta dessa categoria).
  async function perguntarVencimento(msgId: number) {
    const l = lancRef.current.get(msgId)
    if (!l) return
    const { data } = await supabase.from('vencimentos').select('vencimento').is('excluido_em', null).eq('categoria_id', l.r.categoria_id!).order('vencimento', { ascending: false }).limit(1)
    const opcoes = new Set<string>()
    const ult = data?.[0]?.vencimento as string | undefined
    if (ult) {
      const dia = Number(ult.slice(8, 10)), h = new Date()
      for (const k of [0, -1, 1]) {
        const d = new Date(h.getFullYear(), h.getMonth() + k, 1)
        const fimMes = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
        opcoes.add(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(Math.min(dia, fimMes)).padStart(2, '0')}`)
      }
    }
    opcoes.add(l.r.data)
    const lista = [...opcoes].sort()
    add({ ref: msgId, de: 'assessor', texto: 'Qual é (ou era) o vencimento?', botoes: [...lista.map((d) => ({ rotulo: d < hoje() ? `Venceu ${fmtData(d)}` : `Vence ${fmtData(d)}`, acao: `venc:${msgId}:${d}` }))] })
  }

  async function anotarEmAberto(msgId: number, vencimento: string) {
    const l = lancRef.current.get(msgId)
    if (!l || l.estado !== 'pendente') return
    l.estado = 'salvando'; l.r = { ...l.r, data: vencimento, pago: false }; sync(msgId)
    const { data, error } = await supabase.from('vencimentos').insert({ descricao: l.r.descricao, valor: l.r.valor, vencimento, categoria_id: l.r.categoria_id, boleto_path: l.r.anexo_path, status: 'aberta' }).select('id').single()
    if (error || !data) { l.estado = 'pendente'; sync(msgId); add({ ref: msgId, de: 'assessor', texto: 'Não consegui anotar agora. Tente de novo.', tom: 'erro' }); return }
    l.venc = data.id; l.estado = 'salvo'; l.falta = null; sync(msgId)
    add({ ref: msgId, de: 'assessor', texto: vencimento < hoje()
      ? `Anotei ${l.r.descricao} em aberto, atrasada desde ${fmtData(vencimento)}. Ela fica nos pagamentos de cada mês até ser paga, e entra no orçamento do mês em que for paga.`
      : `Anotei ${l.r.descricao} em aberto, vence ${fmtData(vencimento)}.`, tom: 'ok' })
    onSalvo()
  }

  function interpretarLocal(msg: string): SugestaoIa {
    const t = normalizar(msg)
    const num = msg.match(/(?:r\$\s*)?(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})|\d+(?:[.,]\d{1,2})?)/i)
    const valor = num ? numero(num[1]) : null
    const tipo: SugestaoIa['tipo'] = /\b(recebi|receb|salario|entrou|reembolso|pix recebido|caiu)\b/.test(t) ? 'receita' : 'despesa'
    const origem = /\bpix\b/.test(t) ? 'pix' : /\bdebito\b/.test(t) ? 'debito' : /\b(credito|cartao)\b/.test(t) ? 'cartao' : /\bdinheiro\b/.test(t) ? 'dinheiro' : /\bboleto\b/.test(t) ? 'boleto' : null
    const d = new Date(); if (/\bontem\b/.test(t)) d.setDate(d.getDate() - 1)
    const data = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const lugar = msg.replace(num?.[0] ?? '', ' ')
      .replace(/\b(gastei|paguei|comprei|recebi|reais|real|r\$|no|na|nos|nas|em|de|do|da|com|pelo|pela|hoje|ontem|pix|d[ée]bito|cr[ée]dito|cart[ãa]o|dinheiro|boleto)\b/gi, ' ')
      .replace(/\s+/g, ' ').trim()
    const cat = base.categorias.find((c) => c.tipo === tipo && t.includes(normalizar(c.nome)))
    return { tipo, valor, descricao: lugar ? lugar.charAt(0).toUpperCase() + lugar.slice(1) : 'Comprovante', estabelecimento: lugar || null, data, categoria: cat?.nome ?? null, origem, duvida: false }
  }

  async function iniciarLanc(r: SugestaoIa, anexo_path: string | null, texto = '', origem?: number) {
    const l: LancChat = { r: rascunhoDe(r, anexo_path), ids: [], estado: 'pendente', autor: meuId, ...(origem ? { origem } : {}) }
    // "Paguei a água": já sabemos que foi paga, não pergunta.
    if (/\b(paguei|pago|paga|quitei|quitado)\b/.test(normalizar(texto))) l.r.pago = true
    const id = await add({ lanc: l })
    if (!id) return
    lancRef.current.set(id, l)
    await avancar(id)
  }

  const ROTULOS: Partial<Record<Campo, string>> = { tipo: 'tipo', valor: 'valor', descricao: 'descrição', categoria_id: 'categoria', origem: 'forma de pagamento', data: 'data', cartao_id: 'cartão', parcelas: 'parcelas', so_eu: 'onde aparece' }
  function textoCampo(r: Rascunho, campo: Campo) {
    switch (campo) {
      case 'valor': return brl(r.valor ?? 0)
      case 'categoria_id': return nomeCat(r.categoria_id)
      case 'origem': return ORIGENS.find((o) => o.id === r.origem)?.nome ?? r.origem
      case 'data': return fmtData(r.data)
      case 'cartao_id': return base.cartoes.find((c) => c.id === r.cartao_id)?.apelido ?? ''
      case 'parcelas': return r.parcelas > 1 ? `${r.parcelas}x` : 'à vista'
      case 'tipo': return r.tipo === 'despesa' ? 'despesa' : 'receita'
      case 'so_eu': return r.so_eu ? 'só eu' : nomeProjeto(base, projetoPadrao(base, meuId))
      default: return r.descricao
    }
  }

  async function mudarCampo(msgId: number, campo: Campo, valor: string) {
    const l = lancRef.current.get(msgId)
    if (!l) return
    const antes = l.r
    const r: Rascunho = { ...antes }
    if (campo === 'valor') r.valor = numero(valor)
    else if (campo === 'descricao') { r.descricao = valor; r.estab = valor }
    else if (campo === 'parcelas') r.parcelas = Math.max(1, Math.min(48, parseInt(valor) || 1))
    else if (campo === 'tipo') {
      r.tipo = valor === 'receita' ? 'receita' : 'despesa'
      if (base.categorias.find((c) => c.id === r.categoria_id)?.tipo !== r.tipo) r.categoria_id = null
    }
    else if (campo === 'categoria_id') { r.categoria_id = valor || null; r.fonte = 'manual'; r.duvida = false }
    else if (campo === 'origem') { r.origem = valor; if (valor === 'cartao' && !r.cartao_id && base.cartoes.length === 1) r.cartao_id = base.cartoes[0].id }
    else if (campo === 'cartao_id') r.cartao_id = valor || null
    else if (campo === 'data') r.data = valor
    else if (campo === 'so_eu') r.so_eu = valor === 'eu'
    l.r = r; sync(msgId)

    if (l.estado === 'pendente') { await avancar(msgId); return }
    if (l.estado !== 'salvo') return
    // Conta anotada em aberto: a mudança vai para a conta.
    if (l.venc) {
      const { error } = await supabase.from('vencimentos').update({ descricao: r.descricao, valor: r.valor, categoria_id: r.categoria_id, vencimento: r.data }).eq('id', l.venc)
      if (error) { l.r = antes; sync(msgId); add({ ref: msgId, de: 'assessor', texto: 'Não consegui alterar. Tente de novo.', tom: 'erro' }); return }
      add({ ref: msgId, de: 'assessor', texto: `Alterado: ${campo === 'data' ? 'vencimento' : ROTULOS[campo]} para ${textoCampo(r, campo)}.`, tom: 'ok' })
      onSalvo(); return
    }
    // Já lançado: grava a mudança.
    if (faltando(r)) { l.estado = 'pendente'; await supabase.from('lancamentos').update({ excluido_em: new Date().toISOString() }).in('id', l.ids); l.ids = []; await avancar(msgId); return }
    l.estado = 'salvando'; sync(msgId)
    const novas = linhasDe(r)
    let ok = true
    if (l.ids.length === 1 && novas.length === 1) {
      const { parcela_num: _a, parcela_total: _b, compra_id: _c, ...campos } = novas[0]
      void _a; void _b; void _c
      ok = !(await supabase.from('lancamentos').update(campos).eq('id', l.ids[0])).error
    } else {
      // Mudou o parcelamento (ou a data/valor de uma compra parcelada): refaz as parcelas.
      await supabase.from('lancamentos').update({ excluido_em: new Date().toISOString() }).in('id', l.ids)
      const { data, error } = await supabase.from('lancamentos').insert(novas).select('id')
      ok = !error
      if (ok) l.ids = (data ?? []).map((x: { id: string }) => x.id)
    }
    l.estado = 'salvo'; sync(msgId)
    if (!ok) { l.r = antes; sync(msgId); add({ ref: msgId, de: 'assessor', texto: 'Não consegui alterar. Tente de novo.', tom: 'erro' }); return }
    add({ ref: msgId, de: 'assessor', texto: `Alterado: ${ROTULOS[campo]} para ${textoCampo(r, campo)}.`, tom: 'ok' })
    onSalvo()
    // Trocou a categoria: oferece regra para o mesmo lugar.
    if (campo === 'categoria_id' && r.categoria_id) {
      const padrao = normalizar(r.estab || r.descricao)
      const existe = base.regras.find((x) => x.padrao === padrao)
      if (padrao.length >= 3 && existe?.categoria_id !== r.categoria_id) {
        add({ ref: msgId, de: 'assessor', texto: `Sempre colocar ${padrao} em ${nomeCat(r.categoria_id)}?`, botoes: [{ rotulo: 'Sim, sempre', acao: `regra-sim:${msgId}` }, { rotulo: 'Só desta vez', acao: `regra-nao:${msgId}` }] })
      }
    }
  }

  // Lixeirinha: apaga o que o Assessor entendeu (lançado ou ainda incompleto) para mandar de novo.
  // Apagar o cartão: o lançamento vai para a Lixeira e o cartão some do chat, junto com as perguntas
  // do Assessor sobre ele e a mensagem que o originou.
  async function desfazer(msgId: number) {
    const l = lancRef.current.get(msgId)
    if (!l || (l.estado !== 'salvo' && l.estado !== 'pendente')) return
    const estavaSalvo = l.estado === 'salvo'
    if (estavaSalvo) {
      const { error } = l.venc
        ? await supabase.from('vencimentos').update({ excluido_em: new Date().toISOString() }).eq('id', l.venc)
        : await supabase.from('lancamentos').update({ excluido_em: new Date().toISOString() }).in('id', l.ids)
      if (error) { add({ ref: msgId, de: 'assessor', texto: 'Não consegui apagar agora. Tente de novo.', tom: 'erro' }); return }
    }
    l.aberta = false; l.estado = 'desfeito'; l.falta = null
    await sumirCartao(msgId)
    if (estavaSalvo) onSalvo()
  }
  async function sumirCartao(msgId: number) {
    const l = lancRef.current.get(msgId)
    const quando = new Date().toISOString()
    const ids = linhas.filter((m) => m.id === msgId || m.ref === msgId || (l?.origem && m.id === l.origem && m.autor === meuId)).map((m) => m.id)
    aplicar(linhas.filter((m) => ids.includes(m.id)).map((m) => ({ ...m, excluido_em: quando })))
    await supabase.from('chat_mensagens').update({ excluido_em: quando }).or(`id.eq.${msgId},ref.eq.${msgId}`)
    if (l?.origem) await supabase.from('chat_mensagens').update({ excluido_em: quando }).eq('id', l.origem).eq('autor', meuId)
  }

  async function clicarBotao(m: Linha, b: Botao) {
    // Holerite que chegou por e-mail: abre a conferência; o botão só some quando for confirmado.
    if (b.acao.startsWith('holerite:')) {
      const { data: h } = await supabase.from('holerites_recebidos').select('*').eq('id', b.acao.slice(9)).maybeSingle()
      if (!h || h.status !== 'pendente') { tirarBotoes(m.id); add({ de: 'assessor', texto: h ? 'Este holerite já foi conferido.' : 'Não encontrei este holerite.' }); return }
      const pistas = pistasDoAssunto(h.assunto)
      await abrirHolerite(null, { valor_liquido: h.valor_liquido, competencia: h.competencia ?? pistas.competencia, data_pagamento: h.data_pagamento ?? (pistas.adiantamento ? `${(h.competencia ?? pistas.competencia ?? '2026-01')}-15` : null), detalhe: h.itens ?? [], itens: variaveisDoHolerite(h.itens) }, h.pessoa,
        'Holerite recebido por e-mail. Confira o valor e o mês e confirme.', { arquivoPath: h.arquivo_path, recebidoId: h.id, msgId: m.id, receitaId: h.receita_prevista_id })
      return
    }
    tirarBotoes(m.id)
    const [acao, alvo] = b.acao.split(':')
    const msgId = Number(alvo)
    if (acao === 'pago-sim') { const l = lancRef.current.get(msgId); if (l) { l.r = { ...l.r, pago: true }; sync(msgId); await avancar(msgId) } }
    else if (acao === 'pago-nao') await perguntarVencimento(msgId)
    else if (acao === 'venc') await anotarEmAberto(msgId, b.acao.split(':')[2])
    else if (acao === 'dup-sim') await avancar(msgId, true)
    else if (acao === 'dup-nao') { const l = lancRef.current.get(msgId); if (l) l.estado = 'desfeito'; await sumirCartao(msgId) }
    else if (acao === 'regra-sim') {
      const l = lancRef.current.get(msgId)
      if (!l?.r.categoria_id) return
      const { error } = await supabase.from('regras').upsert({ padrao: normalizar(l.r.estab || l.r.descricao), tipo_match: 'contem', categoria_id: l.r.categoria_id, excluido_em: null }, { onConflict: 'padrao,tipo_match' })
      add({ ref: msgId, de: 'assessor', texto: error ? 'Não consegui criar a regra agora.' : 'Combinado: os próximos desse lugar já entram nessa categoria.', tom: error ? 'erro' : 'ok' })
      if (!error) onSalvo()
    }
    else if (acao === 'regra-nao') add({ ref: msgId, de: 'assessor', texto: 'Ok, só desta vez.' })
  }

  // ---------- perguntas simples, respondidas com os dados do app (sem IA)
  function ehPergunta(msg: string) {
    const t = normalizar(msg)
    return /\?\s*$/.test(msg) || /^(quanto|quanta|qual|quais|o que|oque|quando|quantas|quantos|tem conta|falta pagar)\b/.test(t)
  }
  function periodo(t: string) {
    const d = new Date(), y = d.getFullYear(), m = d.getMonth()
    const iso = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`
    const MES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
    if (/mes passado|ultimo mes/.test(t)) return { ini: iso(new Date(y, m - 1, 1)), fim: iso(new Date(y, m, 0)), nome: `em ${MES[(m + 11) % 12]}` }
    if (/semana/.test(t)) { const i = new Date(d); i.setDate(d.getDate() - 6); return { ini: iso(i), fim: iso(d), nome: 'nos últimos 7 dias' } }
    if (/\bhoje\b/.test(t)) return { ini: iso(d), fim: iso(d), nome: 'hoje' }
    if (/\bontem\b/.test(t)) { const o = new Date(d); o.setDate(d.getDate() - 1); return { ini: iso(o), fim: iso(o), nome: 'ontem' } }
    if (/\bano\b/.test(t)) return { ini: `${y}-01-01`, fim: iso(d), nome: `em ${y}` }
    return { ini: iso(new Date(y, m, 1)), fim: iso(new Date(y, m + 1, 0)), nome: `em ${MES[m]}` }
  }
  async function responder(msg: string): Promise<string> {
    const t = normalizar(msg)
    const hj = hoje()
    // Contas: "o que vence essa semana?", "quanto falta pagar?", "tem conta atrasada?"
    if (/venc|vence|falta pagar|a pagar|atrasad|contas?\b|boleto/.test(t) && !/gast/.test(t)) {
      const d = new Date()
      const iso = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`
      let ate = iso(new Date(d.getFullYear(), d.getMonth() + 1, 0)), nome = 'até o fim do mês'
      if (/hoje/.test(t)) { ate = hj; nome = 'hoje' }
      else if (/amanha/.test(t)) { const a = new Date(d); a.setDate(d.getDate() + 1); ate = iso(a); nome = 'até amanhã' }
      else if (/semana/.test(t)) { const a = new Date(d); a.setDate(d.getDate() + 7); ate = iso(a); nome = 'nos próximos 7 dias' }
      else if (/proximo mes|mes que vem/.test(t)) { ate = iso(new Date(d.getFullYear(), d.getMonth() + 2, 0)); nome = 'até o fim do mês que vem' }
      const { data } = await supabase.from('vencimentos').select('descricao,valor,vencimento').is('excluido_em', null).eq('status', 'aberta').lte('vencimento', ate).order('vencimento')
      const lista = (data ?? []) as { descricao: string; valor: number | null; vencimento: string }[]
      const atrasadas = lista.filter((v) => v.vencimento < hj)
      if (!lista.length) return `Nada para pagar ${nome}. ✓`
      const total = lista.reduce((s2, v) => s2 + Number(v.valor ?? 0), 0)
      const linhasTxt = lista.slice(0, 8).map((v) => `• ${v.descricao}: ${v.valor != null ? brl(v.valor) : 'sem valor'}, ${v.vencimento < hj ? `venceu ${fmtData(v.vencimento)} ⚠️` : `vence ${fmtData(v.vencimento)}`}`).join('\n')
      return `${lista.length} conta${lista.length > 1 ? 's' : ''} para pagar ${nome}${atrasadas.length ? ` (${atrasadas.length} atrasada${atrasadas.length > 1 ? 's' : ''})` : ''}, total ${brl(total)}:\n${linhasTxt}${lista.length > 8 ? `\n… e mais ${lista.length - 8} em Contas.` : ''}`
    }
    // Gastos: "quanto gastamos no mercado esse mês?", "quanto gastei com farmácia mês passado?"
    if (/gast|paguei|pagamos|quanto foi|quanto deu|despesa/.test(t)) {
      const p = periodo(t)
      const alvo = t.replace(/\b(quanto|quanta|qual|o|a|os|as|que|nos|nós|eu|gastamos|gastei|gastou|gasto|gastos|gastaram|paguei|pagamos|foi|deu|de|do|da|no|na|em|com|esse|este|essa|esta|nesse|neste|mes|passado|ultimo|semana|hoje|ontem|ano|total|despesa|despesas|ate|agora)\b/g, ' ').replace(/\s+/g, ' ').trim()
      let q = supabase.from('lancamentos').select('valor,categoria_id,descricao,estabelecimento,reembolso').is('excluido_em', null).eq('tipo', 'despesa')
      // Mês inteiro: usa o mês do orçamento (conta paga adiantada conta no mês do vencimento). Outros períodos: pela data.
      q = p.ini.endsWith('-01') && p.ini.slice(0, 7) === p.fim.slice(0, 7) ? q.eq('mes_orcamento', p.ini) : q.gte('data', p.ini).lte('data', p.fim)
      const cat = alvo ? base.categorias.find((c) => c.tipo === 'despesa' && (normalizar(c.nome) === alvo || normalizar(c.nome).includes(alvo) || alvo.includes(normalizar(c.nome)))) : undefined
      const grupo = alvo && !cat ? base.grupos.find((g) => normalizar(g.nome).includes(alvo) || alvo.includes(normalizar(g.nome))) : undefined
      if (cat) q = q.eq('categoria_id', cat.id)
      else if (grupo) q = q.in('categoria_id', base.categorias.filter((c) => c.grupo_id === grupo.id).map((c) => c.id))
      else if (alvo) q = q.or(`descricao.ilike.*${alvo.replace(/[%,()*]/g, ' ')}*,estabelecimento.ilike.*${alvo.replace(/[%,()*]/g, ' ')}*`)
      const { data } = await q
      const lista = ((data ?? []) as { valor: number; reembolso: string | null }[]).filter((x) => x.reembolso !== 'reembolsado')
      const total = lista.reduce((s2, x) => s2 + Number(x.valor), 0)
      const sobre = cat ? `em ${cat.nome}` : grupo ? `no grupo ${grupo.nome}` : alvo ? `com "${alvo}"` : 'no total'
      if (!lista.length) return `Não encontrei gastos ${sobre} ${p.nome}.`
      return `Gastos ${sobre} ${p.nome}: ${brl(total)} em ${lista.length} lançamento${lista.length > 1 ? 's' : ''}.`
    }
    return 'Ainda não sei responder isso. Experimente: "quanto gastamos no mercado esse mês?", "o que vence essa semana?" ou "quanto falta pagar?".'
  }

  // "Lançar isto": transforma uma mensagem de conversa em lançamento.
  async function lancarMensagem(m: Linha) {
    setSelecionada(null)
    if (!m.texto) return
    await supabase.from('chat_mensagens').update({ para: 'assessor' }).eq('id', m.id)
    aplicar([{ ...m, para: 'assessor' }])
    if (iaAtiva) {
      setDigitando(true)
      const r = await iaInterpretar(m.texto, base, null).catch(() => null)
      if (r && r.tipo !== 'transferencia' && !r.eh_holerite) { await iniciarLanc(r, null, m.texto); return }
    }
    await iniciarLanc(interpretarLocal(m.texto), null, m.texto)
  }

  async function enviar(textoAudio?: string, audio = false) {
    const msg = (textoAudio ?? texto).trim()
    const arq = arquivo, holerite = ehHolerite
    if (!msg && !arq) return
    setTexto(''); setDica(''); setArquivo(null); setEhHolerite(false)
    // Resposta a uma pergunta do Assessor (valor, categoria ou cartão), sem gastar IA.
    const p = modo === 'assessor' && !arq && msg ? perguntaAtual() : null
    let resposta: { campo: Campo; valor: string } | null = null
    if (p) {
      const l = lancRef.current.get(p.msgId)
      const alvo = normalizar(msg)
      if (l && p.campo === 'valor' && numero(msg)) resposta = { campo: 'valor', valor: msg }
      if (l && p.campo === 'categoria') {
        const c = base.categorias.find((x) => x.tipo === l.r.tipo && normalizar(x.nome) === alvo) ?? base.categorias.find((x) => x.tipo === l.r.tipo && normalizar(x.nome).includes(alvo))
        if (c) resposta = { campo: 'categoria_id', valor: c.id }
      }
      if (l && p.campo === 'cartao') {
        const c = base.cartoes.find((x) => normalizar(x.apelido).includes(alvo) || (x.final4 && msg.includes(x.final4)))
        if (c) resposta = { campo: 'cartao_id', valor: c.id }
      }
    }
    // Conversa (o Assessor não processa): modo "conversa" escolhido, ou mensagem sem número, sem anexo e sem pergunta.
    const conversa = modo === 'conversa' || (!arq && !resposta && !/\d/.test(msg) && !ehPergunta(msg))
    let anexo_path: string | null = null
    if (arq) { try { anexo_path = await enviarAnexo(arq) } catch { /* segue sem guardar o anexo */ } }
    const origem = await inserir({ autor: meuId, texto: msg || null, audio, anexo_path, anexo_nome: arq ? (holerite ? 'Holerite · ' : '') + arq.name : null, para: conversa ? 'conversa' : 'assessor' }).catch(() => 0)
    if (conversa) return
    if (p && resposta) { await mudarCampo(p.msgId, resposta.campo, resposta.valor); return }
    if (p) { const ant = lancRef.current.get(p.msgId); if (ant) { ant.aberta = false; sync(p.msgId) } }
    // Perguntas sobre os gastos e as contas: o app responde com os dados que já tem, sem IA.
    if (!arq && msg && ehPergunta(msg)) { setDigitando(true); await add({ texto: await responder(msg) }); return }
    if (!iaAtiva) {
      if (holerite) {
        add({ de: 'assessor', texto: 'A leitura automática ainda está desligada. Abri o holerite para você completar.' })
        await abrirHolerite(arq, null, null, 'Informe o valor líquido e confira.'); return
      }
      // Sem IA: entende o básico da mensagem no próprio celular e pergunta o resto no chat.
      await iniciarLanc(interpretarLocal(msg), anexo_path, msg, origem || undefined)
      return
    }
    setLendo(true)
    setDigitando(true)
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
    if (r && r.tipo !== 'transferencia') { await iniciarLanc(r, anexo_path, msg, origem || undefined); return }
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
                {!receitaId && <option value="">Novo salário…</option>}
                {receitas.map((x) => <option key={x.id} value={x.id}>{x.descricao} · {x.pessoa}</option>)}
              </select>
            </label>
            {!r && <NovoSalario pessoa={etapa.funcionario} dia={diaDoSalario(etapa.sugestao?.data_pagamento, (etapa.sugestao?.detalhe ?? []).some((i) => i.tipo === 'provento' && /adiant|quinzen/i.test(i.descricao)))}
              valor={etapa.sugestao?.valor_liquido ?? null} membros={base.membros.map((m) => m.nome)}
              onCriado={async (id) => { await abrirHolerite(etapa.arquivo, etapa.sugestao, etapa.funcionario, etapa.aviso, { arquivoPath: etapa.arquivoPath, recebidoId: etapa.recebidoId, msgId: etapa.msgId, receitaId: id }) }} />}
            {r && <ReceberForm key={r.id} r={r} base={base} arquivoInicial={etapa.arquivo} sugestao={etapa.sugestao} arquivoPath={etapa.arquivoPath}
              onConfirmado={etapa.recebidoId ? async () => { await marcarHolerite(etapa.recebidoId!, 'confirmado'); if (etapa.msgId) tirarBotoes(etapa.msgId) } : undefined}
              onFim={() => voltar(true)} onCancelar={() => voltar(false)} />}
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
      {verTudo && <div className="chat-topo">
        {buscando ? (
          <form className="chat-busca" onSubmit={buscar}>
            <input autoFocus value={termo} onChange={(e) => setTermo(e.target.value)} placeholder="Buscar na conversa (ex.: farmácia)" aria-label="Buscar na conversa" />
            <button type="submit" className="sec">Buscar</button>
            <button type="button" className="link" onClick={() => { setBuscando(false); setAchados(null); setTermo('') }}>Fechar</button>
          </form>
        ) : <button type="button" className="link" onClick={() => setBuscando(true)}><Icone nome="busca" tamanho={16} /> Buscar na conversa</button>}
        {achados && (
          <ul className="busca-res">
            {!achados.length && <li className="mut sm">Nada encontrado.</li>}
            {achados.map((a) => (
              <li key={a.id}>
                <small className="mut">{fmtData(a.criado_em.slice(0, 10))} · {a.autor === null ? 'Assessor' : base.membros.find((x) => x.user_id === a.autor)?.nome ?? ''}</small>
                <span>{a.texto ?? (a.lanc ? `${a.lanc.r.descricao} · ${a.lanc.r.valor != null ? brl(a.lanc.r.valor) : ''}${a.lanc.estado === 'salvo' ? ' ✓' : ''}` : '')}</span>
              </li>
            ))}
          </ul>
        )}
      </div>}
      <div className="chat-msgs" aria-live="polite">
        {verTudo && <div className="bolha assessor">
          Oi{meuNome ? `, ${meuNome}` : ''}! Me conte o que entrou ou saiu: escreva, <strong>segure o microfone</strong> para falar, ou mande um print, comprovante, PDF ou holerite pelo clipe.
          {!iaAtiva && <span className="mut sm"> Enquanto a IA está desligada, entendo valor, lugar e forma de pagamento do texto e pergunto o resto.</span>}
        </div>}
        {verTudo && temMais && <button type="button" className="link carregar-mais" onClick={carregarAnteriores}>Carregar mensagens anteriores</button>}
        {!verTudo && linhas.filter((m) => m.lanc?.estado !== 'desfeito').length > 4 && <button type="button" className="link carregar-mais" onClick={() => setVerTudo(true)}>Ver a conversa inteira</button>}
        {linhas.filter((m) => m.lanc?.estado !== 'desfeito').filter((_m, i, l) => verTudo || i >= l.length - 4).map((m, i, lista) => {
          const de = m.autor === null ? 'assessor' : m.autor === meuId ? 'eu' : 'outro'
          const dia = m.criado_em.slice(0, 10), diaAnt = lista[i - 1]?.criado_em.slice(0, 10)
          const nome = base.membros.find((x) => x.user_id === m.autor)?.nome ?? ''
          const anteriorMesmoAutor = lista[i - 1] && lista[i - 1].autor === m.autor && diaAnt === dia
          const l = m.lanc ? (lancRef.current.get(m.id) ?? m.lanc) : null
          return (
            <div key={m.id} className="msg-bloco">
              {dia !== diaAnt && <div className="separador-dia"><span>{rotuloDia(dia)}</span></div>}
              {de === 'outro' && !anteriorMesmoAutor && <div className="autor-nome">{nome}</div>}
              <div className={`bolha ${de}${m.tom ? ' ' + m.tom : ''}${l ? ' com-lanc' : ''}${m.excluido_em ? ' apagada' : ''}`}
                onClick={() => { if (de !== 'assessor' && !m.excluido_em) setSelecionada(selecionada === m.id ? null : m.id) }}>
                {m.excluido_em ? <span><Icone nome="proibido" tamanho={16} /> Mensagem apagada</span> : <>
                  {m.anexo_path && (ehImagem(m.anexo_path) ? <AnexoImg caminho={m.anexo_path} /> : <span className="arq"><Icone nome="arquivo" tamanho={18} /> {m.anexo_nome ?? 'Arquivo'}</span>)}
                  {m.texto && <span className="txt">{m.audio && <Icone nome="microfone" tamanho={15} rotulo="Áudio" /> }{m.texto}</span>}
                  {l && <CartaoChat base={base} l={l} onMudar={(c, v) => mudarCampo(m.id, c, v)} onDesfazer={() => desfazer(m.id)} />}
                  {m.botoes && <div className="bolha-botoes">{m.botoes.map((b) => <button key={b.acao} type="button" className="sec" onClick={(e) => { e.stopPropagation(); clicarBotao(m, b) }}>{b.rotulo}</button>)}</div>}
                  <span className="hora">{m.para === 'conversa' && de !== 'assessor' ? <Icone nome="balao" tamanho={12} rotulo="Conversa" /> : null} {new Date(m.criado_em).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</span>
                </>}
              </div>
              {selecionada === m.id && (
                <div className={`msg-acoes ${de}`}>
                  {m.para === 'conversa' && m.texto && <button type="button" className="link" onClick={() => lancarMensagem(m)}><Icone nome="moeda" tamanho={16} /> Lançar isto</button>}
                  {de === 'eu' && <button type="button" className="link" onClick={() => apagarMensagem(m.id)}>Apagar mensagem</button>}
                  <button type="button" className="link" onClick={() => setSelecionada(null)}>Cancelar</button>
                </div>
              )}
            </div>
          )
        })}
        {digitando && <div className="bolha assessor"><span className="digitando" aria-label="Lendo"><i /><i /><i /></span></div>}
        <div ref={fimRef} />
      </div>

      <div className={`composer${modo === 'conversa' ? ' modo-conversa' : ''}`}>
        <div className="destino" role="radiogroup" aria-label="Falar com">
          <button type="button" role="radio" aria-checked={modo === 'assessor'} className={modo === 'assessor' ? 'on' : ''} onClick={() => setModo('assessor')}>
            <span className="avatar assessor-av" aria-hidden><Icone nome="assessor" tamanho={16} /></span>Assessor
          </button>
          <button type="button" role="radio" aria-checked={modo === 'conversa'} className={modo === 'conversa' ? 'on' : ''} onClick={() => { setModo('conversa'); setMenu(false); marcarDica('conversa') }}>
            <span className="avatar" aria-hidden>{outros[0]?.nome?.[0]?.toUpperCase() ?? <Icone nome="balao" tamanho={14} />}</span>{nomeOutro}
          </button>
        </div>
        {menu && (
          <div className="clipe-menu" role="menu">
            <button role="menuitem" onClick={() => fotoRef.current?.click()}><span><Icone nome="camera" tamanho={22} /></span>Print ou foto</button>
            <button role="menuitem" onClick={() => pdfRef.current?.click()}><span><Icone nome="arquivo" tamanho={22} /></span>PDF</button>
            <button role="menuitem" onClick={() => holeriteRef.current?.click()}><span><Icone nome="recibo" tamanho={22} /></span>Holerite</button>
            <button role="menuitem" onClick={() => { setMenu(false); ultimaSugestao.current = null; setEtapa({ modo: 'form', sugestao: null, arquivo: null }) }}><span><Icone nome="lapis" tamanho={22} /></span>Campo a campo</button>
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
        {dicaUso && !gravando && !menu && (
          <p className="dica-uso sm" role="note"><span>{dicaUso.texto}</span><button type="button" aria-label="Fechar dica" onClick={() => marcarDica(dicaUso.id)}>✕</button></p>
        )}
        {modo === 'conversa' && <p className="aviso-conversa sm">Falando com {nomeOutro}. Para lançar algo daqui, toque na mensagem e em "Lançar isto".</p>}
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
              <button type="button" className="clipe" onClick={() => { setMenu((v) => !v); marcarDica('anexar') }} aria-label="Anexar" aria-expanded={menu}>
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12.5 12.6 21a5.5 5.5 0 0 1-7.8-7.8l8.9-8.9a3.7 3.7 0 0 1 5.2 5.2l-8.9 8.9a1.8 1.8 0 0 1-2.6-2.6L16 7.4" /></svg>
              </button>
              <textarea rows={1} value={texto} onChange={(e) => setTexto(e.target.value)} placeholder={modo === 'conversa' ? `Mensagem para ${nomeOutro}` : 'Mensagem para o Assessor'} aria-label="Mensagem"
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
