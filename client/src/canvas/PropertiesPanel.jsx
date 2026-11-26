import {
  ALIGN,
  TOOLS,
  TYPE_LABEL,
  clipsContent,
  elementLabel,
  hasBox,
  isIcon,
  isImage,
  isScreen,
  isShape,
  screenContaining,
} from './elements.js'
import {
  SCROLL_DIRECTIONS,
  TRANSITIONS,
  TRIGGERS,
  delayOf,
  destinationKind,
  directionOf,
  triggerOf,
} from './connections.js'
import { FONT_FAMILIES, measureText, textStyle } from './textMetrics.js'
import {
  formatText,
  isToggleOn,
  replaceText,
  selectedRange,
  selectionStyle,
  toggleFormat,
} from './richText.js'
import { createStore, useStore } from './store.js'

const SEM_SELECAO = createStore(null)

function NumberField({ label, value, onChange, min, step, placeholder }) {
  return (
    <label className="prop-field">
      <span>{label}</span>
      <input
        type="number"
        value={value}
        min={min}
        step={step}
        placeholder={placeholder}
        onChange={(event) => {
          const next = Number(event.target.value)
          if (!Number.isNaN(next)) onChange(next)
        }}
      />
    </label>
  )
}

function SelectField({ label, value, options, onChange }) {
  return (
    <label className="prop-field">
      <span>{label}</span>
      <select className="prop-select" value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map((item) => (
          <option key={item.value} value={item.value}>
            {item.label}
          </option>
        ))}
      </select>
    </label>
  )
}

function ColorField({ label, value, onChange }) {
  return (
    <label className="prop-field">
      <span>{label}</span>
      <div className="prop-color">
        <input type="color" value={value} onChange={(event) => onChange(event.target.value)} />
        <span>{value.toUpperCase()}</span>
      </div>
    </label>
  )
}

function ToggleButton({ active, onClick, label, title, style }) {
  return (
    <button
      type="button"
      className={`format-button${active ? ' active' : ''}`}
      // Sem roubar o foco: com um texto em edição, o trecho selecionado nele
      // continua selecionado e recebe a formatação.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      aria-pressed={active}
      title={title}
      style={style}
    >
      {label}
    </button>
  )
}

function AlignIcon({ lines }) {
  return (
    <svg width="16" height="14" viewBox="0 0 16 14" aria-hidden="true">
      {lines.map(([x, width], index) => (
        <rect key={index} x={x} y={index * 4} width={width} height="2" rx="1" fill="currentColor" />
      ))}
    </svg>
  )
}

function VerticalAlignIcon({ position }) {
  const y = position === 'top' ? 1 : position === 'middle' ? 6 : 11
  return (
    <svg width="16" height="14" viewBox="0 0 16 14" aria-hidden="true">
      <rect x="3" y={y} width="10" height="2" rx="1" fill="currentColor" />
      <rect x="3" y={y + 3} width="10" height="2" rx="1" fill="currentColor" opacity="0.55" />
    </svg>
  )
}

const VERTICAL_ALIGNMENTS = [
  { value: 'top', title: 'Alinhar ao topo', label: <VerticalAlignIcon position="top" /> },
  { value: 'middle', title: 'Centralizar verticalmente', label: <VerticalAlignIcon position="middle" /> },
  { value: 'bottom', title: 'Alinhar à base', label: <VerticalAlignIcon position="bottom" /> },
]

const ALIGNMENTS = [
  {
    value: 'left',
    title: 'Alinhar à esquerda',
    label: <AlignIcon lines={[[0, 16], [0, 10], [0, 13]]} />,
  },
  {
    value: 'center',
    title: 'Centralizar',
    label: <AlignIcon lines={[[0, 16], [3, 10], [1.5, 13]]} />,
  },
  {
    value: 'right',
    title: 'Alinhar à direita',
    label: <AlignIcon lines={[[0, 16], [6, 10], [3, 13]]} />,
  },
]

/** Botões de liga/desliga do texto; os valores ficam em `TOGGLES` (richText.js). */
const ESTILOS = [
  { key: 'fontWeight', label: 'N', title: 'Negrito (Ctrl+B)', style: { fontWeight: 700 } },
  { key: 'fontStyle', label: 'I', title: 'Itálico (Ctrl+I)', style: { fontStyle: 'italic' } },
  { key: 'textDecoration', label: 'S', title: 'Sublinhado (Ctrl+U)', style: { textDecoration: 'underline' } },
]

