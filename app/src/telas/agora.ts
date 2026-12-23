import { useCallback, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';

const MINUTO_MS = 60_000;

// Outra pessoa registra enquanto a aba fica montada atrás das outras. Consulta de novo a cada
// minuto e na volta ao app ou à tela. Tela fora de foco não consulta. Passe `chaves` constante.
export function usarAgora(paciente: string, chaves: readonly string[]): string {
  const consultas = useQueryClient();
  const [agora, setAgora] = useState(() => new Date().toISOString());
  const jaVista = useRef(false);
  useFocusEffect(
    useCallback(() => {
      const atualizar = (cancelRefetch: boolean) => {
        setAgora(new Date().toISOString());
        for (const chave of chaves) void consultas.invalidateQueries({ queryKey: [paciente, chave] }, { cancelRefetch });
      };
      // Na primeira vez, as consultas já saem sozinhas. Na volta, uma busca antiga pode trazer dado velho.
      if (jaVista.current) atualizar(true);
      jaVista.current = true;
      // A cada minuto a busca em curso segue: cancelar perderia o toque em Ver registros mais antigos.
      const relogio = setInterval(() => atualizar(false), MINUTO_MS);
      const assinatura = AppState.addEventListener('change', (estado) => {
        if (estado === 'active') atualizar(true);
      });
      return () => {
        clearInterval(relogio);
        assinatura.remove();
      };
    }, [consultas, paciente, chaves]),
  );
  return agora;
}
