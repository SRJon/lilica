import * as rn from '@testing-library/react-native';
import { Alergias } from './Alergias';

let mockConsulta: { data?: { alergias: string }; isError: boolean; fetchStatus: string };
jest.mock('../api/consultas', () => ({ usarFichaDoPaciente: () => mockConsulta }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(async () => null), setItem: jest.fn(async () => undefined) },
}));
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({ __esModule: true, default: () => 'light' }));

describe('alergias', () => {
  it.each([
    ['carregando', { isError: false, fetchStatus: 'fetching' }, 'Buscando as alergias.'],
    ['sem rede', { isError: false, fetchStatus: 'paused' }, 'Não deu para carregar as alergias. Confira a internet.'],
    ['com erro', { isError: true, fetchStatus: 'idle' }, 'Não deu para carregar as alergias. Confira a internet.'],
    ['com texto', { data: { alergias: ' Dipirona ' }, isError: false, fetchStatus: 'idle' }, 'Alergias: Dipirona'],
  ])('%s: a tela diz', async (_nome, consulta, frase) => {
    mockConsulta = consulta;
    await rn.render(<Alergias paciente="pac-1" />);
    expect(rn.screen.getByText(frase)).toBeTruthy();
  });

  it('sem alergia informada, nada aparece', async () => {
    mockConsulta = { data: { alergias: ' ' }, isError: false, fetchStatus: 'idle' };
    await rn.render(<Alergias paciente="pac-1" />);
    expect(rn.screen.queryByTestId('alergias')).toBeNull();
  });
});
