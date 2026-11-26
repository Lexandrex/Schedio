import { memo } from 'react'
import { boxOf } from './elements.js'
import { iniciais } from './colaboracao.js'
import { useStore } from './store.js'

/** Seta do cursor, desenhada com a ponta em (0, 0). */
const SETA = 'M 0 0 L 0 17 L 4.6 12.8 L 7.6 19.6 L 10.6 18.3 L 7.6 11.6 L 13.6 11.6 Z'

/**
 * O cursor de cada pessoa no mapa: a seta na cor dela, com o nome ao lado.
 * Fica dentro do `<g>` do pan/zoom (as coordenadas chegam em unidades do
 * mapa), mas com tamanho fixo na tela — o `scale(1/zoom)` desfaz o zoom.
 * Assina só o store dos cursores: o mouse dos outros andando não re-renderiza
 * o mapa.
 */
export const CursoresRemotos = memo(function CursoresRemotos({ store, participantes, zoom }) {
  const cursores = useStore(store)
  const porConexao = new Map(participantes.map((pessoa) => [pessoa.conexao, pessoa]))

  return (
    <g className="cursores-remotos" pointerEvents="none">
      {Object.entries(cursores).map(([conexao, ponto]) => {
        const pessoa = porConexao.get(conexao)
        if (!pessoa) return null
        const largura = Math.max(36, pessoa.nome.length * 7 + 16)
        return (
          <g
            key={conexao}
            className="cursor-remoto"
            data-cursor={conexao}
            style={{ transform: `translate(${ponto.x}px, ${ponto.y}px) scale(${1 / zoom})` }}
          >
            <path d={SETA} fill={pessoa.cor} stroke="#fff" strokeWidth="1.2" strokeLinejoin="round" />
            <g transform="translate(14 18)">
              <rect width={largura} height="20" rx="10" fill={pessoa.cor} />
              <text x={largura / 2} y="14" textAnchor="middle" fill="#fff" fontSize="12" fontWeight="600">
                {pessoa.nome}
              </text>
            </g>
          </g>
        )
      })}
    </g>
  )
})

/**
 * O que cada pessoa selecionou (contorno na cor dela) e o que está segurando
 * (contorno mais forte, com o nome em cima). É o que avisa, antes de clicar,
 * que aquele objeto já está na mão de alguém.
 */
export function MarcasRemotas({ elements, selecoes, bloqueados, participantes, zoom }) {
  const porId = new Map(elements.map((element) => [element.id, element]))
  const porConexao = new Map(participantes.map((pessoa) => [pessoa.conexao, pessoa]))
  const marcas = new Map()

  for (const [conexao, ids] of Object.entries(selecoes)) {
    const pessoa = porConexao.get(conexao)
    if (!pessoa) continue
    for (const id of ids) if (porId.has(id)) marcas.set(id, { pessoa, segurando: false })
  }
  for (const [id, pessoa] of bloqueados) if (porId.has(id)) marcas.set(id, { pessoa, segurando: true })

  return (
    <g className="marcas-remotas" pointerEvents="none">
      {[...marcas].map(([id, { pessoa, segurando }]) => {
        const box = boxOf(porId.get(id))
        const rotulo = segurando ? `${pessoa.nome} está mexendo` : pessoa.nome
        const largura = (rotulo.length * 6.5 + 12) / zoom
        return (
          <g key={id} data-marca={id} data-segurando={segurando || undefined}>
            <rect
              {...box}
              fill="none"
              stroke={pessoa.cor}
              strokeWidth={(segurando ? 2.5 : 1.5) / zoom}
              strokeDasharray={segurando ? undefined : `${6 / zoom} ${4 / zoom}`}
            />
            <rect x={box.x} y={box.y - 18 / zoom} width={largura} height={16 / zoom} rx={3 / zoom} fill={pessoa.cor} />
            <text x={box.x + 6 / zoom} y={box.y - 6 / zoom} fill="#fff" fontSize={11 / zoom} fontWeight="600">
              {rotulo}
            </text>
          </g>
        )
      })}
    </g>
  )
}

/** Quem está no canvas agora, no cabeçalho: um círculo com as iniciais na cor de cada um. */
export function Presenca({ participantes, eu, conectado }) {
  if (!conectado) {
    return (
      <span className="presenca presenca--offline" title="Sem conexão em tempo real: as mudanças são salvas e sincronizadas a cada poucos segundos.">
        Reconectando…
      </span>
    )
  }
  return (
    <ul className="presenca" aria-label="Quem está neste canvas">
      {participantes.map((pessoa) => {
        const souEu = pessoa.conexao === eu?.conexao
        const descricao = `${pessoa.nome}${souEu ? ' (você)' : ''}${pessoa.papel === 'visualizacao' ? ' — só visualizando' : ''}`
        return (
          <li
            key={pessoa.conexao}
            className={`presenca-pessoa${souEu ? ' presenca-pessoa--eu' : ''}`}
            style={{ background: pessoa.cor }}
            title={descricao}
            aria-label={descricao}
          >
            {iniciais(pessoa.nome)}
          </li>
        )
      })}
    </ul>
  )
}
