import { conferirPorParada, dentroDoPrazo, paradaDe, paradosDe, quandoParou, semRegistroDe, type Parada } from './parada';

jest.mock('@react-native-async-storage/async-storage', () => ({ __esModule: true, default: { getItem: jest.fn(), setItem: jest.fn() } }));

const PARADA: Parada = {
  id: 'pa-1',
  autor: { id: 'ana', nome: 'Ana' },
  parado_em: '2026-12-22T13:05:00Z',
  motivo: 'O tratamento acabou',
  desfazer_ate: '2026-12-23T13:05:00Z',
};
const fuso = 'America/Sao_Paulo';

describe('parada', () => {
  it.each([
    ['2026-12-22', 'às 10h05'],
    ['2026-12-23', 'ontem, às 10h05'],
    ['2026-12-28', 'em 22 de dezembro, às 10h05'],
  ])('quando parou, visto em %s', (hoje, frase) => {
    expect(quandoParou(PARADA, { fuso, hoje })).toBe(frase);
  });

  it('prazo: vale até o último instante, e não um segundo depois', () => {
    expect(dentroDoPrazo(PARADA, '2026-12-23T13:05:00Z')).toBe(true);
    expect(dentroDoPrazo(PARADA, '2026-12-23T13:05:01Z')).toBe(false);
  });

  it('servidor de antes: sem os campos, nada parado', () => {
    expect([paradosDe({}), paradosDe(undefined), paradaDe({}), semRegistroDe({}), conferirPorParada({} as Parameters<typeof conferirPorParada>[0])]).toEqual([[], [], null, [], false]);
  });
});
