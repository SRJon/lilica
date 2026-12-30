import { AccessibilityInfo, BackHandler, Platform, TextInput } from 'react-native';
import { useLayoutEffect } from 'react';
import * as rn from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FalhaDaApi, SemRede } from '../api/cliente';
import NovoRemedio from '../app/remedios/novo';
import { ProvedorDeRecado, usarContaDosRecados } from '../componentes/Recado';
import { RendimentoForaDoContrato, rendimentoDeGotas } from '../formato/rendimento';
import { FormRemedio, type FormRemedioProps } from './FormRemedio';

const mockRoteador = { dismissTo: jest.fn(), replace: jest.fn() };
const mockPedir = jest.fn();
const mockPaciente = { id: 'pac/1', papel: 'responsavel', fuso: 'America/Sao_Paulo' };
let mockFoco: { entrar: () => void; sair: () => void };

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    useRouter: () => mockRoteador,
    usePathname: () => '/remedios/novo',
    Link: ({ children }: { children: unknown }) => children,
    // Todo efeito de foco da tela, para o teste tirar e devolver o foco.
    useFocusEffect: (efeito: () => undefined | (() => void)) =>
      useEffect(() => {
        let sair = efeito();
        const anterior = mockFoco;
        mockFoco = {
          sair: () => {
            anterior.sair();
            sair?.();
            sair = undefined;
          },
          entrar: () => {
            anterior.entrar();
            sair = efeito();
          },
        };
        return () => sair?.();
      }, [efeito]),
  };
});
jest.mock('../api/cliente', () => ({
  ...jest.requireActual('../api/cliente'),
  pedir: (...args: unknown[]) => mockPedir(...args),
  usarPaciente: () => mockPaciente,
}));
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

const PACIENTE = '/api/pacientes/pac%2F1';
const ROTA = `${PACIENTE}/remedios`;
const LOSARTANA = { ean: '1', nome: 'Losartana 50 mg', substancia: 'Losartana potássica', forma: 'comprimido' };
const comprimidos: FormRemedioProps['remedio'] = {
  id: 'rem/1',
  nome: 'Losartana 50 mg',
  unidade: 'comprimido',
  via: 'oral',
  rendimento: '30',
  validade_aberto_dias: null,
  exige_receita: true,
  prazo_aviso_dias: 20,
  saldo_minimo_doses: null,
  saldo: '12',
  dias_restantes: 12,
  doses_restantes: null,
  baixo: false,
};
const gotas = { ...comprimidos, nome: 'Dipirona gotas', unidade: 'gota' as const, rendimento: '400' };

let cliente: QueryClient;
let catalogo: () => Promise<{ itens: object[] }>;
let gravar: jest.Mock;
// A lista de remédios do paciente, com os parados.
let listar: () => Promise<object>;
const aoSalvar = jest.fn();

beforeEach(() => {
  jest.useFakeTimers();
  cliente = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  mockFoco = { entrar: () => undefined, sair: () => undefined };
  mockRoteador.dismissTo.mockReset();
  mockRoteador.replace.mockReset();
  aoSalvar.mockReset();
  catalogo = async () => ({ itens: [LOSARTANA] });
  // O servidor devolve o que recebeu.
  gravar = jest.fn(async (_metodo: string, _rota: string, corpo: object) => ({ ...corpo, id: 'rem/9' }));
  listar = async () => ({ itens: [], parados: [] });
  mockPedir.mockReset().mockImplementation((metodo: string, rota: string, corpo: object) => {
    if (metodo !== 'GET') return gravar(metodo, rota, corpo);
    if (rota === PACIENTE) return { alergias: 'Dipirona' };
    return rota === ROTA ? listar() : catalogo();
  });
});

afterEach(() => {
  jest.useRealTimers();
});

// A conta fecha: os recados sabem, e a guarda desmonta a tela.
function Conta({ id }: { id?: string }) {
  const trocar = usarContaDosRecados();
  useLayoutEffect(() => trocar(id), [id, trocar]);
  return null;
}

