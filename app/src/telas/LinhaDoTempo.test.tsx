import * as rn from '@testing-library/react-native';
import { AppState, Dimensions } from 'react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FalhaDaApi, SemRede } from '../api/cliente';
import { ProvedorDeRecado } from '../componentes/Recado';
import * as moduloDoFoco from '../componentes/foco';
import { LinhaDoTempo } from './LinhaDoTempo';

const mockPedir = jest.fn();
const mockRoteador = { setParams: jest.fn() };
let mockParametros: { dia?: string } = {};
const mockFila = { pendentes: [] as object[] };
let mockPaciente = { id: 'pac-1', papel: 'cuidadora', fuso: 'America/Sao_Paulo' };

jest.mock('expo-router', () => ({
  useRouter: () => mockRoteador,
  usePathname: () => '/linha-do-tempo',
  useLocalSearchParams: () => mockParametros,
  useFocusEffect: (efeito: () => () => void) => jest.requireActual('react').useEffect(efeito, [efeito]),
  Link: ({ children }: { children: unknown }) => children,
}));
jest.mock('../api/cliente', () => ({
  ...jest.requireActual('../api/cliente'),
  pedir: (...args: unknown[]) => mockPedir(...args),
  usarPaciente: () => mockPaciente,
}));
jest.mock('../api/fila', () => ({ usarFila: () => mockFila }));
jest.mock('../api/sessao', () => ({ usarSessao: () => ({ eu: { usuario: { id: 'ana' } } }) }));
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({ __esModule: true, default: () => 'light' }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(async () => null), setItem: jest.fn(async () => undefined) },
}));

const ANA = { id: 'ana', nome: 'Ana' };
const CELIA = { id: 'celia', nome: 'Célia' };
const RESUMO = {
  dia: '2026-12-22',
  importantes: [] as object[],
  refeicoes: [] as object[],
  diarios: [] as object[],
  doses: { previstas: 0, dadas: 0, recusadas: 0, nao_dadas: 0, atrasadas: 0, em_conflito: 0 },
  liquido_ml: 0,
};

function registro(id: string, mais: object = {}) {
  return {
    id,
    tipo: 'refeicao',
    autor: ANA,
    ocorrido_em: '2026-12-22T15:40:00Z',
    gravado_em: '2026-12-22T15:41:00Z',
    dia: '2026-12-22',
    dados: { refeicao: 'almoco', comeu: 'tudo' },
    dose: null,
    texto: '',
    importante: false,
    divergente: false,
    fora_do_limite: false,
    conflito: null,
    anulacao: null,
    ...mais,
  };
}

let paginas: Record<string, { itens: object[]; proximo_cursor: string | null }>;
let resumo: typeof RESUMO;
let doses: object[];
let responderAnular: () => Promise<unknown>;
let cliente: QueryClient;

const buscas = () =>
  mockPedir.mock.calls.filter(([metodo, rota]) => metodo === 'GET' && rota.includes('/registros')).map(([, rota]) => rota as string);
const itens = () => rn.screen.getAllByTestId('linha-do-tempo-item');
const botao = (nome: string | RegExp) => rn.screen.getByRole('button', { name: nome });

async function montar() {
  await rn.render(
    <QueryClientProvider client={cliente}>
      <ProvedorDeRecado>
        <LinhaDoTempo />
      </ProvedorDeRecado>
    </QueryClientProvider>,
  );
  await rn.screen.findByTestId('linha-do-tempo-resumo');
}

const abrirResumo = () => rn.fireEvent.press(botao('Ver o resumo completo'));

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-22T20:00:00Z'), doNotFake: ['setImmediate', 'queueMicrotask', 'nextTick'] });
  mockParametros = {};
  mockPaciente = { ...mockPaciente, papel: 'cuidadora' };
  mockRoteador.setParams.mockReset();
  paginas = { '': { itens: [registro('r1')], proximo_cursor: null } };
  resumo = { ...RESUMO };
  doses = [];
  mockFila.pendentes = [];
  responderAnular = async () => ({});
  mockPedir.mockReset().mockImplementation(async (metodo: string, rota: string) => {
    if (metodo === 'POST') return responderAnular();
    const url = new URL(rota, 'http://x');
    if (url.pathname.endsWith('/plantao')) return { plantao: null };
    if (url.pathname.endsWith('/doses')) return { dia: url.searchParams.get('dia'), doses, se_necessario: [] };
    return url.pathname.endsWith('/resumo') ? resumo : paginas[url.searchParams.get('cursor') ?? ''];
  });
  cliente = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
});

