import * as React from 'react';
import { Share } from 'react-native';
import * as rn from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FalhaDaApi } from '../api/cliente';
import { ProvedorDeRecado } from '../componentes/Recado';
import { Equipe } from './Equipe';

const mockPedir = jest.fn();
const mockAbrir = jest.fn();
const mockEquipe = jest.fn();
const mockPaciente = { id: 'pac-1', papel: 'responsavel', fuso: 'America/Manaus' };
let mockPapelDoPaciente = 'responsavel';
let mockEu = 'ana';

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
  useRouter: () => ({ push: mockAbrir }),
  useFocusEffect: (efeito: () => undefined | (() => void)) =>
    useEffect(() => {
      const sair = efeito();
      return () => sair?.();
    }, [efeito]),
  useLocalSearchParams: () => ({}),
  usePathname: () => '/equipe',
  Link: ({ children }: { children: unknown }) => children,
  };
});
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('../api/cliente', () => ({
  ...jest.requireActual('../api/cliente'),
  pedir: (...args: unknown[]) => mockPedir(...args),
  usarPaciente: () => ({ ...mockPaciente, papel: mockPapelDoPaciente }),
}));
jest.mock('../api/sessao', () => ({ usarSessao: () => ({ estado: 'dentro', eu: { usuario: { id: mockEu } } }) }));
const mockConta = jest.fn(() => null);
const mockAvisos = jest.fn(() => null);
jest.mock('../componentes/AtivarAvisos', () => ({ AtivarAvisos: () => mockAvisos() }));
jest.mock('./Conta', () => ({ Conta: () => mockConta() }));
jest.mock('../api/consultas', () => ({ usarEquipe: (...args: unknown[]) => mockEquipe(...args) }));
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

const AGORA = '2026-12-22T17:30:00Z';
const EXPIRA = '2026-12-24T12:00:00Z'; // 8h em Manaus
const LINK = 'https://lilica.app/convite/abc123';
const REMOVIDA = { usuario_id: 'joana', nome: 'Joana', papel: 'cuidadora', situacao: 'removido' };
const CONVITE = { id: 'c-9', tipo: 'entrada', papel: 'cuidadora', usuario_destino: null, expira_em: EXPIRA };
let cliente: QueryClient;

const membros = [
  { usuario_id: 'ana', nome: 'Ana', papel: 'responsavel', situacao: 'ativo' },
  { usuario_id: 'bia', nome: 'Bia', papel: 'cuidadora', situacao: 'ativo' },
];

const consulta = (dados: object) => ({
  data: dados,
  isPending: false,
  isError: false,
  isFetching: false,
  fetchStatus: 'idle',
  errorUpdateCount: 0,
  refetch: jest.fn(),
});

async function montar(equipe: object = { membros, convites: [] }) {
  mockEquipe.mockReturnValue(consulta(equipe));
  const tela = await rn.render(
    <QueryClientProvider client={cliente}>
      <ProvedorDeRecado>
        <Equipe />
      </ProvedorDeRecado>
    </QueryClientProvider>,
  );
  await rn.screen.findByText('Ana');
  return tela;
}

const pedidoDeLink = () => ({ id: 'c-1', link: LINK, expira_em: EXPIRA });
const tocar = (papel: 'button' | 'radio', nome: string | RegExp) =>
  rn.fireEvent.press(rn.screen.getByRole(papel, { name: nome }));

