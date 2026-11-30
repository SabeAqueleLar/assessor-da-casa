// Boletos por e-mail do Assessor da Casa.
// Lê a caixa urcontas19 (IMAP + senha de app), aceita só e-mails dos membros do lar com autenticação válida,
// tira do PDF (ou do texto) a linha digitável, valor, vencimento, beneficiário e Pix, e cria a conta a pagar
// em Vencimentos com o boleto anexado. E-mail que não é boleto é ignorado. Avisa no celular.
// Chamado pelo agendador (x-cron-secret) a cada 15 min, ou por um membro logado ("Buscar agora").
import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'
import PostalMime from 'npm:postal-mime@2.4'
import { extractText, getDocumentProxy } from 'npm:unpdf@1'
import { detalharHolerite, peloTexto, resumoVariaveis } from './holerite.ts'

const CORS = {
  'Access-Control-Allow-Origin': 'https://assessor-da-casa.vercel.app',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } })
const te = new TextEncoder(), td = new TextDecoder()

// ---------- IMAP mínimo (só o necessário: login, buscar não lidos, baixar, marcar como lido)
class Imap {
  private conn!: Deno.TlsConn
  private buf = new Uint8Array(0)
  private n = 0
  async abrir() { this.conn = await Deno.connectTls({ hostname: 'imap.gmail.com', port: 993 }); await this.linha() }
  private async encher() {
    const p = new Uint8Array(65536)
    const k = await this.conn.read(p)
    if (k === null) throw new Error('IMAP fechou a conexão')
    const novo = new Uint8Array(this.buf.length + k); novo.set(this.buf); novo.set(p.subarray(0, k), this.buf.length); this.buf = novo
  }
  private async linha(): Promise<string> {
    for (;;) {
      const i = this.buf.findIndex((b, j) => b === 13 && this.buf[j + 1] === 10)
      if (i >= 0) { const l = td.decode(this.buf.subarray(0, i)); this.buf = this.buf.slice(i + 2); return l }
      await this.encher()
    }
  }
  private async bytes(n: number) {
    while (this.buf.length < n) await this.encher()
    const r = this.buf.slice(0, n); this.buf = this.buf.slice(n); return r
  }
  async cmd(c: string) {
    const tag = `A${++this.n}`
    await this.conn.write(te.encode(`${tag} ${c}\r\n`))
    const linhas: string[] = [], literais: Uint8Array[] = [], pares: { linha: string; literal: Uint8Array }[] = []
    for (;;) {
      let l = await this.linha()
      const lit = l.match(/\{(\d+)\}$/)
      if (lit) { const b = await this.bytes(Number(lit[1])); literais.push(b); pares.push({ linha: l, literal: b }); l += await this.linha() }
      if (l.startsWith(tag + ' ')) {
        if (!l.startsWith(tag + ' OK')) throw new Error(`IMAP: ${l.slice(0, 120)}`)
        return { linhas, literais, pares }
      }
      linhas.push(l)
    }
  }
  fechar() { try { this.conn.close() } catch { /* já fechada */ } }
}

// ---------- boleto: linha digitável, valor e vencimento
const so = (t: string) => t.replace(/\D/g, '')
export function mod10(n: string) {
  let s = 0, p = 2
  for (let i = n.length - 1; i >= 0; i--) { let x = Number(n[i]) * p; if (x > 9) x = Math.floor(x / 10) + (x % 10); s += x; p = p === 2 ? 1 : 2 }
  return (10 - (s % 10)) % 10
}
export function mod11(n: string) {
  let s = 0, p = 2
  for (let i = n.length - 1; i >= 0; i--) { s += Number(n[i]) * p; p = p === 9 ? 2 : p + 1 }
  return s % 11
}
type Boleto = { linha: string; tipo: 'bancario' | 'arrecadacao'; valor: number | null; vencimento: string | null }

