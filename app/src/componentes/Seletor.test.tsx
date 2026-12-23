import { useState } from 'react';
import { AccessibilityInfo } from 'react-native';
import * as rn from '@testing-library/react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { Folha } from './Folha';
import { Seletor, type OpcaoSeletor } from './Seletor';

const { render, fireEvent, waitFor } = rn;

// Os mocks seguem app/src/tema/tema.test.ts: o tema lê o sistema e a preferência do armazenamento.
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

type Via = 'oral' | 'topica' | 'injetavel';

const opcoes: OpcaoSeletor<Via>[] = [
  { valor: 'oral', rotulo: 'Oral' },
  { valor: 'topica', rotulo: 'Tópica', apoio: 'Na pele' },
  { valor: 'injetavel', rotulo: 'Injetável' },
];

interface CasoProps {
  inicial?: Via | null;
  busca?: boolean;
  erro?: string;
  aoAlterar?: (valor: Via) => void;
}

// O pai guarda o valor, como nas telas: o Seletor não escolhe sozinho.
function Caso({ inicial = null, busca = false, erro, aoAlterar = () => undefined }: CasoProps) {
  const [valor, setValor] = useState<Via | null>(inicial);
  return (
    <Seletor
      rotulo="Via"
      opcoes={opcoes}
      valor={valor}
      busca={busca}
      erro={erro}
      aoAlterar={(novo) => {
        setValor(novo);
        aoAlterar(novo);
      }}
    />
  );
}

const gatilho = () => rn.screen.getByRole('combobox', { name: 'Via' });
const lista = () => rn.screen.getByLabelText('Opções de Via');

