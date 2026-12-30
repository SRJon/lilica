import { useEffect, useRef, useState, type RefObject } from 'react';
import { Keyboard, Platform, StyleSheet, View, type TextInput } from 'react-native';
import { FalhaDaApi, SemRede, usarPaciente } from '../api/cliente';
import { enviar, usarFila, type EnvioNaFila } from '../api/fila';
import type { components } from '../api/tipos';
import { novoId } from '../api/uuid';
import { Aviso } from '../componentes/Aviso';
import { Botao } from '../componentes/Botao';
import { Campo } from '../componentes/Campo';
import { focarTrecho } from '../componentes/foco';
import { Folha } from '../componentes/Folha';
import { Hora } from '../componentes/Hora';
import { motivoDeNaoLer } from '../componentes/Numero';
import { Radio, type FocoDoRadio } from '../componentes/Radio';
import { usarRecado } from '../componentes/Recado';
import { RegiaoViva } from '../componentes/RegiaoViva';
import { Texto } from '../componentes/Texto';
import { compararQuantidade, lerQuantidade } from '../formato/quantidade';
import { quantidadeDaDose, relatoValido, RESULTADO } from '../formato/registro';
import { diaEHora, diaEHoraPorExtenso, horaCurta, instanteDe, somarDias } from '../formato/tempo';
import { tokens } from '../tema/tokens';
import { corpoDaDose, envioDaDose, rotaDasDoses } from './envioDaDose';
import { conferirPorParada } from './parada';

type DoseDoDia = components['schemas']['DoseDoDia'];
type DoseSeNecessario = components['schemas']['DoseSeNecessario'];
type EnvioDeDose = components['schemas']['EnvioDeDose'];
type EnvioDeSinalVital = components['schemas']['EnvioDeSinalVital'];
type Resultado = components['schemas']['ResultadoDaDose'];
type Confirmacao = EnvioDeDose['confirmacoes'][number];

export type DoseParaRegistrar = DoseDoDia | DoseSeNecessario;

export interface FolhaDeDoseProps {
  dose: DoseParaRegistrar;
  aberta: boolean;
  aoFechar: () => void;
}

type Abertura = { dia: string; hora: string };

type Campos = {
  resultado: Resultado;
  quantidade: string;
  local: string | null;
  outroLocal: string;
  motivo: string;
  hora: string;
  glicemia: string;
};
type Alvo = 'dose' | 'glicemia';
type Desfecho = Awaited<ReturnType<typeof enviar>>;
type ComErro = 'glicemia' | 'quantidade' | 'local' | 'outroLocal' | 'motivo' | 'hora';
type Erros = Partial<Record<ComErro, string>>;
type Falha = { titulo: string; frase: string; confirma?: { rotulo: string; codigo: Confirmacao } };
type CorpoDaDose = Omit<EnvioDeDose, 'id' | 'confirmacoes'>;
type CorpoDaGlicemia = Omit<EnvioDeSinalVital, 'id'>;
type Refs = {
  resultado: RefObject<FocoDoRadio | null>;
  local: RefObject<FocoDoRadio | null>;
} & Record<Exclude<ComErro, 'local'>, RefObject<TextInput | null>>;

// Na ordem da tela, para o foco ir ao primeiro.
const ORDEM: ComErro[] = ['glicemia', 'quantidade', 'local', 'outroLocal', 'motivo', 'hora'];
const TOLERANCIA_MS = 5 * 60_000;
// A dose da meia-noite pode ser dada antes da virada. Longe do horário, a hora de ontem é engano.
const ANTES_DA_VIRADA_MS = 2 * 60 * 60_000;
const TAMANHO_DO_LOCAL = 100;
const TAMANHO_DO_MOTIVO = 500;
const OUTRO = 'outro';
const LOCAIS = ['Abdômen', 'Coxa', 'Braço']
  .flatMap((parte) => [`${parte}, lado esquerdo`, `${parte}, lado direito`])
  .map((local) => ({ valor: local, rotulo: local }))
  .concat({ valor: OUTRO, rotulo: 'Outro local' });
const RESULTADOS: { valor: Resultado; rotulo: string }[] = [
  { valor: 'dada', rotulo: 'Dada' },
  { valor: 'recusada', rotulo: 'Recusada' },
  { valor: 'nao_dada', rotulo: 'Não dada' },
];
const EM_UNIDADE = { comprimido: 'comprimidos', gota: 'gotas', ml: 'ml', ui: 'UI' };
// O foco por código: na web pede tabIndex, e no Android, elemento acessível.
const RECEBE_FOCO = Platform.OS === 'web' ? ({ tabIndex: -1 } as const) : { accessible: true };
const RECUSA_DO_CAMPO = 'O servidor não aceitou este valor. Confira e salve de novo.';
const FRASE_DA_GLICEMIA: Record<Desfecho, string> = {
  gravado: 'Glicemia registrada.',
  pendente: 'Glicemia guardada neste aparelho, para enviar depois.',
};

