import * as React from 'react';
import { Platform } from 'react-native';
import * as rn from '@testing-library/react-native';
import { FolhaDaAparencia, FolhaDaSaida } from './Conta';

const mockSair = jest.fn();
const mockDefinir = jest.fn();
const mockFechar = jest.fn();
let mockPendentes: object[] = [];

jest.mock('../api/sessao', () => ({ sair: () => mockSair() }));
jest.mock('../api/fila', () => ({ usarFila: () => ({ pendentes: mockPendentes }) }));
jest.mock('../tema/tema', () => {
  const { tokens } = jest.requireActual('../tema/tokens');
  return {
    usarTema: () => ({ cores: tokens.cor.claro, escuro: false, preferencia: 'sistema', definir: mockDefinir }),
  };
});

const tocar = (papel: 'button' | 'radio', nome: string) => rn.fireEvent.press(rn.screen.getByRole(papel, { name: nome }));
const abrirSaida = async () => {
  await rn.render(<FolhaDaSaida aberta aoFechar={mockFechar} />);
};

beforeEach(() => {
  mockSair.mockReset().mockResolvedValue(undefined);
  mockDefinir.mockReset();
  mockFechar.mockReset();
  mockPendentes = [];
});

describe('Conta', () => {
  it('tema: mostra o atual e troca com um toque', async () => {
    await rn.render(<FolhaDaAparencia aberta aoFechar={mockFechar} />);
    expect(rn.screen.getByRole('radio', { name: 'Igual ao aparelho' })).toBeChecked();
    await tocar('radio', 'Escuro');
    expect(mockDefinir).toHaveBeenCalledWith('escuro');
  });

  it('sair: pede confirmação, e ficar não sai', async () => {
    await abrirSaida();
    expect(rn.screen.getByText(/para de receber os avisos/)).toBeTruthy();
    expect(rn.screen.queryByText(/não enviado/)).toBeNull();
    await tocar('button', 'Continuar na conta');
    expect(mockSair).not.toHaveBeenCalled();
    expect(mockFechar).toHaveBeenCalledTimes(1);
  });

  it('sair: toque duplo sai uma vez', async () => {
    mockSair.mockReturnValue(new Promise(() => undefined));
    await abrirSaida();
    const botao = rn.screen.getByRole('button', { name: 'Sair' });
    await rn.fireEvent.press(botao);
    await rn.fireEvent.press(botao);
    expect(mockSair).toHaveBeenCalledTimes(1);
    expect(rn.screen.getByRole('button', { name: 'Continuar na conta' })).toBeDisabled();
  });

  it('sair: o que o servidor já gravou não conta como não enviado', async () => {
    mockPendentes = [{ id: 'd1', gravado: true }];
    await abrirSaida();
    expect(rn.screen.queryByText(/não enviado/)).toBeNull();
  });

  it('sair na web com registro não enviado: avisa que ele será apagado', async () => {
    const sistema = jest.replaceProperty(Platform, 'OS', 'web');
    try {
      mockPendentes = [{}, {}];
      await abrirSaida();
      expect(rn.screen.getByText('2 registros não enviados serão apagados. Pode haver dose entre eles.')).toBeTruthy();
    } finally {
      sistema.restore();
    }
  });

  it('sair no aparelho com registro não enviado: diz que ele fica guardado', async () => {
    mockPendentes = [{}];
    await abrirSaida();
    expect(rn.screen.getByText('1 registro não enviado fica guardado neste aparelho até você entrar de novo. Pode ser uma dose.')).toBeTruthy();
  });

  it('sair que falha: diz que a conta segue aberta e deixa tentar de novo', async () => {
    mockSair.mockRejectedValueOnce(new Error('rede'));
    await abrirSaida();
    await tocar('button', 'Sair');
    expect(await rn.screen.findByText(/A conta continua aberta/)).toBeTruthy();
    await tocar('button', 'Sair');
    expect(mockSair).toHaveBeenCalledTimes(2);
  });
});
