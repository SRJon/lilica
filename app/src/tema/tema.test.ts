import { readFileSync } from 'fs';
import { join } from 'path';
import * as React from 'react';
import * as rn from '@testing-library/react-native';
import { tokens } from './tokens';

// O react-native só carrega o hook no uso, fora do módulo isolado. A função é uma só.
const mockSistema = jest.fn();

jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({
  __esModule: true,
  default: () => mockSistema(),
}));

const mockMemoria = new Map<string, string>();

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (chave: string) => mockMemoria.get(chave) ?? null),
    setItem: jest.fn(async (chave: string, valor: string) => {
      mockMemoria.set(chave, valor);
    }),
  },
}));

// O armazém do tema é único por módulo, então cada caso isola o módulo.
// O React continua o mesmo do topo: a biblioteca de teste já o usa para montar o hook.
function montar() {
  let tema!: typeof import('./tema');
  let AsyncStorage!: { getItem: jest.Mock; setItem: jest.Mock };
  jest.isolateModules(() => {
    jest.doMock('react', () => React);
    AsyncStorage = require('@react-native-async-storage/async-storage').default;
    tema = require('./tema');
  });
  return { rn, sistema: mockSistema, AsyncStorage, tema };
}

let carregado: ReturnType<typeof montar>;
const carregar = () => carregado;

beforeEach(() => {
  mockMemoria.clear();
  mockSistema.mockReset();
  carregado = montar();
});

describe('tema', () => {
  it('tema segue o sistema', async () => {
    const { rn, sistema, tema } = carregar();
    sistema.mockReturnValue('dark');
    const { result } = await rn.renderHook(() => tema.usarTema());
    await rn.act(async () => {});
    expect(result.current.preferencia).toBe('sistema');
    expect(result.current.escuro).toBe(true);
    expect(result.current.cores).toEqual(tokens.cor.escuro);

    sistema.mockReturnValue('light');
    const claro = await rn.renderHook(() => tema.usarTema());
    await rn.act(async () => {});
    expect(claro.result.current.escuro).toBe(false);
    expect(claro.result.current.cores).toEqual(tokens.cor.claro);
  });

  it('preferencia forca o tema, e persiste', async () => {
    const { rn, sistema, AsyncStorage, tema } = carregar();
    sistema.mockReturnValue('light');
    const { result } = await rn.renderHook(() => tema.usarTema());
    await rn.act(async () => {});

    await rn.act(async () => {
      result.current.definir('escuro');
    });
    expect(result.current.escuro).toBe(true);
    expect(result.current.preferencia).toBe('escuro');
    expect(AsyncStorage.setItem).toHaveBeenCalledWith(tema.CHAVE_TEMA, 'escuro');

    const outraTela = await rn.renderHook(() => tema.usarTema());
    await rn.act(async () => {});
    expect(outraTela.result.current.preferencia).toBe('escuro');
    expect(outraTela.result.current.escuro).toBe(true);
  });

  it('preferencia gravada volta ao reabrir o app', async () => {
    const { rn, sistema, tema } = carregar();
    sistema.mockReturnValue('light');
    mockMemoria.set(tema.CHAVE_TEMA, 'escuro');
    const { result } = await rn.renderHook(() => tema.usarTema());
    await rn.act(async () => {});
    expect(result.current.preferencia).toBe('escuro');
    expect(result.current.escuro).toBe(true);
  });

  it('dois hooks montados ao mesmo tempo: definir num muda o outro', async () => {
    const { rn, sistema, tema } = carregar();
    sistema.mockReturnValue('light');
    const primeiro = await rn.renderHook(() => tema.usarTema());
    const segundo = await rn.renderHook(() => tema.usarTema());
    await rn.act(async () => {});

    await rn.act(async () => {
      primeiro.result.current.definir('escuro');
    });
    expect(primeiro.result.current.escuro).toBe(true);
    expect(segundo.result.current.escuro).toBe(true);
    expect(segundo.result.current.preferencia).toBe('escuro');
  });

  it('definir antes de a leitura terminar vence', async () => {
    const { rn, sistema, AsyncStorage, tema } = carregar();
    sistema.mockReturnValue('light');
    mockMemoria.set(tema.CHAVE_TEMA, 'claro');
    let liberarLeitura: (valor: string | null) => void = () => {};
    AsyncStorage.getItem.mockImplementationOnce(
      () => new Promise<string | null>((resolve) => { liberarLeitura = resolve; }),
    );

    const { result } = await rn.renderHook(() => tema.usarTema());
    await rn.act(async () => {
      result.current.definir('escuro');
    });
    await rn.act(async () => {
      liberarLeitura('claro');
    });
    expect(result.current.preferencia).toBe('escuro');
    expect(result.current.escuro).toBe(true);
  });

  it('a leitura do armazenamento acontece uma vez, mesmo com dois hooks', async () => {
    const { rn, sistema, AsyncStorage, tema } = carregar();
    sistema.mockReturnValue('light');
    await rn.renderHook(() => tema.usarTema());
    await rn.renderHook(() => tema.usarTema());
    await rn.act(async () => {});
    expect(AsyncStorage.getItem).toHaveBeenCalledTimes(1);
  });

  it('falha de leitura mantém sistema, sem rejeição', async () => {
    const { rn, sistema, AsyncStorage, tema } = carregar();
    sistema.mockReturnValue('light');
    AsyncStorage.getItem.mockImplementationOnce(() => Promise.reject(new Error('disco')));
    const { result } = await rn.renderHook(() => tema.usarTema());
    await rn.act(async () => {});
    expect(result.current.preferencia).toBe('sistema');
    expect(result.current.escuro).toBe(false);
  });

  it('falha de gravação mantém a escolha em memória', async () => {
    const { rn, sistema, AsyncStorage, tema } = carregar();
    sistema.mockReturnValue('light');
    AsyncStorage.setItem.mockImplementationOnce(() => Promise.reject(new Error('cheio')));
    const { result } = await rn.renderHook(() => tema.usarTema());
    await rn.act(async () => {});
    await rn.act(async () => {
      result.current.definir('escuro');
    });
    expect(result.current.escuro).toBe(true);
    expect(result.current.preferencia).toBe('escuro');
  });

  it('sem lucide', () => {
    const pacote = JSON.parse(
      readFileSync(join(__dirname, '../../package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const nomes = [
      ...Object.keys(pacote.dependencies ?? {}),
      ...Object.keys(pacote.devDependencies ?? {}),
    ];
    expect(nomes.filter((n) => n.startsWith('lucide'))).toEqual([]);
  });

  it('escalas completas', () => {
    const claro = Object.keys(tokens.cor.claro).sort();
    const escuro = Object.keys(tokens.cor.escuro).sort();
    expect(escuro).toEqual(claro);
  });
});