export function FolhaDeDose({ dose, aberta, aoFechar }: FolhaDeDoseProps) {
  // Com o envio em curso a folha não fecha: o servidor pode pedir uma confirmação, e ela se perderia.
  const [enviando, setEnviando] = useState(false);
  const [quisFechar, setQuisFechar] = useState(false);
  if (!enviando && quisFechar) setQuisFechar(false);
  if (!aberta && enviando) setEnviando(false);
  const fechar = () => (enviando ? setQuisFechar(true) : aoFechar());
  return (
    <Folha aberta={aberta} titulo={dose.remedio_nome} aoFechar={fechar}>
      {/* Cada abertura é um preenchimento novo, com id novo. */}
      {aberta ? <Preenchimento dose={dose} aoFechar={aoFechar} aoVoltar={fechar} enviando={enviando} aoEnviar={setEnviando} /> : null}
      <RegiaoViva>{quisFechar ? <Texto papel="base">Ainda enviando. Espere o resultado para fechar.</Texto> : null}</RegiaoViva>
    </Folha>
  );
}

interface PreenchimentoProps extends Omit<FolhaDeDoseProps, 'aberta'> {
  // O caminho de quem desiste: espera o envio em curso.
  aoVoltar: () => void;
  enviando: boolean;
  aoEnviar: (enviando: boolean) => void;
}

