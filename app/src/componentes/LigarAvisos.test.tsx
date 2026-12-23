import * as React from 'react';
import * as rn from '@testing-library/react-native';
import { LigarAvisos } from './LigarAvisos';

const mockRoteador = { push: jest.fn() };
const mockSoltarToque = jest.fn();
const mockSoltarRegistro = jest.fn();
const mockLigarToque = jest.fn((_navegar: (rota: string) => void) => mockSoltarToque);
const mockManter = jest.fn(() => mockSoltarRegistro);

jest.mock('expo-router', () => ({ useRouter: () => mockRoteador }));
jest.mock('../push/abrir', () => ({ ligarToqueDoAviso: (navegar: (rota: string) => void) => mockLigarToque(navegar) }));
jest.mock('../push/registrar', () => ({ manterRegistro: () => mockManter() }));

describe('LigarAvisos', () => {
  it('liga uma vez, abre a rota do aviso tocado e desliga as duas ao sair', async () => {
    const tela = await rn.render(<LigarAvisos />);
    await tela.rerender(<LigarAvisos />);
    expect(mockLigarToque).toHaveBeenCalledTimes(1);
    expect(mockManter).toHaveBeenCalledTimes(1);
    mockLigarToque.mock.calls[0][0]('/linha-do-tempo');
    expect(mockRoteador.push).toHaveBeenCalledWith('/linha-do-tempo');
    await tela.unmount();
    expect(mockSoltarToque).toHaveBeenCalledTimes(1);
    expect(mockSoltarRegistro).toHaveBeenCalledTimes(1);
  });
});
