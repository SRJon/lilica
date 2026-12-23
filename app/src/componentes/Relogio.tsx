import { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import Svg, { Circle, Line } from 'react-native-svg';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { Radio } from './Radio';
import { focarTrecho, usarFoco } from './foco';
import { Texto } from './Texto';

export interface RelogioProps {
  // HH:MM para começar nela, ou vazio.
  hora: string;
  // Só depois do toque nos minutos: fechar no meio não altera nada.
  aoEscolher: (hora: string) => void;
  // Falso enquanto a folha abre: com o foco puxado antes, ela não saberia a quem devolvê-lo.
  pronto: boolean;
}

// Cabe na folha com a tela em 320 px. O vizinho fica a 56 px, e o alvo tem 48.
const DIAMETRO = 264;
const ALVO = tokens.medida.alvoToque;
const CENTRO = DIAMETRO / 2;
const RAIO = CENTRO - ALVO / 2;
const CASAS = 12;
const PASSO_DOS_MINUTOS = 5;
const PASSO_DA_TECLA: Record<string, number> = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };

const dois = (n: number) => String(n).padStart(2, '0');

function pontoDa(casa: number) {
  const angulo = (casa / CASAS) * 2 * Math.PI;
  return { x: CENTRO + RAIO * Math.sin(angulo), y: CENTRO - RAIO * Math.cos(angulo) };
}

type Metade = 'manha' | 'tarde';
const METADES = [
  { valor: 'manha', rotulo: '0h às 11h' },
  { valor: 'tarde', rotulo: '12h às 23h' },
] as const;

// Um anel só, com 12 números grandes. O anel duplo de 24 horas deixaria alvo pequeno demais.
export function Relogio({ hora, aoEscolher, pronto }: RelogioProps) {
  const inicial = hora === '' ? null : Number(hora.slice(0, 2));
  const minutos = hora === '' ? null : Number(hora.slice(3));
  const [passo, setPasso] = useState<'hora' | 'minutos'>('hora');
  const [escolhida, setEscolhida] = useState(inicial);
  const [metade, setMetade] = useState<Metade>(inicial !== null && inicial >= CASAS ? 'tarde' : 'manha');
  const base = metade === 'tarde' ? CASAS : 0;
  const naHora = passo === 'hora';

  return (
    <View style={estilo.tudo}>
      <View style={estilo.visor}>
        <Parte texto={escolhida === null ? '--' : dois(escolhida)} nome="Trocar a hora" ativa={naHora} aoTocar={() => setPasso('hora')} />
        <Texto papel="dado">:</Texto>
        <Parte
          texto={minutos === null ? '--' : dois(minutos)}
          nome="Trocar os minutos"
          ativa={!naHora}
          desabilitada={escolhida === null}
          aoTocar={() => setPasso('minutos')}
        />
      </View>
      {naHora ? (
        <Radio rotulo="Qual hora" opcoes={[...METADES]} valor={metade} aoAlterar={setMetade} />
      ) : (
        <Texto papel="menor" forte>
          Quais minutos
        </Texto>
      )}
      <Mostrador
        // Outro passo, outro mostrador: o foco volta para o número certo.
        key={passo}
        pronto={pronto}
        numeros={Array.from({ length: CASAS }, (_, casa) => (naHora ? casa + base : casa * PASSO_DOS_MINUTOS))}
        escolhido={naHora ? escolhida : minutos}
        escrito={(n) => (naHora ? String(n) : dois(n))}
        nome={(n) => (naHora ? `${n} ${n === 1 ? 'hora' : 'horas'}` : `${n} minutos`)}
        aoEscolher={(n) => {
          if (naHora) {
            setEscolhida(n);
            setPasso('minutos');
          } else if (escolhida !== null) aoEscolher(`${dois(escolhida)}:${dois(n)}`);
        }}
      />
      {naHora ? null : (
        <Texto papel="menor" cor="texto-2">
          Para outro minuto, feche e digite no campo.
        </Texto>
      )}
    </View>
  );
}

interface ParteProps {
  texto: string;
  nome: string;
  ativa: boolean;
  desabilitada?: boolean;
  aoTocar: () => void;
}

function Parte({ texto, nome, ativa, desabilitada = false, aoTocar }: ParteProps) {
  const { cores } = usarTema();
  const foco = usarFoco();
  return (
    <Pressable
      role="button"
      aria-label={`${nome}: ${texto === '--' ? 'não escolhido' : texto}`}
      aria-disabled={desabilitada}
      disabled={desabilitada}
      onPress={aoTocar}
      onFocus={foco.onFocus}
      onBlur={foco.onBlur}
      style={[estilo.parte, { backgroundColor: ativa ? cores['caneta-fraca'] : 'transparent' }, foco.contorno]}
    >
      <Texto papel="dado" cor={ativa ? 'caneta' : 'texto-2'}>
        {texto}
      </Texto>
    </Pressable>
  );
}