function Preenchimento({ dose, aoFechar, aoVoltar, enviando, aoEnviar }: PreenchimentoProps) {
  const { id: paciente, fuso } = usarPaciente();
  const mostraRecado = usarRecado();
  const [abertura] = useState(() => diaEHora(new Date().toISOString(), fuso));
  const [campos, setCampos] = useState<Campos>({
    resultado: 'dada',
    quantidade: '',
    local: null,
    outroLocal: '',
    motivo: '',
    // Na dose de dia anterior, a hora de agora quase nunca é a do fato: quem registra escreve.
    hora: diaPrevisto(dose, fuso, abertura.dia) < abertura.dia ? '' : abertura.hora,
    glicemia: '',
  });
  const [erros, setErros] = useState<Erros>({});
  const [falhas, setFalhas] = useState<Partial<Record<Alvo, Falha>>>({});
  const [feitos, setFeitos] = useState<Partial<Record<Alvo, Desfecho>>>({});
  // O instante que foi no envio, para o recado dizer o dia e a hora dele.
  const [ocorrido, setOcorrido] = useState('');
  const [confirmadas, setConfirmadas] = useState<Confirmacao[]>([]);
  const [conferida, setConferida] = useState(false);
  const { vistos, aMaisDe, responder } = usarRespostas(campos.resultado);
  const aMais = aMaisDe.length > 0;
  // O mesmo id em toda tentativa: é ele que impede a dose em dobro no servidor.
  const ids = useRef<Partial<Record<Alvo, string>>>({});
  const { pendentes } = usarFila();
  // Trava síncrona: dois toques no mesmo instante não chegam a enviar duas vezes.
  const travado = useRef(false);
  const montado = useRef(true);
  const refs: Refs = {
    resultado: useRef(null),
    glicemia: useRef(null),
    quantidade: useRef(null),
    local: useRef(null),
    outroLocal: useRef(null),
    motivo: useRef(null),
    hora: useRef(null),
  };

  useEffect(() => {
    montado.current = true;
    return () => {
      montado.current = false;
    };
  }, []);

  // O próprio registro volta na consulta: durante o envio e depois dele, a dose não pergunta mais.
  // Com a pergunta do servidor na tela, só a repetida se cala: relato que chega depois vem na frente.
  const confirma = falhas.dose?.confirma;
  const pergunta =
    enviando || feitos.dose
      ? null
      : (perguntaDaFila(pendentes, dose, paciente, ids.current.dose, vistos, fuso) ??
        perguntaDaDose(dose, vistos, conferida || confirma?.codigo === 'conferir_antes', fuso));
  // O botão da pergunta some ao ser tocado, e o foco precisa de lugar.
  const respondeu = useRef(false);
  useEffect(() => {
    if (pergunta || !respondeu.current) return;
    respondeu.current = false;
    refs.resultado.current?.focus();
  });

  // O que já saiu não muda: a troca feita durante o envio se perderia calada.
  const alterar = (parcial: Partial<Campos>) => {
    if (!travado.current) setCampos((atuais) => ({ ...atuais, ...parcial }));
  };

  async function mandar(alvo: Alvo, corpo: Omit<EnvioDeDose, 'id'> | CorpoDaGlicemia): Promise<Desfecho> {
    const id = (ids.current[alvo] ??= novoId());
    const rota = rotaDe(paciente, alvo);
    // A hora do fato é a que a pessoa reconhece, se o servidor recusar o envio depois.
    return enviar({ id, rota, corpo: { ...corpo, id }, feitoEm: corpo.ocorrido_em });
  }

  async function salvar(confirmacoes: Confirmacao[]): Promise<void> {
    if (travado.current) return;
    const lido = ler(dose, campos, abertura, fuso);
    setErros(lido.erros);
    setConfirmadas(confirmacoes);
    if (!lido.corpo) {
      setFalhas({});
      return focarNoPrimeiro(lido.erros);
    }

    travado.current = true;
    const instante = feitos.dose ? ocorrido : lido.corpo.ocorrido_em;
    setOcorrido(instante);
    // No Android, o toque em salvar não tira o foco do campo.
    if (Platform.OS !== 'web') Keyboard.dismiss();
    aoEnviar(true);
    // O aviso anterior fica até a resposta, porque o botão dele pode ter o foco.
    // Os dois envios saem juntos: a falha de um não segura o outro.
    const [daDose, daGlicemia] = await Promise.allSettled([
      feitos.dose ?? mandar('dose', { ...lido.corpo, ...(aMais ? { a_mais_de: aMaisDe } : {}), confirmacoes }),
      feitos.glicemia ?? (lido.glicemia ? mandar('glicemia', { ...lido.glicemia, ocorrido_em: instante }) : undefined),
    ]);
    travado.current = false;
    receber(daDose, daGlicemia, quandoFoi(instante, fuso));
  }

  function receber(
    daDose: PromiseSettledResult<Desfecho>,
    daGlicemia: PromiseSettledResult<Desfecho | undefined>,
    quando: string,
  ): void {
    const novos = { dose: valorDe(daDose), glicemia: valorDe(daGlicemia) };
    if (novos.dose && daGlicemia.status === 'fulfilled') {
      const naoSaiu = [novos.dose, novos.glicemia].some((desfecho) => desfecho && desfecho !== 'gravado');
      mostraRecado(
        [fraseDaDose(dose, campos, novos.dose, quando, aMais), novos.glicemia && FRASE_DA_GLICEMIA[novos.glicemia]].filter(Boolean).join(' '),
        naoSaiu ? 'atraso' : 'feito',
      );
      if (montado.current) {
        aoEnviar(false);
        aoFechar();
      }
    } else if (montado.current) {
      mostrarFalhas(daDose, daGlicemia);
      setFeitos(novos);
      aoEnviar(false);
    } else {
      mostraRecado(fraseComFolhaFechada(dose, campos, daDose, daGlicemia, quando, aMais), 'atraso');
    }
  }

  function mostrarFalhas(daDose: PromiseSettledResult<unknown>, daGlicemia: PromiseSettledResult<unknown>): void {
    const novas: Partial<Record<Alvo, Falha>> = {};
    const recusados: Erros = {};
    if (daDose.status === 'rejected') {
      novas.dose = falhaDaDose(daDose.reason, dose, fuso);
      const campo = campoRecusado(daDose.reason, campos);
      if (campo) recusados[campo] = RECUSA_DO_CAMPO;
    }
    if (daGlicemia.status === 'rejected') {
      novas.glicemia = { titulo: 'A glicemia não foi registrada', frase: fraseDaFalha(daGlicemia.reason) };
      if (éEntradaInvalida(daGlicemia.reason)) recusados.glicemia = RECUSA_DO_CAMPO;
    }
    setFalhas(novas);
    setErros(recusados);
    focarNoPrimeiro(recusados);
  }

  function focarNoPrimeiro(comErro: Erros): void {
    const primeiro = ORDEM.find((campo) => comErro[campo]);
    if (primeiro) refs[primeiro].current?.focus();
  }

  if (pergunta) {
    return (
      <PerguntaAntes
        pergunta={pergunta}
        aoContinuar={(outraDose) => {
          respondeu.current = true;
          if (!pergunta.relatos) return setConferida(true);
          responder(pergunta.relatos, outraDose);
        }}
        aoVoltar={aoVoltar}
        comFoco={confirma !== undefined}
      />
    );
  }

  // A pergunta do servidor toma o lugar do formulário: no fim dele, ela ficaria fora da vista.
  if (falhas.dose && confirma) {
    return (
      <View style={estilo.pilha}>
        {feitos.glicemia ? <Texto papel="base">{FRASE_DA_GLICEMIA[feitos.glicemia]}</Texto> : null}
        {falhas.glicemia ? <Falhas falhas={{ glicemia: falhas.glicemia }} /> : null}
        <PerguntaAntes
          key={confirma.codigo}
          pergunta={{ ...falhas.dose, continuar: confirma.rotulo }}
          aoContinuar={() => void salvar([...confirmadas, confirma.codigo])}
          aoVoltar={aoVoltar}
          ocupado={enviando}
          comFoco
        />
      </View>
    );
  }

  return (
    <View style={estilo.pilha}>
      {feitos.dose ? (
        <Texto papel="base">{fraseDaDose(dose, campos, feitos.dose, quandoFoi(ocorrido, fuso), aMais)}</Texto>
      ) : (
        <SobreADose dose={dose} fuso={fuso} aMais={aMais} />
      )}
      <View style={[estilo.pilha, enviando ? estilo.parado : null]}>
        <Glicemia dose={dose} campos={campos} alterar={alterar} erros={erros} refs={refs} feita={feitos.glicemia} />
        {feitos.dose ? null : (
          <CamposDaDose dose={dose} campos={campos} alterar={alterar} erros={erros} refs={refs} fuso={fuso} abertura={abertura} />
        )}
      </View>
      <Falhas falhas={falhas} comFoco={Object.keys(erros).length === 0} />
      <Botao
        tipo="cheio"
        rotulo={feitos.dose ? 'Salvar glicemia' : 'Salvar dose'}
        aoTocar={() => void salvar(conferida ? ['conferir_antes'] : [])}
        ocupado={enviando}
        testID="dose-acao"
      />
    </View>
  );
}

