/*
 * Edição em tempo real (colaboracao.js): a sala por projeto no WebSocket
 * `/api/colaboracao`, contra o servidor de teste de verdade.
 *
 * O que o servidor precisa garantir sozinho: só entra quem tem acesso (o
 * mesmo critério das rotas do canvas), quem só visualiza não altera nada, o
 * que alguém segura não se pega nem se altera, e o que a sala recebeu chega ao
 * banco. O cliente usado aqui é o `WebSocket` nativo do Node 22.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { emailDeTeste, iniciarAmbiente } from '../helpers/ambiente.mjs'

const amb = await iniciarAmbiente('colaboracao')
test.after(() => amb.encerrar())

const dono = await amb.criarConta(emailDeTeste('dono'))
const colega = await amb.criarConta(emailDeTeste('colega'))
const leitor = await amb.criarConta(emailDeTeste('leitor'))
const estranho = await amb.criarConta(emailDeTeste('estranho'))

const ENDERECO = `${amb.base.replace('http', 'ws')}/api/colaboracao`

const DOC = {
  version: 2,
  elements: [
    { id: 't1', type: 'screen', x: 0, y: 0, width: 300, height: 600, name: 'Início' },
    { id: 'r1', type: 'rect', x: 20, y: 20, width: 100, height: 50 },
  ],
  connections: [{ id: 'l1', from: 'r1', to: 't1', trigger: 'click' }],
  startScreen: 't1',
}

const conexoes = []
test.afterEach(() => {
  for (const sala of conexoes.splice(0)) sala.fechar()
})

/**
 * Abre uma conexão e devolve um leitor de mensagens: `proxima(tipo)` espera a
 * próxima daquele tipo (as anteriores de outros tipos são guardadas), e
 * `nenhuma(tipo)` confirma que nada daquele tipo chegou num intervalo.
 */
function abrir() {
  const ws = new WebSocket(ENDERECO)
  const recebidas = []
  const esperando = []
  ws.addEventListener('message', (evento) => {
    const mensagem = JSON.parse(evento.data)
    const indice = esperando.findIndex((espera) => espera.tipo === mensagem.tipo)
    if (indice >= 0) esperando.splice(indice, 1)[0].resolve(mensagem)
    else recebidas.push(mensagem)
  })
  const fechou = new Promise((resolve) => ws.addEventListener('close', (evento) => resolve(evento)))
  const aberta = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve)
    ws.addEventListener('error', reject)
  })

  const sala = {
    ws,
    fechou,
    async enviar(mensagem) {
      await aberta
      ws.send(JSON.stringify(mensagem))
    },
    proxima(tipo, ms = 5000) {
      const indice = recebidas.findIndex((mensagem) => mensagem.tipo === tipo)
      if (indice >= 0) return Promise.resolve(recebidas.splice(indice, 1)[0])
      return new Promise((resolve, reject) => {
        const espera = { tipo, resolve }
        esperando.push(espera)
        setTimeout(() => {
          const posicao = esperando.indexOf(espera)
          if (posicao >= 0) {
            esperando.splice(posicao, 1)
            reject(new Error(`nenhuma mensagem "${tipo}" em ${ms} ms`))
          }
        }, ms)
      })
    },
    async nenhuma(tipo, ms = 400) {
      await new Promise((pronto) => setTimeout(pronto, ms))
      assert.equal(recebidas.some((mensagem) => mensagem.tipo === tipo), false, `não devia chegar "${tipo}"`)
    },
    fechar() {
      ws.close()
    },
  }
  conexoes.push(sala)
  return sala
}

/** Conexão já dentro da sala; devolve também a mensagem de boas-vindas. */
async function entrar(token, { projetoId, convite } = {}) {
  const sala = abrir()
  await sala.enviar(convite ? { tipo: 'entrar', token, convite } : { tipo: 'entrar', token, projetoId })
  sala.boasVindas = await sala.proxima('bem-vindo')
  return sala
}

async function criarProjeto() {
  const criado = await amb.api('/api/projects', { method: 'POST', token: dono.token, body: { titulo: 'Em conjunto' } })
  assert.equal(criado.status, 201, JSON.stringify(criado.body))
  const id = criado.body.project.id
  const gravado = await amb.api(`/api/projects/${id}/conteudo`, { method: 'PUT', token: dono.token, body: { conteudo: DOC } })
  assert.equal(gravado.status, 200)
  return id
}

