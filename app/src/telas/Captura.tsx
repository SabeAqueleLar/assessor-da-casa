import { useEffect, useRef, useState } from 'react'
import type { Base, SugestaoIa } from '../lib/dados'
import { acharRegra, enviarAnexo, fmtData, hoje, iaInterpretar, normalizar, numero, somarMeses, ORIGENS } from '../lib/dados'
import CartaoChat from './CartaoChat'
import type { Campo, LancChat, Rascunho } from './CartaoChat'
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

type Botao = { rotulo: string; acao: string }
type Msg = { id: number; de: 'eu' | 'assessor'; texto?: string; imagem?: string; arquivo?: string; audio?: boolean; digitando?: boolean; tom?: 'ok' | 'erro'; lanc?: boolean; botoes?: Botao[] }

// Conversa guardada enquanto o app está aberto (troca de aba não apaga).
let conversa: Msg[] = []
let proximoId = 1
const lancs = new Map<number, LancChat>()
let pergunta: { msgId: number; campo: 'valor' | 'categoria' | 'cartao' } | null = null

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
  const [, setVersao] = useState(0)
  const redesenhar = () => setVersao((v) => v + 1)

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

  // ---------- lançamento dentro do chat
  const nomeCat = (id: string | null) => base.categorias.find((c) => c.id === id)?.nome ?? ''
  const addId = (m: Omit<Msg, 'id'>) => { const id = proximoId++; setMsgs((v) => [...v.filter((x) => !x.digitando), { ...m, id }]); return id }
  const tirarBotoes = (id: number) => setMsgs((v) => v.map((m) => (m.id === id ? { ...m, botoes: undefined } : m)))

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

  function linhas(r: Rascunho) {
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
    const l = lancs.get(msgId)
    if (!l || l.estado !== 'pendente') return
    const falta = faltando(l.r)
    l.falta = falta; redesenhar()
    if (falta) {
      pergunta = { msgId, campo: falta }
      add({ de: 'assessor', texto: falta === 'valor' ? 'Qual foi o valor?' : falta === 'categoria' ? 'Em qual categoria entra? Toque em "Categoria?" acima ou escreva o nome.' : 'Em qual cartão? Toque em "Qual cartão?" acima.' })
      return
    }
    pergunta = null
    if (!ignorarDuplicado) {
      const dup = await duplicado(l.r)
      if (dup) { add({ de: 'assessor', texto: dup, botoes: [{ rotulo: 'Lançar mesmo assim', acao: `dup-sim:${msgId}` }, { rotulo: 'Não lançar', acao: `dup-nao:${msgId}` }] }); return }
    }
    l.estado = 'salvando'; redesenhar()
    const { data, error } = await supabase.from('lancamentos').insert(linhas(l.r)).select('id')
    if (error) { l.estado = 'pendente'; redesenhar(); add({ de: 'assessor', texto: 'Não consegui salvar. Verifique a conexão e toque em qualquer informação para tentar de novo.', tom: 'erro' }); return }
    l.ids = (data ?? []).map((x: { id: string }) => x.id); l.estado = 'salvo'; l.falta = null; redesenhar()
    if (l.r.duvida) add({ de: 'assessor', texto: `Lancei em ${nomeCat(l.r.categoria_id)}, mas fiquei na dúvida. Se não for, toque na categoria para trocar.` })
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

  async function iniciarLanc(r: SugestaoIa, arq: File | null) {
    let anexo_path: string | null = null
    if (arq) { try { anexo_path = await enviarAnexo(arq) } catch { add({ de: 'assessor', texto: 'Não consegui guardar o anexo, mas sigo com o lançamento.', tom: 'erro' }) } }
    const id = addId({ de: 'assessor', lanc: true })
    lancs.set(id, { r: rascunhoDe(r, anexo_path), ids: [], estado: 'pendente' })
    await avancar(id)
  }

  const ROTULOS: Partial<Record<Campo, string>> = { tipo: 'tipo', valor: 'valor', descricao: 'descrição', categoria_id: 'categoria', origem: 'forma de pagamento', data: 'data', cartao_id: 'cartão', parcelas: 'parcelas' }
  function textoCampo(r: Rascunho, campo: Campo) {
    switch (campo) {
      case 'valor': return brl(r.valor ?? 0)
      case 'categoria_id': return nomeCat(r.categoria_id)
      case 'origem': return ORIGENS.find((o) => o.id === r.origem)?.nome ?? r.origem
      case 'data': return fmtData(r.data)
      case 'cartao_id': return base.cartoes.find((c) => c.id === r.cartao_id)?.apelido ?? ''
      case 'parcelas': return r.parcelas > 1 ? `${r.parcelas}x` : 'à vista'
      case 'tipo': return r.tipo === 'despesa' ? 'despesa' : 'receita'
      default: return r.descricao
    }
  }

  async function mudarCampo(msgId: number, campo: Campo, valor: string) {
    const l = lancs.get(msgId)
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
    l.r = r; redesenhar()

    if (l.estado === 'pendente') { await avancar(msgId); return }
    if (l.estado !== 'salvo') return
    // Já lançado: grava a mudança.
    if (faltando(r)) { l.estado = 'pendente'; await supabase.from('lancamentos').update({ excluido_em: new Date().toISOString() }).in('id', l.ids); l.ids = []; await avancar(msgId); return }
    l.estado = 'salvando'; redesenhar()
    const novas = linhas(r)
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
    l.estado = 'salvo'; redesenhar()
    if (!ok) { l.r = antes; redesenhar(); add({ de: 'assessor', texto: 'Não consegui alterar. Tente de novo.', tom: 'erro' }); return }
    add({ de: 'assessor', texto: `Alterado: ${ROTULOS[campo]} para ${textoCampo(r, campo)}.`, tom: 'ok' })
    onSalvo()
    // Trocou a categoria: oferece regra para o mesmo lugar.
    if (campo === 'categoria_id' && r.categoria_id) {
      const padrao = normalizar(r.estab || r.descricao)
      const existe = base.regras.find((x) => x.padrao === padrao)
      if (padrao.length >= 3 && existe?.categoria_id !== r.categoria_id) {
        add({ de: 'assessor', texto: `Sempre colocar ${padrao} em ${nomeCat(r.categoria_id)}?`, botoes: [{ rotulo: 'Sim, sempre', acao: `regra-sim:${msgId}` }, { rotulo: 'Só desta vez', acao: `regra-nao:${msgId}` }] })
      }
    }
  }

  // Lixeirinha: apaga o que o Assessor entendeu (lançado ou ainda incompleto) para mandar de novo.
  async function desfazer(msgId: number) {
    const l = lancs.get(msgId)
    if (!l || (l.estado !== 'salvo' && l.estado !== 'pendente')) return
    const estavaSalvo = l.estado === 'salvo'
    if (estavaSalvo) {
      const { error } = await supabase.from('lancamentos').update({ excluido_em: new Date().toISOString() }).in('id', l.ids)
      if (error) { add({ de: 'assessor', texto: 'Não consegui apagar agora. Tente de novo.', tom: 'erro' }); return }
    }
    if (pergunta?.msgId === msgId) pergunta = null
    l.estado = 'desfeito'; l.falta = null; redesenhar()
    setMsgs((v) => v.map((m) => (m.botoes?.some((b) => b.acao.endsWith(`:${msgId}`)) ? { ...m, botoes: undefined } : m)))
    add({ de: 'assessor', texto: estavaSalvo ? 'Apagado (fica na Lixeira, se precisar). Pode mandar de novo.' : 'Apagado. Pode mandar de novo.' })
    if (estavaSalvo) onSalvo()
  }

  async function clicarBotao(m: Msg, b: Botao) {
    tirarBotoes(m.id)
    const [acao, alvo] = b.acao.split(':')
    const msgId = Number(alvo)
    if (acao === 'dup-sim') await avancar(msgId, true)
    else if (acao === 'dup-nao') { const l = lancs.get(msgId); if (l) { l.estado = 'desfeito'; redesenhar() } add({ de: 'assessor', texto: 'Ok, não lancei.' }) }
    else if (acao === 'regra-sim') {
      const l = lancs.get(msgId)
      if (!l?.r.categoria_id) return
      const { error } = await supabase.from('regras').upsert({ padrao: normalizar(l.r.estab || l.r.descricao), tipo_match: 'contem', categoria_id: l.r.categoria_id, excluido_em: null }, { onConflict: 'padrao,tipo_match' })
      add({ de: 'assessor', texto: error ? 'Não consegui criar a regra agora.' : 'Combinado: os próximos desse lugar já entram nessa categoria.', tom: error ? 'erro' : 'ok' })
      if (!error) onSalvo()
    }
    else if (acao === 'regra-nao') add({ de: 'assessor', texto: 'Ok, só desta vez.' })
  }

  async function enviar(textoAudio?: string, audio = false) {
    const msg = (textoAudio ?? texto).trim()
    const arq = arquivo, holerite = ehHolerite
    if (!msg && !arq) return
    add({ de: 'eu', texto: msg || undefined, audio, imagem: previa && arq ? URL.createObjectURL(arq) : undefined, arquivo: arq && !previa ? (holerite ? 'Holerite · ' : '') + arq.name : undefined })
    setTexto(''); setDica('')
    // Resposta a uma pergunta do Assessor (valor, categoria ou cartão) sem gastar IA.
    if (pergunta && !arq && msg) {
      const p = pergunta
      const l = lancs.get(p.msgId)
      const alvo = normalizar(msg)
      if (l && p.campo === 'valor' && numero(msg)) { await mudarCampo(p.msgId, 'valor', msg); return }
      if (l && p.campo === 'categoria') {
        const c = base.categorias.find((x) => x.tipo === l.r.tipo && normalizar(x.nome) === alvo) ?? base.categorias.find((x) => x.tipo === l.r.tipo && normalizar(x.nome).includes(alvo))
        if (c) { await mudarCampo(p.msgId, 'categoria_id', c.id); return }
      }
      if (l && p.campo === 'cartao') {
        const c = base.cartoes.find((x) => normalizar(x.apelido).includes(alvo) || (x.final4 && msg.includes(x.final4)))
        if (c) { await mudarCampo(p.msgId, 'cartao_id', c.id); return }
      }
      pergunta = null
    }
    if (!iaAtiva) {
      if (holerite) {
        add({ de: 'assessor', texto: 'A leitura automática ainda está desligada. Abri o holerite para você completar.' })
        await abrirHolerite(arq, null, null, 'Informe o valor líquido e confira.'); return
      }
      // Sem IA: entende o básico da mensagem no próprio celular e pergunta o resto no chat.
      await iniciarLanc(interpretarLocal(msg), arq)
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
    if (r && r.tipo !== 'transferencia') { await iniciarLanc(r, arq); return }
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
          {!iaAtiva && <span className="mut sm"> Enquanto a IA está desligada, entendo valor, lugar e forma de pagamento do texto e pergunto o resto.</span>}
        </div>
        {msgs.map((m) => (
          <div key={m.id} className={`bolha ${m.de}${m.tom ? ' ' + m.tom : ''}${m.lanc ? ' com-lanc' : ''}`}>
            {m.digitando ? <span className="digitando" aria-label="Lendo"><i /><i /><i /></span> : <>
              {m.imagem && <img src={m.imagem} alt="Anexo enviado" />}
              {m.arquivo && <span className="arq">📄 {m.arquivo}</span>}
              {m.texto && <span>{m.audio && <span aria-label="Áudio">🎤 </span>}{m.texto}</span>}
              {m.lanc && lancs.get(m.id) && <CartaoChat base={base} l={lancs.get(m.id)!} onMudar={(c, v) => mudarCampo(m.id, c, v)} onDesfazer={() => desfazer(m.id)} />}
              {m.botoes && <div className="bolha-botoes">{m.botoes.map((b) => <button key={b.acao} type="button" className="sec" onClick={() => clicarBotao(m, b)}>{b.rotulo}</button>)}</div>}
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
