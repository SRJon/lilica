import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { FalhaDaApi, pedir } from '../api/cliente';
import { aoSair, assinarSessao, lerSessao } from '../api/sessao';
import { novoId } from '../api/uuid';

export type ResultadoRegistro = 'ativo' | 'negado' | 'indisponivel';
export type Permissao = 'dada' | 'negada' | 'a_pedir';
// `pendente`: com permissão, mas o servidor ainda não tem este aparelho.
export type Situacao = 'ativo' | 'pendente' | 'desligado' | 'pedir' | 'negado' | 'indisponivel';

// O que muda entre o Android e a web. As regras de sessão, desligar e corrida moram aqui e valem
// para os dois.
export interface Plataforma {
  nome: 'android' | 'web';
  disponivel(): boolean;
  // Antes de cada registro, sem perguntar nada.
  preparar(): Promise<void>;
  lerPermissao(): Promise<Permissao>;
  pedirPermissao(): Promise<boolean>;
  obterToken(): Promise<string | undefined>;
  apagarToken(): Promise<unknown>;
  aoTrocarToken(ouvinte: (token: unknown) => void): void;
}

let plataforma: Plataforma | undefined;

// Cada registrar.*.ts chama uma vez, no carregamento.
export function usarPlataforma(escolhida: Plataforma): void {
  plataforma = escolhida;
}

const disponivel = () => plataforma?.disponivel() === true;

function atual(): Plataforma {
  if (!plataforma) throw new Error('usarPlataforma não foi chamada');
  return plataforma;
}

const CHAVE_ID = 'lilica.push.aparelho';
// Quem desligou os avisos neste aparelho. Sessão nova da mesma pessoa não religa sozinha.
const chaveDesligado = (dono: string) => `lilica.push.desligado.${dono}`;
const PRAZO_DA_LIMPEZA_MS = 10_000;
// Maior que os 15 s de `pedir`: o PUT que está no ar termina antes de o DELETE sair.
const PRAZO_DO_ENVIO_MS = 20_000;
// O FCM, ou o service worker, pode nunca responder.
const PRAZO_DO_TOKEN_MS = 20_000;
const NOVA_TENTATIVA_MS = 60_000;

// `geracao` muda quando a sessão acaba ou a pessoa desliga os avisos. Pedido anterior perde o efeito.
let geracao = 0;
// O token que o servidor já tem nesta sessão.
let enviado: string | undefined;
// O último token que o FCM deu nesta sessão. Pode ser mais novo que o enviado.
let recebido: string | undefined;
let emCurso: Promise<ResultadoRegistro> | undefined;
let trocaEmCurso: Promise<void> | undefined;
// Tudo que ainda está apagando o registro anterior. Nunca rejeita.
let limpeza: Promise<unknown> = Promise.resolve();
// O DELETE falhou: o servidor pode ainda enviar para este aparelho.
let talvezNoServidor = false;
let vigiando = false;
// Quem mantém o registro põe aqui o agendamento, para as falhas que acontecem fora dele.
let agendarNovaTentativa: (() => void) | undefined;

// Para a tela: pede a permissão, se preciso, e desfaz a escolha de desligar.
export async function registrarAparelho(): Promise<ResultadoRegistro> {
  if (!disponivel()) return 'indisponivel';
  try {
    const minha = geracao;
    const dono = donoAtual();
    // Sai antes do envio. Se ela ficasse, a sessão seguinte não registraria o aparelho.
    if (dono) await AsyncStorage.removeItem(chaveDesligado(dono));
    // Desligou, ou saiu, enquanto a escolha antiga era apagada.
    if (minha !== geracao) return 'indisponivel';
    const resultado = await registrar();
    if (resultado === 'indisponivel') agendarNovaTentativa?.();
    return resultado;
  } catch {
    return 'indisponivel';
  }
}

// Para a tela, ao abrir e ao voltar: nunca pergunta, e respeita quem desligou.
export async function retomarRegistro(): Promise<void> {
  const dono = donoAtual();
  if (disponivel() && dono) await registrarSePermitido(dono);
}

async function registrar(): Promise<ResultadoRegistro> {
  if (lerSessao().estado !== 'dentro') return 'indisponivel';
  vigiar();
  // A pessoa pode ter retirado a permissão nas configurações depois do envio.
  if (enviado) return (await pedirPermissao()) ? 'ativo' : 'negado';
  if (!emCurso) {
    const tentativa = executar(geracao);
    emCurso = tentativa;
    void tentativa.finally(() => {
      if (emCurso === tentativa) emCurso = undefined;
    });
  }
  return emCurso;
}