/** Projeto com `colega` já colaborando, pelo caminho de verdade (link + aceite). */
async function projetoCompartilhado() {
  const id = await criarProjeto()
  const link = await amb.api(`/api/projects/${id}/links`, { method: 'POST', token: dono.token, body: { tipo: 'colaboracao', horas: 24 } })
  const aceite = await amb.api(`/api/convites/${link.body.link.token}/aceitar`, { method: 'POST', token: colega.token })
  assert.equal(aceite.status, 200, JSON.stringify(aceite.body))
  return id
}

async function conteudoNoBanco(id) {
  const { rows } = await amb.pool.query('SELECT conteudo, conteudo_versao FROM projetos WHERE id = $1', [id])
  return rows[0]
}

test('sem sessão válida, ou sem acesso ao projeto, ninguém entra', async () => {
  const id = await criarProjeto()

  const semToken = abrir()
  await semToken.enviar({ tipo: 'entrar', token: 'nao-e-um-jwt', projetoId: id })
  assert.equal((await semToken.proxima('recusado')).message, 'Sessão inválida ou expirada.')
  await semToken.fechou

  const intruso = abrir()
  await intruso.enviar({ tipo: 'entrar', token: estranho.token, projetoId: id })
  assert.equal((await intruso.proxima('recusado')).message, 'Projeto não encontrado.')

  const idQuebrado = abrir()
  await idQuebrado.enviar({ tipo: 'entrar', token: dono.token, projetoId: 'nao-e-uuid' })
  assert.equal((await idQuebrado.proxima('recusado')).message, 'Projeto não encontrado.')
})

test('só o caminho da colaboração vira WebSocket', async () => {
  const ws = new WebSocket(`${amb.base.replace('http', 'ws')}/api/outra-coisa`)
  const resultado = await new Promise((resolve) => {
    ws.addEventListener('open', () => resolve('abriu'))
    ws.addEventListener('error', () => resolve('recusou'))
  })
  assert.equal(resultado, 'recusou')
})

test('quem entra recebe o documento e vê quem já está; a mudança de um chega ao outro', async () => {
  const id = await projetoCompartilhado()

  const a = await entrar(dono.token, { projetoId: id })
  assert.deepEqual(a.boasVindas.documento.elements.map((element) => element.id), ['t1', 'r1'])
  assert.equal(a.boasVindas.eu.papel, 'dono')

  const b = await entrar(colega.token, { projetoId: id })
  assert.equal(b.boasVindas.eu.papel, 'colaborador')
  assert.equal(b.boasVindas.participantes.length, 2)
  assert.notEqual(b.boasVindas.eu.cor, a.boasVindas.eu.cor, 'cada um com a sua cor')
  const aviso = await a.proxima('participantes')
  assert.equal(aviso.participantes.length, 2)

  const movido = { ...DOC.elements[1], x: 150 }
  await a.enviar({ tipo: 'operacao', op: { upsert: [movido] } })
  assert.deepEqual((await a.proxima('confirmada')).recusados, [])

  const chegou = await b.proxima('operacao')
  assert.equal(chegou.de, a.boasVindas.eu.conexao)
  assert.deepEqual(chegou.op.upsert, [movido])
  await a.nenhuma('operacao') // quem mandou não recebe de volta

  // Quem entra depois já recebe com a mudança, antes mesmo de ir ao banco.
  const c = await entrar(colega.token, { projetoId: id })
  assert.equal(c.boasVindas.documento.elements[1].x, 150)
})

test('cursor e seleção de um aparecem para os outros, com quem é', async () => {
  const id = await projetoCompartilhado()
  const a = await entrar(dono.token, { projetoId: id })
  const b = await entrar(colega.token, { projetoId: id })

  await a.enviar({ tipo: 'cursor', x: 42, y: 84 })
  assert.deepEqual(await b.proxima('cursor'), { tipo: 'cursor', de: a.boasVindas.eu.conexao, x: 42, y: 84 })

  await a.enviar({ tipo: 'cursor', fora: true })
  assert.equal((await b.proxima('cursor')).fora, true)

  await a.enviar({ tipo: 'selecao', ids: ['r1'] })
  assert.deepEqual((await b.proxima('selecao')).ids, ['r1'])

  // Quem chega depois já vê o que cada um selecionou.
  const c = await entrar(colega.token, { projetoId: id })
  assert.deepEqual(c.boasVindas.selecoes[a.boasVindas.eu.conexao], ['r1'])
})

