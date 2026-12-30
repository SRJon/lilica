import { useEffect, useRef, useState } from 'react';
import { PixelRatio, Platform, StyleSheet, View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { FalhaDaApi, pedir, SemRede, usarPaciente, type PacienteAtivo } from '../api/cliente';
import { usarPlantao } from '../api/consultas';
import { usarSessao } from '../api/sessao';
import type { components } from '../api/tipos';
import { Aviso } from '../componentes/Aviso';
import { Botao } from '../componentes/Botao';
import { focarTrecho } from '../componentes/foco';
import { Folha } from '../componentes/Folha';
import { Radio, type FocoDoRadio, type OpcaoRadio } from '../componentes/Radio';
import { usarRecado } from '../componentes/Recado';
import { RegiaoViva } from '../componentes/RegiaoViva';
import { Texto } from '../componentes/Texto';
import { quantidadeDaDose, RESULTADO } from '../formato/registro';
import { diaEHora, diaEHoraPorExtenso, horaCurta } from '../formato/tempo';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';

type DoseDoDia = components['schemas']['DoseDoDia'];
type Registro = components['schemas']['Registro'];
type DoseRegistrada = components['schemas']['DoseRegistrada'];
type Plantao = components['schemas']['Plantao'];
type Resposta = components['schemas']['RespostaDeConflito']['resposta'];
type Situacao = { titulo: string; frase?: string };

export interface ConflitoProps {
  // Como estava quando a pessoa abriu a folha.
  dose: DoseDoDia;
  // Os relatos da última consulta. Outra pessoa pode ter resolvido nesse meio-tempo.
  registros?: Registro[];
  aberta: boolean;
  aoFechar: () => void;
}

const JA_RESOLVIDO: Situacao = { titulo: 'Este conflito já foi resolvido' };
// O foco por código: na web pede tabIndex, e no Android, elemento acessível.
const RECEBE_FOCO = Platform.OS === 'web' ? ({ tabIndex: -1 } as const) : { accessible: true };
// Dois relatos lado a lado a partir de 360 px. Em 320 px ou com texto ampliado, um embaixo do outro.
const LARGURA_DO_RELATO = 144;

// Relato que ainda espera a resposta de alguém.
export function conflitoAberto({ conflito, anulacao }: Registro): boolean {
  return conflito !== null && conflito.resolucao === null && anulacao === null;
}

// A resposta "foi a mesma dose" risca o segundo relato, e ele não está errado. Marcar à mão deixa a mesma
// resolução: só o motivo, que o servidor escreve em `dose/resolver.go`, separa os dois.
export function ehRepetido({ conflito, anulacao }: Registro): boolean {
  return conflito?.resolucao === 'mesma_dose' && anulacao?.motivo.toLowerCase() === 'mesma dose';
}

export function Conflito({ dose, registros = dose.registros, aberta, aoFechar }: ConflitoProps) {
  return (
    <Folha aberta={aberta} titulo={dose.remedio_nome} aoFechar={aoFechar}>
      {/* Cada abertura começa sem escolha, no conflito aberto mais antigo. */}
      {aberta ? <ConteudoDoConflito dose={dose} registros={registros} aoFechar={aoFechar} /> : null}
    </Folha>
  );
}

// Para a tela que já tem a própria folha, como a linha do tempo.
export function ConteudoDoConflito({ dose, registros, aoFechar }: Omit<Required<ConflitoProps>, 'aberta'>) {
  const paciente = usarPaciente();
  const { fuso } = paciente;
  const eu = usarSessao().eu?.usuario.id;
  const plantao = usarPlantao(paciente.id).data;
  const ordem = usarOrdemDosRelatos(dose, registros);
  const { escolhido, atual, segundo, primeiro, enviando, resolvido, esperando } = ordem;
  const espera = esperando.at(-1);
  // Envio em curso segura o formulário, mesmo que o plantão mude no meio.
  const resolve = enviando || podeResolver(paciente, plantao, eu);
  const comFormulario = segundo !== undefined && !resolvido && resolve;
  const situacao = resolvido ? desfecho(atual, primeiro, fuso) : resolve ? null : faltaResolver(plantao);

  return (
    <View style={estilo.pilha}>
      <Texto papel="base">{momentoDaDose(dose.prevista_para, fuso)}</Texto>
      <View style={estilo.relatos}>
        {primeiro ? <Relato relato={primeiro} fuso={fuso} /> : null}
        {segundo ? <Relato relato={segundo} fuso={fuso} segundo /> : null}
      </View>
      <AreaDaSituacao situacao={situacao} />
      {esperando.length === 0 && registros.some((relato) => relato.id !== escolhido?.id && conflitoAberto(relato)) ? (
        <Texto papel="base">Esta dose tem outro conflito. Depois deste, ele continua aberto.</Texto>
      ) : null}
      {comFormulario ? (
        <Formulario
          key={segundo.id}
          dose={dose}
          primeiro={primeiro}
          segundo={segundo}
          enviando={enviando}
          inicial={ordem.escolhas[segundo.id]}
          adiado={ordem.foiAdiado(segundo)}
          espera={espera?.id === segundo.id ? undefined : espera}
          aoEscolher={(resposta) => ordem.escolher(segundo, resposta)}
          aoEnviar={(envia) => ordem.enviar(envia ? segundo : undefined)}
          aoSaberResolvido={() => ordem.encerrar(segundo)}
          aoAdiar={() => ordem.adiar(segundo)}
          aoResponder={() => {
            // Com resposta à espera, a folha continua nela.
            if (esperando.some(({ id }) => id !== segundo.id)) ordem.encerrar(segundo);
            else aoFechar();
          }}
        />
      ) : null}
    </View>
  );
}

// O conflito pode ser de outro dia, e a hora sozinha enganaria.
function momentoDaDose(prevista: string, fuso: string): string {
  const { dia, hora } = diaEHora(prevista, fuso);
  if (dia === diaEHora(new Date().toISOString(), fuso).dia) return `Dose das ${horaCurta(hora)}`;
  return `Dose de ${diaEHoraPorExtenso(prevista, fuso)}`;
}

// Qual relato a folha mostra agora. O servidor pode exigir que outro seja respondido antes.
function usarOrdemDosRelatos(dose: DoseDoDia, registros: Registro[]) {
  // O relato que está no envio. Consulta que chega no meio não o troca por outro.
  const [noEnvio, setNoEnvio] = useState<Registro>();
  const enviando = noEnvio !== undefined;
  // Relatos que a pessoa já respondeu aqui, ou que o servidor disse que já têm resposta.
  const [encerrados, setEncerrados] = useState<string[]>([]);
  // Relatos que o servidor só deixa responder depois de outro, na ordem em que ele recusou.
  const [adiados, setAdiados] = useState<Registro[]>([]);
  // A escolha feita em cada relato, para a troca de relato não a perder.
  const [escolhas, setEscolhas] = useState<Record<string, Resposta>>({});

  const aberto = (relato: Registro) => conflitoAberto(relato) && !encerrados.includes(relato.id);
  // Outra pessoa, ou um envio que perdeu a rede, pode ter encerrado um adiado.
  const esperando = adiados.filter(({ id }) => registros.some((relato) => relato.id === id && aberto(relato)));
  const espera = esperando.at(-1);
  const bloqueio = espera && registros.find((relato) => aberto(relato) && bloqueia(relato, espera));
  // O conflito é o da abertura, e os dois relatos ficam na tela mesmo que a consulta não os traga mais.
  const escolhido = noEnvio ?? bloqueio ?? espera ?? adiados[0] ?? dose.registros.find(conflitoAberto);
  const atual = registros.find(({ id }) => id === escolhido?.id);
  const segundo = atual ?? escolhido;
  const doPrimeiro = ({ id }: Registro) => id === escolhido?.conflito?.com;
  const primeiro = registros.find(doPrimeiro) ?? dose.registros.find(doPrimeiro);
  // O próprio envio pode aparecer na consulta antes da resposta dele.
  const resolvido = !enviando && (!escolhido || encerrados.includes(escolhido.id) || !atual || !conflitoAberto(atual));

  return {
    escolhido,
    atual,
    segundo,
    primeiro,
    enviando,
    resolvido,
    esperando,
    escolhas,
    foiAdiado: (relato: Registro) => adiados.some(({ id }) => id === relato.id),
    escolher: (relato: Registro, resposta: Resposta) => setEscolhas((atuais) => ({ ...atuais, [relato.id]: resposta })),
    enviar: setNoEnvio,
    adiar: (relato: Registro) => setAdiados((atuais) => [...atuais.filter(({ id }) => id !== relato.id), relato]),
    encerrar: (relato: Registro) => {
      setEncerrados((atuais) => [...atuais, relato.id]);
      setAdiados((atuais) => atuais.filter(({ id }) => id !== relato.id));
    },
  };
}

function Relato({ relato, fuso, segundo = false }: { relato: Registro; fuso: string; segundo?: boolean }) {
  const { cores } = usarTema();
  const fato = diaEHora(relato.ocorrido_em, fuso);
  const gravado = diaEHora(relato.gravado_em, fuso);
  return (
    <View
      role="group"
      aria-label={`Registro de ${relato.autor.nome}`}
      testID="conflito-relato"
      style={[
        estilo.relato,
        { flexBasis: LARGURA_DO_RELATO * PixelRatio.getFontScale(), borderTopColor: segundo ? cores.contorno : cores.caneta },
        segundo ? estilo.tracejado : null,
      ]}
    >
      <Texto papel="base">{relato.autor.nome}</Texto>
      <Texto papel="base" forte>
        {horaCurta(fato.hora)}
      </Texto>
      {relato.dose ? <Texto papel="base">{fatoDaDose(relato.dose)}</Texto> : null}
      <Texto papel="menor" cor="texto-2">
        {gravado.dia === fato.dia
          ? `gravado às ${horaCurta(gravado.hora)}`
          : `gravado em ${diaEHoraPorExtenso(relato.gravado_em, fuso)}`}
      </Texto>
    </View>
  );
}

// Fica montada para o leitor de tela anunciar a mudança. O foco vem para cá quando o formulário sai.
function AreaDaSituacao({ situacao }: { situacao: Situacao | null }) {
  const texto = useRef<View>(null);
  const semFormulario = situacao !== null;
  const antes = useRef(semFormulario);
  useEffect(() => {
    if (semFormulario && !antes.current && texto.current) focarTrecho(texto.current);
    antes.current = semFormulario;
  }, [semFormulario]);
  return (
    <View ref={texto} testID="conflito-situacao" {...(situacao ? RECEBE_FOCO : {})} style={situacao ? null : estilo.vazia}>
      <RegiaoViva>
        {situacao ? (
          <Aviso tipo="marca" titulo={situacao.titulo}>
            {situacao.frase}
          </Aviso>
        ) : null}
      </RegiaoViva>
    </View>
  );
}

// A regra do servidor para `conflito_aberto`: só dose dada, presa ao relato que a resposta anularia.
// Recusa presa a ele volta a valer sozinha, e não se responde antes.
function bloqueia(relato: Registro, adiado: Registro): boolean {
  return relato.conflito?.com === adiado.id && relato.dose?.resultado === 'dada';
}

interface FormularioProps {
  dose: DoseDoDia;
  primeiro: Registro | undefined;
  segundo: Registro;
  enviando: boolean;
  // A escolha que a pessoa já tinha feito neste relato.
  inicial?: Resposta;
  // O servidor já recusou a resposta a este relato, por causa de outro.
  adiado: boolean;
  // O relato que ficou esperando por este.
  espera?: Registro;
  aoEscolher: (resposta: Resposta) => void;
  aoEnviar: (enviando: boolean) => void;
  aoSaberResolvido: () => void;
  aoAdiar: () => void;
  aoResponder: () => void;
}

function Formulario({
  dose,
  primeiro,
  segundo,
  enviando,
  inicial,
  adiado,
  espera,
  aoEscolher,
  aoEnviar,
  aoSaberResolvido,
  aoAdiar,
  aoResponder,
}: FormularioProps) {
  const { id: paciente, fuso } = usarPaciente();
  const consultas = useQueryClient();
  const mostraRecado = usarRecado();
  const [resposta, setResposta] = useState<Resposta | null>(inicial ?? null);
  // Montar já adiado quer dizer que a folha voltou a este relato.
  const [voltou] = useState(adiado);
  const ordem = ordemDe(espera, voltou ? segundo : undefined);
  const [erro, setErro] = useState<string>();
  const [falha, setFalha] = useState<Situacao>();
  const radio = useRef<FocoDoRadio>(null);
  const avisoDaFalha = useRef<View>(null);
  // Trava síncrona: dois toques no mesmo instante não chegam a enviar duas vezes.
  const travado = useRef(false);
  const montado = useRef(true);

  useEffect(() => {
    montado.current = true;
    return () => {
      montado.current = false;
    };
  }, []);

  useEffect(() => {
    if (falha && avisoDaFalha.current) focarTrecho(avisoDaFalha.current);
  }, [falha]);

  function invalidar(nomes: string[]): void {
    for (const nome of nomes) void consultas.invalidateQueries({ queryKey: [paciente, nome] });
  }

  async function salvar(): Promise<void> {
    if (travado.current) return;
    if (!resposta) {
      setFalha(undefined);
      setErro('Escolha uma resposta.');
      radio.current?.focus();
      return;
    }
    travado.current = true;
    aoEnviar(true);
    try {
      const rota = `/api/pacientes/${encodeURIComponent(paciente)}/doses/${encodeURIComponent(segundo.id)}/resolver`;
      await pedir<Registro>('POST', rota, { resposta });
      mostraRecado(
        resposta === 'mesma_dose' ? recadoDaMesmaDose(segundo, donoDoSegundo(primeiro, segundo, fuso)) : 'Dose a mais registrada como ocorrência',
      );
      if (montado.current) aoResponder();
      invalidar(['doses', 'registros', 'resumo', 'remedios']);
    } catch (motivo) {
      receberFalha(motivo);
    } finally {
      travado.current = false;
      if (montado.current) aoEnviar(false);
    }
  }

  function receberFalha(motivo: unknown): void {
    const codigo = motivo instanceof FalhaDaApi ? motivo.codigo : undefined;
    if (codigo === 'conflito_resolvido' || codigo === 'conflito_aberto') invalidar(['doses', 'registros', 'resumo', 'remedios']);
    if (codigo === 'papel_insuficiente') invalidar(['plantao']);
    // A resposta pode ter sido gravada, e só a consulta diz.
    if (motivo instanceof SemRede) invalidar(['doses']);
    const nova = falhaDoEnvio(motivo);
    if (!montado.current) mostraRecado([dose.remedio_nome, nova.titulo, nova.frase].filter(Boolean).join('. '), 'atraso');
    else if (codigo === 'conflito_resolvido') aoSaberResolvido();
    else {
      if (codigo === 'conflito_aberto') aoAdiar();
      setFalha(nova);
    }
  }

  return (
    <>
      {ordem ? <Ordem {...ordem} /> : null}
      <View style={enviando ? estilo.parado : null}>
        <Radio
          ref={radio}
          rotulo="O que aconteceu?"
          opcoes={opcoesDe(primeiro, segundo, fuso)}
          colunas={1}
          valor={resposta}
          aoAlterar={(nova) => {
            // O que já saiu não muda.
            if (travado.current) return;
            setResposta(nova);
            aoEscolher(nova);
            setErro(undefined);
          }}
          erro={erro}
        />
      </View>
      <Texto papel="menor" cor="texto-2">
        {`Se não souber, fale com ${autores(primeiro, segundo)} antes. Em emergência, ligue 192.`}
      </Texto>
      <View ref={avisoDaFalha} testID="conflito-falha" {...(falha ? RECEBE_FOCO : {})} style={falha ? null : estilo.vazia}>
        <RegiaoViva urgente>
          {falha ? (
            <Aviso tipo="atraso" titulo={falha.titulo}>
              {falha.frase}
            </Aviso>
          ) : null}
        </RegiaoViva>
      </View>
      <Botao tipo="cheio" rotulo="Salvar resposta" aoTocar={() => void salvar()} ocupado={enviando} testID="conflito-acao" />
    </>
  );
}

function ordemDe(espera: Registro | undefined, voltou: Registro | undefined): Situacao | undefined {
  if (espera) {
    return {
      titulo: 'Responda este registro antes',
      frase: `É outro registro da mesma dose. Sua resposta sobre o registro de ${espera.autor.nome} ainda não foi salva. Ela volta marcada em seguida.`,
    };
  }
  if (!voltou) return undefined;
  return {
    titulo: 'Falta salvar esta resposta',
    frase: `É sobre o registro de ${voltou.autor.nome}. Sua escolha continua marcada. Confira e toque em Salvar resposta.`,
  };
}

// Diz por que a folha mudou de relato, e recebe o foco: o formulário anterior saiu da tela.
function Ordem({ titulo, frase }: Situacao) {
  const texto = useRef<View>(null);
  useEffect(() => {
    if (texto.current) focarTrecho(texto.current);
  }, [titulo]);
  return (
    <View ref={texto} testID="conflito-ordem" {...RECEBE_FOCO}>
      <Aviso tipo="marca" titulo={titulo}>
        {frase}
      </Aviso>
    </View>
  );
}

// Sem o dado do plantão, a cuidadora só acompanha. Quem decide de verdade é o servidor.
function podeResolver({ papel }: PacienteAtivo, plantao: Plantao | null | undefined, eu: string | undefined): boolean {
  return papel === 'responsavel' || (papel === 'cuidadora' && plantao != null && plantao.cuidadora.id === eu);
}

function faltaResolver(plantao: Plantao | null | undefined): Situacao {
  const quem = plantao
    ? `a cuidadora de plantão, ${plantao.cuidadora.nome}, ou o responsável`
    : plantao === null
      ? 'o responsável, ou a cuidadora que assumir o plantão'
      : 'a cuidadora de plantão ou o responsável';
  return { titulo: 'Falta resolver', frase: `Quem responde é ${quem}.` };
}

function fatoDaDose(dose: DoseRegistrada): string {
  if (dose.resultado === 'dada') return quantidadeDaDose(dose);
  const resultado = RESULTADO[dose.resultado];
  return `${resultado.charAt(0).toUpperCase()}${resultado.slice(1)}`;
}

const ehRecusa = ({ dose }: Registro): boolean => dose?.resultado === 'recusada';

function recadoDaMesmaDose(segundo: Registro, dono: string): string {
  return ehRecusa(segundo) ? `Recusa de ${dono} deixou de valer` : `Relato de ${dono} marcado como repetido`;
}

// As duas respostas dizem a consequência, e nenhuma vem escolhida.
function opcoesDe(primeiro: Registro | undefined, segundo: Registro, fuso: string): OpcaoRadio<Resposta>[] {
  const recusa = ehRecusa(segundo);
  const mesma: OpcaoRadio<Resposta> = {
    valor: 'mesma_dose',
    rotulo: 'Foi a mesma dose',
    apoio: `${recusa ? 'A recusa' : 'O relato'} de ${donoDoSegundo(primeiro, segundo, fuso)} ${recusa ? 'deixa de valer' : 'fica marcado como repetido'}. O estoque continua igual.`,
  };
  if (segundo.dose?.resultado !== 'dada') return [mesma];
  return [
    mesma,
    {
      valor: 'dose_a_mais',
      rotulo: 'Foi dose a mais',
      apoio: `Sai mais ${quantidadeDaDose(segundo.dose)} do estoque, e o app cria uma ocorrência importante.`,
    },
  ];
}

// Com os dois relatos da mesma pessoa, o nome não diz qual deles é.
function donoDoSegundo(primeiro: Registro | undefined, segundo: Registro, fuso: string): string {
  if (primeiro?.autor.id !== segundo.autor.id) return segundo.autor.nome;
  return `${segundo.autor.nome} às ${horaCurta(diaEHora(segundo.ocorrido_em, fuso).hora)}`;
}

function autores(primeiro: Registro | undefined, segundo: Registro): string {
  if (!primeiro || primeiro.autor.id === segundo.autor.id) return segundo.autor.nome;
  return `${primeiro.autor.nome} e ${segundo.autor.nome}`;
}

// O segundo relato como veio na última consulta. Sem dado novo, diz só que já foi resolvido.
function desfecho(segundo: Registro | undefined, primeiro: Registro | undefined, fuso: string): Situacao {
  if (!segundo?.conflito || conflitoAberto(segundo)) return JA_RESOLVIDO;
  const { resolucao, resolvido_por, resolvido_em } = segundo.conflito;
  const dono = donoDoSegundo(primeiro, segundo, fuso);
  const quem = resolvido_por && resolvido_em ? `${resolvido_por.nome} respondeu ${quando(resolvido_em, segundo, fuso)}. ` : '';
  switch (resolucao) {
    case 'mesma_dose':
      // Quem anula o próprio registro também encerra o conflito assim, e pode ter sido só um engano.
      if (segundo.anulacao && !ehRepetido(segundo) && resolvido_por?.id === segundo.autor.id) break;
      return { titulo: 'Foi a mesma dose', frase: `${quem}${ehRecusa(segundo) ? `A recusa de ${dono} deixou de valer` : `O relato de ${dono} ficou marcado como repetido`} e continua na linha do tempo.` };
    case 'dose_a_mais':
      return { titulo: 'Foi dose a mais', frase: `${quem}O estoque baixou de novo, e o app criou uma ocorrência importante.` };
    case 'dose_anulada':
      return { titulo: 'A dose dada foi marcada como errada', frase: `${fraseDaAnulacao(primeiro, fuso)}O conflito terminou, e vale o registro de ${dono}.` };
  }
  return { titulo: 'O registro foi marcado como errado', frase: `${fraseDaAnulacao(segundo, fuso)}O conflito terminou.` };
}

function fraseDaAnulacao(relato: Registro | undefined, fuso: string): string {
  if (!relato?.anulacao) return '';
  const { autor, anulado_em } = relato.anulacao;
  return `${autor.nome} marcou como errado o registro de ${relato.autor.nome} ${quando(anulado_em, relato, fuso)}. `;
}

// Em outro dia, a hora sozinha enganaria.
function quando(instante: string, relato: Registro, fuso: string): string {
  const { dia, hora } = diaEHora(instante, fuso);
  return dia === diaEHora(relato.ocorrido_em, fuso).dia ? `às ${horaCurta(hora)}` : `em ${diaEHoraPorExtenso(instante, fuso)}`;
}

function falhaDoEnvio(erro: unknown): Situacao {
  if (erro instanceof SemRede) {
    return { titulo: 'Sem resposta do servidor', frase: 'A resposta pode ter sido gravada. Confira a internet e tente de novo.' };
  }
  if (erro instanceof FalhaDaApi && erro.codigo === 'conflito_resolvido') return JA_RESOLVIDO;
  if (erro instanceof FalhaDaApi && erro.codigo === 'conflito_aberto') {
    return {
      titulo: 'A resposta ainda não foi salva',
      frase: 'Há outro registro da mesma dose para responder antes. Se ele não aparecer aqui, tente de novo em instantes.',
    };
  }
  if (erro instanceof FalhaDaApi && erro.codigo === 'papel_insuficiente') {
    return { titulo: 'A resposta não foi salva', frase: 'Só o responsável ou quem está de plantão resolve.' };
  }
  return { titulo: 'A resposta não foi salva', frase: 'Tente de novo em instantes.' };
}

const estilo = StyleSheet.create({
  pilha: {
    gap: tokens.espaco[4],
  },
  relatos: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: tokens.espaco[3],
  },
  relato: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    paddingTop: tokens.espaco[2],
    borderTopWidth: 4,
  },
  tracejado: {
    borderStyle: 'dashed',
  },
  parado: {
    pointerEvents: 'none',
  },
  // Região vazia não ocupa a folga da pilha.
  vazia: {
    marginBottom: -tokens.espaco[4],
  },
});
