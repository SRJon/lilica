import * as React from 'react';
import * as rn from '@testing-library/react-native';
import { Navegacao } from './Navegacao';

let mockCaminho = '/';
jest.mock('expo-router', () => ({
  usePathname: () => mockCaminho,
  useFocusEffect: () => undefined,
  Link: ({ children }: { children: unknown }) => children,
}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(async () => null), setItem: jest.fn(async () => undefined) },
}));

describe('Navegacao', () => {
  it('quatro destinos, com Mais no lugar de Equipe', async () => {
    mockCaminho = '/mais';
    await rn.render(<Navegacao />);
    const destinos = rn.screen.getAllByRole('link');
    expect(destinos.map((d) => d.props['aria-label'] ?? d.props.accessibilityLabel)).toEqual(['Hoje', 'Linha do tempo', 'Remédios', 'Mais']);
    expect(rn.screen.getByRole('link', { name: 'Mais' })).toBeSelected();
  });
});
