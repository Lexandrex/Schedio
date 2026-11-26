import '@testing-library/jest-dom/vitest'
import { cleanup, configure } from '@testing-library/react'
import { afterEach, vi } from 'vitest'

// O padrão de 1 s para `findBy`/`waitFor` falha à toa com a máquina ocupada.
configure({ asyncUtilTimeout: 10000 })

/*
 * O canvas abre um WebSocket para a edição em tempo real. O do jsdom tentaria
 * uma conexão de verdade; este nunca conecta, então o canvas fica no modo sem
 * tempo real (salvar por HTTP e consultar a versão), que é o que os testes
 * antigos conferem. `tempo-real.test.jsx` troca por um que o teste controla.
 */
class SocketQueNuncaConecta {
  constructor() {
    this.readyState = 0
  }

  send() {}

  close() {
    this.readyState = 3
  }
}
globalThis.WebSocket = SocketQueNuncaConecta

afterEach(() => {
  cleanup()
  localStorage.clear()
  sessionStorage.clear()
  vi.clearAllMocks()
  vi.restoreAllMocks()
})
