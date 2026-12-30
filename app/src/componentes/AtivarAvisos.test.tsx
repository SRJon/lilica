import * as React from 'react';
import * as rn from '@testing-library/react-native';
import { AppState } from 'react-native';
import { AtivarAvisos } from './AtivarAvisos';
import { usarAvisos } from './avisos';

const mockSituacao = jest.fn();
const mockRegistrar = jest.fn();
const mockDesligar = jest.fn();
const mockRetomar = jest.fn();
let mockInstalar = false;

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return { useFocusEffect: (efeito: () => () => void) => useEffect(efeito, [efeito]) };
});
jest.mock('../push/registrar', () => ({
  situacaoDosAvisos: () => mockSituacao(),
  registrarAparelho: () => mockRegistrar(),
  desligarAparelho: () => mockDesligar(),
  retomarRegistro: () => mockRetomar(),
  precisaInstalar: () => mockInstalar,
}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(async () => null), setItem: jest.fn(async () => undefined) },
}));

function Secao() {
  return <AtivarAvisos avisos={usarAvisos()} />;
}

const tocar = (nome: string) => rn.fireEvent.press(rn.screen.getByRole('button', { name: nome }));

let voltar: () => Promise<void>;

beforeEach(() => {
  for (const falso of [mockSituacao, mockRegistrar, mockDesligar, mockRetomar]) falso.mockReset();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_nome, ouvinte) => {
    voltar = async () => rn.act(async () => (ouvinte as (estado: string) => void)('active'));
    return { remove: jest.fn() } as never;
  });
  mockInstalar = false;
});