function lerBancario(d: string): Boleto | null {
  if (d.length !== 47) return null
  if (mod10(d.slice(0, 9)) !== Number(d[9]) || mod10(d.slice(10, 20)) !== Number(d[20]) || mod10(d.slice(21, 31)) !== Number(d[31])) return null
  const barras = d.slice(0, 4) + d.slice(33, 47) + d.slice(4, 9) + d.slice(10, 20) + d.slice(21, 31)
  const r = 11 - mod11(barras)
  if ((r === 0 || r === 10 || r === 11 ? 1 : r) !== Number(d[32])) return null
  const fator = Number(d.slice(33, 37)), valor = Number(d.slice(37, 47)) / 100
  let vencimento: string | null = null
  if (fator > 0) {
    // O fator de vencimento recomeçou em 1000 em 22/02/2025; fica a data mais próxima de hoje.
    const dia = 864e5, hoje = Date.now()
    const c1 = Date.UTC(1997, 9, 7) + fator * dia
    const c2 = Date.UTC(2025, 1, 22) + (fator - 1000) * dia
    vencimento = new Date(Math.abs(c1 - hoje) < Math.abs(c2 - hoje) ? c1 : c2).toISOString().slice(0, 10)
  }
  return { linha: d, tipo: 'bancario', valor: valor || null, vencimento }
}
function lerArrecadacao(d: string): Boleto | null {
  if (d.length !== 48 || d[0] !== '8') return null
  const usa10 = d[2] === '6' || d[2] === '7'
  for (let b = 0; b < 4; b++) {
    const bloco = d.slice(b * 12, b * 12 + 11), dv = Number(d[b * 12 + 11])
    if (usa10) { if (mod10(bloco) !== dv) return null }
    else { const r = mod11(bloco); const ok = [r === 0 || r === 1 ? 0 : 11 - r, r === 10 ? 1 : r === 0 || r === 1 ? 0 : 11 - r]; if (!ok.includes(dv)) return null }
  }
  const barras = [0, 1, 2, 3].map((b) => d.slice(b * 12, b * 12 + 11)).join('')
  const valor = d[2] === '6' || d[2] === '8' ? Number(barras.slice(4, 15)) / 100 : null
  return { linha: d, tipo: 'arrecadacao', valor: valor || null, vencimento: null }
}
export function acharBoletos(texto: string): Boleto[] {
  const candidatos = texto.match(/[\d][\d.\s-]{40,200}[\d]/g) ?? []
  const achados: Boleto[] = []
  for (const c of candidatos) {
    const d = so(c)
    for (let i = 0; i < d.length; i++) {
      for (const tam of [48, 47]) {
        if (i + tam > d.length) continue
        const b = tam === 47 ? lerBancario(d.slice(i, i + tam)) : lerArrecadacao(d.slice(i, i + tam))
        if (b) { if (!achados.some((x) => x.linha === b.linha)) achados.push(b); i += tam - 1; break }
      }
    }
  }
  return achados
}
const fmtValor = (n: number) => n.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.')
// Um PDF pode trazer mais de um código (ex.: conta do mês + aviso de débito da conta anterior).
// Fica o principal: o valor que mais aparece no documento; código de "aviso de débito" fica por último.
export function escolherBoleto(lista: Boleto[], texto: string): { principal: Boleto | null; outros: Boleto[] } {
  if (lista.length <= 1) return { principal: lista[0] ?? null, outros: [] }
  const avisos = [...texto.matchAll(/aviso\s*n[º°o.:]*\s*(\d{6,})/gi)].map((m) => m[1])
  const plano = texto.replace(/\s+/g, ' ')
  const nota = (b: Boleto) => {
    const vezes = b.valor ? plano.split(fmtValor(b.valor)).length - 1 : 0
    const ehAviso = avisos.some((a) => b.linha.includes(a)) || (b.tipo === 'arrecadacao' && avisos.some((a) => barrasArrecadacao(b.linha).includes(a)))
    return vezes - (ehAviso ? 1000 : 0)
  }
  const ordenados = [...lista].map((b, i) => ({ b, n: nota(b), i })).sort((x, y) => y.n - x.n || y.i - x.i)
  return { principal: ordenados[0].b, outros: ordenados.slice(1).map((x) => x.b) }
}
export const barrasArrecadacao = (l: string) => [0, 1, 2, 3].map((b) => l.slice(b * 12, b * 12 + 11)).join('')
// Mesma conta (ex.: mesma matrícula de água): código da empresa + final do código de barras.
export const contaArrecadacao = (l: string) => { const b = barrasArrecadacao(l); return `${b.slice(15, 19)}:${b.slice(-11)}` }
export function acharBoleto(texto: string): Boleto | null { return escolherBoleto(acharBoletos(texto), texto).principal }
export function acharValor(texto: string): number | null {
  const m = texto.replace(/\s+/g, ' ').match(/(valor|total)[^0-9]{0,40}R\$\s*([\d.]{1,9},\d{2})/i)
  if (!m) return null
  const n = Number(m[2].replace(/\./g, '').replace(',', '.'))
  return n > 0 ? n : null
}
export function acharVencimento(texto: string): string | null {
  const m = texto.match(/venc[a-z]*\.?[^0-9]{0,40}(\d{2})\/(\d{2})\/(\d{4})/i)
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null
}
export function acharBeneficiario(texto: string) {
  const plano = texto.replace(/\s+/g, ' ')
  const i = plano.search(/benefici[aá]rio|cedente/i)
  const trecho = i >= 0 ? plano.slice(i, i + 220) : ''
  const doc = (trecho.match(/\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}/) ?? plano.match(/\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}/))?.[0] ?? null
  // Tira os rótulos do começo ("Beneficiário", "Agência/Código do Beneficiário", "Nome do beneficiário"...).
  let resto = trecho
  for (let i = 0; i < 4; i++) resto = resto.replace(/^(benefici[aá]rio( final)?|cedente|ag[eê]ncia\s*\/\s*c[oó]digo\s+(do\s+)?(benefici[aá]rio|cedente)|nome(\s+do)?(\s+benefici[aá]rio)?|raz[aã]o social)\s*[:\-]?\s*/i, '')
  const nome = resto.split(/ (CNPJ|CPF|Ag[eê]ncia|Endere|Nosso|Venc|Data|\d{2}\.\d{3}|\d{4})/i)[0].trim().slice(0, 60).replace(/[\s\-–:,.]+$/, '')
  return { nome: nome.length >= 3 ? nome : null, doc: doc ? so(doc) : null }
}
// Fatura de cartão: nome curto do emissor pelo beneficiário (ex.: "PORTOSEG SA CRED FIN INV" → "Porto Seguro").
const EMISSORES: [RegExp, string][] = [[/portoseg|porto seguro/i, 'Porto Seguro'], [/nu pagamentos|nubank/i, 'Nubank'], [/ita[uú]/i, 'Itaú'], [/\binter\b/i, 'Inter'],
  [/santander/i, 'Santander'], [/bradesco|bradescard/i, 'Bradesco'], [/caixa/i, 'Caixa'], [/banco do brasil|\bbb\b/i, 'Banco do Brasil'], [/\bc6\b/i, 'C6'], [/\bxp\b/i, 'XP'],
  [/btg/i, 'BTG'], [/mercado pago/i, 'Mercado Pago'], [/picpay/i, 'PicPay'], [/sicredi/i, 'Sicredi'], [/sicoob/i, 'Sicoob'], [/renner|realize/i, 'Renner'], [/carrefour/i, 'Carrefour']]