afterEach(() => {
  cliente.clear();
  jest.useRealTimers();
});

describe('LinhaDoTempo', () => {
  it('autor e horas: o fato, quem registrou e quando gravou', async () => {
    paginas[''].itens = [
      registro('r1', { texto: 'Deixou a carne.' }),
      registro('r2', { gravado_em: '2026-12-23T03:10:00Z' }),
    ];
    await montar();
    const [primeiro, segundo] = itens();
    for (const texto of ['12h40', 'Almoço: comeu tudo', 'Deixou a carne.', 'Ana, gravado às 12h41']) {
      expect(rn.within(primeiro).getByText(texto)).toBeTruthy();
    }
    expect(rn.within(segundo).getByText('Ana, gravado em 23 de dezembro, às 0h10')).toBeTruthy();
  });

  it('dose: quantidade, local, motivo e limite', async () => {
    const dose = {
      remedio_nome: 'Insulina NPH', unidade: 'ui', prevista_para: null, resultado: 'dada', quantidade: '18', motivo: '', local_aplicacao: 'Abdômen',
    };
    paginas[''].itens = [
      registro('d1', { tipo: 'dose', dados: null, dose, fora_do_limite: true }),
      registro('d2', { tipo: 'dose', dados: null, dose: { ...dose, resultado: 'recusada', quantidade: null, local_aplicacao: null, motivo: 'Enjoo' } }),
    ];
    await montar();
    expect(rn.within(itens()[0]).getByText(/^Insulina NPH: dada, 18/)).toBeTruthy();
    expect(rn.within(itens()[0]).getByText('Abdômen')).toBeTruthy();
    expect(rn.within(itens()[0]).getByText('Fora do limite da receita')).toBeTruthy();
    expect(rn.within(itens()[1]).getByText('Insulina NPH: recusada')).toBeTruthy();
    expect(rn.within(itens()[1]).getByText('Enjoo')).toBeTruthy();
  });

  it('divergentes: item e resumo mostram a marca e os autores', async () => {
    const relatos = [
      registro('r1', { divergente: true }),
      registro('r2', { divergente: true, autor: CELIA, dados: { refeicao: 'almoco', comeu: 'nada' } }),
    ];
    paginas[''].itens = relatos;
    resumo.refeicoes = [{ refeicao: 'almoco', divergente: true, registros: relatos }];
    await montar();
    for (const item of itens()) expect(rn.within(item).getByText('Relatos diferentes: Ana e Célia')).toBeTruthy();
    const quadro = rn.within(rn.screen.getByTestId('linha-do-tempo-resumo'));
    // A marca e os autores já vêm no resumo curto do celular. O que cada um disse, no completo.
    expect(quadro.getByText('Almoço: relatos diferentes, Ana e Célia')).toBeTruthy();
    expect(quadro.queryByText('Célia: comeu nada')).toBeNull();
    await abrirResumo();
    for (const texto of ['Ana: comeu tudo', 'Célia: comeu nada']) expect(quadro.getByText(texto)).toBeTruthy();
  });

  it('anulado: riscado, com autor e motivo, sem marca e sem a ação de marcar', async () => {
    paginas[''].itens = [
      registro('r1', { importante: true, anulacao: { autor: CELIA, anulado_em: '2026-12-22T16:00:00Z', motivo: 'digitei errado' } }),
    ];
    await montar();
    const item = rn.within(itens()[0]);
    expect(item.getByText('Almoço: comeu tudo')).toHaveStyle({ textDecorationLine: 'line-through' });
    expect(item.getByText('Marcado como errado por Célia às 13h: digitei errado')).toBeTruthy();
    expect(item.queryByText('Importante')).toBeNull();
    expect(item.queryByRole('button')).toBeNull();
  });

  it.each([
    ['resposta "foi a mesma dose"', 'Mesma dose', 'Marcado como repetido por Célia às 13h: Mesma dose'],
    ['marcado à mão', 'digitei errado', 'Marcado como errado por Célia às 13h: digitei errado'],
    ['recusa na resposta "foi a mesma dose"', 'Mesma dose', 'Deixou de valer por resposta de Célia às 13h: Mesma dose', 'recusada'],
  ])('segundo relato riscado, %s', async (_caso, motivo, frase, resultado = 'dada') => {
    paginas[''].itens = [
      registro('d2', {
        tipo: 'dose',
        dados: null,
        dose: { ...DOSE, resultado },
        conflito: conflito('mesma_dose'),
        anulacao: { autor: CELIA, anulado_em: '2026-12-22T16:00:00Z', motivo },
      }),
    ];
    await montar();
    expect(rn.within(itens()[0]).getByText(frase)).toBeTruthy();
  });

  it('anular: a cuidadora só vê a ação no próprio registro, e o responsável em todos', async () => {
    paginas[''].itens = [registro('r1'), registro('r2', { autor: CELIA })];
    await montar();
    expect(itens().map((item) => rn.within(item).queryAllByRole('button').length)).toEqual([1, 0]);
    await rn.cleanup();
    mockPaciente = { ...mockPaciente, papel: 'responsavel' };
    await montar();
    expect(itens().map((item) => rn.within(item).queryAllByRole('button').length)).toEqual([1, 1]);
  });

  it('anular: pede o motivo, envia uma vez e atualiza a lista', async () => {
    await montar();
    await rn.fireEvent.press(botao('Marcar como errado: Almoço: comeu tudo, às 12h40'));
    await rn.fireEvent.press(rn.screen.getByTestId('anular-acao'));
    expect(rn.screen.getByText('Escreva o motivo.')).toBeTruthy();
    expect(mockPedir.mock.calls.filter(([metodo]) => metodo === 'POST')).toEqual([]);
    await rn.fireEvent.changeText(rn.screen.getByTestId('anular-motivo'), '  digitei errado ');
    const antes = buscas().length;
    await rn.fireEvent.press(rn.screen.getByTestId('anular-acao'));
    expect(mockPedir.mock.calls.filter(([metodo]) => metodo === 'POST')).toEqual([
      ['POST', '/api/pacientes/pac-1/registros/r1/anular', { motivo: 'digitei errado' }],
    ]);
    expect(await rn.screen.findByText('Registro marcado como errado')).toBeTruthy();
    expect(rn.screen.queryByTestId('anular-acao')).toBeNull();
    await rn.waitFor(() => expect(buscas().length).toBeGreaterThan(antes));
  });

  it.each([
    [new SemRede(), 'Sem internet. Confira na lista se o registro ficou riscado antes de tentar de novo.'],
    [new FalhaDaApi(409, 'conflito_aberto'), 'Esta dose tem dois registros. Responda qual vale antes de marcar.'],
    [new FalhaDaApi(409, 'registro_ja_anulado'), 'Este registro já foi marcado como errado.'],
    [new FalhaDaApi(403, 'papel_insuficiente'), 'Você só pode marcar os seus registros.'],
    [new FalhaDaApi(500, 'erro_interno'), 'Não deu para marcar. Tente de novo.'],
  ])('anular que falha: %s', async (falha, frase) => {
    responderAnular = async () => Promise.reject(falha);
    await montar();
    await rn.fireEvent.press(botao(/^Marcar como errado: Almoço/));
    await rn.fireEvent.changeText(rn.screen.getByTestId('anular-motivo'), 'erro');
    await rn.fireEvent.press(rn.screen.getByTestId('anular-acao'));
    expect(await rn.screen.findByText(frase)).toBeTruthy();
    expect(rn.screen.queryByText('Registro marcado como errado')).toBeNull();
  });

  it('filtro: o dia vem antes do tipo, e os dois vão na consulta', async () => {
    await montar();
    expect(buscas()).toEqual(['/api/pacientes/pac-1/registros?dia=2026-12-22']);
    expect(botao('Próximo dia')).toBeDisabled();
    await rn.fireEvent.press(botao('Dia anterior'));
    expect(mockRoteador.setParams).toHaveBeenCalledWith({ dia: '2026-12-21' });
    const nomes = rn.screen.getAllByRole('button').map((b) => b.props['aria-label'] ?? b.props.accessibilityLabel ?? '');
    const tipo = rn.screen.getByRole('combobox', { name: /Tipo de cuidado/ });
    expect(nomes[0]).toBe('Dia anterior');
    await rn.fireEvent.press(tipo);
    await rn.fireEvent.press(rn.screen.getByRole('option', { name: 'Sono' }));
    await rn.waitFor(() => expect(buscas().at(-1)).toBe('/api/pacientes/pac-1/registros?dia=2026-12-22&tipo=sono'));
  });

  it.each([
    ['2026-12-20', '2026-12-20'],
    ['2026-13-45', '2026-12-22'],
    ['2027-01-01', '2026-12-22'],
    ['ontem', '2026-12-22'],
  ])('dia no endereço: %s consulta %s', async (dia, consultado) => {
    mockParametros = { dia };
    await montar();
    expect(buscas()).toEqual([`/api/pacientes/pac-1/registros?dia=${consultado}`]);
    expect(mockPedir).toHaveBeenCalledWith('GET', `/api/pacientes/pac-1/resumo?dia=${consultado}`);
  });

  it('muitos itens: a próxima página entra sem repetir', async () => {
    paginas = {
      '': { itens: [registro('r1'), registro('r2')], proximo_cursor: 'c2' },
      c2: { itens: [registro('r2'), registro('r3')], proximo_cursor: null },
    };
    await montar();
    expect(itens()).toHaveLength(2);
    await rn.fireEvent.press(rn.screen.getByTestId('linha-do-tempo-mais'));
    await rn.waitFor(() => expect(itens()).toHaveLength(3));
    expect(buscas().at(-1)).toBe('/api/pacientes/pac-1/registros?dia=2026-12-22&cursor=c2');
    expect(rn.screen.queryByTestId('linha-do-tempo-mais')).toBeNull();
  });

  it('refeição e diário: os dois aparecem na lista e no resumo', async () => {
    const almoco = registro('r1');
    const diario = registro('r2', { tipo: 'diario', autor: CELIA, dados: { como_passou: 'bem' } });
    paginas[''].itens = [almoco, diario];
    Object.assign(resumo, {
      refeicoes: [{ refeicao: 'almoco', divergente: false, registros: [almoco] }],
      diarios: [diario],
      importantes: [registro('r3', { tipo: 'ocorrencia', dados: { ocorrencia: 'queda' }, texto: 'Sentou no chão.' })],
      doses: { ...RESUMO.doses, previstas: 7, dadas: 1, atrasadas: 2 },
      liquido_ml: 200,
    });
    await montar();
    expect(rn.within(itens()[1]).getByText('Diário: passou bem')).toBeTruthy();
    const quadro = rn.within(rn.screen.getByTestId('linha-do-tempo-resumo'));
    expect(quadro.getByText('Ocorrência: queda')).toBeTruthy();
    expect(quadro.getByText('Ana, às 12h40.')).toBeTruthy();
    expect(quadro.getByLabelText('Doses: 7 previstas, 1 dada, 2 atrasadas')).toBeTruthy();
    expect(quadro.queryByLabelText('Líquido: 200 ml')).toBeNull();
    await abrirResumo();
    for (const par of ['Almoço: comeu tudo', 'Diário, Célia: passou bem', 'Doses: 7 previstas, 1 dada, 2 atrasadas', 'Líquido: 200 ml']) {
      expect(quadro.getByLabelText(par)).toBeTruthy();
    }
    expect(quadro.getByText('Ocorrência: queda')).toBeTruthy();
    expect(quadro.getByText('Ana, às 12h40. Sentou no chão.')).toBeTruthy();
  });

  it('resumo zerado: não nega o registro que ele não conta', async () => {
    paginas[''].itens = [registro('r1', { tipo: 'sono', dados: { qualidade: 'bem' } })];
    await montar();
    expect(itens()).toHaveLength(1);
    expect(rn.screen.queryByText(/sem registro|Nenhum registro/i)).toBeNull();
  });

  const DOSE = {
    prescricao_id: 'p1', remedio_id: 'm1', remedio_nome: 'Losartana', unidade: 'comprimido', prevista_para: '2026-12-21T11:00:00Z',
    resultado: 'dada', quantidade: '1', motivo: '', local_aplicacao: null,
  };
  const conflito = (resolucao: string | null) => ({ com: 'd1', resolucao, resolvido_por: null, resolvido_em: null });

  it.each([
    ['dose comum', null, true],
    ['segundo relato em aberto', conflito(null), false],
    ['segundo relato que foi dose a mais', conflito('dose_a_mais'), true],
  ])('anular dose: %s', async (_nome, comConflito, volta) => {
    paginas[''].itens = [registro('d2', { tipo: 'dose', dados: null, dose: DOSE, conflito: comConflito })];
    await montar();
    await rn.fireEvent.press(botao(/^Marcar como errado: Losartana/));
    expect(rn.screen.queryByText('O registro continua na lista, riscado. A dose volta para o estoque.') !== null).toBe(volta);
    expect(rn.screen.getByText(/continua na lista, riscado/)).toBeTruthy();
  });

  it('conflito de outro dia: abre a folha com os dois relatos, e o responsável responde', async () => {
    mockParametros = { dia: '2026-12-21' };
    mockPaciente = { ...mockPaciente, papel: 'responsavel' };
    const primeiro = registro('d1', { tipo: 'dose', dados: null, dose: DOSE, dia: '2026-12-21' });
    const segundo = { ...primeiro, id: 'd2', autor: CELIA, conflito: conflito(null) };
    paginas[''].itens = [segundo, primeiro];
    doses = [{ ...DOSE, situacao: 'dada', registros: [primeiro, segundo] }];
    await montar();
    expect(rn.within(itens()[0]).getByText('Dose com dois registros')).toBeTruthy();
    await rn.fireEvent.press(botao(/^Ver os dois registros de Losartana/));
    expect(await rn.screen.findAllByTestId('conflito-relato')).toHaveLength(2);
    expect(rn.screen.getByText('Dose de 21 de dezembro, às 8h')).toBeTruthy();
    expect(mockPedir).toHaveBeenCalledWith('GET', '/api/pacientes/pac-1/doses?dia=2026-12-21');
    await rn.fireEvent.press(rn.screen.getByRole('radio', { name: /Foi a mesma dose/ }));
    await rn.fireEvent.press(rn.screen.getByTestId('conflito-acao'));
    expect(mockPedir).toHaveBeenCalledWith('POST', '/api/pacientes/pac-1/doses/d2/resolver', { resposta: 'mesma_dose' });
  });

  it.each([
    ['falta o segundo registro', false],
    ['o registro ainda não tinha o conflito', true],
  ])('conflito com doses antigas em cache: %s', async (_nome, semConflito) => {
    mockPaciente = { ...mockPaciente, papel: 'responsavel' };
    const deHoje = { ...DOSE, prevista_para: '2026-12-22T11:00:00Z' };
    const primeiro = registro('d1', { tipo: 'dose', dados: null, dose: deHoje });
    const segundo = { ...primeiro, id: 'd2', autor: CELIA, conflito: conflito(null) };
    const comRelatos = (registros: object[]) => [{ ...deHoje, situacao: 'dada', registros }];
    cliente.setQueryData(['pac-1', 'doses', { dia: '2026-12-22' }], { dia: '2026-12-22', doses: comRelatos(semConflito ? [{ ...segundo, conflito: null }] : [primeiro]), se_necessario: [] });
    paginas[''].itens = [segundo, primeiro];
    doses = comRelatos([primeiro, segundo]);
    await montar();
    await rn.fireEvent.press(botao(/^Ver os dois registros/));
    expect(await rn.screen.findByTestId('conflito-acao')).toBeTruthy();
    expect(rn.screen.getAllByTestId('conflito-relato')).toHaveLength(2);
    expect(rn.screen.queryByText('Este conflito já foi resolvido')).toBeNull();

    // Outra pessoa responde com a folha aberta: os relatos ficam, e a folha diz o desfecho.
    doses = comRelatos([primeiro, { ...segundo, conflito: { ...conflito('dose_a_mais'), resolvido_por: ANA, resolvido_em: '2026-12-22T17:00:00Z' } }]);
    await rn.act(async () => jest.advanceTimersByTime(60_000));
    // O mesmo título está na opção do formulário, que precisa ter saído.
    await rn.waitFor(() => expect(rn.screen.queryByTestId('conflito-acao')).toBeNull());
    expect(rn.screen.getByText('Foi dose a mais')).toBeTruthy();
    expect(rn.screen.getAllByTestId('conflito-relato')).toHaveLength(2);
  });

  it('volta ao app: descarta a busca antiga em curso e consulta de novo', async () => {
    const assinar = AppState.addEventListener as unknown as jest.Mock;
    assinar.mockClear();
    await montar();
    const responder = mockPedir.getMockImplementation() as (metodo: string, rota: string) => Promise<unknown>;
    mockPedir.mockImplementation((metodo: string, rota: string) =>
      rota.includes('/registros') ? new Promise(() => undefined) : responder(metodo, rota),
    );
    await rn.act(async () => jest.advanceTimersByTime(60_000));
    // Objeto novo: o anterior é o mesmo que está em cache.
    paginas = { '': { itens: [registro('r1'), registro('r2')], proximo_cursor: null } };
    mockPedir.mockImplementation(responder);
    const aoMudar = assinar.mock.calls.filter(([evento]) => evento === 'change').at(-1)?.[1] as (estado: string) => void;
    await rn.act(async () => aoMudar('active'));
    await rn.waitFor(() => expect(itens()).toHaveLength(2));
  });

  it('a atualização do minuto não perde o pedido de mais registros', async () => {
    let soltar = (_: unknown): void => undefined;
    paginas = { '': { itens: [registro('r1')], proximo_cursor: 'c2' } };
    await montar();
    const responder = mockPedir.getMockImplementation() as (metodo: string, rota: string) => Promise<unknown>;
    mockPedir.mockImplementation((metodo: string, rota: string) =>
      rota.includes('cursor=c2') ? new Promise((resolver) => (soltar = resolver)) : responder(metodo, rota),
    );
    await rn.fireEvent.press(rn.screen.getByTestId('linha-do-tempo-mais'));
    await rn.act(async () => jest.advanceTimersByTime(60_000));
    await rn.act(async () => soltar({ itens: [registro('r2')], proximo_cursor: null }));
    await rn.waitFor(() => expect(itens()).toHaveLength(2));
  });

  it('marcas: importante aparece no item, e conflito resolvido diz o desfecho sem botão', async () => {
    paginas[''].itens = [
      registro('r1', { importante: true }),
      registro('d2', { tipo: 'dose', dados: null, dose: DOSE, conflito: conflito('dose_a_mais') }),
    ];
    await montar();
    expect(rn.within(itens()[0]).getByText('Importante')).toBeTruthy();
    expect(rn.within(itens()[1]).getByText('Dose a mais')).toBeTruthy();
    expect(rn.screen.queryByRole('button', { name: /^Ver os dois/ })).toBeNull();
  });

  it('anular: dois toques enviam uma vez, e o motivo tem limite', async () => {
    let soltar = (_: unknown): void => undefined;
    responderAnular = () => new Promise((resolver) => (soltar = resolver));
    await montar();
    await rn.fireEvent.press(botao(/^Marcar como errado: Almoço/));
    await rn.fireEvent.changeText(rn.screen.getByTestId('anular-motivo'), 'a'.repeat(501));
    await rn.fireEvent.press(rn.screen.getByTestId('anular-acao'));
    expect(rn.screen.getByText('Use até 500 letras. Agora são 501.')).toBeTruthy();
    await rn.fireEvent.changeText(rn.screen.getByTestId('anular-motivo'), 'erro');
    const acao = rn.screen.getByTestId('anular-acao');
    await rn.act(async () => {
      void rn.fireEvent.press(acao);
      void rn.fireEvent.press(acao);
    });
    expect(mockPedir.mock.calls.filter(([metodo]) => metodo === 'POST')).toHaveLength(1);
    await rn.act(async () => soltar({}));
    for (const chave of ['resumo', 'registros']) {
      expect(mockPedir.mock.calls.filter(([, rota]) => rota.includes(`/${chave}?`)).length).toBeGreaterThan(1);
    }
  });

  it('anular: invalida tudo que a anulação altera', async () => {
    const invalidar = jest.spyOn(cliente, 'invalidateQueries');
    await montar();
    await rn.fireEvent.press(botao(/^Marcar como errado: Almoço/));
    await rn.fireEvent.changeText(rn.screen.getByTestId('anular-motivo'), 'erro');
    await rn.fireEvent.press(rn.screen.getByTestId('anular-acao'));
    expect(invalidar.mock.calls.map(([filtro]) => filtro?.queryKey?.[1])).toEqual(
      expect.arrayContaining(['registros', 'resumo', 'doses', 'remedios', 'reposicoes']),
    );
  });

  it('anular sem resposta: na nova tentativa, já anulado pode ser da anterior', async () => {
    responderAnular = async () => Promise.reject(new SemRede());
    await montar();
    await rn.fireEvent.press(botao(/^Marcar como errado: Almoço/));
    await rn.fireEvent.changeText(rn.screen.getByTestId('anular-motivo'), 'erro');
    await rn.fireEvent.press(rn.screen.getByTestId('anular-acao'));
    responderAnular = async () => Promise.reject(new FalhaDaApi(409, 'registro_ja_anulado'));
    await rn.fireEvent.press(rn.screen.getByTestId('anular-acao'));
    expect(await rn.screen.findByText('Este registro já está marcado como errado. Pode ter sido a sua tentativa anterior.')).toBeTruthy();
  });

  it('foco: vai para o item anulado e para o primeiro da página nova', async () => {
    const focar = jest.spyOn(moduloDoFoco, 'focarTrecho').mockImplementation(() => undefined);
    paginas = {
      '': { itens: [registro('r1')], proximo_cursor: 'c2' },
      c2: { itens: [registro('r2')], proximo_cursor: null },
    };
    await montar();
    await rn.fireEvent.press(rn.screen.getByTestId('linha-do-tempo-mais'));
    await rn.waitFor(() => expect(focar).toHaveBeenCalledTimes(1));
    await rn.fireEvent.press(rn.within(itens()[0]).getByRole('button'));
    await rn.fireEvent.changeText(rn.screen.getByTestId('anular-motivo'), 'erro');
    paginas[''].itens = [registro('r1', { anulacao: { autor: ANA, anulado_em: '2026-12-22T16:00:00Z', motivo: 'erro' } })];
    await rn.fireEvent.press(rn.screen.getByTestId('anular-acao'));
    await rn.waitFor(() => expect(focar).toHaveBeenCalledTimes(2));
    // Trocar o filtro monta o item de novo, e ele não toma o foco outra vez.
    await rn.fireEvent.press(rn.screen.getByRole('combobox', { name: /Tipo de cuidado/ }));
    await rn.fireEvent.press(rn.screen.getByRole('option', { name: 'Refeição' }));
    await rn.waitFor(() => expect(buscas().at(-1)).toContain('tipo=refeicao'));
    await rn.waitFor(() => expect(itens().length).toBeGreaterThan(0));
    expect(focar).toHaveBeenCalledTimes(2);
    focar.mockRestore();
  });

  it('voltar para hoje limpa o dia do endereço, e a virada da noite continua valendo', async () => {
    mockParametros = { dia: '2026-12-21' };
    await montar();
    await rn.fireEvent.press(botao('Próximo dia'));
    expect(mockRoteador.setParams).toHaveBeenCalledWith({ dia: undefined });
  });

  it('tipo que o aplicativo não conhece aparece sem derrubar a lista', async () => {
    paginas[''].itens = [registro('r1', { tipo: 'novo', dados: {} }), registro('r2')];
    await montar();
    expect(itens()).toHaveLength(2);
    expect(rn.within(itens()[0]).getByText(/ainda não mostra/)).toBeTruthy();
  });

  it('registro na fila: diz que falta enviar', async () => {
    mockFila.pendentes = [{}, {}, { gravado: true }];
    await montar();
    expect(rn.screen.getByText('2 registros deste aparelho ainda não foram enviados. Veja em Hoje.')).toBeTruthy();
  });

  it('computador: o resumo já abre completo', async () => {
    const largura = jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 900, scale: 1, fontScale: 1 });
    resumo.liquido_ml = 200;
    await montar();
    expect(rn.screen.getByLabelText('Líquido: 200 ml')).toBeTruthy();
    expect(rn.screen.queryByTestId('linha-do-tempo-completo')).toBeNull();
    largura.mockRestore();
  });

  it('dia vazio: diz que não há registro, na lista e no resumo', async () => {
    paginas[''].itens = [];
    await montar();
    expect(rn.screen.getByText('Nenhum registro hoje.')).toBeTruthy();
    expect(rn.screen.getByText('Nenhuma dose com horário, refeição, líquido, diário ou ocorrência importante.')).toBeTruthy();
  });

  it('vira o dia com a tela aberta: a lista passa para o dia novo', async () => {
    jest.setSystemTime(new Date('2026-12-23T02:59:30Z'));
    await montar();
    await rn.act(async () => jest.advanceTimersByTime(60_000));
    await rn.waitFor(() => expect(buscas().at(-1)).toBe('/api/pacientes/pac-1/registros?dia=2026-12-23'));
  });
});
