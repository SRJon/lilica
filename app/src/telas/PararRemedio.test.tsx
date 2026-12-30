import * as rn from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FalhaDaApi, SemRede } from '../api/cliente';
import { ProvedorDeRecado } from '../componentes/Recado';
import { FichaDoRemedio } from './FichaDoRemedio';
import { PararRemedio } from './PararRemedio';

const mockRoteador = { dismissTo: jest.fn(), push: jest.fn() };
const mockPedir = jest.fn();
const mockEnviar = jest.fn();
let mockPendentes: object[] = [];
let mockSair: (() => void) | undefined;

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return { useRouter: () => mockRoteador, usePathname: () => '/remedios/rem/parar', useFocusEffect: (efeito: () => undefined | (() => void)) => useEffect(() => void (mockSair = efeito() ?? mockSair), [efeito]) };
});
jest.mock('../api/cliente', () => ({
  ...jest.requireActual('../api/cliente'),
  pedir: (...args: unknown[]) => mockPedir(...args),
  usarPaciente: () => ({ id: 'pac', papel: 'cuidadora', fuso: 'America/Sao_Paulo' }),
}));
jest.mock('../api/fila', () => ({
  ...jest.requireActual('../api/fila'),
  usarFila: () => ({ pendentes: mockPendentes }),
  enviar: (...args: unknown[]) => mockEnviar(...args),
}));
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({ __esModule: true, default: () => 'light' }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(async () => null), setItem: jest.fn(async () => undefined) },
}));

const ANA = { id: 'ana', nome: 'Ana' };
const prescricao = {
  id: 'pre', remedio_id: 'rem', serie_id: 's1', tipo: 'fixa', quantidade: '1', horarios: ['08:00', '20:00'], horarios_primeiro_dia: null,
  dias_semana: [0, 1, 2, 3, 4, 5, 6], inicio: '2026-12-01', fim: null, encerrada_em: null, substituida_por: null,
  intervalo_minimo_min: null, maximo_dia: null, orientacao: '', referencia_dia: null, tem_anterior: false, autor: ANA,
};
const ficha = {
  id: 'rem', nome: 'Losartana 50 mg', unidade: 'comprimido', via: 'oral', rendimento: '30', validade_aberto_dias: null, exige_receita: true,
  prazo_aviso_dias: 20, saldo_minimo_doses: null, saldo: '12', dias_restantes: 6, doses_restantes: null, baixo: false, doses_a_conferir: [],
  saldo_se_a_mais: '12', prescricoes: [prescricao], embalagem_aberta: null, ultimo_local: null,
} as unknown as Parameters<typeof PararRemedio>[0]['ficha'];
const parada = { id: 'pa', autor: ANA, parado_em: '2026-12-22T15:00:00Z', motivo: 'x', desfazer_ate: '2026-12-23T15:00:00Z', prescricoes: [] };
const dose = {
  prescricao_id: 'pre', remedio_id: 'rem', remedio_nome: 'Losartana 50 mg', prevista_para: '2026-12-22T11:00:00Z', situacao: 'atrasada', tipo: 'fixa',
  quantidade: '1', unidade: 'comprimido', via: 'oral', orientacao: '', exige_glicemia: false, registros: [],
};

let parar: jest.Mock;
let doses: object[];
let compras: object[];
let cliente: QueryClient;

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-22T15:00:00Z') });
  cliente = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  doses = [];
  compras = [];
  mockPendentes = [];
  mockEnviar.mockReset();
  mockRoteador.dismissTo.mockReset();
  mockRoteador.push.mockReset();
  parar = jest.fn(async () => ({ ...ficha, prescricoes: [], parada }));
  mockPedir.mockReset().mockImplementation(async (metodo: string, rota: string, corpo: object) => {
    if (metodo === 'POST') return parar(rota, corpo);
    if (rota.endsWith('/reposicoes')) return { itens: compras };
    if (rota.includes('/doses')) return { dia: '2026-12-22', doses: rota.includes('2026-12-22') ? doses : [], se_necessario: [] };
    if (rota.endsWith('/alteracoes')) return { itens: [] };
    return rota.includes('/remedios/') ? ficha : { alergias: '' };
  });
});
afterEach(async () => {
  await rn.cleanup();
  cliente.clear();
  jest.useRealTimers();
});

const passar = (ms = 500) => rn.act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
async function abrir(tela = <PararRemedio ficha={ficha} />) {
  await rn.render(
    <QueryClientProvider client={cliente}>
      <ProvedorDeRecado>{tela}</ProvedorDeRecado>
    </QueryClientProvider>,
  );
  await passar();
}
const escolher = async (nome: string) => {
  await rn.fireEvent.press(rn.screen.getByRole('radio', { name: nome }));
  await passar();
};
const confirmar = async () => {
  await rn.fireEvent.press(rn.screen.getByTestId('remedio-parar-acao'));
  await passar();
};
const ROTA = '/api/pacientes/pac/remedios/rem/paradas';

it('o botão leva o nome do remédio, e a dose que deixa de ser cobrada aparece antes do motivo', async () => {
  await abrir();
  expect(rn.screen.getByRole('button', { name: 'Parar Losartana 50 mg' })).toBeTruthy();
  expect(rn.within(rn.screen.getByTestId('remedio-parar-doses')).getByText('1 comprimido, 8h e 20h')).toBeTruthy();
});

it('sem motivo, não envia', async () => {
  await abrir();
  await confirmar();
  expect(rn.screen.getByText('Escolha o motivo.')).toBeTruthy();
  await escolher('Outro motivo');
  await rn.fireEvent.changeText(rn.screen.getByTestId('remedio-parar-motivo'), '   ');
  await confirmar();
  expect(rn.screen.getByText('Escreva o motivo.')).toBeTruthy();
  expect(parar).not.toHaveBeenCalled();
});

