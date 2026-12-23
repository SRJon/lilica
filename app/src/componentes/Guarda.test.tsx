import * as React from 'react';
import { Text } from 'react-native';
import * as rn from '@testing-library/react-native';
import type { Sessao } from '../api/sessao';
import { Guarda } from './Guarda';

let mockSessao: Sessao;
const mockTentarAgora = jest.fn();

jest.mock('expo-router', () => {
  const { Text: Texto } = jest.requireActual('react-native');
  return { Redirect: ({ href }: { href: string }) => <Texto>{`vai para ${href}`}</Texto> };
});
jest.mock('../api/sessao', () => ({ usarSessao: () => mockSessao, tentarAgora: () => mockTentarAgora() }));
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({ __esModule: true, default: () => 'light' }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(async () => null), setItem: jest.fn(async () => undefined) },
}));

describe('Guarda', () => {
  it.each([
    ['(abas)', 'carregando', 'Carregando…'],
    ['(abas)', 'fora', 'vai para /entrar'],
    ['(abas)', 'termo', 'vai para /termo'],
    ['(abas)', 'dentro', 'tela'],
    ['rota-nova', 'fora', 'vai para /entrar'],
    ['entrar', 'carregando', 'tela'],
    ['entrar', 'fora', 'tela'],
    ['entrar', 'termo', 'vai para /termo'],
    ['entrar', 'dentro', 'vai para /'],
    ['termo', 'termo', 'tela'],
    ['termo', 'fora', 'tela'],
    ['convite', 'carregando', 'tela'],
    ['convite', 'fora', 'tela'],
    ['convite', 'termo', 'tela'],
    ['convite', 'dentro', 'tela'],
  ] as const)('%s com sessão %s: %s', async (rota, estado, esperado) => {
    mockSessao = { estado };
    await rn.render(
      <Guarda rota={rota}>
        <Text>tela</Text>
      </Guarda>,
    );
    expect(rn.screen.getByText(esperado)).toBeTruthy();
    if (esperado !== 'tela') expect(rn.screen.queryByText('tela')).toBeNull();
  });

  it.each([
    ['rede', 'Sem internet'],
    ['servidor', 'O servidor não respondeu'],
  ] as const)('conta que não abriu por %s: diz o motivo, e deixa tentar agora', async (motivo, titulo) => {
    const tela = () => (
      <Guarda rota="(abas)">
        <Text>tela</Text>
      </Guarda>
    );
    mockTentarAgora.mockReset();
    mockSessao = { estado: 'carregando', motivo };
    await rn.render(tela());
    expect(rn.screen.getByText(titulo)).toBeTruthy();
    const botao = () => rn.screen.getByRole('button', { name: /^Tentar agora/ });
    await rn.fireEvent.press(botao());
    await rn.fireEvent.press(botao());
    expect(mockTentarAgora).toHaveBeenCalledTimes(1);
    // Falhou outra vez: o botão volta.
    mockSessao = { estado: 'carregando', motivo };
    await rn.screen.rerender(tela());
    await rn.fireEvent.press(botao());
    expect(mockTentarAgora).toHaveBeenCalledTimes(2);
  });
});
