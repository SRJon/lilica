import * as React from 'react';
import * as rn from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FalhaDaApi, SemRede } from '../api/cliente';
import { ProvedorDeRecado } from '../componentes/Recado';
import { DadosDoPaciente } from './DadosDoPaciente';

const mockPedir = jest.fn();
const mockExportar = jest.fn();
const mockEntregar = jest.fn();
const mockDescartar = jest.fn();
const mockIr = jest.fn();
let mockPapel = 'responsavel';
let mockFicha: object = {};
let mockPendentes: object[] = [];
let mockServidor: object = {};
const mockAoGravar = jest.fn();
const mockAtualizarEu = jest.fn();
const mockApagarCopia = jest.fn();

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    useRouter: () => ({ dismissTo: mockIr }),
    useFocusEffect: (efeito: () => undefined | (() => void)) => useEffect(() => efeito(), [efeito]),
  };
});
jest.mock('../api/cliente', () => ({
  ...jest.requireActual('../api/cliente'),
  pedir: (...args: unknown[]) => mockPedir(...args),
  usarPaciente: () => ({ id: 'pac-1', papel: mockPapel, fuso: 'America/Manaus' }),
}));
jest.mock('../api/consultas', () => ({
  usarFichaDoPaciente: () => ({ data: mockFicha, isPending: false, isError: false, isFetching: false, errorUpdateCount: 0, refetch: jest.fn() }),
  exportarPaciente: (...args: unknown[]) => mockExportar(...args),
}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(async () => null), setItem: jest.fn(async () => undefined) },
}));
jest.mock('../api/fila', () => ({ usarFila: () => ({ pendentes: mockPendentes, descartar: mockDescartar }) }));
jest.mock('../api/sessao', () => ({ atualizarEu: async () => mockAtualizarEu() }));
jest.mock('../arquivo/entregar', () => ({
  apagarCopia: () => mockApagarCopia(),
  entregarArquivo: (...args: unknown[]) => mockEntregar(...args),
}));

const FICHA = {
  id: 'pac-1',
  nome: 'Dona Lúcia',
  nascimento: '1940-05-10',
  alergias: 'Dipirona',
  fuso: 'America/Manaus',
  hora_resumo: '20:00',
};
let cliente: QueryClient;
const gravacoes = () => mockPedir.mock.calls.filter(([metodo]) => metodo === 'PUT').map(([, , corpo]) => corpo);

const arvore = () => (
  <QueryClientProvider client={cliente}>
    <ProvedorDeRecado>
      <DadosDoPaciente />
    </ProvedorDeRecado>
  </QueryClientProvider>
);
const tocar = (nome: string) => rn.fireEvent.press(rn.screen.getByRole('button', { name: nome }));
const escrever = (rotulo: string, texto: string) => rn.fireEvent.changeText(rn.screen.getByLabelText(rotulo), texto);
async function abrirApagar(nome = 'Dona Lúcia', senha = 'segredo-123') {
  await rn.render(arvore());
  await tocar('Apagar todos os dados');
  await escrever('Nome da pessoa cuidada', nome);
  await escrever('Sua senha', senha);
}

beforeEach(() => {
  cliente = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  mockPapel = 'responsavel';
  mockFicha = FICHA;
  mockPendentes = [];
  for (const falso of [mockPedir, mockExportar, mockEntregar, mockDescartar, mockIr]) falso.mockReset();
  for (const falso of [mockAoGravar, mockAtualizarEu, mockApagarCopia]) falso.mockReset();
  mockServidor = FICHA;
  mockAoGravar.mockImplementation(async (corpo: object) => ({ ...mockServidor, ...corpo }));
  mockPedir.mockImplementation(async (metodo: string, _rota: string, corpo: object) => {
    if (metodo === 'GET') return mockServidor;
    if (metodo === 'PUT') return mockAoGravar(corpo);
    return undefined;
  });
  mockEntregar.mockResolvedValue(undefined);
});