// O que a pessoa respondeu diante dos relatos que já existem.
function usarRespostas(resultado: Resultado) {
  // Outro relato que chegar pergunta de novo.
  const [vistos, setVistos] = useState<string[]>([]);
  // As doses que a pessoa viu, quando afirma que deu outra além delas. Um "Não sei" desfaz a afirmação.
  const [afirmadas, setAfirmadas] = useState<string[]>([]);
  const [naoSabe, setNaoSabe] = useState(false);
  return {
    vistos,
    // Quem troca para recusada ou não dada já não deu outra dose.
    aMaisDe: naoSabe || resultado !== 'dada' ? [] : afirmadas,
    responder(relatos: string[], outraDose?: boolean) {
      setVistos([...vistos, ...relatos]);
      if (outraDose) setAfirmadas([...afirmadas, ...relatos]);
      if (outraDose === false) setNaoSabe(true);
    },
  };
}

type Pergunta = {
  // Ausente quando a pergunta é a de conferir.
  relatos?: string[];
  titulo: string;
  frase: string;
  // Ausente quando a pergunta é se foi a mesma dose, que tem três respostas.
  continuar?: string;
};

const FRASE_DA_MESMA =
  'O que aconteceu? Se foi outra dose, ela também sai do estoque e vira uma ocorrência importante. Em Não sei, os registros ficam para a equipe conferir.';

function rotaDe(paciente: string, alvo: Alvo): string {
  return alvo === 'dose' ? rotaDasDoses(paciente) : `/api/pacientes/${encodeURIComponent(paciente)}/registros`;
}

// A dose salva sem internet ainda não está no servidor, e só este aparelho sabe dela.
function perguntaDaFila(
  pendentes: EnvioNaFila[],
  dose: DoseParaRegistrar,
  paciente: string,
  meu: string | undefined,
  vistos: string[],
  fuso: string,
): Pergunta | null {
  const guardada = envioDaDose(pendentes.filter(({ id }) => id !== meu && !vistos.includes(id)), dose, paciente);
  if (!guardada) return null;
  const { resultado, ocorrido_em } = corpoDaDose(guardada);
  const hora = horaCurta(diaEHora(ocorrido_em, fuso).hora);
  // Na só se necessário, outra dose é outra dose: não há horário para repetir.
  const mesma = resultado === 'dada' && 'prevista_para' in dose;
  return {
    relatos: [guardada.id],
    ...(guardada.gravado
      ? {
          titulo: `Dose ${RESULTADO[resultado]} já registrada, às ${hora}`,
          frase: `O servidor já recebeu, e a tela ainda não atualizou. ${mesma ? FRASE_DA_MESMA : 'Continue só se outra dose foi dada.'}`,
        }
      : {
          titulo: `Dose ${RESULTADO[resultado]} já guardada neste aparelho, às ${hora}`,
          frase: `O app envia sozinho quando a internet voltar. ${mesma ? FRASE_DA_MESMA : 'Continue só se outra dose foi dada.'}`,
        }),
    continuar: mesma ? undefined : 'Registrar outra dose',
  };
}

function ehDeOntem(dose: DoseParaRegistrar, fuso: string): boolean {
  const hoje = diaEHora(new Date().toISOString(), fuso).dia;
  return diaPrevisto(dose, fuso, hoje) < hoje;
}

function tituloDeConferir(dose: DoseParaRegistrar, fuso: string): string {
  return `Conferir antes de ${ehDeOntem(dose, fuso) ? 'registrar' : 'dar'}`;
}

// Parada e mudança pedem a mesma conferência. A causa muda a frase, que diz o que a pessoa precisa saber.
export function fraseDaParada(deOntem: boolean): string {
  return `O remédio estava parado neste horário. Confira antes de ${deOntem ? 'registrar' : 'dar'}.`;
}

function fraseDeConferir(dose: DoseParaRegistrar, fuso: string): string {
  if (conferirPorParada(dose)) return fraseDaParada(ehDeOntem(dose, fuso));
  return 'Chegou um registro de antes da mudança de dose ou horário. Confira se o remédio já foi dado.';
}

function perguntaDaDose(dose: DoseParaRegistrar, vistos: string[], conferida: boolean, fuso: string): Pergunta | null {
  if (!('situacao' in dose)) return null;
  const { situacao } = dose;
  if (situacao === 'pendente' || situacao === 'atrasada') return null;
  if (situacao === 'conferir_antes') {
    if (conferida) return null;
    return {
      titulo: tituloDeConferir(dose, fuso),
      frase: fraseDeConferir(dose, fuso),
      continuar: 'Já conferi, continuar',
    };
  }
  if (situacao === 'dada') {
    // Todas as que valem, com a dose a mais e a em conflito: quem responde precisa ver cada uma.
    const dadas = dose.registros.filter((registro) => !registro.anulacao && registro.dose?.resultado === 'dada');
    if (dadas.every(({ id }) => vistos.includes(id))) return null;
    const quem = dadas.map(({ autor, ocorrido_em }) => `por ${autor.nome} às ${horaCurta(diaEHora(ocorrido_em, fuso).hora)}`);
    return {
      relatos: dadas.map(({ id }) => id),
      titulo: `Já registrada ${dadas.length > 1 ? `${dadas.length} vezes: ` : ''}${quem.join(', ')}`,
      frase: FRASE_DA_MESMA,
    };
  }
  const valido = relatoValido(dose);
  const relato = valido?.id ?? situacao;
  if (vistos.includes(relato)) return null;
  return {
    relatos: [relato],
    titulo: valido
      ? `Já registrada por ${valido.autor.nome} às ${horaCurta(diaEHora(valido.ocorrido_em, fuso).hora)}`
      : 'Já registrada',
    frase: `O registro diz que a dose foi ${RESULTADO[situacao]}. Continue só se algo mudou depois.`,
    continuar: 'Registrar de novo',
  };
}