interface MostradorProps {
  pronto: boolean;
  numeros: number[];
  escolhido: number | null;
  escrito: (n: number) => string;
  nome: (n: number) => string;
  aoEscolher: (n: number) => void;
}

function Mostrador({ pronto, numeros, escolhido, escrito, nome, aoEscolher }: MostradorProps) {
  const { cores } = usarTema();
  const casaEscolhida = escolhido === null ? -1 : numeros.indexOf(escolhido);
  const [cursor, setCursor] = useState(Math.max(casaEscolhida, 0));
  const casas = useRef<(View | null)[]>([]);
  function focar(casa: number) {
    const elemento = casas.current[casa];
    if (elemento) focarTrecho(elemento);
  }

  useEffect(() => {
    if (pronto) focar(Math.max(casaEscolhida, 0));
    // Ao abrir e ao passar para os minutos, também no leitor de tela do celular. Depois, quem move o foco são as setas.
  }, [pronto]);

  function aoTeclar(evento: { key: string; preventDefault?: () => void }) {
    const passo = PASSO_DA_TECLA[evento.key];
    if (passo === undefined) return;
    evento.preventDefault?.();
    const casa = (cursor + passo + CASAS) % CASAS;
    setCursor(casa);
    focar(casa);
  }

  const ponta = casaEscolhida < 0 ? null : pontoDa(casaEscolhida);
  return (
    <View style={[estilo.mostrador, { backgroundColor: cores['caneta-fraca'] }]}>
      {ponta ? (
        <View aria-hidden style={estilo.ponteiro}>
          <Svg width={DIAMETRO} height={DIAMETRO}>
            <Line x1={CENTRO} y1={CENTRO} x2={ponta.x} y2={ponta.y} stroke={cores.caneta} strokeWidth={2} />
            <Circle cx={CENTRO} cy={CENTRO} r={4} fill={cores.caneta} />
          </Svg>
        </View>
      ) : null}
      {numeros.map((n, casa) => (
        <Casa
          key={casa}
          registrar={(elemento) => {
            casas.current[casa] = elemento;
          }}
          posicao={pontoDa(casa)}
          escrito={escrito(n)}
          nome={nome(n)}
          escolhida={casa === casaEscolhida}
          noTab={casa === cursor}
          aoTocar={() => aoEscolher(n)}
          aoTeclar={aoTeclar}
        />
      ))}
    </View>
  );
}

interface CasaProps {
  registrar: (elemento: View | null) => void;
  posicao: { x: number; y: number };
  escrito: string;
  nome: string;
  escolhida: boolean;
  // Só um número entra no Tab. As setas andam entre eles.
  noTab: boolean;
  aoTocar: () => void;
  aoTeclar: (evento: { key: string; preventDefault?: () => void }) => void;
}

function Casa({ registrar, posicao, escrito, nome, escolhida, noTab, aoTocar, aoTeclar }: CasaProps) {
  const { cores } = usarTema();
  const foco = usarFoco();
  const extras = (
    Platform.OS === 'web' ? { onKeyDown: aoTeclar, tabIndex: noTab ? 0 : -1, 'aria-pressed': escolhida } : { 'aria-selected': escolhida }
  ) as object;
  return (
    <Pressable
      ref={registrar}
      role="button"
      aria-label={nome}
      {...extras}
      onPress={aoTocar}
      onFocus={foco.onFocus}
      onBlur={foco.onBlur}
      style={({ pressed }) => [
        estilo.casa,
        { left: posicao.x - ALVO / 2, top: posicao.y - ALVO / 2, backgroundColor: escolhida ? cores.caneta : pressed ? cores.superficie : 'transparent' },
        foco.contorno,
      ]}
    >
      <Texto papel="base" forte cor={escolhida ? 'sobre-caneta' : 'texto'}>
        {escrito}
      </Texto>
    </Pressable>
  );
}

const estilo = StyleSheet.create({
  tudo: {
    gap: tokens.espaco[3],
  },
  visor: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: tokens.espaco[2],
  },
  parte: {
    minWidth: 72,
    minHeight: tokens.medida.alvoToque,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: tokens.espaco[2],
    borderRadius: tokens.raio.item,
  },
  mostrador: {
    width: DIAMETRO,
    height: DIAMETRO,
    borderRadius: tokens.raio.capsula,
    alignSelf: 'center',
  },
  ponteiro: {
    position: 'absolute',
    top: 0,
    left: 0,
    pointerEvents: 'none',
  },
  casa: {
    position: 'absolute',
    width: ALVO,
    height: ALVO,
    borderRadius: tokens.raio.capsula,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
