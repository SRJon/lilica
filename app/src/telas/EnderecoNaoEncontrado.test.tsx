import * as React from 'react';
import * as rn from '@testing-library/react-native';
import EnderecoNaoEncontrado from '../app/+not-found';

const mockRoteador = { replace: jest.fn() };
jest.mock('expo-router', () => ({ useRouter: () => mockRoteador }));
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({ __esModule: true, default: () => 'light' }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(async () => null), setItem: jest.fn(async () => undefined) },
}));

it('diz em português que o endereço não existe, e leva a Hoje sem deixá-lo no histórico', async () => {
  await rn.render(<EnderecoNaoEncontrado />);
  expect(rn.screen.getByText('Endereço não encontrado')).toBeTruthy();
  await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Ir para Hoje' }));
  expect(mockRoteador.replace).toHaveBeenCalledWith('/');
});
