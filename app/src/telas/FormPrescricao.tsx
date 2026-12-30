import { useCallback, useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { AppState, Keyboard, Platform, Pressable, StyleSheet, View, type TextInput } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { FalhaDaApi, pedir, usarPaciente } from '../api/cliente';
import type { components } from '../api/tipos';
import { deixaDuvida } from '../api/duvida';
import { usarFila, type EnvioNaFila } from '../api/fila';
import { usarDoses } from '../api/consultas';
import { novoId } from '../api/uuid';
import { Aviso } from '../componentes/Aviso';
import { Botao } from '../componentes/Botao';
import { Caixa } from '../componentes/Caixa';
import { Campo } from '../componentes/Campo';
import { Data } from '../componentes/Data';
import { ErroDeCampo } from '../componentes/ErroDeCampo';
import { Ficha, type ParFicha } from '../componentes/Ficha';
import { focarTrecho, usarFoco } from '../componentes/foco';
import { Folha } from '../componentes/Folha';
import { Hora } from '../componentes/Hora';
import { Icone } from '../componentes/Icone';
import { Radio, type OpcaoRadio } from '../componentes/Radio';
import { usarRecado } from '../componentes/Recado';
import { RegiaoViva } from '../componentes/RegiaoViva';
import { Seletor, type OpcaoSeletor } from '../componentes/Seletor';
import { Tela, type RolagemDaTela } from '../componentes/Tela';
import { Texto } from '../componentes/Texto';
import { diaDaSemana, diaEHora, horaCurta, somarDias } from '../formato/tempo';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { AvisoDeCampos } from './AvisoDeCampos';
import { rotaDasDoses } from './envioDaDose';
import { SairSemSalvar, usarFecharDaAba, usarVoltarDoAndroid } from './FormRemedio';
import { primeiroDia, valeHoje } from './FichaDoRemedio';
import { diaEscrito, horariosEscritos, Trocas, type Contexto } from './Historico';
import {
  abertura,
  atualDaSerie,
  camposDe,
  comHorarioIgual,
  mesmosHorarios,
  reaplicar,
  corpoDe,
  dadasHoje,
  errosDaRecusa,
  faltamHoje,
  fimAntesDoComeco,
  fimEscrito,
  gravouOutra,
  hojeÉDiaDeDose,
  ler,
  mesmaRegra,
  oQueVale,
  ORDEM,
  ordenados,
  outroComeco,
  paresDe,
  resumoDe,
  rotuloDaCaixa,
  TODOS_OS_DIAS,
  trocasDaRegra,
  type Campos,
  type ComErro,
  type Corpo,
  type Dada,
  type DadosDaFicha,
  type DosesDoDia,
  type Erros,
  type Prescricao,
  type Regra,
  type Tipo,
} from './prescricao';
import { paradaDe, type ParadaDaFicha } from './parada';

type NovaPrescricao = components['schemas']['NovaPrescricao'];
type Alterar = (parcial: Partial<Campos>) => void;
// `verFicha`: não há o que corrigir aqui. `confirma`: a pessoa pode seguir mesmo com o outro remédio.
type Falha = { titulo: string; frase: string; definitiva?: boolean; verFicha?: boolean; confirma?: boolean };
type Focavel = { focus(): void };
type Leitura = { estado: 'esperando' | 'falhou' | 'pronta'; dadas: Dada[]; tentar: () => void };
// O que a pessoa conferiu. O envio leva exatamente isto.
type Revisao = { regra: Regra; corpo: Corpo; dia: string; dadas: string };
interface Registrar {
  alvo: (campo: ComErro) => (elemento: Focavel | null) => void;
  trecho: (campo: ComErro) => (elemento: View | null) => void;
}

const MINUTO_MS = 60_000;
const TIPOS: OpcaoSeletor<Tipo>[] = [
  { valor: 'fixa', rotulo: 'Fixa', apoio: 'A mesma quantidade em toda dose' },
  { valor: 'variavel', rotulo: 'Variável', apoio: 'A quantidade segue a orientação do médico' },
  { valor: 'se_necessario', rotulo: 'Se necessário', apoio: 'Sem horário, com intervalo e máximo por dia' },
];
const ATE: OpcaoRadio<'continuo' | 'data'>[] = [
  { valor: 'continuo', rotulo: 'Uso contínuo' },
  { valor: 'data', rotulo: 'Até uma data' },
];
const EM_UNIDADE = { comprimido: 'comprimidos', gota: 'gotas', ml: 'ml', ui: 'UI' } as const;
const DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

const NADA_MUDOU: Falha = { titulo: 'Nada mudou', frase: 'A dose e os horários estão iguais aos atuais. Mude um campo antes de revisar.' };
const DIA_VIROU: Falha = { titulo: 'O dia virou', frase: 'Hoje já é outro dia. Confira quando começa e revise de novo.' };
const SEM_AS_DOSES: Falha = {
  titulo: 'Faltam as doses de hoje',
  frase: 'Para começar agora, espere a lista de doses já dadas. Ou escolha Amanhã.',
};
const SEM_CONFERIR: Falha = { titulo: 'Não deu para conferir as doses de hoje', frase: 'Nada foi enviado agora. Confira a internet e tente de novo.' };
const DOSES_MUDARAM: Falha = { titulo: 'As doses de hoje mudaram', frase: 'Confira as já dadas e os horários que faltam, e revise de novo.' };
const HORARIOS_MUDARAM: Falha = {
  titulo: 'Os horários mudaram',
  frase: 'Outra pessoa alterou os horários. Marque de novo quais ainda faltam hoje, e revise.',
};

const rotaDaFicha = (remedio: string) => `/remedios/${encodeURIComponent(remedio)}` as const;
const rotaDaPrescricao = (remedio: string, id: string) => `${rotaDaFicha(remedio)}/prescricao?prescricao=${encodeURIComponent(id)}` as const;

// A escolha é da primeira leitura: consulta nova não troca o formulário aberto.
export function AbrirPrescricao({ ficha, pedida, nova, voltar = false }: { ficha: DadosDaFicha; pedida?: string; nova: boolean; voltar?: boolean }) {
  const { fuso } = usarPaciente();
  const [parada] = useState(() => paradaDe(ficha));
  const [aberta] = useState(() => abertura(ficha, pedida, nova, diaAtual(fuso)));
  // Em remédio parado, toda dose nova é uma volta. Nenhuma das antigas vale, então não há horário repetido.
  if (parada) return <FormPrescricao ficha={{ ...ficha, prescricoes: [] }} parada={parada} />;
  if (voltar) return <JaEmUso ficha={ficha} />;
  if (aberta.modo === 'trocada') return <PrescricaoTrocada ficha={ficha} atual={aberta.atual} />;
  return <FormPrescricao ficha={ficha} atual={aberta.modo === 'alterar' ? aberta.alvo : undefined} />;
}

function PrescricaoTrocada({ ficha, atual }: { ficha: DadosDaFicha; atual?: Prescricao }) {
  const { fuso } = usarPaciente();
  const roteador = useRouter();
  const voltar = () => roteador.dismissTo(rotaDaFicha(ficha.id));
  return (
    <Tela titulo="Mudar dose ou horário" apoio={ficha.nome} volta={{ rotulo: 'Ficha do remédio', aoTocar: voltar }}>
      <View testID="remedio-prescricao-trocada" style={estilo.grupo}>
        <Texto papel="titulo" forte>
          Esta dose já foi trocada
        </Texto>
        {atual ? (
          <>
            <Texto papel="base">{oQueVale(atual, { unidade: ficha.unidade, fuso, hoje: diaAtual(fuso) })}</Texto>
            <Botao tipo="cheio" rotulo="Mudar a dose atual" aoTocar={() => roteador.replace(rotaDaPrescricao(ficha.id, atual.id))} />
          </>
        ) : (
          <>
            <Texto papel="base">Veja na ficha do remédio o que vale agora.</Texto>
            <Botao tipo="cheio" rotulo="Voltar à ficha" aoTocar={voltar} />
          </>
        )}
      </View>
    </Tela>
  );
}

function JaEmUso({ ficha }: { ficha: DadosDaFicha }) {
  const roteador = useRouter();
  const voltar = () => roteador.dismissTo(rotaDaFicha(ficha.id));
  return (
    <Tela titulo="Voltar a usar" apoio={ficha.nome} volta={{ rotulo: 'Ficha do remédio', aoTocar: voltar }}>
      <View testID="remedio-prescricao-em-uso" style={estilo.grupo}>
        <Texto papel="titulo" forte>
          Este remédio já está em uso
        </Texto>
        <Texto papel="base">Veja na ficha a dose e os horários que valem agora.</Texto>
        <Botao tipo="cheio" rotulo="Ver a ficha" aoTocar={voltar} />
      </View>
    </Tela>
  );
}

// Só para leitura: copiar a dose de antes seria o app sugerindo dose.
function DoseDeAntes({ parada, contexto }: { parada: ParadaDaFicha; contexto: Contexto }) {
  if (parada.prescricoes.length === 0) return null;
  return (
    <View testID="remedio-prescricao-antes">
      <Texto papel="menor" cor="texto-2">
        Dose de antes
      </Texto>
      {parada.prescricoes.map((prescricao) => (
        <Texto key={prescricao.id} papel="base" forte>
          {resumoDe(prescricao, contexto)}
        </Texto>
      ))}
      <Texto papel="base">Copie da receita a dose de agora.</Texto>
    </View>
  );
}

export interface FormPrescricaoProps {
  ficha: DadosDaFicha;
  // Presente na alteração.
  atual?: Prescricao;
  // Presente na volta de um remédio parado: a dose nova encerra a parada.
  parada?: ParadaDaFicha;
}

export function FormPrescricao({ ficha, atual, parada }: FormPrescricaoProps) {
  const { fuso } = usarPaciente();
  const roteador = useRouter();
  const mostraRecado = usarRecado();
  const { hoje, conferirDia } = usarHoje(fuso);
  const contexto: Contexto = { unidade: ficha.unidade, fuso, hoje };
  const leitura = usarDadasHoje(ficha.id, contexto);
  const [partida, setPartida] = useState(() => camposDe(atual));
  const [campos, setCampos] = useState(partida);
  const [erros, setErros] = useState<Erros>({});
  const foco = usarFocoDoFormulario(campos.tipo);
  const envio = usarEnvio({ ficha, atual, parada, campos, partida, contexto, leitura, conferirDia, foco, setErros, setCampos, setPartida });
  // Para onde ir depois de confirmar a saída.
  const [saida, setSaida] = useState<{ aberta: boolean; seguir: () => void }>({ aberta: false, seguir: () => undefined });
  const { alvo, enviando, travado, aberta, falha } = envio;
  const alterando = alvo !== undefined;
  const preencheu = JSON.stringify(campos) !== JSON.stringify(partida);
  const voltar = () => roteador.dismissTo(rotaDaFicha(ficha.id));

  function sairPara(seguir: () => void) {
    if (travado.current) {
      mostraRecado('O envio continua. Veja o resultado na ficha do remédio.', 'andamento');
      seguir();
    } else if (preencheu) setSaida({ aberta: true, seguir });
    else seguir();
  }
  usarVoltarDoAndroid(preencheu || enviando, () => sairPara(voltar));
  usarFecharDaAba(preencheu);

  // Durante o envio nada muda: o que está na tela é o que foi enviado.
  const alterar: Alterar = (parcial) => {
    if (travado.current) return;
    setCampos((atuais) => ({ ...atuais, ...parcial }));
    const corrigidos = Object.keys(parcial).flatMap((campo) => LIGADOS[campo] ?? [campo]);
    setErros((atuais) => Object.fromEntries(Object.entries(atuais).filter(([campo]) => !corrigidos.includes(campo))));
  };

  const grupo: GrupoProps = { campos, erros, alterar, registrar: foco.registrar };
  const comErro = Object.values(erros).filter(Boolean).length;
  return (
    <>
      <Tela
        titulo={parada ? 'Voltar a usar' : alterando ? 'Mudar dose ou horário' : 'Cadastrar dose e horários'}
        apoio={ficha.nome}
        volta={{ rotulo: 'Ficha do remédio', aoTocar: () => sairPara(voltar) }}
        formulario
        rolagem={foco.rolagem}
        acao={
          <Botao
            tipo="cheio"
            rotulo={alterando ? 'Revisar mudança' : 'Revisar dose e horários'}
            ocupado={enviando}
            aoTocar={envio.revisar}
            testID="remedio-prescricao-acao"
          />
        }
      >
        <View style={estilo.pilha} aria-busy={enviando}>
          {parada ? <DoseDeAntes parada={parada} contexto={contexto} /> : null}
          <View style={estilo.grupo}>
            {alvo ? <Texto papel="base">{oQueVale(alvo, contexto)}</Texto> : null}
            <EscolhaDoTipo {...grupo} partida={partida} />
            <CamposDoTipo {...grupo} unidade={ficha.unidade} />
          </View>
          <HorarioRepetido
            outras={comHorarioIgual(ficha.prescricoes, campos, hoje, alvo?.serie_id)}
            contexto={contexto}
            aoAbrir={(outra) => sairPara(() => roteador.replace(rotaDaPrescricao(ficha.id, outra.id)))}
          />
          <AteQuando {...grupo} hoje={hoje} alterando={alterando} />
          {alvo ? (
            <QuandoComeca {...grupo} atual={alvo} hoje={hoje} leitura={leitura} />
          ) : (
            <Texto papel="base">
              {campos.tipo === 'se_necessario' ? 'Vale assim que for salva.' : 'Hoje valem só os horários que ainda não passaram.'}
            </Texto>
          )}
          {alterando ? (
            <Trecho campo="motivo" registrar={foco.registrar}>
              <Campo
                ref={foco.registrar.alvo('motivo')}
                rotulo="Motivo da alteração"
                valor={campos.motivo}
                aoAlterar={(motivo) => alterar({ motivo })}
                linhas={2}
                apoio="Fica no histórico do remédio."
                erro={erros.motivo}
              />
            </Trecho>
          ) : null}
          <View ref={foco.aviso} {...(falha || comErro > 0 ? RECEBE_FOCO : {})}>
            <RegiaoViva urgente>{aberta ? null : <Situacao falha={falha} comErro={comErro} />}</RegiaoViva>
          </View>
        </View>
      </Tela>
      <FolhaDaRevisao envio={envio} voltando={parada !== undefined} ficha={ficha} contexto={contexto} foco={foco} />
      <SairSemSalvar
        aberta={saida.aberta}
        incerto={envio.semResposta}
        aoFicar={() => setSaida({ ...saida, aberta: false })}
        aoSair={saida.seguir}
      />
    </>
  );
}

// Alterar um campo também resolve o erro que mora em outro.
const LIGADOS: Record<string, string[]> = {
  tipo: ['tipo', 'quantidade', 'orientacao', 'referencia', 'horas', 'maximo', 'horarios', 'dias', 'faltam'],
  minutos: ['horas'],
  ate: ['fim'],
  quando: ['fim', 'faltam'],
  horarios: ['horarios', 'faltam'],
  dias: ['dias', 'faltam'],
};

// --- campos -------------------------------------------------------------------

interface GrupoProps {
  campos: Campos;
  erros: Erros;
  alterar: Alterar;
  registrar: Registrar;
}

function Trecho({ campo, registrar, children }: { campo: ComErro; registrar: Registrar; children: ReactNode }) {
  return <View ref={registrar.trecho(campo)}>{children}</View>;
}

function EscolhaDoTipo({ campos, erros, alterar, registrar, partida }: GrupoProps & { partida: Campos }) {
  function escolher(tipo: Tipo) {
    if (tipo === campos.tipo) return;
    // A dose de um tipo não vira a de outro calada. O tipo de partida traz a dele de volta.
    alterar({ tipo, quantidade: tipo === partida.tipo ? partida.quantidade : '' });
  }
  return (
    <Trecho campo="tipo" registrar={registrar}>
      <Seletor ref={registrar.alvo('tipo')} rotulo="Tipo de dose" opcoes={TIPOS} valor={campos.tipo} aoAlterar={escolher} erro={erros.tipo} />
    </Trecho>
  );
}

function CamposDoTipo({ unidade, ...grupo }: GrupoProps & { unidade: DadosDaFicha['unidade'] }) {
  const { campos, erros, alterar, registrar } = grupo;
  if (campos.tipo === null) return null;
  const orientacao = (
    <Trecho campo="orientacao" registrar={registrar}>
      <Campo
        ref={registrar.alvo('orientacao')}
        rotulo="Orientação do médico"
        valor={campos.orientacao}
        aoAlterar={(novo) => alterar({ orientacao: novo })}
        linhas={3}
        apoio={`${campos.tipo === 'variavel' ? '' : 'Opcional. '}Copie da receita. O app mostra este texto e não calcula a dose.`}
        erro={erros.orientacao}
      />
    </Trecho>
  );
  const quantidade = (
    <Trecho campo="quantidade" registrar={registrar}>
      <Campo
        ref={registrar.alvo('quantidade')}
        rotulo={`Quantidade por dose, em ${EM_UNIDADE[unidade]}`}
        tipo="numero"
        valor={campos.quantidade}
        aoAlterar={(novo) => alterar({ quantidade: novo })}
        erro={erros.quantidade}
        testID="remedio-prescricao-quantidade"
      />
    </Trecho>
  );
  if (campos.tipo === 'variavel') {
    return (
      <>
        {orientacao}
        <Trecho campo="referencia" registrar={registrar}>
          <Campo
            ref={registrar.alvo('referencia')}
            rotulo={`Referência por dia, em ${EM_UNIDADE[unidade]}`}
            tipo="numero"
            valor={campos.referencia}
            aoAlterar={(referencia) => alterar({ referencia })}
            apoio="Serve só para a previsão de estoque. Não é a dose."
            erro={erros.referencia}
          />
        </Trecho>
        <Horarios {...grupo} />
        <Dias {...grupo} />
      </>
    );
  }
  return (
    <>
      {quantidade}
      {campos.tipo === 'fixa' ? (
        <>
          <Horarios {...grupo} />
          <Dias {...grupo} />
        </>
      ) : (
        <Limites {...grupo} />
      )}
      {orientacao}
    </>
  );
}

function Limites({ campos, erros, alterar, registrar }: GrupoProps) {
  return (
    <>
      <Trecho campo="horas" registrar={registrar}>
        <View role="group" aria-label="Intervalo mínimo entre doses" style={estilo.junto}>
          <Texto papel="base" forte>
            Intervalo mínimo entre doses
          </Texto>
          <View style={estilo.lado}>
            <View style={estilo.metade}>
              <Campo
                ref={registrar.alvo('horas')}
                rotulo="Horas"
                tipo="numero"
                valor={campos.horas}
                aoAlterar={(horas) => alterar({ horas })}
                erro={erros.horas}
              />
            </View>
            <View style={estilo.metade}>
              <Campo rotulo="Minutos" tipo="numero" valor={campos.minutos} aoAlterar={(minutos) => alterar({ minutos })} />
            </View>
          </View>
        </View>
      </Trecho>
      <Trecho campo="maximo" registrar={registrar}>
        <Campo
          ref={registrar.alvo('maximo')}
          rotulo="Máximo de doses por dia"
          tipo="numero"
          valor={campos.maximo}
          aoAlterar={(maximo) => alterar({ maximo })}
          apoio="Copie os dois limites da receita."
          erro={erros.maximo}
        />
      </Trecho>
    </>
  );
}

// Rótulo de grupo que recebe o foco: no erro, e quando o botão tocado some.
function Rotulo({ texto, nome = texto, ref }: { texto: string; nome?: string; ref: Ref<View> }) {
  return (
    <View ref={ref} aria-label={nome} {...RECEBE_FOCO}>
      <Texto papel="menor" forte>
        {texto}
      </Texto>
    </View>
  );
}

const paraFocar = (elemento: View | null) => elemento as unknown as Focavel | null;

function Horarios({ campos, erros, alterar, registrar }: GrupoProps) {
  const { horarios } = campos;
  const [aberta, setAberta] = useState(false);
  const rotulo = useRef<View>(null);
  const tirou = useRef(false);
  useEffect(() => {
    if (!tirou.current || !rotulo.current) return;
    tirou.current = false;
    focarTrecho(rotulo.current);
  }, [horarios]);

  function tirar(hora: string) {
    tirou.current = true;
    alterar({ horarios: horarios.filter((outra) => outra !== hora), faltam: campos.faltam.filter((outra) => outra !== hora) });
  }
  return (
    <Trecho campo="horarios" registrar={registrar}>
      <View testID="remedio-prescricao-horarios" style={estilo.junto}>
        <Rotulo
          ref={(elemento) => {
            rotulo.current = elemento;
            registrar.alvo('horarios')(paraFocar(elemento));
          }}
          texto="Horários"
          nome={`Horários: ${horariosEscritos(horarios) || 'nenhum'}`}
        />
        <View style={estilo.fichas}>
          {horarios.map((hora) => (
            <Horario key={hora} hora={hora} aoTirar={() => tirar(hora)} />
          ))}
          <View style={estilo.cabe}>
            <Botao rotulo="Adicionar horário" icone="mais" aoTocar={() => setAberta(true)} testID="remedio-prescricao-adicionar" />
          </View>
        </View>
      </View>
      <ErroDeCampo id="erro-horarios" texto={erros.horarios} />
      <Folha aberta={aberta} titulo="Adicionar horário" aoFechar={() => setAberta(false)}>
        <NovoHorario
          horarios={horarios}
          aoAdicionar={(hora) => {
            alterar({ horarios: [...horarios, hora].sort() });
            setAberta(false);
          }}
        />
      </Folha>
    </Trecho>
  );
}

function Horario({ hora, aoTirar }: { hora: string; aoTirar: () => void }) {
  const { cores } = usarTema();
  const foco = usarFoco();
  return (
    <View style={[estilo.ficha, { borderColor: cores.contorno, backgroundColor: cores.superficie }]}>
      <Texto papel="base" forte>
        {horaCurta(hora)}
      </Texto>
      <Pressable
        role="button"
        aria-label={`Tirar ${horaCurta(hora)}`}
        onPress={aoTirar}
        onFocus={foco.onFocus}
        onBlur={foco.onBlur}
        style={[estilo.tirar, foco.contorno]}
      >
        <Icone nome="fechar" tamanho={20} />
      </Pressable>
    </View>
  );
}

// Monta a cada abertura da folha, e o campo começa vazio.
function NovoHorario({ horarios, aoAdicionar }: { horarios: string[]; aoAdicionar: (hora: string) => void }) {
  const [hora, setHora] = useState('');
  const [erro, setErro] = useState<string>();
  const campo = useRef<TextInput>(null);
  function adicionar() {
    const problema = hora === '' ? 'Escreva a hora, por exemplo 9:30.' : horarios.includes(hora) ? `${horaCurta(hora)} já está na lista.` : undefined;
    if (!problema) return aoAdicionar(hora);
    setErro(problema);
    campo.current?.focus();
  }
  return (
    <View style={estilo.grupo}>
      <Hora
        ref={campo}
        rotulo="Hora"
        hora={hora}
        aoAlterar={(nova) => {
          setHora(nova);
          setErro(undefined);
        }}
        erro={erro}
      />
      <Botao tipo="cheio" rotulo="Adicionar" aoTocar={adicionar} testID="remedio-prescricao-hora-adicionar" />
    </View>
  );
}

function Dias({ campos, erros, alterar, registrar }: GrupoProps) {
  const { dias } = campos;
  const rotulo = useRef<View>(null);
  function marcarTodos() {
    alterar({ dias: TODOS_OS_DIAS });
    // O botão some, e o foco precisa de lugar.
    if (rotulo.current) focarTrecho(rotulo.current);
  }
  return (
    <Trecho campo="dias" registrar={registrar}>
      <View role="group" aria-label="Dias" style={estilo.junto}>
        <Rotulo
          ref={(elemento) => {
            rotulo.current = elemento;
            registrar.alvo('dias')(paraFocar(elemento));
          }}
          texto="Dias"
        />
        <View style={estilo.fichas}>
          {DIAS.map((nome, dia) => (
            <Dia
              key={nome}
              nome={nome}
              marcado={dias.includes(dia)}
              aoAlternar={() => alterar({ dias: dias.includes(dia) ? dias.filter((outro) => outro !== dia) : ordenados([...dias, dia]) })}
            />
          ))}
        </View>
        {dias.length < TODOS_OS_DIAS.length ? <Botao rotulo="Todos os dias" aoTocar={marcarTodos} /> : null}
      </View>
      <ErroDeCampo id="erro-dias" texto={erros.dias} />
    </Trecho>
  );
}

type Tecla = { key: string; repeat?: boolean; preventDefault: () => void };

function Dia({ nome, marcado, aoAlternar }: { nome: string; marcado: boolean; aoAlternar: () => void }) {
  const { cores } = usarTema();
  const foco = usarFoco();
  // O Pressable não dispara com Espaço no papel de caixa. A prop é do react-native-web.
  const teclado: object = {
    onKeyDown: (evento: Tecla) => {
      if (evento.key !== ' ') return;
      evento.preventDefault();
      if (!evento.repeat) aoAlternar();
    },
  };
  return (
    <Pressable
      role="checkbox"
      aria-checked={marcado}
      aria-label={nome}
      onPress={aoAlternar}
      {...teclado}
      onFocus={foco.onFocus}
      onBlur={foco.onBlur}
      style={[
        estilo.dia,
        { backgroundColor: marcado ? cores.caneta : cores.superficie, borderColor: marcado ? cores.caneta : cores.contorno },
        foco.contorno,
      ]}
    >
      <Texto papel="menor" cor={marcado ? 'sobre-caneta' : 'texto'} forte={marcado}>
        {nome.slice(0, 3)}
      </Texto>
    </Pressable>
  );
}

function AteQuando({ campos, erros, alterar, registrar, hoje, alterando }: GrupoProps & { hoje: string; alterando: boolean }) {
  const comData = campos.ate === 'data';
  const erro = erros.fim ?? fimAntesDoComeco(campos, { alterando, hoje });
  const daData = useRef<View>(null);
  const daEscolha = useRef<Focavel>(null);
  // O erro da data leva ao campo da data, e o da falta de escolha leva às opções.
  useEffect(() => {
    registrar.alvo('fim')({ focus: () => (comData ? paraFocar(daData.current) : daEscolha.current)?.focus() });
  }, [registrar, comData]);
  return (
    <Trecho campo="fim" registrar={registrar}>
      <View style={estilo.grupo}>
        <Radio
          ref={daEscolha}
          rotulo="Até quando"
          opcoes={ATE}
          valor={campos.ate}
          aoAlterar={(ate) => alterar({ ate })}
          erro={comData ? undefined : erro}
        />
        {comData ? (
          <View ref={daData} testID="remedio-prescricao-fim" {...SO_NA_WEB} style={estilo.junto}>
            <Data rotulo="Último dia com dose" dia={campos.fim || null} hoje={hoje} aoAlterar={(fim) => alterar({ fim })} erro={erro} />
            <Texto papel="menor" cor="texto-2">
              Copie da receita. Neste dia ainda tem dose, e no seguinte não.
            </Texto>
          </View>
        ) : null}
      </View>
    </Trecho>
  );
}

function HorarioRepetido({ outras, contexto, aoAbrir }: { outras: Prescricao[]; contexto: Contexto; aoAbrir?: (outra: Prescricao) => void }) {
  return (
    <RegiaoViva>
      {outras.map((outra) => (
        <Aviso
          key={outra.id}
          tipo="marca"
          titulo="Já existe dose neste horário"
          acao={aoAbrir && { rotulo: 'Mudar dose ou horário', aoTocar: () => aoAbrir(outra) }}
        >
          {`${resumoDe(outra, contexto)}. Se você salvar esta também, as duas doses aparecem.`}
        </Aviso>
      ))}
    </RegiaoViva>
  );
}

// --- quando começa ------------------------------------------------------------

type QuandoComecaProps = GrupoProps & { atual: Prescricao; hoje: string; leitura: Leitura };

function QuandoComeca({ atual, hoje, leitura, ...grupo }: QuandoComecaProps) {
  const { campos, alterar } = grupo;
  const opcoes: OpcaoRadio<Campos['quando']>[] = [
    { valor: 'amanha', rotulo: 'Amanhã', apoio: valeHoje(atual, hoje) ? 'Hoje termina na dose atual.' : 'Hoje nada muda.' },
    {
      valor: 'agora',
      rotulo: 'Começar agora',
      apoio: campos.tipo === 'se_necessario' ? 'A dose atual deixa de valer.' : 'Você marca quais doses ainda faltam hoje.',
    },
  ];
  return (
    <View style={estilo.grupo}>
      <Radio rotulo="Quando começa" opcoes={opcoes} valor={campos.quando} aoAlterar={(quando) => alterar({ quando })} colunas={1} />
      {campos.quando === 'agora' ? (
        <>
          <JaDadas leitura={leitura} />
          {campos.tipo === 'se_necessario' ? null : <Faltam {...grupo} hoje={hoje} dadas={leitura.dadas} />}
        </>
      ) : null}
    </View>
  );
}

function JaDadas({ leitura: { estado, dadas, tentar } }: { leitura: Leitura }) {
  return (
    <View testID="remedio-prescricao-dadas" style={estilo.junto}>
      <Texto papel="base" forte>
        Já dadas hoje
      </Texto>
      <RegiaoViva>
        {estado === 'esperando' ? <Texto papel="base">Buscando as doses de hoje.</Texto> : null}
        {estado === 'falhou' ? <Texto papel="base">Não deu para ler as doses de hoje. Sem elas, não dá para começar agora.</Texto> : null}
        {estado === 'pronta' && dadas.length === 0 ? <Texto papel="base">Nenhuma</Texto> : null}
        {estado === 'pronta' ? dadas.map(({ id, texto }) => <Texto key={id} papel="base">{texto}</Texto>) : null}
      </RegiaoViva>
      {estado === 'falhou' ? <Botao rotulo="Tentar de novo" aoTocar={tentar} /> : null}
    </View>
  );
}

function Faltam({ campos, erros, alterar, registrar, hoje, dadas }: GrupoProps & { hoje: string; dadas: Dada[] }) {
  const marcados = faltamHoje(campos, hoje);
  const temDose = hojeÉDiaDeDose(campos, hoje);
  const alternar = (hora: string) => (marcada: boolean) =>
    alterar({ marcadosEm: hoje, faltam: marcada ? [...marcados, hora] : marcados.filter((outra) => outra !== hora) });
  return (
    <Trecho campo="faltam" registrar={registrar}>
      <View testID="remedio-prescricao-faltam" style={estilo.junto}>
        <Rotulo ref={(elemento) => registrar.alvo('faltam')(paraFocar(elemento))} texto="Quais horários ainda faltam hoje?" />
        {temDose
          ? campos.horarios.map((hora) => (
              <Caixa key={hora} rotulo={rotuloDaCaixa(hora, dadas)} marcada={marcados.includes(hora)} aoAlterar={alternar(hora)} />
            ))
          : null}
        <RegiaoViva>
          <Texto papel="base">
            {`${temDose ? '' : `Hoje é ${DIAS[diaDaSemana(hoje)]}, e não é um dos dias escolhidos. `}${fraseDoQueFalta(marcados)}`}
          </Texto>
        </RegiaoViva>
      </View>
      <ErroDeCampo id="erro-faltam" texto={erros.faltam} />
    </Trecho>
  );
}

function fraseDoQueFalta(horarios: string[]): string {
  return horarios.length > 0 ? `Ainda faltam hoje: ${horariosEscritos(horarios)}.` : 'Hoje não terá outra dose.';
}

// --- revisão ------------------------------------------------------------------

function Situacao({ falha, comErro }: { falha: Falha | null; comErro: number }) {
  if (comErro > 0) return <AvisoDeCampos quantos={comErro} />;
  return falha ? <Aviso tipo="atraso" titulo={falha.titulo}>{falha.frase}</Aviso> : null;
}

interface FolhaDaRevisaoProps {
  envio: ReturnType<typeof usarEnvio>;
  voltando: boolean;
  ficha: DadosDaFicha;
  contexto: Contexto;
  foco: FocoDoFormulario;
}

function FolhaDaRevisao({ envio, voltando, ficha, contexto, foco }: FolhaDaRevisaoProps) {
  const { alvo, aberta, revisao, desatualizada, outra, fechar } = envio;
  const titulo = voltando ? 'Voltar a usar' : alvo ? 'Revisar mudança' : 'Revisar dose e horários';
  return (
    <Folha aberta={aberta} titulo={outra ? 'Confira o que foi salvo' : titulo} aoFechar={fechar} aoAbrir={envio.assentar}>
      <VidaDaFolha aoAbrir={foco.folhaAbriu} aoSumir={foco.folhaSumiu} />
      {outra ? (
        <Gravada {...outra} contexto={contexto} aoAlterar={envio.alterarGravada} aoSair={fechar} />
      ) : desatualizada ? (
        <Desatualizada atual={desatualizada.atual} incerto={desatualizada.incerto} contexto={contexto} aoContinuar={envio.adotarAtual} />
      ) : revisao ? (
        <Conferencia envio={envio} voltando={voltando} revisao={revisao} ficha={ficha} contexto={contexto} />
      ) : null}
    </Folha>
  );
}

// O Modal devolve o foco ao botão que o abriu só quando some, depois da animação. O foco no campo com
// erro espera por isso, senão seria puxado de volta.
function VidaDaFolha({ aoAbrir, aoSumir }: { aoAbrir: () => void; aoSumir: () => void }) {
  const chamadas = useRef({ aoAbrir, aoSumir });
  useEffect(() => {
    chamadas.current = { aoAbrir, aoSumir };
  });
  useEffect(() => {
    chamadas.current.aoAbrir();
    return () => chamadas.current.aoSumir();
  }, []);
  return null;
}

type ConferenciaProps = Omit<FolhaDaRevisaoProps, 'foco'> & { revisao: Revisao };

function Conferencia({ envio, voltando, revisao, ficha, contexto }: ConferenciaProps) {
  const { alvo, falha, enviando } = envio;
  const { regra } = revisao;
  const repetidas = comHorarioIgual(ficha.prescricoes, { ...regra, dias: regra.dias_semana }, contexto.hoje, alvo?.serie_id);
  return (
    <View testID="remedio-prescricao-revisao" style={estilo.grupo} aria-busy={enviando}>
      <Ficha pares={[{ rotulo: 'Remédio', valor: ficha.nome }]} />
      {alvo ? <Trocas trocas={trocasDaRegra(alvo, regra, contexto)} era="atual" agora="passa a ser" /> : null}
      <Ficha pares={paresDaRevisao(revisao, contexto)} />
      <HorarioRepetido outras={repetidas} contexto={contexto} />
      {alvo || regra.tipo === 'se_necessario' ? null : <Texto papel="base">Hoje valem só os horários que ainda não passaram.</Texto>}
      <RegiaoViva urgente>
        <Situacao falha={falha} comErro={0} />
      </RegiaoViva>
      {/* O mesmo botão muda de papel, para o foco do teclado não se perder. */}
      <Botao
        tipo="cheio"
        rotulo={rotuloDoEnvio(falha, voltando)}
        ocupado={enviando}
        aoTocar={falha?.verFicha ? envio.verFicha : falha?.definitiva ? envio.fechar : envio.salvar}
        testID="remedio-prescricao-salvar"
      />
    </View>
  );
}

function rotuloDoEnvio(falha: Falha | null, voltando: boolean): string {
  if (!falha) return voltando ? 'Voltar a usar' : 'Salvar dose e horários';
  if (falha.verFicha) return 'Ver a ficha';
  if (falha.definitiva) return 'Fechar';
  return falha.confirma ? 'Voltar a usar mesmo assim' : 'Tentar de novo';
}

interface GravadaProps {
  gravada: Prescricao;
  frase: string;
  contexto: Contexto;
  aoAlterar: () => void;
  aoSair: () => void;
}

// Fica até a pessoa sair: um recado some, e a próxima dose sairia com o que ela não conferiu.
function Gravada({ gravada, frase, contexto, aoAlterar, aoSair }: GravadaProps) {
  const topo = useRef<View>(null);
  // O botão tocado sumiu com a revisão, e o foco precisa de lugar.
  useEffect(() => {
    if (topo.current) focarTrecho(topo.current);
  }, []);
  return (
    <View testID="remedio-prescricao-gravada" style={estilo.grupo}>
      <View ref={topo} {...RECEBE_FOCO}>
        <Aviso tipo="atraso" titulo="O que vale é diferente">
          {frase}
        </Aviso>
      </View>
      <Ficha
        pares={[
          ...paresDe(gravada, contexto),
          { rotulo: 'Começa', valor: diaEscrito(gravada.inicio, contexto.hoje) },
          { rotulo: `Só em ${diaEscrito(gravada.inicio, contexto.hoje)}`, valor: primeiroDia(gravada, contexto.hoje) },
        ]}
      />
      <Botao tipo="cheio" rotulo="Mudar esta dose" aoTocar={aoAlterar} />
      <Botao rotulo="Ver a ficha" aoTocar={aoSair} />
    </View>
  );
}

function paresDaRevisao({ regra, corpo, dia }: Revisao, contexto: Contexto): ParFicha[] {
  if (!('motivo' in corpo)) return paresDe(regra, contexto);
  const { comecar_agora: agora, horarios_primeiro_dia: primeiroDia, motivo } = corpo;
  return [
    // A regra inteira, mesmo o que não muda aqui: parte dela pode ter vindo de outra pessoa.
    ...paresDe(regra, contexto).filter(({ rotulo }) => rotulo !== 'Até'),
    { rotulo: 'Começa', valor: agora ? 'agora' : `amanhã, ${diaEscrito(somarDias(dia, 1), dia)}` },
    { rotulo: 'Até', valor: fimEscrito(regra, dia) },
    { rotulo: 'Faltam hoje', valor: primeiroDia ? horariosEscritos(primeiroDia) || 'Hoje não terá outra dose.' : null },
    { rotulo: 'Motivo', valor: motivo },
  ];
}

interface DesatualizadaProps {
  atual: Prescricao;
  incerto: boolean;
  contexto: Contexto;
  aoContinuar: () => void;
}

function Desatualizada({ atual, incerto, contexto, aoContinuar }: DesatualizadaProps) {
  const topo = useRef<View>(null);
  // O botão tocado sumiu com a revisão, e o foco precisa de lugar.
  useEffect(() => {
    if (topo.current) focarTrecho(topo.current);
  }, []);
  return (
    <View testID="remedio-prescricao-desatualizada" style={estilo.grupo}>
      <View ref={topo} {...RECEBE_FOCO}>
        <Texto papel="base" forte>
          {incerto ? 'Esta dose já foi mudada. Pode ter sido a sua tentativa anterior.' : 'Esta dose foi mudada enquanto você escrevia.'}
        </Texto>
      </View>
      <Texto papel="base">Sua mudança não foi salva. Confira a dose atual:</Texto>
      <Ficha
        pares={[
          ...paresDe(atual, contexto),
          { rotulo: 'Desde', valor: diaEscrito(atual.inicio, contexto.hoje) },
          { rotulo: 'Registrada por', valor: atual.autor.nome },
        ]}
      />
      <Texto papel="base">Só o que você mudou continua aqui. O resto passa a ser o desta dose. Revise de novo.</Texto>
      <Botao tipo="cheio" rotulo="Já conferi, revisar de novo" aoTocar={aoContinuar} testID="remedio-prescricao-conferi" />
    </View>
  );
}

// --- comportamento ------------------------------------------------------------

function diaAtual(fuso: string): string {
  return diaEHora(new Date().toISOString(), fuso).dia;
}

// O dia vira com a tela aberta, e a equipe registra dose enquanto isso.
function usarHoje(fuso: string) {
  const { id: paciente } = usarPaciente();
  const consultas = useQueryClient();
  const [hoje, setHoje] = useState(() => diaAtual(fuso));
  const jaVista = useRef(false);
  useFocusEffect(
    useCallback(() => {
      const atualizar = () => {
        setHoje(diaAtual(fuso));
        void consultas.invalidateQueries({ queryKey: [paciente, 'doses'] });
      };
      // Na primeira vez, a consulta já sai sozinha.
      if (jaVista.current) atualizar();
      jaVista.current = true;
      const relogio = setInterval(atualizar, MINUTO_MS);
      const assinatura = AppState.addEventListener('change', (estado) => {
        if (estado === 'active') atualizar();
      });
      return () => {
        clearInterval(relogio);
        assinatura.remove();
      };
    }, [consultas, paciente, fuso]),
  );
  // Diz se a tela ainda está no dia certo. Entre dois minutos, o dia pode ter virado.
  const conferirDia = (dia: string) => {
    const real = diaAtual(fuso);
    setHoje(real);
    return real === dia;
  };
  return { hoje, conferirDia };
}

// O recusado não virou registro.
function daPessoa(pendentes: EnvioNaFila[], paciente: string): EnvioNaFila[] {
  return pendentes.filter(({ rota, situacao }) => situacao !== 'recusado' && rota === rotaDasDoses(paciente));
}

function usarDadasHoje(remedio: string, contexto: Contexto): Leitura {
  const { id: paciente } = usarPaciente();
  const { pendentes } = usarFila();
  const { data, isError, isFetchedAfterMount, fetchStatus, refetch } = usarDoses(paciente, { dia: contexto.hoje });
  const tentar = () => void refetch();
  if (isError || (fetchStatus === 'paused' && !isFetchedAfterMount)) return { estado: 'falhou', dadas: [], tentar };
  // Dado guardado de outra tela pode não ter a dose de há pouco.
  if (!data || !isFetchedAfterMount || data.dia !== contexto.hoje) return { estado: 'esperando', dadas: [], tentar };
  return { estado: 'pronta', dadas: dadasHoje(data, remedio, contexto, daPessoa(pendentes, paciente)), tentar };
}

type FocoDoFormulario = ReturnType<typeof usarFocoDoFormulario>;

function usarFocoDoFormulario(tipo: Tipo | null) {
  const rolagem = useRef<RolagemDaTela>(null);
  const aviso = useRef<View>(null);
  const alvos = useRef<Partial<Record<ComErro, Focavel | null>>>({});
  const trechos = useRef<Partial<Record<ComErro, View | null>>>({});
  const pendente = useRef<ComErro | 'aviso' | null>(null);
  const comFolha = useRef(false);
  const emFoco = usarEmFoco();
  const [pedido, setPedido] = useState(0);

  const cumprir = useCallback(() => {
    const campo = pendente.current;
    // Com outra tela por cima, o foco é dela.
    if (!campo || comFolha.current || !emFoco.current) return;
    pendente.current = null;
    if (campo === 'aviso') {
      if (aviso.current) rolagem.current?.irAte(aviso.current);
      return;
    }
    const trecho = trechos.current[campo];
    // No aparelho, o foco num botão não rola a tela até ele.
    if (Platform.OS !== 'web' && trecho) rolagem.current?.irAte(trecho);
    alvos.current[campo]?.focus();
    // Na web, o foco rola só até o campo caber, e a mensagem embaixo dele ficaria fora da vista.
    if (Platform.OS === 'web') (trecho as unknown as { scrollIntoView?: (opcoes: object) => void } | null)?.scrollIntoView?.({ block: 'center' });
  }, [emFoco]);
  // Depois de a mensagem entrar na tela.
  useEffect(cumprir, [cumprir, pedido]);

  const pedir = (campo: ComErro | 'aviso') => {
    pendente.current = campo;
    setPedido((antes) => antes + 1);
  };
  const [registrar] = useState<Registrar>(() => ({
    alvo: (campo) => (elemento) => void (alvos.current[campo] = elemento),
    trecho: (campo) => (elemento) => void (trechos.current[campo] = elemento),
  }));
  return {
    rolagem,
    aviso,
    registrar,
    emFoco,
    irAoAviso: () => pedir('aviso'),
    irAoPrimeiro: (erros: Erros) => {
      const primeiro = ORDEM[tipo ?? 'fixa'].find((campo) => erros[campo]);
      if (primeiro) pedir(primeiro);
    },
    folhaAbriu: () => {
      comFolha.current = true;
    },
    folhaSumiu: () => {
      comFolha.current = false;
      cumprir();
    },
  };
}

function usarEmFoco() {
  const emFoco = useRef(false);
  useFocusEffect(
    useCallback(() => {
      emFoco.current = true;
      return () => {
        emFoco.current = false;
      };
    }, []),
  );
  return emFoco;
}

// O envio pode terminar com a pessoa já em outra tela, e navegar ali fecharia a tela dela. Se esta tela
// só ficou atrás de outra, a volta para cá é que segue adiante.
function usarConclusao(seguir: () => void) {
  const emFoco = usarEmFoco();
  const pronta = useRef(false);
  const seguirAtual = useRef(seguir);
  useEffect(() => {
    seguirAtual.current = seguir;
  });
  useFocusEffect(
    useCallback(() => {
      if (pronta.current) seguirAtual.current();
    }, []),
  );
  return () => {
    pronta.current = true;
    if (emFoco.current) seguirAtual.current();
  };
}

interface DadosDoEnvio {
  ficha: DadosDaFicha;
  atual?: Prescricao;
  parada?: ParadaDaFicha;
  campos: Campos;
  contexto: Contexto;
  leitura: Leitura;
  conferirDia: (dia: string) => boolean;
  foco: FocoDoFormulario;
  setErros: (erros: Erros) => void;
  // Como a tela abriu: o que difere daqui foi a pessoa que mexeu.
  partida: Campos;
  setCampos: (campos: Campos) => void;
  setPartida: (campos: Campos) => void;
}

// O segundo toque de quem tocou duas vezes em Revisar cai onde o botão de salvar aparece.
const ASSENTAR_MS = 600;

const chaveDas = (dadas: Dada[]) => JSON.stringify(dadas);
const éAgora = (corpo: Corpo) => 'comecar_agora' in corpo && corpo.comecar_agora;

function usarEnvio({ ficha, atual, parada, campos, partida, contexto, leitura, conferirDia, foco, setErros, setCampos, setPartida }: DadosDoEnvio) {
  const { id: paciente } = usarPaciente();
  const { pendentes } = usarFila();
  const roteador = useRouter();
  const consultas = useQueryClient();
  const mostraRecado = usarRecado();
  const { hoje } = contexto;
  // Quem recebe a alteração. Muda quando a pessoa confere a prescrição de outra.
  const [alvo, setAlvo] = useState(atual);
  // Um id por preenchimento: tentar de novo não grava duas vezes.
  const [id, setId] = useState(novoId);
  const [revisao, setRevisao] = useState<Revisao | null>(null);
  const [aberta, setAberta] = useState(false);
  const [desatualizada, setDesatualizada] = useState<{ atual: Prescricao; incerto: boolean } | null>(null);
  // O servidor gravou uma prescrição diferente da conferida. A tela só sai depois de a pessoa ver.
  const [outra, setOutra] = useState<{ gravada: Prescricao; frase: string } | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [enviando, setEnviando] = useState(false);
  // O que foi em cada tentativa sem resposta. O servidor pode ter gravado qualquer uma.
  const [incertos, setIncertos] = useState<string[]>([]);
  // A pessoa viu que há outro remédio com o mesmo nome. Vale até revisar de novo.
  const confirmaNome = useRef(false);
  // Trava síncrona: dois toques no mesmo instante não chegam a enviar duas vezes.
  const travado = useRef(false);
  const folhaAberta = useRef(false);
  const assentou = useRef(0);
  useEffect(() => {
    folhaAberta.current = aberta;
  }, [aberta]);
  const concluir = usarConclusao(() => roteador.dismissTo(rotaDaFicha(ficha.id)));
  const rota = `/api/pacientes/${encodeURIComponent(paciente)}`;
  const rotaDoRemedio = `${rota}/remedios/${encodeURIComponent(ficha.id)}`;

  function falhar(nova: Falha) {
    setAberta(false);
    setErros({});
    setFalha(nova);
    foco.irAoAviso();
    avisarDeFora(
      incertos.length > 0
        ? 'Uma tentativa anterior pode ter salvado a dose e os horários. Confira a ficha do remédio.'
        : `Não salvou a dose e os horários. ${nova.titulo}.`,
    );
  }

  function mostrarErros(erros: Erros) {
    setAberta(false);
    setFalha(null);
    setErros(erros);
    foco.irAoPrimeiro(erros);
  }

  function assentar() {
    assentou.current = Date.now();
  }

  function salvar() {
    const passou = Date.now() - assentou.current;
    // Relógio do aparelho que volta no tempo não pode travar o botão.
    if (passou >= 0 && passou < ASSENTAR_MS) return;
    if (falha?.confirma) confirmaNome.current = true;
    void enviar();
  }

  function prepararRevisao(base: Prescricao | undefined, preenchido = campos) {
    const momento = { alterando: base !== undefined, hoje };
    if (!conferirDia(hoje)) return falhar(DIA_VIROU);
    const lido = ler(preenchido, momento);
    if ('erros' in lido) return mostrarErros(lido.erros);
    const corpo = corpoDe(lido.regra, preenchido, momento);
    if (éAgora(corpo) && leitura.estado !== 'pronta') return falhar(SEM_AS_DOSES);
    // Começar hoje o que só valeria amanhã já é uma alteração.
    const antecipa = éAgora(corpo) && base !== undefined && base.inicio > hoje;
    if (base && mesmaRegra(base, lido.regra) && !antecipa) return falhar(NADA_MUDOU);
    setErros({});
    setFalha(null);
    confirmaNome.current = false;
    setRevisao({ regra: lido.regra, corpo, dia: hoje, dadas: chaveDas(leitura.dadas) });
    assentar();
    setAberta(true);
  }

  function revisar() {
    if (travado.current) return;
    // Fechar a folha não é conferir a prescrição de outra pessoa.
    if (desatualizada) setAberta(true);
    else prepararRevisao(alvo);
  }

  function adotarAtual() {
    if (!desatualizada) return;
    setAlvo(desatualizada.atual);
    // O id anterior foi recusado junto com a prescrição antiga.
    setId(novoId());
    setIncertos([]);
    setDesatualizada(null);
    const base = camposDe(desatualizada.atual);
    const juntos = reaplicar(campos, partida, base);
    setPartida(base);
    if (campos.quando === 'agora' && !mesmosHorarios(campos, juntos)) {
      setCampos({ ...juntos, faltam: [], marcadosEm: '' });
      return falhar(HORARIOS_MUDARAM);
    }
    setCampos(juntos);
    prepararRevisao(desatualizada.atual, juntos);
  }

  async function enviar() {
    if (travado.current || !revisao) return;
    const { corpo, regra, dia, dadas } = revisao;
    if (!conferirDia(dia)) return falhar(DIA_VIROU);
    if (éAgora(corpo) && leitura.estado !== 'pronta') return falhar(SEM_AS_DOSES);
    travado.current = true;
    // No Android, o toque no botão não tira o foco do campo.
    if (Platform.OS !== 'web') Keyboard.dismiss();
    setFalha(null);
    setEnviando(true);
    if (éAgora(corpo) && !(await dosesConferem(dia, dadas))) {
      travado.current = false;
      setEnviando(false);
      return;
    }
    const destino = alvo ? `${rota}/prescricoes/${encodeURIComponent(alvo.id)}/alterar` : `${rotaDoRemedio}/prescricoes`;
    try {
      const gravada = await pedir<Prescricao>('POST', destino, { ...corpo, id, ...daVolta() });
      // A ficha guardada ainda ofereceria desfazer uma parada que já terminou.
      if (parada && gravada.encerrada_em) await receberEncerrada();
      else {
        if (parada) {
          consultas.setQueryData<DadosDaFicha>([paciente, 'remedios', ficha.id], (antes) => antes && { ...antes, parada: null, prescricoes: [gravada] });
        }
        receber(gravada, regra, corpo, dia);
      }
    } catch (erro) {
      await recusar(erro, corpo);
      travado.current = false;
      setEnviando(false);
    }
    // Sem resposta, o servidor pode ter gravado: a ficha confere.
    for (const nome of ['remedios', 'doses']) void consultas.invalidateQueries({ queryKey: [paciente, nome] });
  }

  function daVolta(): Pick<NovaPrescricao, 'parada' | 'confirma_nome'> {
    if (!parada) return {};
    return { parada: parada.id, ...(confirmaNome.current ? { confirma_nome: true } : {}) };
  }

  // Outra pessoa pode ter dado uma dose depois da última consulta.
  async function dosesConferem(dia: string, dadas: string): Promise<boolean> {
    try {
      const lidas = await pedir<DosesDoDia>('GET', `${rota}/doses?dia=${dia}`);
      consultas.setQueryData([paciente, 'doses', { dia }], lidas);
      // A leitura pode atravessar a meia-noite, e as marcas são da véspera.
      if (!conferirDia(dia)) falhar(DIA_VIROU);
      else if (chaveDas(dadasHoje(lidas, ficha.id, contexto, daPessoa(pendentes, paciente))) !== dadas) falhar(DOSES_MUDARAM);
      else return true;
    } catch (erro) {
      recusarNaFolha(deixaDuvida(erro) ? SEM_CONFERIR : falhaDoEnvio(erro, incertos.length > 0, alvo !== undefined));
    }
    return false;
  }

  // Depois de gravar, a trava fica: a tela está de saída.
  function receber(gravada: Prescricao, regra: Regra, corpo: Corpo, dia: string) {
    const outroPedido = incertos.some((anterior) => anterior !== JSON.stringify(corpo));
    if (gravouOutra(gravada, regra, corpo, dia)) {
      const frase = recadoDeOutra(gravada, outroPedido, outroComeco(gravada, corpo, dia));
      if (foco.emFoco.current) {
        setOutra({ gravada, frase });
        setAberta(true);
        return;
      }
      mostraRecado(frase, 'atraso');
    } else if (outroPedido) mostraRecado('Dose e horários salvos. Confira no histórico qual motivo ficou.');
    else if (parada) mostraRecado(`${ficha.nome} voltou a ser usado`);
    else mostraRecado(!alvo ? 'Dose e horários cadastrados' : éAgora(corpo) ? 'Dose e horários mudados. Valem a partir de agora' : 'Dose e horários mudados. Valem a partir de amanhã');
    setAberta(false);
    concluir();
  }

  // O reenvio devolve a primeira gravação. Encerrada, outra pessoa parou o remédio de novo, e
  // talvez já tenha voltado: só a ficha diz se ele está parado.
  async function receberEncerrada() {
    let recado = `A dose de ${ficha.nome} que você salvou já não vale. Confira a ficha.`;
    try {
      const nova = await pedir<DadosDaFicha>('GET', rotaDoRemedio);
      consultas.setQueryData([paciente, 'remedios', ficha.id], nova);
      recado = paradaDe(nova) ? `${ficha.nome} está parado. Confira a ficha.` : `${ficha.nome} já mudou depois da sua tentativa. Confira a ficha.`;
    } catch {
      // Sem a leitura, o recado diz só o que a gravação provou.
    }
    mostraRecado(recado, 'atraso');
    setAberta(false);
    concluir();
  }

  // O que ficou gravado não é o que a pessoa acabou de conferir.
  function recadoDeOutra(gravada: Prescricao, outroPedido: boolean, diaVirou: boolean): string {
    if (outroPedido) return 'A primeira tentativa já tinha salvado a dose e os horários. O que você mudou depois não entrou.';
    if (!diaVirou) return 'Dose e horários salvos, mas diferentes do que você conferiu.';
    return `Dose e horários salvos, mas o dia virou. Valem a partir de ${diaEscrito(gravada.inicio, diaAtual(contexto.fuso))}. Confira as doses de hoje.`;
  }

  async function recusar(erro: unknown, corpo: Corpo) {
    if (erro instanceof FalhaDaApi && erro.codigo === 'prescricao_desatualizada' && alvo) return lerAtual(alvo);
    if (deixaDuvida(erro)) setIncertos((antes) => [...antes, JSON.stringify(corpo)]);
    if (erro instanceof FalhaDaApi && erro.codigo === 'id_em_uso') {
      setId(novoId());
      setIncertos([]);
    }
    const recusados = visiveis(errosDaRecusa(erro), campos);
    if (Object.keys(recusados).length > 0) {
      mostrarErros(recusados);
      avisarDeFora('Não salvou a dose e os horários. Confira o que você preencheu.');
    } else recusarNaFolha(falhaDoEnvio(erro, incertos.length > 0, alvo !== undefined));
  }

  // A falha fica na folha, com o botão de tentar. Com a folha fechada, vai para a tela.
  function recusarNaFolha(nova: Falha) {
    setFalha(nova);
    if (!folhaAberta.current) foco.irAoAviso();
    avisarDeFora(`${nova.titulo}. Confira a ficha do remédio.`);
  }

  // Quem já saiu não vê o erro da tela.
  function avisarDeFora(texto: string) {
    if (!foco.emFoco.current) mostraRecado(texto, 'atraso');
  }

  async function lerAtual({ serie_id }: Prescricao) {
    try {
      const nova = await pedir<DadosDaFicha>('GET', rotaDoRemedio);
      consultas.setQueryData([paciente, 'remedios', ficha.id], nova);
      const vigente = atualDaSerie(nova.prescricoes, serie_id);
      if (!vigente) return recusarNaFolha(SEM_ATUAL);
      setDesatualizada({ atual: vigente, incerto: incertos.length > 0 });
      if (!folhaAberta.current) recusarNaFolha(OUTRA_ALTEROU);
    } catch {
      recusarNaFolha(OUTRA_ALTEROU_SEM_LER);
    }
  }

  return {
    alvo,
    revisao,
    aberta,
    desatualizada,
    outra,
    falha,
    enviando,
    travado,
    semResposta: incertos.length > 0,
    revisar,
    assentar,
    salvar,
    adotarAtual,
    // Com a gravada na tela não há mais o que enviar: fechar leva à ficha.
    fechar: () => {
      setAberta(false);
      if (outra) concluir();
    },
    verFicha: () => {
      setAberta(false);
      concluir();
    },
    alterarGravada: () => {
      if (!outra) return;
      setAberta(false);
      roteador.replace(rotaDaPrescricao(ficha.id, outra.gravada.id));
    },
  };
}

const OUTRA_ALTEROU: Falha = { titulo: 'Esta dose já foi mudada', frase: 'A sua mudança não foi salva. Toque em Revisar mudança para ver a atual.' };
const OUTRA_ALTEROU_SEM_LER: Falha = {
  titulo: 'Esta dose já foi mudada',
  frase: 'A sua mudança não foi salva, e não deu para ler a dose atual. Tente de novo.',
};
const SEM_ATUAL: Falha = {
  titulo: 'Esta dose não vale mais',
  frase: 'A sua mudança não foi salva. Confira a ficha do remédio.',
  definitiva: true,
};

// Erro de campo que não está na tela viraria uma recusa sem explicação.
function visiveis(erros: Erros, { tipo, quando }: Campos): Erros {
  const naTela = ORDEM[tipo ?? 'fixa'];
  return Object.fromEntries(
    Object.entries(erros).filter(([campo]) => naTela.includes(campo as ComErro) && (campo !== 'faltam' || quando === 'agora')),
  );
}

const JA_VOLTOU: Falha = { titulo: 'Este remédio já está em uso', frase: 'Pode ter sido a sua tentativa anterior. Confira a ficha.', definitiva: true, verFicha: true };
const DA_PARADA: Partial<Record<string, Falha>> = {
  nome_repetido: {
    titulo: 'Já existe outro remédio com este nome em uso',
    frase: 'Confira se não é o mesmo remédio. Com os dois em uso, as doses dos dois aparecem.',
    confirma: true,
  },
  remedio_em_uso: { titulo: 'Outra pessoa já voltou a usar este remédio', frase: 'A sua dose não foi salva. Confira a ficha.', definitiva: true, verFicha: true },
  remedio_parado: { titulo: 'Este remédio parou de ser usado', frase: 'A dose e os horários não foram salvos. Confira a ficha.', definitiva: true, verFicha: true },
};

function falhaDoEnvio(erro: unknown, jaIncerto: boolean, alterando: boolean): Falha {
  if (deixaDuvida(erro)) {
    return { titulo: 'Não deu para saber se salvou', frase: 'Confira a internet e tente de novo. A mesma dose não entra duas vezes.' };
  }
  const { status, codigo } = erro as FalhaDaApi;
  if (status === 403) return { titulo: 'Você não pode mudar esta dose', frase: 'O seu acesso a esta pessoa mudou. Nada foi salvo agora.', definitiva: true };
  if (status === 404) {
    const oQue = alterando ? 'Dose e horários não encontrados' : 'Remédio não encontrado';
    return { titulo: oQue, frase: 'Pode ter sido apagado. Volte para Remédios e confira.', definitiva: true };
  }
  const daParada = DA_PARADA[codigo];
  if (daParada) return codigo === 'remedio_em_uso' && jaIncerto ? JA_VOLTOU : daParada;
  if (codigo === 'id_em_uso') return { titulo: 'Não salvou', frase: 'O que você escreveu continua aqui. Tente de novo.' };
  // A recusa de agora não desfaz a dúvida de uma tentativa anterior.
  if (jaIncerto) return { titulo: 'Não deu para saber se salvou', frase: 'Uma tentativa anterior pode ter entrado. Confira a ficha do remédio.' };
  return { titulo: 'Não salvou', frase: 'O que você escreveu continua aqui. Confira e tente de novo.' };
}

// O foco por código: na web pede tabIndex, e no Android, elemento acessível.
const RECEBE_FOCO = Platform.OS === 'web' ? ({ tabIndex: -1 } as const) : { accessible: true };
// Em volta de controles, `accessible` juntaria todos num elemento só no Android.
const SO_NA_WEB = Platform.OS === 'web' ? ({ tabIndex: -1 } as const) : {};

const estilo = StyleSheet.create({
  pilha: { gap: tokens.espaco[6] },
  grupo: { gap: tokens.espaco[4] },
  junto: { gap: tokens.espaco[2] },
  lado: { flexDirection: 'row', alignItems: 'flex-start', gap: tokens.espaco[2] },
  metade: { flex: 1, minWidth: 0 },
  // Com letra grande, o rótulo quebra em vez de sair da tela.
  cabe: { maxWidth: '100%' },
  fichas: { flexDirection: 'row', flexWrap: 'wrap', gap: tokens.espaco[2] },
  ficha: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: tokens.espaco[3],
    borderWidth: 2,
    borderRadius: tokens.raio.controle,
  },
  tirar: {
    minWidth: tokens.medida.alvoToque,
    minHeight: tokens.medida.alvoToque,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: tokens.raio.item,
  },
  dia: {
    minWidth: 60,
    minHeight: tokens.medida.alvoToque,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderRadius: tokens.raio.controle,
  },
});
