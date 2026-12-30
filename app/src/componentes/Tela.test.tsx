import * as React from 'react';
import { Dimensions, Text } from 'react-native';
import * as rn from '@testing-library/react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { Botao } from './Botao';
import { DentroDasAbas } from './Navegacao';
import { ProvedorDeRecado } from './Recado';
import { Tela, type TelaProps } from './Tela';

let mockSairDoFoco: (() => void) | undefined;

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    useFocusEffect: (efeito: () => () => void) =>
      useEffect(() => {
        mockSairDoFoco = efeito();
      }, [efeito]),
  };
});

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

const original = Dimensions.get('window');
const largura = (width: number) =>
  rn.act(async () => Dimensions.set({ window: { ...original, width }, screen: { ...original, width } }));

function montar(props: Partial<TelaProps> = {}) {
  return rn.render(
    <SafeAreaInsetsContext.Provider value={{ top: 24, right: 0, bottom: 48, left: 0 }}>
      <ProvedorDeRecado>
        <Tela titulo="Remédios" acao={<Botao tipo="cheio" rotulo="Cadastrar remédio" aoTocar={() => undefined} />} {...props}>
          <Text>conteúdo</Text>
        </Tela>
      </ProvedorDeRecado>
    </SafeAreaInsetsContext.Provider>,
  );
}

describe('Tela', () => {
  afterEach(() => largura(original.width));

  it('celular: ação no rodapé, com o recado acima dela só enquanto a tela está em foco', async () => {
    await largura(360);
    await montar();
    const rodape = rn.screen.getByTestId('rodape');
    expect(rn.within(rodape).getByRole('button', { name: 'Cadastrar remédio' })).toBeTruthy();
    expect(rodape).toHaveStyle({ paddingBottom: 48 + 12 });
    await rn.fireEvent(rodape, 'layout', { nativeEvent: { layout: { height: 120 } } });
    expect(rn.screen.getByTestId('recado-camada')).toHaveStyle({ bottom: 120 + 8 });
    await rn.act(async () => mockSairDoFoco?.());
    expect(rn.screen.getByTestId('recado-camada')).toHaveStyle({ bottom: 48 + 8 });
  });

  it('computador: uma ação só, sem rodapé, na lista e no formulário', async () => {
    await largura(1440);
    for (const formulario of [false, true]) {
      const tela = await montar({ formulario });
      expect(rn.screen.queryByTestId('rodape')).toBeNull();
      expect(rn.screen.getAllByRole('button', { name: 'Cadastrar remédio' })).toHaveLength(1);
      await tela.unmount();
    }
  });

  it('computador: fora das abas o conteúdo fica no centro, e ao lado do menu, à esquerda', async () => {
    await largura(1440);
    const solta = await montar();
    expect(rn.screen.getByTestId('tela-conteudo')).toHaveStyle({ alignSelf: 'center' });
    await solta.unmount();
    await rn.render(
      <DentroDasAbas.Provider value>
        <Tela titulo="Hoje">
          <Text>conteúdo</Text>
        </Tela>
      </DentroDasAbas.Provider>,
    );
    expect(rn.screen.getByTestId('tela-conteudo')).not.toHaveStyle({ alignSelf: 'center' });
  });

  it('ao lado do título: no celular não vai para o rodapé, e desce sem espremer o título', async () => {
    await largura(320);
    await montar({ acao: undefined, aoLadoDoTitulo: <Botao rotulo="Editar" aoTocar={() => undefined} testID="editar" /> });
    expect(rn.screen.queryByTestId('rodape')).toBeNull();
    expect(rn.screen.getByTestId('editar').parent).toHaveStyle({ flexDirection: 'row', flexWrap: 'wrap' });
  });

  it('volta: diz para onde vai', async () => {
    const aoTocar = jest.fn();
    await montar({ volta: { rotulo: 'Remédios', aoTocar } });
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Voltar para Remédios' }));
    expect(aoTocar).toHaveBeenCalled();
  });
});
