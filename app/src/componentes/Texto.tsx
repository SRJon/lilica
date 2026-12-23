import type { ReactNode } from 'react';
import { Text } from 'react-native';
import { tamanhoNaNavegacao } from '../tema/escala';
import { usarTema } from '../tema/tema';
import { tokens, type NomeCor } from '../tema/tokens';

export type PapelTexto = 'base' | 'menor' | 'titulo' | 'tela' | 'dado' | 'navegacao';

export interface TextoProps {
  papel: PapelTexto;
  cor?: NomeCor;
  // Peso 700 no texto corrido. Título e dado já nascem com ele.
  forte?: boolean;
  aDireita?: boolean;
  // Registro anulado. O leitor de tela não ouve o risco: diga também em texto.
  riscado?: boolean;
  children: ReactNode;
}

// O leitor de tela navega por títulos: o da tela é nível 1, o de seção é nível 2.
const NIVEL_DE_TITULO: Partial<Record<PapelTexto, number>> = { tela: 1, titulo: 2 };

// Título e dado usam a altura de título; texto corrido usa a de texto.
const ALTURA_DE_TITULO: ReadonlySet<PapelTexto> = new Set(['dado', 'tela', 'titulo']);

// A família carrega o peso: fontWeight sozinho não vale no Android com fonte própria.
function familia(peso: string): string {
  return peso === '700' ? 'RedditSans_700Bold' : 'RedditSans_400Regular';
}

// Sem altura fixa e sem allowFontScaling={false}: o texto acompanha a escala do sistema. Só o rótulo da
// navegação para de crescer, porque o último destino sairia da tela.
export function Texto({ papel, cor = 'texto', forte = false, aDireita = false, riscado = false, children }: TextoProps) {
  const { cores } = usarTema();
  const medida = tokens.texto[papel];
  const altura = ALTURA_DE_TITULO.has(papel) ? tokens.texto.altura.titulo : tokens.texto.altura.texto;
  const tamanho = papel === 'navegacao' ? tamanhoNaNavegacao(medida.tamanho) : medida.tamanho;
  const nivel = NIVEL_DE_TITULO[papel];
  return (
    <Text
      role={nivel ? 'heading' : undefined}
      aria-level={nivel}
      style={{
        fontFamily: familia(forte ? '700' : medida.peso),
        fontSize: tamanho,
        lineHeight: Math.round(tamanho * altura),
        color: cores[cor],
        textAlign: aDireita ? 'right' : papel === 'navegacao' ? 'center' : undefined,
        textDecorationLine: riscado ? 'line-through' : undefined,
        // Hora e quantidade alinham em coluna em qualquer papel.
        fontVariant: ['tabular-nums'],
      }}
    >
      {children}
    </Text>
  );
}