function TextFormatSection({ element, update, faixa, formatar, atual }) {
  const style = textStyle(element)
  const metrics = measureText(element)
  const { values, mixed } = atual

  return (
    <>
      <section className="prop-section">
        <h3>Conteúdo</h3>
        <label className="prop-field">
          <span>Texto — Enter quebra a linha</span>
          <textarea
            className="bio-textarea"
            value={element.text}
            onChange={(event) => update(replaceText(element, event.target.value))}
          />
        </label>
      </section>

      <section className="prop-section">
        <h3>Dimensões</h3>
        <div className="prop-row">
          <NumberField
            label="Largura"
            value={Math.round(metrics.width)}
            min={1}
            onChange={(width) => update({ width })}
          />
          <NumberField
            label="Altura"
            value={Math.round(metrics.height)}
            min={1}
            onChange={(height) => update({ height })}
          />
        </div>

        <p className="prop-hint">
          {metrics.isAutoSize
            ? 'Ajustando ao conteúdo. Ao definir uma largura, o texto quebra sozinho para caber.'
            : `Conteúdo refluido em ${metrics.rows.length} linha(s).`}
        </p>

        {!metrics.isAutoSize && (
          <button
            className="text-button prop-reset"
            type="button"
            onClick={() => update({ width: null, height: null })}
          >
            Voltar ao ajuste automático
          </button>
        )}

        <div className="prop-field">
          <span>Alinhamento vertical</span>
          <div className="format-group">
            {VERTICAL_ALIGNMENTS.map((item) => (
              <ToggleButton
                key={item.value}
                active={style.verticalAlign === item.value}
                onClick={() => update({ verticalAlign: item.value })}
                label={item.label}
                title={item.title}
              />
            ))}
          </div>
        </div>
      </section>

      <section className="prop-section">
        <h3>Fonte</h3>

        <p className="prop-hint">
          {faixa
            ? `Formatando só os ${faixa.end - faixa.start} caractere(s) selecionado(s).`
            : 'Vale para o texto todo. Para formatar só uma parte, dê duplo clique no texto e selecione os caracteres.'}
        </p>

        <label className="prop-field">
          <span>Família</span>
          <select
            className="prop-select"
            value={mixed.has('fontFamily') ? '' : values.fontFamily}
            onChange={(event) => formatar({ fontFamily: event.target.value })}
          >
            {mixed.has('fontFamily') && (
              <option value="" disabled>
                Misto
              </option>
            )}
            {FONT_FAMILIES.map((font) => (
              <option key={font.value} value={font.value} style={{ fontFamily: font.value }}>
                {font.label}
              </option>
            ))}
          </select>
        </label>

        <div className="prop-row">
          <NumberField
            label="Tamanho"
            value={mixed.has('fontSize') ? '' : values.fontSize}
            placeholder="Misto"
            min={1}
            onChange={(fontSize) => {
              if (fontSize > 0) formatar({ fontSize })
            }}
          />
          <NumberField
            label="Altura da linha"
            value={style.lineHeight}
            min={0.5}
            step={0.1}
            onChange={(lineHeight) => update({ lineHeight })}
          />
        </div>

        <div className="prop-field">
          <span>Estilo</span>
          <div className="format-group">
            {ESTILOS.map((item) => (
              <ToggleButton
                key={item.key}
                active={isToggleOn(atual, item.key)}
                onClick={() => update(toggleFormat(element, faixa, item.key))}
                label={item.label}
                title={item.title}
                style={item.style}
              />
            ))}
          </div>
        </div>

        <div className="prop-field">
          <span>Alinhamento</span>
          <div className="format-group">
            {ALIGNMENTS.map((item) => (
              <ToggleButton
                key={item.value}
                active={style.textAlign === item.value}
                onClick={() => update({ textAlign: item.value })}
                label={item.label}
                title={item.title}
              />
            ))}
          </div>
        </div>
      </section>
    </>
  )
}

