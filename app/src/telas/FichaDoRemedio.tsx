import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, Keyboard, Platform, Pressable, StyleSheet, useWindowDimensions, View, type TextInput } from 'react-native';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { FalhaDaApi, pedir, usarPaciente } from '../api/cliente';
import { deixaDuvida } from '../api/duvida';
import { usarAlteracoes, usarRemedio } from '../api/consultas';
import type { components } from '../api/tipos';
import { novoId } from '../api/uuid';
import { Aviso } from '../componentes/Aviso';
import { Botao } from '../componentes/Botao';
import { Campo } from '../componentes/Campo';
import { Estado, type EstadoProps } from '../componentes/Estado';
import { Ficha, type ParFicha } from '../componentes/Ficha';
import { Folha } from '../componentes/Folha';
import { usarFoco } from '../componentes/foco';
import { Icone, type NomeIcone } from '../componentes/Icone';
import { Recolhivel } from '../componentes/Recolhivel';
import { usarRecado } from '../componentes/Recado';
import { RegiaoViva } from '../componentes/RegiaoViva';
import { Tela } from '../componentes/Tela';
import { Texto } from '../componentes/Texto';
import { comUnidade } from '../formato/quantidade';
import { diaDaSemana, diaEHora, somarDias } from '../formato/tempo';
import { usarTema } from '../tema/tema';
import { tokens, type NomeCor } from '../tema/tokens';
import {
  contar,
  diaEscrito,
  diasEscritos,
  DOSE_VARIAVEL,
  duracaoEscrita,
  Historico,
  horariosEscritos,
  momentoEscrito,
  Trocas,
  trocasDe,
  VIAS,
  type Contexto,
  type Troca,
} from './Historico';
import { AcaoDaParada, BlocoDaParada, DosesSemRegistro } from './FichaParada';
import { paradaDe, semRegistroDe } from './parada';
import { ConflitoDoRegistro } from './ConflitoDoRegistro';
import { Movimentos } from './Movimentos';

type DadosDaFicha = components['schemas']['FichaDoRemedio'];
type Prescricao = components['schemas']['Prescricao'];
type Alteracao = components['schemas']['Alteracao'];
type Unidade = components['schemas']['Unidade'];
type EnvioDaVolta = components['schemas']['VoltaDePrescricao'];
type Falha = { titulo: string; frase: string; definitiva?: boolean };

const MINUTO_MS = 60_000;
const DIAS_DO_AVISO = 3;
const TAMANHO_DO_MOTIVO = 500;
// Datas de início e de troca não dizem o que volta: a volta sempre começa amanhã. O fim informado volta junto.
const FORA_DA_PREVIA = new Set(['inicio', 'encerrada_em', 'horarios_primeiro_dia']);

const rotaDaFicha = (id: string) => `/remedios/${encodeURIComponent(id)}` as const;

export function FichaDoRemedio({ id }: { id: string }) {
  const { id: paciente, fuso } = usarPaciente();
  const consulta = usarRemedio(paciente, id);
  const agora = usarFichaEmDia(paciente, éNaoEncontrado(consulta.error));
  const hoje = diaEHora(agora, fuso).dia;
  const roteador = useRouter();
  const ficha = consulta.data;
  if (!ficha || éNaoEncontrado(consulta.error)) return <SemFicha consulta={consulta} />;
  const parada = paradaDe(ficha);
  return (
    <Tela
      titulo={ficha.nome}
      volta={{ rotulo: 'Remédios', aoTocar: () => roteador.dismissTo('/remedios') }}
      aoLadoDoTitulo={
        <Botao
          rotulo="Editar"
          nomeAcessivel="Editar nome ou dados"
          icone="registrar"
          aoTocar={() => roteador.push(`${rotaDaFicha(ficha.id)}/cadastro`)}
          testID="remedio-ficha-editar"
        />
      }
      acao={parada ? <AcaoDaParada key={parada.id} ficha={ficha} parada={parada} agora={agora} /> : undefined}
    >
      <Estado consulta={consulta} fuso={fuso} vazio={{ quando: () => false, titulo: '', frase: '' }}>
        {(dados) => <Blocos ficha={dados} contexto={{ unidade: dados.unidade, fuso, hoje }} agora={agora} />}
      </Estado>
    </Tela>
  );
}

// Enquanto não há remédio para mostrar. A rota do cadastro usa a mesma tela.
export function SemFicha({ consulta }: { consulta: EstadoProps<DadosDaFicha>['consulta'] & { error: unknown } }) {
  const roteador = useRouter();
  return (
    <Tela titulo="Remédio" volta={{ rotulo: 'Remédios', aoTocar: () => roteador.dismissTo('/remedios') }}>
      {éNaoEncontrado(consulta.error) ? (
        <View role="alert" testID="remedio-ficha-nao-encontrado" style={estilo.junto}>
          <Texto papel="titulo" forte>
            Remédio não encontrado
          </Texto>
          <Texto papel="base">Ele pode ter sido apagado. Volte para Remédios e escolha outro.</Texto>
        </View>
      ) : (
        <Estado consulta={consulta} vazio={{ quando: () => false, titulo: '', frase: '' }}>
          {() => null}
        </Estado>
      )}
    </Tela>
  );
}

function éNaoEncontrado(erro: unknown): boolean {
  return erro instanceof FalhaDaApi && erro.status === 404;
}

