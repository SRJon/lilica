import { useCallback, useEffect, useRef } from 'react';
import { useFocusEffect } from 'expo-router';

// O envio pode terminar com a pessoa já em outra tela, e navegar ali fecharia a tela dela. Se esta
// tela só ficou atrás de outra, a volta para cá é que segue adiante.
export function usarConclusao(seguir: () => void) {
  const emFoco = useRef(false);
  const pronta = useRef(false);
  const seguirAtual = useRef(seguir);
  useEffect(() => {
    seguirAtual.current = seguir;
  });
  useFocusEffect(
    useCallback(() => {
      emFoco.current = true;
      if (pronta.current) seguirAtual.current();
      return () => {
        emFoco.current = false;
      };
    }, []),
  );
  return {
    emFoco,
    concluir() {
      pronta.current = true;
      if (emFoco.current) seguirAtual.current();
    },
  };
}
