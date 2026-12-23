import * as React from 'react';
import * as rn from '@testing-library/react-native';
import { FalhaDaApi, SemRede } from '../api/cliente';
import type { Sessao } from '../api/sessao';
import { Convite } from './Convite';
import { Termo } from './Termo';

const mockReplace = jest.fn();
const mockBack = jest.fn();
const mockCanGoBack = jest.fn();
const mockSetParams = jest.fn();
const mockRoteador = { replace: mockReplace, back: mockBack, setParams: mockSetParams, canGoBack: mockCanGoBack };
const mockPedir = jest.fn();
const mockAbrir = jest.fn();
const mockAtualizarEu = jest.fn();
const mockMostra = jest.fn();
const mockSair = jest.fn();
const mockTentarAgora = jest.fn();
let mockPendentes: object[] = [];
let mockSessao: Sessao = { estado: 'fora' };
let mockFragmento: string | undefined;

jest.mock('expo-router', () => ({
  useRouter: () => mockRoteador,
  useLocalSearchParams: () => ({ '#': mockFragmento }),
}));

jest.mock('../api/sessao', () => ({
  abrir: (...args: unknown[]) => mockAbrir(...args),
  atualizarEu: () => mockAtualizarEu(),
  usarSessao: () => mockSessao,
  sair: () => mockSair(),
  tentarAgora: () => mockTentarAgora(),
}));

jest.mock('../api/fila', () => ({ usarFila: () => ({ pendentes: mockPendentes }) }));

jest.mock('../api/cliente', () => {
  const real = jest.requireActual('../api/cliente');
  return { ...real, pedir: (...args: unknown[]) => mockPedir(...args) };
});

