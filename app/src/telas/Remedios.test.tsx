import * as rn from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Remedios } from './Remedios';

const mockRoteador = { push: jest.fn() };
const mockPedir = jest.fn();
const mockReposicoes = jest.fn();
const mockPaciente = { id: 'pac-1', papel: 'cuidadora', fuso: 'America/Sao_Paulo' };
let mockFoco: { entrar: () => void; sair: () => void } | undefined;

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    useRouter: () => mockRoteador,
    usePathname: () => '/',
    Link: ({ children }: { children: unknown }) => children,
    useFocusEffect: (efeito: () => () => void) =>
      useEffect(() => {
        let sair: (() => void) | undefined = efeito();
        const anterior = mockFoco;
        mockFoco = {
          sair: () => {
            anterior?.sair();
            sair?.();
            sair = undefined;
          },
          entrar: () => {
            anterior?.entrar();
            sair = efeito();
          },
        };
        return () => sair?.();
      }, [efeito]),
  };
});

jest.mock('../api/cliente', () => ({
  ...jest.requireActual('../api/cliente'),
  pedir: (metodo: string, rota: string, ...resto: unknown[]) =>
    rota.endsWith('/reposicoes') ? mockReposicoes(metodo, rota) : mockPedir(metodo, rota, ...resto),
  usarPaciente: () => mockPaciente,
}));

jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({
  __esModule: true,
  default: () => 'light',
}));

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => undefined),
  },
}));

function remedio(nome: string, mais: object = {}) {
  return {
    id: `rem-${nome}`,
    nome,
    unidade: 'comprimido',
    via: 'oral',
    rendimento: '30',
    saldo: '30',
    dias_restantes: 30,
    doses_restantes: null,
    baixo: false,
    ...mais,
  };
}

let itens: object[];
let parados: object[] | undefined;
let cliente: QueryClient;

// Parado vem no mesmo GET, com a parada. `parado_em` é o instante em que parou.
function parada(nome: string, parado_em: string, autor = 'Ana') {
  return {
    id: `rem-${nome}`,
    nome,
    parada: {
      id: `par-${nome}`,
      autor: { id: 'usr-1', nome: autor },
      parado_em,
      motivo: 'Efeito colateral',
      desfazer_ate: '2026-12-31T13:05:00Z',
    },
  };
}

async function montar() {
  const tela = await rn.render(
    <QueryClientProvider client={cliente}>
      <Remedios />
    </QueryClientProvider>,
  );
  await rn.screen.findByTestId(itens.length ? 'remedios-acao' : 'remedios-vazio');
  if (itens.length) await rn.screen.findAllByTestId('remedios-item');
  return tela;
}

const linhas = () => rn.screen.getAllByTestId('remedios-item').map((linha) => linha.props['aria-label'] ?? linha.props.accessibilityLabel);

beforeEach(() => {
  itens = [];
  parados = undefined;
  // Efeito de tela já desmontada não pode voltar: o relógio dela seguraria o jest.
  mockFoco = undefined;
  mockPedir.mockReset().mockImplementation(async () => ({ itens, ...(parados ? { parados } : {}) }));
  mockReposicoes.mockReset().mockImplementation(async () => ({ itens: [] }));
  mockRoteador.push.mockReset();
  cliente = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
});

afterEach(async () => {
  await rn.cleanup();
  cliente.clear();
});