/** O que acontece ao chegar no destino, dito para o usuário. */
function DestinoHint({ connection, elements, nomeDe }) {
  const alvo = elements.find((element) => element.id === connection.to)
  const tipo = destinationKind(elements, alvo)

  if (tipo === 'focus') {
    const tela = screenContaining(elements, alvo)
    return (
      <p className="prop-hint">
        Vai até <strong>{tela.name || 'a tela'}</strong> e aproxima a câmera em{' '}
        <strong>{nomeDe(alvo.id)}</strong>.
      </p>
    )
  }
  if (tipo === 'overlay') {
    return (
      <p className="prop-hint">
        Abre <strong>{nomeDe(alvo.id)}</strong> por cima da tela atual, centralizado, junto com o que
        estiver empilhado sobre ele. Clicar fora fecha.
      </p>
    )
  }
  return null
}

function ConnectionSection({ connection, elements, onUpdate, onDelete }) {
  // O mesmo nome que a lista de camadas mostra, para os dois painéis falarem
  // do mesmo elemento com a mesma palavra.
  const nomeDe = (id) => {
    const alvo = elements.find((element) => element.id === id)
    return alvo ? elementLabel(alvo) : 'removido'
  }

  const update = (patch) => onUpdate(connection.id, patch)
  const trigger = triggerOf(connection)

  return (
    <aside className="properties-panel">
      <h2>Propriedades</h2>
      <p className="properties-type">Ligação</p>

      <section className="prop-section">
        <h3>Percurso</h3>
        <p className="prop-hint">
          De <strong>{nomeDe(connection.from)}</strong> para <strong>{nomeDe(connection.to)}</strong>.
        </p>
        <DestinoHint connection={connection} elements={elements} nomeDe={nomeDe} />
      </section>

      <section className="prop-section">
        <h3>Interação</h3>

        <SelectField
          label="Gatilho"
          value={trigger}
          options={TRIGGERS}
          onChange={(value) => update({ trigger: value })}
        />

        {trigger === 'hover' && (
          <p className="prop-hint">Ao tirar o mouse de cima, volta para onde estava.</p>
        )}

        {trigger === 'scroll' && (
          <SelectField
            label="Direção"
            value={directionOf(connection)}
            options={SCROLL_DIRECTIONS}
            onChange={(value) => update({ direction: value })}
          />
        )}

        {trigger === 'delay' && (
          <NumberField
            label="Espera (ms)"
            value={delayOf(connection)}
            min={0}
            step={100}
            onChange={(delay) => update({ delay: Math.max(0, delay) })}
          />
        )}

        <SelectField
          label="Transição"
          value={connection.transition}
          options={TRANSITIONS}
          onChange={(value) => update({ transition: value })}
        />

        {connection.transition === 'smart' && (
          <p className="prop-hint">
            Elementos com o mesmo nome nas duas telas, ou que vieram de duplicar a tela, se
            transformam de um estado no outro. Os demais aparecem e somem suavemente.
          </p>
        )}

        {connection.transition !== 'instant' && (
          <NumberField
            label="Duração (ms)"
            value={connection.duration}
            min={0}
            step={50}
            onChange={(duration) => update({ duration })}
          />
        )}
      </section>

      <button className="danger-button" type="button" onClick={() => onDelete(connection.id)}>
        Excluir ligação
      </button>
    </aside>
  )
}

const ALINHAMENTOS = [
  { modo: ALIGN.esquerda, rotulo: 'Esquerda' },
  { modo: ALIGN.centro, rotulo: 'Centro' },
  { modo: ALIGN.direita, rotulo: 'Direita' },
  { modo: ALIGN.topo, rotulo: 'Topo' },
  { modo: ALIGN.meio, rotulo: 'Meio' },
  { modo: ALIGN.base, rotulo: 'Base' },
]

/**
 * Vários selecionados (RF-21): o que vale para o grupo — alinhar, duplicar e
 * excluir. Propriedades de um elemento só aparecem com um selecionado.
 */
function MultiSection({ selecionados, onAlign, onDuplicate, onDelete }) {
  const tipos = [...new Set(selecionados.map((element) => TYPE_LABEL[element.type] || element.type))]

  return (
    <aside className="properties-panel">
      <h2>Propriedades</h2>
      <p className="properties-type">{selecionados.length} elementos selecionados</p>
      <p className="prop-hint">{tipos.join(', ')}</p>

      <section className="prop-section">
        <h3>Alinhar</h3>
        <div className="prop-align" role="group" aria-label="Alinhar a seleção">
          {ALINHAMENTOS.map(({ modo, rotulo }) => (
            <button key={modo} className="editor-card-open" type="button" onClick={() => onAlign(modo)}>
              {rotulo}
            </button>
          ))}
        </div>
        <p className="prop-hint">
          Pela caixa que envolve todos. Uma tela leva o conteúdo junto; travados não se movem.
        </p>
      </section>

      <section className="prop-section">
        <h3>Seleção</h3>
        <p className="prop-hint">
          Shift + clique põe ou tira um elemento; Shift + arrastar no vazio seleciona por área; Ctrl+A seleciona
          tudo. Arraste qualquer um deles para mover o grupo.
        </p>
        <button className="text-button prop-reset" type="button" onClick={onDuplicate}>
          Duplicar os {selecionados.length}
        </button>
      </section>

      <button className="danger-button" type="button" onClick={onDelete}>
        Excluir os {selecionados.length}
      </button>
    </aside>
  )
}

