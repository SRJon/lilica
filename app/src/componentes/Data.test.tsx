import { useState } from 'react';
import { Platform } from 'react-native';
import * as rn from '@testing-library/react-native';
import { instanteDe } from '../formato/tempo';
import { Data } from './Data';
import { Folha } from './Folha';
import { Hora } from './Hora';

const { render, fireEvent } = rn;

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

interface CasoDataProps {
  inicial?: string | null;
  hoje?: string;
  maximo?: string;
  aoAlterar?: (dia: string) => void;
}

// O pai guarda o valor, como nas telas: o componente não escolhe sozinho.
function CasoData({ inicial = null, hoje, maximo, aoAlterar = () => undefined }: CasoDataProps) {
  const [dia, setDia] = useState<string | null>(inicial);
  return (
    <Data
      rotulo="Data da dose"
      dia={dia}
      hoje={hoje}
      maximo={maximo}
      aoAlterar={(novo) => {
        setDia(novo);
        aoAlterar(novo);
      }}
    />
  );
}

function CasoHora({ inicial, aoAlterar = () => undefined }: { inicial: string; aoAlterar?: (hora: string) => void }) {
  const [hora, setHora] = useState(inicial);
  return (
    <Hora
      rotulo="Hora da dose"
      hora={hora}
      aoAlterar={(nova) => {
        setHora(nova);
        aoAlterar(nova);
      }}
    />
  );
}

const gatilho = () => rn.screen.getByRole('button', { name: /^Data da dose: / });
const celula = (rotulo: string) => rn.screen.getByRole('button', { name: rotulo });
// Com o Platform em web, só o dia com o cursor entra no Tab.
const comCursor = () =>
  rn.screen.getAllByRole('button').filter((no) => no.props.tabIndex === 0 && String(no.props.accessibilityLabel).includes(' de '));
const nomeDoCursor = () => comCursor()[0]?.props.accessibilityLabel;

