import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createShape } from '../src/canvas/elements.js'
import { USUARIO, renderizarApp } from './helpers.jsx'

vi.mock('../src/api.js', async (original) => ({
  ...(await original()),
  apiRequest: vi.fn(),
  authRequest: vi.fn(),
  uploadImage: vi.fn(),
}))

/*
 * Edição em tempo real no canvas (useColaboracao + CanvasPage), com um
 * WebSocket falso que o teste controla: `abrir()` conecta, `receber()` entrega
 * uma mensagem do servidor e `enviadas` guarda o que o canvas mandou. O
 * servidor de verdade é testado em tests/api/colaboracao.test.mjs.
 */
let sockets = []

class SocketFalso {
  constructor(url) {
    this.url = url
    this.readyState = 0
    this.enviadas = []
    sockets.push(this)
  }

  send(texto) {
    this.enviadas.push(JSON.parse(texto))
  }

  close() {
    this.readyState = 3
    this.onclose?.()
  }

  abrir() {
    act(() => {
      this.readyState = 1
      this.onopen?.()
    })
  }

  receber(mensagem) {
    act(() => this.onmessage?.({ data: JSON.stringify(mensagem) }))
  }

  tipos() {
    return this.enviadas.map((mensagem) => mensagem.tipo)
  }
}

const SocketOriginal = globalThis.WebSocket
beforeEach(() => {
  sockets = []
  globalThis.WebSocket = SocketFalso
})
afterEach(() => {
  globalThis.WebSocket = SocketOriginal
})

beforeAll(() => {
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  HTMLCanvasElement.prototype.getContext = () => ({
    font: '',
    measureText: (texto) => ({ width: texto.length * 5, fontBoundingBoxAscent: 10, fontBoundingBoxDescent: 2, hangingBaseline: 8 }),
  })
})

const TELA = { id: 't1', type: 'screen', x: 0, y: 0, width: 300, height: 400, name: 'Início', fill: '#111111' }
const CAIXA = { ...createShape('rect', 20, 20, 100, 60), id: 'r1', name: 'Caixa' }
const CONTEUDO = { version: 2, elements: [TELA, CAIXA], connections: [], startScreen: 't1' }
const EU = { conexao: 'c1', usuarioId: 1, nome: 'Ana', cor: '#e5484d', papel: 'dono' }
const BIA = { conexao: 'c2', usuarioId: 2, nome: 'Bia Lima', cor: '#30a46c', papel: 'colaborador' }

const BEM_VINDO = {
  tipo: 'bem-vindo',
  eu: EU,
  documento: CONTEUDO,
  versao: 3,
  pendente: false,
  participantes: [EU, BIA],
  travas: {},
  selecoes: {},
}

/** Abre o canvas do dono, conecta o socket falso e entra na sala. */
async function abrirCanvas(bemVindo = BEM_VINDO) {
  renderizarApp('/editor/p1', {
    usuario: USUARIO,
    rotas: { 'GET /api/projects/p1': { project: { id: 'p1', titulo: 'Aurora', status: 'privado', conteudo: CONTEUDO, versao: 3, papel: 'dono' } } },
  })
  await screen.findByRole('heading', { name: 'Aurora' })
  await waitFor(() => expect(sockets).toHaveLength(1))
  const socket = sockets[0]
  socket.abrir()
  socket.receber(bemVindo)
  return socket
}

const camadas = () => within(document.querySelector('.layers-panel'))
const caixaNoMapa = () => document.querySelector('.canvas-stage [data-el="r1"]')