jest.mock('../componentes/Recado', () => ({
  usarRecado: () => mockMostra,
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

const CODIGO = 'codigo-valido';
const NOME = 'Ana';
const TELEFONE = '(11) 90000-0001';
const SENHA = 'senha-de-teste';
const TERMO = 'Li e aceito o termo de uso dos dados';
const SESSAO_NOVA = { token: 'token-de-teste' };

function situacao(tipo: 'entrada' | 'redefinicao', estado: 'valido' | 'vencido' = 'valido') {
  return { tipo, situacao: estado };
}

async function preencherEntrada(opcoes: { termo?: boolean } = {}) {
  await rn.fireEvent.changeText(rn.screen.getByTestId('convite-nome'), NOME);
  await rn.fireEvent.changeText(rn.screen.getByTestId('convite-telefone'), TELEFONE);
  await rn.fireEvent.changeText(rn.screen.getByTestId('convite-senha'), SENHA);
  if (opcoes.termo !== false) await rn.fireEvent.press(rn.screen.getByLabelText(TERMO));
}

async function enviar() {
  await rn.fireEvent.press(rn.screen.getByTestId('convite-acao'));
}

beforeEach(() => {
  jest.clearAllMocks();
  mockPedir.mockReset();
  mockAbrir.mockReset();
  mockSetParams.mockReset();
  mockSair.mockReset().mockResolvedValue(undefined);
  mockPendentes = [];
  mockSessao = { estado: 'fora' };
  mockFragmento = CODIGO;
});

describe('Convite', () => {
  it('codigo do fragmento: lê o código e esvazia o fragmento, sem perder o convite', async () => {
    mockPedir.mockResolvedValue(situacao('entrada'));
    mockSetParams.mockImplementation((novos: Record<string, string>) => (mockFragmento = novos['#']));
    await rn.render(<Convite />);
    await rn.waitFor(() => expect(mockSetParams).toHaveBeenCalledWith({ '#': '' }));
    await rn.screen.rerender(<Convite />);
    expect(rn.screen.getByTestId('convite-nome')).toBeTruthy();
    expect(mockPedir).toHaveBeenCalledTimes(1);
    expect(mockPedir).toHaveBeenCalledWith('POST', '/api/convites/consultar', { codigo: CODIGO });
  });

  // O roteador junta a query ao fragmento, e rede social acrescenta parâmetro ao link que passa por ela.
  it('link com parâmetro acrescentado: o código continua o mesmo', async () => {
    mockPedir.mockResolvedValue(situacao('entrada'));
    mockFragmento = `${CODIGO}?fbclid=abc`;
    await rn.render(<Convite />);
    await rn.waitFor(() => expect(mockPedir).toHaveBeenCalledWith('POST', '/api/convites/consultar', { codigo: CODIGO }));
  });

  it('outro convite na mesma página: limpa o formulário e consulta o código novo', async () => {
    mockPedir.mockResolvedValue(situacao('entrada'));
    await rn.render(<Convite />);
    await rn.fireEvent.changeText(await rn.screen.findByTestId('convite-nome'), NOME);
    mockFragmento = 'outro%20codigo';
    await rn.screen.rerender(<Convite />);
    expect(mockPedir).toHaveBeenLastCalledWith('POST', '/api/convites/consultar', { codigo: 'outro codigo' });
    expect((await rn.screen.findByTestId('convite-nome')).props.value).toBe('');
  });

  it('sem código, ou com código ilegível: pede para abrir o link e não consulta', async () => {
    for (const ruim of [undefined, '%E0%A4%A']) {
      mockFragmento = ruim;
      const tela = await rn.render(<Convite />);
      expect(rn.screen.getByText('Abra o link que você recebeu.')).toBeTruthy();
      await tela.unmount();
    }
    expect(mockPedir).not.toHaveBeenCalled();
  });

  it('conta nova: nome, telefone, senha e termo criam a conta e entram na Hoje', async () => {
    mockPedir.mockImplementation(async (_m: string, rota: string) =>
      rota === '/api/convites/consultar' ? situacao('entrada') : SESSAO_NOVA,
    );
    mockAbrir.mockResolvedValue({});
    await rn.render(<Convite />);
    await rn.screen.findByTestId('convite-nome');
    await preencherEntrada();
    await enviar();
    expect(mockPedir).toHaveBeenCalledWith('POST', '/api/convites/usar', {
      codigo: CODIGO,
      nome: NOME,
      telefone: '+5511900000001',
      senha: SENHA,
      aceito_termo: true,
    });
    expect(mockAbrir).toHaveBeenCalledWith(SESSAO_NOVA);
    expect(mockReplace).toHaveBeenCalledWith('/');
  });

  it('telefone existente: 409 explica, oferece Entrar e mantém o que foi digitado', async () => {
    mockPedir.mockImplementation(async (_m: string, rota: string) => {
      if (rota === '/api/convites/consultar') return situacao('entrada');
      throw new FalhaDaApi(409, 'telefone_ja_cadastrado');
    });
    await rn.render(<Convite />);
    await rn.screen.findByTestId('convite-nome');
    await preencherEntrada();
    await enviar();
    expect(rn.screen.getByText('Este telefone já tem conta')).toBeTruthy();
    expect(rn.screen.getByTestId('convite-nome').props.value).toBe(NOME);
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Ir para Entrar' }));
    expect(mockReplace).toHaveBeenCalledWith('/entrar');
  });

  it('redefinicao: pede só a senha nova e volta para Entrar com o recado', async () => {
    mockPedir.mockImplementation(async (_m: string, rota: string) => {
      if (rota === '/api/convites/consultar') return situacao('redefinicao');
      return undefined;
    });
    await rn.render(<Convite />);
    await rn.screen.findByText('Criar nova senha');
    expect(rn.screen.queryByTestId('convite-nome')).toBeNull();
    await rn.fireEvent.changeText(rn.screen.getByTestId('convite-senha'), SENHA);
    await enviar();
    expect(mockPedir).toHaveBeenCalledWith('POST', '/api/convites/usar', { codigo: CODIGO, senha: SENHA });
    expect(mockMostra).toHaveBeenCalledWith('Senha salva. Entre com ela.');
    expect(mockReplace).toHaveBeenCalledWith('/entrar');
  });

  it('vencido: mostra o convite vencido e pede outro ao responsável', async () => {
    mockPedir.mockResolvedValue(situacao('entrada', 'vencido'));
    await rn.render(<Convite />);
    expect(await rn.screen.findByTestId('convite-vencido')).toBeTruthy();
    expect(rn.screen.getByText('Este convite não vale mais')).toBeTruthy();
    expect(rn.screen.getByText(/Peça outro a quem convidou você/)).toBeTruthy();
  });

  it('sem termo: o erro aparece junto da caixa e nada é enviado', async () => {
    mockPedir.mockResolvedValue(situacao('entrada'));
    await rn.render(<Convite />);
    await rn.screen.findByTestId('convite-nome');
    await preencherEntrada({ termo: false });
    await enviar();
    expect(rn.screen.getByText('Aceite o termo para criar a conta.')).toBeTruthy();
    expect(mockPedir).toHaveBeenCalledTimes(1);
  });

  it('falha de rede na consulta: aviso com Tentar de novo, sem dizer que o convite venceu', async () => {
    mockPedir.mockRejectedValueOnce(new SemRede()).mockResolvedValueOnce(situacao('entrada'));
    await rn.render(<Convite />);
    await rn.fireEvent.press(await rn.screen.findByRole('button', { name: 'Tentar de novo' }));
    expect(await rn.screen.findByTestId('convite-nome')).toBeTruthy();
    expect(mockPedir).toHaveBeenCalledTimes(2);
  });

  it('conta criada e sessão que não abriu: não reenvia o convite, e segue quando ela abre', async () => {
    mockPedir.mockImplementation(async (_m: string, rota: string) =>
      rota === '/api/convites/consultar' ? situacao('entrada') : SESSAO_NOVA,
    );
    mockAbrir.mockRejectedValue(new SemRede());
    await rn.render(<Convite />);
    await rn.screen.findByTestId('convite-nome');
    await preencherEntrada();
    await enviar();
    expect(rn.screen.getByText('Sua conta foi criada')).toBeTruthy();
    expect(rn.screen.getByTestId('convite-senha').props.value).toBe('');
    await enviar();
    expect(mockPedir).toHaveBeenCalledTimes(2);
    expect(mockReplace).toHaveBeenCalledWith('/entrar');
    mockReplace.mockClear();
    mockSessao = { estado: 'dentro', eu: {} as never };
    await rn.screen.rerender(<Convite />);
    expect(mockReplace).toHaveBeenCalledWith('/');
  });

  describe('com outra conta aberta', () => {
    const DE_ANA: Sessao = { estado: 'dentro', eu: { usuario: { id: 'ana', nome: 'Ana Prado' } } as never };

    it.each(['entrada', 'redefinicao'] as const)('%s: diz de quem é a conta, e o formulário só vem depois de sair', async (tipo) => {
      mockPedir.mockResolvedValue(situacao(tipo));
      mockSessao = DE_ANA;
      await rn.render(<Convite />);
      expect(await rn.screen.findByText('A conta de Ana Prado está aberta')).toBeTruthy();
      expect(rn.screen.queryByTestId('convite-senha')).toBeNull();
      expect(rn.screen.queryByText(/não enviado/)).toBeNull();
      await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Sair desta conta' }));
      expect(mockSair).toHaveBeenCalledTimes(1);
      mockSessao = { estado: 'fora' };
      await rn.screen.rerender(<Convite />);
      expect(rn.screen.getByTestId('convite-senha')).toBeTruthy();
    });

    it('diz o que se perde ao sair, e deixa voltar para a conta aberta', async () => {
      mockPedir.mockResolvedValue(situacao('entrada'));
      mockSessao = DE_ANA;
      mockPendentes = [{}, { gravado: true }];
      await rn.render(<Convite />);
      expect(await rn.screen.findByText(/^1 registro não enviado/)).toBeTruthy();
      await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Continuar na conta' }));
      expect(mockSair).not.toHaveBeenCalled();
      expect(mockReplace).toHaveBeenCalledWith('/');
    });

    it('sair que falha: diz que a conta segue aberta', async () => {
      mockPedir.mockResolvedValue(situacao('entrada'));
      mockSair.mockRejectedValue(new SemRede());
      mockSessao = DE_ANA;
      await rn.render(<Convite />);
      await rn.fireEvent.press(await rn.screen.findByRole('button', { name: 'Sair desta conta' }));
      expect(rn.screen.getByText(/A conta continua aberta/)).toBeTruthy();
    });

    it('sem saber ainda se há conta aberta, o formulário espera', async () => {
      mockPedir.mockResolvedValue(situacao('entrada'));
      mockSessao = { estado: 'carregando' };
      await rn.render(<Convite />);
      await rn.act(async () => undefined);
      expect(rn.screen.queryByTestId('convite-nome')).toBeNull();
      expect(rn.screen.getByText('Conferindo o convite…')).toBeTruthy();
    });

    it('sem resposta sobre a conta: diz o motivo e deixa tentar, sem formulário', async () => {
      mockPedir.mockResolvedValue(situacao('entrada'));
      mockSessao = { estado: 'carregando', motivo: 'rede' };
      await rn.render(<Convite />);
      expect(await rn.screen.findByText('Sem internet')).toBeTruthy();
      expect(rn.screen.queryByTestId('convite-nome')).toBeNull();
      await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Tentar agora' }));
      expect(mockTentarAgora).toHaveBeenCalledTimes(1);
    });

    it('a conta que o próprio convite abriu não pede para sair', async () => {
      mockPedir.mockImplementation(async (_m: string, rota: string) =>
        rota === '/api/convites/consultar' ? situacao('entrada') : SESSAO_NOVA,
      );
      let abriu: ((eu: unknown) => void) | undefined;
      mockAbrir.mockReturnValue(new Promise((ok) => (abriu = ok)));
      await rn.render(<Convite />);
      await rn.screen.findByTestId('convite-nome');
      await preencherEntrada();
      await enviar();
      mockSessao = DE_ANA;
      await rn.screen.rerender(<Convite />);
      expect(rn.screen.queryByText(/está aberta/)).toBeNull();
      await rn.act(async () => abriu?.({}));
      expect(mockReplace).toHaveBeenCalledWith('/');
    });
  });

  it('convite usado por outra pessoa durante o preenchimento: 410 troca para o convite vencido', async () => {
    mockPedir.mockImplementation(async (_m: string, rota: string) => {
      if (rota === '/api/convites/consultar') return situacao('entrada');
      throw new FalhaDaApi(410, 'convite_invalido');
    });
    await rn.render(<Convite />);
    await rn.screen.findByTestId('convite-nome');
    await preencherEntrada();
    await enviar();
    expect(rn.screen.getByTestId('convite-vencido')).toBeTruthy();
  });

  it('resposta perdida e 410 depois: diz que a conta ou a senha pode já valer, sem pedir outro convite de cara', async () => {
    for (const tipo of ['entrada', 'redefinicao'] as const) {
      const respostas = [new SemRede(), new FalhaDaApi(410, 'convite_invalido')];
      mockPedir.mockImplementation(async (_m: string, rota: string) => {
        if (rota === '/api/convites/consultar') return situacao(tipo);
        throw respostas.shift();
      });
      const tela = await rn.render(<Convite />);
      await rn.screen.findByTestId('convite-senha');
      if (tipo === 'entrada') await preencherEntrada();
      else await rn.fireEvent.changeText(rn.screen.getByTestId('convite-senha'), SENHA);
      await enviar();
      await enviar();
      expect(rn.screen.getByText(tipo === 'entrada' ? 'Sua conta pode já existir' : 'Sua senha pode já ter mudado')).toBeTruthy();
      expect(rn.screen.getByRole('button', { name: 'Ir para Entrar' })).toBeTruthy();
      await tela.unmount();
    }
  });

  it('outro link com envio em curso: o desfecho do primeiro não chega ao segundo', async () => {
    const desfechos: ((soltar: { ok?: unknown; erro?: unknown }) => void)[] = [];
    mockPedir.mockImplementation((_m: string, rota: string) =>
      rota === '/api/convites/consultar'
        ? Promise.resolve(situacao('entrada'))
        : new Promise((ok, falhar) => desfechos.push(({ ok: valor, erro }) => (erro ? falhar(erro) : ok(valor)))),
    );
    mockAbrir.mockRejectedValueOnce(new SemRede()).mockResolvedValueOnce({});
    await rn.render(<Convite />);
    const proximos = ['segundo', 'terceiro', 'quarto'];
    for (const desfecho of [{ erro: new FalhaDaApi(410, 'convite_invalido') }, { ok: SESSAO_NOVA }, { ok: SESSAO_NOVA }]) {
      await rn.screen.findByTestId('convite-nome');
      await preencherEntrada();
      await enviar();
      mockFragmento = proximos.shift();
      await rn.screen.rerender(<Convite />);
      await rn.act(async () => desfechos.shift()?.(desfecho));
      expect(rn.screen.getByTestId('convite-nome').props.value).toBe('');
      expect(rn.screen.queryByTestId('convite-vencido')).toBeNull();
      expect(rn.screen.queryByText('Sua conta foi criada')).toBeNull();
    }
    mockSessao = { estado: 'dentro', eu: { usuario: { id: 'ana', nome: 'Ana Prado' } } as never };
    await rn.screen.rerender(<Convite />);
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('outro link com a troca de senha em curso: o desfecho do primeiro não tira a pessoa do segundo', async () => {
    let concluir: (() => void) | undefined;
    mockPedir.mockImplementation((_m: string, rota: string) =>
      rota === '/api/convites/consultar'
        ? Promise.resolve(situacao('redefinicao'))
        : new Promise((ok) => {
            concluir = () => ok(undefined);
          }),
    );
    await rn.render(<Convite />);
    await rn.fireEvent.changeText(await rn.screen.findByTestId('convite-senha'), SENHA);
    await enviar();
    mockFragmento = 'segundo';
    await rn.screen.rerender(<Convite />);
    expect(concluir).toBeDefined();
    await rn.act(async () => concluir?.());
    expect(mockReplace).not.toHaveBeenCalled();
    expect(rn.screen.getByTestId('convite-senha')).toBeTruthy();
  });

  it('mesmo link aberto de novo: consulta outra vez', async () => {
    mockPedir.mockResolvedValueOnce(situacao('entrada', 'vencido')).mockResolvedValueOnce(situacao('entrada'));
    await rn.render(<Convite />);
    await rn.screen.findByTestId('convite-vencido');
    for (const fragmento of ['', CODIGO]) {
      mockFragmento = fragmento;
      await rn.screen.rerender(<Convite />);
    }
    expect(await rn.screen.findByTestId('convite-nome')).toBeTruthy();
  });

  it('ler o termo: abre na folha e mantém o que foi digitado', async () => {
    mockPedir.mockResolvedValue(situacao('entrada'));
    await rn.render(<Convite />);
    await rn.fireEvent.changeText(await rn.screen.findByTestId('convite-nome'), NOME);
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Ler o termo' }));
    expect(rn.screen.getByText(/O servidor fica na Alemanha/)).toBeTruthy();
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Fechar' }));
    expect(rn.screen.getByTestId('convite-nome').props.value).toBe(NOME);
  });
});

describe('Termo', () => {
  it('pendente: aceita, relê a conta e vai para a Hoje', async () => {
    mockSessao = { estado: 'termo', eu: {} as never };
    mockPedir.mockResolvedValue(undefined);
    await rn.render(<Termo />);
    await rn.fireEvent.press(rn.screen.getByTestId('termo-acao'));
    expect(mockPedir).toHaveBeenCalledWith('POST', '/api/eu/termo');
    expect(mockAtualizarEu).toHaveBeenCalled();
    expect(mockReplace).toHaveBeenCalledWith('/');
  });

  it('falha ao aceitar: avisa e deixa tentar de novo', async () => {
    mockSessao = { estado: 'termo', eu: {} as never };
    mockPedir.mockRejectedValue(new SemRede());
    await rn.render(<Termo />);
    await rn.fireEvent.press(rn.screen.getByTestId('termo-acao'));
    expect(rn.screen.getByText('Não deu para continuar')).toBeTruthy();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('só leitura: não oferece aceitar, e Voltar funciona mesmo sem histórico', async () => {
    mockCanGoBack.mockReturnValue(false);
    await rn.render(<Termo />);
    expect(rn.screen.queryByTestId('termo-acao')).toBeNull();
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Voltar' }));
    expect(mockReplace).toHaveBeenCalledWith('/');
  });
});