describe('Data', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('setas: setas andam por dia e por semana, e passam de mês', async () => {
    jest.replaceProperty(Platform, 'OS', 'web');
    await render(<CasoData inicial="2026-12-22" hoje="2026-12-22" />);
    await fireEvent.press(gatilho());

    expect(nomeDoCursor()).toBe('22 de dezembro de 2026');
    await fireEvent(celula('22 de dezembro de 2026'), 'keyDown', { key: 'ArrowRight' });
    expect(nomeDoCursor()).toBe('23 de dezembro de 2026');
    await fireEvent(celula('23 de dezembro de 2026'), 'keyDown', { key: 'ArrowDown' });
    expect(nomeDoCursor()).toBe('30 de dezembro de 2026');
    await fireEvent(celula('30 de dezembro de 2026'), 'keyDown', { key: 'ArrowDown' });
    expect(rn.screen.getByText('Janeiro de 2027')).toBeTruthy();
    expect(nomeDoCursor()).toBe('6 de janeiro de 2027');
    await fireEvent(celula('6 de janeiro de 2027'), 'keyDown', { key: 'ArrowUp' });
    expect(nomeDoCursor()).toBe('30 de dezembro de 2026');
  });

  it('o nome do mês encolhe, e o botão do próximo mês não sai da folha', async () => {
    await render(<CasoData inicial="2026-12-22" hoje="2026-12-22" aoAlterar={jest.fn()} />);
    await fireEvent.press(gatilho());
    expect(rn.screen.getByText('Dezembro de 2026').parent).toHaveStyle({ flex: 1, minWidth: 0 });
  });

  it('futuro: dia depois do máximo fica desabilitado, e a seta não chega nele', async () => {
    const aoAlterar = jest.fn();
    jest.replaceProperty(Platform, 'OS', 'web');
    await render(<CasoData inicial="2026-12-22" hoje="2026-12-22" maximo="2026-12-22" aoAlterar={aoAlterar} />);
    await fireEvent.press(gatilho());

    expect(celula('23 de dezembro de 2026')).toBeDisabled();
    await fireEvent.press(celula('23 de dezembro de 2026'));
    expect(aoAlterar).not.toHaveBeenCalled();

    await fireEvent(celula('22 de dezembro de 2026'), 'keyDown', { key: 'ArrowRight' });
    expect(nomeDoCursor()).toBe('22 de dezembro de 2026');
    expect(rn.screen.getByRole('button', { name: 'Próximo mês' })).toBeDisabled();
  });

  it('escolhido: na web, aria-pressed marca o dia e aria-current marca hoje', async () => {
    jest.replaceProperty(Platform, 'OS', 'web');
    await render(<CasoData inicial="2026-12-10" hoje="2026-12-22" />);
    await fireEvent.press(gatilho());
    expect(celula('10 de dezembro de 2026')).toHaveProp('aria-pressed', true);
    expect(celula('22 de dezembro de 2026')).toHaveProp('aria-current', 'date');
  });

  it('escolhido: no Android, o dia sai como selecionado e hoje vai no nome', async () => {
    const aoAlterar = jest.fn();
    await render(<CasoData inicial="2026-12-10" hoje="2026-12-22" aoAlterar={aoAlterar} />);
    await fireEvent.press(gatilho());
    expect(celula('10 de dezembro de 2026')).toBeSelected();
    expect(celula('22 de dezembro de 2026, hoje')).not.toBeSelected();
    await fireEvent.press(celula('22 de dezembro de 2026, hoje'));
    expect(aoAlterar).toHaveBeenCalledWith('2026-12-22');
    expect(gatilho()).not.toBeExpanded();
    expect(gatilho()).toHaveTextContent('22 de dezembro de 2026');
  });

  it('dia guardado depois do máximo: o mês abre no máximo, com um dia no Tab', async () => {
    jest.replaceProperty(Platform, 'OS', 'web');
    await render(<CasoData inicial="2026-12-25" maximo="2026-12-22" />);
    await fireEvent.press(gatilho());
    expect(nomeDoCursor()).toBe('22 de dezembro de 2026');
  });

  it('fuso: o dia de hoje vem do paciente, e o instante segue o fuso dele, não o do aparelho', async () => {
    await render(<CasoData hoje="2026-12-22" />);
    await fireEvent.press(gatilho());
    expect(celula('22 de dezembro de 2026, hoje')).toBeTruthy();
    expect(instanteDe('2026-12-22', '09:30', 'America/Sao_Paulo')).toBe('2026-12-22T12:30:00Z');
    expect(instanteDe('2026-12-22', '09:30', 'America/New_York')).toBe('2026-12-22T14:30:00Z');
  });

  it('leitor de tela: o gatilho diz o rótulo e o dia escolhido', async () => {
    await render(<CasoData hoje="2026-12-22" />);
    expect(gatilho()).toHaveAccessibleName('Data da dose: Escolha uma data');
    await fireEvent.press(gatilho());
    await fireEvent.press(celula('21 de dezembro de 2026'));
    expect(gatilho()).toHaveAccessibleName('Data da dose: 21 de dezembro de 2026');
  });

  it('dentro de uma folha: o mês abre no fluxo, e Esc fecha só ele', async () => {
    const aoFechar = jest.fn();
    await render(
      <Folha aberta titulo="Registrar dose" aoFechar={aoFechar}>
        <CasoData inicial="2026-12-22" />
      </Folha>,
    );
    await fireEvent.press(gatilho());
    expect(rn.screen.getAllByTestId('folha')).toHaveLength(1);
    const stopPropagation = jest.fn();
    await fireEvent(celula('22 de dezembro de 2026'), 'keyUp', { key: 'Escape', stopPropagation });
    expect(stopPropagation).toHaveBeenCalled();
    expect(rn.screen.queryByText('Dezembro de 2026')).toBeNull();
    expect(aoFechar).not.toHaveBeenCalled();
  });

  it('botões do mês: trocam o mês sem passar do máximo', async () => {
    await render(<CasoData inicial="2026-10-31" maximo="2026-12-22" />);
    await fireEvent.press(gatilho());
    await fireEvent.press(rn.screen.getByRole('button', { name: 'Próximo mês' }));
    expect(rn.screen.getByText('Novembro de 2026')).toBeTruthy();
    await fireEvent.press(rn.screen.getByRole('button', { name: 'Próximo mês' }));
    expect(rn.screen.getByText('Dezembro de 2026')).toBeTruthy();
    expect(rn.screen.getByRole('button', { name: 'Próximo mês' })).toBeDisabled();
    await fireEvent.press(rn.screen.getByRole('button', { name: 'Mês anterior' }));
    expect(rn.screen.getByText('Novembro de 2026')).toBeTruthy();
  });

  it('sem dia, hoje e máximo a tela está errada: o componente avisa com erro claro', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(render(<CasoData />)).rejects.toThrow('Data sem dia, hoje ou máximo');
  });
});

