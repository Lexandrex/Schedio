import { useCallback, useEffect, useRef, useState } from 'react'
import { getToken } from '../api.js'
import { aplicarOperacao, diferenca, semElementos } from './colaboracao.js'
import { createStore } from './store.js'

/** De quanto em quanto tempo as mudanças locais saem (um arraste vira ~25 operações por segundo). */
const ENVIO_MS = 40
/** Cursor sai no máximo a cada tanto, para não inundar a sala. */
const CURSOR_MS = 50
/** Espera entre tentativas de reconectar, crescendo até o último valor. */
const RECONEXAO_MS = [1000, 2000, 5000, 10000]
/** Quanto o "Salvar" espera a confirmação do servidor. */
const SALVAR_MS = 10000

function enderecoDaSala() {
  const protocolo = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${protocolo}//${window.location.host}/api/colaboracao`
}

/**
 * Conexão do canvas com a sala de edição em tempo real (ver `colaboracao.js`
 * na raiz, o servidor).
 *
 * Quem usa (o CanvasPage) fornece o documento local e sabe aplicar mudanças
 * nele; o hook cuida do resto:
 *
 * - `base` é o que o servidor confirmou; `emVoo`, as operações enviadas e ainda
 *   não confirmadas. O que a pessoa vê é base + emVoo + o que ela mudou depois.
 * - Mudança de outra pessoa entra na base, e o que esta pessoa mudou é
 *   reaplicado por cima (`rebase`) — por isso o arraste dela não pula.
 * - A ordem que vale é a do servidor: a confirmação de uma operação chega
 *   antes de qualquer outra que o servidor tenha aplicado depois dela.
 *
 * Sem conexão (servidor antigo, rede caiu), `conectado` fica false e o
 * CanvasPage volta ao modo antigo: salvar o documento inteiro e consultar a
 * versão. Ao reconectar, o que mudou localmente é reenviado.
 *
 * @param {object} opcoes
 * @param {boolean} opcoes.ativo         só conecta com o projeto carregado
 * @param {string}  opcoes.projetoId
 * @param {string}  [opcoes.convite]     token do link de visualização (só recebe)
 * @param {Function} opcoes.obterLocal   () => documento que a pessoa vê agora
 * @param {Function} opcoes.aplicarRemoto ({ antes, depois } | { substituir }) => void
 * @param {object}  [opcoes.baseInicial] documento já em mãos ao abrir (visualização)
 * @param {Function} [opcoes.aoEntrar]   () => void, a cada entrada na sala
 * @param {Function} [opcoes.aoSalvo]    (versao) => void, quando o servidor gravou
 * @param {Function} [opcoes.aoEncerrar] (motivo) => void, quando o acesso acabou
 */