test('o que alguém segura não se pega nem se altera até ser solto', async () => {
  const id = await projetoCompartilhado()
  const a = await entrar(dono.token, { projetoId: id })
  const b = await entrar(colega.token, { projetoId: id })

  await a.enviar({ tipo: 'segurar', ids: ['r1'], pedido: 1 })
  assert.deepEqual(await a.proxima('segurar'), { tipo: 'segurar', pedido: 1, ok: true })
  assert.deepEqual((await b.proxima('travas')).travas, { r1: a.boasVindas.eu.conexao })

  // Pegar o mesmo objeto: recusado, com quem está segurando.
  await b.enviar({ tipo: 'segurar', ids: ['t1', 'r1'], pedido: 7 })
  const recusa = await b.proxima('segurar')
  assert.equal(recusa.ok, false)
  assert.equal(recusa.ocupadoPor, a.boasVindas.eu.conexao)

  // Alterar (ou excluir) por fora também não passa: a parte recusada volta em `recusados`.
  await b.enviar({
    tipo: 'operacao',
    op: { upsert: [{ ...DOC.elements[1], x: 999 }, { ...DOC.elements[0], name: 'Capa' }], remover: ['r1'] },
  })
  assert.deepEqual((await b.proxima('confirmada')).recusados, ['r1'])
  const repasse = await a.proxima('operacao')
  assert.deepEqual(repasse.op.upsert.map((element) => element.id), ['t1'], 'só a tela, que estava livre, passou')
  assert.deepEqual(repasse.op.remover, [])

  // Quem segura altera normalmente.
  await a.enviar({ tipo: 'operacao', op: { upsert: [{ ...DOC.elements[1], x: 300 }] } })
  assert.deepEqual((await a.proxima('confirmada')).recusados, [])

  await a.enviar({ tipo: 'soltar', ids: ['r1'] })
  assert.deepEqual((await b.proxima('travas')).travas, {})
  await b.enviar({ tipo: 'segurar', ids: ['r1'], pedido: 8 })
  assert.equal((await b.proxima('segurar')).ok, true)
})

test('quem sai solta o que segurava', async () => {
  const id = await projetoCompartilhado()
  const a = await entrar(dono.token, { projetoId: id })
  const b = await entrar(colega.token, { projetoId: id })

  await a.enviar({ tipo: 'segurar', ids: ['r1'], pedido: 1 })
  await a.proxima('segurar')
  await b.proxima('travas')

  a.fechar()
  assert.deepEqual((await b.proxima('travas')).travas, {})
  assert.equal((await b.proxima('participantes')).participantes.length, 1)
})

test('salvar grava no banco, avisa todos, e a sala grava sozinha quando o último sai', async () => {
  const id = await projetoCompartilhado()
  const antes = await conteudoNoBanco(id)
  const a = await entrar(dono.token, { projetoId: id })
  const b = await entrar(colega.token, { projetoId: id })

  await a.enviar({ tipo: 'operacao', op: { upsert: [{ ...DOC.elements[1], fill: '#ff0000' }] } })
  await a.proxima('confirmada')
  await b.proxima('pendente')

  await b.enviar({ tipo: 'salvar' })
  const salvo = await b.proxima('salvo')
  assert.equal(salvo.versao, antes.conteudo_versao + 1)
  assert.equal((await a.proxima('salvo')).versao, salvo.versao, 'todos ficam sabendo')
  assert.equal((await conteudoNoBanco(id)).conteudo.elements[1].fill, '#ff0000')

  await a.enviar({ tipo: 'operacao', op: { remover: ['r1'] } })
  await a.proxima('confirmada')
  a.fechar()
  b.fechar()
  await Promise.all([a.fechou, b.fechou])

  // RN-12 vale no que vai para o banco: a ligação que saía de r1 sai junto.
  for (let tentativa = 0; tentativa < 50; tentativa += 1) {
    const atual = await conteudoNoBanco(id)
    if (atual.conteudo.elements.length === 1) {
      assert.deepEqual(atual.conteudo.connections, [])
      return
    }
    await new Promise((pronto) => setTimeout(pronto, 100))
  }
  assert.fail('a sala não gravou ao ficar vazia')
})

