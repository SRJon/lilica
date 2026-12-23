import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Platform } from 'react-native';
import * as rn from '@testing-library/react-native';
import { FalhaDaApi, SemPaciente, SemRede, escolherPaciente, pedir } from './cliente';
import { exportarPaciente, usarCatalogo, usarRegistros, usarRemedio } from './consultas';

const RAIZ = join(__dirname, '..', '..', '..');
const CONTRATO = join(RAIZ, 'docs', 'api', 'openapi.yaml');
const CLI = join(RAIZ, 'app', 'node_modules', 'openapi-typescript', 'bin', 'cli.js');
const TIPOS = join(__dirname, 'tipos.ts');
const ENDERECO = 'https://api.exemplo.test';
const PRAZO_MS = 15_000;

let fetchMock: jest.Mock;

function resposta(status: number, corpo = ''): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    text: () => Promise.resolve(corpo),
  } as unknown as Response;
}

const erroJson = (codigo: string, detalhe = '') =>
  JSON.stringify({ codigo, mensagem: 'frase genérica', detalhe });

// Consulta de verdade: o hook chama o fetch, e o teste lê a URL que saiu.
async function urlDaConsulta(usar: () => unknown): Promise<string> {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const envoltorio = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client: cliente }, children);
  fetchMock.mockResolvedValue(resposta(200, '[]'));
  await rn.renderHook(usar, { wrapper: envoltorio });
  await rn.waitFor(() => expect(fetchMock).toHaveBeenCalled());
  cliente.clear();
  return fetchMock.mock.calls[0][0] as string;
}