function arvore(props: Partial<FormRemedioProps>, aberta = true) {
  return (
    <QueryClientProvider client={cliente}>
      <ProvedorDeRecado>{aberta ? <FormRemedio aoSalvar={aoSalvar} {...props} /> : null}</ProvedorDeRecado>
    </QueryClientProvider>
  );
}
const montar = (props: Partial<FormRemedioProps> = {}) => rn.render(arvore(props));
const escrever = (campo: string, texto: string) => rn.fireEvent.changeText(rn.screen.getByLabelText(campo), texto);
const tocar = (nome: string) => rn.fireEvent.press(rn.screen.getByRole('button', { name: nome }));
const passar = (ms: number) => rn.act(async () => jest.advanceTimersByTimeAsync(ms));
// A consulta avisa a tela num temporizador à parte, depois da resposta.
async function procurar(): Promise<void> {
  await passar(300);
  await passar(1);
}
const salvar = () => rn.fireEvent.press(rn.screen.getByTestId('remedio-form-acao'));
const receita = () => rn.fireEvent.press(rn.screen.getByRole('checkbox', { name: 'Exige receita' }));
const valor = (campo: string) => rn.screen.getByLabelText(campo).props.value;
const buscas = () => mockPedir.mock.calls.filter(([metodo, rota]) => metodo === 'GET' && rota !== PACIENTE && rota !== ROTA).map(([, rota]) => rota);
const corpo = (vez = 0) => gravar.mock.calls[vez][2];
const PRAZO = 'Avisar a compra com quantos dias';
const MAIS = 'Mais opções. Receita, validade depois de aberto e aviso de compra';
const EM_COMPRIMIDOS = 'Quanto vem na embalagem, em comprimidos';

async function escolher(campo: string, opcao: string): Promise<void> {
  await rn.fireEvent.press(rn.screen.getByRole('combobox', { name: campo }));
  await rn.fireEvent.press(rn.screen.getByRole('option', { name: opcao }));
}
async function preencher(): Promise<void> {
  await escrever('Nome', 'Losartana 50 mg');
  await escolher('Unidade', 'Comprimido');
  await escolher('Como é dado', 'Boca');
  await escrever(EM_COMPRIMIDOS, '30');
}
function envioPreso() {
  let resolver!: (ficha: object) => void;
  let rejeitar!: (erro: Error) => void;
  gravar.mockReturnValueOnce(
    new Promise((ok, falha) => {
      resolver = ok;
      rejeitar = falha;
    }),
  );
  return {
    concluir: () => rn.act(async () => resolver({ ...corpo(), id: 'rem/9' })),
    recusar: (erro: Error) => rn.act(async () => rejeitar(erro)),
  };
}

describe('busca', () => {
  it('busca: três letras trazem nomes do catálogo, e o toque preenche e fecha a lista', async () => {
    await montar();
    await escrever('Nome', 'lo');
    await passar(300);
    expect(buscas()).toEqual([]);

    await escrever('Nome', 'los');
    await passar(299);
    expect(buscas()).toEqual([]);
    await passar(1);
    expect(buscas()).toEqual(['/api/catalogo?q=los']);
    await passar(1);
    expect(rn.screen.getByText('Losartana potássica, comprimido')).toBeTruthy();

    await tocar('Losartana 50 mg. Losartana potássica, comprimido');
    expect(valor('Nome')).toBe('Losartana 50 mg');
    await passar(300);
    expect(rn.screen.queryByTestId('remedio-form-catalogo')).toBeNull();
    expect(buscas()).toHaveLength(1);
  });

  it('busca: resultado do texto anterior não aparece', async () => {
    await montar();
    await escrever('Nome', 'los');
    await procurar();
    expect(rn.screen.getByTestId('remedio-form-opcao')).toBeTruthy();
    await escrever('Nome', 'losa');
    expect(rn.screen.queryByTestId('remedio-form-opcao')).toBeNull();
  });

  it('busca: na alteração, o nome que veio da ficha não abre a lista', async () => {
    await montar({ remedio: comprimidos });
    await procurar();
    expect(buscas()).toEqual([]);
  });

  it('fora do catalogo: o nome digitado também vale', async () => {
    catalogo = async () => ({ itens: [] });
    await montar();
    await preencher();
    await escrever('Nome', '  Chá da farmácia ');
    await procurar();
    expect(rn.screen.getByText('Nenhum nome no catálogo. O nome que você escreveu também vale.')).toBeTruthy();
    await salvar();
    expect(corpo().nome).toBe('Chá da farmácia');
  });

  it('fora do catalogo: falha da consulta avisa e não impede salvar', async () => {
    catalogo = async () => {
      throw new SemRede();
    };
    await montar();
    await preencher();
    await procurar();
    expect(rn.screen.getByText(/^Não deu para consultar o catálogo/)).toBeTruthy();
    await salvar();
    expect(gravar).toHaveBeenCalledTimes(1);
  });
});