describe('AtivarAvisos', () => {
  it('sem permissão: só pede depois do toque', async () => {
    mockSituacao.mockResolvedValueOnce('pedir').mockResolvedValue('ativo');
    mockRegistrar.mockResolvedValue('ativo');
    await rn.render(<Secao />);
    expect(mockRegistrar).not.toHaveBeenCalled();
    await tocar('Ligar avisos');
    expect(mockRegistrar).toHaveBeenCalledTimes(1);
    expect(rn.screen.getByText('Este aparelho recebe os avisos.')).toBeTruthy();
  });

  it('permissão dada sem registro: tenta registrar, e só diz que recebe se der certo', async () => {
    mockSituacao.mockResolvedValue('pendente');
    let responder: () => void = () => undefined;
    mockRetomar.mockReturnValueOnce(new Promise<void>((pronto) => (responder = pronto)));
    mockRegistrar.mockResolvedValue('ativo');
    await rn.render(<Secao />);
    expect(rn.screen.getByText('Conferindo os avisos deste aparelho.')).toBeTruthy();
    expect(rn.screen.queryByRole('button')).toBeNull();
    await rn.act(async () => responder());
    expect(rn.screen.getByText('Este aparelho ainda não recebe os avisos. O app continua tentando.')).toBeTruthy();
    mockSituacao.mockResolvedValue('ativo');
    await tocar('Ligar avisos');
    expect(rn.screen.getByText('Este aparelho recebe os avisos.')).toBeTruthy();
  });

  it('ligado: desliga com um toque', async () => {
    mockSituacao.mockResolvedValueOnce('ativo').mockResolvedValue('desligado');
    mockDesligar.mockResolvedValue(undefined);
    await rn.render(<Secao />);
    await tocar('Desligar avisos neste aparelho');
    expect(mockDesligar).toHaveBeenCalledTimes(1);
    expect(rn.screen.getByRole('button', { name: 'Ligar avisos' })).toBeTruthy();
  });

  it('desligar que falha: diz que os avisos continuam', async () => {
    mockSituacao.mockResolvedValue('ativo');
    mockDesligar.mockRejectedValue(new Error('rede'));
    await rn.render(<Secao />);
    await tocar('Desligar avisos neste aparelho');
    expect(rn.screen.getByText('Não deu para desligar. Este aparelho ainda recebe os avisos.')).toBeTruthy();
  });

  it('ativar que falha: diz que não ativou', async () => {
    mockSituacao.mockResolvedValueOnce('pedir').mockResolvedValue('pendente');
    mockRegistrar.mockResolvedValue('indisponivel');
    await rn.render(<Secao />);
    await tocar('Ligar avisos');
    expect(rn.screen.getByText('Não deu para ligar agora. Confira a internet e tente de novo.')).toBeTruthy();
    expect(rn.screen.queryByText('Este aparelho recebe os avisos.')).toBeNull();
    expect(rn.screen.getByRole('button', { name: 'Ligar avisos' })).toBeTruthy();
  });

  it('pergunta dispensada: diz o que fazer', async () => {
    mockSituacao.mockResolvedValue('pedir');
    mockRegistrar.mockResolvedValue('negado');
    await rn.render(<Secao />);
    await tocar('Ligar avisos');
    expect(rn.screen.getByText('Falta a sua permissão. Toque em Ligar avisos e escolha Permitir.')).toBeTruthy();
  });

  it('volta das configurações com a permissão dada: a mensagem antiga sai', async () => {
    mockSituacao.mockResolvedValue('pedir');
    mockRegistrar.mockResolvedValue('negado');
    await rn.render(<Secao />);
    await tocar('Ligar avisos');
    await voltar();
    // Mesma situação: a volta do próprio diálogo não pode apagar a mensagem.
    expect(rn.screen.getByText(/Falta a sua permissão/)).toBeTruthy();
    mockSituacao.mockResolvedValue('ativo');
    await voltar();
    expect(rn.screen.getByText('Este aparelho recebe os avisos.')).toBeTruthy();
    expect(rn.screen.queryByText(/Falta a sua permissão/)).toBeNull();
  });

  it('volta com rede depois de ativar sem rede: a mensagem antiga sai', async () => {
    mockSituacao.mockResolvedValueOnce('pedir').mockResolvedValue('pendente');
    mockRegistrar.mockResolvedValue('indisponivel');
    await rn.render(<Secao />);
    await tocar('Ligar avisos');
    mockRetomar.mockImplementation(async () => void mockSituacao.mockResolvedValue('ativo'));
    await voltar();
    expect(rn.screen.getByText('Este aparelho recebe os avisos.')).toBeTruthy();
    expect(rn.screen.queryByText(/Não deu para ligar/)).toBeNull();
  });

  it('a conferência nunca usa o registro do toque, e não executa com Parar em curso', async () => {
    mockSituacao.mockResolvedValue('ativo');
    let terminar: () => void = () => undefined;
    mockDesligar.mockReturnValue(new Promise<void>((pronto) => (terminar = pronto)));
    await rn.render(<Secao />);
    await tocar('Desligar avisos neste aparelho');
    mockSituacao.mockClear().mockResolvedValue('pendente');
    await voltar();
    expect(mockSituacao).not.toHaveBeenCalled();
    mockSituacao.mockResolvedValue('desligado');
    await rn.act(async () => terminar());
    expect(mockRetomar).not.toHaveBeenCalled();
    expect(mockRegistrar).not.toHaveBeenCalled();
    expect(rn.screen.getByRole('button', { name: 'Ligar avisos' })).toBeTruthy();
  });

  it('conferência que estava no ar não troca o resultado do toque', async () => {
    mockSituacao.mockResolvedValueOnce('ativo');
    await rn.render(<Secao />);
    let responder: (situacao: string) => void = () => undefined;
    mockSituacao.mockReturnValueOnce(new Promise((pronto) => (responder = pronto))).mockResolvedValue('desligado');
    await voltar();
    mockDesligar.mockResolvedValue(undefined);
    await tocar('Desligar avisos neste aparelho');
    await rn.act(async () => responder('pendente'));
    expect(mockRetomar).not.toHaveBeenCalled();
    expect(rn.screen.getByText(/Receba aqui/)).toBeTruthy();
  });

  it('bloqueado de vez no toque: só a frase de bloqueio', async () => {
    mockSituacao.mockResolvedValueOnce('pedir').mockResolvedValue('negado');
    mockRegistrar.mockResolvedValue('negado');
    await rn.render(<Secao />);
    await tocar('Ligar avisos');
    expect(rn.screen.getByText(/estão bloqueados/)).toBeTruthy();
    expect(rn.screen.queryByText(/Falta a sua permissão/)).toBeNull();
  });

  it('bloqueado: diz como liberar em passos, sem botão que não funciona', async () => {
    mockSituacao.mockResolvedValue('negado');
    await rn.render(<Secao />);
    expect(rn.screen.getByText(/estão bloqueados/)).toBeTruthy();
    expect(rn.screen.getByText('1. Abra as configurações do aparelho.')).toBeTruthy();
    expect(rn.screen.getByText('3. Toque em Notificações e ligue.')).toBeTruthy();
    expect(rn.screen.queryByRole('button')).toBeNull();
  });

  it('iPhone sem instalar: ensina a instalar em passos', async () => {
    mockSituacao.mockResolvedValue('indisponivel');
    mockInstalar = true;
    await rn.render(<Secao />);
    expect(rn.screen.getByText('2. Escolha Adicionar à Tela de Início.')).toBeTruthy();
  });

  it('indisponível: diz que não recebe, sem botão', async () => {
    mockSituacao.mockResolvedValue('indisponivel');
    await rn.render(<Secao />);
    expect(rn.screen.getByText('Este aparelho não recebe avisos. Abra a Lilica para ver as doses.')).toBeTruthy();
    expect(rn.screen.queryByRole('button')).toBeNull();
  });
});
