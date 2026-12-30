import { useEffect, useRef, useState, type Ref } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import type { components } from '../api/tipos';
import { Botao } from '../componentes/Botao';
import { Estado, type EstadoProps } from '../componentes/Estado';
import { focarTrecho } from '../componentes/foco';
import { Texto } from '../componentes/Texto';
import { comUnidade, ehCanonica } from '../formato/quantidade';
import { diaEHora, diaPorExtenso, horaCurta } from '../formato/tempo';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';

type Alteracao = components['schemas']['Alteracao'];
type ListaDeAlteracoes = components['schemas']['ListaDeAlteracoes'];
type Prescricao = components['schemas']['Prescricao'];
type Unidade = components['schemas']['Unidade'];
type Via = components['schemas']['Via'];
type Item = Record<string, unknown>;

export interface Troca {
  campo: string;
  rotulo: string;
  // Sem valores quando o app não conhece o campo.
  valores?: { era: string; agora: string };
}

export interface Contexto {
  unidade: Unidade;
  fuso: string;
  hoje: string;
}

const ITENS_DE_INICIO = 10;
const INTERNOS = new Set(['id', 'serie_id', 'remedio_id', 'substituida_por', 'tem_anterior', 'autor']);
const DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const UNIDADES: Record<Unidade, string> = { comprimido: 'comprimido', gota: 'gota', ml: 'ml', ui: 'UI' };
const TIPOS: Record<Prescricao['tipo'], string> = { fixa: 'dose fixa', variavel: 'dose variável', se_necessario: 'só se necessário' };
export const VIAS: Record<Via, string> = {
  oral: 'boca',
  sublingual: 'embaixo da língua',
  injetavel: 'injeção',
  topica: 'pele',
  ocular: 'olho',
  nasal: 'nariz',
  otologica: 'ouvido',
  inalatoria: 'inalação',
  retal: 'reto',
  outra: 'outra',
};
export const DOSE_VARIAVEL = 'variável, informada na hora';

export function Historico({ consulta, contexto }: { consulta: EstadoProps<ListaDeAlteracoes>['consulta']; contexto: Contexto }) {
  return (
    <Estado
      consulta={consulta}
      vazio={{ quando: ({ itens }) => itens.length === 0, titulo: 'Nada no histórico', frase: 'As alterações deste remédio aparecem aqui.' }}
    >
      {({ itens }) => <Lista itens={itens} contexto={contexto} />}
    </Estado>
  );
}

function Lista({ itens, contexto }: { itens: Alteracao[]; contexto: Contexto }) {
  const [todas, setTodas] = useState(false);
  const primeiraNova = useRef<View>(null);
  // O botão some ao ser tocado, e o foco precisa de lugar.
  useEffect(() => {
    if (todas && primeiraNova.current) focarTrecho(primeiraNova.current);
  }, [todas]);
  const visiveis = todas ? itens : itens.slice(0, ITENS_DE_INICIO);
  return (
    <View>
      <View role="list">
        {visiveis.map((alteracao, indice) => (
          <ItemDoHistorico
            key={alteracao.id}
            alteracao={alteracao}
            contexto={contexto}
            topo={indice === ITENS_DE_INICIO ? primeiraNova : undefined}
          />
        ))}
      </View>
      {visiveis.length < itens.length ? (
        <View style={estilo.mais}>
          <Botao
            rotulo="Ver mais"
            nomeAcessivel={`Ver mais ${itens.length - visiveis.length} no histórico`}
            aoTocar={() => setTodas(true)}
            testID="remedio-ficha-ver-mais"
          />
        </View>
      ) : null}
    </View>
  );
}

function ItemDoHistorico({ alteracao, contexto, topo }: { alteracao: Alteracao; contexto: Contexto; topo?: Ref<View> }) {
  const { cores } = usarTema();
  const { autor, criada_em, motivo, valor_antigo, valor_novo } = alteracao;
  return (
    <View role="listitem" testID="remedio-ficha-alteracao" style={[estilo.item, { borderBottomColor: cores.linha }]}>
      <View ref={topo} {...(topo ? RECEBE_FOCO : {})}>
        <Texto papel="base" forte>
          {autor.nome}
        </Texto>
        <Texto papel="menor" cor="texto-2">
          {momentoEscrito(criada_em, contexto)}
        </Texto>
      </View>
      <Texto papel="base">{tituloDe(alteracao)}</Texto>
      {valor_antigo ? <Trocas trocas={trocasDe(valor_antigo, valor_novo, contexto)} /> : null}
      {valor_antigo === null && motivo === 'cadastro' ? null : <Texto papel="base">{`Motivo: ${motivo}`}</Texto>}
    </View>
  );
}

function tituloDe({ item_tipo, valor_antigo }: Alteracao): string {
  if (item_tipo === 'remedio') return valor_antigo ? 'Dados corrigidos' : 'Remédio cadastrado';
  return valor_antigo ? 'Dose ou horário mudado' : 'Dose e horários cadastrados';
}

