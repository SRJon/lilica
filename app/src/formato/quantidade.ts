import type { components } from '../api/tipos';

// Quantidade é decimal exato, com até três casas. Trafega como texto, por exemplo "0.5".
// A aritmética roda em milésimos inteiros (BigInt): nunca Number com fração, nunca parseFloat.

const CARACTERES = /^[0-9.,]+$/;
const CANONICA = /^[0-9]{1,9}(\.[0-9]{1,3})?$/;

// Maior valor do contrato, em milésimos: 999999999.999.
const TETO = BigInt('999999999999');

// Lê o que a pessoa digitou. Aceita vírgula ou ponto. Vazio, letra, sinal, dois separadores
// ou mais de três casas devolvem null, nunca zero. O contrato aceita até nove dígitos inteiros.
export function lerQuantidade(texto: string): string | null {
  const limpo = texto.trim();
  if (limpo === '' || !CARACTERES.test(limpo)) return null;
  const partes = limpo.split(/[.,]/);
  if (partes.length > 2) return null;
  const [inteiro, fracao = ''] = partes;
  if (inteiro === '' && fracao === '') return null;
  if (fracao.length > 3) return null;
  const parteInteira = inteiro.replace(/^0+(?=\d)/, '') || '0';
  if (parteInteira.length > 9) return null;
  // "1.500" é mil e quinhentos em português, e não 1,5. Na dúvida, recusa.
  if (limpo.includes('.') && fracao.length === 3 && parteInteira !== '0') return null;
  if (leiturasPossiveis(limpo)) return null;
  const fracaoLimpa = fracao.replace(/0+$/, '');
  return fracaoLimpa === '' ? parteInteira : `${parteInteira}.${fracaoLimpa}`;
}

// "1,500" pode ser um e meio ou mil e quinhentos. Devolve as duas formas sem dúvida de escrever.
// Com a parte inteira zero, como em "0,250", só há uma leitura.
export function leiturasPossiveis(texto: string): [decimal: string, milhar: string] | null {
  const partes = /^0*([1-9]\d*),(\d\d0)$/.exec(texto.trim());
  if (!partes) return null;
  const [, inteiro, fracao] = partes;
  return [mostrarQuantidade(`${inteiro}.${fracao}`), `${inteiro}${fracao}`];
}

// Mostra com vírgula e sem zero sobrando no fim. Recebe a forma canônica de lerQuantidade.
export function mostrarQuantidade(valor: string): string {
  const com = valor.replace('.', ',');
  if (!com.includes(',')) return com;
  return com.replace(/0+$/, '').replace(/,$/, '');
}

// Forma do contrato, como "0.5". O texto que a pessoa digita passa por lerQuantidade.
export function ehCanonica(valor: string): boolean {
  return CANONICA.test(valor);
}

function emMilesimos(quantidade: string): bigint {
  if (!CANONICA.test(quantidade)) throw new Error(`quantidade inválida: ${quantidade}`);
  const [inteiro, fracao = ''] = quantidade.split('.');
  return BigInt(inteiro + fracao.padEnd(3, '0'));
}

function deMilesimos(milesimos: bigint): string {
  const inteiro = (milesimos / BigInt(1000)).toString();
  const fracao = (milesimos % BigInt(1000)).toString().padStart(3, '0').replace(/0+$/, '');
  return fracao === '' ? inteiro : `${inteiro}.${fracao}`;
}

// null quando a soma passa do maior valor do contrato.
export function somarQuantidade(a: string, b: string): string | null {
  const soma = emMilesimos(a) + emMilesimos(b);
  return soma > TETO ? null : deMilesimos(soma);
}

// Quantidade não é negativa: a subtração para em zero.
export function subtrairQuantidade(a: string, b: string): string {
  const diferenca = emMilesimos(a) - emMilesimos(b);
  return deMilesimos(diferenca < BigInt(0) ? BigInt(0) : diferenca);
}

export function compararQuantidade(a: string, b: string): number {
  const x = emMilesimos(a);
  const y = emMilesimos(b);
  if (x < y) return -1;
  return x > y ? 1 : 0;
}

const UNIDADES: Record<components['schemas']['Unidade'], [um: string, varios: string]> = {
  comprimido: ['comprimido', 'comprimidos'],
  gota: ['gota', 'gotas'],
  ml: ['ml', 'ml'],
  ui: ['UI', 'UI'],
};

export function comUnidade(valor: string, unidade: components['schemas']['Unidade']): string {
  const [um, varios] = UNIDADES[unidade];
  return `${mostrarQuantidade(valor)} ${compararQuantidade(valor, '1') > 0 ? varios : um}`;
}
