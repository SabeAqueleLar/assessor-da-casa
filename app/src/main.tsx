import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {})
  })
}

// Atualização automática: ao voltar para o app, verifica se há versão nova publicada e recarrega.
const scriptAtual = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/"]')?.getAttribute('src')
async function verificarVersao() {
  try {
    const html = await (await fetch('/', { cache: 'no-store' })).text()
    const novo = html.match(/src="(\/assets\/index-[^"]+\.js)"/)?.[1]
    if (scriptAtual && novo && novo !== scriptAtual) window.location.reload()
  } catch { /* sem conexão: tenta na próxima */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') verificarVersao() })
setInterval(verificarVersao, 10 * 60 * 1000)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
