import { Pressable } from 'react-native';
import * as rn from '@testing-library/react-native';
import { ProvedorDeRecado, usarContaDosRecados, usarRecado, type MostraRecado, type TipoRecado } from './Recado';

jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({
  __esModule: true,
  default: () => 'light',
}));

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => undefined),
  },
}));

function Tela({ tipo }: { tipo?: TipoRecado }) {
  const mostraRecado = usarRecado();
  return <Pressable role="button" aria-label="Mostrar" onPress={() => mostraRecado('Texto do recado', tipo)} />;
}

describe('Recado', () => {
  it.each([
    ['sem tipo', undefined, 'marcado', 'ocorrencia'],
    ['atraso', 'atraso', 'ocorrencia', 'marcado'],
  ] as const)('%s: o ícone combina com o texto', async (_caso, tipo, certo, errado) => {
    await rn.render(
      <ProvedorDeRecado>
        <Tela tipo={tipo} />
      </ProvedorDeRecado>,
    );
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Mostrar' }));
    expect(rn.screen.getByText('Texto do recado')).toBeTruthy();
    expect(rn.screen.getByTestId(`icone-${certo}`, { includeHiddenElements: true })).toBeTruthy();
    expect(rn.screen.queryByTestId(`icone-${errado}`, { includeHiddenElements: true })).toBeNull();
  });
});

describe('fila de recados', () => {
  let mostra: MostraRecado;
  let trocarConta: (conta: string | undefined) => void;
  function Fonte() {
    mostra = usarRecado();
    trocarConta = usarContaDosRecados();
    return null;
  }
  beforeEach(async () => {
    jest.useFakeTimers();
    await rn.render(
      <ProvedorDeRecado>
        <Fonte />
      </ProvedorDeRecado>,
    );
  });
  afterEach(() => jest.useRealTimers());
  const passar = (ms: number) => rn.act(async () => void jest.advanceTimersByTime(ms));
  const dizer = (...recados: Parameters<MostraRecado>[]) => rn.act(async () => recados.forEach((recado) => mostra(...recado)));
  const naTela = () => rn.within(rn.screen.getByTestId('recado-regiao')).queryAllByText(/./).map(({ props }) => props.children);

  it('a falha fica o tempo inteiro dela, e o resultado seguinte espera', async () => {
    await dizer(['Losartana falhou', 'atraso'], ['Insulina salva']);
    expect(naTela()).toEqual(['Losartana falhou']);
    await passar(7999);
    expect(naTela()).toEqual(['Losartana falhou']);
    await passar(1);
    expect(naTela()).toEqual(['Insulina salva']);
    await passar(4500);
    expect(naTela()).toEqual([]);
  });

  it('com outro na espera, o que deu certo cede o lugar mais cedo, contado desde que apareceu', async () => {
    await dizer(['Insulina salva']);
    await passar(1500);
    await dizer(['Losartana falhou', 'atraso']);
    expect(naTela()).toEqual(['Insulina salva']);
    await passar(1000);
    expect(naTela()).toEqual(['Losartana falhou']);
  });

  it('já passou do mínimo: o novo entra na hora', async () => {
    await dizer(['Insulina salva']);
    await passar(3000);
    await dizer(['Losartana falhou', 'atraso']);
    await passar(0);
    expect(naTela()).toEqual(['Losartana falhou']);
  });

  it('fila cheia: o que deu certo há mais tempo sai, e nenhuma falha se perde', async () => {
    await dizer(['Falha 1', 'atraso'], ['Salvo 1'], ['Falha 2', 'atraso'], ['Salvo 2'], ['Falha 3', 'atraso'], ['Falha 4', 'atraso']);
    const vistos: unknown[] = [];
    for (let vez = 0; vez < 6; vez += 1) {
      vistos.push(...naTela());
      await passar(8000);
    }
    expect(vistos).toEqual(['Falha 1', 'Falha 2', 'Falha 3', 'Falha 4']);
  });

  it('o mesmo texto não entra duas vezes na espera', async () => {
    await dizer(['Falha 1', 'atraso'], ['Salvo'], ['Salvo'], ['Falha 1', 'atraso']);
    await passar(8000);
    expect(naTela()).toEqual(['Salvo']);
    await passar(4500);
    expect(naTela()).toEqual([]);
  });

  it('o andamento cede o lugar ao resultado na hora, e não entra na frente de uma falha', async () => {
    await dizer(['O envio continua', 'andamento']);
    await dizer(['Losartana falhou', 'atraso'], ['O envio continua', 'andamento'], ['Insulina salva']);
    expect(naTela()).toEqual(['Losartana falhou']);
    await passar(8000);
    expect(naTela()).toEqual(['Insulina salva']);
  });

  it('a mesma falha outra vez: o tempo recomeça, e ela volta a ser anunciada', async () => {
    await dizer(['Falha 1', 'atraso'], ['Salvo']);
    await passar(7000);
    const antes = rn.screen.getByText('Falha 1');
    await dizer(['Falha 1', 'atraso']);
    expect(rn.screen.getByText('Falha 1')).not.toBe(antes);
    await passar(7999);
    expect(naTela()).toEqual(['Falha 1']);
    await passar(1);
    expect(naTela()).toEqual(['Salvo']);
  });

  it('sair da conta tira o da tela e os da espera', async () => {
    await rn.act(async () => trocarConta('ana'));
    await dizer(['Falha 1', 'atraso'], ['Salvo']);
    await rn.act(async () => trocarConta(undefined));
    expect(naTela()).toEqual([]);
    await passar(8000);
    expect(naTela()).toEqual([]);
  });
});