describe('DadosDoPaciente', () => {
  it('salvar: grava nome, alergias e hora do resumo, e preserva o resto', async () => {
    const guardar = jest.spyOn(cliente, 'setQueryData');
    await rn.render(arvore());
    await escrever('Nome', ' Lúcia Prado ');
    await escrever('Alergias', 'Dipirona e camarão');
    await escrever('Hora do resumo do dia', '19:30');
    await tocar('Salvar');
    expect(mockPedir).toHaveBeenCalledWith('PUT', '/api/pacientes/pac-1', {
      nome: 'Lúcia Prado',
      nascimento: '1940-05-10',
      alergias: 'Dipirona e camarão',
      fuso: 'America/Manaus',
      hora_resumo: '19:30',
    });
    expect(guardar).toHaveBeenCalledWith(['pac-1', 'ficha'], expect.objectContaining({ nome: 'Lúcia Prado' }));
    expect(rn.screen.getByText('Dados salvos')).toBeTruthy();
  });

  it('salvar: relê o servidor e não desfaz a alergia que outra pessoa anotou', async () => {
    mockServidor = { ...FICHA, alergias: 'Dipirona e penicilina' };
    await rn.render(arvore());
    await escrever('Nome', 'Lúcia Prado');
    await tocar('Salvar');
    expect(gravacoes()).toEqual([expect.objectContaining({ nome: 'Lúcia Prado', alergias: 'Dipirona e penicilina' })]);
  });

  it('salvar: se outra pessoa mudou o mesmo campo, mostra o valor dela antes de gravar', async () => {
    mockServidor = { ...FICHA, alergias: 'Dipirona e penicilina' };
    await rn.render(arvore());
    await escrever('Alergias', 'Dipirona e camarão');
    await tocar('Salvar');
    expect(gravacoes()).toEqual([]);
    expect(rn.screen.getByText('Outra pessoa mudou este campo. Junte o que faltar e salve de novo.')).toBeTruthy();
    expect(rn.screen.getByText('Dipirona e penicilina')).toBeTruthy();
    expect(rn.screen.getByLabelText('Alergias').props.value).toBe('Dipirona e camarão');
    await escrever('Alergias', 'Dipirona, penicilina e camarão');
    // Quem está juntando os textos ainda precisa ler o da outra pessoa.
    expect(rn.screen.getByText('Dipirona e penicilina')).toBeTruthy();
    await tocar('Salvar');
    expect(rn.screen.queryByText('Dipirona e penicilina')).toBeNull();
    expect(gravacoes()).toEqual([expect.objectContaining({ alergias: 'Dipirona, penicilina e camarão' })]);
  });

  it('salvar recusado: marca o campo que o servidor apontou', async () => {
    mockAoGravar.mockRejectedValue(new FalhaDaApi(422, 'entrada_invalida', 'alergias'));
    await rn.render(arvore());
    await escrever('Alergias', 'Camarão');
    await tocar('Salvar');
    expect(rn.screen.getByText('Confira este campo.')).toBeTruthy();
    expect(rn.screen.getByText('Não salvou')).toBeTruthy();
  });

  it('o tamanho conta caracteres inteiros, como o servidor', async () => {
    await rn.render(arvore());
    await escrever('Alergias', '🦐'.repeat(1500));
    await tocar('Salvar');
    expect(rn.screen.queryByText('Use até 2000 letras.')).toBeNull();
    expect(mockAoGravar).toHaveBeenCalledTimes(1);
  });

  it('salvar sem resposta: não afirma que não gravou', async () => {
    mockAoGravar.mockRejectedValue(new SemRede());
    await rn.render(arvore());
    await escrever('Alergias', 'Camarão');
    await tocar('Salvar');
    expect(rn.screen.getByText('Não deu para confirmar se salvou')).toBeTruthy();
    expect(rn.screen.queryByText('Não salvou')).toBeNull();
  });

  it('salvar: o que a pessoa escreve durante o envio continua na tela', async () => {
    let responder: (ficha: object) => void = () => undefined;
    mockAoGravar.mockReturnValue(new Promise((pronto) => (responder = pronto)));
    await rn.render(arvore());
    await escrever('Alergias', 'Camarão');
    await tocar('Salvar');
    await escrever('Alergias', 'Camarão e látex');
    await rn.act(async () => responder({ ...FICHA, alergias: 'Camarão' }));
    expect(gravacoes()).toHaveLength(1);
    expect(rn.screen.getByLabelText('Alergias').props.value).toBe('Camarão e látex');
    // O servidor agora tem o que esta própria tela gravou: não é mudança de outra pessoa.
    mockServidor = { ...FICHA, alergias: 'Camarão' };
    await tocar('Salvar');
    expect(gravacoes()).toHaveLength(2);
    expect(gravacoes()[1]).toMatchObject({ alergias: 'Camarão e látex' });
  });

  it('salvar: campo mexido durante o envio de outro ainda acusa a mudança alheia', async () => {
    let responder: () => void = () => undefined;
    mockAoGravar.mockImplementationOnce(
      (corpo: object) => new Promise((pronto) => (responder = () => pronto({ ...FICHA, ...corpo }))),
    );
    mockServidor = { ...FICHA, alergias: 'Dipirona e penicilina' };
    await rn.render(arvore());
    await escrever('Nome', 'Lúcia Prado');
    await tocar('Salvar');
    await escrever('Alergias', 'Dipirona e látex');
    await rn.act(async () => responder());
    mockServidor = { ...mockServidor, nome: 'Lúcia Prado' };
    await tocar('Salvar');
    expect(gravacoes()).toHaveLength(1);
    expect(rn.screen.getByText('Dipirona e penicilina')).toBeTruthy();
  });

  it('salvar: disputa nova em outro campo não esconde a primeira', async () => {
    mockServidor = { ...FICHA, alergias: 'Dipirona e penicilina' };
    await rn.render(arvore());
    await escrever('Nome', 'Lúcia Prado');
    await escrever('Alergias', 'Dipirona e camarão');
    await tocar('Salvar');
    mockServidor = { ...mockServidor, nome: 'Lúcia Montes' };
    await tocar('Salvar');
    expect(gravacoes()).toEqual([]);
    expect(rn.screen.getByText('Lúcia Montes')).toBeTruthy();
    expect(rn.screen.getByText('Dipirona e penicilina')).toBeTruthy();
  });

  it('nome vazio: mostra o erro e não envia', async () => {
    await rn.render(arvore());
    await escrever('Nome', '  ');
    await tocar('Salvar');
    expect(rn.screen.getByText('Escreva o nome.')).toBeTruthy();
    expect(mockPedir).not.toHaveBeenCalled();
  });

  it('salvar que falha: mantém o que foi escrito e avisa', async () => {
    mockPedir.mockRejectedValue(new SemRede());
    await rn.render(arvore());
    await escrever('Alergias', 'Camarão');
    await tocar('Salvar');
    expect(await rn.screen.findByText('Não salvou')).toBeTruthy();
    expect(rn.screen.getByLabelText('Alergias').props.value).toBe('Camarão');
  });

  it('exportar: entrega o arquivo com a data e sem o nome da pessoa', async () => {
    const dados = { gerado_em: '2026-12-23T02:00:00Z', tabelas: { pacientes: [{ nome: 'Dona Lúcia' }] } };
    mockExportar.mockResolvedValue(dados);
    await rn.render(arvore());
    await tocar('Exportar os dados');
    // 2h em UTC ainda é dia 22 em Manaus.
    expect(mockEntregar).toHaveBeenCalledWith('lilica-2026-12-22.json', JSON.stringify(dados, null, 2));
  });

  it('exportar que falha: avisa', async () => {
    mockExportar.mockRejectedValue(new SemRede());
    await rn.render(arvore());
    await tocar('Exportar os dados');
    expect(await rn.screen.findByText('Não exportou')).toBeTruthy();
    expect(mockEntregar).not.toHaveBeenCalled();
  });

  it('apagar: diz que não tem volta e cita o backup, pede senha e nome, e só sai na confirmação', async () => {
    mockPendentes = [
      { id: 'r-1', rota: '/api/pacientes/pac-1/registros' },
      { id: 'r-2', rota: '/api/pacientes/pac-2/registros' },
    ];
    await abrirApagar();
    expect(rn.screen.getByText(/não tem volta/)).toBeTruthy();
    expect(rn.screen.getByText(/até 30 dias/)).toBeTruthy();
    await tocar('Apagar para sempre');
    expect(mockPedir).toHaveBeenCalledWith('POST', '/api/pacientes/pac-1/apagar', { senha: 'segredo-123', nome: 'Dona Lúcia' }, 120_000);
    expect(await rn.screen.findByText('Os dados foram apagados.')).toBeTruthy();
    expect(mockDescartar.mock.calls).toEqual([['r-1']]);
    expect(mockIr).not.toHaveBeenCalled();
    cliente.setQueryData(['pac-1', 'registros'], ['dor']);
    cliente.setQueryData(['eu'], { pacientes: ['pac-1'] });
    expect(mockApagarCopia).not.toHaveBeenCalled();
    await tocar('Concluir');
    expect(mockIr).toHaveBeenCalledWith('/');
    expect(mockApagarCopia).toHaveBeenCalledTimes(1);
    expect(mockAtualizarEu).toHaveBeenCalledTimes(1);
    expect(cliente.getQueryData(['pac-1', 'registros'])).toBeUndefined();
    expect(cliente.getQueryState(['eu'])?.isInvalidated).toBe(true);
  });

  it('nome diferente: o botão explica o que falta e não envia', async () => {
    await abrirApagar('Dona Lucia', '');
    await tocar('Apagar para sempre');
    expect(rn.screen.getByText('Escreva igual ao cadastro: Dona Lúcia')).toBeTruthy();
    expect(rn.screen.getByText('Digite a sua senha.')).toBeTruthy();
    expect(mockPedir).not.toHaveBeenCalled();
  });

  it.each([
    [new FalhaDaApi(401, 'credencial_invalida'), 'A senha não confere. Nada foi apagado.'],
    [new FalhaDaApi(422, 'entrada_invalida', 'nome'), 'O nome não confere com o cadastro. Nada foi apagado.'],
    [new FalhaDaApi(429, 'muitas_tentativas'), 'Muitas tentativas. Espere alguns minutos. Nada foi apagado.'],
    [new FalhaDaApi(422, 'entrada_invalida', 'senha'), 'A senha não confere. Nada foi apagado.'],
    [new FalhaDaApi(404, 'nao_encontrado'), 'Não deu certo. Confira em Hoje se você ainda está na equipe.'],
    [new FalhaDaApi(500, 'erro_interno'), 'Não deu para confirmar se apagou. Confira em Hoje antes de tentar de novo.'],
    [new SemRede(), 'Não deu para confirmar se apagou. Confira em Hoje antes de tentar de novo.'],
  ])('apagar que falha com %s: diz o que aconteceu', async (falha, frase) => {
    mockPedir.mockRejectedValue(falha);
    await abrirApagar();
    await tocar('Apagar para sempre');
    expect(await rn.screen.findByText(frase)).toBeTruthy();
    expect(rn.screen.queryByText('Os dados foram apagados.')).toBeNull();
    expect(mockDescartar).not.toHaveBeenCalled();
  });

  it('apagar recusado pelo nome: relê a ficha, porque outra pessoa pode ter mudado o nome', async () => {
    mockPedir.mockRejectedValue(new FalhaDaApi(422, 'entrada_invalida', 'nome'));
    const reler = jest.spyOn(cliente, 'invalidateQueries');
    await abrirApagar();
    await tocar('Apagar para sempre');
    expect(reler).toHaveBeenCalledWith({ queryKey: ['pac-1', 'ficha'] });
  });

  it('apagar: fechar a folha esquece a senha', async () => {
    await abrirApagar();
    await tocar('Cancelar');
    await tocar('Apagar todos os dados');
    expect(rn.screen.getByLabelText('Sua senha').props.value).toBe('');
  });

  it('cuidadora: lê os dados, sem alterar, exportar nem apagar', async () => {
    mockPapel = 'cuidadora';
    await rn.render(arvore());
    expect(rn.screen.getByText('Dona Lúcia')).toBeTruthy();
    expect(rn.screen.getByText('Dipirona')).toBeTruthy();
    expect(rn.screen.getAllByRole('button').map((b) => b.props['aria-label'] ?? b.props.accessibilityLabel)).toEqual(['Voltar para Equipe']);
  });

  it('cuidadora: sem alergia anotada, a tela diz isso', async () => {
    mockPapel = 'cuidadora';
    mockFicha = { ...FICHA, alergias: ' ' };
    await rn.render(arvore());
    expect(rn.screen.getByText('Nenhuma anotada')).toBeTruthy();
  });
});
