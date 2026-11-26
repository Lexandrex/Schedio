/*
 * O servidor da edição em tempo real (colaboracao.js) rodando neste processo,
 * com o banco trocado por um falso: cobre o que os testes de API não alcançam
 * sem esperar o relógio — a verificação periódica de acesso, gravação que
 * falha e é refeita, o prazo para entrar.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'

import colaboracao from '../../colaboracao.js'

const PROJETO = '11111111-1111-1111-1111-111111111111'
const DOC = { version: 2, elements: [{ id: 'r1', type: 'rect', x: 0, y: 0, width: 10, height: 10 }], connections: [] }

/** Banco falso: responde pelas consultas que a sala faz, com um estado que o teste muda. */
function bancoFalso() {
  const estado = {
    membros: ['dono', 'colega'],
    links: ['7'],
    projetoExiste: true,
    falharGravacao: 0,
    versao: 3,
    gravados: [],
  }
  async function query(sql, params = []) {
    if (sql.includes('FROM users')) return { rows: params[0] === 'sumido' ? [] : [{ nome: params[0] === 'dono' ? 'Dona' : null, email: `${params[0]}@example.com` }] }
    if (sql.includes('token_hash')) return { rows: params[0] === 'hash:bom' ? [{ id: 7, projeto_id: PROJETO, expira_em: new Date(Date.now() + 60000) }] : [] }
    if (sql.includes('CASE WHEN')) {
      if (params[1] === 'explode') throw new Error('banco fora do ar')
      return { rows: estado.membros.includes(params[1]) ? [{ papel: params[1] === 'dono' ? 'dono' : 'colaborador' }] : [] }
    }
    if (sql.startsWith('SELECT conteudo')) return { rows: estado.projetoExiste ? [{ conteudo: DOC, versao: estado.versao }] : [] }
    if (sql.startsWith('UPDATE projetos')) {
      if (estado.falharGravacao > 0) {
        estado.falharGravacao -= 1
        throw new Error('conexão perdida')
      }
      if (!estado.projetoExiste) return { rows: [] }
      estado.versao += 1
      estado.gravados.push(params[0])
      return { rows: [{ versao: estado.versao }] }
    }
    if (sql.includes('UNION')) return { rows: estado.projetoExiste ? estado.membros.map((id) => ({ id })) : [] }
    if (sql.includes('FROM projeto_links WHERE projeto_id')) return { rows: estado.links.map((id) => ({ id })) }
    throw new Error(`consulta inesperada: ${sql}`)
  }
  return { estado, query }
}

async function montar(opcoes = {}) {
  const banco = bancoFalso()
  const erros = []
  const sala = colaboracao.criarColaboracao({
    query: banco.query,
    lerToken: (token) => (token.startsWith('ok:') ? token.slice(3) : null),
    hashDoToken: (token) => `hash:${token}`,
    podeEditar: () => 'TRUE',
    salvarAposMs: 20,
    salvarNoMaximoMs: 50,
    verificarAcessoMs: 60000,
    log: { error: (...partes) => erros.push(partes.join(' ')) },
    ...opcoes,
  })
  const servidorHttp = http.createServer()
  sala.anexar(servidorHttp)
  await new Promise((pronto) => servidorHttp.listen(0, '127.0.0.1', pronto))
  const endereco = `ws://127.0.0.1:${servidorHttp.address().port}${colaboracao.CAMINHO}`
  const abertas = []

  function abrir() {
    const ws = new WebSocket(endereco)
    const recebidas = []
    const esperando = []
    ws.addEventListener('message', (evento) => {
      const mensagem = JSON.parse(evento.data)
      const indice = esperando.findIndex((espera) => espera.tipo === mensagem.tipo)
      if (indice >= 0) esperando.splice(indice, 1)[0].resolve(mensagem)
      else recebidas.push(mensagem)
    })
    const aberta = new Promise((resolve) => ws.addEventListener('open', resolve))
    const fechou = new Promise((resolve) => ws.addEventListener('close', resolve))
    const cliente = {
      ws,
      fechou,
      async enviar(mensagem) {
        await aberta
        ws.send(typeof mensagem === 'string' ? mensagem : JSON.stringify(mensagem))
      },
      proxima(tipo) {
        const indice = recebidas.findIndex((mensagem) => mensagem.tipo === tipo)
        if (indice >= 0) return Promise.resolve(recebidas.splice(indice, 1)[0])
        return new Promise((resolve) => esperando.push({ tipo, resolve }))
      },
    }
    abertas.push(cliente)
    return cliente
  }

  async function entrar(usuario, extra = { projetoId: PROJETO }) {
    const cliente = abrir()
    await cliente.enviar({ tipo: 'entrar', token: `ok:${usuario}`, ...extra })
    cliente.boasVindas = await cliente.proxima('bem-vindo')
    return cliente
  }

  async function desmontar() {
    for (const cliente of abertas) cliente.ws.close()
    sala.fechar()
    await new Promise((pronto) => servidorHttp.close(pronto))
  }

  return { banco, sala, erros, abrir, entrar, desmontar }
}

const esperar = (ms) => new Promise((pronto) => setTimeout(pronto, ms))

test('a verificação periódica tira quem perdeu o acesso e fecha a sala de projeto excluído', async () => {
  const m = await montar()
  try {
    const dono = await m.entrar('dono')
    const colega = await m.entrar('colega')
    const leitor = await m.entrar('leitor', { convite: 'bom' })
    assert.equal(dono.boasVindas.eu.nome, 'Dona')
    assert.equal(colega.boasVindas.eu.nome, 'colega', 'sem nome, a parte do e-mail antes do @')
    assert.equal(leitor.boasVindas.eu.papel, 'visualizacao')

    m.banco.estado.membros = ['dono']
    m.banco.estado.links = []
    await m.sala.verificarAcessos()
    assert.equal((await colega.proxima('expulso')).motivo, 'Você não tem mais acesso a este projeto.')
    assert.equal((await leitor.proxima('expulso')).motivo, 'Este link expirou ou foi revogado.')

    m.banco.estado.projetoExiste = false
    await m.sala.verificarAcessos()
    assert.equal((await dono.proxima('expulso')).motivo, 'Este projeto foi excluído.')
  } finally {
    await m.desmontar()
  }
})

