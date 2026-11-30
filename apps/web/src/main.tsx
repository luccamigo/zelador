import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { HttpError } from './lib/api'
import { AuthProvider } from './auth/AuthContext'
import { ToastProvider } from './components/Toast'
import { ConfirmationProvider } from './components/Confirmation'
import { HostProvider } from './lib/host'
import { App } from './App'
import './index.css'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Erros 4xx não melhoram tentando de novo.
      retry: (count, err) => !(err instanceof HttpError && err.status >= 400 && err.status < 500) && count < 2,
      staleTime: 2_000,
      refetchOnWindowFocus: true,
    },
    mutations: { retry: false },
  },
})

// Keyboard work is immediate; pointer navigation can use the short visual transitions.
document.addEventListener(
  'pointerdown',
  () => {
    document.documentElement.dataset.input = 'pointer'
  },
  { passive: true },
)
document.addEventListener('keydown', () => {
  document.documentElement.dataset.input = 'keyboard'
})
const root = document.getElementById('root')
if (!root) throw new Error('#root ausente')

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ToastProvider>
          <ConfirmationProvider>
            <HostProvider>
              <AuthProvider>
                <App />
              </AuthProvider>
            </HostProvider>
          </ConfirmationProvider>
        </ToastProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
)
