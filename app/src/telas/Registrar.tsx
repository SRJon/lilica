import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, BackHandler, Platform, StyleSheet, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { FalhaDaApi, usarPaciente } from '../api/cliente';
import { usarRegistros } from '../api/consultas';
import { enviar } from '../api/fila';
import type { components } from '../api/tipos';
import { novoId } from '../api/uuid';
import { Aviso } from '../componentes/Aviso';
import { Botao } from '../componentes/Botao';
import { Caixa } from '../componentes/Caixa';
import { Campo } from '../componentes/Campo';
import { Data } from '../componentes/Data';
import { Folha } from '../componentes/Folha';
import { Hora } from '../componentes/Hora';
import { type OpcaoRadio, Radio } from '../componentes/Radio';
import { RegiaoViva } from '../componentes/RegiaoViva';
import { usarRecado } from '../componentes/Recado';
import { Tela, type RolagemDaTela } from '../componentes/Tela';
import { Texto } from '../componentes/Texto';
import { partesDoRegistro } from '../formato/registro';
import { diaEHora, diaPorExtenso, horaCurta, instanteDe, somarDias } from '../formato/tempo';
import { tokens } from '../tema/tokens';
import {
  type CamposProps,
  type Envio,
  type Erros,
  FORMULARIOS,
  ORDEM_DOS_TIPOS,
  refeicaoDaHora,
  type TipoDeCuidado,
  type Valores,
} from './formularios';
import { AvisoDeCampos } from './AvisoDeCampos';

type Refeicao = components['schemas']['Refeicao'];
type Registro = components['schemas']['Registro'];
type Escolhivel = TipoDeCuidado | 'dose';
type Focavel = { focus(): void };

// Os dois limites são os do servidor.
const TOLERANCIA_FUTURO_MS = 5 * 60 * 1000;
const MAXIMO_DO_TEXTO = 2000;
// Iguais em todos os tipos, na ordem da tela.
const CAMPOS_COMUNS = ['dia', 'hora', 'texto'];
const HORA_VALIDA = /^([01]\d|2[0-3]):[0-5]\d$/;
const DIA_VALIDO = /^\d{4}-\d{2}-\d{2}$/;

const OPCOES_DE_TIPO: OpcaoRadio<Escolhivel>[] = [
  ...ORDEM_DOS_TIPOS.map((tipo) => ({ valor: tipo, rotulo: FORMULARIOS[tipo].rotulo, icone: FORMULARIOS[tipo].icone })),
  { valor: 'dose', rotulo: 'Dose', icone: 'dose' },
];

// Campos próprios começam vazios. A refeição nasce pela hora, se a hora for legível.
function valoresDoTipo(tipo: TipoDeCuidado, hora: string): Valores {
  const vazio = FORMULARIOS[tipo].vazio;
  if (tipo !== 'refeicao' || !HORA_VALIDA.test(hora)) return vazio;
  return { ...vazio, refeicao: refeicaoDaHora(hora) };
}

function tipoPedido(pedido: string | undefined): TipoDeCuidado {
  return ORDEM_DOS_TIPOS.find((tipo) => tipo === pedido) ?? 'refeicao';
}

function semErro(erros: Erros, campo: string): Erros {
  const { [campo]: _removido, ...resto } = erros;
  return resto;
}

// Dia e hora do fato. Hora do fato mais de 5 minutos no futuro não salva.
function erroDeDataHora(dia: string, hora: string, fuso: string, agora: number): Erros {
  if (!DIA_VALIDO.test(dia)) return { dia: 'Escolha o dia.' };
  if (!HORA_VALIDA.test(hora)) return { hora: 'Escreva a hora assim: 9:30, 0930 ou 9h30.' };
  const instante = Date.parse(instanteDe(dia, hora, fuso));
  if (instante > agora + TOLERANCIA_FUTURO_MS) return { hora: 'A hora está mais de 5 minutos no futuro. Ajuste antes de salvar.' };
  return {};
}

interface PreparoDoEnvio {
  tipo: TipoDeCuidado;
  id: string;
  valores: Valores;
  dia: string;
  hora: string;
  observacao: string;
  importante: boolean;
  fuso: string;
}