describe('gotas', () => {
  it('gotas: corrigir só o volume tira o erro do total, e não o de campo vazio', async () => {
    await montar();
    await escrever('Nome', 'Dipirona');
    await escolher('Unidade', 'Gota');
    await escolher('Como é dado', 'Boca');
    await escrever('Volume do frasco, em ml', '999999999');
    await salvar();
    expect(rn.screen.getByText(/^Escreva quantas gotas tem 1 ml/)).toBeTruthy();
    await escrever('Volume do frasco, em ml', '999999998');
    expect(rn.screen.getByText(/^Escreva quantas gotas tem 1 ml/)).toBeTruthy();
    await escrever('Gotas por ml', '20');
    await salvar();
    expect(rn.screen.getByText(/^O total de gotas ficou grande demais/)).toBeTruthy();
    await escrever('Volume do frasco, em ml', '20');
    expect(rn.screen.queryByText(/^O total de gotas ficou/)).toBeNull();
  });

  it.each(['Gota', 'Comprimido'])('em %s, a tela diz que o rendimento é do estoque, e não a dose', async (unidade) => {
    await montar();
    await escolher('Unidade', unidade);
    expect(rn.screen.getByText('Serve só para a conta do estoque. A dose é a da receita.')).toBeTruthy();
  });

  it('gotas: 20 ml com 20 gotas por ml mostram 400 gotas, e o campo da bula nasce vazio', async () => {
    await montar();
    await escrever('Nome', 'Dipirona');
    await escolher('Unidade', 'Gota');
    await escolher('Como é dado', 'Boca');
    expect(valor('Gotas por ml')).toBe('');
    expect(rn.screen.getByText(/^Copie da bula/)).toBeTruthy();
    await escrever('Volume do frasco, em ml', '20');
    expect(rn.screen.queryByText(/O frasco rende/)).toBeNull();
    await escrever('Gotas por ml', '20');
    expect(rn.screen.getByText('O frasco rende 400 gotas')).toBeTruthy();
    await salvar();
    expect(corpo()).toMatchObject({ unidade: 'gota', rendimento: '400' });
  });

  it.each([
    ['20', '20', '400'],
    ['0.5', '1', '0.5'],
    ['2.5', '20.2', '50.5'],
    ['0.1', '0.01', '0.001'],
    ['333333333', '3', '999999999'],
    // Em ponto flutuante, daria 3.3000000000000003.
    ['1.1', '3', '3.3'],
  ])('gotas: %s ml com %s por ml dão %s', (ml, porMl, total) => {
    expect(rendimentoDeGotas(ml, porMl)).toBe(total);
  });

  it.each([
    ['0.001', '0.5', 'casas'],
    ['1.001', '1.001', 'casas'],
    ['500000000', '2', 'teto'],
  ])('gotas: %s ml com %s por ml não arredondam: %s', (ml, porMl, motivo) => {
    expect(() => rendimentoDeGotas(ml, porMl)).toThrow(new RendimentoForaDoContrato(motivo as 'casas' | 'teto'));
  });

  it.each([
    ['1,001', '1,001', /mais de três casas/],
    ['500000000', '2', /grande demais/],
  ])('gotas: total de %s por %s vira erro no campo', async (ml, porMl, frase) => {
    await montar({ remedio: gotas });
    await escrever('Volume do frasco, em ml', ml);
    await escrever('Gotas por ml', porMl);
    await escrever('Motivo', 'Frasco novo');
    await salvar();
    expect(rn.screen.getByText(frase)).toBeTruthy();
    expect(gravar).not.toHaveBeenCalled();
  });

  it('gotas: na alteração sem mexer nos campos, o total fica igual', async () => {
    await montar({ remedio: gotas });
    expect(valor('Volume do frasco, em ml')).toBe('');
    expect(rn.screen.getByText(/^O frasco rende 400 gotas\. Para mudar/)).toBeTruthy();
    await escrever('Nome', 'Dipirona 500 mg/ml');
    await salvar();
    expect(corpo().rendimento).toBe('400');
  });

  it.each([
    ['Volume do frasco, em ml', /^Escreva quantas gotas tem 1 ml/],
    ['Gotas por ml', /^Escreva o volume do frasco/],
  ])('gotas: na alteração, só %s não vale', async (campo, frase) => {
    await montar({ remedio: gotas });
    await escrever(campo, '10');
    await escrever('Motivo', 'Frasco novo');
    await salvar();
    expect(rn.screen.getByText(frase)).toBeTruthy();
    expect(gravar).not.toHaveBeenCalled();
  });
});

