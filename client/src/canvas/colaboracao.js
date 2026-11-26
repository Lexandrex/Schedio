/**
 * Regras puras da edição em tempo real (RF-18): como uma mudança vira uma
 * operação pequena, como a operação se aplica ao documento e como as
 * alterações locais ainda não confirmadas sobrevivem às que chegam de outras
 * pessoas.
 *
 * Uma operação descreve só o que mudou:
 *
 *   { upsert: [elemento...], remover: [id...], ordem: [id...],
 *     ligacoes: { upsert: [...], remover: [...] }, startScreen: id|null }
 *
 * - `upsert` troca o elemento de mesmo id (ou o acrescenta no fim);
 * - `ordem` só vai quando a ordem de desenho mudou (camadas reordenadas);
 * - `startScreen` só vai quando mudou.
 *
 * A diferença é barata porque **elementos são imutáveis** (toda edição cria um
 * objeto novo — ver CLAUDE.md): mudou quem não é mais o mesmo objeto.
 *
 * `aplicarOperacao` tem uma cópia em `documentoColaborativo.js` (raiz,
 * CommonJS), que o servidor usa. Mudou aqui, mude lá — o teste
 * `colaboracao.test.mjs` compara as duas.
 */

/** Aplica `upsert`/`remover` numa lista de objetos com id. */
export function aplicarNaLista(lista, upsert, remover) {
  let resultado = lista
  if (remover?.length) {
    const fora = new Set(remover)
    resultado = resultado.filter((item) => !fora.has(item.id))
  }
  if (upsert?.length) {
    const novos = new Map(upsert.map((item) => [item.id, item]))
    resultado = resultado.map((item) => {
      if (!novos.has(item.id)) return item
      const novo = novos.get(item.id)
      novos.delete(item.id)
      return novo
    })
    if (novos.size) resultado = [...resultado, ...novos.values()]
  }
  return resultado
}

/** Põe a lista na ordem de `ordem`; quem não está nela vai para o fim, na ordem em que estava. */
export function ordenarPor(lista, ordem) {
  const posicao = new Map(ordem.map((id, indice) => [id, indice]))
  const dentro = lista.filter((item) => posicao.has(item.id))
  const fora = lista.filter((item) => !posicao.has(item.id))
  dentro.sort((a, b) => posicao.get(a.id) - posicao.get(b.id))
  return [...dentro, ...fora]
}

/** Aplica só a parte de elementos da operação. */
export function aplicarElementos(elementos, op) {
  if (!op) return elementos
  const resultado = aplicarNaLista(elementos, op.upsert, op.remover)
  return op.ordem ? ordenarPor(resultado, op.ordem) : resultado
}

/** Aplica só a parte de ligações da operação. */
export function aplicarLigacoes(ligacoes, op) {
  if (!op?.ligacoes) return ligacoes
  return aplicarNaLista(ligacoes, op.ligacoes.upsert, op.ligacoes.remover)
}

/** Aplica a tela inicial da operação, se ela trouxer uma. */
export function aplicarInicio(inicio, op) {
  return op && Object.hasOwn(op, 'startScreen') ? op.startScreen : inicio
}

/** Documento do canvas depois da operação. */
export function aplicarOperacao(doc, op) {
  if (!op) return doc
  return {
    ...doc,
    version: 2,
    elements: aplicarElementos(doc.elements || [], op),
    connections: aplicarLigacoes(doc.connections || [], op),
    startScreen: aplicarInicio(doc.startScreen ?? null, op),
  }
}

/** O que mudou de `antes` para `depois` numa lista de objetos imutáveis com id. */
function diferencaLista(antes, depois) {
  const porId = new Map(antes.map((item) => [item.id, item]))
  const ids = new Set(depois.map((item) => item.id))
  const upsert = depois.filter((item) => porId.get(item.id) !== item)
  const remover = antes.filter((item) => !ids.has(item.id)).map((item) => item.id)

  // A ordem só conta entre quem existe nos dois: acrescentar no fim não é reordenar.
  const comunsAntes = antes.filter((item) => ids.has(item.id))
  const comunsDepois = depois.filter((item) => porId.has(item.id))
  const reordenou = comunsAntes.some((item, indice) => item.id !== comunsDepois[indice].id)
  return { upsert, remover, reordenou }
}