test('gravação que falha volta a ficar pendente e é refeita', async () => {
  const m = await montar()
  try {
    const dono = await m.entrar('dono')
    m.banco.estado.falharGravacao = 1
    await dono.enviar({ tipo: 'operacao', op: { upsert: [{ ...DOC.elements[0], x: 5 }] } })
    await dono.proxima('confirmada')
    await dono.proxima('pendente')

    const salvo = await dono.proxima('salvo')
    assert.equal(salvo.versao, 4)
    assert.equal(m.banco.estado.gravados.at(-1).elements[0].x, 5)
    assert.ok(m.erros.some((erro) => erro.includes('conexão perdida')), 'a falha vai para o log')
    assert.equal(m.sala.temPendencias(PROJETO), false)
  } finally {
    await m.desmontar()
  }
})

test('projeto que sumiu do banco na hora de gravar fecha a sala', async () => {
  const m = await montar()
  try {
    const dono = await m.entrar('dono')
    m.banco.estado.projetoExiste = false
    await dono.enviar({ tipo: 'operacao', op: { remover: ['r1'] } })
    assert.equal((await dono.proxima('expulso')).motivo, 'Este projeto foi excluído.')
  } finally {
    await m.desmontar()
  }
})

test('salvar sem nada pendente responde a quem pediu; gravarTudo grava as salas abertas', async () => {
  const m = await montar({ salvarAposMs: 60000, salvarNoMaximoMs: 60000 })
  try {
    const dono = await m.entrar('dono')
    await dono.enviar({ tipo: 'salvar' })
    assert.equal((await dono.proxima('salvo')).versao, 3, 'nada mudou: a versão é a mesma')

    await dono.enviar({ tipo: 'operacao', op: { upsert: [{ ...DOC.elements[0], y: 9 }] } })
    await dono.proxima('confirmada')
    assert.equal(m.sala.temPendencias(PROJETO), true)
    await m.sala.gravarTudo()
    assert.equal(m.banco.estado.gravados.at(-1).elements[0].y, 9)
  } finally {
    await m.desmontar()
  }
})

test('quem não manda `entrar` a tempo é desconectado; mensagens soltas são ignoradas', async () => {
  const m = await montar({ entrarEmMs: 50 })
  try {
    const calado = m.abrir()
    await calado.enviar('isto não é json')
    await calado.enviar({ tipo: 'cursor', x: 1, y: 1 }) // antes de entrar: ignorada
    const evento = await calado.fechou
    assert.equal(evento.code, 4001)

    const dono = await m.entrar('dono')
    await dono.enviar({ tipo: 'desconhecida' })
    assert.equal((await dono.proxima('erro')).message, 'Mensagem desconhecida.')
    await dono.enviar('{quebrado')
    await dono.enviar({ tipo: 'selecao', ids: 'r1' }) // forma errada: ignorada
    await dono.enviar({ tipo: 'soltar', ids: 5 })
    await dono.enviar({ tipo: 'salvar' })
    assert.equal((await dono.proxima('salvo')).versao, 3, 'a conexão continua de pé')
  } finally {
    await m.desmontar()
  }
})

test('falha inesperada na entrada responde uma mensagem genérica e vai para o log', async () => {
  const m = await montar()
  try {
    const cliente = m.abrir()
    await cliente.enviar({ tipo: 'entrar', token: 'ok:explode', projetoId: PROJETO })
    assert.equal((await cliente.proxima('recusado')).message, 'Não foi possível entrar na edição em tempo real.')
    assert.ok(m.erros.some((erro) => erro.includes('banco fora do ar')))

    const sumido = m.abrir()
    await sumido.enviar({ tipo: 'entrar', token: 'ok:sumido', projetoId: PROJETO })
    assert.equal((await sumido.proxima('recusado')).message, 'Sessão inválida ou expirada.')
  } finally {
    await m.desmontar()
  }
})

test('o documento gravado por HTTP substitui o da sala; sem sala, nada acontece', async () => {
  const m = await montar()
  try {
    m.sala.substituirDocumento('outro-projeto', DOC, 1)
    m.sala.expulsarUsuario('outro-projeto', 'dono')
    m.sala.encerrarProjeto('outro-projeto')

    const dono = await m.entrar('dono')
    m.sala.substituirDocumento(PROJETO, { elements: 'quebrado' }, 9)
    const chegou = await dono.proxima('documento')
    assert.deepEqual(chegou.documento.elements, [], 'documento sem lista vira lista vazia')
    assert.equal(chegou.versao, 9)
  } finally {
    await m.desmontar()
  }
})

test('a sala vazia grava e sai da memória; quem entra depois recomeça do banco', async () => {
  const m = await montar()
  try {
    const dono = await m.entrar('dono')
    await dono.enviar({ tipo: 'operacao', op: { upsert: [{ ...DOC.elements[0], x: 42 }] } })
    await dono.proxima('confirmada')
    dono.ws.close()
    await dono.fechou
    await esperar(100)
    assert.equal(m.sala.temPendencias(PROJETO), false)
    assert.equal(m.banco.estado.gravados.at(-1).elements[0].x, 42)
  } finally {
    await m.desmontar()
  }
})
