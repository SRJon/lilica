const E164 = /^\+[1-9][0-9]{7,14}$/;

// Lê o telefone que a pessoa digitou e devolve E.164, ou null quando não dá para entender.
// Com `+`, vale o país informado. Sem `+`, 10 ou 11 dígitos são do Brasil; 12 ou 13 que começam com 55 já trazem o país.
export function lerTelefone(texto: string): string | null {
  const limpo = texto.replace(/[\s.()-]/g, '');
  const candidato = limpo.startsWith('+') ? limpo : doBrasil(limpo);
  return candidato !== null && E164.test(candidato) ? candidato : null;
}

function doBrasil(digitos: string): string | null {
  if (!/^[0-9]+$/.test(digitos)) return null;
  if ((digitos.length === 10 || digitos.length === 11) && digitos[0] !== '0') return `+55${digitos}`;
  if ((digitos.length === 12 || digitos.length === 13) && digitos.startsWith('55')) return `+${digitos}`;
  return null;
}
