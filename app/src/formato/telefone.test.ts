import { lerTelefone } from './telefone';

describe('lerTelefone', () => {
  it('celular com DDD ganha +55 e vira E.164', () => {
    expect(lerTelefone('(11) 90000-0001')).toBe('+5511900000001');
  });

  it('fixo com DDD, de 10 dígitos, ganha +55', () => {
    expect(lerTelefone('1133334444')).toBe('+551133334444');
  });

  it('ignora espaço, ponto, hífen e parênteses', () => {
    expect(lerTelefone(' 11.9 0000-0001 ')).toBe('+5511900000001');
  });

  it('com 55 na frente de 12 ou 13 dígitos, só ganha o +', () => {
    expect(lerTelefone('5511900000001')).toBe('+5511900000001');
    expect(lerTelefone('551133334444')).toBe('+551133334444');
  });

  it('com + ganha o país informado, sem trocar nada', () => {
    expect(lerTelefone('+351 912 345 678')).toBe('+351912345678');
    expect(lerTelefone('+5511900000001')).toBe('+5511900000001');
  });

  it('DDD com zero à esquerda é recusado', () => {
    expect(lerTelefone('(01) 90000-0001')).toBeNull();
  });

  it('letra ou tamanho errado devolve null', () => {
    expect(lerTelefone('11 9000a-0001')).toBeNull();
    expect(lerTelefone('119000001')).toBeNull();
    expect(lerTelefone('')).toBeNull();
    expect(lerTelefone('+0551190000')).toBeNull();
  });
});
