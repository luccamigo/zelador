import { appendFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Transcript no formato asciinema v2: cabeçalho e depois [segundos, tipo, dados] por evento.
 * Por padrão só a saída ("o") é gravada: o que não aparece na tela (senha digitada sem eco) não vai para o disco.
 */
export class CastRecorder {
  readonly path: string
  private readonly startedAt = Date.now()
  private queue: Promise<void>

  constructor(
    dir: string,
    sessionId: string,
    cols: number,
    rows: number,
    title: string,
    private readonly recordInput: boolean,
  ) {
    this.path = join(dir, `${sessionId}.cast`)
    const header = {
      version: 2,
      width: cols,
      height: rows,
      timestamp: Math.floor(this.startedAt / 1000),
      title,
    }
    this.queue = mkdir(dir, { recursive: true, mode: 0o700 }).then(() =>
      writeFile(this.path, JSON.stringify(header) + '\n', { mode: 0o600 }),
    )
  }

  output(data: string) {
    this.append('o', data)
  }

  input(data: string) {
    if (this.recordInput) this.append('i', data)
  }

  resize(cols: number, rows: number) {
    this.append('r', `${cols}x${rows}`)
  }

  private append(kind: 'o' | 'i' | 'r', data: string) {
    const elapsed = (Date.now() - this.startedAt) / 1000
    // Encadeado para os eventos chegarem em ordem mesmo com escrita assíncrona.
    this.queue = this.queue
      .then(() => appendFile(this.path, JSON.stringify([elapsed, kind, data]) + '\n'))
      .catch((err) => console.error('falha ao gravar transcript', err))
  }
}
