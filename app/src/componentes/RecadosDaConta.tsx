import { useLayoutEffect } from 'react';
import { usarSessao } from '../api/sessao';
import { usarContaDosRecados } from './Recado';

// O recado pode citar remédio ou pessoa: ele sai da tela junto com a conta.
export function RecadosDaConta() {
  const conta = usarSessao().eu?.usuario.id;
  const trocar = usarContaDosRecados();
  useLayoutEffect(() => trocar(conta), [conta, trocar]);
  return null;
}
