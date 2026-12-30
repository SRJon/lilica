import * as rn from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FalhaDaApi, SemRede } from '../api/cliente';
import { ProvedorDeRecado } from '../componentes/Recado';
import { FichaDoRemedio } from './FichaDoRemedio';

const mockRoteador = { dismissTo: jest.fn(), push: jest.fn() };
const mockPedir = jest.fn();
let mockPendentes: object[] = [];

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return { useRouter: () => mockRoteador, usePathname: () => '/remedios/rem', useFocusEffect: (efeito: () => undefined) => useEffect(efeito, [efeito]) };
});
jest.mock('../api/cliente', () => ({
  ...jest.requireActual('../api/cliente'),
  pedir: (...args: unknown[]) => mockPedir(...args),
  usarPaciente: () => ({ id: 'pac', papel: 'cuidadora', fuso: 'America/Sao_Paulo' }),
}));
jest.mock('../api/fila', () => ({ ...jest.requireActual('../api/fila'), usarFila: () => ({ pendentes: mockPendentes }) }));
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({ __esModule: true, default: () => 'light' }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(async () => null), setItem: jest.fn(async () => undefined) },
}));

const ANA = { id: 'ana', nome: 'Ana' };
const prescricao = {
  id: 'pre', remedio_id: 'rem', serie_id: 's1', tipo: 'fixa', quantidade: '1', horarios: ['08:00', '20:00'], horarios_primeiro_dia: null,
  dias_semana: [0, 1, 2, 3, 4, 5, 6], inicio: '2026-12-01', fim: null, encerrada_em: '2026-12-22T13:05:00Z', substituida_por: null,
  intervalo_minimo_min: null, maximo_dia: null, orientacao: '', referencia_dia: null, tem_anterior: false, autor: ANA,
};
const parada = { id: 'pa', autor: ANA, parado_em: '2026-12-22T13:05:00Z', motivo: 'O tratamento acabou', desfazer_ate: '2026-12-23T13:05:00Z', prescricoes: [prescricao] };
const dose = {
  prescricao_id: 'pre', remedio_id: 'rem', remedio_nome: 'Losartana 50 mg', prevista_para: '2026-12-22T11:00:00Z', situacao: 'atrasada', tipo: 'fixa',
  quantidade: '1', unidade: 'comprimido', via: 'oral', orientacao: '', exige_glicemia: false, registros: [],
};
const emUso = {
  id: 'rem', nome: 'Losartana 50 mg', unidade: 'comprimido', via: 'oral', rendimento: '30', validade_aberto_dias: null, exige_receita: true,
  prazo_aviso_dias: 20, saldo_minimo_doses: null, saldo: '12', dias_restantes: null, doses_restantes: null, baixo: false, doses_a_conferir: [],
  saldo_se_a_mais: '12', prescricoes: [] as object[], embalagem_aberta: null, ultimo_local: null,
};
const parado = { ...emUso, parada, sem_registro: [dose] };

let ficha: object;
let desfazer: jest.Mock;
let cliente: QueryClient;

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-22T15:00:00Z') });
  cliente = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  ficha = parado;
  mockPendentes = [];
  desfazer = jest.fn(async () => (ficha = { ...emUso, prescricoes: [{ ...prescricao, encerrada_em: null }] }));
  mockRoteador.push.mockReset();
  mockPedir.mockReset().mockImplementation(async (metodo: string, rota: string, corpo: object) => {
    if (metodo === 'POST') return desfazer(rota, corpo);
    if (rota.endsWith('/alteracoes')) return { itens: [] };
    return rota.includes('/remedios/') ? ficha : { doses: [], se_necessario: [], alergias: '' };
  });
});
afterEach(async () => {
  await rn.cleanup();
  cliente.clear();
  jest.useRealTimers();
});

const passar = (ms = 500) => rn.act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
async function abrir(dados: object = parado) {
  ficha = dados;
  await rn.render(
    <QueryClientProvider client={cliente}>
      <ProvedorDeRecado>
        <FichaDoRemedio id="rem" />
      </ProvedorDeRecado>
    </QueryClientProvider>,
  );
  await passar();
}
const tocar = async (nome: string) => {
  await rn.fireEvent.press(rn.screen.getByRole('button', { name: nome }));
  await passar();
};
const ROTA = '/api/pacientes/pac/remedios/rem/paradas/pa/desfazer';
const recusa = (codigo: string, status = 409) => new FalhaDaApi(status, codigo);

