import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { entregarArquivo } from './entregar';
import { entregarArquivo as entregarNaWeb } from './entregar.web';

const mockPassos: string[] = [];
const mockCompartilhar = jest.fn();
let mockDisponivel = true;

jest.mock('../api/sessao', () => {
  const limpezas: (() => Promise<void>)[] = [];
  return { limpezas, aoSair: (limpar: () => Promise<void>) => limpezas.push(limpar) };
});
jest.mock('expo-sharing', () => ({
  isAvailableAsync: async () => mockDisponivel,
  shareAsync: (...args: unknown[]) => {
    mockPassos.push('compartilha');
    return mockCompartilhar(...args);
  },
}));
jest.mock('expo-file-system', () => ({
  Paths: { cache: 'cache:/' },
  Directory: class {
    exists = true;
    create() {
      mockPassos.push('cria pasta');
    }
    delete() {
      mockPassos.push('apaga pasta');
    }
  },
  File: class {
    uri = 'cache:/exportacao/a.json';
    write(texto: string) {
      mockPassos.push(`grava ${texto}`);
    }
  },
}));

beforeEach(() => {
  mockPassos.length = 0;
  mockDisponivel = true;
  mockCompartilhar.mockReset().mockResolvedValue(undefined);
});

describe('entregarArquivo no aparelho', () => {
  it('apaga a cópia anterior, grava e compartilha', async () => {
    await entregarArquivo('a.json', '{}');
    expect(mockPassos).toEqual(['apaga pasta', 'cria pasta', 'grava {}', 'compartilha']);
    expect(mockCompartilhar).toHaveBeenCalledWith('cache:/exportacao/a.json', expect.objectContaining({ mimeType: 'application/json' }));
  });

  it('sem como compartilhar: falha e não grava nada', async () => {
    mockDisponivel = false;
    await expect(entregarArquivo('a.json', '{}')).rejects.toThrow('sem_compartilhar');
    expect(mockPassos).toEqual([]);
  });

  it('abrir o app apaga a cópia que ficou de antes', () => {
    jest.isolateModules(() => {
      jest.requireActual('./entregar');
    });
    expect(mockPassos).toEqual(['apaga pasta']);
  });

  // As rotas carregam sob demanda. Sem isto, a limpeza só existiria depois de abrir a tela de dados.
  it('a casca do app carrega a limpeza na partida', () => {
    const casca = readFileSync(join(__dirname, '../app/_layout.tsx'), 'utf8');
    expect(casca).toContain("import '../arquivo/entregar';");
  });

  it('sair da conta apaga a cópia', async () => {
    const { limpezas } = jest.requireMock('../api/sessao');
    await limpezas[0]();
    expect(mockPassos).toEqual(['apaga pasta']);
  });
});

describe('entregarArquivo na web', () => {
  it('baixa com o nome pedido e solta o endereço depois', async () => {
    jest.useFakeTimers();
    const ligacao = { href: '', download: '', click: jest.fn() };
    const antes = { document: globalThis.document, criar: URL.createObjectURL, soltar: URL.revokeObjectURL };
    const soltar = jest.fn();
    Object.assign(globalThis, { document: { createElement: () => ligacao } });
    Object.assign(URL, { createObjectURL: () => 'blob:1', revokeObjectURL: soltar });
    try {
      await entregarNaWeb('a.json', '{}');
      expect(ligacao).toMatchObject({ href: 'blob:1', download: 'a.json' });
      expect(ligacao.click).toHaveBeenCalledTimes(1);
      expect(soltar).not.toHaveBeenCalled();
      jest.runAllTimers();
      expect(soltar).toHaveBeenCalledWith('blob:1');
    } finally {
      Object.assign(globalThis, { document: antes.document });
      Object.assign(URL, { createObjectURL: antes.criar, revokeObjectURL: antes.soltar });
      jest.useRealTimers();
    }
  });
});