interface PerguntaAntesProps {
  pergunta: Pick<Pergunta, 'titulo' | 'frase' | 'continuar'>;
  // Sem valor quando a pergunta não era se foi a mesma dose.
  aoContinuar: (outraDose?: boolean) => void;
  aoVoltar: () => void;
  ocupado?: boolean;
  // Quando ela toma o lugar do botão que tinha o foco.
  comFoco?: boolean;
}

function PerguntaAntes({ pergunta, aoContinuar, aoVoltar, ocupado = false, comFoco = false }: PerguntaAntesProps) {
  const texto = useRef<View>(null);
  useEffect(() => {
    if (comFoco && texto.current) focarTrecho(texto.current);
  }, [comFoco]);
  return (
    <View style={estilo.pilha}>
      {/* O foco fica por fora: a região viva monta vazia, e o conteúdo dela chega depois do efeito. */}
      <View ref={texto} {...RECEBE_FOCO}>
        <RegiaoViva urgente>
          <Aviso tipo="marca" titulo={pergunta.titulo}>
            {pergunta.frase}
          </Aviso>
        </RegiaoViva>
      </View>
      <View style={estilo.botoes}>
        {pergunta.continuar ? (
          <>
            <Botao tipo="cheio" rotulo="Voltar sem registrar" aoTocar={aoVoltar} />
            <Botao rotulo={pergunta.continuar} aoTocar={() => aoContinuar()} ocupado={ocupado} />
          </>
        ) : (
          <>
            <Botao tipo="cheio" rotulo="É a mesma dose" aoTocar={aoVoltar} />
            <Botao rotulo="Foi dada outra dose" aoTocar={() => aoContinuar(true)} />
            <Botao rotulo="Não sei" aoTocar={() => aoContinuar(false)} />
          </>
        )}
      </View>
    </View>
  );
}

function SobreADose({ dose, fuso, aMais }: { dose: DoseParaRegistrar; fuso: string; aMais: boolean }) {
  const variavel = dose.quantidade === null;
  const horario = 'prevista_para' in dose ? ` Horário da receita: ${quandoEra(dose.prevista_para, fuso)}.` : '';
  return (
    <View style={estilo.junto}>
      {aMais ? (
        <Texto papel="base" forte>
          Você está registrando uma dose a mais.
        </Texto>
      ) : null}
      <Texto papel="base">{`${quantidadeDaDose(dose)}.${horario}`}</Texto>
      {'ultima_dose' in dose ? <Texto papel="base">{fraseDaUltimaDose(dose, fuso)}</Texto> : null}
      {variavel || dose.orientacao ? (
        <View>
          <Texto papel="menor" forte>
            Orientação do médico
          </Texto>
          <Texto papel="base">{dose.orientacao || 'O cadastro do remédio não traz orientação.'}</Texto>
        </View>
      ) : null}
    </View>
  );
}

function quandoEra(prevista: string, fuso: string): string {
  const { dia, hora } = diaEHora(prevista, fuso);
  return dia === diaEHora(new Date().toISOString(), fuso).dia ? horaCurta(hora) : diaEHoraPorExtenso(prevista, fuso);
}

export function fraseDaUltimaDose({ ultima_dose }: DoseSeNecessario, fuso: string): string {
  return ultima_dose
    ? `Última dose: ${ultima_dose.autor.nome}, ${diaEHoraPorExtenso(ultima_dose.ocorrido_em, fuso)}`
    : 'Nenhuma dose registrada antes desta';
}

interface CamposDaDoseProps {
  dose: DoseParaRegistrar;
  campos: Campos;
  alterar: (parcial: Partial<Campos>) => void;
  erros: Erros;
  refs: Refs;
  fuso: string;
}

function Glicemia({ dose, campos, alterar, erros, refs, feita }: Omit<CamposDaDoseProps, 'fuso'> & { feita?: Desfecho }) {
  if (feita) return <Texto papel="base">{FRASE_DA_GLICEMIA[feita]}</Texto>;
  if (dose.quantidade !== null) return null;
  return (
    <Campo
      ref={refs.glicemia}
      rotulo="Glicemia, em mg/dL"
      tipo="numero"
      valor={campos.glicemia}
      aoAlterar={(glicemia) => alterar({ glicemia })}
      erro={erros.glicemia}
      apoio="Opcional. É salva junto com a dose."
    />
  );
}