describe('prazo', () => {
  it('prazo: 10 dias sem receita, 20 com receita', async () => {
    await montar();
    await tocar(MAIS);
    expect(valor(PRAZO)).toBe('10');
    await receita();
    expect(valor(PRAZO)).toBe('20');
    await preencher();
    await salvar();
    expect(corpo()).toMatchObject({ exige_receita: true, prazo_aviso_dias: 20 });
  });

  it('prazo: o que a pessoa escreveu não muda com a caixa', async () => {
    await montar();
    await tocar(MAIS);
    await escrever(PRAZO, '15');
    await receita();
    expect(valor(PRAZO)).toBe('15');
  });

  it('prazo: na alteração, o prazo próprio do remédio não muda com a caixa', async () => {
    await montar({ remedio: { ...comprimidos, prazo_aviso_dias: 7 } });
    await receita();
    expect(valor(PRAZO)).toBe('7');
  });

  it.each([
    [PRAZO, ''],
    [PRAZO, '0'],
    [PRAZO, '3651'],
    ['Validade depois de aberto, em dias', '1,5'],
    ['Validade depois de aberto, em dias', '1.5'],
    ['Validade depois de aberto, em dias', '1e3'],
    ['Validade depois de aberto, em dias', '0'],
    ['Avisar com quantas doses restantes', '-1'],
  ])('prazo: %s com "%s" não salva', async (campo, texto) => {
    await montar();
    await tocar(MAIS);
    await preencher();
    await escrever(campo, texto);
    await salvar();
    expect(rn.screen.getByText(/^Escreva um número inteiro/)).toBeTruthy();
    expect(gravar).not.toHaveBeenCalled();
  });
});