describe('edição em tempo real', () => {
  it('entra na sala com o token da sessão (não na URL) e mostra quem está', async () => {
    const socket = await abrirCanvas()

    expect(socket.url).toMatch(/^ws:\/\/.+\/api\/colaboracao$/)
    expect(socket.enviadas[0]).toEqual({ tipo: 'entrar', token: 'token-de-teste', projetoId: 'p1' })

    const presenca = screen.getByRole('list', { name: 'Quem está neste canvas' })
    expect(within(presenca).getByLabelText('Ana (você)')).toHaveTextContent('A')
    expect(within(presenca).getByLabelText('Bia Lima')).toHaveTextContent('BL')
  })

  it('a mudança de outra pessoa aparece na hora, e o cursor dela com o nome', async () => {
    const socket = await abrirCanvas()

    socket.receber({ tipo: 'operacao', de: 'c2', op: { upsert: [{ ...CAIXA, x: 250 }] } })
    expect(caixaNoMapa()).toHaveAttribute('x', '250')

    socket.receber({ tipo: 'cursor', de: 'c2', x: 40, y: 60 })
    const cursor = document.querySelector('[data-cursor="c2"]')
    expect(cursor).toHaveTextContent('Bia Lima')
    expect(cursor.style.transform).toContain('translate(40px, 60px)')

    socket.receber({ tipo: 'cursor', de: 'c2', fora: true })
    expect(document.querySelector('[data-cursor="c2"]')).toBeNull()
  })

  it('a mudança local sai para a sala, e não volta ao modo de salvar por HTTP', async () => {
    const usuario = userEvent.setup()
    const socket = await abrirCanvas()

    await usuario.click(camadas().getByText('Caixa'))
    await waitFor(() => expect(socket.enviadas).toContainEqual({ tipo: 'selecao', ids: ['r1'] }))
    await usuario.keyboard('{ArrowRight}')

    await waitFor(() => expect(socket.tipos()).toContain('operacao'))
    const { op } = socket.enviadas.find((mensagem) => mensagem.tipo === 'operacao')
    expect(op).toEqual({ upsert: [{ ...CAIXA, x: 21 }] })
    expect(screen.getByText('Salvando automaticamente...')).toBeInTheDocument()

    socket.receber({ tipo: 'confirmada', recusados: [] })
    socket.receber({ tipo: 'salvo', versao: 4, pendente: false })
    expect(await screen.findByText(/^Salvo às/)).toBeInTheDocument()
  })

  it('o que outra pessoa segura não se pega: painel travado, Delete avisa e nada sai', async () => {
    const usuario = userEvent.setup()
    const socket = await abrirCanvas()
    socket.receber({ tipo: 'travas', travas: { r1: 'c2' } })

    // O mapa mostra quem está mexendo.
    expect(document.querySelector('[data-marca="r1"][data-segurando]')).toHaveTextContent('Bia Lima está mexendo')

    await usuario.click(camadas().getByText('Caixa'))
    expect(screen.getByText('Bia Lima está mexendo neste objeto. Espere soltar para editar.')).toBeInTheDocument()
    expect(document.querySelector('.prop-bloqueio')).toBeDisabled()

    await usuario.keyboard('{Delete}')
    expect(await screen.findByText('Bia Lima está mexendo neste objeto agora.')).toBeInTheDocument()
    expect(caixaNoMapa()).toBeInTheDocument()

    await usuario.keyboard('{ArrowRight}')
    await new Promise((pronto) => setTimeout(pronto, 80))
    expect(socket.tipos()).not.toContain('operacao')
  })

  it('a seleção de outra pessoa aparece contornada na cor dela', async () => {
    const socket = await abrirCanvas()
    socket.receber({ tipo: 'selecao', de: 'c2', ids: ['t1'] })
    const marca = document.querySelector('[data-marca="t1"]')
    expect(marca).toHaveTextContent('Bia Lima')
    expect(marca.querySelector('rect')).toHaveAttribute('stroke', BIA.cor)

    // Quem sai leva a seleção junto.
    socket.receber({ tipo: 'participantes', participantes: [EU] })
    expect(document.querySelector('[data-marca="t1"]')).toBeNull()
  })

  it('a parte recusada pelo servidor volta ao que ele tem', async () => {
    const usuario = userEvent.setup()
    const socket = await abrirCanvas()

    await usuario.click(camadas().getByText('Caixa'))
    await usuario.keyboard('{ArrowRight}')
    await waitFor(() => expect(socket.tipos()).toContain('operacao'))
    expect(caixaNoMapa()).toHaveAttribute('x', '21')

    socket.receber({ tipo: 'confirmada', recusados: ['r1'] })
    expect(caixaNoMapa()).toHaveAttribute('x', '20')
  })

  it('Salvar pede à sala para gravar já', async () => {
    const usuario = userEvent.setup()
    const socket = await abrirCanvas()

    await usuario.click(screen.getByRole('button', { name: 'Salvar' }))
    expect(socket.tipos()).toContain('salvar')
    socket.receber({ tipo: 'salvo', versao: 3, pendente: false })
    expect(await screen.findByText(/^Salvo às/)).toBeInTheDocument()
  })

  it('o documento inteiro de outra gravação substitui o que está na tela', async () => {
    const socket = await abrirCanvas()
    socket.receber({ tipo: 'documento', versao: 9, documento: { ...CONTEUDO, elements: [TELA] } })
    expect(caixaNoMapa()).toBeNull()
  })

  it('acesso encerrado mostra o motivo; conexão caída mostra "Reconectando"', async () => {
    const socket = await abrirCanvas()
    act(() => socket.close())
    expect(screen.getByText('Reconectando…')).toBeInTheDocument()

    await waitFor(() => expect(sockets).toHaveLength(2), { timeout: 3000 })
    sockets[1].abrir()
    sockets[1].receber(BEM_VINDO)
    expect(screen.queryByText('Reconectando…')).not.toBeInTheDocument()

    sockets[1].receber({ tipo: 'expulso', motivo: 'Você não tem mais acesso a este projeto.' })
    expect(screen.getByText('Você não tem mais acesso a este projeto.')).toBeInTheDocument()
  })
})
