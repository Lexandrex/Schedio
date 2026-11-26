/**
 * Edição em tempo real do canvas (RF-18): uma "sala" por projeto, mantida na
 * memória deste processo, por onde passam as mudanças, os cursores, as
 * seleções e as travas de quem está no mesmo canvas.
 *
 * Como funciona:
 *
 * - O editor abre um WebSocket em `/api/colaboracao` e a primeira mensagem é
 *   `entrar`, com o token da sessão (o token não vai na URL, para não parar em
 *   log nenhum). O acesso é o mesmo das rotas HTTP: dono ou colaborador editam;
 *   quem chega por link de visualização só recebe.
 * - **O servidor é a referência.** Ele guarda o documento da sala, aplica cada
 *   operação na ordem em que chegou e a repassa aos outros; para quem mandou,
 *   responde `confirmada` (com o que recusou). Assim todos terminam iguais.
 * - **Travas**: quem começa a mover, redimensionar ou editar um texto pede
 *   `segurar`. Elemento seguro por outra conexão não se pega — o servidor recusa
 *   o pedido e também qualquer operação que mexa nele.
 * - **Gravação**: a sala grava o documento no banco sozinha, pouco depois da
 *   última mudança (e no máximo alguns segundos depois da primeira), quando
 *   alguém pede `salvar` e quando o último sai.
 *
 * Limitação conhecida: as salas moram na memória, então o servidor precisa ser
 * um processo só (é o caso do App Service B1). Com mais de uma instância, cada
 * uma teria a sua sala.
 */
const { WebSocketServer, WebSocket } = require('ws');
const {
  LIMITES,
  aplicarOperacao,
  podarLigacoes,
  operacaoValida,
  elementosTocados,
  semElementos,
} = require('./documentoColaborativo');

