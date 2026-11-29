import { useEffect, useRef, useState } from 'react'
import type { Aviso } from '../lib/aviso'

export default function Toast({ topo = false }: { topo?: boolean }) {
  const [aviso, setAviso] = useState<Aviso | null>(null)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => {
    const ouvir = (e: Event) => {
      setAviso((e as CustomEvent<Aviso>).detail)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setAviso(null), 4000)
    }
    window.addEventListener('assessor-aviso', ouvir)
    return () => { window.removeEventListener('assessor-aviso', ouvir); window.clearTimeout(timer.current) }
  }, [])

  if (!aviso) return null
  return (
    <div className={`toast${topo ? ' topo' : ''}`} role="status" aria-live="polite">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
      <span>{aviso.texto}</span>
      {aviso.desfazer && (
        <button type="button" onClick={async () => { const d = aviso.desfazer!; setAviso(null); await d() }}>Desfazer</button>
      )}
    </div>
  )
}