// Para quem está dentro e quer parar os avisos. Falha de rede lança, porque o aparelho segue ligado.
export function desligarAparelho(): Promise<void> {
  const desligamento = desligar([emCurso, trocaEmCurso]);
  aguardarNoProximo(desligamento);
  return desligamento;
}

async function desligar(envios: (Promise<unknown> | undefined)[]): Promise<void> {
  const dono = donoAtual();
  esquecer();
  const minha = geracao;
  const jaDesligado = dono ? await AsyncStorage.getItem(chaveDesligado(dono)) : null;
  // Antes do DELETE: se o app morrer no meio, a próxima abertura não religa os avisos.
  if (dono) await AsyncStorage.setItem(chaveDesligado(dono), '1');
  try {
    // PUT que chegasse depois do DELETE gravaria o aparelho outra vez.
    await noPrazo(Promise.allSettled(envios), PRAZO_DO_ENVIO_MS);
    await apagarNoServidor();
  } catch (erro) {
    // Sessão nova, mesmo da mesma pessoa, já tem o próprio registro.
    if (minha === geracao) talvezNoServidor = true;
    if (dono && !jaDesligado) {
      await AsyncStorage.removeItem(chaveDesligado(dono)).catch(() => undefined);
      agendarNovaTentativa?.();
    }
    throw erro;
  }
  apagarNoFcm();
}

async function apagarNoServidor(): Promise<void> {
  const id = await AsyncStorage.getItem(CHAVE_ID);
  if (!id) return;
  try {
    await pedir<void>('DELETE', `/api/dispositivos/${id}`);
  } catch (erro) {
    if (!(erro instanceof FalhaDaApi && erro.status === 404)) throw erro;
  }
}

// Para o layout. Cada sessão precisa registrar o aparelho, e quem já deu a permissão não deve ter de
// abrir a tela dos avisos. Nunca pergunta nada. Devolve a função que desliga.
export function manterRegistro(): () => void {
  if (!disponivel()) return () => undefined;
  let parado = false;
  let relogio: ReturnType<typeof setTimeout> | undefined;
  let visto: string | undefined;

  const tentar = async () => {
    clearTimeout(relogio);
    const dono = donoAtual();
    if (!dono || enviado) return;
    const resultado = await registrarSePermitido(dono);
    if (resultado === 'indisponivel') agendar();
  };
  const agendar = () => {
    if (parado) return;
    clearTimeout(relogio);
    relogio = setTimeout(() => void tentar(), NOVA_TENTATIVA_MS);
  };
  agendarNovaTentativa = agendar;
  const aoMudarSessao = () => {
    const dono = donoAtual();
    if (dono === visto) return;
    visto = dono;
    void tentar();
  };

  aoMudarSessao();
  const soltarSessao = assinarSessao(aoMudarSessao);
  // Cobre também a permissão dada nas configurações.
  const primeiroPlano = AppState.addEventListener('change', (estado) => {
    if (estado === 'active') void tentar();
  });
  return () => {
    parado = true;
    clearTimeout(relogio);
    soltarSessao();
    primeiroPlano.remove();
  };
}

async function registrarSePermitido(dono: string): Promise<ResultadoRegistro | 'desligado'> {
  const minha = geracao;
  try {
    if (await AsyncStorage.getItem(chaveDesligado(dono))) return 'desligado';
    if ((await atual().lerPermissao()) !== 'dada') return 'negado';
    if (minha !== geracao || donoAtual() !== dono) return 'indisponivel';
    return await registrar();
  } catch {
    return 'indisponivel';
  }
}

// Para a tela decidir o que oferecer. Não pede nada.
export async function situacaoDosAvisos(): Promise<Situacao> {
  if (!disponivel()) return 'indisponivel';
  try {
    const permissao = await atual().lerPermissao();
    if (permissao === 'negada') return 'negado';
    if (permissao === 'a_pedir') return 'pedir';
    const dono = donoAtual();
    if (dono && (await AsyncStorage.getItem(chaveDesligado(dono)))) return 'desligado';
    return enviado || talvezNoServidor ? 'ativo' : 'pendente';
  } catch {
    return 'indisponivel';
  }
}

function donoAtual(): string | undefined {
  const { estado, eu } = lerSessao();
  return estado === 'dentro' ? eu?.usuario.id : undefined;
}