const CAMINHO = '/api/colaboracao';
/** Uma cor por pessoa na sala; repete só quando há mais gente que cores. */
const CORES = ['#e5484d', '#30a46c', '#0091ff', '#f76b15', '#d6409f', '#12a594', '#ffb224', '#8e4ec6'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROJETO_NAO_ENCONTRADO = 'Projeto não encontrado.';
const LINK_INVALIDO = 'Link inválido ou expirado.';

class ErroDeEntrada extends Error {}

function documentoDe(conteudo) {
  const doc = conteudo && typeof conteudo === 'object' ? conteudo : {};
  return {
    ...doc,
    version: 2,
    elements: Array.isArray(doc.elements) ? doc.elements : [],
    connections: Array.isArray(doc.connections) ? doc.connections : [],
    startScreen: doc.startScreen ?? null,
  };
}

const numero = (valor) => typeof valor === 'number' && Number.isFinite(valor);
const listaDeIds = (valor) =>
  Array.isArray(valor) && valor.length <= LIMITES.itens && valor.every((id) => typeof id === 'string' && id.length <= LIMITES.id);

/**
 * @param {object} deps
 * @param {Function} deps.query        consulta ao banco (a de `db.js`)
 * @param {Function} deps.lerToken     token da sessão → id do usuário, ou null
 * @param {Function} deps.hashDoToken  segredo do link → hash guardado no banco
 * @param {Function} deps.podeEditar   condição SQL de quem edita o canvas (server.js)
 */
function criarColaboracao({
  query,
  lerToken,
  hashDoToken,
  podeEditar,
  salvarAposMs = 1500,
  salvarNoMaximoMs = 5000,
  verificarAcessoMs = 15000,
  batimentoMs = 30000,
  entrarEmMs = 10000,
  log = console,
}) {
  const salas = new Map();
  const carregando = new Map();
  let proximaConexao = 1;

  function enviar(conexao, mensagem) {
    if (conexao.ws.readyState === WebSocket.OPEN) conexao.ws.send(JSON.stringify(mensagem));
  }

  function espalhar(sala, mensagem, exceto = null) {
    const texto = JSON.stringify(mensagem);
    for (const conexao of sala.conexoes.values()) {
      if (conexao !== exceto && conexao.ws.readyState === WebSocket.OPEN) conexao.ws.send(texto);
    }
  }

  const participante = (c) => ({ conexao: c.id, usuarioId: c.usuarioId, nome: c.nome, cor: c.cor, papel: c.papel });
  const participantes = (sala) => [...sala.conexoes.values()].map(participante);
  const travasDe = (sala) => Object.fromEntries(sala.travas);

  async function abrirSala(projetoId) {
    if (salas.has(projetoId)) return salas.get(projetoId);
    // Duas pessoas entrando juntas não podem criar duas salas para o mesmo projeto.
    if (!carregando.has(projetoId)) {
      const promessa = query('SELECT conteudo, conteudo_versao AS versao FROM projetos WHERE id = $1', [projetoId])
        .then(({ rows }) => {
          if (!rows[0]) return null;
          const sala = {
            id: projetoId,
            documento: documentoDe(rows[0].conteudo),
            versao: rows[0].versao,
            conexoes: new Map(),
            travas: new Map(),
            pendente: false,
            pendenteDesde: 0,
            timer: null,
            gravando: null,
          };
          salas.set(projetoId, sala);
          return sala;
        })
        .finally(() => carregando.delete(projetoId));
      carregando.set(projetoId, promessa);
    }
    return carregando.get(projetoId);
  }

  /** Quem é e o que pode: o mesmo critério das rotas HTTP do canvas. */
  async function autorizar(mensagem) {
    const usuarioId = typeof mensagem.token === 'string' ? lerToken(mensagem.token) : null;
    if (!usuarioId) throw new ErroDeEntrada('Sessão inválida ou expirada.');
    const usuario = (await query('SELECT nome, email FROM users WHERE id = $1', [usuarioId])).rows[0];
    if (!usuario) throw new ErroDeEntrada('Sessão inválida ou expirada.');
    const nome = usuario.nome?.trim() || usuario.email.split('@')[0];

    if (mensagem.convite !== undefined) {
      const { rows } = await query(
        `SELECT id, projeto_id, expira_em FROM projeto_links
         WHERE token_hash = $1 AND tipo = 'visualizacao' AND expira_em > NOW()`,
        [hashDoToken(String(mensagem.convite))],
      );
      if (!rows[0]) throw new ErroDeEntrada(LINK_INVALIDO);
      return {
        usuarioId,
        nome,
        projetoId: rows[0].projeto_id,
        papel: 'visualizacao',
        linkId: rows[0].id,
        expiraEm: new Date(rows[0].expira_em).getTime(),
      };
    }

    if (typeof mensagem.projetoId !== 'string' || !UUID.test(mensagem.projetoId)) {
      throw new ErroDeEntrada(PROJETO_NAO_ENCONTRADO);
    }
    const { rows } = await query(
      `SELECT CASE WHEN p.usuario_id = $2 THEN 'dono' ELSE 'colaborador' END AS papel
       FROM projetos p WHERE p.id = $1 AND ${podeEditar(2)}`,
      [mensagem.projetoId, usuarioId],
    );
    if (!rows[0]) throw new ErroDeEntrada(PROJETO_NAO_ENCONTRADO);
    return { usuarioId, nome, projetoId: mensagem.projetoId, papel: rows[0].papel, linkId: null, expiraEm: null };
  }

  function corLivre(sala) {
    const usadas = new Set([...sala.conexoes.values()].map((c) => c.cor));
    return CORES.find((cor) => !usadas.has(cor)) || CORES[sala.conexoes.size % CORES.length];
  }

  function agendarGravacao(sala) {
    clearTimeout(sala.timer);
    const limite = sala.pendenteDesde + salvarNoMaximoMs - Date.now();
    sala.timer = setTimeout(() => gravar(sala), Math.max(0, Math.min(salvarAposMs, limite)));
    sala.timer.unref?.();
  }

  function marcarPendente(sala) {
    if (!sala.pendente) {
      sala.pendente = true;
      sala.pendenteDesde = Date.now();
      espalhar(sala, { tipo: 'pendente' });
    }
    agendarGravacao(sala);
  }

  /** Grava o documento da sala, se há o que gravar. Uma gravação por vez. */
  async function gravar(sala) {
    clearTimeout(sala.timer);
    sala.timer = null;
    while (sala.gravando) await sala.gravando;
    if (!sala.pendente) return true;

    sala.pendente = false;
    const documento = podarLigacoes(sala.documento);
    sala.gravando = query(
      `UPDATE projetos SET conteudo = $1, conteudo_versao = conteudo_versao + 1
       WHERE id = $2 RETURNING conteudo_versao AS versao`,
      [documento, sala.id],
    )
      .then(({ rows }) => {
        if (!rows[0]) {
          encerrarSala(sala, 'Este projeto foi excluído.');
          return false;
        }
        sala.versao = rows[0].versao;
        espalhar(sala, { tipo: 'salvo', versao: sala.versao, pendente: sala.pendente });
        return true;
      })
      .catch((error) => {
        log.error(`Gravação da sala ${sala.id} falhou:`, error.message);
        if (!sala.pendente) sala.pendenteDesde = Date.now();
        sala.pendente = true;
        agendarGravacao(sala);
        return false;
      })
      .finally(() => {
        sala.gravando = null;
      });
    return sala.gravando;
  }

  /** Solta o que a conexão segura: só os `ids`, ou tudo. Diz se algo mudou. */
  function soltarTravas(sala, conexao, ids = null) {
    const alvo = ids ? new Set(ids) : null;
    let mudou = false;
    for (const [elementoId, dono] of sala.travas) {
      if (dono === conexao.id && (!alvo || alvo.has(elementoId))) {
        sala.travas.delete(elementoId);
        mudou = true;
      }
    }
    return mudou;
  }

  function expulsar(conexao, motivo) {
    enviar(conexao, { tipo: 'expulso', motivo });
    conexao.ws.close(4003, 'acesso encerrado');
  }

  function encerrarSala(sala, motivo) {
    clearTimeout(sala.timer);
    salas.delete(sala.id);
    for (const conexao of sala.conexoes.values()) expulsar(conexao, motivo);
    sala.conexoes.clear();
  }

  function sair(sala, conexao) {
    if (!sala.conexoes.delete(conexao.id)) return;
    const soltou = soltarTravas(sala, conexao);
    espalhar(sala, { tipo: 'participantes', participantes: participantes(sala) });
    if (soltou) espalhar(sala, { tipo: 'travas', travas: travasDe(sala) });
    if (sala.conexoes.size) return;
    // O último saiu: grava o que faltava e libera a memória — a menos que
    // alguém tenha entrado enquanto gravava. `gravar` trata a própria falha
    // (registra e reagenda), então a promessa nunca rejeita: `void` é seguro.
    void gravar(sala).finally(() => {
      if (!sala.conexoes.size && salas.get(sala.id) === sala) {
        clearTimeout(sala.timer);
        salas.delete(sala.id);
      }
    });
  }

  function aoOperar(sala, conexao, mensagem) {
    if (conexao.papel === 'visualizacao') {
      return enviar(conexao, { tipo: 'erro', message: 'Este link é só de visualização.' });
    }
    const { op } = mensagem;
    if (!operacaoValida(op)) return enviar(conexao, { tipo: 'erro', message: 'Alteração inválida.' });

    // Elemento seguro por outra pessoa não muda: a parte que mexe nele é recusada.
    const recusados = [
      ...new Set(
        elementosTocados(op).filter((id) => {
          const dono = sala.travas.get(id);
          return dono !== undefined && dono !== conexao.id;
        }),
      ),
    ];
    const aceita = semElementos(op, recusados);
    const proximo = aplicarOperacao(sala.documento, aceita);
    if (proximo.elements.length > LIMITES.itens) {
      return enviar(conexao, { tipo: 'confirmada', recusados: elementosTocados(op), recusada: true });
    }

    sala.documento = proximo;
    marcarPendente(sala);
    enviar(conexao, { tipo: 'confirmada', recusados });
    espalhar(sala, { tipo: 'operacao', op: aceita, de: conexao.id }, conexao);
  }

  function aoSegurar(sala, conexao, mensagem) {
    if (conexao.papel === 'visualizacao' || !listaDeIds(mensagem.ids)) return;
    const pedido = mensagem.pedido ?? null;
    const ocupado = mensagem.ids.find((id) => {
      const dono = sala.travas.get(id);
      return dono !== undefined && dono !== conexao.id;
    });
    if (ocupado) {
      return enviar(conexao, { tipo: 'segurar', pedido, ok: false, ocupadoPor: sala.travas.get(ocupado) });
    }
    // Tudo ou nada, e somando ao que a conexão já segura (editar um texto e
    // arrastar outra coisa ao mesmo tempo, por exemplo).
    for (const id of mensagem.ids) sala.travas.set(id, conexao.id);
    enviar(conexao, { tipo: 'segurar', pedido, ok: true });
    espalhar(sala, { tipo: 'travas', travas: travasDe(sala) });
  }

  function aoMensagem(sala, conexao, mensagem) {
    switch (mensagem.tipo) {
      case 'cursor': {
        const fora = !numero(mensagem.x) || !numero(mensagem.y);
        const cursor = fora ? { tipo: 'cursor', de: conexao.id, fora: true } : { tipo: 'cursor', de: conexao.id, x: mensagem.x, y: mensagem.y };
        return espalhar(sala, cursor, conexao);
      }
      case 'selecao':
        if (!listaDeIds(mensagem.ids)) return undefined;
        conexao.selecao = mensagem.ids;
        return espalhar(sala, { tipo: 'selecao', de: conexao.id, ids: mensagem.ids }, conexao);
      case 'operacao':
        return aoOperar(sala, conexao, mensagem);
      case 'segurar':
        return aoSegurar(sala, conexao, mensagem);
      case 'soltar':
        if (mensagem.ids !== undefined && !listaDeIds(mensagem.ids)) return undefined;
        if (soltarTravas(sala, conexao, mensagem.ids)) espalhar(sala, { tipo: 'travas', travas: travasDe(sala) });
        return undefined;
      case 'salvar':
        if (conexao.papel === 'visualizacao') return undefined;
        return gravar(sala).then((ok) => {
          // Sem nada pendente o `salvo` não sai pela gravação: responde a quem pediu.
          if (ok) enviar(conexao, { tipo: 'salvo', versao: sala.versao, pendente: sala.pendente });
        });
      default:
        return enviar(conexao, { tipo: 'erro', message: 'Mensagem desconhecida.' });
    }
  }

  async function entrar(ws, mensagem) {
    const acesso = await autorizar(mensagem);
    if (ws.readyState !== WebSocket.OPEN) return null;
    const sala = await abrirSala(acesso.projetoId);
    if (!sala) throw new ErroDeEntrada(PROJETO_NAO_ENCONTRADO);
    if (ws.readyState !== WebSocket.OPEN) return null;

    const conexao = { ...acesso, id: `c${proximaConexao++}`, ws, cor: corLivre(sala), selecao: [] };
    sala.conexoes.set(conexao.id, conexao);

    enviar(conexao, {
      tipo: 'bem-vindo',
      eu: participante(conexao),
      documento: sala.documento,
      versao: sala.versao,
      pendente: sala.pendente,
      participantes: participantes(sala),
      travas: travasDe(sala),
      selecoes: Object.fromEntries([...sala.conexoes.values()].filter((c) => c !== conexao).map((c) => [c.id, c.selecao])),
    });
    espalhar(sala, { tipo: 'participantes', participantes: participantes(sala) }, conexao);
    return { sala, conexao };
  }

  function aoConectar(ws) {
    ws.vivo = true;
    ws.on('pong', () => {
      ws.vivo = true;
    });

    let dentro = null;
    let entrando = false;
    const prazo = setTimeout(() => {
      if (!dentro) ws.close(4001, 'sem entrada');
    }, entrarEmMs);
    prazo.unref?.();

    ws.on('message', (dados) => {
      let mensagem;
      try {
        mensagem = JSON.parse(String(dados));
      } catch {
        return;
      }
      if (!mensagem || typeof mensagem !== 'object') return;

      if (dentro) {
        try {
          const resultado = aoMensagem(dentro.sala, dentro.conexao, mensagem);
          if (resultado?.catch) resultado.catch((error) => log.error('Colaboração:', error.message));
        } catch (error) {
          log.error('Colaboração:', error.message);
        }
        return;
      }
      // Até entrar, a única mensagem aceita é `entrar` (e uma de cada vez).
      if (mensagem.tipo !== 'entrar' || entrando) return;
      entrando = true;
      entrar(ws, mensagem)
        .then((resultado) => {
          clearTimeout(prazo);
          dentro = resultado;
        })
        .catch((error) => {
          const conhecida = error instanceof ErroDeEntrada || error.code === '22P02';
          if (!conhecida) log.error('Entrada na colaboração falhou:', error.message);
          const message = conhecida ? (error.code === '22P02' ? PROJETO_NAO_ENCONTRADO : error.message) : 'Não foi possível entrar na edição em tempo real.';
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ tipo: 'recusado', message }));
          ws.close(4003, 'recusado');
        })
        .finally(() => {
          entrando = false;
        });
    });

    ws.on('close', () => {
      clearTimeout(prazo);
      if (dentro) sair(dentro.sala, dentro.conexao);
      dentro = null;
    });
    ws.on('error', () => {});
  }

  /**
   * Confere de tempos em tempos se cada um ainda tem acesso: colaborador
   * removido, link vencido ou revogado, conta ou projeto excluídos. Os casos
   * comuns também expulsam na hora (ver `expulsarUsuario`, `expulsarLink`).
   */
  async function verificarAcessos() {
    for (const sala of [...salas.values()]) {
      if (!sala.conexoes.size) continue;
      try {
        const membros = await query(
          `SELECT usuario_id::text AS id FROM projetos WHERE id = $1
           UNION SELECT usuario_id::text FROM projeto_colaboradores WHERE projeto_id = $1`,
          [sala.id],
        );
        if (!membros.rows.length) {
          encerrarSala(sala, 'Este projeto foi excluído.');
          continue;
        }
        const links = await query('SELECT id::text AS id FROM projeto_links WHERE projeto_id = $1 AND expira_em > NOW()', [sala.id]);
        const editores = new Set(membros.rows.map((linha) => linha.id));
        const validos = new Set(links.rows.map((linha) => linha.id));
        for (const conexao of [...sala.conexoes.values()]) {
          const ok = conexao.papel === 'visualizacao' ? validos.has(String(conexao.linkId)) : editores.has(String(conexao.usuarioId));
          if (!ok) {
            expulsar(conexao, conexao.papel === 'visualizacao' ? 'Este link expirou ou foi revogado.' : 'Você não tem mais acesso a este projeto.');
          }
        }
      } catch (error) {
        log.error('Verificação de acesso da colaboração falhou:', error.message);
      }
    }
  }

  let wss = null;
  const timers = [];

  /** Liga a colaboração ao servidor HTTP: só o caminho `/api/colaboracao` vira WebSocket. */
  function anexar(servidorHttp) {
    wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });
    wss.on('connection', aoConectar);
    servidorHttp.on('upgrade', (request, socket, head) => {
      let caminho = '';
      try {
        caminho = new URL(request.url, 'http://localhost').pathname;
      } catch {
        /* URL quebrada: recusa abaixo */
      }
      if (caminho !== CAMINHO) {
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws, request));
    });

    // Conexão que caiu sem fechar (rede, aba suspensa) não pode segurar trava para sempre.
    const batimento = setInterval(() => {
      for (const ws of wss.clients) {
        if (!ws.vivo) {
          ws.terminate();
          continue;
        }
        ws.vivo = false;
        ws.ping();
      }
    }, batimentoMs);
    const verificacao = setInterval(verificarAcessos, verificarAcessoMs);
    for (const timer of [batimento, verificacao]) {
      timer.unref();
      timers.push(timer);
    }
  }

  function expulsarUsuario(projetoId, usuarioId, motivo = 'Você não tem mais acesso a este projeto.') {
    const sala = salas.get(projetoId);
    if (!sala) return;
    for (const conexao of [...sala.conexoes.values()]) {
      if (conexao.papel !== 'visualizacao' && String(conexao.usuarioId) === String(usuarioId)) expulsar(conexao, motivo);
    }
  }

  function expulsarLink(linkId, motivo = 'Este link expirou ou foi revogado.') {
    for (const sala of salas.values()) {
      for (const conexao of [...sala.conexoes.values()]) {
        if (conexao.linkId !== null && String(conexao.linkId) === String(linkId)) expulsar(conexao, motivo);
      }
    }
  }

  function encerrarProjeto(projetoId, motivo = 'Este projeto foi excluído.') {
    const sala = salas.get(projetoId);
    if (sala) encerrarSala(sala, motivo);
  }

  /** A sala tem mudanças que ainda não foram para o banco? */
  function temPendencias(projetoId) {
    const sala = salas.get(projetoId);
    return Boolean(sala && (sala.pendente || sala.gravando));
  }

  /**
   * Alguém gravou o canvas pela rota HTTP (cliente sem WebSocket, ou o
   * "sobrescrever" do conflito): a sala passa a ter esse documento, e quem está
   * nela recebe o documento inteiro.
   */
  function substituirDocumento(projetoId, conteudo, versao) {
    const sala = salas.get(projetoId);
    if (!sala) return;
    clearTimeout(sala.timer);
    sala.documento = documentoDe(conteudo);
    sala.versao = versao;
    sala.pendente = false;
    espalhar(sala, { tipo: 'documento', documento: sala.documento, versao });
  }

  /** Grava todas as salas (desligamento do servidor). */
  async function gravarTudo() {
    await Promise.all([...salas.values()].map((sala) => gravar(sala)));
  }

  function fechar() {
    timers.forEach(clearInterval);
    wss?.close();
  }

  return {
    anexar,
    expulsarUsuario,
    expulsarLink,
    encerrarProjeto,
    temPendencias,
    substituirDocumento,
    gravarTudo,
    verificarAcessos,
    fechar,
  };
}

module.exports = { criarColaboracao, CAMINHO, CORES };