export default function useColaboracao({
  ativo,
  projetoId,
  convite = null,
  baseInicial = null,
  obterLocal,
  aplicarRemoto,
  aoEntrar,
  aoSalvo,
  aoEncerrar,
}) {
  const [conectado, setConectado] = useState(false)
  const [eu, setEu] = useState(null)
  const [participantes, setParticipantes] = useState([])
  const [travas, setTravas] = useState({})
  const [selecoes, setSelecoes] = useState({})
  const [pendente, setPendente] = useState(false)
  // Cursores mudam a cada movimento de alguém: store, não estado (ver store.js).
  const [cursores] = useState(() => createStore({}))

  const wsRef = useRef(null)
  const baseRef = useRef(baseInicial)
  const emVooRef = useRef([])
  const conectadoRef = useRef(false)
  const envioRef = useRef(null)
  const cursorRef = useRef({ timer: null, ultimo: undefined })
  const selecaoRef = useRef([])
  const seguradosRef = useRef(new Map())
  const esperandoSalvoRef = useRef([])
  const pedidoRef = useRef(0)

  // Callbacks sempre atuais sem reabrir a conexão a cada render.
  const callbacksRef = useRef({ obterLocal, aplicarRemoto, aoEntrar, aoSalvo, aoEncerrar })
  useEffect(() => {
    callbacksRef.current = { obterLocal, aplicarRemoto, aoEntrar, aoSalvo, aoEncerrar }
  })

  const previsto = useCallback(() => emVooRef.current.reduce((doc, pendente) => aplicarOperacao(doc, pendente), baseRef.current), [])

  // Entre receber uma mudança e o React desenhá-la, o documento local (lido
  // pelos refs do CanvasPage) ainda é o de antes, enquanto a base já mudou:
  // comparar os dois nesse intervalo "desfaria" a mudança recebida. Por isso o
  // envio espera o próximo render (`aposRender`).
  const desatualizadoRef = useRef(false)
  const adiadoRef = useRef(false)

  const mandar = useCallback((mensagem) => {
    const ws = wsRef.current
    if (!conectadoRef.current || !ws || ws.readyState !== 1) return false
    ws.send(JSON.stringify(mensagem))
    return true
  }, [])

  /** Manda o que mudou desde o último envio, se há o que mandar. */
  const enviarMudancas = useCallback(() => {
    clearTimeout(envioRef.current)
    envioRef.current = null
    if (!conectadoRef.current || !baseRef.current) return
    if (desatualizadoRef.current) {
      adiadoRef.current = true
      return
    }
    const op = diferenca(previsto(), callbacksRef.current.obterLocal())
    if (op && mandar({ tipo: 'operacao', op })) emVooRef.current.push(op)
  }, [mandar, previsto])

  /** O documento local mudou: sai no próximo envio. */
  const notificarMudanca = useCallback(() => {
    if (!conectadoRef.current || envioRef.current) return
    envioRef.current = setTimeout(enviarMudancas, ENVIO_MS)
  }, [enviarMudancas])

  /** Documento em que a pessoa está, como o servidor o conhece (carregado ou salvo por HTTP). */
  const definirBase = useCallback((documento) => {
    baseRef.current = documento
    emVooRef.current = []
  }, [])

  /**
   * O CanvasPage chama depois de cada render: o documento local já reflete o
   * que chegou, e o envio que esperava pode sair.
   */
  const aposRender = useCallback(() => {
    desatualizadoRef.current = false
    if (adiadoRef.current) {
      adiadoRef.current = false
      notificarMudanca()
    }
  }, [notificarMudanca])

  /** Há algo desta pessoa que o servidor ainda não tem? */
  const temPendencias = useCallback(() => {
    if (!baseRef.current) return false
    if (emVooRef.current.length > 0) return true
    return !desatualizadoRef.current && diferenca(previsto(), callbacksRef.current.obterLocal()) !== null
  }, [previsto])

  const enviarCursor = useCallback(
    (ponto) => {
      const estado = cursorRef.current
      estado.ultimo = ponto
      if (estado.timer) return
      estado.timer = setTimeout(() => {
        estado.timer = null
        const atual = estado.ultimo
        mandar(atual ? { tipo: 'cursor', x: Math.round(atual.x), y: Math.round(atual.y) } : { tipo: 'cursor', fora: true })
      }, CURSOR_MS)
    },
    [mandar],
  )

  const enviarSelecao = useCallback(
    (ids) => {
      selecaoRef.current = ids
      mandar({ tipo: 'selecao', ids })
    },
    [mandar],
  )

  /**
   * Segura elementos (começo de um arraste, de um redimensionamento, da
   * edição de um texto). Contado por elemento: o mesmo id seguro por dois
   * motivos só se solta quando os dois terminam.
   */
  const segurar = useCallback(
    (ids) => {
      const contagem = seguradosRef.current
      const novos = []
      for (const id of ids) {
        const vezes = contagem.get(id) || 0
        contagem.set(id, vezes + 1)
        if (!vezes) novos.push(id)
      }
      if (novos.length) {
        pedidoRef.current += 1
        mandar({ tipo: 'segurar', ids: novos, pedido: pedidoRef.current })
      }
    },
    [mandar],
  )

  const soltar = useCallback(
    (ids) => {
      const contagem = seguradosRef.current
      const liberados = []
      for (const id of ids) {
        const vezes = contagem.get(id) || 0
        if (vezes <= 1) {
          contagem.delete(id)
          if (vezes) liberados.push(id)
        } else {
          contagem.set(id, vezes - 1)
        }
      }
      // O que foi movido até aqui sai antes de soltar: quem pegar depois pega já no lugar novo.
      if (liberados.length) {
        enviarMudancas()
        mandar({ tipo: 'soltar', ids: liberados })
      }
    },
    [enviarMudancas, mandar],
  )

  /** "Salvar": manda o que falta e espera o servidor gravar. */
  const salvar = useCallback(() => {
    enviarMudancas()
    return new Promise((resolve) => {
      if (!mandar({ tipo: 'salvar' })) {
        resolve(false)
        return
      }
      const espera = { resolve, timer: null }
      espera.timer = setTimeout(() => {
        esperandoSalvoRef.current = esperandoSalvoRef.current.filter((item) => item !== espera)
        resolve(false)
      }, SALVAR_MS)
      esperandoSalvoRef.current.push(espera)
    })
  }, [enviarMudancas, mandar])

  useEffect(() => {
    if (!ativo || !projetoId || typeof WebSocket === 'undefined') return undefined

    let encerrado = false
    let tentativa = 0
    let reconexao = null

    function aplicarNoLocal(mudanca) {
      desatualizadoRef.current = true
      callbacksRef.current.aplicarRemoto(mudanca)
    }
    // As mesmas caixas durante toda a vida desta conexão (a limpeza lê por elas).
    const envio = envioRef
    const cursor = cursorRef

    function aplicarNaBase(op) {
      const antes = previsto()
      baseRef.current = aplicarOperacao(baseRef.current, op)
      aplicarNoLocal({ antes, depois: previsto() })
    }

    function aoMensagem(mensagem) {
      switch (mensagem.tipo) {
        case 'bem-vindo': {
          // O que foi enviado e não confirmado antes de cair conta como
          // pendente: reenviar é inofensivo (trocar e remover são idempotentes).
          const antes = baseRef.current || mensagem.documento
          baseRef.current = mensagem.documento
          emVooRef.current = []
          conectadoRef.current = true
          tentativa = 0
          setEu(mensagem.eu)
          setParticipantes(mensagem.participantes)
          setTravas(mensagem.travas)
          setSelecoes(mensagem.selecoes || {})
          setPendente(Boolean(mensagem.pendente))
          cursores.set({})
          setConectado(true)
          aplicarNoLocal({ antes, depois: mensagem.documento, versao: mensagem.versao })
          callbacksRef.current.aoEntrar?.()
          // Pendências locais (saem depois do render), seleção e o que
          // estava seguro antes de cair.
          adiadoRef.current = true
          if (selecaoRef.current.length) mandar({ tipo: 'selecao', ids: selecaoRef.current })
          if (seguradosRef.current.size) {
            pedidoRef.current += 1
            mandar({ tipo: 'segurar', ids: [...seguradosRef.current.keys()], pedido: pedidoRef.current })
          }
          return
        }
        case 'confirmada': {
          const op = emVooRef.current.shift()
          if (!op) return
          if (!mensagem.recusados?.length && !mensagem.recusada) {
            baseRef.current = aplicarOperacao(baseRef.current, op)
            return
          }
          // Parte recusada (elemento seguro por outra pessoa): some daqui também.
          const antes = [op, ...emVooRef.current].reduce((doc, pendente) => aplicarOperacao(doc, pendente), baseRef.current)
          if (!mensagem.recusada) baseRef.current = aplicarOperacao(baseRef.current, semElementos(op, mensagem.recusados))
          aplicarNoLocal({ antes, depois: previsto() })
          return
        }
        case 'operacao':
          aplicarNaBase(mensagem.op)
          return
        case 'documento':
          baseRef.current = mensagem.documento
          emVooRef.current = []
          aplicarNoLocal({ substituir: mensagem.documento, versao: mensagem.versao })
          return
        case 'participantes': {
          setParticipantes(mensagem.participantes)
          // Quem saiu leva o cursor e a seleção junto.
          const presentes = new Set(mensagem.participantes.map((pessoa) => pessoa.conexao))
          const atuais = cursores.get()
          if (Object.keys(atuais).some((conexao) => !presentes.has(conexao))) {
            cursores.set(Object.fromEntries(Object.entries(atuais).filter(([conexao]) => presentes.has(conexao))))
          }
          setSelecoes((atual) => Object.fromEntries(Object.entries(atual).filter(([conexao]) => presentes.has(conexao))))
          return
        }
        case 'travas':
          setTravas(mensagem.travas)
          return
        case 'selecao':
          setSelecoes((atual) => ({ ...atual, [mensagem.de]: mensagem.ids }))
          return
        case 'cursor': {
          const atuais = { ...cursores.get() }
          if (mensagem.fora) delete atuais[mensagem.de]
          else atuais[mensagem.de] = { x: mensagem.x, y: mensagem.y }
          cursores.set(atuais)
          return
        }
        case 'pendente':
          setPendente(true)
          return
        case 'salvo':
          setPendente(Boolean(mensagem.pendente))
          callbacksRef.current.aoSalvo?.(mensagem.versao)
          for (const espera of esperandoSalvoRef.current) {
            clearTimeout(espera.timer)
            espera.resolve(true)
          }
          esperandoSalvoRef.current = []
          return
        case 'expulso':
        case 'recusado':
          encerrado = true
          callbacksRef.current.aoEncerrar?.(mensagem.motivo || mensagem.message)
          return
        default:
      }
    }

    function conectar() {
      let ws
      try {
        ws = new WebSocket(enderecoDaSala())
      } catch {
        agendarReconexao()
        return
      }
      wsRef.current = ws
      ws.onopen = () => {
        const entrada = convite ? { tipo: 'entrar', token: getToken(), convite } : { tipo: 'entrar', token: getToken(), projetoId }
        ws.send(JSON.stringify(entrada))
      }
      ws.onmessage = (evento) => {
        let mensagem
        try {
          mensagem = JSON.parse(evento.data)
        } catch {
          return
        }
        aoMensagem(mensagem)
      }
      ws.onclose = () => {
        if (wsRef.current !== ws) return
        wsRef.current = null
        conectadoRef.current = false
        setConectado(false)
        setParticipantes([])
        setTravas({})
        setSelecoes({})
        cursores.set({})
        for (const espera of esperandoSalvoRef.current) {
          clearTimeout(espera.timer)
          espera.resolve(false)
        }
        esperandoSalvoRef.current = []
        if (!encerrado) agendarReconexao()
      }
    }

    function agendarReconexao() {
      if (encerrado) return
      const espera = RECONEXAO_MS[Math.min(tentativa, RECONEXAO_MS.length - 1)]
      tentativa += 1
      reconexao = setTimeout(conectar, espera)
    }

    conectar()

    return () => {
      encerrado = true
      clearTimeout(reconexao)
      clearTimeout(envio.current)
      envio.current = null
      clearTimeout(cursor.current.timer)
      cursor.current.timer = null
      const ws = wsRef.current
      wsRef.current = null
      conectadoRef.current = false
      setConectado(false)
      if (ws) {
        ws.onclose = null
        ws.close()
      }
    }
  }, [ativo, projetoId, convite, cursores, enviarMudancas, mandar, previsto])

  return {
    conectado,
    conectadoRef,
    eu,
    participantes,
    travas,
    selecoes,
    pendente,
    cursores,
    definirBase,
    notificarMudanca,
    aposRender,
    temPendencias,
    enviarCursor,
    enviarSelecao,
    segurar,
    soltar,
    salvar,
  }
}
