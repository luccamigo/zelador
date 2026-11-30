// Envio de corpo bruto (tar.gz do deploy, arquivos do explorador) com progresso.
// `fetch` não informa progresso de upload, então usamos XMLHttpRequest: mesma origem, o cookie de
// sessão vai junto (equivalente a `credentials: 'same-origin'`) e o cabeçalho anti-CSRF é obrigatório.
import { ApiError, CSRF_HEADER } from '@capataz/shared'
import { HttpError } from './api'

export interface UploadProgress {
  loaded: number
  total: number
}

export interface UploadHandle<T> {
  promise: Promise<T>
  abort: () => void
}

export class UploadAbortedError extends Error {
  constructor() {
    super('Envio cancelado.')
    this.name = 'UploadAbortedError'
  }
}

export function uploadRaw<T>(url: string, body: Blob, onProgress?: (p: UploadProgress) => void): UploadHandle<T> {
  const xhr = new XMLHttpRequest()
  const promise = new Promise<T>((resolve, reject) => {
    xhr.open('POST', url)
    xhr.setRequestHeader(CSRF_HEADER, '1')
    xhr.setRequestHeader('content-type', 'application/octet-stream')
    xhr.setRequestHeader('accept', 'application/json')
    xhr.upload.onprogress = (e) => onProgress?.({ loaded: e.loaded, total: e.lengthComputable ? e.total : body.size })
    xhr.onerror = () => reject(new HttpError(0, 'network', 'Sem conexão com o servidor.'))
    xhr.onabort = () => reject(new UploadAbortedError())
    xhr.onload = () => {
      let payload: unknown = null
      try {
        payload = xhr.responseText ? JSON.parse(xhr.responseText) : null
      } catch {
        // corpo não-JSON
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(payload as T)
        return
      }
      const parsed = ApiError.safeParse(payload)
      reject(
        parsed.success
          ? new HttpError(xhr.status, parsed.data.code, parsed.data.error)
          : new HttpError(
              xhr.status,
              xhr.status === 409 ? 'conflict' : 'internal',
              xhr.status === 413
                ? 'Arquivo grande demais.'
                : xhr.status >= 500
                  ? 'O core não respondeu (ele está rodando?).'
                  : `Erro HTTP ${xhr.status}.`,
            ),
      )
    }
    xhr.send(body)
  })
  return { promise, abort: () => xhr.abort() }
}

export function isUploadAborted(err: unknown): boolean {
  return err instanceof UploadAbortedError
}
