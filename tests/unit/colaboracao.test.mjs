/*
 * Regras puras da edição em tempo real: a operação que descreve uma mudança,
 * como ela se aplica e como as alterações locais ainda não confirmadas
 * sobrevivem às que chegam de outra pessoa (client/src/canvas/colaboracao.js),
 * mais a cópia do servidor (documentoColaborativo.js).
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  aplicarOperacao,
  bloqueadosPorOutros,
  diferenca,
  iniciais,
  ordenarPor,
  rebaseElementos,
  rebaseInicio,
  rebaseLigacoes,
  semElementos,
} from '../../client/src/canvas/colaboracao.js'
import servidor from '../../documentoColaborativo.js'

const tela = { id: 't1', type: 'screen', x: 0, y: 0, width: 300, height: 600 }
const caixa = { id: 'r1', type: 'rect', x: 10, y: 10, width: 50, height: 50 }
const bola = { id: 'e1', type: 'ellipse', x: 100, y: 100, width: 40, height: 40 }
const ligacao = { id: 'l1', from: 'r1', to: 't1' }
const DOC = { version: 2, elements: [tela, caixa, bola], connections: [ligacao], startScreen: 't1' }

test('sem mudança não há operação', () => {
  assert.equal(diferenca(DOC, { ...DOC }), null)
})

test('a diferença leva só o que mudou, e reaplicá-la reproduz o documento', () => {
  const movida = { ...caixa, x: 99 }
  const nova = { id: 'x1', type: 'rect', x: 0, y: 0, width: 1, height: 1 }
  const depois = {
    ...DOC,
    elements: [tela, movida, nova],
    connections: [{ ...ligacao, trigger: 'hover' }],
    startScreen: null,
  }
  const op = diferenca(DOC, depois)
  assert.deepEqual(op.upsert, [movida, nova], 'pela identidade: o que não é mais o mesmo objeto')
  assert.deepEqual(op.remover, ['e1'])
  assert.equal(op.ordem, undefined, 'acrescentar no fim e remover não é reordenar')
  assert.deepEqual(op.ligacoes.upsert, [{ ...ligacao, trigger: 'hover' }])
  assert.equal(op.startScreen, null)
  assert.deepEqual(aplicarOperacao(DOC, op), depois)
})

test('reordenar as camadas manda a ordem inteira', () => {
  const depois = { ...DOC, elements: [bola, tela, caixa] }
  const op = diferenca(DOC, depois)
  assert.deepEqual(op, { ordem: ['e1', 't1', 'r1'] })
  assert.deepEqual(aplicarOperacao(DOC, op).elements, depois.elements)
})

test('a ordem põe no fim, na ordem em que estavam, quem ela não conhece', () => {
  const lista = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }]
  assert.deepEqual(ordenarPor(lista, ['c', 'a']).map((item) => item.id), ['c', 'a', 'b', 'd'])
})

test('mudança de outra pessoa não desfaz a que esta ainda não mandou', () => {
  // Esta pessoa está arrastando r1; a outra mudou a cor de e1 e excluiu t1.
  const minha = { ...caixa, x: 500 }
  const local = [tela, minha, bola]
  const remota = { ...bola, fill: '#f00' }
  const depois = [caixa, remota]

  const resultado = rebaseElementos(DOC.elements, depois, local)
  assert.deepEqual(resultado, [minha, remota])
  assert.equal(resultado[0], minha, 'o mesmo objeto: o cache de medida continua valendo')
})

test('sem nada pendente, fica exatamente o que chegou', () => {
  const depois = [tela, { ...caixa, x: 1 }, bola]
  assert.equal(rebaseElementos(DOC.elements, depois, DOC.elements), depois)
})

test('ligações e tela inicial também se rebaseiam', () => {
  const minhaLigacao = { id: 'l2', from: 'e1', to: 't1' }
  assert.deepEqual(rebaseLigacoes([ligacao], [], [ligacao, minhaLigacao]), [minhaLigacao])
  assert.equal(rebaseInicio('t1', 't2', 't1'), 't2', 'não mexi: vale a de quem mudou')
  assert.equal(rebaseInicio('t1', 't2', 't3'), 't3', 'mexi: vale a minha até confirmar')
})

test('semElementos tira só o que mexe nos ids recusados', () => {
  const op = { upsert: [caixa, bola], remover: ['t1', 'r1'], startScreen: null }
  assert.deepEqual(semElementos(op, ['r1']), { upsert: [bola], remover: ['t1'], startScreen: null })
  assert.equal(semElementos(op, []), op)
})

test('as duas cópias de aplicarOperacao dão o mesmo resultado', () => {
  const casos = [
    { upsert: [{ ...caixa, x: 1 }, { id: 'n', type: 'text' }] },
    { remover: ['t1', 'nao-existe'] },
    { ordem: ['e1', 'r1'] },
    { ligacoes: { upsert: [{ id: 'l9', from: 'e1', to: 'r1' }], remover: ['l1'] } },
    { startScreen: null },
    { upsert: [bola], remover: ['r1'], ordem: ['e1', 't1'], startScreen: 'e1' },
    {},
  ]
  for (const op of casos) {
    assert.deepEqual(servidor.aplicarOperacao(DOC, op), aplicarOperacao(DOC, op), JSON.stringify(op))
  }
})

test('o servidor confere a forma da operação', () => {
  const validas = [{}, { upsert: [caixa] }, { remover: ['r1'] }, { ordem: [] }, { ligacoes: {} }, { startScreen: null }]
  for (const op of validas) assert.equal(servidor.operacaoValida(op), true, JSON.stringify(op))

  const invalidas = [
    null,
    [],
    'texto',
    { upsert: caixa },
    { upsert: [{ x: 1 }] },
    { upsert: [{ id: '' }] },
    { upsert: [{ id: 'x'.repeat(101) }] },
    { remover: [1] },
    { ordem: 'r1' },
    { ligacoes: [] },
    { ligacoes: { upsert: [{}] } },
    { startScreen: 3 },
    { upsert: Array.from({ length: 5001 }, (_, indice) => ({ id: `i${indice}` })) },
  ]
  for (const op of invalidas) assert.equal(servidor.operacaoValida(op), false, JSON.stringify(op)?.slice(0, 60))
})

test('RN-12 no que o servidor grava: ligação sem ponta e tela inicial excluída saem', () => {
  const doc = { ...DOC, elements: [caixa], startScreen: 't1' }
  assert.deepEqual(servidor.podarLigacoes(doc), { ...doc, connections: [], startScreen: null })
})

test('elementosTocados lista o que a operação troca ou remove', () => {
  assert.deepEqual(servidor.elementosTocados({ upsert: [caixa], remover: ['t1'], ordem: ['e1'] }), ['r1', 't1'])
  assert.equal(servidor.semElementos({ upsert: [caixa] }, []).upsert.length, 1)
})

test('bloqueadosPorOutros: o que outra conexão segura, com quem é; o meu não conta', () => {
  const pessoas = [
    { conexao: 'c1', nome: 'Eu', cor: '#111' },
    { conexao: 'c2', nome: 'Ana', cor: '#222' },
  ]
  const bloqueados = bloqueadosPorOutros({ r1: 'c1', t1: 'c2', e1: 'c9' }, pessoas, 'c1')
  assert.deepEqual([...bloqueados.keys()], ['t1', 'e1'])
  assert.equal(bloqueados.get('t1').nome, 'Ana')
  assert.equal(bloqueados.get('e1').nome, 'Outra pessoa', 'quem já saiu da lista ainda bloqueia')
})

test('iniciais para a presença', () => {
  assert.equal(iniciais('Ana Souza Lima'), 'AL')
  assert.equal(iniciais('bia'), 'B')
  assert.equal(iniciais('  '), '?')
  assert.equal(iniciais(null), '?')
})
