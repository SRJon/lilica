import { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { pedir, SemRede, usarPaciente } from '../api/cliente';
import { usarDoses, usarFichaDoPaciente, usarPlantao, usarRemedios } from '../api/consultas';
import { usarFila, type EnvioNaFila } from '../api/fila';
import { usarSessao } from '../api/sessao';
import type { components } from '../api/tipos';
import { Aviso } from '../componentes/Aviso';
import { Botao } from '../componentes/Botao';
import { ConviteDosAvisos } from '../componentes/ConviteDosAvisos';
import { Estado } from '../componentes/Estado';
import { Ficha } from '../componentes/Ficha';
import { usarFoco } from '../componentes/foco';
import { Folha } from '../componentes/Folha';
import { Icone, type NomeIcone } from '../componentes/Icone';
import {
  type Dose,
  dosesDoPeriodo,
  pedeConferencia,
  type Periodo,
  PERIODOS,
  PortaComprimidos,
} from '../componentes/PortaComprimidos';
import { usarRecado } from '../componentes/Recado';
import { RegiaoViva } from '../componentes/RegiaoViva';
import { Tela, type RolagemDaTela } from '../componentes/Tela';
import { Texto } from '../componentes/Texto';
import { quantidadeDaDose, relatoValido, RESULTADO, resumoDoTurno } from '../formato/registro';
import { diaDaSemana, diaEHora, diaEHoraPorExtenso, diaPorExtenso, horaCurta, somarDias } from '../formato/tempo';
import { usarLetraGrande } from '../tema/escala';
import { usarTema } from '../tema/tema';
import { tokens, type NomeCor } from '../tema/tokens';
import { Alergias } from './Alergias';
import { usarAgora } from './agora';
import { corpoDaDose, envioDaDose } from './envioDaDose';
import { Conflito, conflitoAberto } from './Conflito';
import { FolhaDeDose, fraseDaParada, fraseDaUltimaDose, type DoseParaRegistrar } from './FolhaDeDose';
import { conferirPorParada, dentroDoPrazo, paradosDe, quandoParou, type RemedioParado } from './parada';

type DosesDoDia = components['schemas']['DosesDoDia'];
type DoseSeNecessario = components['schemas']['DoseSeNecessario'];
type Plantao = components['schemas']['Plantao'];
type PlantaoAssumido = components['schemas']['PlantaoAssumido'];
type TurnoAnterior = components['schemas']['TurnoAnterior'];

const DIAS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
const CONSULTAS = ['doses', 'plantao', 'remedios'] as const;
// Quanto tempo a dose sem registro da véspera continua aqui. Depois, ela fica na linha do tempo do dia.
const PRAZO_DA_VESPERA_MS = 12 * 60 * 60_000;
// Abaixo disto, a lista ao lado aperta o porta-comprimidos.
const LARGURA_DE_DUAS_COLUNAS = 1200;

export function Hoje() {
  const paciente = usarPaciente();
  const { fuso } = paciente;
  const roteador = useRouter();
  const agora = usarAgora(paciente.id, CONSULTAS);
  const hoje = diaEHora(agora, fuso).dia;
  const ficha = usarFichaDoPaciente(paciente.id);
  const doses = usarDoses(paciente.id, { dia: hoje });
  // A noite não acaba à meia-noite: o conflito continua sem resposta, e a dose, sem registro.
  const ontem = usarDoses(paciente.id, { dia: somarDias(hoje, -1) });
  const { pendentes } = usarFila();
  const marcar = (dose: Dose) => comEnvio(dose, pendentes, paciente.id);
  const daVespera = (ontem.data?.doses ?? []).filter((dose) => aindaFaltaRegistro(dose, agora)).map(marcar);
  const plantao = usarPlantao(paciente.id);
  // Fora da `consulta`: sem esta leitura, a tela não espera nem mostra erro por causa dos parados.
  const remedios = usarRemedios(paciente.id);
  const paradosRecentes = paradosDe(remedios.data)
    .filter(({ parada }) => dentroDoPrazo(parada, agora))
    .sort((a, b) => Date.parse(b.parada.parado_em) - Date.parse(a.parada.parado_em));
  const { width } = useWindowDimensions();
  const rolagem = useRef<RolagemDaTela>(null);
  const grupos = useRef<Partial<Record<Periodo, View | null>>>({});

  // Uma carga só para a tela: sem isso, os blocos pulariam de lugar. A espera pelo plantão vale só na
  // primeira vez: dose que já apareceu não some enquanto ele é consultado de novo.
  const plantaoResolvido = plantao.data !== undefined || plantao.failureCount > 0 || plantao.fetchStatus !== 'fetching';
  const [aberta, setAberta] = useState(false);
  if (!aberta && plantaoResolvido) setAberta(true);
  const consulta = {
    data: aberta || plantaoResolvido ? doses.data : undefined,
    isPending: doses.isPending,
    isError: doses.isError || plantao.isError || ontem.isError,
    isFetching: doses.isFetching || plantao.isFetching || ontem.isFetching,
    errorUpdateCount: doses.errorUpdateCount,
    fetchStatus: doses.fetchStatus,
    dataUpdatedAt: maisAntigo(doses, ontem),
    refetch: () => Promise.all([doses.refetch(), plantao.refetch(), ontem.refetch()]),
  };

  // Uma folha só. A dose escolhida fica na tela durante a saída da folha.
  const consultas = useQueryClient();
  const [folha, setFolha] = useState<{ dose: DoseParaRegistrar; aberta: boolean }>();
  function registrar(dose: DoseParaRegistrar): void {
    setFolha({ dose, aberta: true });
    // Outra pessoa pode ter registrado há pouco: a folha acompanha a consulta.
    void consultas.invalidateQueries({ queryKey: [paciente.id, 'doses'] });
  }

  const [conflito, setConflito] = useState<{ dose: Dose; aberta: boolean }>();
  function verRegistros(dose: Dose): void {
    setConflito({ dose, aberta: true });
    void consultas.invalidateQueries({ queryKey: [paciente.id, 'doses'] });
  }

  function irPara(periodo: Periodo): void {
    const grupo = grupos.current[periodo];
    if (grupo) rolagem.current?.irAte(grupo);
  }

  return (
    <Tela
      titulo={`${DIAS[diaDaSemana(hoje)]}, ${diaPorExtenso(hoje).replace(/ de \d{4}$/, '')}`}
      apoio={ficha.data?.nome}
      apoioAntes
      rolagem={rolagem}
      acao={
        <Botao
          tipo="cheio"
          rotulo="Registrar cuidado"
          icone="registrar"
          aoTocar={() => roteador.push('/registrar')}
          testID="hoje-acao"
        />
      }
    >
      <Alergias paciente={paciente.id} />
      <NaoEnviados paciente={paciente.id} fuso={fuso} />
      <Estado consulta={consulta} fuso={fuso} vazio={{ quando: () => false, titulo: '', frase: '' }}>
        {(dados: DosesDoDia) => {
          const deHoje = dados.doses.map(marcar);
          const faltando = semRegistro(daVespera, deHoje, agora);
          return (
          <View style={width >= LARGURA_DE_DUAS_COLUNAS ? estilo.duasColunas : estilo.pilha}>
            <View style={[[...(ontem.data?.doses ?? []), ...dados.doses].some(temConflito) ? estilo.pilhaComConflito : estilo.pilhaJunta, width >= LARGURA_DE_DUAS_COLUNAS ? estilo.principal : null]}>
              <BlocoDoPlantao plantao={plantao.data} paciente={paciente} hoje={hoje} />
              <SemRegistro naFila={[...daVespera, ...deHoje]} doses={faltando} vespera={ontem} fuso={fuso} hoje={hoje} aoRegistrar={registrar} />
              <Conflitos doses={[...(ontem.data?.doses ?? []), ...dados.doses]} fuso={fuso} hoje={hoje} aoVer={verRegistros} />
              <ProximaDose
                doses={deHoje}
                fuso={fuso}
                agora={agora}
                comAviso={faltando.length > 0}
                aoRegistrar={registrar}
              />
              {paradosRecentes.map((remedio) => (
                <LinhaDoParado
                  key={remedio.id}
                  remedio={remedio}
                  fuso={fuso}
                  hoje={hoje}
                  aoTocar={() => roteador.push(`/remedios/${encodeURIComponent(remedio.id)}`)}
                />
              ))}
              <ConviteDosAvisos agora={agora} />
              {dados.doses.length > 0 ? <PortaComprimidos doses={deHoje} aoEscolher={irPara} /> : null}
            </View>
            {daVespera.length + dados.doses.length + dados.se_necessario.length > 0 ? (
              <View style={[estilo.pilha, width >= LARGURA_DE_DUAS_COLUNAS ? estilo.lateral : null]}>
                <GrupoDeDoses rotulo="Ontem, sem registro" doses={daVespera.filter(({ envio }) => !envio)} fuso={fuso} deOntem aoRegistrar={registrar} />
                <GrupoDeDoses rotulo="Ontem" doses={daVespera.filter(({ envio }) => envio)} fuso={fuso} deOntem aoRegistrar={registrar} />
                {dados.doses.length > 0 ? (
                  <View>
                    <Texto papel="titulo" forte>
                      Doses de hoje
                    </Texto>
                    {PERIODOS.map(({ id, rotulo }) => (
                      <GrupoDeDoses
                        key={id}
                        rotulo={rotulo}
                        doses={dosesDoPeriodo(deHoje, id, fuso)}
                        fuso={fuso}
                        aoRegistrar={registrar}
                        registrar={(grupo) => {
                          grupos.current[id] = grupo;
                        }}
                      />
                    ))}
                  </View>
                ) : null}
                <SeNecessario doses={dados.se_necessario} paciente={paciente.id} fuso={fuso} aoRegistrar={registrar} />
              </View>
            ) : null}
          </View>
          );
        }}
      </Estado>
      {folha ? (
        <FolhaDeDose
          dose={doseAtual(folha.dose, doses.data, ontem.data)}
          aberta={folha.aberta}
          aoFechar={() => setFolha({ ...folha, aberta: false })}
        />
      ) : null}
      {conflito ? (
        <Conflito
          dose={conflito.dose}
          registros={registrosAtuais(conflito.dose, [ontem.data, doses.data], fuso)}
          aberta={conflito.aberta}
          aoFechar={() => setConflito({ ...conflito, aberta: false })}
        />
      ) : null}
    </Tela>
  );
}

// A tela mostra os dois dias. Sem dado, o TanStack diz 0.
function maisAntigo(...lidas: { dataUpdatedAt: number }[]): number {
  return Math.min(...lidas.map(({ dataUpdatedAt }) => dataUpdatedAt || Infinity));
}

type AoRegistrar = (dose: DoseParaRegistrar) => void;

// A mesma dose na última consulta. Com a folha aberta na meia-noite, ela passa para a lista da véspera.
function doseAtual(escolhida: DoseParaRegistrar, dados?: DosesDoDia, vespera?: DosesDoDia): DoseParaRegistrar {
  const atual =
    'prevista_para' in escolhida
      ? [...(dados?.doses ?? []), ...(vespera?.doses ?? [])].find(
          (dose) => dose.prescricao_id === escolhida.prescricao_id && dose.prevista_para === escolhida.prevista_para,
        )
      : dados?.se_necessario.find((dose) => dose.prescricao_id === escolhida.prescricao_id);
  return atual ?? escolhida;
}

// Dose que saiu da lista do próprio dia fica sem relatos, e a folha diz que o conflito terminou.
function registrosAtuais(escolhida: Dose, dias: (DosesDoDia | undefined)[], fuso: string): Dose['registros'] {
  const doDia = dias.find((dados) => dados?.dia === diaEHora(escolhida.prevista_para, fuso).dia);
  if (!doDia) return escolhida.registros;
  const atual = doDia.doses.find(
    (dose) => dose.prescricao_id === escolhida.prescricao_id && dose.prevista_para === escolhida.prevista_para,
  );
  return atual?.registros ?? [];
}

// A dose com o registro que está neste aparelho, e que a consulta ainda não traz.
type DoseNaTela = Dose & { envio?: EnvioNaFila };

// O resultado registrado aqui já vale na tela: com a dose ainda como atrasada, alguém daria outra.
function comEnvio(dose: Dose, pendentes: EnvioNaFila[], paciente: string): DoseNaTela {
  const envio = envioDaDose(pendentes, dose, paciente);
  // No servidor, a dada vence a recusa. Com a dose já dada, o relato de lá diz mais que o daqui.
  const servidorSabe = dose.situacao === 'dada' || dose.registros.some(({ id }) => id === envio?.id);
  return envio && !servidorSabe ? { ...dose, situacao: corpoDaDose(envio).resultado, envio } : dose;
}

function fraseDoEnvio({ gravado }: EnvioNaFila): string {
  return gravado ? 'Já registrada. Falta atualizar a tela' : 'Registrada neste aparelho, falta enviar';
}

function temConflito(dose: Dose): boolean {
  return dose.registros.some(conflitoAberto);
}

interface BlocoDoPlantaoProps {
  // undefined quando a consulta falhou; null sem ninguém de plantão.
  plantao: Plantao | null | undefined;
  paciente: { id: string; papel: string; fuso: string };
  hoje: string;
}

function BlocoDoPlantao({ plantao, paciente, hoje }: BlocoDoPlantaoProps) {
  const consultas = useQueryClient();
  const mostraRecado = usarRecado();
  const eu = usarSessao().eu?.usuario.id;
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string>();
  const [turno, setTurno] = useState<TurnoAnterior | null>(null);
  const meu = plantao != null && plantao.cuidadora.id === eu;
  // A resposta pode se perder com o plantão já assumido: aí a consulta seguinte desmente o erro.
  if (meu && erro) setErro(undefined);

  async function assumir(): Promise<void> {
    if (ocupado) return;
    setOcupado(true);
    setErro(undefined);
    try {
      const rota = `/api/pacientes/${encodeURIComponent(paciente.id)}/plantao/assumir`;
      const { plantao: novo, turno_anterior } = await pedir<PlantaoAssumido>('POST', rota);
      // Uma consulta que já estava em curso traria o plantão antigo de volta.
      await consultas.cancelQueries({ queryKey: [paciente.id, 'plantao'] });
      consultas.setQueryData([paciente.id, 'plantao'], novo);
      if (turno_anterior) setTurno(turno_anterior);
      else mostraRecado('Você está de plantão');
    } catch (falha) {
      setErro(
        falha instanceof SemRede
          ? 'Sem resposta do servidor. Confira a internet e tente de novo.'
          : 'Não deu para assumir o plantão. Tente de novo.',
      );
    } finally {
      setOcupado(false);
    }
  }

  const quem =
    plantao === undefined
      ? 'Não deu para ver quem está de plantão'
      : plantao === null
        ? 'Ninguém está de plantão'
        : meu
          ? 'Você está de plantão'
          : `${plantao.cuidadora.nome} está de plantão`;
  const inicio = plantao ? diaEHora(plantao.inicio, paciente.fuso) : null;

  return (
    <View testID="hoje-plantao">
      <View style={estilo.plantao}>
        <View style={estilo.flexivel}>
          <Texto papel="base" forte>
            {quem}
          </Texto>
          {inicio ? (
            <Texto papel="menor" cor="texto-2">
              {`desde ${diaDoInicio(inicio.dia, hoje)}${horaCurta(inicio.hora)}`}
            </Texto>
          ) : null}
        </View>
        {paciente.papel === 'cuidadora' && plantao !== undefined && !meu ? (
          <Botao rotulo="Assumir plantão" aoTocar={() => void assumir()} ocupado={ocupado} testID="hoje-assumir" />
        ) : null}
      </View>
      <RegiaoViva urgente>
        {erro ? (
          <Texto papel="menor" cor="vermelha">
            {erro}
          </Texto>
        ) : null}
      </RegiaoViva>
      <Folha aberta={turno !== null} titulo="Você está de plantão" aoFechar={() => setTurno(null)}>
        {turno ? <ResumoDoTurno turno={turno} aoFechar={() => setTurno(null)} /> : null}
      </Folha>
    </View>
  );
}

function diaDoInicio(dia: string, hoje: string): string {
  if (dia === hoje) return '';
  if (dia === somarDias(hoje, -1)) return 'ontem, ';
  return `${diaPorExtenso(dia).replace(/ de \d{4}$/, '')}, `;
}

function ResumoDoTurno({ turno, aoFechar }: { turno: TurnoAnterior; aoFechar: () => void }) {
  const pares = resumoDoTurno(turno.registros);
  const nome = turno.plantao.cuidadora.nome;
  return (
    <View style={estilo.pilha}>
      <Texto papel="base">
        {pares.length > 0 ? `O turno de ${nome} teve:` : `O turno de ${nome} não teve registro.`}
      </Texto>
      <Ficha pares={pares} />
      <Botao tipo="cheio" rotulo="Entendi" aoTocar={aoFechar} />
    </View>
  );
}

// A atrasada vem antes da que pede conferência ou é da véspera.
function semRegistro(daVespera: DoseNaTela[], deHoje: DoseNaTela[], agora: string): Dose[] {
  const vencidas = [...daVespera.filter(({ envio }) => !envio), ...deHoje.filter((dose) => jaVenceu(dose, agora))];
  const atrasada = (dose: Dose) => dose.situacao === 'atrasada';
  return [...vencidas.filter(atrasada), ...vencidas.filter((dose) => !atrasada(dose))];
}

// No servidor, `conferir_antes` vence `atrasada`. Com a hora vencida, a dose não é a próxima.
function jaVenceu({ situacao, prevista_para }: Dose, agora: string): boolean {
  return situacao === 'atrasada' || (situacao === 'conferir_antes' && Date.parse(prevista_para) < Date.parse(agora));
}

type LeituraDaVespera = { data: unknown; failureCount: number; fetchStatus: string };

// Sem a véspera lida, a tela não pode dizer que não há atraso.
function fraseSemAviso({ data, failureCount, fetchStatus }: LeituraDaVespera): string {
  if (data !== undefined) return 'Nenhuma dose atrasada';
  return failureCount > 0 || fetchStatus !== 'fetching' ? 'Não deu para ver as doses de ontem' : 'Conferindo as doses de ontem';
}

interface SemRegistroProps {
  doses: Dose[];
  // As que têm registro neste aparelho saem do aviso, e a pessoa precisa saber quais são.
  naFila: DoseNaTela[];
  vespera: LeituraDaVespera;
  fuso: string;
  hoje: string;
  aoRegistrar: AoRegistrar;
}

// Um aviso só: a lista mostra todas, e a primeira dobra continua com a próxima dose.
function SemRegistro({ doses, naFila, vespera, fuso, hoje, aoRegistrar }: SemRegistroProps) {
  const [primeira, ...outras] = doses;
  const [uma, varias] = outras.every((dose) => dose.situacao === 'atrasada') ? ['atrasada', 'atrasadas'] : ['sem registro', 'sem registro'];
  const mais =
    outras.length === 0
      ? ''
      : outras.length === 1
        ? ` Outra dose também está ${uma}.`
        : ` Outras ${outras.length} doses também estão ${varias}.`;
  const conferir = primeira?.situacao === 'conferir_antes' ? ` ${explicacaoDeConferir(primeira, eOntem(primeira, fuso, hoje))}` : '';
  return (
    <View testID="hoje-atrasadas">
      {primeira ? (
        <Aviso
          tipo="atraso"
          titulo={`${primeira.situacao === 'atrasada' ? 'Dose atrasada' : 'Dose sem registro'}: ${primeira.remedio_nome}`}
          acao={{ rotulo: 'Registrar dose', aoTocar: () => aoRegistrar(primeira) }}
        >
          {`Era ${eOntem(primeira, fuso, hoje) ? 'ontem, ' : ''}às ${horaDaDose(primeira, fuso)}. ${quantidadeDaDose(primeira)}.${conferir}${mais}`}
        </Aviso>
      ) : (
        <Texto papel="menor" cor="texto-2">
          {fraseSemAviso(vespera)}
        </Texto>
      )}
      {naFila.map((dose) =>
        // No envio em curso não há o que avisar: a linha apareceria e sumiria em seguida.
        dose.envio?.situacao === 'pendente' ? (
          <Texto key={dose.envio.id} papel="menor">
            {`${dose.remedio_nome}, ${eOntem(dose, fuso, hoje) ? 'ontem, ' : ''}às ${horaDaDose(dose, fuso)}. ${fraseDoEnvio(dose.envio)}.`}
          </Texto>
        ) : null,
      )}
    </View>
  );
}

interface ConflitosProps {
  doses: Dose[];
  fuso: string;
  hoje: string;
  aoVer: (dose: Dose) => void;
}

// Duas linhas por dose: com a atrasada e a próxima, é o que cabe na primeira dobra em 320 x 700.
function Conflitos({ doses, fuso, hoje, aoVer }: ConflitosProps) {
  const comConflito = doses.filter(temConflito);
  if (comConflito.length === 0) return null;
  return (
    <View testID="hoje-conflito" style={estilo.conflitos}>
      {comConflito.map((dose) => (
        <AvisoDeConflito
          key={`${dose.prescricao_id}/${dose.prevista_para}`}
          dose={dose}
          deOntem={eOntem(dose, fuso, hoje)}
          aoVer={() => aoVer(dose)}
        />
      ))}
    </View>
  );
}

function AvisoDeConflito({ dose, deOntem, aoVer }: { dose: Dose; deOntem: boolean; aoVer: () => void }) {
  const { cores } = usarTema();
  const foco = usarFoco();
  const abertos = dose.registros.filter(conflitoAberto).length;
  const frase = `${dose.remedio_nome}${deOntem ? ', dose de ontem,' : ''} tem ${abertos === 1 ? 'dois' : abertos + 1} registros.`;
  return (
    <Pressable
      role="button"
      aria-label={`${frase} Ver registros`}
      onPress={aoVer}
      onFocus={foco.onFocus}
      onBlur={foco.onBlur}
      style={[estilo.conflito, { backgroundColor: cores.marca }, foco.contorno]}
    >
      <Texto papel="menor" cor="sobre-marca">
        {frase} <Text style={estilo.verRegistros}>Ver registros</Text>
      </Texto>
    </Pressable>
  );
}

interface ProximaDoseProps {
  // Só as de hoje: a da véspera não é próxima.
  doses: Dose[];
  fuso: string;
  agora: string;
  comAviso: boolean;
  aoRegistrar: AoRegistrar;
}

// Todas as doses do próximo horário: o aviso do aparelho chega um por horário, e não um por remédio.
function ProximaDose({ doses, fuso, agora, comAviso, aoRegistrar }: ProximaDoseProps) {
  const { cores } = usarTema();
  const porDar = doses.filter((dose) => (dose.situacao === 'pendente' || dose.situacao === 'conferir_antes') && !jaVenceu(dose, agora));
  const proximas = porDar.filter((dose) => Date.parse(dose.prevista_para) === Date.parse(porDar[0].prevista_para));
  const falta = doses.some((dose) => jaVenceu(dose, agora));
  return (
    <View
      testID="hoje-proxima-dose"
      style={[estilo.dose, { backgroundColor: cores.superficie, borderColor: cores.linha }]}
    >
      {doses.length === 0 ? (
        <View testID="hoje-sem-dose">
          <Texto papel="titulo" forte>
            Nenhuma dose hoje
          </Texto>
          <Texto papel="base">Os remédios ativos não têm horário para hoje.</Texto>
        </View>
      ) : proximas.length > 0 ? (
        <>
          <Texto papel="base">
            {`${proximas.length === 1 ? 'Próxima dose' : `Próximas ${proximas.length} doses`} às ${horaDaDose(proximas[0], fuso)}`}
          </Texto>
          {proximas.map((dose, indice) => (
            <View
              key={dose.prescricao_id}
              role="group"
              aria-label={dose.remedio_nome}
              style={indice > 0 ? estilo.outraDose : null}
            >
              <DoseADar dose={dose} />
              {/* Com o aviso de falta de registro, o botão fica no aviso dela: os dois não cabem na primeira dobra. */}
              {comAviso ? null : (
                <View style={estilo.registrar}>
                  <Botao rotulo="Registrar dose" aoTocar={() => aoRegistrar(dose)} />
                </View>
              )}
            </View>
          ))}
        </>
      ) : (
        <Texto papel="base" forte>
          {falta ? 'Nenhuma outra dose hoje' : 'Todas as doses de hoje têm registro'}
        </Texto>
      )}
    </View>
  );
}

function DoseADar({ dose }: { dose: Dose }) {
  const { cores } = usarTema();
  return (
    <>
      <Texto papel="titulo" forte>
        {dose.remedio_nome}
      </Texto>
      <Texto papel="base">{quantidadeDaDose(dose)}</Texto>
      {dose.situacao === 'conferir_antes' ? (
        <View style={[estilo.conferir, { backgroundColor: cores.marca }]}>
          <Icone nome="conflito" cor="sobre-marca" />
          <View style={estilo.flexivel}>
            <Texto papel="base" cor="sobre-marca" forte>
              Conferir antes de dar
            </Texto>
            <Texto papel="menor" cor="sobre-marca">
              {conferirPorParada(dose) ? fraseDaParada(false) : 'Chegou um registro de antes da mudança de dose ou horário.'}
            </Texto>
          </View>
        </View>
      ) : null}
      {dose.tipo === 'variavel' && dose.orientacao ? (
        <Texto papel="menor" cor="texto-2">
          {dose.orientacao}
        </Texto>
      ) : null}
    </>
  );
}

// Informação, não alarme: sem a cor da marca nem vermelho. Quem parou fica na frente, e o prazo tira a linha.
function LinhaDoParado({ remedio, fuso, hoje, aoTocar }: { remedio: RemedioParado; fuso: string; hoje: string; aoTocar: () => void }) {
  const { cores } = usarTema();
  const foco = usarFoco();
  const quando = quandoParou(remedio.parada, { fuso, hoje });
  const quem = `${quando.charAt(0).toUpperCase()}${quando.slice(1)}, por ${remedio.parada.autor.nome}`;
  return (
    <Pressable
      testID="hoje-parado"
      role="button"
      aria-label={`${remedio.nome} parou de ser usado. ${quem}`}
      onPress={aoTocar}
      onFocus={foco.onFocus}
      onBlur={foco.onBlur}
      style={[estilo.parado, { borderBottomColor: cores.linha }, foco.contorno]}
    >
      <View style={estilo.flexivel}>
        <Texto papel="base" forte>
          {`${remedio.nome} parou de ser usado`}
        </Texto>
        <Texto papel="menor" cor="texto-2">
          {quem}
        </Texto>
      </View>
      <Icone nome="proximo" cor="texto-2" />
    </Pressable>
  );
}

interface GrupoDeDosesProps {
  rotulo: string;
  doses: DoseNaTela[];
  fuso: string;
  aoRegistrar: AoRegistrar;
  deOntem?: boolean;
  registrar?: (grupo: View | null) => void;
}

function GrupoDeDoses({ rotulo, doses, fuso, deOntem = false, aoRegistrar, registrar }: GrupoDeDosesProps) {
  if (doses.length === 0) return null;
  return (
    <View
      ref={registrar}
      role="group"
      aria-label={rotulo}
      // Só na web, para receber o foco do porta-comprimidos sem entrar na ordem do Tab.
      {...(Platform.OS === 'web' ? { tabIndex: -1 as const } : {})}
      style={estilo.grupo}
    >
      <Texto papel="menor" cor="texto-2" forte>
        {rotulo}
      </Texto>
      {doses.map((dose) => (
        <LinhaDaDose key={`${dose.prescricao_id}/${dose.prevista_para}`} dose={dose} fuso={fuso} deOntem={deOntem} aoTocar={() => aoRegistrar(dose)} />
      ))}
    </View>
  );
}

const SINAL: Partial<Record<Dose['situacao'], { icone: NomeIcone; cor: NomeCor }>> = {
  dada: { icone: 'marcado', cor: 'caneta' },
  recusada: { icone: 'anulado', cor: 'texto-2' },
  nao_dada: { icone: 'anulado', cor: 'texto-2' },
  atrasada: { icone: 'doseAtrasada', cor: 'vermelha' },
  conferir_antes: { icone: 'conflito', cor: 'texto' },
};

const NA_FILA = { icone: 'hora', cor: 'texto-2' } as const;

function LinhaDaDose({ dose, fuso, deOntem, aoTocar }: { dose: DoseNaTela; fuso: string; deOntem: boolean; aoTocar: () => void }) {
  const { cores } = usarTema();
  const foco = usarFoco();
  const conferir = pedeConferencia(dose);
  const sinal = dose.envio ? NA_FILA : conferir ? SINAL.conferir_antes : SINAL[dose.situacao];
  const empilha = usarLetraGrande();
  const nome = (
    <View style={[estilo.flexivel, empilha ? estilo.linhaInteira : null]}>
      <Texto papel="base">{dose.remedio_nome}</Texto>
      <Texto papel="menor" cor={dose.situacao === 'atrasada' ? 'vermelha' : 'texto-2'}>
        {situacaoDaDose(dose, fuso, deOntem)}
      </Texto>
    </View>
  );
  return (
    <Pressable
      role="button"
      aria-label={`Registrar dose: ${horaDaDose(dose, fuso)}, ${dose.remedio_nome}. ${situacaoDaDose(dose, fuso, deOntem)}`}
      onPress={aoTocar}
      onFocus={foco.onFocus}
      onBlur={foco.onBlur}
      style={[estilo.linha, empilha ? estilo.quebra : null, { borderBottomColor: cores.linha }, foco.contorno]}
    >
      <View style={[estilo.hora, empilha ? estilo.cresce : null]}>
        <Texto papel="base" forte>
          {horaDaDose(dose, fuso)}
        </Texto>
      </View>
      {empilha ? null : nome}
      {sinal ? <Icone nome={sinal.icone} cor={sinal.cor} /> : null}
      <Icone nome="proximo" cor="texto-2" />
      {empilha ? nome : null}
    </Pressable>
  );
}

function SeNecessario({ doses, paciente, fuso, aoRegistrar }: { doses: DoseSeNecessario[]; paciente: string; fuso: string; aoRegistrar: AoRegistrar }) {
  const { cores } = usarTema();
  const { pendentes } = usarFila();
  if (doses.length === 0) return null;
  return (
    <View>
      <Texto papel="titulo" forte>
        Só se necessário
      </Texto>
      {doses.map((dose) => (
        <View
          key={dose.prescricao_id}
          role="group"
          aria-label={dose.remedio_nome}
          style={[estilo.seNecessario, { borderBottomColor: cores.linha }]}
        >
          <View>
            <Texto papel="base">{`${dose.remedio_nome}, ${quantidadeDaDose(dose)}`}</Texto>
            <Texto papel="menor" cor="texto-2">
              {fraseDaUltimaDose(dose, fuso)}
            </Texto>
            <EnvioDaSeNecessario envio={envioDaDose(pendentes, dose, paciente)} fuso={fuso} />
          </View>
          <Botao rotulo="Registrar dose" aoTocar={() => aoRegistrar(dose)} />
        </View>
      ))}
    </View>
  );
}

// Sem horário previsto, a hora diz qual dose é.
function EnvioDaSeNecessario({ envio, fuso }: { envio: EnvioNaFila | undefined; fuso: string }) {
  if (!envio) return null;
  const { resultado, ocorrido_em } = corpoDaDose(envio);
  return <Texto papel="menor">{`${fraseDoEnvio(envio)}: dose ${RESULTADO[resultado]}, ${diaEHoraPorExtenso(ocorrido_em, fuso)}`}</Texto>;
}

// Só diz que falta o registro. Se a dose ainda deve ser dada, quem decide é a equipe.
function aindaFaltaRegistro({ situacao, prevista_para }: Dose, agora: string): boolean {
  const falta = situacao === 'atrasada' || situacao === 'pendente' || situacao === 'conferir_antes';
  return falta && Date.parse(agora) - Date.parse(prevista_para) <= PRAZO_DA_VESPERA_MS;
}

function eOntem(dose: Dose, fuso: string, hoje: string): boolean {
  return diaEHora(dose.prevista_para, fuso).dia < hoje;
}

function horaDaDose(dose: Dose, fuso: string): string {
  return horaCurta(diaEHora(dose.prevista_para, fuso).hora);
}

const FEITO: Partial<Record<Dose['situacao'], string>> = {
  dada: 'Dada por',
  recusada: 'Recusada, com',
  nao_dada: 'Não dada, por',
};

// A dose de ontem só espera o registro: a tela não diz que ela deve ser dada.
function fraseDeConferir(deOntem: boolean): string {
  return `Conferir antes de ${deOntem ? 'registrar' : 'dar'}`;
}

function explicacaoDeConferir(dose: Dose, deOntem: boolean): string {
  return conferirPorParada(dose) ? fraseDaParada(deOntem) : `${fraseDeConferir(deOntem)}.`;
}

function situacaoDaDose(dose: DoseNaTela, fuso: string, deOntem: boolean): string {
  if (dose.envio) return fraseDoEnvio(dose.envio);
  if (dose.situacao === 'atrasada') return `Atrasada. ${quantidadeDaDose(dose)}`;
  if (dose.situacao === 'conferir_antes') return `${fraseDeConferir(deOntem)}. ${quantidadeDaDose(dose)}`;
  const feito = FEITO[dose.situacao];
  if (!feito) return quantidadeDaDose(dose);
  if (pedeConferencia(dose)) return 'Dois registros da mesma dose: conferir';
  const valido = relatoValido(dose);
  if (!valido) return feito.replace(/,? (por|com)$/, '');
  return `${feito} ${valido.autor.nome} às ${horaCurta(diaEHora(valido.ocorrido_em, fuso).hora)}`;
}

// A recusada pode ser de qualquer dia já lido. Sem a prescrição na memória, a tela diz só a hora.
function oQueFoiRecusado(consultas: QueryClient, paciente: string, envio: EnvioNaFila): string {
  if (!envio.rota.endsWith('/doses')) return 'Cuidado';
  const { prescricao_id } = corpoDaDose(envio);
  const nome = consultas
    .getQueriesData<DosesDoDia>({ queryKey: [paciente, 'doses'] })
    .flatMap(([, dados]) => (dados ? [...dados.doses, ...dados.se_necessario] : []))
    .find((dose) => dose.prescricao_id === prescricao_id)?.remedio_nome;
  return nome ? `${nome}, dose` : 'Dose';
}

function NaoEnviados({ paciente, fuso }: { paciente: string; fuso: string }) {
  const consultas = useQueryClient();
  const fila = usarFila();
  const mostraRecado = usarRecado();
  const atual = useRef(fila);
  useEffect(() => {
    atual.current = fila;
  }, [fila]);
  const [descartando, setDescartando] = useState<EnvioNaFila | null>(null);
  const pendentes = fila.pendentes.filter((envio) => envio.situacao === 'pendente');
  // O que o servidor já aceitou espera só a tela reler as doses. Dizer que não foi enviado levaria a dose repetida.
  const porEnviar = pendentes.filter((envio) => !envio.gravado).length;
  const recusados = fila.pendentes.filter((envio) => envio.situacao === 'recusado');

  async function tentar(): Promise<void> {
    await fila.repetir();
    const restam = atual.current.pendentes.filter((envio) => envio.situacao === 'pendente');
    if (restam.some((envio) => !envio.gravado)) mostraRecado('Ainda não deu para enviar. O registro está guardado.', 'atraso');
    // Nada falhou para a pessoa refazer: se a conta fecha, este recado não aparece.
    else if (restam.length > 0) mostraRecado('Ainda não deu para atualizar a tela. O registro já foi enviado.', 'andamento');
  }

  return (
    <>
      <RegiaoViva>
        {pendentes.length > 0 ? (
          <View testID="hoje-nao-enviado" style={estilo.aviso}>
            <Aviso
              tipo="marca"
              titulo={
                porEnviar === 0
                  ? 'Já enviado. A tela ainda não atualizou.'
                  : `Não enviado: ${porEnviar === 1 ? '1 registro' : `${porEnviar} registros`}`
              }
              acao={{ rotulo: 'Tentar agora', aoTocar: () => void tentar() }}
            >
              {porEnviar === 0
                ? 'Não registre de novo. O app atualiza quando a internet voltar.'
                : 'Está guardado neste aparelho. O app envia quando a internet voltar.'}
            </Aviso>
          </View>
        ) : null}
        {recusados.length > 0 ? (
          <View testID="hoje-recusado" style={estilo.aviso}>
            <Aviso
              tipo="marca"
              titulo={`O servidor não aceitou ${recusados.length === 1 ? '1 registro' : `${recusados.length} registros`}`}
              acao={{ rotulo: 'Ver o registro', aoTocar: () => setDescartando(recusados[0]) }}
            >
              Tentar de novo não resolve.
            </Aviso>
          </View>
        ) : null}
      </RegiaoViva>
      <Folha aberta={descartando !== null} titulo="Registro não aceito" aoFechar={() => setDescartando(null)}>
        {descartando ? (
          <View style={estilo.pilha}>
            <Texto papel="base">
              {`${oQueFoiRecusado(consultas, paciente, descartando)} de ${diaEHoraPorExtenso(descartando.feitoEm, fuso)}. Se ainda faltar na linha do tempo, registre de novo.`}
            </Texto>
            <Botao
              rotulo="Tirar da lista"
              aoTocar={() => {
                fila.descartar(descartando.id);
                setDescartando(null);
              }}
            />
          </View>
        ) : null}
      </Folha>
    </>
  );
}

const estilo = StyleSheet.create({
  pilha: {
    gap: tokens.espaco[6],
  },
  pilhaJunta: {
    gap: tokens.espaco[4],
  },
  pilhaComConflito: {
    gap: tokens.espaco[2],
  },
  conflitos: {
    gap: tokens.espaco[2],
  },
  conflito: {
    minHeight: tokens.medida.alvoToque,
    justifyContent: 'center',
    paddingVertical: tokens.espaco[1],
    paddingHorizontal: tokens.espaco[2],
    borderRadius: tokens.raio.controle,
  },
  verRegistros: {
    fontFamily: 'RedditSans_700Bold',
    textDecorationLine: 'underline',
  },
  duasColunas: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: tokens.espaco[12],
  },
  principal: {
    flex: 1,
    minWidth: 0,
  },
  lateral: {
    width: 360,
  },
  plantao: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.espaco[3],
  },
  flexivel: {
    flexShrink: 1,
    flexGrow: 1,
    minWidth: 0,
  },
  dose: {
    borderWidth: 1,
    borderRadius: tokens.raio.controle,
    padding: tokens.espaco[4],
  },
  outraDose: {
    marginTop: tokens.espaco[3],
  },
  registrar: {
    marginTop: tokens.espaco[3],
  },
  seNecessario: {
    gap: tokens.espaco[3],
    paddingVertical: tokens.espaco[3],
    borderBottomWidth: 1,
  },
  parado: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: tokens.espaco[2],
    minHeight: tokens.medida.alvoToque,
    paddingVertical: tokens.espaco[2],
    borderBottomWidth: 1,
  },
  conferir: {
    flexDirection: 'row',
    gap: tokens.espaco[2],
    marginTop: tokens.espaco[2],
    padding: tokens.espaco[3],
    borderRadius: tokens.raio.controle,
  },
  grupo: {
    marginTop: tokens.espaco[4],
  },
  linha: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: tokens.espaco[2],
    minHeight: 56,
    paddingVertical: tokens.espaco[2],
    borderBottomWidth: 1,
  },
  quebra: {
    flexWrap: 'wrap',
  },
  cresce: {
    flexGrow: 1,
  },
  linhaInteira: {
    flexBasis: '100%',
  },
  hora: {
    minWidth: 60,
  },
  aviso: {
    marginBottom: tokens.espaco[4],
  },
});
