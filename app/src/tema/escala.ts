import { PixelRatio, useWindowDimensions } from 'react-native';

// Com a letra do aparelho a partir daqui, a coluna estreita ao lado de outra parte nome de pessoa e de remédio.
const ESCALA_GRANDE = 1.3;
// O rótulo da navegação divide a largura com outros três. O ícone e o leitor de tela dizem o destino também.
const ESCALA_MAXIMA_DA_NAVEGACAO = 1.15;

// A pessoa muda a letra nos Ajustes e volta ao app com a tela ainda montada: a escala nova chega por evento.
export function usarLetraGrande(): boolean {
  return useWindowDimensions().fontScale >= ESCALA_GRANDE;
}

// Sem hook: quem redesenha o rótulo é a navegação, que já ouve a mudança da janela.
export function tamanhoNaNavegacao(tamanho: number): number {
  return tamanho * Math.min(1, ESCALA_MAXIMA_DA_NAVEGACAO / PixelRatio.getFontScale());
}