describe('Seletor', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('teclado: setas andam com volta, Home e End vão às pontas, Enter escolhe', async () => {
    const aoAlterar = jest.fn();
    await render(<Caso aoAlterar={aoAlterar} />);

    await fireEvent.press(gatilho());
    await fireEvent(lista(), 'keyDown', { key: 'ArrowDown' });
    await fireEvent(lista(), 'keyDown', { key: 'Enter' });
    expect(aoAlterar).toHaveBeenLastCalledWith('topica');

    await fireEvent.press(gatilho());
    await fireEvent(lista(), 'keyDown', { key: 'Home' });
    await fireEvent(lista(), 'keyDown', { key: 'ArrowUp' });
    await fireEvent(lista(), 'keyDown', { key: 'Enter' });
    expect(aoAlterar).toHaveBeenLastCalledWith('injetavel');

    await fireEvent.press(gatilho());
    await fireEvent(lista(), 'keyDown', { key: 'End' });
    await fireEvent(lista(), 'keyDown', { key: 'Enter' });
    expect(aoAlterar).toHaveBeenLastCalledWith('injetavel');

    await fireEvent.press(gatilho());
    await fireEvent(lista(), 'keyDown', { key: 'Home' });
    await fireEvent(lista(), 'keyDown', { key: 'Enter' });
    expect(aoAlterar).toHaveBeenLastCalledWith('oral');
  });

  it('teclado: Esc fica com o Modal, que fecha só a folha de cima', async () => {
    const aoAlterar = jest.fn();
    await render(<Caso aoAlterar={aoAlterar} />);
    await fireEvent.press(gatilho());
    const preventDefault = jest.fn();
    await fireEvent(lista(), 'keyDown', { key: 'Escape', preventDefault });
    expect(preventDefault).not.toHaveBeenCalled();
    expect(gatilho()).toHaveProp('accessibilityState', expect.objectContaining({ expanded: true }));
    await fireEvent(rn.screen.getByTestId('folha'), 'requestClose');
    expect(gatilho()).toHaveProp('accessibilityState', expect.objectContaining({ expanded: false }));
    expect(aoAlterar).not.toHaveBeenCalled();
  });

  it('fora: toque no fundo fecha a folha, toque dentro não fecha', async () => {
    const aoAlterar = jest.fn();
    await render(<Caso aoAlterar={aoAlterar} />);

    await fireEvent.press(gatilho());
    await fireEvent.press(lista());
    expect(rn.screen.getByLabelText('Opções de Via')).toBeTruthy();

    await fireEvent(rn.screen.getByTestId('fundo-folha', { includeHiddenElements: true }), 'responderRelease');
    expect(rn.screen.queryByLabelText('Opções de Via')).toBeNull();
    expect(aoAlterar).not.toHaveBeenCalled();
  });

  it('botão Android voltar fecha a folha sem mudar o valor', async () => {
    const aoAlterar = jest.fn();
    await render(<Caso aoAlterar={aoAlterar} />);

    await fireEvent.press(gatilho());
    await fireEvent(rn.screen.getByTestId('folha'), 'requestClose');

    expect(rn.screen.queryByLabelText('Opções de Via')).toBeNull();
    expect(aoAlterar).not.toHaveBeenCalled();
  });

  it('aria: combobox, listbox e option com aria-expanded e aria-selected', async () => {
    await render(<Caso inicial="topica" />);

    expect(gatilho()).not.toBeExpanded();
    await fireEvent.press(gatilho());
    expect(gatilho()).toBeExpanded();
    expect(gatilho()).toHaveProp('aria-controls', lista().props.nativeID);

    expect(rn.screen.getByRole('option', { name: 'Tópica. Na pele' })).toBeSelected();
    expect(rn.screen.getByRole('option', { name: 'Oral' })).not.toBeSelected();
  });

  it('aria: a folha tem o título como nome acessível e botão fechar com nome', async () => {
    await render(<Caso />);
    await fireEvent.press(gatilho());

    expect(rn.screen.getAllByLabelText('Via').some((no) => no.props.role === 'dialog')).toBe(true);
    expect(rn.screen.getByRole('button', { name: 'Fechar' })).toBeTruthy();
    await fireEvent.press(rn.screen.getByRole('button', { name: 'Fechar' }));
    expect(rn.screen.queryByLabelText('Opções de Via')).toBeNull();
  });

  it('aria: erro ligado ao gatilho por aria-describedby', async () => {
    await render(<Caso erro="Escolha a via." />);

    const alerta = rn.screen.getByRole('alert');
    expect(alerta).toHaveTextContent('Escolha a via.');
    expect(gatilho()).toHaveProp('aria-invalid', true);
    expect(gatilho()).toHaveProp('aria-describedby', alerta.props.nativeID);
  });

  it('nada vem escolhido: o gatilho mostra só a frase de escolha', async () => {
    await render(<Caso />);
    expect(gatilho()).toHaveTextContent('Escolha uma opção');
  });

  it('escolhida: fundo, peso e ícone marcado, sem depender só da cor', async () => {
    await render(<Caso inicial="topica" />);
    await fireEvent.press(gatilho());

    const escolhida = rn.screen.getByRole('option', { name: 'Tópica. Na pele' });
    expect(escolhida).toBeSelected();
    expect(rn.within(escolhida).getByTestId('icone-marcado', { includeHiddenElements: true })).toBeTruthy();
  });

  it('busca: ignora acento e maiúscula', async () => {
    await render(<Caso busca />);
    await fireEvent.press(gatilho());

    await fireEvent.changeText(rn.screen.getByLabelText('Buscar em Via'), 'TÓPICA');
    expect(rn.screen.getByRole('option', { name: 'Tópica. Na pele' })).toBeTruthy();
    expect(rn.screen.queryByRole('option', { name: 'Oral' })).toBeNull();

    await fireEvent.changeText(rn.screen.getByLabelText('Buscar em Via'), 'topica');
    expect(rn.screen.getByRole('option', { name: 'Tópica. Na pele' })).toBeTruthy();
  });

  it('busca: sem resultado mostra uma frase', async () => {
    await render(<Caso busca />);
    await fireEvent.press(gatilho());

    await fireEvent.changeText(rn.screen.getByLabelText('Buscar em Via'), 'zzz');
    expect(rn.screen.getByText('Nenhuma opção com esse nome.')).toBeTruthy();
    expect(rn.screen.queryByRole('option')).toBeNull();
  });

  it('busca: a opção ativa se anuncia por aria-activedescendant', async () => {
    await render(<Caso busca />);
    await fireEvent.press(gatilho());

    const campo = rn.screen.getByLabelText('Buscar em Via');
    await fireEvent(campo, 'keyPress', { nativeEvent: { key: 'ArrowDown' }, preventDefault: () => undefined });
    expect(campo).toHaveProp('aria-activedescendant', rn.screen.getByRole('option', { name: 'Tópica. Na pele' }).props.nativeID);
  });

  it('busca: Enter escolhe a opção ativa', async () => {
    const aoAlterar = jest.fn();
    await render(<Caso busca aoAlterar={aoAlterar} />);
    await fireEvent.press(gatilho());
    await fireEvent.changeText(rn.screen.getByLabelText('Buscar em Via'), 'inje');
    await fireEvent(rn.screen.getByLabelText('Buscar em Via'), 'submitEditing');
    expect(aoAlterar).toHaveBeenCalledWith('injetavel');
  });

  it('movimento reduzido: a folha abre sem animação', async () => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
    await render(<Caso />);
    await fireEvent.press(gatilho());

    await waitFor(() => expect(rn.screen.getByTestId('folha')).toHaveProp('animationType', 'none'));
  });

  it('movimento normal: a folha sobe de baixo', async () => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
    await render(<Caso />);
    await fireEvent.press(gatilho());

    await waitFor(() => expect(rn.screen.getByTestId('folha')).toHaveProp('animationType', 'slide'));
  });

  it('valor escolhido: o leitor de tela do Android ouve o valor, e não só o rótulo', async () => {
    await render(<Caso />);
    const texto = () => gatilho().props.accessibilityValue?.text;
    expect(texto()).toBe('Escolha uma opção');
    await fireEvent.press(gatilho());
    await fireEvent.press(rn.screen.getByRole('option', { name: 'Tópica. Na pele' }));
    expect(texto()).toBe('Tópica');
  });

  it('dentro de uma folha: a lista abre no fluxo, sem outra folha', async () => {
    const aoAlterar = jest.fn();
    await render(
      <Folha aberta titulo="Registrar dose" aoFechar={() => undefined}>
        <Caso aoAlterar={aoAlterar} />
      </Folha>,
    );
    await fireEvent.press(gatilho());
    expect(rn.screen.getAllByTestId('folha')).toHaveLength(1);
    await fireEvent.press(rn.screen.getByRole('option', { name: 'Oral' }));
    expect(aoAlterar).toHaveBeenCalledWith('oral');
    expect(rn.screen.queryByLabelText('Opções de Via')).toBeNull();
  });

  it('dentro de uma folha: Esc fecha a lista e não chega à folha', async () => {
    const aoFechar = jest.fn();
    await render(
      <Folha aberta titulo="Registrar dose" aoFechar={aoFechar}>
        <Caso />
      </Folha>,
    );
    await fireEvent.press(gatilho());
    const stopPropagation = jest.fn();
    await fireEvent(lista(), 'keyUp', { key: 'Escape', stopPropagation });
    expect(stopPropagation).toHaveBeenCalled();
    expect(rn.screen.queryByLabelText('Opções de Via')).toBeNull();
    expect(aoFechar).not.toHaveBeenCalled();
  });

  it('gatilho: Espaço e seta para baixo abrem, sem rolar a página', async () => {
    for (const key of [' ', 'ArrowDown']) {
      const tela = await render(<Caso />);
      const preventDefault = jest.fn();
      await fireEvent(gatilho(), 'keyDown', { key, preventDefault });
      expect(preventDefault).toHaveBeenCalled();
      expect(gatilho()).toBeExpanded();
      await tela.unmount();
    }
  });

  it('barra do sistema: o respiro de baixo soma a área segura', async () => {
    await render(
      <SafeAreaInsetsContext.Provider value={{ top: 0, right: 0, bottom: 48, left: 0 }}>
        <Folha aberta titulo="Registrar dose" aoFechar={() => undefined}>
          <Caso />
        </Folha>
      </SafeAreaInsetsContext.Provider>,
    );
    expect(rn.screen.getByLabelText('Registrar dose', { exact: true })).toBeTruthy();
    expect(JSON.stringify(rn.screen.toJSON())).toContain('"paddingBottom":72');
  });
});
