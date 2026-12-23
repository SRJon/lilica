import { useState } from 'react';
import { AccessibilityInfo, Platform, type NativeSyntheticEvent, type TargetedEvent, type View, type ViewStyle } from 'react-native';
import { usarTema } from '../tema/tema';

type EventoDeFoco = NativeSyntheticEvent<TargetedEvent>;

function veioDoTeclado(evento?: EventoDeFoco): boolean {
  const alvo = evento?.target as unknown as { matches?: (seletor: string) => boolean } | undefined;
  return alvo?.matches?.(':focus-visible') ?? false;
}

// Contorno de 3 px para quem navega pelo teclado na web. Clique e toque não o mostram.
export function usarFoco(recuo: number = 2): {
  contorno: ViewStyle | null;
  onFocus(evento?: EventoDeFoco): void;
  onBlur(): void;
} {
  const { cores } = usarTema();
  const [visivel, setVisivel] = useState(false);
  return {
    contorno:
      visivel && Platform.OS === 'web'
        ? { outlineWidth: 3, outlineStyle: 'solid', outlineColor: cores.caneta, outlineOffset: recuo }
        : null,
    onFocus: (evento) => setVisivel(veioDoTeclado(evento)),
    onBlur: () => setVisivel(false),
  };
}

// Leva o foco a um trecho. Na web, ele precisa de tabIndex -1, e o navegador rola até ele.
export function focarTrecho(trecho: View): void {
  if (Platform.OS === 'web') (trecho as unknown as { focus(): void }).focus();
  else AccessibilityInfo.sendAccessibilityEvent(trecho, 'focus');
}
