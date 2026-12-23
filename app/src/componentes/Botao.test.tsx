import * as React from 'react';
import * as rn from '@testing-library/react-native';
import { Platform } from 'react-native';
import { Botao } from './Botao';
import { Texto } from './Texto';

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

describe('Botao', () => {
  it('papel de botao: tem role de botão e nome igual ao rótulo', async () => {
    const aoTocar = jest.fn();
    await rn.render(<Botao rotulo="Salvar" aoTocar={aoTocar} />);
    const botao = rn.screen.getByRole('button', { name: 'Salvar' });
    await rn.fireEvent.press(botao);
    expect(aoTocar).toHaveBeenCalledTimes(1);
  });

  it('ocupado: não chama aoTocar e anuncia o estado', async () => {
    const aoTocar = jest.fn();
    await rn.render(<Botao rotulo="Salvar" aoTocar={aoTocar} ocupado />);
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Salvar' }));
    expect(aoTocar).not.toHaveBeenCalled();
    expect(rn.screen.getByRole('button', { name: 'Salvar', busy: true })).toBeTruthy();
  });

  it('ocupado mantém o foco: não vira desabilitado', async () => {
    await rn.render(<Botao rotulo="Salvar" aoTocar={() => undefined} ocupado />);
    expect(rn.screen.queryByRole('button', { name: 'Salvar', disabled: true })).toBeNull();
  });

  it('desabilitado: não chama aoTocar', async () => {
    const aoTocar = jest.fn();
    await rn.render(<Botao rotulo="Salvar" aoTocar={aoTocar} desabilitado />);
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Salvar' }));
    expect(aoTocar).not.toHaveBeenCalled();
  });

  it('alvo: altura mínima de 48 px no contorno e 52 px no cheio', async () => {
    await rn.render(<Botao rotulo="Voltar" aoTocar={() => undefined} />);
    expect(rn.screen.getByRole('button', { name: 'Voltar' })).toHaveStyle({ minHeight: 48 });
    await rn.render(<Botao rotulo="Registrar" tipo="cheio" aoTocar={() => undefined} />);
    expect(rn.screen.getByRole('button', { name: 'Registrar' })).toHaveStyle({ minHeight: 52 });
  });

  it('icone decorativo: ícone ao lado de rótulo some para o leitor de tela', async () => {
    await rn.render(<Botao rotulo="Dose" icone="dose" aoTocar={() => undefined} />);
    expect(rn.isHiddenFromAccessibility(rn.screen.getByTestId('icone-dose', { includeHiddenElements: true }))).toBe(true);
    expect(rn.screen.getByRole('button', { name: 'Dose' })).toBeTruthy();
  });

  it('foco: contorno aparece com o teclado e não com o clique, só na web', async () => {
    const web = jest.replaceProperty(Platform, 'OS', 'web');
    const focar = (teclado: boolean) => ({ target: { matches: () => teclado } });
    await rn.render(<Botao rotulo="Salvar" aoTocar={() => undefined} />);
    const botao = () => rn.screen.getByRole('button', { name: 'Salvar' });
    await rn.fireEvent(botao(), 'focus', focar(false));
    expect(botao()).not.toHaveStyle({ outlineWidth: 3 });
    await rn.fireEvent(botao(), 'focus', focar(true));
    expect(botao()).toHaveStyle({ outlineWidth: 3 });
    await rn.fireEvent(botao(), 'blur');
    expect(botao()).not.toHaveStyle({ outlineWidth: 3 });
    web.restore();
  });

  it('rotulo longo quebra linha dentro do botão', async () => {
    await rn.render(<Botao rotulo="Voltar à prescrição anterior" icone="receita" aoTocar={() => undefined} />);
    expect(rn.screen.getByText('Voltar à prescrição anterior')).toHaveStyle({ flexShrink: 1 });
  });
});

describe('Texto', () => {
  it('titulo da tela e de seção têm papel de título', async () => {
    await rn.render(<><Texto papel="tela">Hoje</Texto><Texto papel="titulo">Doses</Texto><Texto papel="base">Ana</Texto></>);
    expect(rn.screen.getAllByRole('heading')).toHaveLength(2);
    expect(rn.screen.queryByRole('heading', { name: 'Ana' })).toBeNull();
  });

  it('forte usa a família de peso 700', async () => {
    await rn.render(<Texto papel="base" forte>14h</Texto>);
    expect(rn.screen.getByText('14h')).toHaveStyle({ fontFamily: 'RedditSans_700Bold', fontSize: 18 });
  });

  it('algarismo tabular em todos os papéis', async () => {
    const papeis = ['base', 'menor', 'titulo', 'tela', 'dado'] as const;
    await rn.render(<>{papeis.map((papel) => <Texto key={papel} papel={papel}>{papel}</Texto>)}</>);
    for (const papel of papeis) {
      expect(rn.screen.getByText(papel)).toHaveStyle({ fontVariant: ['tabular-nums'] });
    }
  });

  it('nomeAcessivel: o leitor ouve o nome completo, e a tela mostra só o rótulo', async () => {
    await rn.render(<Botao rotulo="Opções" nomeAcessivel="Opções de Célia" aoTocar={() => undefined} />);
    expect(rn.screen.getByRole('button', { name: 'Opções de Célia' })).toBeTruthy();
    expect(rn.screen.getByText('Opções')).toBeTruthy();
  });
});