// Monta o corpo do contrato. Erro de data e de campo sai junto, para mostrar tudo de uma vez.
function prepararEnvio(p: PreparoDoEnvio): { erros: Erros } | { envio: Envio; instante: string } {
  const montado = FORMULARIOS[p.tipo].montar(p.valores);
  const erros: Record<string, string> = {
    ...erroDeDataHora(p.dia, p.hora, p.fuso, Date.now()),
    ...('erros' in montado ? montado.erros : {}),
  };
  // O servidor conta caracteres inteiros, e `length` contaria um emoji como dois.
  if ([...p.observacao.trim()].length > MAXIMO_DO_TEXTO) erros.texto = `Encurte a observação para até ${MAXIMO_DO_TEXTO} caracteres.`;
  if (Object.keys(erros).length > 0) return { erros };
  const instante = instanteDe(p.dia, p.hora, p.fuso);
  const texto = p.observacao.trim();
  const corpo = {
    id: p.id,
    tipo: p.tipo,
    ocorrido_em: instante,
    dados: 'dados' in montado ? montado.dados : null,
    ...(texto ? { texto } : {}),
    ...(p.tipo === 'ocorrencia' ? { importante: p.importante } : {}),
  } as Envio;
  return { envio: corpo, instante };
}

// Relatos da mesma refeição no mesmo dia (RF-24). Sempre ocupa uma linha: se ela surgisse só depois da
// consulta, a pergunta desceria na hora do toque.
function RelatoAnterior({ paciente, dia, refeicao, fuso }: { paciente: string; dia: string; refeicao: Refeicao; fuso: string }) {
  const consulta = usarRegistros(paciente, { dia, tipo: 'refeicao', refeicao });
  const relatos = (consulta.data?.itens ?? []).filter((relato) => !relato.anulacao);
  return (
    <RegiaoViva>
      <Texto papel="menor" cor="texto-2">
        {relatos.length > 0
          ? 'Já registrada neste dia. Se a sua resposta for diferente, os dois relatos ficam visíveis.'
          : fraseSemRelato(consulta)}
      </Texto>
      {relatos.map((relato) => (
        <Texto key={relato.id} papel="base">
          {`${relato.autor.nome}, às ${horaCurta(diaEHora(relato.ocorrido_em, fuso).hora)}: ${partesDoRegistro(relato).valor}`}
        </Texto>
      ))}
    </RegiaoViva>
  );
}

// Só afirma que ninguém registrou com resposta do servidor. Sem internet, a consulta fica parada (`paused`)
// sem dar erro, e pode trazer uma resposta de horas atrás.
function fraseSemRelato({ isError, isFetching, fetchStatus, data }: ReturnType<typeof usarRegistros>): string {
  if (isError || fetchStatus === 'paused') return 'Não deu para conferir se alguém já registrou. Você pode salvar mesmo assim.';
  return isFetching || data === undefined ? 'Conferindo se alguém já registrou.' : 'Ninguém registrou esta refeição neste dia.';
}

// Campo recusado pela API. O nome em `detalhe` é o do contrato.
function errosDaRecusa(erro: unknown, valores: Valores): Erros {
  if (!(erro instanceof FalhaDaApi) || erro.status !== 422 || !erro.detalhe) return {};
  if (erro.detalhe === 'ocorrido_em') return { hora: 'Confira o dia e a hora.' };
  if (erro.detalhe === 'texto') return { texto: 'Confira a observação.' };
  return erro.detalhe in valores ? { [erro.detalhe]: 'Confira este campo.' } : {};
}

// "Almoço, comeu metade, às 14h30"
function fraseDoFato(envio: Envio, hora: string): string {
  const { rotulo, valor } = partesDoRegistro({ ...envio, dose: null } as unknown as Registro);
  return `${rotulo}, ${valor}, às ${horaCurta(hora)}`;
}

// A tela pode ficar aberta depois da meia-noite, ou voltar no dia seguinte.
function usarHoje(fuso: string): string {
  const [hoje, setHoje] = useState(() => diaEHora(new Date().toISOString(), fuso).dia);
  useEffect(() => {
    const atualizar = () => setHoje(diaEHora(new Date().toISOString(), fuso).dia);
    const relogio = setInterval(atualizar, 60_000);
    const primeiroPlano = AppState.addEventListener('change', (estado) => {
      if (estado === 'active') atualizar();
    });
    return () => {
      clearInterval(relogio);
      primeiroPlano.remove();
    };
  }, [fuso]);
  return hoje;
}