// Sem pedido à API: a sessão já acabou quando esta limpeza executa.
aoSair(async () => {
  esquecer();
  apagarNoFcm();
});

// O servidor já parou de enviar. A falha daqui não muda isso, então não sobe para a tela.
function apagarNoFcm(): void {
  if (disponivel()) aguardarNoProximo(atual().apagarToken());
}

function aguardarNoProximo(tarefa: Promise<unknown>): void {
  limpeza = Promise.allSettled([limpeza, tarefa]);
}

async function executar(minha: number): Promise<ResultadoRegistro> {
  try {
    await atual().preparar();
    if (!(await pedirPermissao())) return 'negado';
    // Token pedido antes de o FCM apagar o anterior morreria logo depois de gravado.
    if (!(await limpezaTerminou(minha)) || minha !== geracao) return 'indisponivel';
    const token = await noPrazo(atual().obterToken(), PRAZO_DO_TOKEN_MS);
    if (!token || minha !== geracao) return 'indisponivel';
    await enviarToken(token, minha);
    if (minha !== geracao) return 'indisponivel';
    enviado = recebido = token;
    talvezNoServidor = false;
    return 'ativo';
  } catch {
    return 'indisponivel';
  }
}

async function limpezaTerminou(minha: number): Promise<boolean> {
  return (await noPrazo(semLimpeza(minha), PRAZO_DA_LIMPEZA_MS)) !== undefined;
}

// `undefined` quer dizer que o prazo venceu.
async function noPrazo<T>(tarefa: Promise<T>, prazoMs: number): Promise<T | undefined> {
  let relogio: ReturnType<typeof setTimeout> | undefined;
  const prazo = new Promise<undefined>((pronto) => {
    relogio = setTimeout(() => pronto(undefined), prazoMs);
  });
  try {
    return await Promise.race([tarefa, prazo]);
  } finally {
    clearTimeout(relogio);
  }
}

// Uma limpeza pode começar outra. Com a geração trocada, para: quem desliga espera este pedido.
async function semLimpeza(minha: number): Promise<boolean> {
  let vista: Promise<unknown> | undefined;
  while (vista !== limpeza && minha === geracao) {
    vista = limpeza;
    await vista;
  }
  return true;
}

// O FCM troca o token por conta própria. O pacote também chama aqui no pedido normal, com o mesmo token.
function aoTrocarToken(token: unknown): void {
  if (typeof token !== 'string' || !recebido || token === recebido) return;
  recebido = token;
  enviado = undefined;
  if (trocaEmCurso) return;
  const troca = enviarTroca(geracao);
  trocaEmCurso = troca;
  void troca.finally(() => {
    if (trocaEmCurso === troca) trocaEmCurso = undefined;
  });
}

async function enviarTroca(minha: number): Promise<void> {
  try {
    while (minha === geracao && recebido && enviado !== recebido) {
      const token = recebido;
      await enviarToken(token, minha);
      if (minha === geracao) enviado = token;
    }
  } catch {
    // Sem `enviado`, o próximo registro envia de novo.
    if (minha === geracao) agendarNovaTentativa?.();
  }
}

async function pedirPermissao(): Promise<boolean> {
  const permissao = await atual().lerPermissao();
  if (permissao !== 'a_pedir') return permissao === 'dada';
  return atual().pedirPermissao();
}

async function enviarToken(token: string, minha: number): Promise<void> {
  const id = (await AsyncStorage.getItem(CHAVE_ID)) ?? (await trocarId());
  if (minha !== geracao) return;
  try {
    await gravar(id, token);
  } catch (erro) {
    if (!(erro instanceof FalhaDaApi && erro.status === 409 && erro.codigo === 'id_em_uso')) throw erro;
    if (minha !== geracao) return;
    await gravar(await trocarId(), token);
  }
}

async function gravar(id: string, token: string): Promise<void> {
  await pedir<void>('PUT', `/api/dispositivos/${id}`, { token, plataforma: atual().nome });
}

async function trocarId(): Promise<string> {
  const novo = novoId();
  await AsyncStorage.setItem(CHAVE_ID, novo);
  return novo;
}

function vigiar(): void {
  if (vigiando) return;
  vigiando = true;
  assinarSessao(() => {
    if (lerSessao().estado !== 'dentro') esquecer();
  });
  atual().aoTrocarToken(aoTrocarToken);
}

function esquecer(): void {
  geracao++;
  talvezNoServidor = false;
  enviado = undefined;
  recebido = undefined;
  emCurso = undefined;
  trocaEmCurso = undefined;
}
