import { useSyncExternalStore } from 'react';
import { QueryClient } from '@tanstack/react-query';
import { Platform } from 'react-native';
import { FalhaDaApi, pedir, registrarSessao, éNaoAutenticado } from './cliente';
import * as cofre from './cofre';
import type { components } from './tipos';

export type Eu = components['schemas']['Eu'];
export type SessaoAberta = components['schemas']['SessaoAberta'];
// `motivo` diz por que a conta ainda não abriu. Só vem com `carregando`, depois da primeira falha.
export type MotivoDaEspera = 'rede' | 'servidor';
export type Sessao = { estado: 'carregando' | 'fora' | 'termo' | 'dentro'; eu?: Eu; motivo?: MotivoDaEspera };

const CARREGANDO: Sessao = { estado: 'carregando' };
const FORA: Sessao = { estado: 'fora' };
const ESPERA_INICIAL_MS = 1_000;
const ESPERA_MAXIMA_MS = 30_000;

const REPETICOES = 3;

// Recusa do servidor não muda na repetição, e as três esperas prendiam a tela em `Carregando…` por 7 segundos.
function repetir(falhas: number, erro: Error): boolean {
  const recusada = erro instanceof FalhaDaApi && erro.status < 500;
  return !recusada && falhas < REPETICOES;
}

// O único QueryClient do app.
export const consultas = new QueryClient({ defaultOptions: { queries: { retry: repetir } } });

let retrato = CARREGANDO;
let token: string | undefined;
// Muda a cada sessão aberta ou encerrada. Resposta de geração antiga não altera a sessão atual.
let geracao = 0;
let iniciada = false;
let leitura: Promise<void> | undefined;
// Vale só para a geração que saiu. Limpeza lenta não prende quem entra depois.
let saida: { geracao: number; fim: Promise<void> } | undefined;
let ultimaNoCofre: Promise<void> = Promise.resolve();
const ouvintes = new Set<() => void>();
const limpezas = new Set<() => Promise<void>>();

const nativo = () => Platform.OS !== 'web';

// O cookie é um só para todas as abas. O aviso não leva dado nenhum: quem ouve relê o Eu.
const CANAL = 'lilica_sessao';
let canal: BroadcastChannel | undefined;
// Na web, o 401 pode ser de um pedido que saiu com o cookie anterior. Reler o Eu tira a dúvida.
type Confirmacao = { geracao: number; fim?: Promise<void> };
let confirmacao: Confirmacao | undefined;
// Interrompe a espera entre duas tentativas de ler o Eu.
let acordar: (() => void) | undefined;

registrarSessao(async () => {
  await lerToken();
  const minha = geracao;
  const vista = confirmacao;
  return { token, expirou: () => expirar(minha, vista), leuEu: (eu) => conferirConta(minha, eu) };
});

export async function entrar(telefone: string, senha: string): Promise<Eu> {
  return abrir(await pedir<SessaoAberta>('POST', '/api/sessoes', { telefone, senha }));
}

// Sem rede depois do login, a sessão já vale: a promessa falha, e o app segue tentando ler o Eu.
export async function abrir(sessao: SessaoAberta): Promise<Eu> {
  const novo = nativo() ? sessao.token : undefined;
  if (nativo() && !novo) throw new FalhaDaApi(201, 'erro_desconhecido');
  const minha = ++geracao;
  token = novo;
  iniciada = true;
  leitura = Promise.resolve();
  avisarAbas();
  if (retrato.eu) publicar(CARREGANDO);
  consultas.clear();
  if (novo) await noCofre(() => cofre.guardar(novo));
  try {
    return await buscarEu(minha);
  } catch (erro) {
    if (minha === geracao) {
      publicar({ ...CARREGANDO, motivo: motivoDe(erro) });
      void insistir(minha, 1);
    }
    throw erro;
  }
}

// Relê o Eu. É o que tira a pessoa do estado `termo` depois do aceite.
export function atualizarEu(): Promise<Eu> {
  return buscarEu(geracao);
}

// Quem espera a conta abrir não precisa aguardar o relógio.
export function tentarAgora(): void {
  acordar?.();
}

export function sair(): Promise<void> {
  if (saida?.geracao === geracao) return saida.fim;
  const esta = {
    geracao,
    fim: encerrarNoServidor().finally(() => {
      if (saida === esta) saida = undefined;
    }),
  };
  saida = esta;
  return esta.fim;
}

// Executa só em `sair`, nunca no 401. A limpeza é chamada com a pessoa ainda em `lerSessao()`, e
// precisa ler quem é antes do primeiro `await`. O servidor já encerrou a sessão nesse ponto.
export function aoSair(limpar: () => Promise<void>): void {
  limpezas.add(limpar);
}

export function usarSessao(): Sessao {
  return useSyncExternalStore(assinarSessao, lerSessao);
}

export function lerSessao(): Sessao {
  return retrato;
}