describe('ficha parada', () => {
  it('diz quem parou, quando, por quê e a dose que volta', async () => {
    await abrir();
    const bloco = rn.within(rn.screen.getByTestId('remedio-parado'));
    expect(bloco.getByText('Parou de ser usado às 10h05, por Ana.')).toBeTruthy();
    expect(bloco.getByText('Motivo: O tratamento acabou')).toBeTruthy();
    expect(bloco.getByText('1 comprimido, 8h e 20h')).toBeTruthy();
    expect(bloco.getByText('Dá para desfazer até 23 de dezembro, às 10h05.')).toBeTruthy();
  });

  it('não oferece mudar nem cadastrar dose; entrada, contagem e correção continuam', async () => {
    await abrir();
    expect(rn.screen.queryByTestId('remedio-ficha-acao')).toBeNull();
    expect(rn.screen.queryByTestId('remedio-ficha-prescricoes')).toBeNull();
    expect(rn.screen.queryByTestId('remedio-ficha-horarios')).toBeNull();
    for (const id of ['remedio-ficha-entrada', 'remedio-ficha-contagem', 'remedio-ficha-corrigir']) expect(rn.screen.getByTestId(id)).toBeTruthy();
  });

  it('desfazer envia um pedido só, e a ficha volta a ser a de uso', async () => {
    await abrir();
    const botao = rn.screen.getByTestId('remedio-parado-desfazer');
    await rn.act(async () => {
      botao.props.onClick?.({ stopPropagation: () => undefined });
      botao.props.onClick?.({ stopPropagation: () => undefined });
    });
    await passar();
    expect(desfazer.mock.calls).toEqual([[ROTA, {}]]);
    expect(rn.screen.queryByTestId('remedio-parado')).toBeNull();
    expect(rn.screen.getByText('Losartana 50 mg voltou a ser usado, com a mesma dose')).toBeTruthy();
  });

  it('dentro do prazo, voltar com dose nova é o segundo caminho', async () => {
    await abrir();
    await tocar('Voltar com outra dose');
    expect(mockRoteador.push).toHaveBeenCalledWith('/remedios/rem/prescricao?modo=voltar');
  });

  it('o prazo acaba com a ficha aberta: some o desfazer, e voltar vira a ação', async () => {
    await abrir({ ...parado, parada: { ...parada, desfazer_ate: '2026-12-22T15:00:30Z' } });
    expect(rn.screen.getByTestId('remedio-parado-desfazer')).toBeTruthy();
    await passar(60_000);
    expect(rn.screen.queryByTestId('remedio-parado-desfazer')).toBeNull();
    expect(rn.screen.getAllByTestId('remedio-parado-voltar')).toHaveLength(1);
    expect(rn.screen.getByRole('button', { name: 'Voltar a usar' })).toBeTruthy();
    expect(rn.screen.getByText('O prazo para desfazer acabou. Para voltar a usar, cadastre a dose da receita.')).toBeTruthy();
  });

  it('nome repetido pede confirmação, e só então envia com ela', async () => {
    desfazer.mockRejectedValueOnce(recusa('nome_repetido'));
    await abrir();
    await tocar('Desfazer');
    expect(rn.screen.getByText('Já existe outro remédio com este nome em uso')).toBeTruthy();
    await tocar('Desfazer mesmo assim');
    expect(desfazer.mock.calls).toEqual([[ROTA, {}], [ROTA, { confirma_nome: true }]]);
  });

  it('prazo encerrado no servidor oferece a dose nova', async () => {
    desfazer.mockRejectedValueOnce(recusa('prazo_encerrado'));
    await abrir();
    await tocar('Desfazer');
    expect(rn.screen.getByText('O prazo para desfazer acabou')).toBeTruthy();
    await rn.fireEvent.press(rn.screen.getByTestId('remedio-parado-seguir'));
    expect(mockRoteador.push).toHaveBeenCalledWith('/remedios/rem/prescricao?modo=voltar');
  });

  it.each([
    ['sem internet', new SemRede(), 'Não deu para saber se desfez', 'Tentar de novo'],
    ['erro do servidor', recusa('interno', 500), 'Não deu para saber se desfez', 'Tentar de novo'],
    ['recusa sem nome', recusa('outra', 400), 'Não desfez', 'Tentar de novo'],
  ])('%s: diz o que houve', async (_, erro, titulo, botao) => {
    desfazer.mockRejectedValueOnce(erro);
    await abrir();
    await tocar('Desfazer');
    expect(rn.screen.getByText(titulo)).toBeTruthy();
    expect(rn.screen.getByRole('button', { name: botao })).toBeTruthy();
  });
});

