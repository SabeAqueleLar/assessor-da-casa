// Biometria do Assessor da Casa (WebAuthn / digital do celular).
// - Só membros do lar. O desafio é gerado e conferido aqui; a chave privada nunca sai do celular.
// - Ações: registrar_opcoes, registrar, entrar_opcoes, entrar.
import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'
import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse,
} from 'npm:@simplewebauthn/server@13'
import { isoBase64URL } from 'npm:@simplewebauthn/server@13/helpers'

const RP_ID = 'assessor-da-casa.vercel.app'
const ORIGEM = 'https://assessor-da-casa.vercel.app'

const CORS = {
  'Access-Control-Allow-Origin': ORIGEM,
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } })

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  try {
    const url = Deno.env.get('SUPABASE_URL')!
    const db = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const u = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } })
    const { data: membro } = await u.rpc('is_membro')
    const { data: a } = await u.auth.getUser()
    if (!membro || !a.user) return json({ erro: 'sem_acesso' }, 403)
    const uid = a.user.id
    const corpo = await req.json().catch(() => ({}))
    const acao = String(corpo.acao ?? '')

    const { data: creds } = await db.from('biometria_credenciais').select('id,chave_publica,contador,transportes').eq('user_id', uid)
    const lista = creds ?? []

    async function guardarDesafio(desafio: string, tipo: string) {
      await db.from('biometria_desafios').upsert({ user_id: uid, desafio, tipo, expira_em: new Date(Date.now() + 5 * 60e3).toISOString() })
    }
    async function pegarDesafio(tipo: string) {
      const { data } = await db.from('biometria_desafios').select('desafio,tipo,expira_em').eq('user_id', uid).maybeSingle()
      await db.from('biometria_desafios').delete().eq('user_id', uid)   // uso único
      if (!data || data.tipo !== tipo || Date.parse(data.expira_em) < Date.now()) return null
      return data.desafio as string
    }

    if (acao === 'registrar_opcoes') {
      const opcoes = await generateRegistrationOptions({
        rpName: 'Assessor da Casa', rpID: RP_ID,
        userName: a.user.email ?? uid, userID: new TextEncoder().encode(uid),
        attestationType: 'none',
        excludeCredentials: lista.map((c) => ({ id: c.id, transports: c.transportes ?? undefined })),
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
      })
      await guardarDesafio(opcoes.challenge, 'registro')
      return json({ opcoes })
    }

    if (acao === 'registrar') {
      const desafio = await pegarDesafio('registro')
      if (!desafio) return json({ erro: 'desafio_expirado' }, 400)
      const v = await verifyRegistrationResponse({
        response: corpo.resposta, expectedChallenge: desafio, expectedOrigin: ORIGEM, expectedRPID: RP_ID, requireUserVerification: true,
      })
      if (!v.verified || !v.registrationInfo) return json({ erro: 'nao_verificado' }, 400)
      const c = v.registrationInfo.credential
      const { error } = await db.from('biometria_credenciais').insert({
        id: c.id, user_id: uid, chave_publica: isoBase64URL.fromBuffer(c.publicKey), contador: c.counter,
        transportes: c.transports ?? null, aparelho: String(corpo.aparelho ?? '').slice(0, 80) || null,
      })
      if (error) return json({ erro: 'falha_gravar' }, 500)
      return json({ ok: true, id: c.id })
    }

    if (acao === 'entrar_opcoes') {
      if (!lista.length) return json({ erro: 'sem_biometria' }, 404)
      const opcoes = await generateAuthenticationOptions({
        rpID: RP_ID, userVerification: 'required',
        allowCredentials: lista.map((c) => ({ id: c.id, transports: c.transportes ?? undefined })),
      })
      await guardarDesafio(opcoes.challenge, 'entrada')
      return json({ opcoes })
    }

    if (acao === 'entrar') {
      const desafio = await pegarDesafio('entrada')
      if (!desafio) return json({ erro: 'desafio_expirado' }, 400)
      const cred = lista.find((c) => c.id === corpo.resposta?.id)
      if (!cred) return json({ erro: 'credencial_desconhecida' }, 400)
      const v = await verifyAuthenticationResponse({
        response: corpo.resposta, expectedChallenge: desafio, expectedOrigin: ORIGEM, expectedRPID: RP_ID, requireUserVerification: true,
        credential: { id: cred.id, publicKey: isoBase64URL.toBuffer(cred.chave_publica), counter: Number(cred.contador), transports: cred.transportes ?? undefined },
      })
      if (!v.verified) return json({ erro: 'nao_verificado' }, 401)
      await db.from('biometria_credenciais').update({ contador: v.authenticationInfo.newCounter, usado_em: new Date().toISOString() }).eq('id', cred.id)
      return json({ ok: true })
    }

    return json({ erro: 'acao_desconhecida' }, 400)
  } catch (e) {
    console.error('biometria falhou', e)
    return json({ erro: 'falha' }, 500)
  }
})
