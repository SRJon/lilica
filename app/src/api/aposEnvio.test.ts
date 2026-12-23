import { onlineManager, QueryClient, QueryObserver } from '@tanstack/react-query';
import { consultarDeNovo } from './aposEnvio';
import { FalhaDaApi } from './cliente';

jest.mock('./fila', () => ({ assinarChegada: jest.fn() }));

const ROTA = '/api/pacientes/pac%2F1/doses';
let consultas: QueryClient;
let parar: (() => void)[];

// Uma tela aberta com esta consulta.
function aberta(chave: string[], ler: () => Promise<unknown>) {
  const observador = new QueryObserver(consultas, { queryKey: chave, queryFn: ler, retry: false });
  parar.push(observador.subscribe(() => undefined));
}

beforeEach(() => {
  consultas = new QueryClient();
  parar = [];
});
afterEach(() => {
  onlineManager.setOnline(true);
  parar.forEach((f) => f());
  consultas.clear();
});

it('consulta tudo daquela pessoa, e só dela', async () => {
  const [doses, linha, outra] = [jest.fn(async () => 1), jest.fn(async () => 1), jest.fn(async () => 1)];
  aberta(['pac/1', 'doses'], doses);
  aberta(['pac/1', 'registros'], linha);
  aberta(['pac/2', 'doses'], outra);
  await consultas.refetchQueries();
  [doses, linha, outra].forEach((f) => f.mockClear());
  await consultarDeNovo(consultas, ROTA);
  expect([doses, linha, outra].map((f) => f.mock.calls.length)).toEqual([1, 1, 0]);
});

it('espera o dado novo das doses, mesmo sem tela aberta', async () => {
  await consultas.prefetchQuery({ queryKey: ['pac/1', 'doses'], queryFn: async () => 'pendente' });
  consultas.setQueryDefaults(['pac/1', 'doses'], { queryFn: async () => 'dada' });
  consultas.getQueryCache().find({ queryKey: ['pac/1', 'doses'] })?.setOptions({ queryKey: ['pac/1', 'doses'], queryFn: async () => 'dada' });
  await consultarDeNovo(consultas, ROTA);
  expect(consultas.getQueryData(['pac/1', 'doses'])).toBe('dada');
});

it.each([
  [new Error('rede'), true],
  [new FalhaDaApi(503, 'x'), true],
  [new FalhaDaApi(429, 'x'), true],
  [new FalhaDaApi(200, 'x'), true],
  [new FalhaDaApi(403, 'x'), false],
])('falha das doses %#: rejeita %s', async (falha, rejeita) => {
  let cair = false;
  aberta(['pac/1', 'doses'], async () => {
    if (cair) throw falha;
    return 1;
  });
  await consultas.refetchQueries();
  cair = true;
  const fim = consultarDeNovo(consultas, ROTA).then(
    () => false,
    () => true,
  );
  expect(await fim).toBe(rejeita);
});

it('primeira carga ainda no ar: não aceita a leitura que saiu antes do envio', async () => {
  const respostas: ((dado: string) => void)[] = [];
  const ler = jest.fn(() => new Promise<string>((resolver) => respostas.push(resolver)));
  aberta(['pac/1', 'doses'], ler);
  const fim = consultarDeNovo(consultas, ROTA);
  await new Promise((pronto) => setTimeout(pronto, 0));
  respostas[0]('pendente');
  await new Promise((pronto) => setTimeout(pronto, 0));
  expect(ler).toHaveBeenCalledTimes(2);
  expect(consultas.getQueryData(['pac/1', 'doses'])).toBeUndefined();
  respostas[1]('dada');
  await fim;
  expect(consultas.getQueryData(['pac/1', 'doses'])).toBe('dada');
});

it('primeira carga de uma tela que já fechou não grava o dado antigo', async () => {
  let responder: (dado: string) => void = () => undefined;
  aberta(['pac/1', 'doses'], () => new Promise((resolver) => (responder = resolver)));
  parar.pop()?.();
  await consultarDeNovo(consultas, ROTA);
  responder('pendente');
  await new Promise((pronto) => setTimeout(pronto, 0));
  expect(consultas.getQueryData(['pac/1', 'doses'])).toBeUndefined();
});

it.each([true, false])('sem rede, a consulta pausada não conta como feita (com dado: %s)', async (comDado) => {
  if (comDado) consultas.setQueryData(['pac/1', 'doses'], 'pendente');
  onlineManager.setOnline(false);
  aberta(['pac/1', 'doses'], async () => 'dada');
  await expect(consultarDeNovo(consultas, ROTA)).rejects.toThrow();
});
