import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { Icone } from './Icone';
import { Texto } from './Texto';

// `atraso` é para o que não foi feito: o ícone de marcado contradiria o texto.
// `andamento` é provisório: o recado seguinte toma o lugar dele na hora.
export type TipoRecado = 'feito' | 'andamento' | 'atraso';
export type MostraRecado = (texto: string, tipo?: TipoRecado) => void;
interface Recado {
  vez: number;
  // De quem é. Ausente no que foi dito sem conta aberta.
  conta?: string;
  semConta: boolean;
  texto: string;
  tipo: TipoRecado;
}

export const DURACAO_DO_RECADO_MS = 4500;
// A falha pede uma ação da pessoa: fica mais tempo, e não cede o lugar antes da hora.
const DURACAO_MS: Record<TipoRecado, number> = { feito: DURACAO_DO_RECADO_MS, andamento: DURACAO_DO_RECADO_MS, atraso: 8000 };
const MINIMO_COM_ESPERA_MS: Record<TipoRecado, number> = { ...DURACAO_MS, feito: 2500 };
const MAXIMO_NA_FILA = 4;

const ICONE = { feito: 'marcado', andamento: 'hora', atraso: 'ocorrencia' } as const;

interface Recados {
  conta?: string;
  mostra: (conta: string | undefined, ...recado: Parameters<MostraRecado>) => void;
}

// A conta fechou no meio do envio. Qualquer pessoa lê a tela Entrar, então não cita remédio nem pessoa. E não
// diz se gravou: quem entra vê na Hoje o que está na fila e o que o servidor tem.
const SEM_CONTA = 'Não deu para confirmar o último envio. Entre de novo e confira antes de repetir.';

const ContextoRecado = createContext<Recados | null>(null);
const ContextoConta = createContext<((conta: string | undefined) => void) | null>(null);
const ContextoRodape = createContext<((id: string, altura: number) => void) | null>(null);

// Monte uma vez, no layout. A região viva fica sempre no DOM: o leitor só anuncia mudança de região que já existe.
export function ProvedorDeRecado({ children }: { children: ReactNode }) {
  const { cores } = usarTema();
  const { width } = useWindowDimensions();
  const barraDoSistema = useContext(SafeAreaInsetsContext)?.bottom ?? 0;
  // O primeiro está na tela, e os outros esperam a vez.
  const [fila, setFila] = useState<Recado[]>([]);
  const [rodapes, setRodapes] = useState<Record<string, number>>({});
  const recado = fila[0];
  usarTempoDoRecado(recado, fila.length > 1, setFila);

  const ultimaVez = useRef(0);
  const [conta, setConta] = useState<string>();
  const contaAtual = useRef<string>(undefined);
  const mostra = useCallback<Recados['mostra']>((dona, texto, tipo = 'feito') => {
    ultimaVez.current += 1;
    const conta = dona ?? contaAtual.current;
    const semConta = conta !== undefined && contaAtual.current === undefined && tipo === 'atraso';
    const novo = { vez: ultimaVez.current, conta, semConta, texto: semConta ? SEM_CONTA : texto, tipo };
    if (cabeNaConta(novo, contaAtual.current)) setFila((atual) => entrarNaFila(atual, novo));
  }, []);
  const recados = useMemo(() => ({ conta, mostra }), [conta, mostra]);
  const trocarConta = useCallback((nova: string | undefined) => {
    contaAtual.current = nova;
    setConta(nova);
    setFila((atual) => atual.filter((dito) => cabeNaConta(dito, nova)));
  }, []);

  const informarRodape = useCallback((id: string, altura: number) => {
    setRodapes((atuais) => (atuais[id] === altura ? atuais : { ...atuais, [id]: altura }));
  }, []);

  const computador = width >= tokens.medida.quebraComputador;
  const ocupado = useMemo(() => Object.values(rodapes).reduce((soma, altura) => soma + altura, 0), [rodapes]);
  const posicao = computador
    ? { right: tokens.espaco[8], bottom: tokens.espaco[8] }
    : { left: tokens.espaco[4], right: tokens.espaco[4], bottom: ocupado + barraDoSistema + tokens.espaco[2] };

  return (
    <ContextoRecado.Provider value={recados}>
      <ContextoConta.Provider value={trocarConta}>
        <ContextoRodape.Provider value={informarRodape}>{children}</ContextoRodape.Provider>
      </ContextoConta.Provider>
      <View testID="recado-camada" pointerEvents="box-none" style={[estilo.camada, posicao]}>
        <View testID="recado-regiao" aria-live="polite">
          {recado ? (
            <View key={recado.vez} pointerEvents="none" style={[estilo.faixa, { backgroundColor: cores.texto }]}>
              <Icone nome={ICONE[recado.tipo]} cor="fundo" />
              <View style={estilo.textoFaixa}>
                <Texto papel="base" cor="fundo" forte>
                  {recado.texto}
                </Texto>
              </View>
            </View>
          ) : null}
        </View>
      </View>
    </ContextoRecado.Provider>
  );
}