describe('ficha parada: o que muda no meio', () => {
  it('já voltou com dose nova: a ficha vira a de uso, e o recado explica', async () => {
    desfazer.mockImplementationOnce(async () => {
      ficha = emUso;
      throw recusa('remedio_em_uso');
    });
    await abrir();
    await tocar('Desfazer');
    expect(rn.screen.queryByTestId('remedio-parado')).toBeNull();
    expect(rn.screen.getByText('Losartana 50 mg já voltou a ser usado, com outra dose. Confira a ficha')).toBeTruthy();
  });

  it('sem resposta, mas gravou: a releitura mostra o remédio em uso, e o recado diz', async () => {
    desfazer.mockImplementationOnce(async () => {
      ficha = emUso;
      throw new SemRede();
    });
    await abrir();
    await tocar('Desfazer');
    expect(rn.screen.getByText('Losartana 50 mg voltou a ser usado')).toBeTruthy();
  });

  it('a resposta ainda traz uma parada: não diz que voltou', async () => {
    desfazer.mockImplementationOnce(async () => parado);
    await abrir();
    await tocar('Desfazer');
    expect(rn.screen.queryByText(/voltou a ser usado/)).toBeNull();
    expect(rn.screen.getByText('Losartana 50 mg continua parado. Confira a ficha')).toBeTruthy();
  });
});

describe('doses sem registro', () => {
  it('parada antiga: cada dose diz o próprio dia', async () => {
    jest.setSystemTime(new Date('2026-12-25T15:00:00Z'));
    await abrir({ ...parado, sem_registro: [{ ...dose, prevista_para: '2026-12-21T11:00:00Z' }, dose] });
    expect(rn.screen.getByText('Dose das 8h de 21 de dezembro')).toBeTruthy();
    expect(rn.screen.getByText('Dose das 8h de 22 de dezembro')).toBeTruthy();
  });

  it('na ficha parada, a vencida abre a folha de dose', async () => {
    await abrir();
    const bloco = rn.within(rn.screen.getByTestId('remedio-ficha-sem-registro'));
    expect(bloco.getByText('Ficou sem registro antes da parada')).toBeTruthy();
    expect(bloco.getByText('Dose das 8h de hoje')).toBeTruthy();
    await tocar('Registrar: Dose das 8h de hoje');
    expect(rn.screen.getByTestId('dose-acao')).toBeTruthy();
  });

  it('a registrada neste aparelho não pede outro registro', async () => {
    mockPendentes = [{ rota: '/api/pacientes/pac/doses', situacao: 'pendente', corpo: { prescricao_id: 'pre', prevista_para: dose.prevista_para } }];
    await abrir();
    expect(rn.screen.getByText('Registrada neste aparelho, falta enviar')).toBeTruthy();
    expect(rn.screen.queryByRole('button', { name: 'Registrar: Dose das 8h de hoje' })).toBeNull();
  });

  it('na ficha em uso, depois do desfazer, explica a que caiu na parada', async () => {
    await abrir({ ...emUso, sem_registro: [{ ...dose, prevista_para: '2026-12-22T00:00:00Z', situacao: 'conferir_antes', conferir_por: 'parada' }] });
    const bloco = rn.within(rn.screen.getByTestId('remedio-ficha-sem-registro'));
    expect(bloco.getByText('Falta registrar')).toBeTruthy();
    expect(bloco.getByText('Dose das 21h de ontem')).toBeTruthy();
    expect(bloco.getByText('O remédio estava parado neste horário.')).toBeTruthy();
  });

  it('sem dose e sem parada, nada muda', async () => {
    await abrir(emUso);
    expect(rn.screen.queryByTestId('remedio-ficha-sem-registro')).toBeNull();
    expect(rn.screen.queryByTestId('remedio-parado')).toBeNull();
    expect(rn.screen.getByTestId('remedio-ficha-acao')).toBeTruthy();
  });
});
