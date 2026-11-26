/**
 * O documento do canvas visto pelo servidor da edição em tempo real: como uma
 * operação vinda de um editor é conferida e aplicada.
 *
 * `aplicarOperacao` é cópia da de `client/src/canvas/colaboracao.js` (os
 * pacotes npm são independentes, um CommonJS e outro ESM, como em `tags.js`).
 * Mudou numa, mude na outra — `tests/unit/colaboracao.test.mjs` roda as duas
 * com as mesmas entradas e compara.
 */

/** Limites de uma operação: nada que um editor de verdade mande, tudo o que um abuso mandaria. */
const LIMITES = { itens: 5000, id: 100 };

function aplicarNaLista(lista, upsert, remover) {
  let resultado = lista;
  if (remover?.length) {
    const fora = new Set(remover);
    resultado = resultado.filter((item) => !fora.has(item.id));
  }
  if (upsert?.length) {
    const novos = new Map(upsert.map((item) => [item.id, item]));
    resultado = resultado.map((item) => {
      if (!novos.has(item.id)) return item;
      const novo = novos.get(item.id);
      novos.delete(item.id);
      return novo;
    });
    if (novos.size) resultado = [...resultado, ...novos.values()];
  }
  return resultado;
}

function ordenarPor(lista, ordem) {
  const posicao = new Map(ordem.map((id, indice) => [id, indice]));
  const dentro = lista.filter((item) => posicao.has(item.id));
  const fora = lista.filter((item) => !posicao.has(item.id));
  dentro.sort((a, b) => posicao.get(a.id) - posicao.get(b.id));
  return [...dentro, ...fora];
}

function aplicarOperacao(doc, op) {
  if (!op) return doc;
  let elements = aplicarNaLista(doc.elements || [], op.upsert, op.remover);
  if (op.ordem) elements = ordenarPor(elements, op.ordem);
  const connections = op.ligacoes
    ? aplicarNaLista(doc.connections || [], op.ligacoes.upsert, op.ligacoes.remover)
    : doc.connections || [];
  const startScreen = Object.hasOwn(op, 'startScreen') ? op.startScreen : doc.startScreen ?? null;
  return { ...doc, version: 2, elements, connections, startScreen };
}

/** RN-12: ligação só existe entre elementos que existem. */
function podarLigacoes(doc) {
  const ids = new Set((doc.elements || []).map((element) => element.id));
  const connections = (doc.connections || []).filter((ligacao) => ids.has(ligacao.from) && ids.has(ligacao.to));
  const startScreen = ids.has(doc.startScreen) ? doc.startScreen : null;
  return { ...doc, connections, startScreen };
}

const idValido = (id) => typeof id === 'string' && id.length > 0 && id.length <= LIMITES.id;
const objetoComId = (item) => item && typeof item === 'object' && !Array.isArray(item) && idValido(item.id);

function listaDe(valor, valido) {
  if (valor === undefined) return true;
  return Array.isArray(valor) && valor.length <= LIMITES.itens && valor.every((item) => valido(item));
}

/**
 * A operação tem a forma esperada? Não confere o conteúdo de cada elemento —
 * o `PUT .../conteudo` também não confere —, só o bastante para aplicá-la sem
 * quebrar o documento de todo mundo.
 */
function operacaoValida(op) {
  if (!op || typeof op !== 'object' || Array.isArray(op)) return false;
  if (!listaDe(op.upsert, objetoComId) || !listaDe(op.remover, idValido) || !listaDe(op.ordem, idValido)) {
    return false;
  }
  if (op.ligacoes !== undefined) {
    const { ligacoes } = op;
    if (!ligacoes || typeof ligacoes !== 'object' || Array.isArray(ligacoes)) return false;
    if (!listaDe(ligacoes.upsert, objetoComId) || !listaDe(ligacoes.remover, idValido)) return false;
  }
  if (Object.hasOwn(op, 'startScreen') && op.startScreen !== null && !idValido(op.startScreen)) return false;
  return true;
}

/** Ids de elemento em que a operação mexe (troca ou remove). */
function elementosTocados(op) {
  return [...(op.upsert || []).map((item) => item.id), ...(op.remover || [])];
}

/** A operação sem o que mexe nos elementos de `ids`. */
function semElementos(op, ids) {
  if (!ids.length) return op;
  const fora = new Set(ids);
  const resultado = { ...op };
  if (op.upsert) resultado.upsert = op.upsert.filter((item) => !fora.has(item.id));
  if (op.remover) resultado.remover = op.remover.filter((id) => !fora.has(id));
  return resultado;
}

module.exports = {
  LIMITES,
  aplicarOperacao,
  podarLigacoes,
  operacaoValida,
  elementosTocados,
  semElementos,
};