export function emissorCartao(t: string) { return EMISSORES.find(([re]) => re.test(t))?.[1] ?? null }
export const pareceFaturaCartao = (assunto: string, texto: string) =>
  (/fatura/i.test(assunto) && /cart[aã]o|cr[eé]dito/i.test(`${assunto} ${texto}`)) || /fatura do cart[aã]o|cart[aã]o de cr[eé]dito/i.test(texto)

export function acharPix(texto: string) {
  const m = texto.replace(/\s+/g, '').match(/000201[0-9A-Za-z.\-_@:/*]{20,500}?6304[0-9A-F]{4}/)
  return m?.[0] ?? null
}
const normalizar = (t: string) => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim()
const brl = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const ddmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`

// Lê o texto do PDF; se for protegido, tenta as senhas guardadas no segredo BOLETO_SENHAS (separadas por vírgula).
export async function textoPdf(buf: ArrayBuffer, senhas: string[] = []) {
  for (const password of [undefined, ...senhas]) {
    try {
      const pdf = await getDocumentProxy(new Uint8Array(buf.slice(0)), password ? { password } : {})
      const { text } = await extractText(pdf, { mergePages: true })
      return Array.isArray(text) ? text.join('\n') : text
    } catch { /* senha errada, protegido ou só imagem: tenta a próxima */ }
  }
  return ''
}

// Autenticação do remetente (o Gmail registra o resultado de DKIM/SPF/DMARC no cabeçalho).
// Devolve o membro que mandou: encaminhamento manual (From = membro, autenticado) ou
// encaminhamento automático por filtro do Gmail (remetente de envelope "membro+caf_=...@gmail.com" com SPF ok).
export function membroRemetente(headers: { key: string; value: string }[], de: string, permitidos: Set<string>): string | null {
  const ar = headers.filter((h) => h.key.toLowerCase() === 'authentication-results').map((h) => h.value.toLowerCase()).join(' ; ')
  if (!ar) return null
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const dominio = de.split('@')[1]
  if (permitidos.has(de) && dominio && (new RegExp(`dmarc=pass[^;]*header\\.from=${esc(dominio)}`).test(ar) || new RegExp(`dkim=pass[^;]*header\\.i=@${esc(dominio)}`).test(ar))) return de
  const envelope = ar.match(/spf=pass[^;]*smtp\.mailfrom=([^\s;]+)/)?.[1]
  const base = envelope?.match(/^([^+@]+)\+caf_=[^@]*@(gmail\.com|googlemail\.com)$/)
  if (base && permitidos.has(`${base[1]}@gmail.com`)) return `${base[1]}@gmail.com`
  return null
}

