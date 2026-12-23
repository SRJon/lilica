import * as React from 'react';
import * as rn from '@testing-library/react-native';
import { FalhaDaApi, SemRede } from '../api/cliente';
import type { Sessao } from '../api/sessao';
import { Entrar } from './Entrar';

const mockReplace = jest.fn();
const mockRoteador = { replace: mockReplace };
const mockEntrar = jest.fn();
let mockSessao: Sessao = { estado: 'fora' };

jest.mock('expo-router', () => ({
  useRouter: () => mockRoteador,
}));

jest.mock('../api/sessao', () => ({
  entrar: (...args: unknown[]) => mockEntrar(...args),
  usarSessao: () => mockSessao,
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

const TELEFONE = '(11) 90000-0001';
const SENHA = 'segredo-de-teste';

function preencher(telefone: string, senha: string) {
  rn.fireEvent.changeText(rn.screen.getByTestId('entrar-telefone'), telefone);
  rn.fireEvent.changeText(rn.screen.getByTestId('entrar-senha'), senha);
}

function enviar() {
  rn.fireEvent.press(rn.screen.getByTestId('entrar-acao'));
}

function contaDe(telefone: string): Sessao {
  return { estado: 'dentro', eu: { usuario: { telefone } } as never };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockEntrar.mockReset();
  mockSessao = { estado: 'fora' };
});

describe('Entrar', () => {
  it('entra: telefone e senha certos mandam para a Hoje com replace', async () => {
    mockEntrar.mockImplementation(async () => {
      mockSessao = contaDe('+5511900000009');
      return {};
    });
    await rn.render(<Entrar />);
    await rn.act(async () => preencher(TELEFONE, SENHA));
    await rn.act(async () => enviar());
    expect(mockEntrar).toHaveBeenCalledWith('+5511900000001', SENHA);
    await rn.act(async () => {
      rn.screen.rerender(<Entrar />);
    });
    expect(mockReplace).toHaveBeenCalledWith('/');
  });

  it('credencial: 401 mostra a frase sem dizer qual campo está errado', async () => {
    mockEntrar.mockRejectedValue(new FalhaDaApi(401, 'credencial_invalida'));
    await rn.render(<Entrar />);
    await rn.act(async () => preencher(TELEFONE, SENHA));
    await rn.act(async () => enviar());
    expect(rn.screen.getByText('Telefone ou senha não conferem')).toBeTruthy();
    expect(rn.screen.getByTestId('regiao-viva')).toHaveTextContent(/Telefone ou senha não conferem/);
    expect(rn.screen.getByTestId('entrar-telefone').props.value).toBe(TELEFONE);
    expect(rn.screen.getByTestId('entrar-senha').props.value).toBe(SENHA);
  });

  it('muitas tentativas: 429 pede para esperar 15 minutos', async () => {
    mockEntrar.mockRejectedValue(new FalhaDaApi(429, 'muitas_tentativas'));
    await rn.render(<Entrar />);
    await rn.act(async () => preencher(TELEFONE, SENHA));
    await rn.act(async () => enviar());
    expect(rn.screen.getByText(/15 minutos/)).toBeTruthy();
  });

  it('sem rede: diz que não há conexão e mantém o que a pessoa digitou', async () => {
    mockEntrar.mockRejectedValue(new SemRede());
    await rn.render(<Entrar />);
    await rn.act(async () => preencher(TELEFONE, SENHA));
    await rn.act(async () => enviar());
    expect(rn.screen.getByText(/sem conexão/i)).toBeTruthy();
    expect(rn.screen.getByTestId('entrar-telefone').props.value).toBe(TELEFONE);
  });

  it('enter envia: Enter no campo da senha envia o formulário', async () => {
    mockEntrar.mockResolvedValue({});
    await rn.render(<Entrar />);
    await rn.act(async () => preencher(TELEFONE, SENHA));
    await rn.act(async () => rn.fireEvent(rn.screen.getByTestId('entrar-senha'), 'submitEditing'));
    expect(mockEntrar).toHaveBeenCalledTimes(1);
  });

  it('campo vazio ou telefone ilegível: erro no campo e nenhuma chamada à API', async () => {
    await rn.render(<Entrar />);
    await rn.act(async () => preencher('1199', SENHA));
    await rn.act(async () => enviar());
    expect(rn.screen.getByText(/Digite o telefone com DDD/)).toBeTruthy();
    expect(mockEntrar).not.toHaveBeenCalled();
    await rn.act(async () => preencher(TELEFONE, ''));
    await rn.act(async () => enviar());
    expect(rn.screen.getByText(/Digite a senha/)).toBeTruthy();
    expect(mockEntrar).not.toHaveBeenCalled();
  });

  it('dois toques seguidos enviam uma vez só', async () => {
    let soltar!: () => void;
    mockEntrar.mockImplementation(() => new Promise<void>((pronto) => (soltar = pronto)));
    await rn.render(<Entrar />);
    await rn.act(async () => preencher(TELEFONE, SENHA));
    await rn.act(async () => {
      enviar();
      enviar();
    });
    expect(mockEntrar).toHaveBeenCalledTimes(1);
    expect(rn.screen.getByRole('button', { name: 'Entrar', busy: true })).toBeTruthy();
    await rn.act(async () => soltar());
  });

  it('o aviso some quando a pessoa tenta de novo', async () => {
    mockEntrar.mockRejectedValueOnce(new FalhaDaApi(401, 'credencial_invalida')).mockReturnValueOnce(new Promise(() => undefined));
    await rn.render(<Entrar />);
    await rn.act(async () => preencher(TELEFONE, SENHA));
    await rn.act(async () => enviar());
    expect(rn.screen.getByText('Telefone ou senha não conferem')).toBeTruthy();
    await rn.act(async () => enviar());
    expect(rn.screen.queryByText('Telefone ou senha não conferem')).toBeNull();
  });

  it('sessão que já estava aberta: sem envio, a tela fica onde está', async () => {
    await rn.render(<Entrar />);
    mockSessao = contaDe('+5511900000009');
    await rn.act(async () => {
      rn.screen.rerender(<Entrar />);
    });
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('outra conta com sessão aberta: senha certa vai para a Hoje, e errada mostra o aviso', async () => {
    mockSessao = contaDe('+5511900000009');
    mockEntrar.mockRejectedValueOnce(new FalhaDaApi(401, 'credencial_invalida')).mockResolvedValueOnce({});
    await rn.render(<Entrar />);
    await rn.act(async () => preencher(TELEFONE, SENHA));
    await rn.act(async () => enviar());
    expect(rn.screen.getByText('Telefone ou senha não conferem')).toBeTruthy();
    expect(mockReplace).not.toHaveBeenCalled();
    await rn.act(async () => enviar());
    expect(mockReplace).toHaveBeenCalledWith('/');
  });

  it('login aceito e rede caída: avisa, e vai para a Hoje quando a sessão abre', async () => {
    mockEntrar.mockRejectedValue(new SemRede());
    await rn.render(<Entrar />);
    await rn.act(async () => preencher(TELEFONE, SENHA));
    await rn.act(async () => enviar());
    expect(rn.screen.getByText('Sem conexão')).toBeTruthy();
    expect(rn.screen.getByTestId('entrar-senha').props.value).toBe(SENHA);
    expect(mockReplace).not.toHaveBeenCalled();
    mockSessao = contaDe('+5511900000009');
    await rn.screen.rerender(<Entrar />);
    expect(mockReplace).not.toHaveBeenCalled();
    mockSessao = contaDe('+5511900000001');
    await rn.act(async () => {
      rn.screen.rerender(<Entrar />);
    });
    expect(mockReplace).toHaveBeenCalledWith('/');
  });

  it('login recusado: sessão que abre depois não leva a pessoa embora', async () => {
    mockEntrar.mockRejectedValue(new FalhaDaApi(401, 'credencial_invalida'));
    await rn.render(<Entrar />);
    await rn.act(async () => preencher(TELEFONE, SENHA));
    await rn.act(async () => enviar());
    mockSessao = contaDe('+5511900000001');
    await rn.act(async () => {
      rn.screen.rerender(<Entrar />);
    });
    expect(mockReplace).not.toHaveBeenCalled();
  });
});