function CamposDaDose({ dose, campos, alterar, erros, refs, fuso, abertura }: CamposDaDoseProps & { abertura: Abertura }) {
  const dada = campos.resultado === 'dada';
  return (
    <>
      <Radio
        ref={refs.resultado}
        rotulo="O que aconteceu"
        opcoes={RESULTADOS}
        valor={campos.resultado}
        aoAlterar={(resultado) => alterar({ resultado })}
      />
      {dada && dose.quantidade === null ? (
        <Campo
          ref={refs.quantidade}
          rotulo={`Quantidade dada, em ${EM_UNIDADE[dose.unidade]}`}
          tipo="numero"
          valor={campos.quantidade}
          aoAlterar={(quantidade) => alterar({ quantidade })}
          erro={erros.quantidade}
        />
      ) : null}
      {dada && dose.via === 'injetavel' ? (
        <LocalDaAplicacao dose={dose} campos={campos} alterar={alterar} erros={erros} refs={refs} fuso={fuso} />
      ) : null}
      {dada ? null : (
        <Campo
          ref={refs.motivo}
          rotulo="Motivo"
          linhas={2}
          valor={campos.motivo}
          aoAlterar={(motivo) => alterar({ motivo })}
          erro={erros.motivo}
        />
      )}
      <Hora ref={refs.hora} rotulo="Hora" hora={campos.hora} aoAlterar={(hora) => alterar({ hora })} erro={erros.hora} />
      <DiaDaHora dose={dose} hora={campos.hora} abertura={abertura} fuso={fuso} />
    </>
  );
}

// Perto da virada e na dose de dia anterior, a mesma hora pode ser de ontem ou de hoje. A pessoa confere o dia antes de salvar.
function DiaDaHora({ dose, hora, abertura, fuso }: { dose: DoseParaRegistrar; hora: string; abertura: Abertura; fuso: string }) {
  const hoje = diaEHora(new Date().toISOString(), fuso).dia;
  const instante = hora ? instanteDaHora(dose, hora, abertura, fuso) : undefined;
  const deHoje = instante !== undefined && diaEHora(instante, fuso).dia === hoje;
  // Dose e hora de hoje não deixam dúvida.
  const mostra = instante && !(deHoje && diaPrevisto(dose, fuso, hoje) === hoje);
  return (
    <RegiaoViva>
      {mostra ? <Texto papel="base">{`Vale para ${deHoje ? 'hoje, ' : ''}${quandoFoi(instante, fuso)}.`}</Texto> : null}
    </RegiaoViva>
  );
}

function LocalDaAplicacao({ dose, campos, alterar, erros, refs, fuso }: CamposDaDoseProps) {
  const ultimo = dose.ultimo_local;
  return (
    <>
      {ultimo ? (
        <View>
          <Texto papel="base">{`Último local usado: ${ultimo.local_aplicacao}`}</Texto>
          <Texto papel="menor" cor="texto-2">
            {diaEHoraPorExtenso(ultimo.ocorrido_em, fuso)}
          </Texto>
        </View>
      ) : (
        <Texto papel="base">Nenhuma aplicação registrada antes desta.</Texto>
      )}
      <Radio
        ref={refs.local}
        rotulo="Local da aplicação"
        opcoes={LOCAIS}
        valor={campos.local}
        aoAlterar={(local) => alterar({ local })}
        erro={erros.local}
      />
      {campos.local === OUTRO ? (
        <Campo
          ref={refs.outroLocal}
          rotulo="Qual local"
          valor={campos.outroLocal}
          aoAlterar={(outroLocal) => alterar({ outroLocal })}
          erro={erros.outroLocal}
        />
      ) : null}
    </>
  );
}

function Falhas({ falhas, comFoco }: { falhas: Partial<Record<Alvo, Falha>>; comFoco?: boolean }) {
  const lista = [falhas.dose, falhas.glicemia].filter((falha) => falha !== undefined);
  return <RegiaoViva urgente>{lista.length > 0 ? <ListaDeFalhas lista={lista} comFoco={comFoco} /> : null}</RegiaoViva>;
}

// Componente à parte porque a região viva monta vazia: aqui o efeito já encontra o texto na tela.
function ListaDeFalhas({ lista, comFoco = false }: { lista: Falha[]; comFoco?: boolean }) {
  const texto = useRef<View>(null);
  const oQueFalhou = lista.map(({ titulo, frase }) => titulo + frase).join();
  // O aviso entra no fim de um formulário que pode passar da altura da folha.
  useEffect(() => {
    if (comFoco && texto.current) focarTrecho(texto.current);
  }, [oQueFalhou, comFoco]);
  return (
    <View ref={texto} {...RECEBE_FOCO} style={estilo.junto}>
      {lista.map(({ titulo, frase }) => (
        <Aviso key={titulo} tipo="atraso" titulo={titulo}>
          {frase}
        </Aviso>
      ))}
    </View>
  );
}