// Depois da virada, "00:08" é de hoje e "23:50" é de ontem: vale o dia mais recente que não está no futuro.
// Lê o relógio na hora, porque o `hoje` da tela pode estar um minuto atrasado.
function diaDaHora(hora: string, abertura: string, fuso: string): string {
  const agora = Date.now();
  const hoje = diaEHora(new Date(agora).toISOString(), fuso).dia;
  if (hoje === abertura) return abertura;
  return Object.keys(erroDeDataHora(hoje, hora, fuso, agora)).length === 0 ? hoje : somarDias(hoje, -1);
}

export function Registrar() {
  const paciente = usarPaciente();
  const roteador = useRouter();
  const mostraRecado = usarRecado();
  const hoje = usarHoje(paciente.fuso);
  const { tipo: pedido } = useLocalSearchParams<{ tipo?: string }>();
  const [inicio] = useState(() => diaEHora(new Date().toISOString(), paciente.fuso));
  const [tipo, setTipo] = useState<Escolhivel>(() => tipoPedido(pedido));
  const [diaEscolhido, setDiaEscolhido] = useState(false);
  const [dia, setDia] = useState(inicio.dia);
  const [hora, setHora] = useState(inicio.hora);
  // Os valores de partida do tipo: o que difere deles foi a pessoa que preencheu.
  const [partida, setPartida] = useState<Valores>(() => valoresDoTipo(tipoPedido(pedido), inicio.hora));
  const [valores, setValores] = useState<Valores>(partida);
  const [observacao, setObservacao] = useState('');
  const [importante, setImportante] = useState(false);
  const [erros, setErros] = useState<Erros>({});
  const [recusado, setRecusado] = useState(false);
  const [tentativas, setTentativas] = useState(0);
  const [enviando, setEnviando] = useState(false);
  const [confirmaSaida, setConfirmaSaida] = useState(false);
  // Um id por preenchimento: tentar de novo não grava duas vezes.
  const [id] = useState(novoId);
  const ocupado = useRef(false);
  const rolagem = useRef<RolagemDaTela>(null);
  const formulario = useRef<View>(null);
  const alvos = useRef<Record<string, Focavel | null>>({});
  const alvo = (campo: string) => (elemento: Focavel | null) => {
    alvos.current[campo] = elemento;
  };

  const preencheu = observacao.trim() !== '' || Object.keys(valores).some((campo) => (valores[campo] ?? '') !== (partida[campo] ?? ''));
  const irParaHoje = useCallback(() => roteador.dismissTo('/'), [roteador]);
  const { concluir, emFoco } = usarConclusao(irParaHoje);

  function sair() {
    if (ocupado.current) {
      // A Hoje mostra se ficou por enviar. Se nem o aparelho conseguiu guardar, `salvar` avisa.
      mostraRecado('O envio continua. Veja o resultado em Hoje.', 'andamento');
      irParaHoje();
    } else if (preencheu) setConfirmaSaida(true);
    else irParaHoje();
  }
  usarVoltarDoAndroid(preencheu || enviando, sair);
  usarFecharDaAba(preencheu);

  // Durante o envio nada muda: o que está na tela é o que foi enviado.
  function alterar(campo: string, mudar: () => void) {
    if (ocupado.current) return;
    mudar();
    setErros((atuais) => semErro(atuais, campo));
  }

  function alterarHora(nova: string) {
    setHora(nova);
    if (diaEscolhido || !HORA_VALIDA.test(nova)) return;
    const certo = diaDaHora(nova, inicio.dia, paciente.fuso);
    if (certo === dia) return;
    setDia(certo);
    mostraRecado(`Dia ajustado para ${diaPorExtenso(certo)}.`);
  }

  function escolherTipo(escolhido: Escolhivel) {
    if (escolhido === tipo || ocupado.current) return;
    const novos = escolhido === 'dose' ? {} : valoresDoTipo(escolhido, hora);
    setTipo(escolhido);
    setPartida(novos);
    setValores(novos);
    setErros({});
    setRecusado(false);
    setImportante(false);
  }

  function mostrarErros(novos: Erros) {
    const campos = Object.keys(novos);
    setErros(novos);
    setRecusado(campos.length === 0);
    setTentativas((antes) => antes + 1);
    // Os campos do tipo vêm antes destes na tela.
    const primeiro = [...campos.filter((campo) => !CAMPOS_COMUNS.includes(campo)), ...CAMPOS_COMUNS].find((campo) => novos[campo]);
    // Com outra tela por cima, o foco é dela.
    if (!primeiro || !emFoco.current) return;
    // No aparelho, o foco num botão não rola a tela até ele.
    if (!CAMPOS_COMUNS.includes(primeiro) && formulario.current) rolagem.current?.irAte(formulario.current);
    alvos.current[primeiro]?.focus();
  }

  async function salvar() {
    if (ocupado.current || tipo === 'dose') return;
    const pronto = prepararEnvio({ tipo, id, valores, dia, hora, observacao, importante, fuso: paciente.fuso });
    if ('erros' in pronto) return mostrarErros(pronto.erros);
    ocupado.current = true;
    setEnviando(true);
    setErros({});
    setRecusado(false);
    const fato = fraseDoFato(pronto.envio, hora);
    try {
      const resultado = await enviar({
        id,
        rota: `/api/pacientes/${paciente.id}/registros`,
        corpo: pronto.envio,
        feitoEm: pronto.instante,
      });
      if (resultado === 'gravado') mostraRecado(fato);
      else mostraRecado(`Não enviado: ${fato}. O app tenta de novo sozinho.`, 'atraso');
      concluir();
    } catch (erro) {
      ocupado.current = false;
      setEnviando(false);
      mostrarErros(errosDaRecusa(erro, valores));
      // Quem já saiu não vê o erro da tela.
      if (!emFoco.current) mostraRecado(`Não salvou: ${fato}. Confira em Hoje e registre de novo.`, 'atraso');
    }
  }

  return (
    <>
      <Tela
        titulo="Registrar cuidado"
        formulario
        rolagem={rolagem}
        volta={{ rotulo: 'Hoje', aoTocar: sair }}
        acao={
          tipo === 'dose' ? (
            <Botao tipo="cheio" rotulo="Ver doses de hoje" aoTocar={sair} testID="registrar-acao" />
          ) : (
            <Botao tipo="cheio" rotulo="Salvar" ocupado={enviando} aoTocar={() => void salvar()} testID="registrar-acao" />
          )
        }
      >
        <View style={estilo.pilha}>
          <View testID="registrar-tipos">
            <Radio<Escolhivel> rotulo="Tipo de cuidado" opcoes={OPCOES_DE_TIPO} valor={tipo} aoAlterar={escolherTipo} colunas={3} />
          </View>
          {tipo === 'dose' ? (
            <Texto papel="base">A dose é registrada na lista de Hoje, onde você escolhe qual remédio foi dado.</Texto>
          ) : (
            <View
              ref={formulario}
              testID="registrar-formulario"
              role="group"
              aria-label={FORMULARIOS[tipo].rotulo}
              aria-busy={enviando}
              // Só na web, para receber o foco quando há erro, sem entrar na ordem do Tab.
              {...(Platform.OS === 'web' ? { tabIndex: -1 as const } : {})}
              style={estilo.pilha}
            >
              {valores.refeicao ? (
                <RelatoAnterior paciente={paciente.id} dia={dia} refeicao={valores.refeicao as Refeicao} fuso={paciente.fuso} />
              ) : null}
              <CamposDoTipo
                key={tipo}
                tipo={tipo}
                valores={valores}
                erros={erros}
                alvo={alvo}
                aoAlterar={(campo, valor) => alterar(campo, () => setValores((atual) => ({ ...atual, [campo]: valor })))}
              />
              <Data
                rotulo="Dia"
                dia={dia}
                aoAlterar={(novo) =>
                  alterar('hora', () => {
                    setDia(novo);
                    setDiaEscolhido(true);
                  })
                }
                maximo={hoje}
                hoje={hoje}
                erro={erros.dia}
              />
              <Hora
                rotulo="Hora"
                hora={hora}
                aoAlterar={(nova) => alterar('hora', () => alterarHora(nova))}
                erro={erros.hora}
                ref={alvo('hora')}
              />
              <Campo
                ref={alvo('texto')}
                rotulo="Observação"
                valor={observacao}
                aoAlterar={(texto) => alterar('texto', () => setObservacao(texto))}
                linhas={3}
                apoio="Opcional. Escreva o que ajudar quem vem depois."
                erro={erros.texto}
              />
              {tipo === 'ocorrencia' ? (
                <Caixa
                  rotulo="Importante: avisar o responsável agora"
                  marcada={importante}
                  aoAlterar={(marcada) => alterar('importante', () => setImportante(marcada))}
                />
              ) : null}
            </View>
          )}
          <RegiaoViva urgente>
            <Motivo key={tentativas} comErro={Object.values(erros).filter(Boolean).length} recusado={recusado} />
          </RegiaoViva>
        </View>
      </Tela>
      <SairSemSalvar aberta={confirmaSaida} aoFicar={() => setConfirmaSaida(false)} aoSair={irParaHoje} />
    </>
  );
}