/** Elementos: a operação que leva `antes` a `depois`, ou null. */
export function diferencaElementos(antes, depois) {
  const { upsert, remover, reordenou } = diferencaLista(antes, depois)
  const op = {}
  if (upsert.length) op.upsert = upsert
  if (remover.length) op.remover = remover
  if (reordenou) op.ordem = depois.map((item) => item.id)
  return Object.keys(op).length ? op : null
}

/** Ligações: a operação que leva `antes` a `depois`, ou null. A ordem delas não importa. */
export function diferencaLigacoes(antes, depois) {
  const { upsert, remover } = diferencaLista(antes, depois)
  if (!upsert.length && !remover.length) return null
  const ligacoes = {}
  if (upsert.length) ligacoes.upsert = upsert
  if (remover.length) ligacoes.remover = remover
  return { ligacoes }
}

/** A operação que leva o documento `antes` ao `depois`, ou null se nada mudou. */
export function diferenca(antes, depois) {
  const op = {
    ...diferencaElementos(antes.elements || [], depois.elements || []),
    ...diferencaLigacoes(antes.connections || [], depois.connections || []),
  }
  if ((antes.startScreen ?? null) !== (depois.startScreen ?? null)) op.startScreen = depois.startScreen ?? null
  return Object.keys(op).length ? op : null
}

/**
 * Leva para o novo ponto de partida as alterações locais que ainda não foram
 * confirmadas. `antes` é o que esta pessoa acreditava ser o estado do
 * servidor; `depois`, o novo estado (com o que outra pessoa fez); `local`, o
 * que ela vê agora. O que ela mudou (local × antes) é reaplicado sobre
 * `depois` — por isso o arraste ou a digitação em andamento não "pula" quando
 * chega uma mudança de outra pessoa.
 *
 * Feita por coleção para caber no `setState(atual => ...)` de cada uma: assim
 * uma edição local enfileirada no mesmo instante não se perde.
 */
export function rebaseElementos(antes, depois, local) {
  if (antes === depois) return local
  const pendente = diferencaElementos(antes, local)
  return pendente ? aplicarElementos(depois, pendente) : depois
}

export function rebaseLigacoes(antes, depois, local) {
  if (antes === depois) return local
  const pendente = diferencaLigacoes(antes, local)
  return pendente ? aplicarLigacoes(depois, pendente) : depois
}

export function rebaseInicio(antes, depois, local) {
  return local === antes ? depois : local
}

/** Tira da operação o que mexe nos elementos de `ids` (a parte que o servidor recusou). */
export function semElementos(op, ids) {
  if (!op || !ids?.length) return op
  const fora = new Set(ids)
  const resultado = { ...op }
  if (op.upsert) resultado.upsert = op.upsert.filter((item) => !fora.has(item.id))
  if (op.remover) resultado.remover = op.remover.filter((id) => !fora.has(id))
  return resultado
}

/*
 * Quem está no canvas junto: cor, nome curto e o que cada um segura.
 */

/** Iniciais para o círculo da presença: "Ana Souza" → "AS", "bia" → "B". */
export function iniciais(nome) {
  const partes = String(nome || '?').trim().split(/\s+/).filter(Boolean)
  if (!partes.length) return '?'
  const [primeira, ...resto] = partes
  const ultima = resto.at(-1)
  return (primeira[0] + (ultima ? ultima[0] : '')).toUpperCase()
}

/**
 * Elementos que outra conexão está segurando (movendo, redimensionando ou
 * editando o texto), com quem segura. É o que não se pode pegar.
 */
export function bloqueadosPorOutros(travas, participantes, minhaConexao) {
  const porConexao = new Map((participantes || []).map((pessoa) => [pessoa.conexao, pessoa]))
  const bloqueados = new Map()
  for (const [elementoId, conexao] of Object.entries(travas || {})) {
    if (conexao === minhaConexao) continue
    bloqueados.set(elementoId, porConexao.get(conexao) || { conexao, nome: 'Outra pessoa', cor: '#8f7fd4' })
  }
  return bloqueados
}