beforeEach(() => {
  jest.useFakeTimers({ now: new Date(AGORA) });
  cliente = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  mockPapelDoPaciente = 'responsavel';
  mockEu = 'ana';
  mockPedir.mockReset().mockResolvedValue(pedidoDeLink());
  mockEquipe.mockReset();
  jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' } as never);
  jest.mocked(Clipboard.setStringAsync).mockClear();
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('Equipe', () => {
  it('convidar: gera o link pelo papel escolhido e oferece copiar e compartilhar', async () => {
    await montar();
    await tocar('button', 'Convidar pessoa');
    await tocar('radio', /^Cuidadora/);
    await tocar('button', 'Gerar link');

    expect(mockPedir.mock.calls[0]).toEqual(['POST', '/api/pacientes/pac-1/convites', { papel: 'cuidadora' }]);
    expect(await rn.screen.findByText(LINK)).toBeTruthy();
    expect(rn.screen.getByRole('button', { name: 'Copiar link' })).toBeTruthy();
    expect(rn.screen.getByRole('button', { name: 'Compartilhar' })).toBeTruthy();
  });

  it('link uma vez: avisa que aparece só agora e diz até quando vale', async () => {
    await montar();
    await tocar('button', 'Convidar pessoa');
    await tocar('radio', /^Cuidadora/);
    await tocar('button', 'Gerar link');

    expect(
      await rn.screen.findByText('Este link aparece só agora. Ele vale até 24 de dezembro, às 8h e serve uma vez.'),
    ).toBeTruthy();
    await tocar('button', 'Copiar link');
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith(LINK);
    expect(await rn.screen.findByText('Link copiado')).toBeTruthy();
  });

  it('remover: pede confirmação e diz que os registros ficam', async () => {
    await montar();
    await tocar('button', 'Opções de Bia');
    await tocar('button', 'Remover da equipe');

    expect(rn.screen.getByText(/Os registros já feitos ficam/)).toBeTruthy();
    expect(rn.screen.getByRole('button', { name: 'Manter na equipe' })).toBeTruthy();
    await tocar('button', 'Remover');
    expect(mockPedir.mock.calls[0]).toEqual(['POST', '/api/pacientes/pac-1/equipe/bia/remover']);
  });

  it('reativar: a pessoa removida volta com um toque, sem confirmação', async () => {
    await montar({
      membros: [...membros, { usuario_id: 'caio', nome: 'Caio', papel: 'cuidadora', situacao: 'removido' }],
      convites: [],
    });
    await tocar('button', /^Reativar /);

    expect(mockPedir.mock.calls[0]).toEqual(['POST', '/api/pacientes/pac-1/equipe/caio/reativar']);
    expect(mockPedir.mock.calls[0]).toHaveLength(2);
  });

  it('redefinir: gera link de nova senha só para cuidadora', async () => {
    await montar();
    await tocar('button', 'Opções de Bia');
    await tocar('button', 'Gerar link de nova senha');

    expect(mockPedir.mock.calls[0]).toEqual(['POST', '/api/pacientes/pac-1/equipe/bia/redefinicao']);
    expect(await rn.screen.findByText(LINK)).toBeTruthy();
  });

  it('redefinir: não oferece nova senha para responsável de outra linha', async () => {
    await montar({ membros: [...membros, { usuario_id: 'caio', nome: 'Caio', papel: 'responsavel', situacao: 'ativo' }], convites: [] });
    await tocar('button', 'Opções de Caio');
    expect(rn.screen.queryByRole('button', { name: 'Gerar link de nova senha' })).toBeNull();
  });

  it('cuidadora: vê pessoas e papéis, sem nenhuma ação', async () => {
    mockPapelDoPaciente = 'cuidadora';
    mockEu = 'bia';
    // A API devolve removidas e convites também para a cuidadora: só a tela os esconde.
    await montar({ membros: [...membros, REMOVIDA], convites: [CONVITE] });

    expect(rn.screen.queryByText('Joana')).toBeNull();
    expect(rn.screen.queryByText('Removidas')).toBeNull();
    expect(rn.screen.queryByText('Links pendentes')).toBeNull();
    expect(rn.screen.getAllByRole('button')).toHaveLength(1);
    expect(rn.screen.getByRole('button', { name: 'Dados da pessoa cuidada' })).toBeTruthy();
    expect(rn.screen.queryByRole('button', { name: 'Convidar pessoa' })).toBeNull();
    expect(rn.screen.queryByRole('button', { name: /Opções de/ })).toBeNull();
    const papeis = rn.screen.getAllByTestId('equipe-papel').map((no) => rn.within(no).getByText(/Responsável|Cuidadora/).props.children);
    expect(papeis).toEqual(['Responsável', 'Cuidadora, você']);
  });

  it('responsavel não tem ação na própria linha, que leva ", você"', async () => {
    await montar();
    expect(rn.screen.getByText(/Responsável, você/)).toBeTruthy();
    expect(rn.screen.queryByRole('button', { name: /Opções de Ana/ })).toBeNull();
  });

  it('erro 409 ultimo_responsavel mostra a mensagem na folha', async () => {
    await montar();
    mockPedir.mockRejectedValueOnce(new FalhaDaApi(409, 'ultimo_responsavel'));
    await tocar('button', 'Opções de Bia');
    await tocar('button', 'Remover da equipe');
    await tocar('button', 'Remover');
    expect(
      await rn.screen.findByText('É a única pessoa responsável. Convide outra antes de remover esta.'),
    ).toBeTruthy();
  });

  it('erro 422 na redefinição mostra a mensagem de outra equipe', async () => {
    await montar();
    mockPedir.mockRejectedValueOnce(new FalhaDaApi(422, 'outra_equipe'));
    await tocar('button', 'Opções de Bia');
    await tocar('button', 'Gerar link de nova senha');
    expect(
      await rn.screen.findByText('Não dá para gerar nova senha para esta pessoa, porque há outra equipe na conta.'),
    ).toBeTruthy();
  });

  it('erro 404 diz que a equipe mudou', async () => {
    await montar();
    mockPedir.mockRejectedValueOnce(new FalhaDaApi(404, 'nao_encontrado'));
    await tocar('button', 'Convidar pessoa');
    await tocar('radio', /^Cuidadora/);
    await tocar('button', 'Gerar link');
    expect(await rn.screen.findByText(/A equipe mudou/)).toBeTruthy();
  });

  it('outro erro mostra a frase genérica', async () => {
    await montar();
    mockPedir.mockRejectedValueOnce(new Error('falha'));
    await tocar('button', 'Convidar pessoa');
    await tocar('radio', /^Cuidadora/);
    await tocar('button', 'Gerar link');
    expect(await rn.screen.findByText('Não deu certo. Tente de novo.')).toBeTruthy();
  });

  it('toque duplo em Gerar link pede uma vez só', async () => {
    mockPedir.mockReturnValueOnce(new Promise(() => undefined));
    await montar();
    await tocar('button', 'Convidar pessoa');
    await tocar('radio', /^Cuidadora/);
    await tocar('button', 'Gerar link');
    await tocar('button', 'Gerar link');
    expect(mockPedir).toHaveBeenCalledTimes(1);
  });

  it('o link some ao fechar a folha', async () => {
    await montar();
    await tocar('button', 'Convidar pessoa');
    await tocar('radio', /^Cuidadora/);
    await tocar('button', 'Gerar link');
    await rn.screen.findByText(LINK);
    await rn.fireEvent(rn.screen.getByTestId('folha'), 'requestClose');
    expect(rn.screen.queryByText(LINK)).toBeNull();
  });

  it('resposta que chega depois de fechar não reabre o link', async () => {
    let resolver!: (valor: unknown) => void;
    mockPedir.mockReturnValueOnce(new Promise((r) => (resolver = r)));
    await montar();
    await tocar('button', 'Convidar pessoa');
    await tocar('radio', /^Cuidadora/);
    await tocar('button', 'Gerar link');
    await rn.fireEvent(rn.screen.getByTestId('folha'), 'requestClose');
    await rn.act(async () => resolver(pedidoDeLink()));
    expect(rn.screen.queryByText(LINK)).toBeNull();
    await tocar('button', 'Convidar pessoa');
    expect(rn.screen.queryByText(LINK)).toBeNull();
  });

  it.each([
    ['devolve falso', () => Promise.resolve(false)],
    ['lança', () => Promise.reject(new Error('sem permissão'))],
  ])('cópia que %s: avisa e não diz que copiou', async (_, copia) => {
    jest.mocked(Clipboard.setStringAsync).mockImplementationOnce(copia);
    await montar();
    await tocar('button', 'Convidar pessoa');
    await tocar('radio', /Cuidadora/);
    await tocar('button', 'Gerar link');
    await rn.screen.findByText(LINK);
    await tocar('button', 'Copiar link');
    expect(await rn.screen.findByText(/^Não copiou/)).toBeTruthy();
    expect(rn.screen.queryByText('Link copiado')).toBeNull();
  });

  it('remover que falha depois de fechar a folha: o recado avisa', async () => {
    let recusar: (erro: Error) => void = () => undefined;
    mockPedir.mockReturnValue(new Promise((_, nao) => (recusar = nao)));
    await montar();
    await tocar('button', 'Opções de Bia');
    await tocar('button', 'Remover da equipe');
    await tocar('button', 'Remover');
    expect(rn.screen.getByRole('button', { name: 'Manter na equipe' })).toBeDisabled();
    await rn.fireEvent(rn.screen.getByTestId('folha'), 'requestClose');
    await rn.act(async () => recusar(new FalhaDaApi(500, 'erro_interno', '')));
    expect(rn.screen.getByText('Não deu certo. Tente de novo.')).toBeTruthy();
  });

  it('reativar que falha: o recado avisa, e nenhuma folha abre por cima dele', async () => {
    let recusar: (erro: Error) => void = () => undefined;
    mockPedir.mockReturnValue(new Promise((_, nao) => (recusar = nao)));
    await montar({ membros: [...membros, REMOVIDA], convites: [] });
    await tocar('button', 'Reativar Joana');
    expect(rn.screen.getByRole('button', { name: 'Opções de Bia' })).toBeDisabled();
    await rn.act(async () => recusar(new FalhaDaApi(404, 'nao_encontrado', '')));
    expect(rn.screen.getByText(/A equipe mudou/)).toBeTruthy();
  });

  it('convite pendente: diz para quem é e até quando vale', async () => {
    const senha = { ...CONVITE, id: 'c-8', tipo: 'redefinicao', papel: null, usuario_destino: { id: 'bia', nome: 'Bia' } };
    await montar({ membros, convites: [CONVITE, senha] });
    expect(rn.screen.getAllByTestId('equipe-convite-pendente')).toHaveLength(2);
    expect(rn.screen.getByText('Convite para cuidadora')).toBeTruthy();
    expect(rn.screen.getByText('Nova senha de Bia')).toBeTruthy();
    expect(rn.screen.getAllByText('Vale até 24 de dezembro, às 8h')).toHaveLength(2);
  });

  it.each(['responsavel', 'cuidadora'])('%s: abre os dados da pessoa cuidada', async (papel) => {
    mockPapelDoPaciente = papel;
    await montar();
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Dados da pessoa cuidada' }));
    expect(mockAbrir).toHaveBeenCalledWith('/equipe/paciente');
  });

  it('a tela termina nos avisos e na conta de quem usa', async () => {
    mockConta.mockClear();
    await montar();
    expect(mockConta).toHaveBeenCalled();
    expect(mockAvisos).toHaveBeenCalled();
  });

  it('convidar: nenhum papel vem escolhido', async () => {
    await montar();
    await tocar('button', 'Convidar pessoa');
    for (const opcao of rn.screen.getAllByRole('radio')) expect(opcao).not.toBeChecked();
    expect(rn.screen.getByRole('button', { name: 'Gerar link' })).toBeDisabled();
  });

  it('remover que dá certo: fecha a folha e consulta a equipe de novo', async () => {
    const consultarDeNovo = jest.spyOn(cliente, 'invalidateQueries');
    await montar();
    await tocar('button', 'Opções de Bia');
    await tocar('button', 'Remover da equipe');
    await tocar('button', 'Remover');
    expect(rn.screen.queryByText(/Os registros já feitos ficam/)).toBeNull();
    expect(consultarDeNovo).toHaveBeenCalledWith({ queryKey: ['pac-1', 'equipe'] });
  });

  it('compartilhar: entrega o link ao aparelho', async () => {
    await montar();
    await tocar('button', 'Convidar pessoa');
    await tocar('radio', /^Cuidadora/);
    await tocar('button', 'Gerar link');
    await tocar('button', 'Compartilhar');
    expect(Share.share).toHaveBeenCalledWith({ message: LINK });
  });
});