beforeEach(() => {
  fetchMock = jest.fn();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  process.env.EXPO_PUBLIC_API_URL = ENDERECO;
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('cliente da API', () => {
  it('tipos em dia', () => {
    const pasta = mkdtempSync(join(tmpdir(), 'tipos-'));
    try {
      const gerado = join(pasta, 'tipos.ts');
      execFileSync(process.execPath, [CLI, CONTRATO, '-o', gerado], { stdio: 'ignore' });
      expect(readFileSync(gerado, 'utf8')).toBe(readFileSync(TIPOS, 'utf8'));
    } finally {
      rmSync(pasta, { recursive: true, force: true });
    }
  });

  it('erro com codigo', async () => {
    fetchMock.mockResolvedValue(resposta(409, erroJson('id_em_uso')));
    const erro = await pedir('POST', '/api/x', {}).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(FalhaDaApi);
    expect(erro).toMatchObject({ status: 409, codigo: 'id_em_uso' });
  });

  it('sem rede', async () => {
    fetchMock.mockRejectedValue(new TypeError('Network request failed'));
    await expect(pedir('GET', '/api/eu')).rejects.toBeInstanceOf(SemRede);
  });

  it('prazo', async () => {
    jest.useFakeTimers();
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_ok, falha) => {
          init.signal?.addEventListener('abort', () => falha(new Error('abortado')));
        }),
    );
    const chamada = pedir('GET', '/api/eu').catch((e: unknown) => e);
    const sinal = fetchMock.mock.calls[0][1].signal as AbortSignal;
    jest.advanceTimersByTime(PRAZO_MS - 1);
    expect(sinal.aborted).toBe(false);
    jest.advanceTimersByTime(1);
    await expect(chamada).resolves.toBeInstanceOf(SemRede);
  });

  it('corpo travado depois do cabeçalho vira SemRede no prazo', async () => {
    jest.useFakeTimers();
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        Promise.resolve({
          status: 200,
          ok: true,
          text: () =>
            new Promise((_ok, falha) => {
              init.signal?.addEventListener('abort', () => falha(new Error('abortado')));
            }),
        } as unknown as Response),
    );
    const chamada = pedir('GET', '/api/eu').catch((e: unknown) => e);
    await jest.advanceTimersByTimeAsync(PRAZO_MS);
    await expect(chamada).resolves.toBeInstanceOf(SemRede);
  });

  it('corpo que não serializa falha com o erro original, sem chamar a rede', async () => {
    const erro = await pedir('POST', '/api/x', { valor: 1n }).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(TypeError);
    expect(erro).not.toBeInstanceOf(SemRede);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('erro sem json', async () => {
    fetchMock.mockResolvedValue(resposta(502, '<html>Bad Gateway</html>'));
    const erro = await pedir('GET', '/api/eu').catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(FalhaDaApi);
    expect(erro).toMatchObject({ status: 502, codigo: 'erro_desconhecido' });
  });

  it('limpa o temporizador depois da resposta', async () => {
    jest.useFakeTimers();
    fetchMock.mockResolvedValue(resposta(200, '{"ok":true}'));
    await pedir('GET', '/api/eu');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('204 e corpo vazio voltam undefined', async () => {
    fetchMock.mockResolvedValueOnce(resposta(204));
    await expect(pedir('DELETE', '/api/x')).resolves.toBeUndefined();
    fetchMock.mockResolvedValueOnce(resposta(200, ''));
    await expect(pedir('GET', '/api/x')).resolves.toBeUndefined();
  });

  it('corpo de erro que não é o schema vira erro_desconhecido', async () => {
    fetchMock.mockResolvedValue(resposta(500, '{"x":1}'));
    const erro = await pedir('GET', '/api/x').catch((e: unknown) => e);
    expect(erro).toMatchObject({ status: 500, codigo: 'erro_desconhecido' });
  });

  it('web usa caminho relativo, same-origin e sem cabeçalho de cliente', async () => {
    jest.replaceProperty(Platform, 'OS', 'web');
    fetchMock.mockResolvedValue(resposta(200, '{}'));
    await pedir('GET', '/api/eu');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/eu');
    expect(init.credentials).toBe('same-origin');
    expect(init.headers['X-Lilica-Cliente']).toBeUndefined();
  });

  it('nativo monta a base, omite cookie e envia o cliente android', async () => {
    fetchMock.mockResolvedValue(resposta(200, '{}'));
    await pedir('GET', '/api/eu');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${ENDERECO}/api/eu`);
    expect(init.credentials).toBe('omit');
    expect(init.headers['X-Lilica-Cliente']).toBe('android');
  });

  it('nativo sem base falha antes de qualquer envio', async () => {
    delete process.env.EXPO_PUBLIC_API_URL;
    await expect(pedir('GET', '/api/eu')).rejects.toThrow(/EXPO_PUBLIC_API_URL/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('escolhe o primeiro paciente e falha sem nenhum', () => {
    const eu = (pacientes: { id: string; papel: 'responsavel' | 'cuidadora'; fuso: string }[]) => ({
      usuario: { id: 'u', nome: 'Ana', telefone: '+5500000000000' },
      termo_aceito_em: null,
      pacientes: pacientes.map((p) => ({ ...p, nome: 'Dona' })),
    });
    expect(escolherPaciente(eu([{ id: 'a', papel: 'cuidadora', fuso: 'America/Sao_Paulo' }, { id: 'b', papel: 'responsavel', fuso: 'UTC' }]))).toEqual({
      id: 'a',
      papel: 'cuidadora',
      fuso: 'America/Sao_Paulo',
    });
    expect(() => escolherPaciente(eu([]))).toThrow(SemPaciente);
  });

  it('exportação faz GET na rota do paciente', async () => {
    fetchMock.mockResolvedValue(resposta(200, '{}'));
    await exportarPaciente('pac-1');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${ENDERECO}/api/pacientes/pac-1/exportacao`);
    expect(init.method).toBe('GET');
  });

  it('exportação espera 2 minutos, e não os 15 s das outras rotas', async () => {
    jest.useFakeTimers();
    try {
      fetchMock.mockImplementation((_url: string, { signal }: { signal: AbortSignal }) =>
        new Promise((_, falhar) => signal.addEventListener('abort', () => falhar(new Error('abortado')))));
      const fim = jest.fn();
      void exportarPaciente('pac-1').catch(fim);
      await jest.advanceTimersByTimeAsync(119_000);
      expect(fim).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1_000);
      expect(fim).toHaveBeenCalledWith(expect.any(SemRede));
    } finally {
      jest.useRealTimers();
    }
  });

  it('consulta sem query não põe interrogação na URL', async () => {
    const url = await urlDaConsulta(() => usarRegistros('pac-1'));
    expect(url).toBe(`${ENDERECO}/api/pacientes/pac-1/registros`);
  });

  it('consulta codifica os valores da query', async () => {
    const url = await urlDaConsulta(() => usarCatalogo('dor & febre+x'));
    expect(url).toBe(`${ENDERECO}/api/catalogo?q=dor+%26+febre%2Bx`);
  });

  it('consulta codifica paciente e remédio na rota', async () => {
    const url = await urlDaConsulta(() => usarRemedio('pac/1', 'rem?2'));
    expect(url).toBe(`${ENDERECO}/api/pacientes/pac%2F1/remedios/rem%3F2`);
  });
});