describe('Hora', () => {
  const campo = () => rn.screen.getByLabelText('Hora da dose');
  const tocar = (name: string) => fireEvent.press(rn.screen.getByRole('button', { name }));

  it('relógio: hora, depois minutos, e a folha fecha com a hora no campo', async () => {
    const aoAlterar = jest.fn();
    await render(<CasoHora inicial="" aoAlterar={aoAlterar} />);
    await tocar('Hora da dose: escolher no relógio');
    await fireEvent.press(rn.screen.getByRole('radio', { name: '12h às 23h' }));
    await tocar('14 horas');
    expect(aoAlterar).not.toHaveBeenCalled();
    await tocar('30 minutos');
    expect(aoAlterar.mock.calls).toEqual([['14:30']]);
    expect(campo()).toHaveProp('value', '14:30');
    expect(rn.screen.queryByText('Quais minutos')).toBeNull();
  });

  it('relógio com hora: abre na metade dela, e fechar no meio não altera', async () => {
    const aoAlterar = jest.fn();
    await render(<CasoHora inicial="21:40" aoAlterar={aoAlterar} />);
    await tocar('Hora da dose: escolher no relógio');
    expect(rn.screen.getByRole('button', { name: 'Trocar os minutos: 40' })).toBeTruthy();
    await tocar('20 horas');
    await tocar('Fechar');
    expect(aoAlterar).not.toHaveBeenCalled();
    expect(campo()).toHaveProp('value', '21:40');
  });

  it('dentro de uma folha: o relógio abre no fluxo, e Esc fecha só ele', async () => {
    const aoFechar = jest.fn();
    await render(
      <Folha aberta titulo="Registrar dose" aoFechar={aoFechar}>
        <CasoHora inicial="08:00" />
      </Folha>,
    );
    await tocar('Hora da dose: escolher no relógio');
    expect(rn.screen.getAllByTestId('folha')).toHaveLength(1);
    const stopPropagation = jest.fn();
    await fireEvent(rn.screen.getByRole('button', { name: '8 horas' }), 'keyUp', { key: 'Escape', stopPropagation });
    expect(stopPropagation).toHaveBeenCalled();
    expect(rn.screen.queryByRole('button', { name: '8 horas' })).toBeNull();
    expect(aoFechar).not.toHaveBeenCalled();
  });

  it('só os números: os dois-pontos entram sozinhos', async () => {
    await render(<CasoHora inicial="" />);
    await fireEvent.changeText(campo(), '9');
    expect(campo()).toHaveProp('value', '09:');
    await fireEvent.changeText(campo(), '09:3');
    await fireEvent.changeText(campo(), '09:30');
    expect(campo()).toHaveProp('value', '09:30');
  });

  it('corrigir no meio: só entrega a hora quando ela fica completa', async () => {
    const aoAlterar = jest.fn();
    await render(<CasoHora inicial="14:30" aoAlterar={aoAlterar} />);
    await fireEvent.changeText(campo(), '1:30');
    expect(campo()).toHaveProp('value', '1:30');
    await fireEvent.changeText(campo(), '10:30');
    expect(aoAlterar.mock.calls).toEqual([[''], ['10:30']]);
  });

  it('colar 0930 por cima: entrega na hora, sem esperar a saída do campo', async () => {
    const aoAlterar = jest.fn();
    await render(<CasoHora inicial="14:30" aoAlterar={aoAlterar} />);
    await fireEvent.changeText(campo(), '0930');
    expect(aoAlterar.mock.calls).toEqual([['09:30']]);
  });

  it('colar texto que não é hora: fica visível, com o motivo, e não entrega hora', async () => {
    const aoAlterar = jest.fn();
    await render(<CasoHora inicial="" aoAlterar={aoAlterar} />);
    await fireEvent.changeText(campo(), '2:30 PM');
    await fireEvent(campo(), 'blur');
    expect(campo()).toHaveProp('value', '2:30 PM');
    expect(rn.screen.getByRole('alert')).toHaveTextContent(/Escreva a hora e os minutos/);
    expect(aoAlterar.mock.calls.every(([h]) => h === '')).toBe(true);
  });

  it('hora que não existe: acusa ainda na digitação', async () => {
    await render(<CasoHora inicial="" />);
    await fireEvent.changeText(campo(), '2');
    await fireEvent.changeText(campo(), '25');
    expect(rn.screen.getByRole('alert')).toHaveTextContent(/não existe/);
  });

  it('hora alterada por fora: entrar e sair do campo não traz a antiga de volta', async () => {
    const aoAlterar = jest.fn();
    await render(<Hora rotulo="Hora da dose" hora="08:00" aoAlterar={aoAlterar} />);
    for (const hora of ['10:00', '']) {
      await rn.screen.rerender(<Hora rotulo="Hora da dose" hora={hora} aoAlterar={aoAlterar} />);
      await fireEvent(rn.screen.getByLabelText('Hora da dose'), 'focus');
      await fireEvent(rn.screen.getByLabelText('Hora da dose'), 'blur');
      expect(rn.screen.getByLabelText('Hora da dose')).toHaveProp('value', hora);
    }
    expect(aoAlterar).not.toHaveBeenCalled();
  });

  it('digitada: 930 vira 09:30 ao sair do campo, e texto ilegível entrega vazio com o motivo', async () => {
    const aoAlterar = jest.fn();
    await render(<CasoHora inicial="08:00" aoAlterar={aoAlterar} />);
    await fireEvent.changeText(campo(), '930');
    await fireEvent(rn.screen.getByLabelText('Hora da dose'), 'blur');
    expect(aoAlterar).toHaveBeenLastCalledWith('09:30');
    expect(rn.screen.getByLabelText('Hora da dose')).toHaveProp('value', '09:30');

    await fireEvent.changeText(rn.screen.getByLabelText('Hora da dose'), '093');
    expect(aoAlterar).toHaveBeenLastCalledWith('');
    expect(rn.screen.queryByText(/Escreva a hora e os minutos/)).toBeNull();
    await fireEvent(rn.screen.getByLabelText('Hora da dose'), 'blur');
    expect(rn.screen.getByRole('alert')).toHaveTextContent(/Escreva a hora e os minutos/);
  });
});