function CamposDoTipo({ tipo, ...props }: CamposProps & { tipo: TipoDeCuidado }) {
  const { Campos } = FORMULARIOS[tipo];
  return <Campos {...props} />;
}

function Motivo({ comErro, recusado }: { comErro: number; recusado: boolean }) {
  if (comErro > 0) return <AvisoDeCampos quantos={comErro} />;
  if (recusado) return <Aviso tipo="atraso" titulo="Não salvou">O que você preencheu continua aqui. Tente de novo.</Aviso>;
  return null;
}

function SairSemSalvar({ aberta, aoFicar, aoSair }: { aberta: boolean; aoFicar: () => void; aoSair: () => void }) {
  return (
    <Folha aberta={aberta} titulo="Sair sem salvar?" aoFechar={aoFicar}>
      <View style={estilo.pilhaJunta}>
        <Texto papel="base">O que você preencheu não foi salvo.</Texto>
        <Botao tipo="cheio" rotulo="Continuar aqui" aoTocar={aoFicar} />
        <Botao
          tipo="contorno"
          rotulo="Sair sem salvar"
          aoTocar={() => {
            aoFicar();
            aoSair();
          }}
        />
      </View>
    </Folha>
  );
}

// O envio pode terminar com a pessoa já em outra tela. O roteador é um só, e navegar ali fecharia a tela
// dela. Nesse caso, a volta para cá é que segue adiante.
function usarConclusao(seguir: () => void): { concluir: () => void; emFoco: Readonly<{ current: boolean }> } {
  const emFoco = useRef(false);
  const concluido = useRef(false);
  useFocusEffect(
    useCallback(() => {
      emFoco.current = true;
      if (concluido.current) seguir();
      return () => {
        emFoco.current = false;
      };
    }, [seguir]),
  );
  return {
    concluir: () => {
      concluido.current = true;
      if (emFoco.current) seguir();
    },
    emFoco,
  };
}

// Só cobre fechar e recarregar a aba. O voltar do navegador troca de tela sem passar por aqui.
function usarFecharDaAba(segurar: boolean): void {
  useEffect(() => {
    if (Platform.OS !== 'web' || !segurar) return undefined;
    const perguntar = (evento: BeforeUnloadEvent) => {
      evento.preventDefault();
      // Chrome e Edge anteriores ao 119 só perguntam com isto.
      evento.returnValue = '';
    };
    globalThis.addEventListener('beforeunload', perguntar);
    return () => globalThis.removeEventListener('beforeunload', perguntar);
  }, [segurar]);
}

// O botão de voltar do Android sairia da tela sem perguntar.
function usarVoltarDoAndroid(segurar: boolean, sair: () => void): void {
  const aoVoltar = useRef(sair);
  useEffect(() => {
    aoVoltar.current = sair;
  });
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== 'android' || !segurar) return undefined;
      const assinatura = BackHandler.addEventListener('hardwareBackPress', () => {
        aoVoltar.current();
        return true;
      });
      return () => assinatura.remove();
    }, [segurar]),
  );
}

const estilo = StyleSheet.create({
  pilha: { gap: tokens.espaco[6] },
  pilhaJunta: { gap: tokens.espaco[4] },
});