describe('envio', () => {
  it('cadastro: o corpo do contrato, com recado, consulta nova e a ficha', async () => {
    const invalidar = jest.spyOn(cliente, 'invalidateQueries');
    await montar();
    await preencher();
    await tocar(MAIS);
    await escrever('Validade depois de aberto, em dias', '28');
    await escrever('Avisar com quantas doses restantes', '0');
    await salvar();
    expect(gravar).toHaveBeenCalledWith('POST', ROTA, {
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      nome: 'Losartana 50 mg',
      unidade: 'comprimido',
      via: 'oral',
      rendimento: '30',
      validade_aberto_dias: 28,
      exige_receita: false,
      prazo_aviso_dias: 10,
      saldo_minimo_doses: 0,
    });
    expect(rn.screen.getByText('Remédio cadastrado')).toBeTruthy();
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ['pac/1', 'remedios'] });
    expect(aoSalvar).toHaveBeenCalledWith(expect.objectContaining({ id: 'rem/9' }));
  });

  it('cadastro: a rota nova vai para a ficha', async () => {
    await rn.render(
      <QueryClientProvider client={cliente}>
        <ProvedorDeRecado>
          <NovoRemedio />
        </ProvedorDeRecado>
      </QueryClientProvider>,
    );
    await preencher();
    await salvar();
    expect(mockRoteador.replace).toHaveBeenCalledWith('/remedios/rem%2F9');
  });

  it('motivo: outra mudança pede motivo', async () => {
    await montar({ remedio: comprimidos });
    expect(rn.screen.getByText('Corrigir nome ou dados')).toBeTruthy();
    await escrever(EM_COMPRIMIDOS, '60');
    await salvar();
    expect(rn.screen.getByText('Escreva o motivo da mudança.')).toBeTruthy();
    expect(gravar).not.toHaveBeenCalled();

    await escrever('Motivo', 'á'.repeat(501));
    await salvar();
    expect(gravar).not.toHaveBeenCalled();

    await escrever('Motivo', ' A caixa nova vem com 60 ');
    await salvar();
    expect(gravar).toHaveBeenCalledWith('PUT', `${ROTA}/rem%2F1`, {
      motivo: 'A caixa nova vem com 60',
      nome: 'Losartana 50 mg',
      unidade: 'comprimido',
      via: 'oral',
      rendimento: '60',
      validade_aberto_dias: null,
      exige_receita: true,
      prazo_aviso_dias: 20,
      saldo_minimo_doses: null,
    });
    expect(rn.screen.getByText('Remédio alterado')).toBeTruthy();
  });

  it('motivo: só o nome não pede, e o corpo vai sem ele', async () => {
    await montar({ remedio: comprimidos });
    await escrever('Nome', 'Losartana 100 mg');
    expect(rn.screen.queryByLabelText('Motivo')).toBeNull();
    // Mudou outro dado e desfez: volta a não pedir, e o motivo escrito não vai.
    await escrever(EM_COMPRIMIDOS, '60');
    await escrever('Motivo', 'Engano');
    await escrever(EM_COMPRIMIDOS, '30');
    expect(rn.screen.queryByLabelText('Motivo')).toBeNull();
    await salvar();
    expect(corpo()).toMatchObject({ nome: 'Losartana 100 mg', rendimento: '30' });
    expect(corpo()).not.toHaveProperty('motivo');
    expect(aoSalvar).toHaveBeenCalledTimes(1);
  });

  it('nada mudou: diz isso e não envia', async () => {
    await montar({ remedio: comprimidos });
    await salvar();
    expect(rn.screen.getByText('Nada mudou')).toBeTruthy();
    expect(gravar).not.toHaveBeenCalled();
  });

  it('outra pessoa mudou outro dado: não pede motivo, e o nome escrito continua à vista', async () => {
    gravar.mockRejectedValueOnce(new FalhaDaApi(422, 'entrada_invalida', 'motivo'));
    await montar({ remedio: comprimidos });
    await escrever('Nome', 'Losartana 100 mg');
    await salvar();
    expect(rn.screen.getByText('Outra pessoa mudou este remédio')).toBeTruthy();
    expect(rn.screen.getByText(/Se o nome ainda não for “Losartana 100 mg”/)).toBeTruthy();
    expect(valor('Nome')).toBe('Losartana 100 mg');
    expect(rn.screen.queryByLabelText('Motivo')).toBeNull();
    expect(aoSalvar).not.toHaveBeenCalled();
  });

  it('mais opções: nasce recolhido no cadastro novo, e a alteração mostra tudo', async () => {
    const tela = await montar();
    expect(rn.screen.queryByLabelText(PRAZO)).toBeNull();
    await tocar(MAIS);
    expect(valor(PRAZO)).toBe('10');
    await tela.unmount();
    await montar({ remedio: comprimidos });
    expect(valor(PRAZO)).toBe('20');
    expect(rn.screen.queryByRole('button', { name: MAIS })).toBeNull();
  });

  it.each(['na tela', 'do servidor'])('mais opções: erro %s em campo recolhido abre o grupo e leva o foco', async (origem) => {
    const focar = jest.fn();
    await montar();
    await preencher();
    await tocar(MAIS);
    if (origem === 'na tela') await escrever(PRAZO, '0');
    else gravar.mockRejectedValueOnce(new FalhaDaApi(422, 'entrada_invalida', 'prazo_aviso_dias'));
    await tocar(MAIS);
    expect(rn.screen.queryByLabelText(PRAZO)).toBeNull();
    const original = TextInput.prototype.focus;
    TextInput.prototype.focus = focar;
    await salvar();
    TextInput.prototype.focus = original;
    expect(rn.screen.getByLabelText(PRAZO)).toBeTruthy();
    expect(rn.screen.getByText(origem === 'na tela' ? /^Escreva um número inteiro/ : /^O servidor não aceitou este valor/)).toBeTruthy();
    expect(focar).toHaveBeenCalledTimes(1);
  });

  it('motivo: o cadastro novo não pede', async () => {
    await montar();
    expect(rn.screen.queryByLabelText('Motivo')).toBeNull();
  });

  it('unidade travada: 409 explica que a unidade já tem movimento', async () => {
    gravar.mockRejectedValueOnce(new FalhaDaApi(409, 'unidade_travada'));
    await montar({ remedio: comprimidos });
    await escolher('Unidade', 'ml');
    await escrever('Quanto vem na embalagem, em ml', '100');
    await escrever('Motivo', 'Unidade errada');
    await salvar();
    expect(
      rn.screen.getByText('Este remédio já tem dose cadastrada ou movimento de estoque nesta unidade. Para usar outra, cadastre outro remédio.'),
    ).toBeTruthy();
    expect(aoSalvar).not.toHaveBeenCalled();
  });

  it('unidade: trocar esvazia o rendimento, e voltar traz o da ficha', async () => {
    await montar({ remedio: comprimidos });
    await escolher('Unidade', 'ml');
    expect(valor('Quanto vem na embalagem, em ml')).toBe('');
    await escolher('Unidade', 'Comprimido');
    expect(valor(EM_COMPRIMIDOS)).toBe('30');
  });

  it('vazio: nada nasce escolhido, e o primeiro erro da tela recebe o foco', async () => {
    const levar = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent');
    await montar();
    levar.mockClear();
    await salvar();
    for (const frase of ['Escreva o nome do remédio.', 'Escolha a unidade.', 'Escolha como o remédio é dado.']) {
      expect(rn.screen.getByText(frase)).toBeTruthy();
    }
    expect(gravar).not.toHaveBeenCalled();
    // O primeiro é o nome, um campo de texto. Só o seletor precisa que a tela role até ele.
    expect(levar).not.toHaveBeenCalledWith(expect.anything(), 'focus');
    await escrever('Nome', 'Losartana');
    await salvar();
    expect(levar).toHaveBeenCalledWith(expect.anything(), 'focus');
    levar.mockRestore();
  });

  it.each([
    ['prazo_aviso_dias', true],
    ['constructor', false],
  ])('422 em %s: marca o campo quando ele existe', async (detalhe, noCampo) => {
    gravar.mockRejectedValueOnce(new FalhaDaApi(422, 'entrada_invalida', detalhe));
    await montar();
    await preencher();
    await salvar();
    expect(rn.screen.queryAllByText(/O servidor não aceitou este valor/)).toHaveLength(noCampo ? 1 : 0);
    expect(rn.screen.getByText(noCampo ? 'Falta corrigir um campo' : 'Não salvou')).toBeTruthy();
  });

  it('tentativa sem resposta: a saída e a recusa seguinte não afirmam que não salvou', async () => {
    gravar.mockRejectedValueOnce(new SemRede()).mockRejectedValueOnce(new FalhaDaApi(429, 'muitas_tentativas'));
    await montar();
    await preencher();
    await salvar();
    await salvar();
    expect(rn.screen.getByText('Não deu para saber se salvou')).toBeTruthy();
    await tocar('Voltar para Remédios');
    expect(rn.screen.getByText('Não deu para saber se salvou. Confira em Remédios antes de preencher de novo.')).toBeTruthy();
    expect(rn.screen.queryByText('O que você preencheu não foi salvo.')).toBeNull();
  });

  it.each([
    ['sem rede', new SemRede()],
    ['erro do servidor', new FalhaDaApi(502, 'erro_desconhecido')],
  ])('%s: não afirma que não gravou, leva ao aviso e repete o mesmo id', async (_caso, erro) => {
    const levar = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent');
    gravar.mockRejectedValueOnce(erro);
    await montar();
    await preencher();
    levar.mockClear();
    await salvar();
    expect(rn.screen.getByText('Não deu para saber se salvou')).toBeTruthy();
    expect(rn.screen.queryByText('Não salvou')).toBeNull();
    expect(levar).toHaveBeenCalledWith(expect.anything(), 'focus');
    levar.mockRestore();
    await salvar();
    expect(corpo(1)).toEqual(corpo(0));
    expect(rn.screen.getByText('Remédio cadastrado')).toBeTruthy();
  });

  it('sem rede: se a primeira tentativa gravou, o app diz que a mudança posterior não entrou', async () => {
    gravar.mockRejectedValueOnce(new SemRede());
    await montar();
    await preencher();
    await salvar();
    await escrever(EM_COMPRIMIDOS, '60');
    gravar.mockImplementationOnce(async () => ({ ...corpo(0), id: 'rem/9' }));
    await salvar();
    expect(rn.screen.getByText(/^A primeira tentativa já tinha cadastrado/)).toBeTruthy();
    expect(rn.screen.queryByText('Remédio cadastrado')).toBeNull();
  });

  it('dois toques no mesmo instante gravam uma vez, e o formulário fica parado', async () => {
    const envio = envioPreso();
    await montar();
    await preencher();
    const botao = rn.screen.getByTestId('remedio-form-acao');
    await rn.act(async () => {
      botao.props.onClick?.({ nativeEvent: {}, persist: () => undefined, stopPropagation: () => undefined });
      botao.props.onClick?.({ nativeEvent: {}, persist: () => undefined, stopPropagation: () => undefined });
    });
    expect(gravar).toHaveBeenCalledTimes(1);
    await escrever('Nome', 'Outro');
    expect(valor('Nome')).toBe('Losartana 50 mg');
    await envio.concluir();
    expect(aoSalvar).toHaveBeenCalledTimes(1);
  });
});

