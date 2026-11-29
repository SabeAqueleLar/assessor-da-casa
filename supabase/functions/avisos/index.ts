// Avisos do Assessor da Casa (push no celular).
// Chamado pelo agendador (pg_cron) com o cabeçalho x-cron-secret, ou pelo app (usuário logado) para "enviar teste".
// Ações: manha (8h30), noite (20h30), relatorio (domingo 19h/20h e repetições 9h/19h até ser visto), teste.
import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } })
const brl = (n: number) => (Number(n) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

// Brasil sem horário de verão: São Paulo = UTC−3.
const agoraSP = () => new Date(Date.now() - 3 * 3600e3)
const isoSP = (d = agoraSP()) => d.toISOString().slice(0, 10)
const ddmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`
function ultimoDomingo() { const d = agoraSP(); d.setUTCDate(d.getUTCDate() - d.getUTCDay()); return isoSP(d) }
const diasEntre = (a: string, b: string) => Math.round((Date.parse(b + 'T12:00Z') - Date.parse(a + 'T12:00Z')) / 864e5)

// ---------- Web Push nativo (RFC 8291 aes128gcm + VAPID RFC 8292), só com WebCrypto.
const b64u = {
  dec(s: string) { const p = '='.repeat((4 - (s.length % 4)) % 4); return Uint8Array.from(atob((s + p).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)) },
  enc(b: Uint8Array) { let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') },
}
const te = new TextEncoder()
const junta = (...ps: Uint8Array[]) => { const r = new Uint8Array(ps.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of ps) { r.set(p, o); o += p.length } return r }
async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, len: number) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8))
}
async function chavesVapid(pub: string, priv: string) {
  const p = b64u.dec(pub)
  const jwk = { kty: 'EC', crv: 'P-256', x: b64u.enc(p.slice(1, 33)), y: b64u.enc(p.slice(33, 65)), d: priv, ext: true }
  return { pub, privada: await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']) }
}
async function jwtVapid(aud: string, sub: string, privada: CryptoKey) {
  const cab = b64u.enc(te.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  const corpo = b64u.enc(te.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub })))
  const ass = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privada, te.encode(`${cab}.${corpo}`)))
  return `${cab}.${corpo}.${b64u.enc(ass)}`
}
async function cifrar(payload: string, p256dh: string, auth: string) {
  const uaPub = b64u.dec(p256dh), segredoAuth = b64u.dec(auth)
  const par = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', par.publicKey))
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const compartilhado = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, par.privateKey, 256))
  const ikm = await hkdf(segredoAuth, compartilhado, junta(te.encode('WebPush: info\0'), uaPub, asPub), 32)
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const cek = await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16)
  const nonce = await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12)
  const k = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt'])
  const cifrado = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, k, junta(te.encode(payload), new Uint8Array([2]))))
  const rs = new Uint8Array([0, 0, 16, 0])
  return junta(salt, rs, new Uint8Array([asPub.length]), asPub, cifrado)
}
async function enviarPush(endpoint: string, chaves: { p256dh: string; auth: string }, payload: string, vapid: { pub: string; privada: CryptoKey }, sub: string) {
  const jwt = await jwtVapid(new URL(endpoint).origin, sub, vapid.privada)
  const corpo = await cifrar(payload, chaves.p256dh, chaves.auth)
  const r = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(6 * 3600), Urgency: 'normal', Authorization: `vapid t=${jwt}, k=${vapid.pub}` },
    body: corpo,
  })
  if (!r.ok) { const t = await r.text().catch(() => ''); throw { statusCode: r.status, body: t } }
}

type Membro = { user_id: string; nome: string }
type Msg = { titulo: string; corpo: string; url?: string; tag?: string }

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  const url = Deno.env.get('SUPABASE_URL')!
  const db = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const segredo = async (n: string) => (await db.rpc('obter_segredo', { nome: n })).data as string | null

  const corpo = await req.json().catch(() => ({}))
  const acao = String(corpo.acao ?? '')

  // Autorização: agendador (segredo) ou membro logado (só para "teste").
  let soUsuario: string | null = null
  const cron = req.headers.get('x-cron-secret')
  if (cron) {
    if (cron !== (await segredo('cron_secret'))) return json({ erro: 'nao_autorizado' }, 401)
  } else {
    const u = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } })
    const { data: m } = await u.rpc('is_membro')
    const { data: a } = await u.auth.getUser()
    if (!m || !a.user || acao !== 'teste') return json({ erro: 'nao_autorizado' }, 401)
    soUsuario = a.user.id
  }

  const vapid = await chavesVapid((await segredo('vapid_public'))!, (await segredo('vapid_private'))!)
  const { data: membros } = await db.from('membros').select('user_id,nome')
  const lista = (membros ?? []) as Membro[]

  const falhas: { status: number | null; corpo: string; host: string }[] = []
  async function enviar(userIds: string[], msg: Msg, tipo: string, chave?: string, registrar = true) {
    const { data: subs } = await db.from('push_inscricoes').select('id,user_id,endpoint,chaves').in('user_id', userIds)
    let ok = 0
    for (const s of subs ?? []) {
      try {
        await enviarPush(s.endpoint, s.chaves, JSON.stringify(msg), vapid, 'mailto:lucasullmann08@gmail.com')
        ok++
      } catch (e) {
        const err = e as { statusCode?: number; body?: string; message?: string }
        falhas.push({ status: err.statusCode ?? null, corpo: String(err.body ?? err.message ?? e).slice(0, 300), host: new URL(s.endpoint).host })
        console.error('push falhou', err.statusCode, err.body ?? err.message)
        // Só remove inscrição quando o serviço de push diz que ela não existe mais.
        if (err.statusCode === 410) await db.from('push_inscricoes').delete().eq('id', s.id)
      }
    }
    if (registrar) for (const uid of userIds) await db.from('avisos_enviados').insert({ tipo, user_id: uid, chave: chave ?? null, titulo: msg.titulo, corpo: msg.corpo, url: msg.url ?? '/' })
    return ok
  }

  const hoje = isoSP()
  const todos = lista.map((m) => m.user_id)

  if (acao === 'teste') {
    const n = await enviar([soUsuario!], { titulo: '✓ Teste: notificações ativas neste celular', corpo: 'Você vai receber aqui os avisos de contas, lançamentos e o relatório da semana.', url: '/' }, 'teste')
    return json({ enviados: n, falhas })
  }

  // ---------- recado no chat de um membro para o outro (gatilho do banco, só com o segredo do agendador)
  if (acao === 'mensagem') {
    const outros = todos.filter((id) => id !== String(corpo.autor ?? ''))
    if (!outros.length) return json({ enviados: 0 })
    const n = await enviar(outros, { titulo: `💬 ${String(corpo.titulo ?? 'Mensagem').slice(0, 40)}`, corpo: String(corpo.corpo ?? '').slice(0, 200), url: '/?aba=lancar', tag: 'chat' }, 'mensagem', undefined, false)
    return json({ enviados: n })
  }

  // ---------- boleto recebido por e-mail (chamado pela função boletos-email, só com o segredo do agendador)
  if (acao === 'boleto') {
    const n = await enviar(todos, {
      titulo: String(corpo.titulo ?? '🧾 Boleto recebido').slice(0, 80), corpo: String(corpo.corpo ?? '').slice(0, 300),
      url: String(corpo.url ?? '/?aba=contas').startsWith('/') ? String(corpo.url ?? '/?aba=contas') : '/?aba=contas', tag: 'boleto',
    }, 'boleto')
    return json({ enviados: n })
  }

  // ---------- contas a vencer / vencidas sem comprovante
  async function linhasVencimentos(soHoje: boolean) {
    let q = db.from('vencimentos').select('descricao,valor,vencimento').is('excluido_em', null).eq('status', 'aberta')
    q = soHoje ? q.eq('vencimento', hoje) : q.lte('vencimento', hoje)
    const { data } = await q.order('vencimento')
    return (data ?? []).map((v) => {
      const d = diasEntre(v.vencimento, hoje)
      const valor = v.valor != null ? ` (${brl(v.valor)})` : ''
      return d <= 0 ? `${v.descricao}${valor} vence hoje` : `${v.descricao}${valor} venceu há ${d} dia${d === 1 ? '' : 's'}, sem comprovante`
    })
  }

  if (acao === 'manha') {
    const partes: string[] = []
    const titulos: string[] = []
    const vencs = await linhasVencimentos(false)
    if (vencs.length) {
      const { data: tv } = await db.from('vencimentos').select('valor').is('excluido_em', null).eq('status', 'aberta').lte('vencimento', hoje)
      const soma = (tv ?? []).reduce((s, v) => s + Number(v.valor ?? 0), 0)
      titulos.push(`${vencs.length} conta${vencs.length > 1 ? 's' : ''} para pagar${soma ? ` · ${brl(soma)}` : ''}`)
    }
    if (vencs.length) partes.push(vencs.slice(0, 4).join('; ') + (vencs.length > 4 ? ` e mais ${vencs.length - 4}` : ''))
    const { data: reemb } = await db.from('lancamentos').select('valor,reembolso').is('excluido_em', null).in('reembolso', ['solicitar', 'aguardando'])
    const solicitar = (reemb ?? []).filter((r) => r.reembolso === 'solicitar')
    const aguardando = (reemb ?? []).filter((r) => r.reembolso === 'aguardando')
    if (solicitar.length) titulos.push(`${solicitar.length} reembolso${solicitar.length > 1 ? 's' : ''} para solicitar`)
    if (solicitar.length) partes.push(`Solicitar reembolso: ${solicitar.length} gasto${solicitar.length > 1 ? 's' : ''} (${brl(solicitar.reduce((s, r) => s + Number(r.valor), 0))})`)
    if (aguardando.length) {
      const { data: ult } = await db.from('avisos_enviados').select('em').eq('tipo', 'reembolso_aguardando').order('em', { ascending: false }).limit(1)
      const ultimo = ult?.[0]?.em ? isoSP(new Date(Date.parse(ult[0].em) - 3 * 3600e3)) : null
      if (!ultimo || diasEntre(ultimo, hoje) >= 3) {
        if (!titulos.length) titulos.push(`${aguardando.length} reembolso${aguardando.length > 1 ? 's' : ''} aguardando`)
        partes.push(`Aguardando reembolso: ${aguardando.length} (${brl(aguardando.reduce((s, r) => s + Number(r.valor), 0))})`)
        await db.from('avisos_enviados').insert({ tipo: 'reembolso_aguardando', chave: hoje })
      }
    }
    if (!partes.length) return json({ enviado: false, motivo: 'nada pendente' })
    const n = await enviar(todos, { titulo: titulos.join(' · ') || 'Pendências de hoje', corpo: partes.join(' · '), url: vencs.length ? '/?aba=contas' : '/?aba=mais', tag: 'manha' }, 'manha', hoje)
    return json({ enviados: n })
  }

  if (acao === 'noite') {
    const inicio = new Date(Date.parse(hoje + 'T00:00:00Z') + 3 * 3600e3).toISOString()
    const { data: lancHoje } = await db.from('lancamentos').select('criado_por').is('excluido_em', null).gte('criado_em', inicio)
    const { data: semGasto } = await db.from('dias_sem_gasto').select('user_id').eq('data', hoje)
    const vencs = await linhasVencimentos(true)
    const resultados: Record<string, number> = {}
    const nada = !(lancHoje ?? []).length && !(semGasto ?? []).length
    const partes: string[] = []
    if (nada) partes.push('Hoje não teve nenhum lançamento. Teve gasto? Se não teve, marque "Dia sem gastos".')
    if (vencs.length) partes.push(`Atenção: ${vencs.join('; ')}.`)
    if (partes.length) resultados.casal = await enviar(todos, { titulo: nada && vencs.length ? `Nenhum gasto lançado hoje · ${vencs.length} conta${vencs.length > 1 ? 's' : ''} vence${vencs.length > 1 ? 'm' : ''} hoje` : nada ? 'Nenhum gasto lançado hoje. Teve gasto?' : `${vencs.length} conta${vencs.length > 1 ? 's' : ''} vence${vencs.length > 1 ? 'm' : ''} hoje sem comprovante`, corpo: partes.join(' '), url: nada ? '/?aba=lancar' : '/?aba=contas', tag: 'noite' }, 'noite', hoje)

    // Aviso individual: 2 dias sem lançar nada.
    const doisDias = new Date(Date.parse(hoje + 'T00:00:00Z') + 3 * 3600e3 - 864e5).toISOString()
    const { data: recentes } = await db.from('lancamentos').select('criado_por').gte('criado_em', doisDias)
    const { data: dsg } = await db.from('dias_sem_gasto').select('user_id').gte('data', isoSP(new Date(agoraSP().getTime() - 864e5)))
    for (const m of lista) {
      const lancou = (recentes ?? []).some((r) => r.criado_por === m.user_id) || (dsg ?? []).some((r) => r.user_id === m.user_id)
      if (!lancou) resultados[m.nome] = await enviar([m.user_id], { titulo: `${m.nome}, 2 dias sem lançar gastos`, corpo: 'Registre os gastos de ontem e de hoje para o orçamento ficar certo.', url: '/?aba=lancar', tag: 'individual' }, 'dois_dias', hoje)
    }
    return json(resultados)
  }

  if (acao === 'relatorio') {
    const referencia = ultimoDomingo()
    const { data: vistos } = await db.from('relatorio_vistos').select('user_id').eq('referencia', referencia)
    const pendentes = todos.filter((id) => !(vistos ?? []).some((v) => v.user_id === id))
    if (!pendentes.length) return json({ enviado: false, motivo: 'todos já viram' })

    // Resumo do mês: renda regular, gasto, projeção (fixos pelo valor; variáveis pelo ritmo) e grupos acima da meta.
    const mes = hoje.slice(0, 7)
    const [y, m] = mes.split('-').map(Number)
    const diasMes = new Date(Date.UTC(y, m, 0)).getUTCDate()
    const dia = Number(hoje.slice(8, 10))
    const [{ data: grupos }, { data: cats }, { data: gastos }, { data: abertos }, { data: receitas }, { data: cfg }] = await Promise.all([
      db.from('grupos').select('id,nome,pct_principal,pct_alternativa,pct_personalizada').is('excluido_em', null),
      db.from('categorias').select('id,grupo_id').is('excluido_em', null),
      db.from('lancamentos').select('categoria_id,valor,vencimento_id,reembolso').is('excluido_em', null).eq('tipo', 'despesa').gte('data', `${mes}-01`).lte('data', `${mes}-${diasMes}`),
      db.from('vencimentos').select('categoria_id,valor').is('excluido_em', null).eq('status', 'aberta').gte('vencimento', `${mes}-01`).lte('vencimento', `${mes}-${diasMes}`),
      db.from('receitas_previstas').select('valor').is('excluido_em', null).eq('tipo', 'regular').eq('ativo', true),
      db.from('config').select('valor').eq('chave', 'orcamento_versao').maybeSingle(),
    ])
    const versao = cfg?.valor ?? 'principal'
    const renda = (receitas ?? []).reduce((s, r) => s + Number(r.valor), 0)
    const grupoDe = (cid: string | null) => (cats ?? []).find((c) => c.id === cid)?.grupo_id ?? null
    const porGrupo: Record<string, { gasto: number; variavel: number; fixo: number }> = {}
    let total = 0
    for (const g of (gastos ?? []).filter((x) => x.reembolso !== 'reembolsado')) {
      const k = grupoDe(g.categoria_id) ?? 'sem'
      const o = (porGrupo[k] ??= { gasto: 0, variavel: 0, fixo: 0 })
      o.gasto += Number(g.valor); total += Number(g.valor)
      if (g.vencimento_id) o.fixo += Number(g.valor); else o.variavel += Number(g.valor)
    }
    for (const a of abertos ?? []) { const k = grupoDe(a.categoria_id) ?? 'sem'; (porGrupo[k] ??= { gasto: 0, variavel: 0, fixo: 0 }).fixo += Number(a.valor ?? 0) }
    const proj = (o?: { variavel: number; fixo: number }) => (o ? (o.variavel / Math.max(dia, 1)) * diasMes + o.fixo : 0)
    const totalProj = Object.values(porGrupo).reduce((s, o) => s + proj(o), 0)
    const estourando: string[] = []
    for (const g of grupos ?? []) {
      const pct = Number(versao === 'alternativa' ? g.pct_alternativa : versao === 'personalizada' ? (g.pct_personalizada ?? g.pct_principal) : g.pct_principal)
      const meta = (renda * pct) / 100
      const p = proj(porGrupo[g.id])
      if (meta > 0 && p > meta) estourando.push(`${g.nome} (+${brl(p - meta)})`)
    }
    const sinal = renda > 0 ? (totalProj / renda <= 0.9 ? '🟢' : totalProj / renda <= 1 ? '🟡' : '🔴') : ''
    const corpoMsg = renda > 0
      ? `${sinal} Gasto no mês: ${brl(total)}. Projeção: ${brl(totalProj)} de ${brl(renda)} (${Math.round((totalProj / renda) * 100)}%).${estourando.length ? ` Acima da meta: ${estourando.join(', ')}.` : ' Todos os grupos dentro da meta.'} Toque para ver.`
      : `Gasto no mês: ${brl(total)}. Cadastre a renda regular para ver metas e projeção. Toque para ver.`
    const n = await enviar(pendentes, { titulo: renda > 0 ? `${sinal} Semana ${ddmm(referencia)}: projeção de ${Math.round((totalProj / renda) * 100)}% da renda${estourando.length ? ` · ${estourando.length} grupo${estourando.length > 1 ? 's' : ''} acima` : ''}` : `Relatório da semana ${ddmm(referencia)}: gasto ${brl(total)}`, corpo: corpoMsg, url: '/?aba=orcamento', tag: 'relatorio' }, 'relatorio', referencia)
    return json({ enviados: n, pendentes: pendentes.length })
  }

  return json({ erro: 'acao_desconhecida' }, 400)
})
