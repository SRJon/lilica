import { useEffect, useState, type ReactNode } from 'react';
import { View } from 'react-native';

export interface RegiaoVivaProps {
  // Interrompe a fala atual. Só para o que não pode esperar.
  urgente?: boolean;
  children: ReactNode;
}

// O leitor de tela só anuncia mudança dentro de região que já existe. A região monta vazia, e
// o conteúdo entra em seguida, para que até o primeiro texto da tela seja anunciado.
export function RegiaoViva({ urgente = false, children }: RegiaoVivaProps) {
  const [montada, setMontada] = useState(false);
  useEffect(() => setMontada(true), []);
  return (
    <View testID="regiao-viva" aria-live={urgente ? 'assertive' : 'polite'}>
      {montada ? children : null}
    </View>
  );
}