test('operação malformada é recusada sem estragar o documento', async () => {
  const id = await projetoCompartilhado()
  const a = await entrar(dono.token, { projetoId: id })

  for (const op of [null, [], { upsert: [{ sem: 'id' }] }, { remover: [42] }, { ligacoes: [] }, { startScreen: 5 }]) {
    await a.enviar({ tipo: 'operacao', op })
    assert.equal((await a.proxima('erro')).message, 'Alteração inválida.', JSON.stringify(op))
  }
  const depois = await entrar(dono.token, { projetoId: id })
  assert.deepEqual(depois.boasVindas.documento.elements, DOC.elements)
})

test('pelo link de visualização acompanha em tempo real, mas não altera nada; revogado, sai', async () => {
  const id = await criarProjeto()
  const link = await amb.api(`/api/projects/${id}/links`, { method: 'POST', token: dono.token, body: { tipo: 'visualizacao', horas: 1 } })
  const a = await entrar(dono.token, { projetoId: id })
  const v = await entrar(leitor.token, { convite: link.body.link.token })
  assert.equal(v.boasVindas.eu.papel, 'visualizacao')

  await a.enviar({ tipo: 'operacao', op: { upsert: [{ ...DOC.elements[1], x: 77 }] } })
  assert.equal((await v.proxima('operacao')).op.upsert[0].x, 77)

  await v.enviar({ tipo: 'operacao', op: { remover: ['t1'] } })
  assert.equal((await v.proxima('erro')).message, 'Este link é só de visualização.')
  await v.enviar({ tipo: 'segurar', ids: ['t1'], pedido: 1 })
  await a.nenhuma('travas')

  const revogado = await amb.api(`/api/projects/${id}/links/${link.body.link.id}`, { method: 'DELETE', token: dono.token })
  assert.equal(revogado.status, 204)
  assert.equal((await v.proxima('expulso')).motivo, 'Este link expirou ou foi revogado.')
  await v.fechou

  // Link já revogado não abre a sala.
  const outra = abrir()
  await outra.enviar({ tipo: 'entrar', token: leitor.token, convite: link.body.link.token })
  assert.equal((await outra.proxima('recusado')).message, 'Link inválido ou expirado.')
})

test('colaborador removido sai da sala na hora', async () => {
  const id = await projetoCompartilhado()
  const b = await entrar(colega.token, { projetoId: id })

  const removido = await amb.api(`/api/projects/${id}/colaboradores/${colega.id}`, { method: 'DELETE', token: dono.token })
  assert.equal(removido.status, 204)
  assert.equal((await b.proxima('expulso')).motivo, 'Você não tem mais acesso a este projeto.')
})

test('projeto excluído fecha a sala', async () => {
  const id = await criarProjeto()
  const a = await entrar(dono.token, { projetoId: id })
  const excluido = await amb.api(`/api/projects/${id}`, { method: 'DELETE', token: dono.token })
  assert.equal(excluido.status, 204)
  assert.equal((await a.proxima('expulso')).motivo, 'Este projeto foi excluído.')
})

test('gravar pelo HTTP com a sala aberta: 409 com versão, e o "sobrescrever" chega a todos', async () => {
  const id = await projetoCompartilhado()
  const { conteudo_versao: versao } = await conteudoNoBanco(id)
  const a = await entrar(dono.token, { projetoId: id })

  // Mudança na sala ainda não gravada: a versão em mãos já ficou para trás.
  await a.enviar({ tipo: 'operacao', op: { upsert: [{ ...DOC.elements[1], x: 5 }] } })
  await a.proxima('confirmada')
  const comVersao = await amb.api(`/api/projects/${id}/conteudo`, {
    method: 'PUT',
    token: colega.token,
    body: { conteudo: DOC, versao },
  })
  assert.equal(comVersao.status, 409)

  const forcado = await amb.api(`/api/projects/${id}/conteudo`, {
    method: 'PUT',
    token: colega.token,
    body: { conteudo: { ...DOC, elements: [DOC.elements[0]] } },
  })
  assert.equal(forcado.status, 200)
  const documento = await a.proxima('documento')
  assert.deepEqual(documento.documento.elements.map((element) => element.id), ['t1'])
  assert.equal(documento.versao, forcado.body.versao)
})