// `era` e `agora` em texto: a diferença não depende de cor nem de risco.
export function Trocas({ trocas, era = 'era', agora = 'agora' }: { trocas: Troca[]; era?: string; agora?: string }) {
  return (
    <View style={estilo.trocas}>
      {trocas.map(({ campo, rotulo, valores }) => (
        <View key={campo}>
          <Texto papel="menor" cor="texto-2">
            {rotulo}
          </Texto>
          {valores ? (
            <>
              <Texto papel="base" cor="texto-2">{`${era} ${valores.era}`}</Texto>
              <Texto papel="base" forte>{`${agora} ${valores.agora}`}</Texto>
            </>
          ) : null}
        </View>
      ))}
    </View>
  );
}

// Os valores são objetos livres. `null` diz que o valor não tem a forma do contrato.
type Escrever = (valor: unknown, contexto: Contexto) => string | null;

// Map, e não objeto: um campo chamado `constructor` não pode achar o do protótipo.
const CAMPOS = new Map<string, { rotulo: string; escrever: Escrever }>([
  ['nome', { rotulo: 'Nome', escrever: texto }],
  ['unidade', { rotulo: 'Unidade', escrever: daTabela(UNIDADES) }],
  ['via', { rotulo: 'Como é dado', escrever: daTabela(VIAS) }],
  ['rendimento', { rotulo: 'Embalagem', escrever: quantidade }],
  ['validade_aberto_dias', { rotulo: 'Validade depois de aberto', escrever: ouNulo('sem prazo', contagem('dia', 'dias')) }],
  ['exige_receita', { rotulo: 'Exige receita', escrever: (valor) => (typeof valor === 'boolean' ? (valor ? 'sim' : 'não') : null) }],
  ['prazo_aviso_dias', { rotulo: 'Aviso de compra', escrever: contagem('dia', 'dias') }],
  ['saldo_minimo_doses', { rotulo: 'Aviso por doses restantes', escrever: ouNulo('sem aviso', contagem('dose', 'doses')) }],
  ['tipo', { rotulo: 'Tipo', escrever: daTabela(TIPOS) }],
  ['quantidade', { rotulo: 'Dose', escrever: ouNulo(DOSE_VARIAVEL, quantidade) }],
  ['horarios', { rotulo: 'Horários', escrever: (valor) => (éListaDeHoras(valor) ? horariosEscritos(valor) || 'nenhum' : null) }],
  [
    'horarios_primeiro_dia',
    {
      rotulo: 'Horários do primeiro dia',
      escrever: ouNulo('iguais aos outros dias', (valor) => (éListaDeHoras(valor) ? horariosEscritos(valor) || 'sem dose' : null)),
    },
  ],
  ['dias_semana', { rotulo: 'Dias', escrever: (valor) => (éListaDeDias(valor) ? diasEscritos(valor) : null) }],
  ['inicio', { rotulo: 'Desde', escrever: dia }],
  ['fim', { rotulo: 'Até', escrever: ouNulo('uso contínuo', dia) }],
  ['encerrada_em', { rotulo: 'Encerrada em', escrever: ouNulo('sem encerramento', instante) }],
  ['intervalo_minimo_min', { rotulo: 'Intervalo mínimo', escrever: ouNulo('nenhum', (valor) => (éInteiro(valor) ? duracaoEscrita(valor) : null)) }],
  ['maximo_dia', { rotulo: 'Máximo por dia', escrever: ouNulo('nenhum', contagem('dose', 'doses')) }],
  ['orientacao', { rotulo: 'Orientação do médico', escrever: texto }],
  [
    'referencia_dia',
    {
      rotulo: 'Previsão de estoque',
      escrever: ouNulo('nenhuma', (valor, contexto) => {
        const lida = quantidade(valor, contexto);
        return lida && `${lida} por dia`;
      }),
    },
  ],
]);

const ILEGIVEL = 'um valor que o app não sabe mostrar';

// Só o que mudou. Campo sem rótulo vira uma linha só, sem o valor cru.
export function trocasDe(antigo: Item, novo: Item, contexto: Contexto): Troca[] {
  const mudados = [...new Set([...Object.keys(antigo), ...Object.keys(novo)])].filter(
    (campo) => !INTERNOS.has(campo) && JSON.stringify(antigo[campo] ?? null) !== JSON.stringify(novo[campo] ?? null),
  );
  // A ordem é a de CAMPOS, com a dose antes dos horários. O servidor não garante ordem.
  const conhecidas = [...CAMPOS].flatMap(([campo, formato]): Troca[] => {
    if (!mudados.includes(campo)) return [];
    const era = escreverLado(formato.escrever, antigo, campo, contexto);
    const agora = escreverLado(formato.escrever, novo, campo, contexto);
    // "1" e "1.0" são a mesma dose, e a ordem dos dias não muda nada.
    if (era === agora && era !== ILEGIVEL) return [];
    return [{ campo, rotulo: formato.rotulo, valores: { era, agora } }];
  });
  const temOutro = mudados.some((campo) => !CAMPOS.has(campo));
  return temOutro ? [...conhecidas, { campo: 'outro', rotulo: 'Outro dado alterado' }] : conhecidas;
}

