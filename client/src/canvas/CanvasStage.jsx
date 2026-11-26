import { useEffect, useRef, useState } from 'react'
import {
  TOOLS,
  boxOf,
  clipsContent,
  createScreen,
  createShape,
  createText,
  elementsInRect,
  isLocked,
  isScreen,
  movableItems,
  movePatches,
  normalizeRect,
  screenContaining,
  visibleElements,
} from './elements.js'
import { connectionAnchors } from './connections.js'
import { onFontsLoaded } from './textMetrics.js'
import { clampZoom } from './view.js'
import CanvasElement from './CanvasElement.jsx'
import TextEditor from './TextEditor.jsx'

const MIN_SIZE = 4
/** Quanto o ponteiro anda (px de tela) para Shift sobre uma tela virar retângulo. */
const MARQUEE_LIMIAR = 4
const HANDLES = ['nw', 'ne', 'se', 'sw']
const SEM_BLOQUEIO = new Map()
/** Tamanho de quem nasce de um clique simples, sem arrastar: tela de celular e forma média. */
const DEFAULT_SIZE = {
  [TOOLS.screen]: { width: 360, height: 640 },
  [TOOLS.rect]: { width: 160, height: 100 },
  [TOOLS.ellipse]: { width: 160, height: 100 },
}

export default function CanvasStage({
  elements,
  connections,
  // Seleção (RF-21): vários ids. Alças de redimensionar só com um selecionado.
  selectedIds = [],
  selectedConnectionId,
  startScreenId,
  tool,
  view,
  pendingFrom,
  onViewChange,
  onSelect,
  onSelectMany,
  onSelectConnection,
  onCreate,
  onUpdate,
  onUpdateMany,
  onConnectPick,
  onPointerCoords,
  onDropIcon,
  onTextSelection,
  // Visualização por link (RN-19): só pan, zoom e pinça. Nada se seleciona,
  // move, cria ou entra em edição.
  readOnly = false,
  // Edição em tempo real: elementos que outra pessoa está segurando (id →
  // quem), que aqui não se movem, redimensionam nem entram em edição.
  bloqueados = SEM_BLOQUEIO,
  onSegurar,
  onSoltar,
  onBloqueado,
  onPointerExit,
  // Desenhado por cima de tudo, dentro do pan/zoom: cursores e seleções dos outros.
  children,
}) {
  const svgRef = useRef(null)
  const dragRef = useRef(null)
  // Último elemento clicado. O `dblclick` não serve para descobrir isso: a
  // captura de ponteiro do arraste redireciona esse evento para o <svg>.
  const lastHitRef = useRef(null)
  // Dedos encostados no mapa (toque). Dois juntos viram pinça: zoom ancorado
  // no ponto entre eles, que também arrasta o mapa se os dedos andarem juntos.
  const toquesRef = useRef(new Map())
  const [draft, setDraft] = useState(null)
  // Retângulo de seleção (Shift + arrastar no vazio), em coordenadas do mapa.
  const [marquee, setMarquee] = useState(null)
  const [cursorPoint, setCursorPoint] = useState(null)
  const [editingId, setEditingId] = useState(null)
  // O mouse está sobre algo que outra pessoa segura: o cursor vira "proibido".
  const [sobreBloqueado, setSobreBloqueado] = useState(false)
  // O arraste em andamento lê a versão atual a cada movimento.
  const bloqueadosRef = useRef(bloqueados)
  useEffect(() => {
    bloqueadosRef.current = bloqueados
  })

  // Texto medido antes da web font carregar usou a fonte de reserva: quando
  // ela chega, redesenha para medir de novo.
  const [, setFontes] = useState(0)
  useEffect(() => onFontsLoaded(() => setFontes((versao) => versao + 1)), [])

  const selected =
    selectedIds.length === 1 ? elements.find((element) => element.id === selectedIds[0]) || null : null
  const editing = elements.find((element) => element.id === editingId && element.type === TOOLS.text) || null

  // Texto em edição fica seguro: outra pessoa não o arrasta nem o edita junto.
  useEffect(() => {
    if (!editingId) return undefined
    onSegurar?.([editingId])
    return () => onSoltar?.([editingId])
  }, [editingId, onSegurar, onSoltar])

  /** Alguém de `ids` está na mão de outra pessoa? Devolve quem, ou null. */
  function quemSegura(ids) {
    for (const id of ids) {
      const pessoa = bloqueadosRef.current.get(id)
      if (pessoa) return pessoa
    }
    return null
  }

  /** Começa um arraste que segura `ids`; recusa se outra pessoa já segura algum. */
  function pegar(ids) {
    const pessoa = quemSegura(ids)
    if (pessoa) {
      onBloqueado?.(pessoa)
      return false
    }
    onSegurar?.(ids)
    return true
  }

  /** Encerra o arraste em andamento, soltando o que ele segurava. */
  function largar(drag) {
    if (drag?.segurados) onSoltar?.(drag.segurados)
  }

  // Escape na janela, não só no campo: se o foco escapar (troca de janela, por
  // exemplo), a tecla precisa encerrar a edição mesmo assim.
  useEffect(() => {
    if (!editingId) return undefined
    function aoTeclar(event) {
      if (event.key === 'Escape') setEditingId(null)
    }
    window.addEventListener('keydown', aoTeclar)
    return () => window.removeEventListener('keydown', aoTeclar)
  }, [editingId])

  /** Converte coordenadas de tela para coordenadas do canvas. */
  function toCanvasPoint(event) {
    const rect = svgRef.current.getBoundingClientRect()
    return {
      x: (event.clientX - rect.left - view.x) / view.zoom,
      y: (event.clientY - rect.top - view.y) / view.zoom,
    }
  }

  /** Ponto entre os dois dedos, relativo ao mapa, e a distância entre eles. */
  function medirPinca() {
    const [a, b] = [...toquesRef.current.values()]
    if (!b) return null
    const rect = svgRef.current.getBoundingClientRect()
    return {
      meio: { x: (a.x + b.x) / 2 - rect.left, y: (a.y + b.y) / 2 - rect.top },
      distancia: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
    }
  }

  function iniciarPinca() {
    // O primeiro dedo já tinha começado um gesto: desfaz o que ele mexeu, já
    // que a intenção era o zoom.
    const drag = dragRef.current
    if (drag?.mode === 'move' && drag.itens.length) {
      onUpdateMany(movePatches(drag.itens, 0, 0))
    }
    if (drag?.mode === 'resize') {
      const { id, x, y, width, height } = drag.origin
      onUpdate(id, { x, y, width, height })
    }
    largar(drag)
    setDraft(null)
    setMarquee(null)
    dragRef.current = { mode: 'pinch', ...medirPinca(), origin: { ...view } }
  }

  function moverPinca(drag) {
    const agora = medirPinca()
    if (!agora) return
    const zoom = clampZoom(drag.origin.zoom * (agora.distancia / drag.distancia))
    const ratio = zoom / drag.origin.zoom
    // O ponto do mapa que estava entre os dedos no começo continua entre eles.
    onViewChange({
      zoom,
      x: agora.meio.x - (drag.meio.x - drag.origin.x) * ratio,
      y: agora.meio.y - (drag.meio.y - drag.origin.y) * ratio,
    })
  }

  function handlePointerDown(event) {
    if (event.button !== 0) return

    try {
      svgRef.current.setPointerCapture(event.pointerId)
    } catch {
      // Alguns navegadores recusam a captura; o arrasto segue funcionando sem ela.
    }

    if (event.pointerType === 'touch') {
      toquesRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (toquesRef.current.size === 2) {
        iniciarPinca()
        return
      }
      if (toquesRef.current.size > 2) return
    }

    // Clicar no mapa encerra a edição. Não dependemos só do `blur`: se o foco
    // sair por outro caminho (troca de janela), o editor ficaria aberto.
    if (editingId) setEditingId(null)

    if (readOnly) {
      lastHitRef.current = null
      dragRef.current = { mode: 'pan', start: { x: event.clientX, y: event.clientY }, origin: { ...view } }
      return
    }

    const point = toCanvasPoint(event)
    const targetId = event.target.getAttribute?.('data-el')
    const connectionId = event.target.getAttribute?.('data-cx')
    const handle = event.target.getAttribute?.('data-handle')

    lastHitRef.current = targetId || null

    // Ferramenta de ligação: primeiro clique escolhe a origem, segundo o destino.
    if (tool === TOOLS.connect) {
      onConnectPick(targetId || null)
      return
    }

    if (handle && selected) {
      if (!pegar([selected.id])) return
      const origin = { ...selected, ...boxOf(selected) }
      dragRef.current = { mode: 'resize', handle, origin, start: point, segurados: [selected.id] }
      return
    }

    if (DEFAULT_SIZE[tool]) {
      const rect = normalizeRect(point.x, point.y, point.x, point.y)
      dragRef.current = { mode: 'create', start: point, type: tool, rect }
      setDraft({ ...rect, type: tool })
      return
    }

    if (tool === TOOLS.text) {
      // O `mousedown` de compatibilidade disparado logo depois do `pointerdown`
      // move o foco para o <svg>. Como o editor já abriu e foi focado aqui, esse
      // foco roubado virava `blur` e fechava a edição no mesmo clique — o texto
      // nascia fora de edição. Cancelar o padrão do `pointerdown` suprime o
      // evento de compatibilidade e o foco fica onde deve.
      event.preventDefault()

      // Texto novo já entra em edição, com o texto padrão selecionado.
      const novo = createText(Math.round(point.x), Math.round(point.y))
      onCreate(novo)
      setEditingId(novo.id)
      return
    }

    if (connectionId) {
      onSelectConnection(connectionId)
      return
    }

    if (targetId) {
      if (event.shiftKey) {
        // Sobre uma tela, Shift pode ser as duas coisas: clique (põe ou tira
        // a tela da seleção) ou o começo de um retângulo para pegar o que está
        // dentro dela — o caso mais comum. Decide no `pointerup`, pelo quanto
        // o ponteiro andou.
        const alvo = elements.find((item) => item.id === targetId)
        if (isScreen(alvo) && tool === TOOLS.select) {
          dragRef.current = {
            mode: 'marquee',
            start: point,
            rect: normalizeRect(point.x, point.y, point.x, point.y),
            cliqueEm: targetId,
            origemTela: { x: event.clientX, y: event.clientY },
          }
          return
        }
        // Shift + clique põe ou tira da seleção, sem arrastar.
        onSelect(targetId, true)
        return
      }

      // Agarrar um dos vários selecionados arrasta o grupo; agarrar outro
      // seleciona só ele.
      const grupo = selectedIds.length > 1 && selectedIds.includes(targetId) ? selectedIds : [targetId]
      if (grupo.length === 1) onSelect(targetId)

      // Tela leva junto o que está dentro dela — menos o que está travado,
      // que é justamente o que o usuário pediu para ficar parado.
      const itens = movableItems(elements, grupo)
      // Objeto na mão de outra pessoa (ou tela com algo dela dentro) fica
      // selecionado, mas não sai do lugar.
      const segurados = itens.map((item) => item.id)
      if (!pegar(segurados)) return
      dragRef.current = { mode: 'move', start: point, itens, segurados }
      return
    }

    // Shift + arrastar no vazio: retângulo de seleção. Sem Shift continua
    // sendo pan, para não mudar o gesto de sempre (nem o do toque).
    if (event.shiftKey && tool === TOOLS.select) {
      const rect = normalizeRect(point.x, point.y, point.x, point.y)
      dragRef.current = { mode: 'marquee', start: point, rect }
      setMarquee(rect)
      return
    }

    onSelect(null)
    dragRef.current = { mode: 'pan', start: { x: event.clientX, y: event.clientY }, origin: { ...view } }
  }

  function handlePointerMove(event) {
    const drag = dragRef.current
    if (toquesRef.current.has(event.pointerId)) {
      toquesRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    }
    if (drag?.mode === 'pinch') {
      moverPinca(drag)
      return
    }

    const point = toCanvasPoint(event)

    if (tool === TOOLS.connect && pendingFrom) setCursorPoint(point)

    if (!drag) {
      onPointerCoords(point)
      const sobre = event.target.getAttribute?.('data-el')
      const bloqueado = Boolean(sobre && bloqueadosRef.current.has(sobre))
      if (bloqueado !== sobreBloqueado) setSobreBloqueado(bloqueado)
      return
    }

    // Outra pessoa ganhou o elemento (pedidos ao mesmo tempo: o servidor
    // decide): o arraste para aqui, e o servidor desfaz o que já tinha andado.
    if (drag.segurados && quemSegura(drag.segurados)) {
      dragRef.current = null
      largar(drag)
      return
    }

    if (drag.mode === 'pan') {
      onViewChange({
        ...view,
        x: drag.origin.x + (event.clientX - drag.start.x),
        y: drag.origin.y + (event.clientY - drag.start.y),
      })
      return
    }

    onPointerCoords(point)

    if (drag.mode === 'create') {
      drag.rect = normalizeRect(drag.start.x, drag.start.y, point.x, point.y)
      setDraft({ ...drag.rect, type: drag.type })
      return
    }

    if (drag.mode === 'marquee') {
      // Começou sobre uma tela: até andar alguns pixels ainda é um clique.
      if (drag.cliqueEm && !drag.andou) {
        const andou = Math.hypot(event.clientX - drag.origemTela.x, event.clientY - drag.origemTela.y)
        if (andou < MARQUEE_LIMIAR) return
        drag.andou = true
      }
      drag.rect = normalizeRect(drag.start.x, drag.start.y, point.x, point.y)
      setMarquee(drag.rect)
      return
    }

    const deltaX = point.x - drag.start.x
    const deltaY = point.y - drag.start.y

    if (drag.mode === 'move') {
      // Shift trava o movimento no eixo em que a mão foi mais longe — alinhar
      // dois elementos deixa de depender do pulso.
      let moveX = deltaX
      let moveY = deltaY
      if (event.shiftKey) {
        if (Math.abs(deltaX) >= Math.abs(deltaY)) moveY = 0
        else moveX = 0
      }

      if (drag.itens.length) onUpdateMany(movePatches(drag.itens, moveX, moveY))
      return
    }

    if (drag.mode === 'resize') {
      const { handle, origin } = drag
      let { x, y, width, height } = origin

      if (handle.includes('e')) width = origin.width + deltaX
      if (handle.includes('s')) height = origin.height + deltaY
      if (handle.includes('w')) {
        width = origin.width - deltaX
        x = origin.x + deltaX
      }
      if (handle.includes('n')) {
        height = origin.height - deltaY
        y = origin.y + deltaY
      }

      // Shift mantém a proporção original. Manda a dimensão que mais variou,
      // para o arrasto responder na direção em que a mão está indo.
      if (event.shiftKey && origin.width > 0 && origin.height > 0) {
        const proporcao = origin.width / origin.height
        if (Math.abs(width - origin.width) >= Math.abs(height - origin.height) * proporcao) {
          height = width / proporcao
        } else {
          width = height * proporcao
        }
        // A âncora é o canto oposto ao que está sendo arrastado.
        if (handle.includes('w')) x = origin.x + origin.width - width
        if (handle.includes('n')) y = origin.y + origin.height - height
      }

      if (width < MIN_SIZE) {
        width = MIN_SIZE
        x = origin.x
      }
      if (height < MIN_SIZE) {
        height = MIN_SIZE
        y = origin.y
      }

      onUpdate(origin.id, {
        x: Math.round(x),
        y: Math.round(y),
        width: Math.round(width),
        height: Math.round(height),
      })
    }
  }

  function handlePointerUp(event) {
    toquesRef.current.delete(event.pointerId)
    const drag = dragRef.current
    try {
      svgRef.current.releasePointerCapture(event.pointerId)
    } catch {
      // No toque o `pointerleave` chega depois do `pointerup`, quando o dedo
      // já não existe mais: soltar a captura dele lança erro.
    }

    // A pinça só acaba quando o último dedo sai: tirar um deles não deve virar
    // arrasto do mapa nem clique.
    if (drag?.mode === 'pinch') {
      if (!toquesRef.current.size) dragRef.current = null
      return
    }
    dragRef.current = null
    largar(drag)

    // O retângulo troca a seleção pelo que ele pegou (vazio = nada).
    if (drag?.mode === 'marquee') {
      setMarquee(null)
      if (drag.cliqueEm && !drag.andou) onSelect(drag.cliqueEm, true)
      else onSelectMany(elementsInRect(elements, drag.rect))
      return
    }

    if (drag?.mode === 'create') {
      const { rect, type } = drag
      const x = Math.round(rect.x)
      const y = Math.round(rect.y)
      const arrastado = { width: Math.round(rect.width), height: Math.round(rect.height) }
      // Clique simples (ou arraste mínimo) cria no tamanho padrão do tipo.
      const tooSmall = arrastado.width < MIN_SIZE || arrastado.height < MIN_SIZE
      const { width, height } = tooSmall ? DEFAULT_SIZE[type] : arrastado

      onCreate(
        type === TOOLS.screen
          ? createScreen(x, y, width, height)
          : createShape(type, x, y, width, height),
      )
    }

    setDraft(null)
  }

  /** Duplo clique num texto abre a edição direto na caixa. */
  function handleDoubleClick() {
    if (readOnly) return
    const targetId = lastHitRef.current
    if (!targetId) return
    const alvo = elements.find((item) => item.id === targetId)
    if (alvo?.type === TOOLS.text) {
      const pessoa = quemSegura([targetId])
      if (pessoa) {
        onBloqueado?.(pessoa)
        return
      }
      largar(dragRef.current)
      dragRef.current = null
      setEditingId(targetId)
    }
  }

  function handlePointerLeave(event) {
    handlePointerUp(event)
    onPointerExit?.()
  }

  function handleDragOver(event) {
    if (readOnly) return
    if (!event.dataTransfer.types.includes('application/x-schedio-icon')) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }

  function handleDrop(event) {
    const dados = event.dataTransfer.getData('application/x-schedio-icon')
    if (!dados) return
    event.preventDefault()
    try {
      onDropIcon(JSON.parse(dados), toCanvasPoint(event))
    } catch {
      // Arraste de outra origem: ignora em silêncio.
    }
  }

  // Zoom com a roda do mouse, ancorado no ponteiro.
  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return undefined

    function handleWheel(event) {
      event.preventDefault()
      const rect = svg.getBoundingClientRect()
      const pointerX = event.clientX - rect.left
      const pointerY = event.clientY - rect.top
      const factor = event.deltaY < 0 ? 1.1 : 1 / 1.1
      const zoom = clampZoom(view.zoom * factor)
      const ratio = zoom / view.zoom

      onViewChange({
        zoom,
        x: pointerX - (pointerX - view.x) * ratio,
        y: pointerY - (pointerY - view.y) * ratio,
      })
    }

    svg.addEventListener('wheel', handleWheel, { passive: false })
    return () => svg.removeEventListener('wheel', handleWheel)
  }, [view, onViewChange])

  // Camada oculta não desenha — nem ela, nem as ligações que passam por ela.
  const visiveis = visibleElements(elements)
  const byId = new Map(visiveis.map((element) => [element.id, element]))
  // Telas ficam atrás; o resto desenha por cima.
  const screens = visiveis.filter(isScreen)
  const others = visiveis.filter((element) => !isScreen(element))
  // Travado continua visível, mas sem área de clique: o mapa não o seleciona
  // nem o arrasta; ele se edita pela lista de camadas.
  const hitOf = (element) => (isLocked(element) ? null : element.id)

  // Quem está dentro de uma tela é recortado pela borda dela. É o mesmo que a
  // simulação sempre fez (lá o viewBox da tela corta), trazido para o mapa:
  // arrastar algo maior que a tela para dentro dela agora mostra só o pedaço
  // que cabe, em vez de o excedente vazar por cima do resto do mapa.
  const recorteDe = new Map()
  for (const element of others) {
    const dono = screenContaining(visiveis, element)
    if (dono && clipsContent(dono)) recorteDe.set(element.id, dono.id)
  }
  const pendingElement = pendingFrom ? byId.get(pendingFrom) : null
  const pendingBox = pendingElement && boxOf(pendingElement)
  const selectedBox = selected && boxOf(selected)
  const cursor = readOnly ? 'grab' : sobreBloqueado && tool === TOOLS.select ? 'not-allowed' : tool === TOOLS.select ? 'default' : 'crosshair'
  // A grade acompanha o zoom: células de 20 unidades do mapa, blocos de 100.
  const cell = 20 * view.zoom
  const block = 100 * view.zoom

  return (
    <>
    <svg
      ref={svgRef}
      className="canvas-stage"
      style={{ cursor }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerLeave}
      onDoubleClick={handleDoubleClick}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      <defs>
        <pattern id="grid-cell" width={cell} height={cell} patternUnits="userSpaceOnUse" x={view.x} y={view.y}>
          <path d={`M ${cell} 0 L 0 0 0 ${cell}`} fill="none" stroke="#332f38" strokeWidth="1" />
        </pattern>
        <pattern id="grid-block" width={block} height={block} patternUnits="userSpaceOnUse" x={view.x} y={view.y}>
          <rect width={block} height={block} fill="url(#grid-cell)" />
          <path d={`M ${block} 0 L 0 0 0 ${block}`} fill="none" stroke="#413c47" strokeWidth="1" />
        </pattern>
        <marker id="cx-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill="#8f7fd4" />
        </marker>
        <marker id="cx-arrow-active" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill="#c3b5ff" />
        </marker>

        {/*
          Recorte de cada tela. As coordenadas são as do mapa porque o clip é
          resolvido no espaço de quem o usa — os elementos, que estão dentro do
          <g> do pan/zoom —, não na posição do <defs>. O `rx` acompanha o raio
          da tela, então o conteúdo também dobra nos cantos arredondados.
        */}
        {screens.filter(clipsContent).map((screen) => (
          <clipPath key={screen.id} id={`recorte-${screen.id}`}>
            <rect
              x={screen.x}
              y={screen.y}
              width={screen.width}
              height={screen.height}
              rx={screen.radius}
            />
          </clipPath>
        ))}
      </defs>

      <rect width="100%" height="100%" fill="url(#grid-block)" />

      {/* Eixos X e Y na origem do mapa */}
      <line x1="0" y1={view.y} x2="100%" y2={view.y} stroke="#7d6f92" strokeWidth="1.5" />
      <line x1={view.x} y1="0" x2={view.x} y2="100%" stroke="#7d6f92" strokeWidth="1.5" />

      <g transform={`translate(${view.x} ${view.y}) scale(${view.zoom})`}>
        {screens.map((screen) => (
          <g key={screen.id}>
            <CanvasElement element={screen} hitId={hitOf(screen)} />
            <text
              x={screen.x}
              y={screen.y - 8 / view.zoom}
              fill={screen.id === startScreenId ? '#c3b5ff' : '#b9b1c4'}
              fontSize={12 / view.zoom}
              pointerEvents="none"
              style={{ userSelect: 'none' }}
            >
              {screen.id === startScreenId ? `▶ ${screen.name}` : screen.name}
            </text>
          </g>
        ))}

        {others.map((element) => {
          // Em edição, quem desenha o conteúdo é o editor sobreposto.
          if (element.id === editingId) return null
          const recorte = recorteDe.get(element.id)

          return (
            <g key={element.id} clipPath={recorte ? `url(#recorte-${recorte})` : undefined}>
              <CanvasElement element={element} hitId={hitOf(element)} />
            </g>
          )
        })}

        {/* Ligações de protótipo */}
        {connections.map((connection) => {
          const from = byId.get(connection.from)
          const to = byId.get(connection.to)
          if (!from || !to) return null

          const { start, end } = connectionAnchors(boxOf(from), boxOf(to))
          const active = connection.id === selectedConnectionId

          return (
            <g key={connection.id}>
              {/* Traço largo invisível: alvo de clique confortável na linha fina. */}
              <line
                data-cx={connection.id}
                x1={start.x}
                y1={start.y}
                x2={end.x}
                y2={end.y}
                stroke="transparent"
                strokeWidth={12 / view.zoom}
                style={{ cursor: 'pointer' }}
              />
              <line
                x1={start.x}
                y1={start.y}
                x2={end.x}
                y2={end.y}
                stroke={active ? '#c3b5ff' : '#8f7fd4'}
                strokeWidth={(active ? 2.5 : 1.75) / view.zoom}
                markerEnd={`url(#${active ? 'cx-arrow-active' : 'cx-arrow'})`}
                pointerEvents="none"
              />
              <circle
                cx={start.x}
                cy={start.y}
                r={3.5 / view.zoom}
                fill={active ? '#c3b5ff' : '#8f7fd4'}
                pointerEvents="none"
              />
            </g>
          )
        })}

        {/* Ligação em construção seguindo o cursor */}
        {pendingBox && cursorPoint && (
          <g pointerEvents="none">
            <rect {...pendingBox} fill="none" stroke="#c3b5ff" strokeWidth={1.5 / view.zoom} />
            <line
              x1={pendingBox.x + pendingBox.width / 2}
              y1={pendingBox.y + pendingBox.height / 2}
              x2={cursorPoint.x}
              y2={cursorPoint.y}
              stroke="#c3b5ff"
              strokeWidth={1.5 / view.zoom}
              strokeDasharray={`${5 / view.zoom} ${5 / view.zoom}`}
            />
          </g>
        )}

        {draft && draft.width > 0 && draft.height > 0 && (
          <rect
            x={draft.x}
            y={draft.y}
            width={draft.width}
            height={draft.height}
            fill="none"
            stroke="#aaa1b5"
            strokeWidth={1 / view.zoom}
            strokeDasharray={`${4 / view.zoom} ${4 / view.zoom}`}
          />
        )}

        {marquee && (
          <rect
            className="canvas-marquee"
            x={marquee.x}
            y={marquee.y}
            width={marquee.width}
            height={marquee.height}
            fill="rgb(195 181 255 / 10%)"
            stroke="#c3b5ff"
            strokeWidth={1 / view.zoom}
            strokeDasharray={`${4 / view.zoom} ${3 / view.zoom}`}
            pointerEvents="none"
          />
        )}

        {/* Vários selecionados: só o contorno de cada um, sem alças. */}
        {selectedIds.length > 1 &&
          selectedIds.map((id) => {
            const element = byId.get(id)
            if (!element) return null
            return (
              <rect
                key={id}
                data-selecionado={id}
                {...boxOf(element)}
                fill="none"
                stroke={isLocked(element) ? '#e0c58a' : '#c3b5ff'}
                strokeWidth={1.5 / view.zoom}
                strokeDasharray={isLocked(element) ? `${5 / view.zoom} ${4 / view.zoom}` : undefined}
                pointerEvents="none"
              />
            )
          })}

        {selected && (
          <g pointerEvents="none">
            <rect
              {...selectedBox}
              fill="none"
              stroke={isLocked(selected) ? '#e0c58a' : '#aaa1b5'}
              strokeWidth={1.5 / view.zoom}
              strokeDasharray={isLocked(selected) ? `${5 / view.zoom} ${4 / view.zoom}` : undefined}
            />
            {!isLocked(selected) && HANDLES.map((handle) => {
              const size = 8 / view.zoom
              // O canto sai das letras da alça: 'e' é a borda direita, 's' a de baixo.
              const x = handle.includes('e') ? selectedBox.x + selectedBox.width : selectedBox.x
              const y = handle.includes('s') ? selectedBox.y + selectedBox.height : selectedBox.y
              return (
                <rect
                  key={handle}
                  data-handle={handle}
                  x={x - size / 2}
                  y={y - size / 2}
                  width={size}
                  height={size}
                  fill="#19181a"
                  stroke="#aaa1b5"
                  strokeWidth={1 / view.zoom}
                  pointerEvents="all"
                  style={{ cursor: `${handle}-resize` }}
                />
              )
            })}
          </g>
        )}

        {children}
      </g>
    </svg>

    {/*
      Edição no lugar, com formatação por caractere: selecionar parte do texto
      e mudar cor, fonte ou estilo (no painel ou com Ctrl+B/I/U) vale só para
      o trecho selecionado.
    */}
    {editing && (
      <TextEditor
        key={editing.id}
        element={editing}
        view={view}
        onChange={(patch) => onUpdate(editing.id, patch)}
        onSelectionChange={(selecao) => onTextSelection?.(selecao && { id: editing.id, ...selecao })}
        onClose={() => setEditingId(null)}
      />
    )}
    </>
  )
}
