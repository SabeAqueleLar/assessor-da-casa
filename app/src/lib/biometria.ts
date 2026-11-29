import { platformAuthenticatorIsAvailable, startAuthentication, startRegistration } from '@simplewebauthn/browser'
import { supabase } from './supabase'

// Desbloqueio por digital (WebAuthn). O servidor gera e confere o desafio; este celular guarda só
// o id da credencial, para saber que a digital foi ativada aqui.
const chave = (uid: string) => `bio:${uid}`
const ler = (k: string) => { try { return localStorage.getItem(k) } catch { return null } }
const gravar = (k: string, v: string | null) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v) } catch { /* sem armazenamento */ } }

export const bioAtivaAqui = (uid: string) => !!ler(chave(uid))
export const ofertaRecusada = (uid: string) => !!ler(`bio-oferta:${uid}`)
export const recusarOferta = (uid: string) => gravar(`bio-oferta:${uid}`, '1')

export async function bioDisponivel() {
  try { return await platformAuthenticatorIsAvailable() } catch { return false }
}

async function chamar(body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke('biometria', { body })
  if (error) throw error
  if (data?.erro) throw new Error(data.erro)
  return data
}

export async function ativarBio(uid: string) {
  const { opcoes } = await chamar({ acao: 'registrar_opcoes' })
  const resposta = await startRegistration({ optionsJSON: opcoes })
  const r = await chamar({ acao: 'registrar', resposta, aparelho: navigator.userAgent.match(/\(([^)]+)\)/)?.[1] ?? 'celular' })
  gravar(chave(uid), r.id)
}

export async function entrarComBio(uid: string) {
  const { opcoes } = await chamar({ acao: 'entrar_opcoes' }).catch((e) => {
    if (String(e?.message).includes('sem_biometria')) gravar(chave(uid), null)
    throw e
  })
  const resposta = await startAuthentication({ optionsJSON: opcoes })
  await chamar({ acao: 'entrar', resposta })
}

export async function desativarBio(uid: string) {
  const id = ler(chave(uid))
  if (id) await supabase.from('biometria_credenciais').delete().eq('id', id)
  gravar(chave(uid), null)
}
