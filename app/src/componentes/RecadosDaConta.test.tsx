import { useEffect } from 'react';
import * as rn from '@testing-library/react-native';
import { type MostraRecado, ProvedorDeRecado, usarRecado } from './Recado';
import { RecadosDaConta } from './RecadosDaConta';

let mockSessao: { estado: string; eu?: { usuario: { id: string } } };
jest.mock('../api/sessao', () => ({ usarSessao: () => mockSessao }));
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({ __esModule: true, default: () => 'light' }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(async () => null), setItem: jest.fn(async () => undefined) },
}));

function Fala({ texto }: { texto: string }) {
  const mostra = usarRecado();
  // Uma vez só, como o toque da pessoa.
  useEffect(() => mostra(texto, 'atraso'), []);
  return null;
}
const tela = (texto: string) => (
  <ProvedorDeRecado>
    <RecadosDaConta />
    <Fala texto={texto} />
  </ProvedorDeRecado>
);
const BIA = { estado: 'dentro', eu: { usuario: { id: 'bia' } } };

it('sair da conta tira o recado da tela', async () => {
  mockSessao = BIA;
  await rn.render(tela('Losartana não salvou'));
  expect(rn.screen.getByText('Losartana não salvou')).toBeTruthy();
  mockSessao = { estado: 'fora' };
  await rn.screen.rerender(tela('Losartana não salvou'));
  expect(rn.screen.queryByText('Losartana não salvou')).toBeNull();
});

it('entrar na conta mantém o recado de antes', async () => {
  mockSessao = { estado: 'fora' };
  await rn.render(tela('Senha salva. Entre com ela.'));
  mockSessao = BIA;
  await rn.screen.rerender(tela('Senha salva. Entre com ela.'));
  expect(rn.screen.getByText('Senha salva. Entre com ela.')).toBeTruthy();
});

describe('resultado que chega depois', () => {
  const ANA = { estado: 'dentro', eu: { usuario: { id: 'ana' } } };
  const FORA = { estado: 'fora' };
  // O `mostra` que a tela tinha na mão quando a pessoa tocou em salvar.
  let mostra: MostraRecado;
  function Tela() {
    mostra = usarRecado();
    return null;
  }
  const app = () => (
    <ProvedorDeRecado>
      <RecadosDaConta />
      <Tela />
    </ProvedorDeRecado>
  );
  const contaVira = async (sessao: typeof mockSessao) => {
    mockSessao = sessao;
    await rn.screen.rerender(app());
  };
  const dizer = (quem: MostraRecado, ...recado: Parameters<MostraRecado>) => rn.act(async () => quem(...recado));

  it('o envio de uma pessoa não aparece na conta da seguinte, nem sem conta aberta', async () => {
    mockSessao = ANA;
    await rn.render(app());
    const daAna = mostra;
    await contaVira(FORA);
    await dizer(daAna, 'Losartana: dose dada');
    expect(rn.screen.queryByText('Losartana: dose dada')).toBeNull();
    await contaVira(BIA);
    await dizer(daAna, 'Losartana: dose dada');
    await dizer(daAna, 'Losartana não salvou', 'atraso');
    expect(rn.screen.getByTestId('recado-regiao')).toBeEmptyElement();
    await dizer(mostra, 'Dipirona: dose dada');
    expect(rn.screen.getByText('Dipirona: dose dada')).toBeTruthy();
  });

  it.each([
    'Losartana: dose guardada neste aparelho.',
    'Ainda não deu para enviar. O registro está guardado.',
    'O que você preencheu não foi salvo.',
  ])('sem conta aberta, "%s" não afirma se salvou', async (texto) => {
    mockSessao = ANA;
    await rn.render(app());
    const daAna = mostra;
    await contaVira(FORA);
    await dizer(daAna, texto, 'atraso');
    expect(rn.screen.getByText('Não deu para confirmar o último envio. Entre de novo e confira antes de repetir.')).toBeTruthy();
    expect(rn.screen.queryByText(/Losartana|guardad|não foi salv/)).toBeNull();
  });

  it('o texto sem remédio fica quando a mesma pessoa volta, e some com outra', async () => {
    for (const [seguinte, fica] of [[ANA, true], [BIA, false]] as const) {
      mockSessao = ANA;
      const tela = await rn.render(app());
      const daAna = mostra;
      await contaVira(FORA);
      await dizer(daAna, 'Losartana não salvou', 'atraso');
      expect(rn.screen.getByText('Não deu para confirmar o último envio. Entre de novo e confira antes de repetir.')).toBeTruthy();
      await contaVira(seguinte);
      expect(rn.screen.queryByText('Não deu para confirmar o último envio. Entre de novo e confira antes de repetir.') !== null).toBe(fica);
      await tela.unmount();
    }
  });

  it('o recado dito sem conta fica, mesmo com outra pessoa antes', async () => {
    mockSessao = ANA;
    await rn.render(app());
    await contaVira(FORA);
    await dizer(mostra, 'Senha salva. Entre com ela.');
    await contaVira(BIA);
    expect(rn.screen.getByText('Senha salva. Entre com ela.')).toBeTruthy();
  });
});