describe('Remedios', () => {
  it('ordem: segue a do servidor, com os dias restantes', async () => {
    itens = [remedio('Losartana', { dias_restantes: 1, saldo: '2' }), remedio('Metoprolol', { dias_restantes: 60, saldo: '60.5' })];
    await montar();
    expect(linhas()).toEqual([
      'Losartana. 1 dia. Saldo de 2 comprimidos',
      'Metoprolol. 60 dias. Saldo de 60,5 comprimidos',
    ]);
    expect(mockPedir).toHaveBeenCalledWith('GET', '/api/pacientes/pac-1/remedios');
    expect(rn.screen.getByText('O que acaba primeiro vem primeiro')).toBeTruthy();
  });

  it('prazo baixo: a linha ganha marca e texto', async () => {
    itens = [
      remedio('Donepezila', { baixo: true, dias_restantes: 0, saldo: '0' }),
      remedio('Losartana', { baixo: true, dias_restantes: 4, saldo: '8' }),
      remedio('Cálcio'),
    ];
    await montar();
    expect(rn.screen.getByText('Acabou')).toBeTruthy();
    expect(rn.screen.getByText('Está acabando. Saldo de 8 comprimidos')).toBeTruthy();
    const fundos = rn.screen.getAllByTestId('remedios-prazo').map((prazo) => rn.within(prazo) && Object.assign({}, ...[prazo.props.style].flat(5).filter(Boolean)).backgroundColor);
    expect(new Set(fundos).size).toBe(3);
    expect(fundos[2]).toBeUndefined();
  });

  it('so se necessario: mostra doses, no lugar de dias', async () => {
    itens = [remedio('Dipirona', { unidade: 'gota', saldo: '100', dias_restantes: null, doses_restantes: 5, baixo: true })];
    await montar();
    expect(linhas()).toEqual(['Dipirona. 5 doses. Está acabando. Saldo de 100 gotas. Só se necessário']);
  });

  it('prazo zero com saldo: não diz que acabou', async () => {
    itens = [
      remedio('Losartana', { baixo: true, dias_restantes: 0, saldo: '1' }),
      remedio('Dipirona', { baixo: true, dias_restantes: null, doses_restantes: 0, saldo: '5', unidade: 'gota' }),
    ];
    await montar();
    expect(rn.screen.getByText('Não chega a mais um dia. Saldo de 1 comprimido')).toBeTruthy();
    expect(rn.screen.getByText('Não chega a uma dose. Saldo de 5 gotas. Só se necessário')).toBeTruthy();
  });

  it('sem consumo previsto: não inventa prazo', async () => {
    itens = [remedio('Colírio', { unidade: 'ml', saldo: '7.5', dias_restantes: null })];
    await montar();
    expect(linhas()).toEqual(['Colírio. Sem previsão. Saldo de 7,5 ml']);
    expect(rn.screen.queryByText('O que acaba primeiro vem primeiro')).toBeNull();
  });

  it('saldo negativo: pede a contagem', async () => {
    itens = [remedio('Losartana', { saldo: '-3', dias_restantes: 0, baixo: true })];
    await montar();
    expect(rn.screen.getByText('Saldo negativo de 3 comprimidos. Conte o que tem.')).toBeTruthy();
  });

  it('nome longo: o nome quebra linha, sem reticências', async () => {
    const nome = 'Associação de carbonato de cálcio 600 mg com colecalciferol 400 UI em comprimidos revestidos';
    itens = [remedio(nome)];
    await montar();
    expect(rn.screen.getByText(nome).props.numberOfLines).toBeUndefined();
  });

  it('vazio: a tela oferece o cadastro', async () => {
    await montar();
    expect(rn.screen.getByText('Nenhum remédio cadastrado')).toBeTruthy();
    expect(rn.screen.queryByText('O que acaba primeiro vem primeiro')).toBeNull();
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Cadastrar remédio' }));
    expect(mockRoteador.push).toHaveBeenCalledWith('/remedios/novo');
  });

  it('ação principal: Chegou remédio abre a escolha e leva ao estoque do remédio', async () => {
    itens = [remedio('Losartana'), remedio('Dipirona', { id: 'rem/2', dias_restantes: null, doses_restantes: 5 })];
    await montar();
    expect(rn.screen.getByTestId('remedios-acao')).toHaveTextContent('Chegou remédio');
    await rn.fireEvent.press(rn.screen.getByTestId('remedios-acao'));
    expect(rn.screen.getByText('Qual remédio chegou?')).toBeTruthy();
    expect(mockRoteador.push).not.toHaveBeenCalled();
    await rn.fireEvent.press(rn.screen.getAllByTestId('entrada-item')[1]);
    expect(mockRoteador.push).toHaveBeenCalledWith('/remedios/rem%2F2/estoque?modo=entrada');
    expect(rn.screen.queryByText('Qual remédio chegou?')).toBeNull();
  });

  it('Chegou remédio: a busca ignora acento e maiúscula', async () => {
    itens = [remedio('Losartana'), remedio('Ácido fólico', { id: 'rem/2' })];
    await montar();
    await rn.fireEvent.press(rn.screen.getByTestId('remedios-acao'));
    await rn.fireEvent.changeText(rn.screen.getByTestId('entrada-busca'), ' ACIDO ');
    expect(rn.screen.getAllByTestId('entrada-item')).toHaveLength(1);
    await rn.fireEvent.press(rn.screen.getByTestId('entrada-item'));
    expect(mockRoteador.push).toHaveBeenCalledWith('/remedios/rem%2F2/estoque?modo=entrada');
  });

  it('Chegou remédio: nome que não existe oferece o cadastro', async () => {
    itens = [remedio('Losartana')];
    await montar();
    await rn.fireEvent.press(rn.screen.getByTestId('remedios-acao'));
    await rn.fireEvent.changeText(rn.screen.getByTestId('entrada-busca'), 'xarope');
    expect(rn.screen.getByText('Nenhum remédio com “xarope”.')).toBeTruthy();
    await rn.fireEvent.press(rn.screen.getByTestId('entrada-cadastrar'));
    expect(mockRoteador.push).toHaveBeenCalledWith('/remedios/novo');
  });

  it('com remédios: o cadastro continua à mão', async () => {
    itens = [remedio('Losartana')];
    await montar();
    await rn.fireEvent.press(rn.screen.getByTestId('remedios-cadastrar'));
    expect(mockRoteador.push).toHaveBeenCalledWith('/remedios/novo');
    expect(rn.screen.queryByText('Sem prazo em dias')).toBeNull();
  });

  it('sem prazo em dias: fica em grupo próprio, com título', async () => {
    itens = [remedio('Losartana'), remedio('Colírio', { dias_restantes: null })];
    await montar();
    expect(rn.screen.getByText('Sem prazo em dias')).toBeTruthy();
  });

  it('toque na linha: abre a ficha do remédio', async () => {
    itens = [remedio('Losartana', { id: '55555555-5555-4555-8555-555555555555' })];
    await montar();
    await rn.fireEvent.press(rn.screen.getByTestId('remedios-item'));
    expect(mockRoteador.push).toHaveBeenCalledWith('/remedios/55555555-5555-4555-8555-555555555555');
  });

  it('tela aberta: consulta a cada minuto, e para quando sai', async () => {
    jest.useFakeTimers();
    try {
      itens = [remedio('Losartana')];
      const tela = await montar();
      await rn.act(async () => jest.advanceTimersByTimeAsync(60_000));
      expect(mockPedir).toHaveBeenCalledTimes(2);
      await tela.unmount();
      await rn.act(async () => jest.advanceTimersByTimeAsync(120_000));
      expect(mockPedir).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('volta à aba: consulta de novo, e a primeira vez consulta uma vez só', async () => {
    itens = [remedio('Losartana', { dias_restantes: 6 })];
    await montar();
    expect(mockPedir).toHaveBeenCalledTimes(1);
    itens = [remedio('Losartana', { dias_restantes: 5 })];
    await rn.act(async () => {
      mockFoco?.sair();
      mockFoco?.entrar();
    });
    expect(await rn.screen.findByText('5')).toBeTruthy();
    expect(mockPedir).toHaveBeenCalledTimes(2);
  });

  it.each([
    [1, '1 compra em curso'],
    [3, '3 compras em curso'],
  ])('%i em reposição: a linha conta e leva à Reposição', async (quantas, dito) => {
    itens = [remedio('Losartana')];
    mockReposicoes.mockResolvedValue({ itens: Array.from({ length: quantas }, (_, i) => ({ id: `rep-${i}` })) });
    await montar();
    expect(await rn.screen.findByText(dito)).toBeTruthy();
    await rn.fireEvent.press(rn.screen.getByTestId('remedios-reposicoes'));
    expect(mockRoteador.push).toHaveBeenCalledWith('/reposicoes');
  });

  it.each([
    ['nenhuma', async () => ({ itens: [] })],
    ['falha', async () => Promise.reject(new Error('fora'))],
    ['carga', () => new Promise(() => undefined)],
  ])('reposições com %s: a lista aparece, sem a linha e sem zero', async (_nome, resposta) => {
    itens = [remedio('Losartana')];
    mockReposicoes.mockImplementation(resposta);
    await montar();
    expect(mockReposicoes).toHaveBeenCalledWith('GET', '/api/pacientes/pac-1/reposicoes');
    expect(linhas()).toHaveLength(1);
    expect(rn.screen.queryByTestId('remedios-reposicoes')).toBeNull();
    expect(rn.screen.queryByText('Não atualizamos agora')).toBeNull();
  });

  describe('Parados', () => {
    // Relógio fixo: 30/12 às 12h em São Paulo. Sem ele, "hoje" mudaria a frase.
    async function noRelogio(fazer: () => Promise<void>) {
      jest.useFakeTimers({ now: new Date('2026-12-30T15:00:00Z') });
      try {
        await fazer();
      } finally {
        jest.useRealTimers();
      }
    }

    const abrirParados = () => rn.fireEvent.press(rn.screen.getByRole('button', { name: /^Parados\./ }));

    it('fechado por padrão, e as linhas dos parados ficam fora da tela', async () => {
      itens = [remedio('Losartana')];
      parados = [parada('Dipirona', '2026-12-30T13:05:00Z')];
      await montar();
      expect(rn.screen.getByTestId('remedios-parados')).toBeTruthy();
      expect(rn.screen.queryByText('Dipirona')).toBeNull();
      expect(linhas()).toHaveLength(1);
    });

    it('aberto, mostra quando e por quem; hoje e ontem', async () => {
      await noRelogio(async () => {
        itens = [remedio('Losartana')];
        parados = [parada('Dipirona', '2026-12-30T13:05:00Z', 'Ana'), parada('Losartana antiga', '2026-12-29T13:05:00Z', 'Bruno')];
        await montar();
        await abrirParados();
        expect(rn.screen.getByText('Parou de ser usado às 10h05, por Ana')).toBeTruthy();
        expect(rn.screen.getByText('Parou de ser usado ontem, às 10h05, por Bruno')).toBeTruthy();
        expect(rn.screen.getByRole('button', { name: 'Dipirona. Parou de ser usado às 10h05, por Ana' })).toBeTruthy();
        expect(rn.screen.getByText('Dipirona').props.numberOfLines).toBeUndefined();
      });
    });

    it('toque na linha do parado: abre a ficha do remédio', async () => {
      itens = [remedio('Losartana')];
      parados = [parada('Dipirona', '2026-12-30T13:05:00Z')];
      await montar();
      await abrirParados();
      await rn.fireEvent.press(rn.screen.getByRole('button', { name: /^Dipirona\./ }));
      expect(mockRoteador.push).toHaveBeenCalledWith('/remedios/rem-Dipirona');
    });

    it.each([
      [1, '1 remédio'],
      [3, '3 remédios'],
    ])('%i parado: o apoio diz "%s"', async (quantos, dito) => {
      itens = [remedio('Losartana')];
      parados = Array.from({ length: quantos }, (_, i) => parada(`Parado ${i}`, '2026-12-30T13:05:00Z'));
      await montar();
      expect(rn.screen.getByText(dito)).toBeTruthy();
    });

    it('sem o campo parados: o grupo não aparece', async () => {
      itens = [remedio('Losartana')];
      await montar();
      expect(rn.screen.queryByTestId('remedios-parados')).toBeNull();
    });

    it('nenhum em uso, com um parado: o vazio fala de uso e o grupo aparece', async () => {
      parados = [parada('Dipirona', '2026-12-30T13:05:00Z')];
      await montar();
      expect(rn.screen.getByText('Nenhum remédio em uso')).toBeTruthy();
      expect(rn.screen.getByText('Os que pararam estão em Parados, logo abaixo.')).toBeTruthy();
      expect(rn.screen.queryByText('Nenhum remédio cadastrado')).toBeNull();
      expect(rn.screen.getByTestId('remedios-vazio')).toBeTruthy();
      expect(rn.screen.getByTestId('remedios-acao')).toHaveTextContent('Cadastrar remédio');
      expect(rn.screen.getByTestId('remedios-parados')).toBeTruthy();
    });

    it('parado fora da folha Chegou remédio', async () => {
      itens = [remedio('Losartana')];
      parados = [parada('Dipirona', '2026-12-30T13:05:00Z')];
      await montar();
      await abrirParados();
      await rn.fireEvent.press(rn.screen.getByTestId('remedios-acao'));
      await rn.fireEvent.changeText(rn.screen.getByTestId('entrada-busca'), 'Dipirona');
      expect(rn.screen.getByText('Nenhum remédio com “Dipirona”.')).toBeTruthy();
      expect(rn.screen.queryAllByTestId('entrada-item')).toHaveLength(0);
    });
  });
});
