import { Platform } from 'react-native';
import { passosDosAvisos } from './avisos';

jest.mock('expo-router', () => ({ useFocusEffect: () => undefined }));
jest.mock('../push/registrar', () => ({ precisaInstalar: () => false }));

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)';
const IPAD = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14)';
const COMPUTADOR = 'Mozilla/5.0 (X11; Linux x86_64)';

describe('passosDosAvisos na web', () => {
  const navegador = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const janela = Object.getOwnPropertyDescriptor(globalThis, 'matchMedia');
  let sistema: jest.ReplaceProperty<typeof Platform.OS>;

  beforeEach(() => {
    sistema = jest.replaceProperty(Platform, 'OS', 'web');
  });
  afterEach(() => {
    sistema.restore();
    for (const [nome, antes] of [['navigator', navegador], ['matchMedia', janela]] as const) {
      if (antes) Object.defineProperty(globalThis, nome, antes);
      else Reflect.deleteProperty(globalThis, nome);
    }
  });

  it.each([
    ['iPhone instalado', IPHONE, true, 'Abra os Ajustes do aparelho.'],
    ['Android instalado', ANDROID, true, 'Abra as configurações do aparelho.'],
    ['Android no navegador', ANDROID, false, 'Toque no ícone ao lado do endereço, no alto da tela.'],
    ['computador', COMPUTADOR, false, 'Toque no ícone ao lado do endereço, no alto da tela.'],
    ['computador instalado', COMPUTADOR, true, 'Toque no ícone ao lado do endereço, no alto da tela.'],
    ['iPad instalado, que se diz Macintosh', IPAD, true, 'Abra os Ajustes do aparelho.'],
  ])('%s', (_caso, userAgent, instalada, primeiro) => {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent, maxTouchPoints: userAgent === COMPUTADOR ? 0 : 5 } });
    Object.defineProperty(globalThis, 'matchMedia', { configurable: true, value: () => ({ matches: instalada }) });
    expect(passosDosAvisos('negado')[0]).toBe(primeiro);
    expect(passosDosAvisos('ativo')).toEqual([]);
  });
});