// Dose, entrada e alteração de outra pessoa mudam a ficha enquanto ela está aberta. Devolve o
// instante da última atualização, para o dia virar junto.
function usarFichaEmDia(paciente: string, naoEncontrado: boolean): string {
  const consultas = useQueryClient();
  const [agora, setAgora] = useState(() => new Date().toISOString());
  const jaVista = useRef(false);
  useFocusEffect(
    useCallback(() => {
      // Remédio apagado não volta, e consultar de novo trocaria o aviso por `Carregando…`.
      if (naoEncontrado) return undefined;
      const atualizar = () => {
        setAgora(new Date().toISOString());
        void consultas.invalidateQueries({ queryKey: [paciente, 'remedios'] });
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
    }, [consultas, paciente, naoEncontrado]),
  );
  return agora;
}

// A pessoa abre a ficha com uma destas tarefas em mente.
function Tarefas({ ficha, hoje }: { ficha: DadosDaFicha; hoje: string }) {
  const roteador = useRouter();
  const [escolhendo, setEscolhendo] = useState(false);
  const ir = (caminho: string) => roteador.push(`${rotaDaFicha(ficha.id)}/${caminho}` as Href);
  const alteraveis = ficha.prescricoes.filter(podeMudar);
  const abrir = ({ id }: Prescricao) => ir(`prescricao?prescricao=${encodeURIComponent(id)}`);
  const mudarDose = () => (alteraveis.length === 1 ? abrir(alteraveis[0]) : setEscolhendo(true));
  return (
    <View testID="remedio-ficha-tarefas">
      <View style={estilo.pergunta}>
        <Texto papel="titulo" forte>
          O que você quer fazer?
        </Texto>
      </View>
      <Tarefa rotulo="Chegou remédio" icone="darEntrada" aoTocar={() => ir('estoque?modo=entrada')} testID="remedio-ficha-entrada" />
      <Tarefa rotulo="Contar o que tem" icone="dose" aoTocar={() => ir('estoque?modo=contagem')} testID="remedio-ficha-contagem" />
      {paradaDe(ficha) ? null : alteraveis.length > 0 ? (
        <Tarefa rotulo="Mudar dose ou horário" icone="hora" aoTocar={mudarDose} testID="remedio-ficha-acao" />
      ) : (
        <Tarefa rotulo="Cadastrar dose e horários" icone="hora" aoTocar={() => ir('prescricao?modo=nova')} testID="remedio-ficha-acao" />
      )}
      <Tarefa rotulo="Corrigir nome ou dados" icone="registrar" aoTocar={() => ir('cadastro')} testID="remedio-ficha-corrigir" />
      <Folha aberta={escolhendo} titulo="Mudar dose ou horário" aoFechar={() => setEscolhendo(false)}>
        <View style={estilo.junto}>
          <Texto papel="base">Qual dose mudou?</Texto>
          {alteraveis.map((prescricao) => (
            <Botao
              key={prescricao.id}
              rotulo={rotuloDe(prescricao, ficha.unidade, hoje)}
              aoTocar={() => {
                setEscolhendo(false);
                abrir(prescricao);
              }}
            />
          ))}
        </View>
      </Folha>
    </View>
  );
}

function Tarefa({ rotulo, icone, aoTocar, testID }: { rotulo: string; icone: NomeIcone; aoTocar: () => void; testID: string }) {
  const { cores } = usarTema();
  const foco = usarFoco();
  return (
    <Pressable
      testID={testID}
      role="button"
      aria-label={rotulo}
      onPress={aoTocar}
      onFocus={foco.onFocus}
      onBlur={foco.onBlur}
      style={[estilo.tarefa, { borderTopColor: cores.linha }, foco.contorno]}
    >
      <Icone nome={icone} cor="caneta" />
      <View style={estilo.flexivel}>
        <Texto papel="base" cor="caneta" forte>
          {rotulo}
        </Texto>
      </View>
      <Icone nome="proximo" cor="texto-2" />
    </Pressable>
  );
}

function Blocos({ ficha, contexto, agora }: { ficha: DadosDaFicha; contexto: Contexto; agora: string }) {
  const { id: paciente } = usarPaciente();
  const alteracoes = usarAlteracoes(paciente, ficha.id);
  const roteador = useRouter();
  const { width } = useWindowDimensions();
  const coluna = width >= tokens.medida.quebraComputador ? estilo.coluna : null;
  const parada = paradaDe(ficha);
  const deAntes = parada?.prescricoes.map((prescricao) => rotuloDe(prescricao, contexto.unidade, contexto.hoje)) ?? [];
  return (
    <View style={[estilo.blocos, coluna ? estilo.lado : null]}>
      <View style={[estilo.blocos, coluna]}>
        {parada ? <BlocoDaParada parada={parada} doses={deAntes} contexto={contexto} agora={agora} /> : null}
        <DosesSemRegistro doses={semRegistroDe(ficha)} titulo={parada ? 'Ficou sem registro antes da parada' : 'Falta registrar'} contexto={contexto} />
        <Saldo ficha={ficha} hoje={contexto.hoje} />
        <Tarefas ficha={ficha} hoje={contexto.hoje} />
        {/* Com o remédio parado, nenhuma dose vale: a de antes já está no bloco da parada. */}
        {parada ? null : (
          <>
            <Orientacao prescricoes={ficha.prescricoes} contexto={contexto} />
            <Prescricoes ficha={ficha} contexto={contexto} alteracoes={alteracoes} />
          </>
        )}
        <FrascoAberto ficha={ficha} contexto={contexto} />
        <DadosDoRemedio ficha={ficha} contexto={contexto} />
        {parada ? null : (
          <Tarefa rotulo="Parar de usar" icone="anulado" aoTocar={() => roteador.push(`${rotaDaFicha(ficha.id)}/parar` as Href)} testID="remedio-ficha-parar" />
        )}
      </View>
      <View style={[estilo.blocos, coluna]}>
        <Guardado titulo="Entradas e saídas" apoio="O que entrou, o que saiu e quem registrou" testID="remedio-ficha-movimentos">
          <Movimentos remedio={ficha.id} contexto={contexto} />
        </Guardado>
        <Guardado titulo="Histórico de alterações" apoio="O que mudou, quando e por quem" testID="remedio-ficha-historico">
          <Historico consulta={alteracoes} contexto={contexto} />
        </Guardado>
      </View>
    </View>
  );
}

function Secao({ titulo, testID, children }: { titulo: string; testID?: string; children: ReactNode }) {
  return (
    <View testID={testID} style={estilo.secao}>
      <Texto papel="titulo" forte>
        {titulo}
      </Texto>
      {children}
    </View>
  );
}

function Guardado(props: { titulo: string; apoio: string; testID: string; children: ReactNode }) {
  const [aberto, setAberto] = useState(false);
  return <Recolhivel {...props} aberto={aberto} aoAlternar={() => setAberto(!aberto)} />;
}

function Saldo({ ficha, hoje }: { ficha: DadosDaFicha; hoje: string }) {
  return (
    <View style={estilo.secao}>
      <PrazoESaldo ficha={ficha} />
      <AConferir ficha={ficha} />
      {paradaDe(ficha) ? null : (
        <View testID="remedio-ficha-horarios">
          <Texto papel="menor" cor="texto-2">
            Horários
          </Texto>
          {linhasDeHorario(ficha.prescricoes, hoje).map((linha) => (
            <Texto key={linha} papel="base" forte>
              {linha}
            </Texto>
          ))}
        </View>
      )}
    </View>
  );
}

function PrazoESaldo({ ficha }: { ficha: DadosDaFicha }) {
  const { cores } = usarTema();
  const prazo = prazoDe(ficha);
  const apoio = apoioDoSaldo(ficha);
  const { fundo, cor, corDoApoio } = coresDoPrazo(ficha.baixo, prazo?.numero === 0);
  return (
    <View style={estilo.saldo}>
      <View testID="remedio-ficha-prazo" style={[estilo.prazo, fundo ? { backgroundColor: cores[fundo] } : null]}>
        {prazo ? (
          <Texto papel="dado" cor={cor}>
            {String(prazo.numero)}
          </Texto>
        ) : null}
        <Texto papel="menor" cor={cor}>
          {prazo?.unidade ?? 'Sem previsão'}
        </Texto>
      </View>
      <View testID="remedio-ficha-saldo" style={estilo.flexivel}>
        <Texto papel="base" forte>
          {saldoEscrito(ficha)}
        </Texto>
        {apoio ? (
          <Texto papel="menor" cor={corDoApoio}>
            {apoio}
          </Texto>
        ) : null}
      </View>
    </View>
  );
}

// O segundo relato da mesma dose não baixou o estoque. Até alguém responder, o saldo é uma dúvida.
function AConferir({ ficha }: { ficha: DadosDaFicha }) {
  const [aberta, setAberta] = useState<DadosDaFicha['doses_a_conferir'][number] | null>(null);
  const { doses_a_conferir: doses, saldo, saldo_se_a_mais: seAMais, unidade } = ficha;
  return (
    <>
      {doses.length > 0 ? (
        <View testID="remedio-ficha-conferir">
          <Aviso
            tipo="marca"
            titulo={`${contar(doses.length, 'dose', 'doses')} para conferir`}
            acao={{ rotulo: 'Conferir', aoTocar: () => setAberta(doses[0]) }}
          >
            {seAMais === saldo
              ? 'Há mais de um registro da mesma dose. O estoque foi contado depois, e o saldo não muda.'
              : `Há mais de um registro da mesma dose. ${doses.length > 1 ? 'Se todas foram dose a mais' : 'Se foi dose a mais'}, o saldo passa a ser de ${quantidadeComSinal(seAMais, unidade)}.`}
          </Aviso>
        </View>
      ) : null}
      {/* A ficha tira a dose da lista assim que ela é resolvida, e a folha ainda mostra o desfecho. */}
      <Folha aberta={aberta !== null} titulo={ficha.nome} aoFechar={() => setAberta(null)}>
        {aberta ? <ConflitoDoRegistro key={aberta.registro_id} id={aberta.registro_id} dose={aberta} aoFechar={() => setAberta(null)} /> : null}
      </Folha>
    </>
  );
}

function quantidadeComSinal(valor: string, unidade: Unidade): string {
  return valor.startsWith('-') ? `\u2212${comUnidade(valor.slice(1), unidade)}` : comUnidade(valor, unidade);
}

function coresDoPrazo(baixo: boolean, zerado: boolean): { fundo?: NomeCor; cor: NomeCor; corDoApoio: NomeCor } {
  if (!baixo) return { cor: 'texto', corDoApoio: 'texto-2' };
  if (zerado) return { fundo: 'vermelha-fraca', cor: 'vermelha', corDoApoio: 'vermelha' };
  return { fundo: 'marca', cor: 'sobre-marca', corDoApoio: 'texto-2' };
}

function Orientacao({ prescricoes, contexto }: { prescricoes: Prescricao[]; contexto: Contexto }) {
  const { cores } = usarTema();
  // A que já não vale, ou não vai valer, não orienta ninguém.
  const comTexto = prescricoes.filter(
    (prescricao) => prescricao.orientacao.trim() !== '' && (podeMudar(prescricao) || valeHoje(prescricao, contexto.hoje)),
  );
  const textos = [...new Set(comTexto.map(({ orientacao }) => orientacao))];
  if (textos.length === 0) return null;
  return (
    <Secao titulo="Orientação do médico" testID="remedio-ficha-orientacao">
      {textos.map((orientacao) => {
        const donas = comTexto.filter((prescricao) => prescricao.orientacao === orientacao);
        const semDuvida = textos.length === 1 && donas.some((prescricao) => valeHoje(prescricao, contexto.hoje));
        return (
          <View key={orientacao} style={[estilo.receita, { borderLeftColor: cores.caneta }]}>
            {semDuvida
              ? null
              : donas.map((prescricao) => (
                  <Texto key={prescricao.id} papel="menor" forte>
                    {rotuloDe(prescricao, contexto.unidade, contexto.hoje)}
                  </Texto>
                ))}
            <Texto papel="base">{orientacao}</Texto>
          </View>
        );
      })}
    </Secao>
  );
}

type Alteracoes = ReturnType<typeof usarAlteracoes>;

function Prescricoes({ ficha, contexto, alteracoes }: { ficha: DadosDaFicha; contexto: Contexto; alteracoes: Alteracoes }) {
  const { papel } = usarPaciente();
  const roteador = useRouter();
  // A folha fica fora da lista: a atualização da ficha pode tirar a prescrição com a folha aberta.
  const [volta, setVolta] = useState<Prescricao | null>(null);
  const [aberta, setAberta] = useState(false);
  const { prescricoes } = ficha;
  const abrirVolta = (prescricao: Prescricao) => {
    // A mesma prescrição mantém a mesma volta, com o id e o motivo da tentativa anterior.
    setVolta(prescricao);
    setAberta(true);
  };
  return (
    <Secao titulo="Dose e horários" testID="remedio-ficha-prescricoes">
      {prescricoes.length === 0 ? <Texto papel="base">Nenhuma dose em vigor.</Texto> : null}
      {prescricoes.map((prescricao, indice) => (
        <UmaPrescricao
          key={prescricao.id}
          prescricao={prescricao}
          contexto={contexto}
          unica={prescricoes.length === 1}
          separada={indice > 0}
          aoVoltar={papel === 'responsavel' && podeMudar(prescricao) && prescricao.tem_anterior ? () => abrirVolta(prescricao) : undefined}
        />
      ))}
      {prescricoes.some(podeMudar) ? (
        <Botao
          rotulo="Cadastrar outra dose e horários"
          aoTocar={() => roteador.push(`${rotaDaFicha(ficha.id)}/prescricao?modo=nova`)}
          testID="remedio-ficha-outra"
        />
      ) : null}
      {volta ? (
        <FolhaDaVolta
          key={volta.id}
          prescricao={volta}
          alteracoes={alteracoes}
          contexto={contexto}
          aberta={aberta}
          aoFechar={() => setAberta(false)}
        />
      ) : null}
    </Secao>
  );
}

interface UmaPrescricaoProps {
  prescricao: Prescricao;
  contexto: Contexto;
  unica: boolean;
  separada: boolean;
  aoVoltar?: () => void;
}

function UmaPrescricao({ prescricao, contexto, unica, separada, aoVoltar }: UmaPrescricaoProps) {
  const { cores } = usarTema();
  const situacao = situacaoDaPrescricao(prescricao, contexto);
  return (
    <View testID="remedio-ficha-prescricao" style={[estilo.junto, separada ? [estilo.separada, { borderTopColor: cores.linha }] : null]}>
      {situacao ? <Marca>{situacao}</Marca> : null}
      <Ficha pares={paresDaPrescricao(prescricao, contexto)} />
      {aoVoltar ? (
        <Botao
          rotulo="Voltar à dose e horários de antes"
          nomeAcessivel={unica ? undefined : `Voltar à dose e horários de antes: ${rotuloDe(prescricao, contexto.unidade, contexto.hoje)}`}
          aoTocar={aoVoltar}
          testID="remedio-ficha-voltar"
        />
      ) : null}
    </View>
  );
}

function Marca({ children }: { children: string }) {
  const { cores } = usarTema();
  return (
    <View style={[estilo.marca, { backgroundColor: cores.marca }]}>
      <Texto papel="base" cor="sobre-marca" forte>
        {children}
      </Texto>
    </View>
  );
}

function FrascoAberto({ ficha, contexto }: { ficha: DadosDaFicha; contexto: Contexto }) {
  const roteador = useRouter();
  const { embalagem_aberta: frasco, validade_aberto_dias: validade } = ficha;
  if (!frasco && validade === null) return null;
  return (
    <Secao titulo="Frasco aberto" testID="remedio-ficha-frasco">
      {frasco ? (
        <>
          <Vencimento dia={frasco.vence_em} hoje={contexto.hoje} />
          <Texto papel="base">{`Aberto por ${frasco.autor.nome} em ${momentoEscrito(frasco.aberta_em, contexto)}.`}</Texto>
        </>
      ) : (
        <Texto papel="base">Nenhuma abertura registrada.</Texto>
      )}
      <Botao
        rotulo={frasco ? 'Abrir outro frasco' : 'Registrar abertura'}
        aoTocar={() => roteador.push(`${rotaDaFicha(ficha.id)}/estoque?modo=abertura`)}
      />
    </Secao>
  );
}

function Vencimento({ dia, hoje }: { dia: string | null; hoje: string }) {
  if (dia === null) return <Texto papel="base">Sem prazo de validade depois de aberto.</Texto>;
  const frase = `${dia < hoje ? 'Venceu' : 'Vence'} em ${diaEscrito(dia, hoje)}`;
  if (diasEntre(hoje, dia) <= DIAS_DO_AVISO) return <Marca>{frase}</Marca>;
  return (
    <Texto papel="base" forte>
      {frase}
    </Texto>
  );
}

function DadosDoRemedio({ ficha, contexto }: { ficha: DadosDaFicha; contexto: Contexto }) {
  const local = ficha.ultimo_local;
  const pares: ParFicha[] = [
    { rotulo: 'Como é dado', valor: VIAS[ficha.via] },
    {
      rotulo: 'Último local',
      valor:
        ficha.via !== 'injetavel'
          ? null
          : local
            ? `${local.local_aplicacao}, em ${diaEscrito(diaEHora(local.ocorrido_em, contexto.fuso).dia, contexto.hoje)}`
            : 'ainda não há aplicação',
    },
    { rotulo: 'Embalagem', valor: comUnidade(ficha.rendimento, ficha.unidade) },
    { rotulo: 'Receita', valor: ficha.exige_receita ? 'exige' : 'não exige' },
    { rotulo: 'Aviso de compra', valor: `com ${contar(ficha.prazo_aviso_dias, 'dia', 'dias')}` },
    {
      rotulo: 'Aviso por doses restantes',
      valor: ficha.saldo_minimo_doses === null ? null : `com ${contar(ficha.saldo_minimo_doses, 'dose', 'doses')}`,
    },
  ];
  return (
    <Secao titulo="Dados do remédio" testID="remedio-ficha-cadastro">
      <Ficha pares={pares} />
    </Secao>
  );
}

interface FolhaDaVoltaProps {
  prescricao: Prescricao;
  alteracoes: Alteracoes;
  contexto: Contexto;
  aberta: boolean;
  aoFechar: () => void;
}

// Fica montada com a folha fechada: reabrir depois de uma falha mantém o id e o motivo.
function FolhaDaVolta({ prescricao, alteracoes, contexto, aberta, aoFechar }: FolhaDaVoltaProps) {
  const campo = useRef<TextInput>(null);
  const { motivo, erro, falha, enviando, escrever, enviar } = usarVolta(prescricao, contexto, aberta, aoFechar, () => campo.current?.focus());
  // Lida a cada desenho: o histórico pode chegar com a folha já aberta.
  const trocas = previaDaVolta(prescricao, alteracoes.data?.itens ?? [], contexto);
  const deAgora = <Texto papel="base">{`Dose e horários de agora: ${rotuloDe(prescricao, contexto.unidade, contexto.hoje)}`}</Texto>;
  if (!trocas || trocas.length === 0) {
    return (
      <Folha aberta={aberta} titulo="Voltar à dose e horários de antes" aoFechar={aoFechar}>
        <View style={estilo.formulario}>
          {deAgora}
          {trocas ? (
            <Texto papel="base">
              O histórico não mostra diferença entre as duas. Se algo precisa mudar, use Mudar dose ou horário.
            </Texto>
          ) : (
            <SemPrevia alteracoes={alteracoes} />
          )}
        </View>
      </Folha>
    );
  }
  return (
    <Folha aberta={aberta} titulo="Voltar à dose e horários de antes" aoFechar={aoFechar}>
      <View style={estilo.formulario} aria-busy={enviando}>
        {deAgora}
        <Trocas trocas={trocas} era="atual" agora="volta para" />
        <Campo ref={campo} rotulo="Motivo" valor={motivo} aoAlterar={escrever} linhas={2} erro={erro} testID="remedio-ficha-volta-motivo" />
        <Texto papel="menor" cor="texto-2">
          Vale a partir de amanhã. A volta também entra no histórico.
        </Texto>
        <RegiaoViva urgente>
          {falha ? (
            <Aviso tipo="atraso" titulo={falha.titulo}>
              {falha.frase}
            </Aviso>
          ) : null}
        </RegiaoViva>
        {/* O mesmo botão muda de papel, para o foco do teclado não se perder. */}
        <Botao
          tipo="cheio"
          rotulo={falha?.definitiva ? 'Fechar e ver a ficha' : falha ? 'Tentar de novo' : 'Voltar à anterior'}
          ocupado={enviando}
          aoTocar={falha?.definitiva ? aoFechar : () => void enviar()}
          testID="remedio-ficha-volta-enviar"
        />
      </View>
    </Folha>
  );
}

// Sem saber para qual dose volta, não há o que confirmar.
function SemPrevia({ alteracoes: { isFetching, refetch } }: { alteracoes: Alteracoes }) {
  return (
    <>
      <RegiaoViva>
        {isFetching ? (
          <Texto papel="base">Buscando a dose e os horários de antes.</Texto>
        ) : (
          <Aviso tipo="atraso" titulo="Não deu para ler a dose e os horários de antes">
            Sem ela, o aplicativo não mostra para qual dose volta. Leia de novo, ou use Mudar dose ou horário.
          </Aviso>
        )}
      </RegiaoViva>
      <Botao tipo="cheio" rotulo="Ler de novo" ocupado={isFetching} aoTocar={() => void refetch()} />
    </>
  );
}

function usarVolta(prescricao: Prescricao, contexto: Contexto, aberta: boolean, aoFechar: () => void, focarMotivo: () => void) {
  const { id: paciente } = usarPaciente();
  const consultas = useQueryClient();
  const mostraRecado = usarRecado();
  // O mesmo id em toda tentativa: repetir não volta duas vezes.
  const [id] = useState(novoId);
  const [motivo, setMotivo] = useState('');
  const [erro, setErro] = useState<string>();
  const [falha, setFalha] = useState<Falha | null>(null);
  const [enviando, setEnviando] = useState(false);
  // Alguma tentativa ficou sem resposta, e o servidor pode ter gravado.
  const semResposta = useRef(false);
  // O motivo de cada tentativa sem resposta. Se ela gravou, o dela é o que ficou.
  const motivosIncertos = useRef<string[]>([]);
  // Trava síncrona: dois toques no mesmo instante não chegam a enviar duas vezes.
  const travado = useRef(false);
  const visivel = useRef(false);
  useEffect(() => {
    visivel.current = aberta;
    return () => {
      visivel.current = false;
    };
  }, [aberta]);

  function escrever(novo: string) {
    if (travado.current) return;
    setMotivo(novo);
    setErro(undefined);
  }

  function recusarMotivo(texto: string) {
    setErro(texto);
    focarMotivo();
  }

  async function enviar() {
    if (travado.current) return;
    setFalha(null);
    const invalido = erroDoMotivo(motivo);
    if (invalido) return recusarMotivo(invalido);
    travado.current = true;
    // No Android, o toque no botão não tira o foco do campo.
    if (Platform.OS !== 'web') Keyboard.dismiss();
    setEnviando(true);
    const corpo: EnvioDaVolta = { id, motivo: motivo.trim() };
    try {
      const { inicio } = await pedir<Prescricao>('POST', `/api/pacientes/${encodeURIComponent(paciente)}/prescricoes/${encodeURIComponent(prescricao.id)}/voltar`, corpo);
      const outro = motivosIncertos.current.some((anterior) => anterior !== corpo.motivo);
      mostraRecado(
        outro
          ? `${valeDesde(inicio, contexto.fuso)}. Confira no histórico qual motivo ficou.`
          : valeDesde(inicio, contexto.fuso),
      );
      if (visivel.current) aoFechar();
    } catch (recusa) {
      if (deixaDuvida(recusa)) motivosIncertos.current.push(corpo.motivo);
      recusar(recusa);
    }
    travado.current = false;
    setEnviando(false);
    // Sem resposta, o servidor pode ter gravado: a ficha confere.
    for (const nome of ['remedios', 'doses']) void consultas.invalidateQueries({ queryKey: [paciente, nome] });
  }

  function recusar(recusa: unknown) {
    const doMotivo = recusa instanceof FalhaDaApi && recusa.status === 422 && recusa.detalhe === 'motivo';
    if (doMotivo) recusarMotivo('O servidor não aceitou este motivo. Confira e tente de novo.');
    const nova = doMotivo ? null : falhaDaVolta(recusa, semResposta.current);
    if (deixaDuvida(recusa)) semResposta.current = true;
    setFalha(nova);
    // Com a folha fechada, ninguém veria o aviso dela.
    if (!visivel.current) mostraRecado(nova ? `${nova.titulo}. Confira a ficha.` : 'Não voltou à dose e horários de antes. Confira o motivo.', 'atraso');
  }

  return { motivo, erro, falha, enviando, escrever, enviar };
}

// O dia vem da resposta: a repetição depois da meia-noite pode devolver a volta gravada na véspera.
function valeDesde(inicio: string, fuso: string): string {
  const hoje = diaEHora(new Date().toISOString(), fuso).dia;
  return `A dose e os horários de antes valem a partir de ${inicio === somarDias(hoje, 1) ? 'amanhã' : diaEscrito(inicio, hoje)}`;
}

function erroDoMotivo(motivo: string): string | undefined {
  // O servidor conta caracteres inteiros, e `length` contaria um emoji como dois.
  const tamanho = [...motivo.trim()].length;
  if (tamanho === 0) return 'Escreva o motivo da volta.';
  return tamanho > TAMANHO_DO_MOTIVO ? `Encurte o motivo para até ${TAMANHO_DO_MOTIVO} caracteres.` : undefined;
}

function falhaDaVolta(erro: unknown, semResposta: boolean): Falha {
  if (deixaDuvida(erro)) {
    return { titulo: 'Não deu para saber se voltou', frase: 'Confira a internet e tente de novo. A volta não entra duas vezes.' };
  }
  const { status, codigo, detalhe } = erro as FalhaDaApi;
  if (codigo === 'prescricao_desatualizada') {
    return semResposta
      ? { titulo: 'Esta dose já foi trocada', frase: 'Pode ter sido a sua tentativa anterior. Confira a ficha.', definitiva: true }
      : { titulo: 'Outra pessoa já mudou esta dose', frase: 'A volta não foi feita. Confira a ficha antes de tentar outra vez.', definitiva: true };
  }
  if (status === 403) {
    return { titulo: 'Só o responsável pode voltar', frase: 'A dose e os horários continuam como estavam.', definitiva: true };
  }
  if (status === 422 && detalhe === 'prescricao') {
    return { titulo: 'Não há dose nem horário de antes', frase: 'A dose e os horários continuam como estavam.', definitiva: true };
  }
  if (status === 422 && detalhe === 'fim') {
    return {
      titulo: 'A dose de antes não vale depois de hoje',
      frase: 'Para usar a mesma dose, toque em Mudar dose ou horário e informe outra data de fim.',
      definitiva: true,
    };
  }
  if (status === 404) {
    return { titulo: 'Dose e horários não encontrados', frase: 'Ela pode ter sido apagada. Confira a ficha.', definitiva: true };
  }
  return { titulo: 'Não voltou à dose e horários de antes', frase: 'O motivo que você escreveu continua aqui. Tente de novo.' };
}

// A alteração que criou esta prescrição, lida ao contrário. Sem ela, `null`.
function previaDaVolta({ id }: Prescricao, alteracoes: Alteracao[], contexto: Contexto): Troca[] | null {
  const dePrescricao = alteracoes.filter(({ item_tipo, valor_antigo }) => item_tipo === 'prescricao' && valor_antigo !== null);
  const origem =
    dePrescricao.find(({ valor_novo }) => valor_novo.id === id) ??
    maisNova(dePrescricao.filter(({ item_id, valor_novo }) => item_id === id && valor_novo.id === undefined));
  if (!origem?.valor_antigo) return null;
  const { valor_antigo: antigo, valor_novo: novo } = origem;
  // Campo que só um lado traz não diz o que volta.
  return trocasDe(novo, antigo, contexto).filter(({ campo }) => !FORA_DA_PREVIA.has(campo) && (campo === 'outro' || (campo in antigo && campo in novo)));
}

function maisNova(alteracoes: Alteracao[]): Alteracao | undefined {
  return [...alteracoes].sort((a, b) => Date.parse(b.criada_em) - Date.parse(a.criada_em))[0];
}

export function podeMudar({ substituida_por, encerrada_em }: Prescricao): boolean {
  return substituida_por === null && encerrada_em === null;
}

export function valeHoje({ inicio, fim, encerrada_em }: Prescricao, hoje: string): boolean {
  return encerrada_em === null && inicio <= hoje && (fim === null || fim >= hoje);
}

function situacaoDaPrescricao(prescricao: Prescricao, contexto: Contexto): string | null {
  const { inicio, fim, encerrada_em, substituida_por } = prescricao;
  if (encerrada_em !== null) return `${substituida_por ? 'Trocada' : 'Encerrada'} em ${momentoEscrito(encerrada_em, contexto)}`;
  if (inicio > contexto.hoje && substituida_por !== null) return 'Trocada antes de começar';
  if (inicio > contexto.hoje) return `Começa em ${diaEscrito(inicio, contexto.hoje)}`;
  if (substituida_por === null) return null;
  return fim ? `Trocada. Vale até ${diaEscrito(fim, contexto.hoje)}` : 'Trocada por outra dose';
}

function paresDaPrescricao(prescricao: Prescricao, { unidade, hoje }: Contexto): ParFicha[] {
  const { tipo, inicio, fim, autor, referencia_dia, intervalo_minimo_min: intervalo, maximo_dia: maximo } = prescricao;
  const seNecessario = tipo === 'se_necessario';
  return [
    { rotulo: 'Dose', valor: doseEscrita(prescricao, unidade) },
    { rotulo: 'Horários', valor: seNecessario ? 'só se necessário' : horariosEscritos(prescricao.horarios) },
    { rotulo: `Só em ${diaEscrito(inicio, hoje)}`, valor: primeiroDia(prescricao, hoje) },
    { rotulo: 'Dias', valor: seNecessario ? null : diasEscritos(prescricao.dias_semana) },
    { rotulo: 'Intervalo mínimo', valor: seNecessario && intervalo !== null ? duracaoEscrita(intervalo) : null },
    { rotulo: 'Máximo por dia', valor: seNecessario && maximo !== null ? contar(maximo, 'dose', 'doses') : null },
    { rotulo: 'Previsão de estoque', valor: tipo === 'variavel' && referencia_dia ? `${comUnidade(referencia_dia, unidade)} por dia` : null },
    { rotulo: 'Desde', valor: diaEscrito(inicio, hoje) },
    { rotulo: 'Até', valor: fim ? diaEscrito(fim, hoje) : 'uso contínuo' },
    { rotulo: 'Registrada por', valor: autor.nome },
  ];
}

// Os horários do dia do início, quando são outros e até ele passar. O servidor preenche o campo mesmo com
// o início fora dos dias da prescrição, e nesse dia não há dose: anunciar horário levaria a uma dose a mais.
export function primeiroDia(prescricao: Prescricao, hoje: string): string | null {
  const { horarios_primeiro_dia: horarios, inicio, dias_semana } = prescricao;
  if (horarios === null || inicio < hoje || !dias_semana.includes(diaDaSemana(inicio))) return null;
  if (horariosEscritos(horarios) === horariosEscritos(prescricao.horarios)) return null;
  return horarios.length > 0 ? horariosEscritos(horarios) : 'sem dose';
}

function doseEscrita({ tipo, quantidade }: Prescricao, unidade: Unidade): string {
  return tipo === 'variavel' || quantidade === null ? DOSE_VARIAVEL : comUnidade(quantidade, unidade);
}

function quandoDar({ tipo, horarios, dias_semana }: Prescricao): string {
  if (tipo === 'se_necessario') return 'só se necessário';
  const dias = diasEscritos(dias_semana);
  return [horariosEscritos(horarios), dias === 'todos' ? '' : dias].filter(Boolean).join(', ');
}

function rotuloDe(prescricao: Prescricao, unidade: Unidade, hoje: string): string {
  const dose = prescricao.tipo === 'variavel' ? 'Dose variável' : doseEscrita(prescricao, unidade);
  const comeco = prescricao.inicio > hoje ? `começa em ${diaEscrito(prescricao.inicio, hoje)}` : '';
  return [dose, quandoDar(prescricao), comeco].filter(Boolean).join(', ');
}

// Uma linha por prescrição que vale hoje: juntar horários de dias diferentes enganaria.
function linhasDeHorario(prescricoes: Prescricao[], hoje: string): string[] {
  const linhas = prescricoes
    .filter((prescricao) => valeHoje(prescricao, hoje))
    .map((prescricao) => {
      const primeiro = prescricao.inicio === hoje ? primeiroDia(prescricao, hoje) : null;
      const sempre = quandoDar(prescricao);
      return primeiro ? `Hoje, ${primeiro}. Depois, ${sempre}` : sempre.charAt(0).toUpperCase() + sempre.slice(1);
    });
  return linhas.length > 0 ? [...new Set(linhas)] : ['Nenhuma dose em vigor'];
}

// Só se necessário não tem consumo por dia: o que resta se conta em doses.
function prazoDe({ dias_restantes: dias, doses_restantes: doses }: DadosDaFicha): { numero: number; unidade: string } | null {
  if (dias !== null) return { numero: dias, unidade: dias === 1 ? 'dia' : 'dias' };
  if (doses !== null) return { numero: doses, unidade: doses === 1 ? 'dose' : 'doses' };
  return null;
}

export function saldoEscrito({ saldo, unidade }: DadosDaFicha): string {
  // Saiu mais do que entrou: falta uma entrada, ou o estoque nunca foi contado.
  if (saldo.startsWith('-')) return `Saldo negativo de ${comUnidade(saldo.slice(1), unidade)}. Conte o que tem.`;
  return acabouDeTodo(saldo) ? 'Acabou' : `Saldo de ${comUnidade(saldo, unidade)}`;
}

function apoioDoSaldo({ saldo, baixo, dias_restantes, doses_restantes }: DadosDaFicha): string | null {
  if (!baixo || saldo.startsWith('-') || acabouDeTodo(saldo)) return null;
  // Prazo zero com saldo é sobra menor que o consumo de um dia, ou que uma dose.
  if (dias_restantes === 0) return 'Não chega a mais um dia';
  return doses_restantes === 0 ? 'Não chega a uma dose' : 'Está acabando';
}

function acabouDeTodo(saldo: string): boolean {
  return /^0(\.0+)?$/.test(saldo);
}

function diasEntre(de: string, ate: string): number {
  return Math.round((Date.parse(`${ate}T00:00:00Z`) - Date.parse(`${de}T00:00:00Z`)) / 86_400_000);
}

const estilo = StyleSheet.create({
  blocos: { gap: tokens.espaco[8] },
  lado: { flexDirection: 'row' },
  coluna: { flex: 1, minWidth: 0 },
  secao: { gap: tokens.espaco[3] },
  junto: { gap: tokens.espaco[2] },
  separada: { borderTopWidth: 1, marginTop: tokens.espaco[3], paddingTop: tokens.espaco[4] },
  formulario: { gap: tokens.espaco[4] },
  saldo: { flexDirection: 'row', alignItems: 'center', gap: tokens.espaco[3] },
  prazo: {
    minWidth: 72,
    flexShrink: 1,
    alignItems: 'center',
    paddingVertical: tokens.espaco[2],
    paddingHorizontal: tokens.espaco[2],
    borderRadius: tokens.raio.item,
  },
  flexivel: { flex: 1, minWidth: 0 },
  pergunta: { paddingBottom: tokens.espaco[2] },
  tarefa: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: tokens.espaco[3],
    minHeight: tokens.medida.alvoCampo,
    paddingVertical: tokens.espaco[2],
    borderTopWidth: 1,
  },
  receita: { gap: tokens.espaco[1], borderLeftWidth: 4, paddingLeft: tokens.espaco[4], paddingVertical: tokens.espaco[1] },
  marca: { alignSelf: 'flex-start', paddingHorizontal: tokens.espaco[2], borderRadius: tokens.raio.item },
});