function escreverLado(escrever: Escrever, item: Item, campo: string, contexto: Contexto): string {
  if (item[campo] === undefined) return 'não registrado';
  // Trocar a unidade muda o sentido do número: cada lado usa a sua.
  const unidade = éUnidade(item.unidade) ? item.unidade : contexto.unidade;
  return escrever(item[campo], { ...contexto, unidade }) ?? ILEGIVEL;
}

function éUnidade(valor: unknown): valor is Unidade {
  return typeof valor === 'string' && Object.keys(UNIDADES).includes(valor);
}

function éInteiro(valor: unknown): valor is number {
  return typeof valor === 'number' && Number.isInteger(valor) && valor >= 0;
}

function éListaDeHoras(valor: unknown): valor is string[] {
  return Array.isArray(valor) && valor.every((hora) => typeof hora === 'string' && /^\d{2}:\d{2}$/.test(hora));
}

function éListaDeDias(valor: unknown): valor is number[] {
  return Array.isArray(valor) && valor.every((numero) => éInteiro(numero) && numero < DIAS.length);
}

function ouNulo(vazio: string, escrever: Escrever): Escrever {
  return (valor, contexto) => (valor === null ? vazio : escrever(valor, contexto));
}

function daTabela(tabela: Record<string, string>): Escrever {
  const nomes = new Map(Object.entries(tabela));
  return (valor) => (typeof valor === 'string' ? (nomes.get(valor) ?? null) : null);
}

function contagem(um: string, varios: string): Escrever {
  return (valor) => (éInteiro(valor) ? contar(valor, um, varios) : null);
}

function texto(valor: unknown): string | null {
  if (typeof valor !== 'string') return null;
  return valor.trim() === '' ? 'nenhum texto' : valor;
}

function quantidade(valor: unknown, { unidade }: Contexto): string | null {
  return typeof valor === 'string' && ehCanonica(valor) ? comUnidade(valor, unidade) : null;
}

function dia(valor: unknown, { hoje }: Contexto): string | null {
  return semQuebrar(valor, (lido) => diaEscrito(lido, hoje));
}

function instante(valor: unknown, contexto: Contexto): string | null {
  return semQuebrar(valor, (lido) => momentoEscrito(lido, contexto));
}

// As funções de tempo lançam erro em texto fora da forma, e uma linha ruim derrubaria a ficha.
function semQuebrar(valor: unknown, escrever: (lido: string) => string): string | null {
  if (typeof valor !== 'string') return null;
  try {
    return escrever(valor);
  } catch {
    return null;
  }
}

export function contar(numero: number, um: string, varios: string): string {
  return `${numero} ${numero === 1 ? um : varios}`;
}

function juntar(partes: string[]): string {
  return partes.length < 2 ? partes.join('') : `${partes.slice(0, -1).join(', ')} e ${partes[partes.length - 1]}`;
}

export function horariosEscritos(horarios: string[]): string {
  return juntar([...horarios].sort().map(horaCurta));
}

export function diasEscritos(dias: number[]): string {
  const unicos = [...new Set(dias)].sort((a, b) => a - b);
  return unicos.length === DIAS.length ? 'todos' : juntar(unicos.map((numero) => DIAS[numero])) || 'nenhum';
}

export function duracaoEscrita(minutos: number): string {
  const horas = Math.floor(minutos / 60);
  const resto = minutos % 60;
  return juntar([horas > 0 ? contar(horas, 'hora', 'horas') : '', resto > 0 || horas === 0 ? contar(resto, 'minuto', 'minutos') : ''].filter(Boolean));
}

// O ano só entra quando não é o atual.
export function diaEscrito(valor: string, hoje: string): string {
  const escrito = diaPorExtenso(valor);
  return valor.slice(0, 4) === hoje.slice(0, 4) ? escrito.replace(/ de \d{4}$/, '') : escrito;
}

export function momentoEscrito(valor: string, { fuso, hoje }: Pick<Contexto, 'fuso' | 'hoje'>): string {
  const lido = diaEHora(valor, fuso);
  return `${diaEscrito(lido.dia, hoje)}, às ${horaCurta(lido.hora)}`;
}

// O foco por código: na web pede tabIndex, e no Android, elemento acessível.
const RECEBE_FOCO = Platform.OS === 'web' ? ({ tabIndex: -1 } as const) : { accessible: true };

const estilo = StyleSheet.create({
  item: { gap: tokens.espaco[2], paddingVertical: tokens.espaco[4], borderBottomWidth: 1 },
  trocas: { gap: tokens.espaco[2] },
  mais: { marginTop: tokens.espaco[4] },
});
