import * as React from 'react';
import * as rn from '@testing-library/react-native';
import { Mais } from './Mais';

const mockAbrir = jest.fn();
const mockSituacao = jest.fn();
let mockInstalar = false;

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    useRouter: () => ({ push: mockAbrir }),
    useFocusEffect: (efeito: () => () => void) => useEffect(efeito, [efeito]),
  };
});
jest.mock('../push/registrar', () => ({
  situacaoDosAvisos: () => mockSituacao(),
  registrarAparelho: jest.fn(async () => 'ativo'),
  desligarAparelho: jest.fn(async () => undefined),
  retomarRegistro: jest.fn(async () => undefined),
  precisaInstalar: () => mockInstalar,
}));
jest.mock('../api/sessao', () => ({ sair: jest.fn(async () => undefined) }));
jest.mock('../api/fila', () => ({ usarFila: () => ({ pendentes: [] }) }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(async () => null), setItem: jest.fn(async () => undefined) },
}));

const tocar = (papel: 'button' | 'radio', nome: string | RegExp) => rn.fireEvent.press(rn.screen.getByRole(papel, { name: nome }));

beforeEach(() => {
  mockAbrir.mockReset();
  mockSituacao.mockReset().mockResolvedValue('pedir');
  mockInstalar = false;
});

describe('Mais', () => {
  it('lista Equipe, Avisos, Pessoa cuidada, Aparência e Sair da conta, nesta ordem', async () => {
    await rn.render(<Mais />);
    const nomes = rn.screen.getAllByRole('button').map((b) => b.props['aria-label'] ?? b.props.accessibilityLabel);
    expect(nomes.map((nome: string) => nome.split('. ')[0])).toEqual(['Equipe', 'Avisos', 'Pessoa cuidada', 'Aparência', 'Sair da conta']);
  });

  it.each([
    [/^Equipe/, '/equipe'],
    [/^Pessoa cuidada/, '/equipe/paciente'],
  ])('%s abre a tela', async (nome, rota) => {
    await rn.render(<Mais />);
    await tocar('button', nome);
    expect(mockAbrir).toHaveBeenCalledWith(rota);
  });

  it.each([
    ['ativo', 'Ligados neste aparelho'],
    ['pedir', 'Desligados neste aparelho'],
    ['desligado', 'Desligados neste aparelho'],
    ['pendente', 'Ainda não chegam neste aparelho'],
    ['negado', 'Bloqueados neste aparelho'],
    ['indisponivel', 'Não chegam neste aparelho'],
  ])('avisos em %s: a linha diz a situação', async (situacao, frase) => {
    mockSituacao.mockResolvedValue(situacao);
    await rn.render(<Mais />);
    expect(rn.screen.getByRole('button', { name: `Avisos. ${frase}` })).toBeTruthy();
  });

  it('avisos no iPhone sem instalar: a linha diz o que falta', async () => {
    mockSituacao.mockResolvedValue('indisponivel');
    mockInstalar = true;
    await rn.render(<Mais />);
    expect(rn.screen.getByRole('button', { name: 'Avisos. Falta instalar a Lilica' })).toBeTruthy();
  });

  it('avisos: liga pela folha, e a linha acompanha', async () => {
    await rn.render(<Mais />);
    await tocar('button', /^Avisos/);
    mockSituacao.mockResolvedValue('ativo');
    await tocar('button', 'Ligar avisos');
    expect(rn.screen.getByText('Este aparelho recebe os avisos.')).toBeTruthy();
    expect(rn.screen.getByText('Ligados neste aparelho', { includeHiddenElements: true })).toBeTruthy();
  });

  it('aparência: a escolha aparece na linha', async () => {
    await rn.render(<Mais />);
    expect(rn.screen.getByRole('button', { name: 'Aparência. Igual ao aparelho' })).toBeTruthy();
    await tocar('button', /^Aparência/);
    await tocar('radio', 'Escuro');
    expect(rn.screen.getAllByText('Escuro', { includeHiddenElements: true })).toHaveLength(2);
  });

  it('sair: pede confirmação antes', async () => {
    await rn.render(<Mais />);
    await tocar('button', 'Sair da conta');
    expect(rn.screen.getByText(/para de receber os avisos/)).toBeTruthy();
    expect(rn.screen.getByRole('button', { name: 'Sair' })).toBeTruthy();
  });
});