// Com erro, não há corpo: nada sai antes de tudo estar certo.
function ler(
  dose: DoseParaRegistrar,
  campos: Campos,
  abertura: Abertura,
  fuso: string,
): { erros: Erros; corpo?: CorpoDaDose; glicemia?: CorpoDaGlicemia } {
  const dada = campos.resultado === 'dada';
  const variavel = dose.quantidade === null;
  const erros: Erros = {};
  const ocorrido_em = lerHora(dose, campos.hora, abertura, fuso, erros);
  const glicemia = variavel && campos.glicemia.trim() ? lerPositiva(campos.glicemia, 'glicemia', erros) : undefined;
  const quantidade = dada && variavel ? lerPositiva(campos.quantidade, 'quantidade', erros) : undefined;
  const local_aplicacao = dada && dose.via === 'injetavel' ? lerLocal(campos, erros) : undefined;
  const motivo = dada ? undefined : lerTexto(campos.motivo, 'motivo', 'Escreva o motivo.', TAMANHO_DO_MOTIVO, erros);
  if (!ocorrido_em || Object.keys(erros).length > 0) return { erros };
  return {
    erros,
    corpo: {
      prescricao_id: dose.prescricao_id,
      ...('prevista_para' in dose ? { prevista_para: dose.prevista_para } : {}),
      ocorrido_em,
      resultado: campos.resultado,
      ...(motivo ? { motivo } : {}),
      ...(quantidade ? { quantidade } : {}),
      ...(local_aplicacao ? { local_aplicacao } : {}),
      origem: 'na_hora',
    },
    glicemia: glicemia ? { tipo: 'sinal_vital', ocorrido_em, dados: { medida: 'glicemia', valor: glicemia } } : undefined,
  };
}

function lerHora(
  dose: DoseParaRegistrar,
  hora: string,
  abertura: Abertura,
  fuso: string,
  erros: Erros,
): string | undefined {
  if (!hora) {
    erros.hora = 'Escreva a hora.';
    return undefined;
  }
  const instante = instanteDaHora(dose, hora, abertura, fuso);
  if (!instante) erros.hora = 'Essa hora ainda não chegou.';
  return instante;
}

// Folha aberta antes da meia-noite: a hora que ninguém mudou é do dia em que ela abriu. A hora escrita
// é a mais recente que já passou. Na dose da meia-noite, ela pode ser da véspera.
function instanteDaHora(dose: DoseParaRegistrar, hora: string, abertura: Abertura, fuso: string): string | undefined {
  const limite = Date.now() + TOLERANCIA_MS;
  const hoje = diaEHora(new Date().toISOString(), fuso).dia;
  if ('prevista_para' in dose && diaPrevisto(dose, fuso, hoje) < hoje) return maisPertoDoPrevisto(dose.prevista_para, hora, fuso, limite);
  const passou = (hora === abertura.hora ? [abertura.dia] : [hoje, abertura.dia])
    .map((dia) => instanteDe(dia, hora, fuso))
    .find((candidato) => Date.parse(candidato) <= limite);
  if (passou || !('prevista_para' in dose)) return passou;
  const naVespera = instanteDe(somarDias(hoje, -1), hora, fuso);
  return Date.parse(dose.prevista_para) - Date.parse(naVespera) <= ANTES_DA_VIRADA_MS ? naVespera : undefined;
}

// Dose de dia anterior: a mesma hora já passou mais de uma vez. Vale a mais perto do horário previsto, porque a
// mais recente poria a dose das 8h de ontem às 8h de hoje. A folha mostra o dia antes de salvar.
function maisPertoDoPrevisto(prevista_para: string, hora: string, fuso: string, limite: number): string | undefined {
  const alvo = Date.parse(prevista_para);
  const { dia } = diaEHora(prevista_para, fuso);
  const distancia = (instante: string) => Math.abs(Date.parse(instante) - alvo);
  const naVespera = instanteDe(somarDias(dia, -1), hora, fuso);
  return [
    ...(alvo - Date.parse(naVespera) <= ANTES_DA_VIRADA_MS ? [naVespera] : []),
    instanteDe(dia, hora, fuso),
    instanteDe(somarDias(dia, 1), hora, fuso),
  ]
    .filter((instante) => Date.parse(instante) <= limite)
    .sort((a, b) => distancia(a) - distancia(b))[0];
}

// A só se necessário não tem horário, e vale para hoje.
function diaPrevisto(dose: DoseParaRegistrar, fuso: string, hoje: string): string {
  return 'prevista_para' in dose ? diaEHora(dose.prevista_para, fuso).dia : hoje;
}

function quandoFoi(instante: string, fuso: string): string {
  const hoje = diaEHora(new Date().toISOString(), fuso).dia;
  const { dia, hora } = diaEHora(instante, fuso);
  if (dia === hoje) return `às ${horaCurta(hora)}`;
  return dia === somarDias(hoje, -1) ? `ontem, às ${horaCurta(hora)}` : diaEHoraPorExtenso(instante, fuso);
}

function lerPositiva(texto: string, campo: 'glicemia' | 'quantidade', erros: Erros): string | undefined {
  const valor = lerQuantidade(texto);
  if (!texto.trim()) erros[campo] = 'Escreva a quantidade dada.';
  else if (valor === null) erros[campo] = motivoDeNaoLer(texto);
  else if (compararQuantidade(valor, '0') > 0) return valor;
  else erros[campo] = campo === 'glicemia' ? 'A glicemia precisa ser maior que zero.' : 'A quantidade precisa ser maior que zero.';
  return undefined;
}