it.each(['O médico mandou parar', 'O tratamento acabou', 'Foi cadastrado errado'])('%s: vai como motivo, e a tela volta à ficha', async (motivo) => {
  await abrir();
  await escolher(motivo);
  await confirmar();
  expect(parar.mock.calls).toEqual([[ROTA, { id: expect.any(String), motivo }]]);
  expect(mockRoteador.dismissTo).toHaveBeenCalledWith('/remedios/rem');
  expect(rn.screen.getByText('Losartana 50 mg parou de ser usado')).toBeTruthy();
});

it('outro motivo vai como a pessoa escreveu, sem as pontas', async () => {
  await abrir();
  await escolher('Outro motivo');
  await rn.fireEvent.changeText(rn.screen.getByTestId('remedio-parar-motivo'), ' Deu tontura ');
  await confirmar();
  expect(parar.mock.calls[0][1].motivo).toBe('Deu tontura');
});

it('sem internet: avisa, não usa a fila, e a nova tentativa leva o mesmo id', async () => {
  parar.mockRejectedValueOnce(new SemRede());
  await abrir();
  await escolher('O tratamento acabou');
  await confirmar();
  expect(rn.screen.getByText('Sem resposta do servidor')).toBeTruthy();
  expect(mockEnviar).not.toHaveBeenCalled();
  expect(mockRoteador.dismissTo).not.toHaveBeenCalled();
  await confirmar();
  expect(parar.mock.calls[1][1].id).toBe(parar.mock.calls[0][1].id);
});

it('servidor sem a rota: diz que o remédio continua em uso', async () => {
  parar.mockRejectedValueOnce(new FalhaDaApi(404, 'nao_encontrado'));
  await abrir();
  await escolher('O tratamento acabou');
  await confirmar();
  expect(rn.screen.getByText('Não foi possível parar agora')).toBeTruthy();
  expect(rn.screen.getByText('O remédio continua em uso.')).toBeTruthy();
});

it('dose vencida pede o registro antes, e só a deste remédio e sem registro', async () => {
  doses = [
    dose,
    { ...dose, remedio_id: 'outro', prevista_para: '2026-12-22T10:00:00Z' },
    { ...dose, situacao: 'dada', prevista_para: '2026-12-22T09:00:00Z' },
    { ...dose, situacao: 'pendente', prevista_para: '2026-12-22T23:00:00Z' },
  ];
  await abrir();
  expect(rn.screen.getAllByText('Registrar antes')).toHaveLength(1);
  await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Registrar antes: Dose das 8h de hoje' }));
  await passar();
  expect(rn.screen.getByTestId('dose-acao')).toBeTruthy();
});

it('compra em curso deste remédio avisa; a dispensada, não', async () => {
  compras = [{ id: 'c', remedio_id: 'rem', remedio_nome: 'x', situacao: 'aberta', responsavel: ANA }];
  await abrir();
  expect(rn.screen.getByText('Há uma compra em curso')).toBeTruthy();
  expect(rn.screen.getByText(/está cuidando dela\. Ao parar, a compra sai de Reposição\.$/)).toBeTruthy();
  await rn.cleanup();
  cliente.clear();
  compras = [{ id: 'c', remedio_id: 'rem', remedio_nome: 'x', situacao: 'dispensada', responsavel: null }];
  await abrir();
  expect(rn.screen.queryByTestId('remedio-parar-compra')).toBeNull();
});

it('remédio já parado: não oferece parar', async () => {
  await abrir(<PararRemedio ficha={{ ...ficha, parada }} />);
  expect(rn.screen.getByText('Este remédio já está parado')).toBeTruthy();
  expect(rn.screen.queryByTestId('remedio-parar-acao')).toBeNull();
});

it('a ficha em uso leva à tela, depois dos dados do remédio', async () => {
  await abrir(<FichaDoRemedio id="rem" />);
  await rn.fireEvent.press(rn.screen.getByTestId('remedio-ficha-parar'));
  expect(mockRoteador.push).toHaveBeenCalledWith('/remedios/rem/parar');
  const arvore = JSON.stringify(rn.screen.toJSON());
  expect(arvore.indexOf('remedio-ficha-cadastro')).toBeLessThan(arvore.indexOf('remedio-ficha-parar'));
});

it('a repetição encontra a parada já desfeita: não diz que parou', async () => {
  parar.mockResolvedValueOnce(ficha);
  await abrir();
  await escolher('O tratamento acabou');
  await confirmar();
  expect(rn.screen.queryByText('Losartana 50 mg parou de ser usado')).toBeNull();
  expect(rn.screen.getByText('Losartana 50 mg continua em uso. Outra pessoa já desfez a parada')).toBeTruthy();
});

it('quem saiu durante o envio não é puxado de volta, e sabe da falha', async () => {
  await abrir();
  await escolher('O tratamento acabou');
  await rn.act(async () => mockSair?.());
  parar.mockRejectedValueOnce(new SemRede());
  await confirmar();
  expect(rn.screen.getByText('Sem resposta do servidor: Losartana 50 mg. Confira a ficha')).toBeTruthy();
  await confirmar();
  expect(mockRoteador.dismissTo).not.toHaveBeenCalled();
});

it('sem ler as doses, não deixa parecer que está tudo registrado', async () => {
  const antes = mockPedir.getMockImplementation();
  mockPedir.mockImplementation(async (metodo: string, rota: string, corpo: object) => {
    if (rota.includes('/doses')) throw new SemRede();
    return antes?.(metodo, rota, corpo);
  });
  await abrir();
  expect(rn.screen.getByText('Não deu para ver se há dose sem registro. Confira em Hoje antes de parar.')).toBeTruthy();
});