export function assinarSessao(ouvinte: () => void): () => void {
  ouvintes.add(ouvinte);
  iniciar();
  return () => {
    ouvintes.delete(ouvinte);
  };
}

function iniciar(): void {
  if (iniciada) return;
  iniciada = true;
  ouvirAbas();
  const minha = geracao;
  void lerToken().then(() => {
    if (minha !== geracao) return;
    if (nativo() && !token) publicar(FORA);
    else void insistir(minha, 0);
  });
}

function lerToken(): Promise<void> {
  leitura ??= (async () => {
    const minha = geracao;
    const lido = await cofre.ler();
    if (minha === geracao) token = lido;
  })();
  return leitura;
}

async function buscarEu(minha: number): Promise<Eu> {
  const eu = await pedir<Eu>('GET', '/api/eu');
  const novo: Sessao = { estado: eu.termo_aceito_em ? 'dentro' : 'termo', eu };
  if (minha === geracao) publicar(novo);
  return eu;
}

// Falha que não é 401 nunca vira `fora`: a pessoa continua com sessão, só não dá para ler o Eu.
async function insistir(minha: number, primeira: number): Promise<void> {
  for (let tentativa = primeira; ; tentativa++) {
    if (tentativa > 0) await esperar(tentativa);
    if (minha !== geracao) return;
    try {
      await buscarEu(minha);
      return;
    } catch (erro) {
      // A próxima volta confere a geração: o 401 já a trocou. Quem já está dentro continua na tela.
      if (minha === geracao && retrato.estado === 'carregando') publicar({ ...CARREGANDO, motivo: motivoDe(erro) });
    }
  }
}

function esperar(tentativa: number): Promise<void> {
  const ms = Math.min(ESPERA_INICIAL_MS * 2 ** (tentativa - 1), ESPERA_MAXIMA_MS);
  return new Promise((pronto) => {
    const relogio = setTimeout(pronto, ms);
    acordar = () => {
      clearTimeout(relogio);
      pronto();
    };
  });
}

function motivoDe(erro: unknown): MotivoDaEspera {
  return erro instanceof FalhaDaApi ? 'servidor' : 'rede';
}

// Outra pessoa entrou neste navegador. Tudo que está na tela é de quem saiu. A fila dela fica guardada:
// só `sair` a apaga, e ela não pediu para sair.
function conferirConta(minha: number, eu: Eu): void {
  if (minha !== geracao || !retrato.eu || retrato.eu.usuario.id === eu.usuario.id) return;
  geracao++;
  publicar(CARREGANDO);
  consultas.clear();
  void insistir(geracao, 0);
}

function ouvirAbas(): void {
  if (nativo() || canal || typeof BroadcastChannel === 'undefined') return;
  canal = new BroadcastChannel(CANAL);
  canal.onmessage = () => void insistir(geracao, 0);
}

function avisarAbas(): void {
  ouvirAbas();
  canal?.postMessage('mudou');
}

async function encerrarNoServidor(): Promise<void> {
  const minha = geracao;
  try {
    await pedir<void>('DELETE', '/api/sessoes/atual');
  } catch (erro) {
    // Na web, o cookie HttpOnly só sai pelo servidor. Sem essa resposta, a conta segue aberta.
    if (!nativo() && !éNaoAutenticado(erro)) throw erro;
  }
  if (minha !== geracao) return;
  const chamadas = Promise.allSettled([...limpezas].map(async (limpar) => limpar()));
  await encerrar();
  avisarAbas();
  await chamadas;
}

// Durante a saída, quem encerra é ela, porque as limpezas ainda precisam saber quem saiu.
// `vista` é a releitura em curso quando o pedido saiu: ele já foi com o cookie de agora, e o 401 dele vale.
function expirar(minha: number, vista: Confirmacao | undefined): Promise<void> | void {
  if (minha !== geracao || saida?.geracao === minha) return;
  const emCurso = confirmacao?.geracao === minha ? confirmacao : undefined;
  if (nativo() || !retrato.eu || (emCurso && vista === emCurso)) {
    void encerrar();
    return;
  }
  return (emCurso ?? confirmar(minha)).fim;
}

function confirmar(minha: number): Confirmacao {
  const esta: Confirmacao = { geracao: minha };
  confirmacao = esta;
  const acabou = () => {
    if (confirmacao === esta) confirmacao = undefined;
  };
  esta.fim = buscarEu(minha).then(acabou, acabou);
  return esta;
}

function encerrar(): Promise<void> {
  geracao++;
  token = undefined;
  publicar(FORA);
  consultas.clear();
  return noCofre(cofre.apagar);
}

// Uma operação por vez, na ordem pedida. O apagar de uma sessão nunca passa na frente do guardar da outra.
function noCofre(operacao: () => Promise<void>): Promise<void> {
  ultimaNoCofre = ultimaNoCofre.then(operacao);
  return ultimaNoCofre;
}

function publicar(novo: Sessao): void {
  if (novo === retrato) return;
  retrato = novo;
  ouvintes.forEach((ouvinte) => ouvinte());
}