// ---------- holerite ----------
const MESES_NOME = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
export const pareceHolerite = (t: string) => /holerite|contra-?cheque|demonstrativo de pagamento|recibo de pagamento de sal|folha de pagamento/i.test(t)
const numBr = (t: string) => Number(t.replace(/\./g, '').replace(',', '.'))
// Valor líquido: procura "líquido" perto de um valor; fica com o último (o total costuma vir no fim).
export function acharLiquido(t: string): number | null {
  // Totais em colunas (ADP): "TOTAIS 6.372,99 4.031,15 2.341,84" = vencimentos, descontos, líquido.
  const tot = t.match(/\btotais\s+(\d{1,3}(?:\.\d{3})*,\d{2})\s+(\d{1,3}(?:\.\d{3})*,\d{2})\s+(\d{1,3}(?:\.\d{3})*,\d{2})/i)
  if (tot) return numBr(tot[3])
  const VAL = '(\\d{1,3}(?:\\.\\d{3})*,\\d{2})'
  // Valor depois do rótulo ("Líquido a receber: 2.356,40")...
  const depois = [...t.matchAll(new RegExp(`l[ií]quido(?:\\s+a\\s+receber|\\s+a\\s+pagar|\\s+do\\s+m[eê]s)?[^\\d\\n]{0,40}(?:\\n[^\\d\\n]{0,40})?${VAL}`, 'gi'))]
  // ...ou antes dele, colado ou na mesma linha ("2.356,40Total Líquido", comum em PDFs de folha).
  const antes = [...t.matchAll(new RegExp(`${VAL}[ \\t]*(?:total\\s+)?l[ií]quido`, 'gi'))]
  const v = [...depois, ...antes].map((m) => numBr(m[1])).filter((n) => n > 0)
  return v.length ? v[v.length - 1] : null
}
// Mês de referência: "Referência: 11/2026", "Competência 11/2026", "Novembro/2026", "novembro de 2026".
export function acharCompetencia(t: string): string | null {
  const a = t.match(/(?:refer[eê]ncia|compet[eê]ncia|m[eê]s\s*\/\s*ano|per[ií]odo)[^\d\n]{0,20}(\d{1,2})\s*\/\s*(\d{4})/i)
  if (a) return `${a[2]}-${a[1].padStart(2, '0')}`
  const b = t.toLowerCase().match(new RegExp(`(${MESES_NOME.join('|')})\\s*(?:\\/|de)\\s*(\\d{4})`))
  if (b) return `${b[2]}-${String(MESES_NOME.indexOf(b[1]) + 1).padStart(2, '0')}`
  return null
}
// Data do crédito: "Data de pagamento", "Data do crédito", "Pago em".
export function acharDataPagamento(t: string): string | null {
  const m = t.match(/(?:data\s+(?:de|do)\s+(?:pagamento|cr[eé]dito)|pago\s+em|cr[eé]dito\s+em)[^\d\n]{0,15}(\d{2})\/(\d{2})\/(\d{4})/i)
  if (m) return `${m[3]}-${m[2]}-${m[1]}`
  // Rótulo num bloco e a data mais abaixo (ex.: ADP: "DATA DE PAGAMENTO ... 13/11/2026").
  const l = t.match(/data\s+(?:de|do)\s+(?:pagamento|cr[eé]dito)[\s\S]{0,300}?\b(\d{2})\/(\d{2})\/(\d{4})\b/i)
  return l ? `${l[3]}-${l[2]}-${l[1]}` : null
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  const url = Deno.env.get('SUPABASE_URL')!
  const db = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

  // Autorização: agendador (segredo) ou membro logado.
  const cron = req.headers.get('x-cron-secret')
  let quem: string | null = null
  if (cron) {
    const { data: s } = await db.rpc('obter_segredo', { nome: 'cron_secret' })
    if (!s || cron !== s) return json({ erro: 'nao_autorizado' }, 401)
  } else {
    const u = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } })
    const { data: m } = await u.rpc('is_membro')
    const { data: a } = await u.auth.getUser()
    if (!m || !a.user) return json({ erro: 'nao_autorizado' }, 401)
    quem = a.user.id
  }

  const senhasPdf = (Deno.env.get('BOLETO_SENHAS') ?? '').split(',').map((x) => x.trim()).filter(Boolean)
  const usuario = Deno.env.get('GMAIL_USUARIO'), senha = (Deno.env.get('GMAIL_SENHA_APP') ?? '').replace(/\s+/g, '')
  if (!usuario || !senha) return json({ erro: 'sem_credenciais' }, 500)

  const [{ data: mb }, { data: cv }, { data: regras }, { data: fixas }, { data: extras }] = await Promise.all([
    db.from('membros').select('email,nome'), db.from('convites').select('email'),
    db.from('regras').select('padrao,tipo_match,categoria_id').is('excluido_em', null),
    db.from('contas_fixas').select('id,descricao,categoria_id').is('excluido_em', null),
    db.from('remetentes_autorizados').select('email,pessoa').is('excluido_em', null),
  ])
  // Quem é quem: e-mail (Gmail ou da empresa) → nome da pessoa.
  const pessoaDoEmail = new Map<string, string>([
    ...(mb ?? []).filter((x: { email: string | null; nome: string }) => x.email).map((x: { email: string; nome: string }) => [x.email.toLowerCase(), x.nome] as [string, string]),
    ...(extras ?? []).map((x: { email: string; pessoa: string }) => [x.email.toLowerCase(), x.pessoa] as [string, string]),
  ])
  const { data: cats } = await db.from('categorias').select('id,nome').is('excluido_em', null).eq('tipo', 'despesa')
  // "Água setembro" no assunto: categoria Água.
  const catPeloNome = (alvo: string) => (cats ?? []).filter((c) => normalizar(c.nome).length >= 4 && alvo.includes(normalizar(c.nome))).sort((a, b) => b.nome.length - a.nome.length)[0]?.id ?? null
  const permitidos = new Set([...(mb ?? []), ...(cv ?? []), ...(extras ?? [])].filter((x: { email: string | null }) => x.email).map((x: { email: string }) => x.email.toLowerCase()))
  const holerites: { titulo: string; corpo: string }[] = []

  const imap = new Imap()
  const resumo = { lidos: 0, boletos: 0, holerites: 0, ignorados: 0, recusados: 0, falhas: 0 }
  const avisos: { titulo: string; corpo: string }[] = []
  try {
    await imap.abrir()
    await imap.cmd(`LOGIN "${usuario}" "${senha}"`)
    await imap.cmd('SELECT INBOX')
    // Busca os e-mails dos últimos 10 dias (lidos ou não: abrir o e-mail no celular não pode fazer o boleto se perder)
    // e processa só os que ainda não estão em emails_processados, pelo Message-ID.
    const d = new Date(Date.now() - 10 * 864e5)
    const MES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    const busca = await imap.cmd(`UID SEARCH SINCE ${d.getUTCDate()}-${MES[d.getUTCMonth()]}-${d.getUTCFullYear()}`)
    const todos = (busca.linhas.find((l) => l.startsWith('* SEARCH')) ?? '').replace('* SEARCH', '').trim().split(/\s+/).filter(Boolean)
    let uids: string[] = []
    if (todos.length) {
      const cab = await imap.cmd(`UID FETCH ${todos.join(',')} (UID BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])`)
      const ids = cab.pares.map((p) => ({ uid: p.linha.match(/UID (\d+)/)?.[1] ?? '', mid: td.decode(p.literal).match(/message-id:\s*(<[^>\r\n]+>)/i)?.[1] ?? null })).filter((x) => x.uid)
      const conhecidos = new Set<string>()
      const mids = ids.map((x) => x.mid).filter(Boolean) as string[]
      for (let i = 0; i < mids.length; i += 100) {
        const { data } = await db.from('emails_processados').select('message_id').in('message_id', mids.slice(i, i + 100))
        for (const r of data ?? []) conhecidos.add(r.message_id)
      }
      uids = ids.filter((x) => !x.mid || !conhecidos.has(x.mid)).map((x) => x.uid).slice(0, 15)
    }

    for (const uid of uids) {
      resumo.lidos++
      try {
        const f = await imap.cmd(`UID FETCH ${uid} (BODY.PEEK[])`)
        const bruto = f.literais[0]
        if (!bruto) continue
        const email = await PostalMime.parse(bruto)
        const de = (email.from?.address ?? '').toLowerCase()
        const msgId = email.messageId ?? `uid-${uid}`
        const jaVisto = await db.from('emails_processados').select('id').eq('message_id', msgId).maybeSingle()
        if (jaVisto.data) { await imap.cmd(`UID STORE ${uid} +FLAGS (\\Seen)`); continue }
        const registrar = (resultado: string, vencimento_id: string | null = null) =>
          db.from('emails_processados').insert({ message_id: msgId, remetente: de, assunto: (email.subject ?? '').slice(0, 200), resultado, vencimento_id })

        if (!membroRemetente(email.headers, de, permitidos)) {
          resumo.recusados++; await registrar(permitidos.has(de) ? 'recusado_autenticacao' : 'recusado_remetente')
          await imap.cmd(`UID STORE ${uid} +FLAGS (\\Seen)`); continue
        }

        const pdfs = (email.attachments ?? []).filter((a) => a.mimeType === 'application/pdf' || /\.pdf$/i.test(a.filename ?? ''))

        // Holerite: nunca vira conta a pagar. Fica pendente para alguém conferir no app.
        if (pareceHolerite(`${email.subject ?? ''} ${pdfs.map((p) => p.filename).join(' ')}`)) {
          const remetente = membroRemetente(email.headers, de, permitidos) ?? de
          // Cada PDF anexado é um holerite (ex.: adiantamento e pagamento no mesmo e-mail).
          const docs: { buf: ArrayBuffer | null; texto: string; viaLink: boolean }[] = []
          for (const a of pdfs) docs.push({ buf: a.content as ArrayBuffer, texto: await textoPdf(a.content as ArrayBuffer, senhasPdf), viaLink: false })
          // Sem PDF anexado: o aviso do portal costuma trazer um link para o documento.
          // Tenta baixar (só HTTPS, só arquivo que comece como PDF, até 10 MB). Se o portal pedir login, não baixa nada.
          if (!docs.length) {
            const desembrulhar = (u: string) => {
              try { const x = new URL(u); if (/safelinks\.protection\.outlook\.com$/i.test(x.hostname)) return x.searchParams.get('url') ?? u; return u } catch { return u }
            }
            const hrefs = [...(email.html ?? '').matchAll(/href\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1].replace(/&amp;/g, '&'))
            const soltos = [...(email.text ?? '').matchAll(/https:\/\/[^\s<>"')\]]+/g)].map((m) => m[0])
            const ruido = /unsubscribe|descadastr|facebook|instagram|linkedin|twitter|youtube|whatsapp|google\.com\/maps|\.(png|jpe?g|gif)(\?|$)/i
            const chave = /document|holerite|download|arquivo|visualiz|pdf|recibo|contracheque/i
            const links = [...new Set([...hrefs, ...soltos].map(desembrulhar))].filter((u) => /^https:\/\//i.test(u) && !ruido.test(u))
              .sort((a, b) => Number(chave.test(b)) - Number(chave.test(a)))
            for (const link of links.slice(0, 6)) {
              try {
                const r = await fetch(link, { redirect: 'follow', signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'Mozilla/5.0 (Assessor da Casa)' } })
                const buf = await r.arrayBuffer()
                const ehPdf = buf.byteLength > 5 && td.decode(new Uint8Array(buf.slice(0, 5))) === '%PDF-'
                console.log('holerite link', new URL(link).host, r.status, (r.headers.get('content-type') ?? '').slice(0, 40), buf.byteLength, ehPdf)
                if (r.ok && ehPdf && buf.byteLength < 10_000_000) { docs.push({ buf, texto: await textoPdf(buf, senhasPdf), viaLink: true }); break }
              } catch (e) { console.log('holerite link falhou', String(e).slice(0, 160)) }
            }
            if (!docs.length) console.log('holerite sem PDF baixável; links testados:', links.slice(0, 6).map((u) => { try { return new URL(u).host } catch { return '?' } }).join(', '))
          }
          if (!docs.length) docs.push({ buf: null, texto: '', viaLink: false })   // só o aviso: registra para completar à mão
          const corpo = `${email.subject ?? ''}\n${email.text ?? ''}`
          const doAssunto = (() => { const m = (email.subject ?? '').match(/\b(0?[1-9]|1[0-2])\s*\/\s*(20\d{2})\b/); return m ? `${m[2]}-${m[1].padStart(2, '0')}` : null })()
          for (const doc of docs) {
            const tudo = `${doc.texto}\n${corpo}`
            // Pessoa: quem encaminhou; se não der, o nome que aparece no holerite.
            let pessoa = pessoaDoEmail.get(remetente.toLowerCase()) ?? pessoaDoEmail.get(de) ?? null
            if (!pessoa) pessoa = (mb ?? []).map((x: { nome: string }) => x.nome).find((n: string) => normalizar(tudo).includes(normalizar(n))) ?? null
            // Linhas do holerite: o que é padrão CLT e o que é variável (hora extra, coparticipação...).
            let detalhe = doc.buf ? await detalharHolerite(doc.buf, senhasPdf) : null
            detalhe ??= peloTexto(doc.texto || tudo)
            // Líquido: pelos totais (vencimentos − descontos) quando as linhas batem; senão, pelo rótulo "líquido".
            const pelosTotais = detalhe?.confere && detalhe.total_proventos != null && detalhe.total_descontos != null
              ? Math.round((detalhe.total_proventos - detalhe.total_descontos) * 100) / 100 : null
            const valor_liquido = pelosTotais ?? acharLiquido(doc.texto || tudo)
            console.log('holerite linhas', detalhe?.itens.length ?? 0, 'confere', detalhe?.confere ?? false)
            const competencia = (doc.texto && acharCompetencia(doc.texto)) || acharCompetencia(corpo) || doAssunto
            const data_pagamento = doc.texto ? acharDataPagamento(doc.texto) : null
            // Adiantamento: o próprio holerite paga "adiantamento" como provento (no do fim do mês ele aparece como desconto).
            const adto = detalhe?.itens.length ? detalhe.itens.some((i) => i.tipo === 'provento' && /adiant|quinzen/i.test(i.descricao))
              : docs.length === 1 && /\badto\b|adiantamento|quinzena/i.test(tudo)
            // Salário certo: da pessoa, pelo dia do crédito (ou adiantamento = dia 15, senão último dia).
            let receita_prevista_id: string | null = null
            if (pessoa) {
              const { data: rs } = await db.from('receitas_previstas').select('id,dia').is('excluido_em', null).eq('tipo', 'regular').eq('ativo', true).eq('pessoa', pessoa)
              if (rs?.length) {
                const dia = data_pagamento ? Number(data_pagamento.slice(8, 10)) : adto ? 15 : 31
                receita_prevista_id = [...rs].sort((a, b) => Math.abs((a.dia ?? 31) - dia) - Math.abs((b.dia ?? 31) - dia))[0].id
              }
            }
            let arquivo_path: string | null = null
            if (doc.buf) {
              const caminho = `${new Date().toISOString().slice(0, 7)}/${crypto.randomUUID()}.pdf`
              const up = await db.storage.from('anexos').upload(caminho, doc.buf, { contentType: 'application/pdf' })
              if (!up.error) arquivo_path = caminho
            }
            const { data: novo, error } = await db.from('holerites_recebidos').insert({
              pessoa, receita_prevista_id, competencia, valor_liquido, data_pagamento, arquivo_path,
              itens: detalhe?.itens ?? [], total_proventos: detalhe?.total_proventos ?? null, total_descontos: detalhe?.total_descontos ?? null,
              assunto: (email.subject ?? '').slice(0, 200), remetente,
            }).select('id').single()
            if (error) throw error
            const mesTxt = competencia ? `${MESES_NOME[Number(competencia.slice(5, 7)) - 1]}` : ''
            const desc = `holerite${adto ? ' do adiantamento' : ''}${mesTxt ? ` de ${mesTxt}` : ''}${pessoa ? ` d${/a$/i.test(pessoa) ? 'a' : 'o'} ${pessoa}` : ''}`
            const falta = [!valor_liquido && 'o valor líquido', !competencia && 'o mês', !pessoa && 'de quem é'].filter(Boolean) as string[]
            await db.from('chat_mensagens').insert({
              autor: null, tom: 'ok', ref: `holerite-email:${novo.id}`,
              texto: `🧾 Chegou por e-mail o ${desc}${valor_liquido ? `, líquido ${brl(valor_liquido)}` : ''}.${doc.viaLink ? ' Baixei o PDF pelo link do e-mail.' : !doc.buf ? ' O e-mail veio sem o PDF e o link não baixou o arquivo.' : ''}${resumoVariaveis(detalhe)}${detalhe && !detalhe.confere && detalhe.itens.length ? ' (As linhas não bateram com o total: confira no PDF.)' : ''}${falta.length ? ` Não consegui ler ${falta.join(', ')}: complete na conferência.` : ''} Confira para registrar a receita.`,
              botoes: [{ rotulo: 'Conferir holerite', acao: `holerite:${novo.id}` }],
            })
            resumo.holerites++
            holerites.push({ titulo: '🧾 Holerite recebido', corpo: `${desc[0].toUpperCase()}${desc.slice(1)}${valor_liquido ? `, líquido ${brl(valor_liquido)}` : ''}. Toque para conferir.` })
          }
          await registrar('holerite')
          await imap.cmd(`UID STORE ${uid} +FLAGS (\\Seen)`)
          continue
        }

        // Procura o boleto: primeiro nos PDFs, depois no texto do e-mail.
        let boleto: Boleto | null = null, textoUsado = '', pdfBoleto: (typeof pdfs)[number] | null = null, outrosCodigos: Boleto[] = []
        for (const a of pdfs) {
          const t = await textoPdf(a.content as ArrayBuffer, senhasPdf)
          const { principal, outros } = escolherBoleto(acharBoletos(t), t)
          if (principal) { boleto = principal; outrosCodigos = outros; textoUsado = t; pdfBoleto = a; break }
        }
        // Texto e HTML do e-mail (o código às vezes só aparece na versão HTML).
        const html = (email.html ?? '').replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|tr|td|li)>/gi, '\n').replace(/<[^>]+>/g, ' ')
          .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
        const corpoTxt = `${email.subject ?? ''}\n${email.text ?? ''}\n${html}`
        if (!boleto) { const b = acharBoleto(corpoTxt); if (b) { boleto = b; textoUsado = corpoTxt } }
        pdfBoleto ??= pdfs[0] ?? null   // guarda o PDF mesmo quando não deu para ler o código

        const pareceBoleto = /boleto|fatura|conta|cobran|vencimento|pagamento/i.test(`${email.subject} ${pdfs.map((p) => p.filename).join(' ')}`)
        if (!boleto && !(pdfs.length && pareceBoleto)) {
          resumo.ignorados++; await registrar('ignorado'); await imap.cmd(`UID STORE ${uid} +FLAGS (\\Seen)`); continue
        }

        const textoTudo = `${textoUsado}\n${corpoTxt}`
        const ben = acharBeneficiario(textoTudo)
        const assunto = (email.subject ?? '').replace(/^\s*((fwd?|enc|res|re|tr)\s*:\s*)+/i, '').trim()
        // Fatura de cartão: "Fatura cartão Porto Seguro" em vez do nome da financeira.
        const emissor = pareceFaturaCartao(assunto, textoTudo) ? (emissorCartao(ben.nome ?? '') ?? emissorCartao(assunto) ?? emissorCartao(textoTudo.slice(0, 3000))) : null
        const descricao = (emissor ? `Fatura cartão ${emissor}` : ben.nome ?? assunto ?? 'Boleto').slice(0, 60) || 'Boleto'
        // Conta de consumo (água, luz, gás) sem a palavra "vencimento" legível: usa o dia de vencimento
        // das contas anteriores da mesma matrícula para achar a data certa no documento.
        let anterior: { vencimento: string; categoria_id: string | null; descricao: string } | null = null
        if (boleto?.tipo === 'arrecadacao') {
          const { data: hist } = await db.from('vencimentos').select('vencimento,categoria_id,descricao,linha_digitavel').is('excluido_em', null)
            .like('linha_digitavel', '8%').order('vencimento', { ascending: false }).limit(60)
          anterior = (hist ?? []).find((h) => h.linha_digitavel !== boleto!.linha && contaArrecadacao(h.linha_digitavel) === contaArrecadacao(boleto!.linha)) ?? null
        }
        const datasTexto = [...textoTudo.matchAll(/\b(\d{2})\/(\d{2})\/(\d{4})\b/g)].map((m) => `${m[3]}-${m[2]}-${m[1]}`)
        const pelaConta = anterior ? datasTexto.filter((d) => d.slice(8) === anterior!.vencimento.slice(8) && d > anterior!.vencimento).sort()[0] ?? null : null
        // Data impressa no boleto vale mais que a do código de barras quando as duas diferem pouco
        // (ex.: fatura de cartão com vencimento 16/11 e código gerado para 01/12).
        const impresso = textoUsado ? acharVencimento(textoUsado) : null
        const pertoDoCodigo = (d: string | null) => !!d && !!boleto?.vencimento && Math.abs(Date.parse(d) - Date.parse(boleto.vencimento)) <= 40 * 864e5
        const vencimento = (boleto?.tipo === 'bancario' && pertoDoCodigo(impresso) ? impresso : null) ?? boleto?.vencimento ?? pelaConta ?? acharVencimento(textoTudo)
        const pix = acharPix(textoTudo)
        const alertas: string[] = []
        if (!boleto) alertas.push(pdfs.length ? 'Não consegui ler o código do boleto: o PDF tem senha ou é imagem. Abra o boleto anexado e confira valor e código.' : 'O e-mail não trouxe o código do boleto nem o PDF. Baixe a fatura pelo link do e-mail e encaminhe o PDF, ou cole o código em Editar.')
        if (!vencimento) alertas.push('Vencimento não encontrado: confira a data.')
        for (const o of outrosCodigos) if (o.valor && o.valor !== boleto?.valor) alertas.push(`O documento também traz um código de ${brl(o.valor)} (provável aviso de conta anterior em aberto). Confira se ela já está paga.`)

        // Anexa o PDF do boleto.
        let boleto_path: string | null = null
        if (pdfBoleto) {
          const caminho = `${new Date().toISOString().slice(0, 7)}/${crypto.randomUUID()}.pdf`
          const up = await db.storage.from('anexos').upload(caminho, pdfBoleto.content as ArrayBuffer, { contentType: 'application/pdf' })
          if (!up.error) boleto_path = caminho
        }

        // Já existe este boleto?
        if (boleto) {
          const dup = await db.from('vencimentos').select('id').eq('linha_digitavel', boleto.linha).is('excluido_em', null).maybeSingle()
          if (dup.data) { await registrar('duplicado', dup.data.id); await imap.cmd(`UID STORE ${uid} +FLAGS (\\Seen)`); continue }
        }

        // Categoria pela regra do beneficiário; e tenta casar com uma conta fixa já prevista no mês.
        const alvo = normalizar(`${descricao} ${assunto}`)
        const regra = (regras ?? []).filter((r) => r.padrao && alvo.includes(r.padrao)).sort((a, b) => b.padrao.length - a.padrao.length)[0]
        const venc = vencimento ?? new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10)
        const ini = new Date(Date.parse(venc) - 7 * 864e5).toISOString().slice(0, 10)
        const fim = new Date(Date.parse(venc) + 7 * 864e5).toISOString().slice(0, 10)
        const { data: abertos } = await db.from('vencimentos').select('id,descricao,conta_fixa_id,linha_digitavel')
          .is('excluido_em', null).eq('status', 'aberta').is('linha_digitavel', null).gte('vencimento', ini).lte('vencimento', fim)
        const casados = (abertos ?? []).filter((v) => normalizar(v.descricao).split(' ').some((p) => p.length >= 4 && alvo.includes(p)))
        const alvoVenc = casados.length === 1 ? casados[0] : null

        // Beneficiário diferente do último boleto desta conta = possível golpe.
        if (ben.doc) {
          let q = db.from('vencimentos').select('beneficiario_doc').not('beneficiario_doc', 'is', null).is('excluido_em', null).order('vencimento', { ascending: false }).limit(1)
          q = alvoVenc?.conta_fixa_id ? q.eq('conta_fixa_id', alvoVenc.conta_fixa_id) : q.ilike('descricao', descricao)
          const { data: ant } = await q
          if (ant?.[0] && ant[0].beneficiario_doc !== ben.doc) alertas.push('O CNPJ/CPF do beneficiário é diferente do último boleto desta conta. Confira antes de pagar.')
        }

        const dados = {
          valor: boleto?.valor ?? acharValor(textoTudo), linha_digitavel: boleto?.linha ?? null, boleto_path,
          beneficiario: ben.nome, beneficiario_doc: ben.doc, pix_copia_cola: pix, origem: 'email', alerta: alertas.join(' ') || null,
        }
        let vencId: string | null = null
        if (alvoVenc) {
          const { error } = await db.from('vencimentos').update({ ...dados, ...(vencimento ? { vencimento } : {}) }).eq('id', alvoVenc.id)
          if (error) throw error
          vencId = alvoVenc.id
        } else {
          const fixa = (fixas ?? []).find((x) => normalizar(x.descricao).split(' ').some((p) => p.length >= 4 && alvo.includes(p)))
          const { data: novo, error } = await db.from('vencimentos').insert({
            ...dados, descricao, vencimento: venc, status: 'aberta',
            categoria_id: regra?.categoria_id ?? fixa?.categoria_id ?? anterior?.categoria_id ?? catPeloNome(alvo),
          }).select('id').single()
          if (error) throw error
          vencId = novo.id
        }
        resumo.boletos++
        await registrar(boleto ? 'boleto' : 'boleto_sem_codigo', vencId)
        await imap.cmd(`UID STORE ${uid} +FLAGS (\\Seen)`)
        avisos.push({
          titulo: alertas.some((a) => a.includes('CNPJ')) ? '⚠️ Boleto com beneficiário diferente' : '🧾 Boleto recebido',
          corpo: `${descricao}${dados.valor ? `, ${brl(dados.valor)}` : ''}${vencimento ? `, vence ${ddmm(vencimento)}` : ''}${alertas.length ? '. Confira em Contas.' : ''}`,
        })
      } catch (e) {
        resumo.falhas++
        console.error('falha no e-mail', uid, e)   // fica não lido para tentar de novo
      }
    }
    await imap.cmd('LOGOUT').catch(() => {})
  } catch (e) {
    console.error('boletos-email', e)
    imap.fechar()
    const msg = String(e)
    return json({ erro: /AUTHENTICATIONFAILED|Invalid credentials/i.test(msg) ? 'login_recusado' : 'falha_imap', ...resumo }, 500)
  }
  imap.fechar()

  // Aviso no celular pela função de avisos.
  if (holerites.length) {
    const { data: s } = await db.rpc('obter_segredo', { nome: 'cron_secret' })
    await fetch(`${url}/functions/v1/avisos`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-cron-secret': s as string },
      body: JSON.stringify({ acao: 'boleto', titulo: holerites[0].titulo, corpo: holerites.map((h) => h.corpo).join(' · ').slice(0, 300), url: '/?aba=lancar' }),
    }).catch((e) => console.error('aviso falhou', e))
  }
  if (avisos.length) {
    const { data: s } = await db.rpc('obter_segredo', { nome: 'cron_secret' })
    const um = avisos.length === 1
    await fetch(`${url}/functions/v1/avisos`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-cron-secret': s as string },
      body: JSON.stringify({ acao: 'boleto', titulo: um ? avisos[0].titulo : `🧾 ${avisos.length} boletos recebidos`, corpo: um ? avisos[0].corpo : avisos.map((a) => a.corpo).join(' · ').slice(0, 300), url: '/?aba=contas' }),
    }).catch((e) => console.error('aviso falhou', e))
  }
  return json({ ok: true, ...resumo, pedido_por: quem ? 'membro' : 'agendador' })
})