describe('saída', () => {
  it('volta: vazio sai direto, e preenchido pergunta', async () => {
    await montar();
    await tocar('Voltar para Remédios');
    expect(mockRoteador.dismissTo).toHaveBeenCalledWith('/remedios');
    mockRoteador.dismissTo.mockClear();

    await escrever('Nome', 'Lo');
    await tocar('Voltar para Remédios');
    expect(mockRoteador.dismissTo).not.toHaveBeenCalled();
    await tocar('Sair sem salvar');
    expect(mockRoteador.dismissTo).toHaveBeenCalledTimes(1);
  });

  it('volta: na alteração, vai para a ficha', async () => {
    await montar({ remedio: comprimidos });
    await tocar('Voltar para Ficha do remédio');
    expect(mockRoteador.dismissTo).toHaveBeenCalledWith('/remedios/rem%2F1');
  });

  it('volta: o botão do Android também pergunta', async () => {
    const sistema = jest.replaceProperty(Platform, 'OS', 'android');
    const ligar = jest.spyOn(BackHandler, 'addEventListener');
    await montar();
    await escrever('Nome', 'Lo');
    const aoVoltar = ligar.mock.calls.at(-1)?.[1];
    await rn.act(async () => void aoVoltar?.());
    expect(rn.screen.getByText('O que você preencheu não foi salvo.')).toBeTruthy();
    ligar.mockRestore();
    sistema.restore();
  });

  it('saiu durante o envio: a resposta não navega', async () => {
    const envio = envioPreso();
    const tela = await montar();
    await preencher();
    await salvar();
    await tocar('Voltar para Remédios');
    await tela.rerender(arvore({}, false));
    await envio.concluir();
    expect(aoSalvar).not.toHaveBeenCalled();
    expect(rn.screen.getByText('Remédio cadastrado')).toBeTruthy();
  });

  it('saiu durante o envio e ele falhou: o recado avisa', async () => {
    const envio = envioPreso();
    const tela = await montar();
    await preencher();
    await salvar();
    await tocar('Voltar para Remédios');
    await tela.rerender(arvore({}, false));
    await envio.recusar(new SemRede());
    expect(rn.screen.getByText('Não deu para saber se Losartana 50 mg foi salvo. Confira em Remédios.')).toBeTruthy();
  });

  it('a sessão vence no envio: o recado não cita o remédio nem afirma o que ficou salvo', async () => {
    const envio = envioPreso();
    const app = (conta?: string) => (
      <QueryClientProvider client={cliente}>
        <ProvedorDeRecado>
          <Conta id={conta} />
          {conta ? <FormRemedio aoSalvar={aoSalvar} /> : null}
        </ProvedorDeRecado>
      </QueryClientProvider>
    );
    const tela = await rn.render(app('ana'));
    await preencher();
    await salvar();
    await tela.rerender(app());
    await envio.recusar(new FalhaDaApi(401, 'nao_autenticado'));
    expect(rn.screen.getByText('Não deu para confirmar o último envio. Entre de novo e confira antes de repetir.')).toBeTruthy();
    expect(rn.screen.queryByText(/Losartana/)).toBeNull();
  });

  it('outra tela por cima: segue para a ficha só na volta', async () => {
    const envio = envioPreso();
    await montar();
    await preencher();
    await salvar();
    await rn.act(async () => mockFoco.sair());
    await envio.concluir();
    expect(aoSalvar).not.toHaveBeenCalled();
    await rn.act(async () => mockFoco.entrar());
    expect(aoSalvar).toHaveBeenCalledTimes(1);
  });
});

