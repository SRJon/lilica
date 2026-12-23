import { Pressable, StyleSheet, View } from 'react-native';
import { usarPaciente } from '../api/cliente';
import type { components } from '../api/tipos';
import { diaEHora } from '../formato/tempo';
import { usarLetraGrande } from '../tema/escala';
import { usarTema } from '../tema/tema';
import { tokens, type NomeCor } from '../tema/tokens';
import { usarFoco } from './foco';
import { Texto } from './Texto';

export type Dose = components['schemas']['DoseDoDia'];
export type Periodo = 'manha' | 'tarde' | 'noite';

export const PERIODOS: { id: Periodo; rotulo: string }[] = [
  { id: 'manha', rotulo: 'Manhã' },
  { id: 'tarde', rotulo: 'Tarde' },
  { id: 'noite', rotulo: 'Noite' },
];

// Manhã até 11h59, tarde até 17h59, noite depois.
function periodoDe(instante: string, fuso: string): Periodo {
  const horas = Number(diaEHora(instante, fuso).hora.slice(0, 2));
  return horas < 12 ? 'manha' : horas < 18 ? 'tarde' : 'noite';
}

export function dosesDoPeriodo(doses: Dose[], periodo: Periodo, fuso: string): Dose[] {
  return doses.filter((dose) => periodoDe(dose.prevista_para, fuso) === periodo);
}

// Conflito aberto pede que alguém confira, mesmo com a dose já dada.
export function pedeConferencia(dose: Dose): boolean {
  return (
    dose.situacao === 'conferir_antes' ||
    dose.registros.some((registro) => registro.conflito && !registro.conflito.resolucao && !registro.anulacao)
  );
}

function resumo(doses: Dose[]): string {
  if (doses.length === 0) return 'sem dose';
  if (doses.some((dose) => dose.situacao === 'atrasada')) return 'atrasada';
  if (doses.some(pedeConferencia)) return 'conferir';
  const dadas = doses.filter((dose) => dose.situacao === 'dada').length;
  return dadas === doses.length ? 'tudo dado' : `${dadas} de ${doses.length}`;
}

export interface PortaComprimidosProps {
  doses: Dose[];
  aoEscolher: (periodo: Periodo) => void;
}

// Três compartimentos, como a caixa de remédios. Cada cápsula é uma dose, e a forma dela diz a situação.
export function PortaComprimidos({ doses, aoEscolher }: PortaComprimidosProps) {
  const { cores } = usarTema();
  const { fuso } = usarPaciente();
  const empilha = usarLetraGrande();
  const agora = periodoDe(new Date().toISOString(), fuso);
  return (
    <View
      role="group"
      aria-label="Doses de hoje por período"
      style={[estilo.porta, empilha ? estilo.portaEmpilhada : null, { backgroundColor: cores.superficie, borderColor: cores.contorno }]}
    >
      {PERIODOS.map(({ id, rotulo }, indice) => (
        <Compartimento
          key={id}
          rotulo={rotulo}
          doses={dosesDoPeriodo(doses, id, fuso)}
          agora={id === agora}
          primeiro={indice === 0}
          empilha={empilha}
          aoTocar={() => aoEscolher(id)}
        />
      ))}
    </View>
  );
}

interface CompartimentoProps {
  rotulo: string;
  doses: Dose[];
  agora: boolean;
  primeiro: boolean;
  empilha: boolean;
  aoTocar: () => void;
}

function Compartimento({ rotulo, doses, agora, primeiro, empilha, aoTocar }: CompartimentoProps) {
  const { cores } = usarTema();
  const foco = usarFoco(-5);
  const texto = resumo(doses);
  return (
    <Pressable
      role="button"
      aria-label={`${rotulo}${agora ? ', agora' : ''}: ${/^\d/.test(texto) ? `${texto} dadas` : texto}`}
      disabled={doses.length === 0}
      onPress={aoTocar}
      onFocus={foco.onFocus}
      onBlur={foco.onBlur}
      style={[
        empilha ? estilo.faixa : estilo.compartimento,
        primeiro ? null : { [empilha ? 'borderTopWidth' : 'borderLeftWidth']: 2, borderColor: cores.contorno },
        agora ? { backgroundColor: cores['caneta-fraca'] } : null,
        foco.contorno,
      ]}
    >
      <Texto papel="base" forte>
        {rotulo}
      </Texto>
      <View style={estilo.capsulas}>
        {doses.map((dose) => (
          <Capsula key={`${dose.prescricao_id}/${dose.prevista_para}`} dose={dose} />
        ))}
      </View>
      <Texto papel="menor">{texto}</Texto>
    </Pressable>
  );
}

// Cheia é dada, vazia é pendente, meia é atrasada ou a conferir, e riscada é recusada ou não dada.
function Capsula({ dose }: { dose: Dose }) {
  const { cores } = usarTema();
  const semDar = dose.situacao === 'recusada' || dose.situacao === 'nao_dada';
  const conferir = pedeConferencia(dose);
  const atrasada = dose.situacao === 'atrasada';
  const cor: NomeCor = atrasada ? 'vermelha' : conferir ? 'sobre-marca' : dose.situacao === 'dada' ? 'caneta' : 'contorno';
  const cheia = dose.situacao === 'dada' && !conferir;
  return (
    <View
      style={[
        estilo.capsula,
        { borderColor: cores[cor], backgroundColor: cheia ? cores[cor] : conferir && !atrasada ? cores.marca : 'transparent' },
      ]}
    >
      {atrasada || conferir ? <View style={[estilo.metade, { backgroundColor: cores[cor] }]} /> : null}
      {semDar ? <View style={[estilo.risco, { backgroundColor: cores[cor] }]} /> : null}
    </View>
  );
}

const estilo = StyleSheet.create({
  porta: {
    flexDirection: 'row',
    borderWidth: 2,
    borderRadius: tokens.raio.controle,
    overflow: 'hidden',
  },
  portaEmpilhada: {
    flexDirection: 'column',
  },
  faixa: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.espaco[2],
    minHeight: tokens.medida.alvoToque,
    padding: tokens.espaco[2],
  },
  compartimento: {
    flex: 1,
    minWidth: 0,
    minHeight: 96,
    justifyContent: 'space-between',
    gap: tokens.espaco[2],
    padding: tokens.espaco[2],
  },
  capsulas: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  capsula: {
    width: 26,
    height: 14,
    borderWidth: 2,
    borderRadius: 7,
    justifyContent: 'center',
    overflow: 'hidden',
  },
  metade: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: '50%',
  },
  risco: {
    height: 2,
    marginHorizontal: 4,
  },
});
