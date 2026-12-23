import { useId, useImperativeHandle, useRef, useState, type Ref } from 'react';
import {
  PixelRatio,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type DimensionValue,
  type LayoutChangeEvent,
} from 'react-native';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { ErroDeCampo } from './ErroDeCampo';
import { usarFoco } from './foco';
import { Icone, type NomeIcone } from './Icone';
import { Texto } from './Texto';

export interface OpcaoRadio<T extends string> {
  valor: T;
  rotulo: string;
  apoio?: string;
  // Com ícone em todas as opções, o grupo vira a grade contínua de Tipo de cuidado.
  icone?: NomeIcone;
}

export interface RadioProps<T extends string> {
  rotulo: string;
  opcoes: readonly OpcaoRadio<T>[];
  // null quando nada foi escolhido. O componente nunca escolhe sozinho.
  valor: T | null;
  aoAlterar: (valor: T) => void;
  // Máximo de colunas. Em tela estreita ou com texto ampliado, a grade cai para menos.
  colunas?: number;
  erro?: string;
  // Para levar o foco ao grupo: ele vai para a opção que está na ordem do Tab.
  ref?: Ref<FocoDoRadio>;
}

export type FocoDoRadio = { focus: () => void };

type Focavel = { focus?: () => void } | null;

// 8,5 rem da direção: largura mínima de cada opção antes de perder uma coluna.
const LARGURA_MINIMA = 136;
// Ícone em cima do rótulo: três colunas cabem em 320 px.
const LARGURA_MINIMA_COM_ICONE = 90;
// A web arredonda a largura medida, às vezes para cima. Sem o desconto, a última coluna quebraria.
const larguraUtil = (medida: number) => (Platform.OS === 'web' ? medida - 1 : medida);
const PASSO_DE_SETA: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };

interface EventoDeTecla {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  preventDefault: () => void;
}

// O tipo do Pressable não declara onKeyDown: a prop é do react-native-web, usada só na web.
function teclaDaWeb(props: { onKeyDown: (evento: EventoDeTecla) => void }): object {
  return props;
}

// O tipo do View não declara aria-describedby nem aria-invalid: só a web usa as duas.
function descricaoDaWeb(id?: string): object {
  return id ? { 'aria-describedby': id, 'aria-invalid': true } : {};
}

// Um foco: a escolhida entra na ordem do Tab; sem escolha, a primeira.
// Setas escolhem e movem o foco com volta nas pontas. Espaço escolhe a opção focada.
export function Radio<T extends string>({ rotulo, opcoes, valor, aoAlterar, colunas = 2, erro, ref }: RadioProps<T>) {
  const { cores } = usarTema();
  const refs = useRef<Focavel[]>([]);
  const idErro = useId();
  const idRotulo = useId();
  const [largura, setLargura] = useState(0);
  const indiceDaEscolha = opcoes.findIndex((opcao) => opcao.valor === valor);
  const indiceDoFoco = indiceDaEscolha < 0 ? 0 : indiceDaEscolha;

  useImperativeHandle(ref, () => ({ focus: () => refs.current[indiceDoFoco]?.focus?.() }), [indiceDoFoco]);

  const comIcone = opcoes.some((opcao) => opcao.icone);
  const vao = comIcone ? 1 : tokens.espaco[2];
  const borda = comIcone ? 1 : 0;
  const minima = (comIcone ? LARGURA_MINIMA_COM_ICONE : LARGURA_MINIMA) * PixelRatio.getFontScale();
  const colunasVisiveis =
    largura > 0
      ? Math.max(1, Math.min(colunas, Math.floor((largura + vao) / (minima + vao))))
      : colunas;

  const mover = (indice: number, passo: number) => {
    const proximo = (indice + passo + opcoes.length) % opcoes.length;
    aoAlterar(opcoes[proximo].valor);
    refs.current[proximo]?.focus?.();
  };

  // Para baixo, senão a última coluna quebra. Na grade contínua, um pixel inteiro de sobra viraria borda.
  const arredondar = (valor: number) => (comIcone ? Math.floor(valor * 100) / 100 : Math.floor(valor));
  // Lista plana com quebra: mudar o número de colunas não remonta a opção nem perde o foco.
  const larguraDaOpcao: DimensionValue =
    largura > 0
      ? arredondar((largura - vao * (colunasVisiveis - 1) - 2 * borda) / colunasVisiveis)
      : `${Math.floor(100 / colunas) - 2}%`;

  return (
    <View style={estilo.campo}>
      <View nativeID={idRotulo}>
        <Texto papel="menor" forte>
          {rotulo}
        </Texto>
      </View>
      <View>
        <View
          role="radiogroup"
          aria-labelledby={idRotulo}
          {...descricaoDaWeb(erro ? idErro : undefined)}
          onLayout={(evento: LayoutChangeEvent) => setLargura(larguraUtil(evento.nativeEvent.layout.width))}
          style={[estilo.grade, comIcone ? [estilo.gradeContinua, { borderColor: cores.linha, backgroundColor: cores.linha }] : null]}
        >
          {opcoes.map((opcao, indice) => (
            <ItemRadio
              key={opcao.valor}
              opcao={opcao}
              ativa={indice === indiceDaEscolha}
              largura={larguraDaOpcao}
              fechaLinha={(indice + 1) % colunasVisiveis === 0}
              tabIndex={indice === indiceDoFoco ? 0 : -1}
              registrar={(elemento) => {
                refs.current[indice] = elemento;
              }}
              aoEscolher={() => aoAlterar(opcao.valor)}
              aoMover={(passo) => mover(indice, passo)}
            />
          ))}
        </View>
        <ErroDeCampo id={idErro} texto={erro} />
      </View>
    </View>
  );
}

