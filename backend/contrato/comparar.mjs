// Uso: node comparar.mjs <rotas.txt> <openapi.json>
import { readFileSync } from 'node:fs';

const METODOS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

const [arquivoDeRotas, arquivoDoContrato] = process.argv.slice(2);

const doBinario = readFileSync(arquivoDeRotas, 'utf8').split('\n').filter(Boolean);
const contrato = JSON.parse(readFileSync(arquivoDoContrato, 'utf8'));
// `x-etapa` marca a rota que o contrato já descreve e que o servidor ainda não publica. A rota
// publicada com a marca cai em "falta no contrato": quem publica tira a marca.
const doContrato = Object.entries(contrato.paths).flatMap(([caminho, item]) =>
  METODOS.filter((metodo) => metodo in item && !('x-etapa' in item[metodo])).map(
    (metodo) => `${metodo.toUpperCase()} ${caminho}`,
  ),
);

const falhas = [
  ...diferenca(doContrato, doBinario).map((rota) => `falta no binário:  ${rota}`),
  ...diferenca(doBinario, doContrato).map((rota) => `falta no contrato: ${rota}`),
];
// Duas listas vazias também seriam iguais.
if (doBinario.length === 0 || doContrato.length === 0) {
  falhas.push('uma das listas de rotas está vazia');
}

if (falhas.length > 0) {
  console.error(falhas.join('\n'));
  process.exit(1);
}
console.log(`${doBinario.length} rotas iguais no binário e no contrato`);

function diferenca(a, b) {
  const outras = new Set(b);
  return a.filter((rota) => !outras.has(rota)).sort();
}