/** Sem seleção o painel vira o lugar das configurações do projeto. */
function ProjectSection({ capa, isUploading, onChangeCapa }) {
  return (
    <aside className="properties-panel">
      <h2>Propriedades</h2>
      <p className="properties-type">Projeto</p>

      <section className="prop-section">
        <h3>Capa</h3>
        <div
          className="capa-preview"
          style={capa ? { backgroundImage: `url(${capa})` } : undefined}
          aria-label={capa ? 'Capa atual do projeto' : 'Projeto sem capa'}
        />
        {/* Sem `onChangeCapa` (colaborador) a capa só se vê: ela é do dono. */}
        {onChangeCapa ? (
          <button
            className="text-button prop-reset"
            type="button"
            onClick={onChangeCapa}
            disabled={isUploading}
          >
            {isUploading ? 'Enviando...' : capa ? 'Trocar capa' : 'Enviar capa'}
          </button>
        ) : null}
        <p className="prop-hint">
          {onChangeCapa
            ? 'A capa aparece na tela inicial e na apresentação para o leitor.'
            : 'Só o dono do projeto troca a capa.'}
        </p>
      </section>

      <p className="properties-empty">
        Selecione um elemento ou uma ligação no mapa para editar suas propriedades.
      </p>
    </aside>
  )
}

