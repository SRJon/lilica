import * as React from 'react';
import * as rn from '@testing-library/react-native';
import { PixelRatio, Platform } from 'react-native';
import { Caixa } from './Caixa';
import { Radio } from './Radio';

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

const opcoes = [
  { valor: 'oral', rotulo: 'Oral' },
  { valor: 'sublingual', rotulo: 'Sublingual' },
  { valor: 'injetavel', rotulo: 'Injetável', apoio: 'Com local da aplicação' },
  { valor: 'outra', rotulo: 'Outra' },
] as const;

const tecla = (key: string) => ({ key, preventDefault: jest.fn() });

describe('Radio', () => {
  it('papel e estado: grupo e itens têm role, e só a escolhida anuncia checked', async () => {
    await rn.render(<Radio rotulo="Via" opcoes={opcoes} valor="sublingual" aoAlterar={() => undefined} />);
    const grupo = rn.screen.getByLabelText('Via');
    expect(grupo.props.role ?? grupo.props.accessibilityRole).toBe('radiogroup');
    // Grupo acessível esconde as opções do leitor de tela no iPhone.
    expect(grupo.props.accessible).not.toBe(true);
    expect(rn.screen.getAllByRole('radio')).toHaveLength(4);
    expect(rn.screen.getByRole('radio', { name: 'Sublingual', checked: true })).toBeTruthy();
    expect(rn.screen.getByRole('radio', { name: 'Oral', checked: false })).toBeTruthy();
    expect(rn.screen.getByRole('radio', { name: 'Injetável. Com local da aplicação' })).toBeTruthy();
  });

  it('erro ligado: o grupo cita o erro, que é anunciado', async () => {
    await rn.render(<Radio rotulo="Via" opcoes={opcoes} valor={null} aoAlterar={() => undefined} erro="Escolha a via." />);
    const alerta = rn.screen.getByRole('alert');
    expect(alerta).toHaveTextContent('Escolha a via.');
    expect(rn.screen.getByLabelText('Via').props['aria-describedby']).toBe(alerta.props.nativeID);
  });

  it('papel e estado: sem escolha, nenhum item nasce marcado', async () => {
    await rn.render(<Radio rotulo="Via" opcoes={opcoes} valor={null} aoAlterar={() => undefined} />);
    expect(rn.screen.getAllByRole('radio', { checked: false })).toHaveLength(4);
    expect(rn.screen.queryByRole('radio', { checked: true })).toBeNull();
  });

  it('setas: seta para baixo e direita avançam, para cima e esquerda voltam, com volta nas pontas', async () => {
    const aoAlterar = jest.fn();
    await rn.render(<Radio rotulo="Via" opcoes={opcoes} valor="oral" aoAlterar={aoAlterar} />);
    await rn.fireEvent(rn.screen.getByRole('radio', { name: 'Oral' }), 'keyDown', tecla('ArrowRight'));
    expect(aoAlterar).toHaveBeenLastCalledWith('sublingual');
    await rn.fireEvent(rn.screen.getByRole('radio', { name: 'Oral' }), 'keyDown', tecla('ArrowDown'));
    expect(aoAlterar).toHaveBeenLastCalledWith('sublingual');
    await rn.fireEvent(rn.screen.getByRole('radio', { name: 'Oral' }), 'keyDown', tecla('ArrowLeft'));
    expect(aoAlterar).toHaveBeenLastCalledWith('outra');
    await rn.fireEvent(rn.screen.getByRole('radio', { name: 'Oral' }), 'keyDown', tecla('ArrowUp'));
    expect(aoAlterar).toHaveBeenLastCalledWith('outra');
    expect(aoAlterar).toHaveBeenCalledTimes(4);
  });

  it('setas: a tecla usada é cancelada para a página não rolar', async () => {
    const evento = tecla('ArrowDown');
    await rn.render(<Radio rotulo="Via" opcoes={opcoes} valor="oral" aoAlterar={() => undefined} />);
    await rn.fireEvent(rn.screen.getByRole('radio', { name: 'Oral' }), 'keyDown', evento);
    expect(evento.preventDefault).toHaveBeenCalled();
  });

  it('espaco: escolhe a opção focada', async () => {
    const aoAlterar = jest.fn();
    await rn.render(<Radio rotulo="Via" opcoes={opcoes} valor={null} aoAlterar={aoAlterar} />);
    await rn.fireEvent(rn.screen.getByRole('radio', { name: 'Outra' }), 'keyDown', tecla(' '));
    expect(aoAlterar).toHaveBeenCalledTimes(1);
    expect(aoAlterar).toHaveBeenCalledWith('outra');
  });

  it('um foco: só a opção escolhida entra na ordem do Tab', async () => {
    const web = jest.replaceProperty(Platform, 'OS', 'web');
    await rn.render(<Radio rotulo="Via" opcoes={opcoes} valor="injetavel" aoAlterar={() => undefined} />);
    expect(rn.screen.getByRole('radio', { name: 'Injetável. Com local da aplicação' })).toHaveProp('tabIndex', 0);
    expect(rn.screen.getByRole('radio', { name: 'Oral' })).toHaveProp('tabIndex', -1);
    expect(rn.screen.getByRole('radio', { name: 'Outra' })).toHaveProp('tabIndex', -1);
    web.restore();
  });

  it('um foco: sem escolha, a primeira opção é a da ordem do Tab', async () => {
    const web = jest.replaceProperty(Platform, 'OS', 'web');
    await rn.render(<Radio rotulo="Via" opcoes={opcoes} valor={null} aoAlterar={() => undefined} />);
    expect(rn.screen.getByRole('radio', { name: 'Oral' })).toHaveProp('tabIndex', 0);
    expect(rn.screen.getByRole('radio', { name: 'Sublingual' })).toHaveProp('tabIndex', -1);
    web.restore();
  });

  it('nativo: nenhuma opção sai do alcance do leitor de tela', async () => {
    await rn.render(<Radio rotulo="Via" opcoes={opcoes} valor="oral" aoAlterar={() => undefined} />);
    for (const opcao of rn.screen.getAllByRole('radio')) {
      expect(opcao.props.tabIndex).toBeUndefined();
      expect(opcao.props.focusable).not.toBe(false);
    }
  });

  it('atalho do navegador: seta com Alt, Ctrl ou Meta não escolhe', async () => {
    const aoAlterar = jest.fn();
    await rn.render(<Radio rotulo="Via" opcoes={opcoes} valor="oral" aoAlterar={aoAlterar} />);
    for (const extra of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }]) {
      const evento = { ...tecla('ArrowLeft'), ...extra };
      await rn.fireEvent(rn.screen.getByRole('radio', { name: 'Oral' }), 'keyDown', evento);
      expect(evento.preventDefault).not.toHaveBeenCalled();
    }
    expect(aoAlterar).not.toHaveBeenCalled();
  });

  it('colunas: caem com tela estreita e com texto ampliado', async () => {
    await rn.render(<Radio rotulo="Via" opcoes={opcoes} valor="oral" aoAlterar={() => undefined} />);
    const medir = (width: number) =>
      rn.fireEvent(rn.screen.getByLabelText('Via'), 'layout', { nativeEvent: { layout: { width } } });
    const oral = () => rn.screen.getByRole('radio', { name: 'Oral' });
    const escala = jest.spyOn(PixelRatio, 'getFontScale').mockReturnValue(1);
    await medir(327);
    await medir(328);
    expect(oral()).toHaveStyle({ width: 160 });
    await medir(200);
    expect(oral()).toHaveStyle({ width: 200 });
    escala.mockReturnValue(2);
    await medir(328);
    expect(oral()).toHaveStyle({ width: 328 });
    escala.mockRestore();
  });

  it('escolhida: o texto ganha peso 700 e a borda fica com a mesma espessura', async () => {
    await rn.render(<Radio rotulo="Via" opcoes={opcoes} valor="oral" aoAlterar={() => undefined} />);
    expect(rn.screen.getByRole('radio', { name: 'Oral' })).toHaveStyle({ borderWidth: 2 });
    expect(rn.screen.getByText('Oral')).toHaveStyle({ fontFamily: 'RedditSans_700Bold' });
    expect(rn.screen.getByRole('radio', { name: 'Sublingual' })).toHaveStyle({ borderWidth: 2 });
    expect(rn.screen.getByText('Sublingual')).toHaveStyle({ fontFamily: 'RedditSans_400Regular' });
  });

  it('com ícone: três colunas em 320 px, com o estado anunciado', async () => {
    jest.spyOn(PixelRatio, 'getFontScale').mockReturnValue(1);
    const aoAlterar = jest.fn();
    const opcoes = [
      { valor: 'refeicao', rotulo: 'Refeição', icone: 'refeicao' },
      { valor: 'dose', rotulo: 'Dose', icone: 'dose' },
      { valor: 'sinal_vital', rotulo: 'Sinal vital', icone: 'sinalVital' },
    ] as const;
    await rn.render(<Radio rotulo="Tipo de cuidado" opcoes={opcoes} valor="refeicao" aoAlterar={aoAlterar} colunas={3} />);
    await rn.fireEvent(rn.screen.getByLabelText('Tipo de cuidado'), 'layout', { nativeEvent: { layout: { width: 288 } } });
    expect(rn.screen.getByRole('radio', { name: 'Refeição' })).toBeChecked();
    expect(rn.screen.getByRole('radio', { name: 'Dose' })).toHaveStyle({ width: 94.66, flexGrow: 0 });
    // A sobra do arredondamento fica na última coluna, e não vira borda dobrada.
    expect(rn.screen.getByRole('radio', { name: 'Sinal vital' })).toHaveStyle({ flexGrow: 1 });
    expect(rn.screen.getByTestId('icone-sinalVital', { includeHiddenElements: true })).toBeTruthy();
    await rn.fireEvent.press(rn.screen.getByRole('radio', { name: 'Dose' }));
    expect(aoAlterar).toHaveBeenCalledWith('dose');
  });
});