interface ItemRadioProps<T extends string> {
  opcao: OpcaoRadio<T>;
  ativa: boolean;
  largura: DimensionValue;
  // Última coluna da grade contínua: ela ocupa a sobra do arredondamento, que pareceria borda dobrada.
  fechaLinha: boolean;
  tabIndex: 0 | -1;
  registrar: (elemento: Focavel) => void;
  aoEscolher: () => void;
  aoMover: (passo: number) => void;
}

function ItemRadio<T extends string>({ opcao, ativa, largura, fechaLinha, tabIndex, registrar, aoEscolher, aoMover }: ItemRadioProps<T>) {
  const { cores } = usarTema();
  // Na grade contínua não há espaço para o contorno por fora.
  const foco = usarFoco(opcao.icone ? -5 : undefined);
  return (
    <Pressable
      ref={(elemento) => registrar(elemento as unknown as Focavel)}
      role="radio"
      aria-checked={ativa}
      aria-label={opcao.apoio ? `${opcao.rotulo}. ${opcao.apoio}` : opcao.rotulo}
      // Só na web: no Android, tabIndex -1 tira a ação de clique que o leitor de tela usa.
      tabIndex={Platform.OS === 'web' ? tabIndex : undefined}
      onPress={aoEscolher}
      {...teclaDaWeb({
        onKeyDown: (evento: EventoDeTecla) => tratarTecla(evento, aoMover, aoEscolher),
      })}
      onFocus={foco.onFocus}
      onBlur={foco.onBlur}
      style={[
        estilo.opcao,
        opcao.apoio ? estilo.comApoio : null,
        opcao.icone
          ? [
              estilo.comIcone,
              { width: largura, flexGrow: fechaLinha ? 1 : 0, backgroundColor: ativa ? cores.caneta : cores.superficie },
            ]
          : {
              width: largura,
              backgroundColor: ativa ? cores['caneta-fraca'] : cores.superficie,
              borderColor: ativa ? cores.caneta : cores.contorno,
            },
        foco.contorno,
        opcao.icone && ativa ? { outlineColor: cores['sobre-caneta'] } : null,
      ]}
    >
      {opcao.icone ? (
        <ConteudoComIcone rotulo={opcao.rotulo} icone={opcao.icone} ativa={ativa} />
      ) : (
        <ConteudoComMarca rotulo={opcao.rotulo} apoio={opcao.apoio} ativa={ativa} />
      )}
    </Pressable>
  );
}

function tratarTecla(evento: EventoDeTecla, aoMover: (passo: number) => void, aoEscolher: () => void): void {
  // Alt, Ctrl e Meta com seta são atalhos do navegador.
  if (evento.altKey || evento.ctrlKey || evento.metaKey) return;
  const passo = PASSO_DE_SETA[evento.key];
  if (passo) {
    evento.preventDefault();
    aoMover(passo);
  } else if (evento.key === ' ' || evento.key === 'Spacebar') {
    evento.preventDefault();
    aoEscolher();
  }
}

function ConteudoComIcone({ rotulo, icone, ativa }: { rotulo: string; icone: NomeIcone; ativa: boolean }) {
  const cor = ativa ? 'sobre-caneta' : 'texto';
  return (
    <>
      <Icone nome={icone} cor={cor} />
      <Texto papel="menor" cor={cor} forte={ativa}>
        {rotulo}
      </Texto>
    </>
  );
}

function ConteudoComMarca({ rotulo, apoio, ativa }: { rotulo: string; apoio?: string; ativa: boolean }) {
  const { cores } = usarTema();
  return (
    <>
      {/* A escolhida engrossa o anel para dentro. O tamanho é igual nos dois estados. */}
      <View style={[estilo.marca, { borderColor: ativa ? cores.caneta : cores.contorno, borderWidth: ativa ? 6 : 2 }]} />
      <View style={estilo.texto}>
        <Texto papel="base" forte={ativa}>
          {rotulo}
        </Texto>
        {apoio ? (
          <Texto papel="menor" cor="texto-2">
            {apoio}
          </Texto>
        ) : null}
      </View>
    </>
  );
}

const estilo = StyleSheet.create({
  campo: {
    gap: tokens.espaco[2],
  },
  grade: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: tokens.espaco[2],
  },
  gradeContinua: {
    gap: 1,
    borderWidth: 1,
    borderRadius: tokens.raio.controle,
    overflow: 'hidden',
  },
  comIcone: {
    flexDirection: 'column',
    justifyContent: 'center',
    gap: 2,
    minHeight: 64,
    paddingHorizontal: 2,
    borderWidth: 0,
    borderRadius: 0,
  },
  comApoio: {
    alignItems: 'flex-start',
    paddingVertical: tokens.espaco[3],
  },
  opcao: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: tokens.espaco[2],
    minHeight: tokens.medida.alvoCampo,
    paddingVertical: tokens.espaco[2],
    paddingHorizontal: tokens.espaco[3],
    borderWidth: 2,
    borderRadius: tokens.raio.controle,
  },
  marca: {
    flexShrink: 0,
    width: 24,
    height: 24,
    borderRadius: 12,
  },
  texto: {
    gap: tokens.espaco[1],
    flex: 1,
    flexShrink: 1,
    minWidth: 0,
  },
});
