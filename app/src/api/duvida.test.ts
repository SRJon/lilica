import { FalhaDaApi, SemRede } from './cliente';
import { deixaDuvida } from './duvida';

describe('deixa duvida', () => {
  it.each([
    ['sem rede', new SemRede(), true],
    ['erro qualquer', new Error('x'), true],
    ['resposta de sucesso ilegível', new FalhaDaApi(200, 'erro_interno'), true],
    ['prazo esgotado no servidor', new FalhaDaApi(408, 'outro'), true],
    ['falha do servidor', new FalhaDaApi(503, 'erro_interno'), true],
    ['recusa', new FalhaDaApi(422, 'entrada_invalida'), false],
    ['conflito', new FalhaDaApi(409, 'id_em_uso'), false],
    ['limite de tentativas', new FalhaDaApi(429, 'muitas_tentativas'), false],
  ])('%s: %s', (_nome, erro, esperado) => {
    expect(deixaDuvida(erro)).toBe(esperado);
  });
});