describe('Caixa', () => {
  it('papel e estado: tem role de caixa e anuncia marcada', async () => {
    await rn.render(<Caixa rotulo="Em jejum" marcada aoAlterar={() => undefined} />);
    expect(rn.screen.getByRole('checkbox', { name: 'Em jejum', checked: true })).toBeTruthy();
  });

  it('espaco: marca e desmarca a caixa, uma vez por tecla', async () => {
    const aoAlterar = jest.fn();
    await rn.render(<Caixa rotulo="Em jejum" marcada={false} aoAlterar={aoAlterar} />);
    await rn.fireEvent(rn.screen.getByRole('checkbox', { name: 'Em jejum' }), 'keyDown', tecla(' '));
    expect(aoAlterar).toHaveBeenCalledTimes(1);
    expect(aoAlterar).toHaveBeenLastCalledWith(true);
  });

  it('espaco segurado: a repetição da tecla não alterna de novo', async () => {
    const aoAlterar = jest.fn();
    await rn.render(<Caixa rotulo="Em jejum" marcada={false} aoAlterar={aoAlterar} />);
    await rn.fireEvent(rn.screen.getByRole('checkbox', { name: 'Em jejum' }), 'keyDown', { ...tecla(' '), repeat: true });
    expect(aoAlterar).not.toHaveBeenCalled();
  });

  it('espaco: desmarca a caixa marcada', async () => {
    const aoAlterar = jest.fn();
    await rn.render(<Caixa rotulo="Em jejum" marcada aoAlterar={aoAlterar} />);
    await rn.fireEvent(rn.screen.getByRole('checkbox', { name: 'Em jejum' }), 'keyDown', tecla(' '));
    expect(aoAlterar).toHaveBeenLastCalledWith(false);
  });

  it('toque: alterna a caixa ao tocar na linha inteira', async () => {
    const aoAlterar = jest.fn();
    await rn.render(<Caixa rotulo="Em jejum" marcada={false} aoAlterar={aoAlterar} />);
    await rn.fireEvent.press(rn.screen.getByRole('checkbox', { name: 'Em jejum' }));
    expect(aoAlterar).toHaveBeenCalledWith(true);
  });
});