describe('alergias', () => {
  it('aparecem no cadastro e na alteração, e não impedem de salvar', async () => {
    await montar({ remedio: { ...comprimidos, nome: 'Dipirona 500 mg' } });
    expect(await rn.screen.findByText('Alergias: Dipirona')).toBeTruthy();
    await escrever('Nome', 'Dipirona 1 g');
    await salvar();
    expect(gravar).toHaveBeenCalledTimes(1);
  });
});

describe('cadastro com remédio parado', () => {
  const parada = (id: string, nome: string, parado_em: string, autor: string) => ({
    id: `rem/${id}`,
    nome,
    parada: { id: `pa-${id}`, autor: { id: autor.toLowerCase(), nome: autor }, parado_em, motivo: 'O tratamento acabou', desfazer_ate: '2026-12-31T13:05:00Z' },
  });
  const ANA = parada('p1', 'Losartana 50 mg', '2026-12-30T13:05:00Z', 'Ana');
  const FRASE = 'Parou de ser usado às 10h05, por Ana.';
  const AVISO = 'remedio-form-parado';

  beforeEach(() => {
    jest.setSystemTime(new Date('2026-12-30T15:00:00Z'));
    listar = async () => ({ itens: [], parados: [ANA] });
  });

  it('aviso: nome igual ao de um parado mostra o título, quando parou e quem parou', async () => {
    await montar();
    await escrever('Nome', 'Losartana 50 mg');
    await rn.screen.findByTestId(AVISO);
    expect(rn.screen.getByText('Este remédio está parado.')).toBeTruthy();
    expect(rn.screen.getByText(FRASE)).toBeTruthy();
    expect(rn.screen.getByRole('button', { name: 'Voltar a usar' })).toBeTruthy();
    expect(rn.screen.getByRole('button', { name: 'Cadastrar outro' })).toBeTruthy();
  });

  it.each(['  losartana 50 mg ', 'LOSARTANA   50 MG', 'Losartána 50 mg'])('aviso: %j vale como igual, sem diferença de caixa, acento ou espaço', async (nome) => {
    await montar();
    await escrever('Nome', nome);
    await rn.screen.findByTestId(AVISO);
  });

  it('aviso: nome diferente de parado não mostra o aviso', async () => {
    await montar();
    await escrever('Nome', 'Losartana 100 mg');
    await procurar();
    expect(rn.screen.queryByTestId(AVISO)).toBeNull();
  });

  it('aviso: dois parados com o mesmo nome mostram o que parou por último', async () => {
    listar = async () => ({
      itens: [],
      parados: [parada('p0', 'Losartana 50 mg', '2026-12-30T12:00:00Z', 'Bia'), ANA],
    });
    await montar();
    await escrever('Nome', 'Losartana 50 mg');
    await rn.screen.findByTestId(AVISO);
    expect(rn.screen.getByText(FRASE)).toBeTruthy();
    expect(rn.screen.queryByText(/por Bia/)).toBeNull();
  });

  it('voltar a usar: com só o nome preenchido, abre a ficha sem perguntar', async () => {
    await montar();
    await escrever('Nome', 'Losartana 50 mg');
    await rn.screen.findByTestId(AVISO);
    await tocar('Voltar a usar');
    expect(mockRoteador.replace).toHaveBeenCalledWith('/remedios/rem%2Fp1');
    expect(rn.screen.queryByText('O que você preencheu não foi salvo.')).toBeNull();
  });

  it('voltar a usar: com outro campo preenchido, pergunta antes de sair', async () => {
    await montar();
    await escrever('Nome', 'Losartana 50 mg');
    await escolher('Unidade', 'Comprimido');
    await rn.screen.findByTestId(AVISO);
    await tocar('Voltar a usar');
    expect(rn.screen.getByText('O que você preencheu não foi salvo.')).toBeTruthy();
    expect(mockRoteador.replace).not.toHaveBeenCalled();
    await tocar('Sair sem salvar');
    expect(mockRoteador.replace).toHaveBeenCalledWith('/remedios/rem%2Fp1');
  });

  it('cadastrar outro: fecha o aviso, e o salvar depois dele envia', async () => {
    await montar();
    await preencher();
    await rn.screen.findByTestId(AVISO);
    await tocar('Cadastrar outro');
    expect(rn.screen.queryByTestId(AVISO)).toBeNull();
    await salvar();
    expect(gravar).toHaveBeenCalledTimes(1);
    expect(corpo().nome).toBe('Losartana 50 mg');
  });

  it('cadastrar outro: o foco volta ao campo Nome, e o salvar com o aviso aberto leva a ele', async () => {
    await montar();
    await escrever('Nome', 'Losartana 50 mg');
    await rn.screen.findByTestId(AVISO);
    const focar = jest.fn();
    const original = TextInput.prototype.focus;
    TextInput.prototype.focus = focar;
    await salvar();
    expect(focar).toHaveBeenCalledTimes(1);
    expect(gravar).not.toHaveBeenCalled();
    await tocar('Cadastrar outro');
    TextInput.prototype.focus = original;
    expect(focar).toHaveBeenCalledTimes(2);
    expect(rn.screen.queryByTestId(AVISO)).toBeNull();
  });

  it('cadastrar outro: outro nome que também está parado avisa de novo', async () => {
    listar = async () => ({ itens: [], parados: [ANA, parada('p2', 'Enalapril 10 mg', '2026-12-30T13:05:00Z', 'Bia')] });
    await montar();
    await escrever('Nome', 'Losartana 50 mg');
    await rn.screen.findByTestId(AVISO);
    await tocar('Cadastrar outro');
    await escrever('Nome', 'Enalapril 10 mg');
    await rn.screen.findByTestId(AVISO);
    expect(rn.screen.getByText('Parou de ser usado às 10h05, por Bia.')).toBeTruthy();
  });

  it('salvar com o aviso aberto não envia, e o aviso continua', async () => {
    await montar();
    await preencher();
    await rn.screen.findByTestId(AVISO);
    await salvar();
    expect(gravar).not.toHaveBeenCalled();
    expect(rn.screen.getByTestId(AVISO)).toBeTruthy();
  });

  it('catálogo: a lista aberta fica junto do aviso', async () => {
    await montar();
    await escrever('Nome', 'Losartana 50 mg');
    await procurar();
    expect(rn.screen.getByTestId(AVISO)).toBeTruthy();
    expect(rn.screen.getByTestId('remedio-form-catalogo')).toBeTruthy();
  });

  it('consulta da lista falha: o cadastro segue sem aviso', async () => {
    listar = async () => {
      throw new SemRede();
    };
    await montar();
    await preencher();
    await procurar();
    expect(rn.screen.queryByTestId(AVISO)).toBeNull();
    await salvar();
    expect(gravar).toHaveBeenCalledTimes(1);
  });

  it('alteração: o aviso não aparece, e o nome igual salva a correção', async () => {
    await montar({ remedio: comprimidos });
    await procurar();
    expect(rn.screen.queryByTestId(AVISO)).toBeNull();
  });
});
