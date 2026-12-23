import { FalhaDaApi } from './cliente';

// O envio pode ter gravado mesmo com erro. Só a recusa do servidor garante que não: sem resposta, 5xx, prazo
// esgotado (408) e resposta de sucesso ilegível deixam dúvida.
export function deixaDuvida(erro: unknown): boolean {
  return !(erro instanceof FalhaDaApi) || erro.status >= 500 || erro.status < 400 || erro.status === 408;
}
