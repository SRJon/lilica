import { useSuspenseQuery } from '@tanstack/react-query';
import { Platform } from 'react-native';
import type { components } from './tipos';

export type Metodo = 'GET' | 'POST' | 'PUT' | 'DELETE';
export type Papel = components['schemas']['Papel'];
type Eu = components['schemas']['Eu'];
type Erro = components['schemas']['Erro'];

const PRAZO_MS = 15_000;
// Exportar e apagar crescem com o tempo de uso. A API dá 10 minutos, mas aqui a pessoa espera com a
// tela presa: com a conexão morta, 2 minutos já é muito.
export const PRAZO_LONGO_MS = 120_000;
const SEM_JSON = Symbol('sem-json');

export class FalhaDaApi extends Error {
  status: number;
  codigo: string;
  detalhe?: string;

  constructor(status: number, codigo: string, detalhe?: string) {
    super(codigo);
    Object.setPrototypeOf(this, FalhaDaApi.prototype);
    this.name = 'FalhaDaApi';
    this.status = status;
    this.codigo = codigo;
    this.detalhe = detalhe;
  }
}

export class SemRede extends Error {
  constructor() {
    super('sem_rede');
    Object.setPrototypeOf(this, SemRede.prototype);
    this.name = 'SemRede';
  }
}

export class BaseAusente extends Error {
  constructor() {
    super('EXPO_PUBLIC_API_URL vazia no app nativo');
    Object.setPrototypeOf(this, BaseAusente.prototype);
    this.name = 'BaseAusente';
  }
}

export class SemPaciente extends Error {
  constructor() {
    super('usuário sem paciente com vínculo ativo');
    Object.setPrototypeOf(this, SemPaciente.prototype);
    this.name = 'SemPaciente';
  }
}

// A sessão se registra aqui, e o cliente não a importa. Cada pedido leva a credencial do momento
// do envio, e `expirou` vale só para ela. `leuEu` recebe todo `GET /api/eu`: na web, o cookie pode ter
// passado a ser de outra pessoa, e só essa resposta diz.
export type Credencial = { token?: string; expirou: () => void | Promise<void>; leuEu?: (eu: Eu) => void };
const ROTA_DO_EU = '/api/eu';
let lerCredencial: (() => Promise<Credencial>) | undefined;

export function registrarSessao(ler: () => Promise<Credencial>): void {
  lerCredencial = ler;
}

export function éNaoAutenticado(erro: unknown): boolean {
  return erro instanceof FalhaDaApi && erro.status === 401 && erro.codigo === 'nao_autenticado';
}

// Único ponto de saída do app para a API. Sessão e 401 entram aqui.
export async function pedir<T>(metodo: Metodo, rota: string, corpo?: unknown, prazoMs = PRAZO_MS): Promise<T> {
  const web = Platform.OS === 'web';
  const url = web ? rota : enderecoNativo(rota);
  const envio = corpo === undefined ? undefined : JSON.stringify(corpo);
  const credencial = lerCredencial ? await lerCredencial() : undefined;
  const controle = new AbortController();
  const relogio = setTimeout(() => controle.abort(), prazoMs);
  try {
    const resposta = await fetch(url, {
      method: metodo,
      headers: cabecalhos(corpo !== undefined, !web, credencial?.token),
      body: envio,
      credentials: web ? 'same-origin' : 'omit',
      signal: controle.signal,
    });
    const texto = await resposta.text();
    const dados = lerResposta<T>(resposta.status, resposta.ok, texto);
    if (metodo === 'GET' && rota === ROTA_DO_EU) credencial?.leuEu?.(dados as Eu);
    return dados;
  } catch (erro) {
    // Quem pediu só recebe o 401 depois de a sessão se decidir.
    if (éNaoAutenticado(erro)) await credencial?.expirou();
    if (erro instanceof FalhaDaApi) throw erro;
    throw new SemRede();
  } finally {
    clearTimeout(relogio);
  }
}

function enderecoNativo(rota: string): string {
  const base = process.env.EXPO_PUBLIC_API_URL;
  if (!base) throw new BaseAusente();
  return base + rota;
}

function cabecalhos(temCorpo: boolean, nativo: boolean, token?: string): Record<string, string> {
  const cabecalho: Record<string, string> = { Accept: 'application/json' };
  if (temCorpo) cabecalho['Content-Type'] = 'application/json';
  if (nativo) cabecalho['X-Lilica-Cliente'] = 'android';
  if (nativo && token) cabecalho.Authorization = `Bearer ${token}`;
  return cabecalho;
}

function lerResposta<T>(status: number, ok: boolean, texto: string): T {
  if (status === 204 || (ok && texto === '')) return undefined as T;
  const dados = lerJson(texto);
  if (ok && dados !== SEM_JSON) return dados as T;
  if (!ok && éErro(dados)) throw new FalhaDaApi(status, dados.codigo, dados.detalhe || undefined);
  throw new FalhaDaApi(status, 'erro_desconhecido');
}

function lerJson(texto: string): unknown {
  try {
    return JSON.parse(texto);
  } catch {
    return SEM_JSON;
  }
}

function éErro(valor: unknown): valor is Erro {
  if (typeof valor !== 'object' || valor === null) return false;
  const campos = valor as Record<string, unknown>;
  return (
    typeof campos.codigo === 'string' &&
    typeof campos.mensagem === 'string' &&
    typeof campos.detalhe === 'string'
  );
}

export type PacienteAtivo = { id: string; papel: Papel; fuso: string };

export function escolherPaciente(eu: Eu): PacienteAtivo {
  const primeiro = eu.pacientes[0];
  if (!primeiro) throw new SemPaciente();
  return { id: primeiro.id, papel: primeiro.papel, fuso: primeiro.fuso };
}

export function usarPaciente(): PacienteAtivo {
  const { data } = useSuspenseQuery({
    queryKey: ['eu'],
    queryFn: () => pedir<Eu>('GET', '/api/eu'),
  });
  return escolherPaciente(data);
}
