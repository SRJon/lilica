import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { tokens } from '../tema/tokens';
import { usarFoco } from './foco';
import { Icone } from './Icone';
import { Texto } from './Texto';

export interface RecolhivelProps {
  titulo: string;
  // O que há dentro, para ninguém precisar abrir só para descobrir.
  apoio: string;
  aberto: boolean;
  aoAlternar: () => void;
  testID?: string;
  children: ReactNode;
}

// Grupo que nasce fechado. O conteúdo só existe na tela com o grupo aberto.
export function Recolhivel({ titulo, apoio, aberto, aoAlternar, testID, children }: RecolhivelProps) {
  const foco = usarFoco();
  return (
    <View testID={testID} style={estilo.grupo}>
      <Pressable
        role="button"
        aria-label={`${titulo}. ${apoio}`}
        aria-expanded={aberto}
        onPress={aoAlternar}
        onFocus={foco.onFocus}
        onBlur={foco.onBlur}
        style={[estilo.cabecalho, foco.contorno]}
      >
        <View style={estilo.texto}>
          <Texto papel="titulo" forte>
            {titulo}
          </Texto>
          <Texto papel="menor" cor="texto-2">
            {apoio}
          </Texto>
        </View>
        <View style={aberto ? estilo.virada : null}>
          <Icone nome="abrir" cor="caneta" />
        </View>
      </Pressable>
      {aberto ? children : null}
    </View>
  );
}

const estilo = StyleSheet.create({
  grupo: { gap: tokens.espaco[4] },
  cabecalho: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: tokens.espaco[3],
    minHeight: tokens.medida.alvoCampo,
    borderRadius: tokens.raio.item,
  },
  texto: { flex: 1, minWidth: 0 },
  virada: { transform: [{ rotate: '180deg' }] },
});
