import { ehCanonica } from './quantidade';

// O contrato aceita até três casas e nove dígitos inteiros.
export type MotivoDoRendimento = 'casas' | 'teto';

export class RendimentoForaDoContrato extends Error {
  motivo: MotivoDoRendimento;

  constructor(motivo: MotivoDoRendimento) {
    super(`rendimento fora do contrato: ${motivo}`);
    Object.setPrototypeOf(this, RendimentoForaDoContrato.prototype);
    this.name = 'RendimentoForaDoContrato';
    this.motivo = motivo;
  }
}

const CASAS = 3;
// Milésimo vezes milésimo dá milionésimo.
const CASAS_DO_PRODUTO = 2 * CASAS;
const MAXIMO_DE_INTEIROS = 9;

function emMilesimos(quantidade: string): bigint {
  if (!ehCanonica(quantidade)) throw new Error(`quantidade inválida: ${quantidade}`);
  const [inteiro, fracao = ''] = quantidade.split('.');
  return BigInt(inteiro + fracao.padEnd(CASAS, '0'));
}

// Recebe e devolve a forma canônica. O que não cabe no contrato vira erro, nunca arredondamento.
export function rendimentoDeGotas(ml: string, gotasPorMl: string): string {
  const produto = (emMilesimos(ml) * emMilesimos(gotasPorMl)).toString().padStart(CASAS_DO_PRODUTO + 1, '0');
  const inteiro = produto.slice(0, -CASAS_DO_PRODUTO);
  const fracao = produto.slice(-CASAS_DO_PRODUTO).replace(/0+$/, '');
  if (inteiro.length > MAXIMO_DE_INTEIROS) throw new RendimentoForaDoContrato('teto');
  if (fracao.length > CASAS) throw new RendimentoForaDoContrato('casas');
  return fracao === '' ? inteiro : `${inteiro}.${fracao}`;
}