function lerLocal({ local, outroLocal }: Campos, erros: Erros): string | undefined {
  if (local === OUTRO) return lerTexto(outroLocal, 'outroLocal', 'Escreva o local da aplicação.', TAMANHO_DO_LOCAL, erros);
  if (local === null) erros.local = 'Escolha o local da aplicação.';
  return local ?? undefined;
}

function lerTexto(texto: string, campo: 'outroLocal' | 'motivo', vazio: string, maximo: number, erros: Erros): string | undefined {
  const limpo = texto.trim();
  if (!limpo) erros[campo] = vazio;
  else if (limpo.length > maximo) erros[campo] = `Use até ${maximo} caracteres.`;
  else return limpo;
  return undefined;
}

function valorDe<T>(resultado: PromiseSettledResult<T>): T | undefined {
  return resultado.status === 'fulfilled' ? resultado.value : undefined;
}

function fraseDaDose(dose: DoseParaRegistrar, { resultado }: Campos, desfecho: Desfecho, quando: string, aMais = false): string {
  return desfecho === 'gravado'
    ? `${dose.remedio_nome}: ${aMais ? 'outra dose dada' : `dose ${RESULTADO[resultado]}`} ${quando}.`
    : `${dose.remedio_nome}: dose guardada neste aparelho. O app envia quando a internet voltar.`;
}

// A folha já fechou, e o 409 não fica na fila: este é o único aviso, então diz o que houve com cada um.
function fraseComFolhaFechada(
  dose: DoseParaRegistrar,
  campos: Campos,
  daDose: PromiseSettledResult<Desfecho>,
  daGlicemia: PromiseSettledResult<Desfecho | undefined>,
  quando: string,
  aMais: boolean,
): string {
  const partes: string[] = [];
  if (daDose.status === 'fulfilled') partes.push(fraseDaDose(dose, campos, daDose.value, quando, aMais));
  else {
    partes.push(`${dose.remedio_nome}: a dose não foi registrada.`);
    if (confirmacaoPedida(daDose.reason)) partes.push('Abra de novo para confirmar.');
  }
  if (daGlicemia.status === 'rejected') partes.push('A glicemia não foi registrada.');
  else if (daGlicemia.value) partes.push(FRASE_DA_GLICEMIA[daGlicemia.value]);
  return partes.join(' ');
}

function confirmacaoPedida(erro: unknown): Confirmacao | undefined {
  if (!(erro instanceof FalhaDaApi) || erro.status !== 409) return undefined;
  return erro.codigo === 'fora_do_limite' || erro.codigo === 'conferir_antes' ? erro.codigo : undefined;
}

function falhaDaDose(erro: unknown, dose: DoseParaRegistrar, fuso: string): Falha {
  const codigo = confirmacaoPedida(erro);
  if (codigo === 'fora_do_limite') {
    const ultima = (erro as FalhaDaApi).detalhe ?? ('ultima_dose' in dose ? `${fraseDaUltimaDose(dose, fuso)}.` : '');
    return {
      titulo: 'Dose fora do limite da receita',
      frase: `${ultima} Nada foi registrado ainda. Se você confirmar, o responsável recebe um aviso.`.trim(),
      confirma: { rotulo: 'Registrar mesmo assim', codigo },
    };
  }
  if (codigo === 'conferir_antes') {
    return {
      titulo: tituloDeConferir(dose, fuso),
      frase: fraseDeConferir(dose, fuso),
      confirma: { rotulo: 'Já conferi, registrar', codigo },
    };
  }
  return { titulo: 'A dose não foi registrada', frase: fraseDaFalha(erro) };
}

function fraseDaFalha(erro: unknown): string {
  if (erro instanceof SemRede) return 'Confira a internet e tente de novo. O que você escreveu continua aqui.';
  if (erro instanceof FalhaDaApi) return 'O servidor não aceitou o registro. Confira os dados e tente de novo.';
  return 'Tente de novo em instantes. O que você escreveu continua aqui.';
}

function éEntradaInvalida(erro: unknown): erro is FalhaDaApi {
  return erro instanceof FalhaDaApi && erro.codigo === 'entrada_invalida';
}

// Em `entrada_invalida`, `detalhe` traz o nome do campo no contrato.
function campoRecusado(erro: unknown, { local }: Campos): ComErro | undefined {
  if (!éEntradaInvalida(erro)) return undefined;
  switch (erro.detalhe) {
    case 'quantidade':
    case 'motivo':
      return erro.detalhe;
    case 'local_aplicacao':
      return local === OUTRO ? 'outroLocal' : 'local';
    case 'ocorrido_em':
      return 'hora';
    default:
      return undefined;
  }
}

const estilo = StyleSheet.create({
  pilha: {
    gap: tokens.espaco[6],
  },
  parado: {
    pointerEvents: 'none',
  },
  junto: {
    gap: tokens.espaco[3],
  },
  botoes: {
    gap: tokens.espaco[2],
  },
});
