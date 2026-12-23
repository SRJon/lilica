import { useEffect } from 'react';
import { useRouter, type Href } from 'expo-router';
import { ligarToqueDoAviso } from '../push/abrir';
import { manterRegistro } from '../push/registrar';

// Uma vez no layout raiz. As duas funções esperam a sessão por conta própria e não pedem permissão.
export function LigarAvisos() {
  const roteador = useRouter();
  useEffect(() => ligarToqueDoAviso((rota) => roteador.push(rota as Href)), [roteador]);
  useEffect(() => manterRegistro(), []);
  return null;
}
