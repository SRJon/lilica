import { Dimensions } from 'react-native';
import * as rn from '@testing-library/react-native';
import { Ficha } from '../componentes/Ficha';
import { Texto } from '../componentes/Texto';
import { tamanhoNaNavegacao } from './escala';
import { tokens } from './tokens';

jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({ __esModule: true, default: () => 'light' }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(async () => null), setItem: jest.fn(async () => undefined) },
}));

// Como no aparelho: a escala nova chega por evento, com a tela já montada.
const janela = Dimensions.get('window');
const comEscala = (fontScale: number) =>
  rn.act(async () => Dimensions.set({ window: { ...janela, fontScale }, screen: { ...janela, fontScale } }));
afterEach(() => comEscala(janela.fontScale));

const ladoDoValor = () => rn.screen.getByText('30 comprimidos').props.style.textAlign;

it('a escala muda com a tela montada: a ficha empilha a partir de 1,3, e volta', async () => {
  await comEscala(1);
  await rn.render(<Ficha pares={[{ rotulo: 'Embalagem', valor: '30 comprimidos' }]} />);
  for (const [escala, lado] of [[1.15, 'right'], [1.3, undefined], [2, undefined], [1, 'right']] as const) {
    await comEscala(escala);
    expect(ladoDoValor()).toBe(lado);
  }
});

it('só o rótulo da navegação para de crescer', async () => {
  await comEscala(2);
  await rn.render(
    <>
      <Texto papel="navegacao">Equipe</Texto>
      <Texto papel="base">Losartana</Texto>
    </>,
  );
  // O sistema multiplica por 2 o que sai daqui.
  expect(rn.screen.getByText('Equipe').props.style.fontSize * 2).toBeCloseTo(tokens.texto.navegacao.tamanho * 1.15);
  expect(rn.screen.getByText('Losartana')).toHaveStyle({ fontSize: tokens.texto.base.tamanho });
  await comEscala(1);
  expect(tamanhoNaNavegacao(15)).toBe(15);
});