// O recado de uma pessoa não aparece para outra. Sem conta aberta, qualquer um lê a tela.
function cabeNaConta({ conta, semConta }: Recado, atual: string | undefined): boolean {
  return conta === undefined || conta === atual || (atual === undefined && semConta);
}

// Com a fila cheia, sai o que deu certo há mais tempo. Falha nunca sai: a pessoa ainda não a viu.
function entrarNaFila(todos: Recado[], novo: Recado): Recado[] {
  const fila = todos.filter(({ tipo }) => tipo !== 'andamento');
  // O mesmo texto, com outra vez: o leitor de tela o anuncia de novo, e o tempo recomeça.
  if (fila[0]?.texto === novo.texto && (fila.length === 1 || novo.tipo === 'atraso')) return [novo, ...fila.slice(1)];
  if (fila.some((recado) => recado.texto === novo.texto)) return fila;
  const nova = [...fila, novo];
  const sobra = nova.length > MAXIMO_NA_FILA ? nova.findIndex((recado, indice) => indice > 0 && recado.tipo === 'feito') : -1;
  return sobra === -1 ? nova : nova.filter((_, indice) => indice !== sobra);
}

function usarTempoDoRecado(recado: Recado | undefined, temEspera: boolean, setFila: Dispatch<SetStateAction<Recado[]>>): void {
  const naTela = useRef({ vez: 0, desde: 0 });
  useEffect(() => {
    if (!recado) return;
    if (naTela.current.vez !== recado.vez) naTela.current = { vez: recado.vez, desde: performance.now() };
    const duracao = (temEspera ? MINIMO_COM_ESPERA_MS : DURACAO_MS)[recado.tipo];
    const falta = Math.max(0, duracao - (performance.now() - naTela.current.desde));
    const temporizador = setTimeout(() => setFila((fila) => fila.filter(({ vez }) => vez !== recado.vez)), falta);
    return () => clearTimeout(temporizador);
  }, [recado, temEspera, setFila]);
}

// A função não pega foco e não bloqueia toque: ela só escreve na região viva. Ela guarda a conta de quando
// a tela a recebeu: o envio que termina depois da troca de conta não fala com a pessoa seguinte.
export function usarRecado(): MostraRecado {
  const recados = useContext(ContextoRecado);
  if (recados === null) {
    throw new Error('usarRecado precisa de <ProvedorDeRecado> acima da tela que o chama.');
  }
  const { conta, mostra } = recados;
  return useCallback<MostraRecado>((...recado) => mostra(conta, ...recado), [conta, mostra]);
}

// Para quem conhece a sessão dizer de quem é a conta aberta.
export function usarContaDosRecados(): (conta: string | undefined) => void {
  const trocar = useContext(ContextoConta);
  if (trocar === null) throw new Error('usarContaDosRecados precisa de <ProvedorDeRecado> acima.');
  return trocar;
}

// A navegação e a ação fixa dizem quanto ocupam embaixo, sem contar a barra do sistema. O recado
// aparece acima delas. Tela fora de foco passa 0, porque continua montada atrás da atual.
export function usarAlturaDoRodape(altura: number): void {
  const informar = useContext(ContextoRodape);
  const id = useId();
  useEffect(() => {
    informar?.(id, altura);
    return () => informar?.(id, 0);
  }, [informar, id, altura]);
}

const estilo = StyleSheet.create({
  camada: {
    position: 'absolute',
  },
  faixa: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: tokens.espaco[2],
    padding: tokens.espaco[3],
    borderRadius: tokens.raio.controle,
  },
  textoFaixa: {
    flexShrink: 1,
  },
});