export default function PropertiesPanel({
  element,
  selecionados = [],
  connection,
  elements = [],
  textSelectionStore = SEM_SELECAO,
  isStartScreen,
  capa,
  isUploading,
  onChangeCapa,
  onUpdate,
  onDelete,
  onUpdateConnection,
  onDeleteConnection,
  onSetStartScreen,
  onAlign,
  onDuplicateSelection,
  onDeleteSelection,
  // Edição em tempo real: quem está segurando o elemento agora (movendo,
  // redimensionando ou editando o texto). Enquanto isso o painel fica só de leitura.
  bloqueadoPor = null,
}) {
  const textSelection = useStore(textSelectionStore)

  if (selecionados.length > 1) {
    return (
      <MultiSection
        selecionados={selecionados}
        onAlign={onAlign}
        onDuplicate={onDuplicateSelection}
        onDelete={onDeleteSelection}
      />
    )
  }

  if (connection) {
    return (
      <ConnectionSection
        connection={connection}
        elements={elements}
        onUpdate={onUpdateConnection}
        onDelete={onDeleteConnection}
      />
    )
  }

  if (!element) {
    return <ProjectSection capa={capa} isUploading={isUploading} onChangeCapa={onChangeCapa} />
  }

  const update = (patch) => onUpdate(element.id, patch)

  // Formatação de texto: vale para o trecho selecionado no editor do mapa, se
  // houver um; senão, para o texto todo.
  const isText = element.type === TOOLS.text
  const faixa = isText && textSelection?.id === element.id ? selectedRange(element, textSelection) : null
  const formatar = (patch) => update(formatText(element, faixa, patch))
  const atual = isText ? selectionStyle(element, faixa) : null

  return (
    <aside className="properties-panel">
      <h2>Propriedades</h2>
      <p className="properties-type">
        {TYPE_LABEL[element.type]}
        {isIcon(element) && element.nome ? ` — ${element.nome}` : ''}
      </p>

      {bloqueadoPor && (
        <p className="prop-bloqueio-aviso" role="status" style={{ '--cor-colaborador': bloqueadoPor.cor }}>
          {bloqueadoPor.nome} está mexendo neste objeto. Espere soltar para editar.
        </p>
      )}

      {/* `disabled` no fieldset desliga todos os campos de uma vez. */}
      <fieldset className="prop-bloqueio" disabled={Boolean(bloqueadoPor)}>

      {isScreen(element) && (
        <section className="prop-section">
          <h3>Tela</h3>
          <label className="prop-field">
            <span>Nome</span>
            <input
              type="text"
              maxLength={60}
              value={element.name}
              onChange={(event) => update({ name: event.target.value })}
            />
          </label>

          <div className="prop-field">
            <span>Conteúdo</span>
            <div className="format-group">
              <ToggleButton
                active={clipsContent(element)}
                onClick={() => update({ clip: !clipsContent(element) })}
                label="Cortar na borda"
                title="Esconder o que passa da borda da tela"
                style={{ width: 'auto', padding: '0 12px' }}
              />
            </div>
          </div>

          <p className="prop-hint">
            {clipsContent(element)
              ? 'O que passa da borda fica escondido, como na simulação.'
              : 'O conteúdo transborda no mapa. Na simulação a borda corta mesmo assim.'}
          </p>

          {isStartScreen ? (
            <p className="prop-hint">▶ É a tela inicial da simulação.</p>
          ) : (
            <button
              className="text-button prop-reset"
              type="button"
              onClick={() => onSetStartScreen(element.id)}
            >
              Definir como tela inicial
            </button>
          )}
        </section>
      )}

      {!isScreen(element) && (
        <section className="prop-section">
          <h3>Camada</h3>
          <label className="prop-field">
            <span>Nome</span>
            <input
              type="text"
              maxLength={60}
              placeholder={elementLabel(element)}
              value={element.name || ''}
              onChange={(event) => update({ name: event.target.value || null })}
            />
          </label>
          <p className="prop-hint">
            Sem nome, a lista de camadas identifica o elemento pelo conteúdo.
          </p>
        </section>
      )}

      <section className="prop-section">
        <h3>Posição</h3>
        <div className="prop-row">
          <NumberField label="X" value={element.x} onChange={(x) => update({ x })} />
          <NumberField label="Y" value={element.y} onChange={(y) => update({ y })} />
        </div>
      </section>

      {hasBox(element) && (
        <section className="prop-section">
          <h3>Dimensões</h3>
          <div className="prop-row">
            <NumberField label="Largura" value={element.width} min={1} onChange={(width) => update({ width })} />
            <NumberField label="Altura" value={element.height} min={1} onChange={(height) => update({ height })} />
          </div>
          {(element.type === TOOLS.rect || isScreen(element)) && (
            <NumberField
              label="Raio da borda"
              value={element.radius}
              min={0}
              onChange={(radius) => update({ radius })}
            />
          )}
        </section>
      )}

      {isText && (
        <TextFormatSection element={element} update={update} faixa={faixa} formatar={formatar} atual={atual} />
      )}

      <section className="prop-section">
        <h3>Aparência</h3>

        {/* Imagem não tem preenchimento nem borda: o conteúdo é o próprio arquivo. */}
        {!isImage(element) && (
          <ColorField
            label={
              isText
                ? `Cor do texto${atual.mixed.has('fill') ? ' — mista' : ''}`
                : isIcon(element)
                  ? 'Cor'
                  : 'Preenchimento'
            }
            value={isText ? atual.values.fill : element.fill}
            onChange={(fill) => (isText ? formatar({ fill }) : update({ fill }))}
          />
        )}

        {/* Ícone é só traço: tem espessura, mas não tem cor de borda separada. */}
        {isIcon(element) && (
          <NumberField
            label="Espessura do traço"
            value={element.strokeWidth}
            min={0.5}
            step={0.1}
            onChange={(strokeWidth) => update({ strokeWidth })}
          />
        )}

        {(isScreen(element) || isShape(element)) && (
          <>
            <ColorField label="Borda" value={element.stroke} onChange={(stroke) => update({ stroke })} />
            <NumberField
              label="Espessura"
              value={element.strokeWidth}
              min={0}
              onChange={(strokeWidth) => update({ strokeWidth })}
            />
          </>
        )}

        <label className="prop-field">
          <span>Opacidade — {Math.round(element.opacity * 100)}%</span>
          <input
            type="range"
            min="0"
            max="1"
            step="0.05"
            value={element.opacity}
            onChange={(event) => update({ opacity: Number(event.target.value) })}
          />
        </label>
      </section>

      <button className="danger-button" type="button" onClick={() => onDelete(element.id)}>
        Excluir elemento
      </button>
      </fieldset>
    </aside>
  )
}
